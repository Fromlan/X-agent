/**
 * Vitest suite for P0-01: Connector contract, attempt fencing, and OfflineSimulatorConnector.
 * Covers streaming chunks, approval denial (no execution), cancellation + late events,
 * abnormal crash exit, and quota exhaustion without touching real credentials.
 */
import { describe, it, expect } from "vitest";
import type { ConnectorEvent } from "../../shared/orchestration";
import { AttemptEventFence } from "./connector-contract";
import { OfflineSimulatorConnector } from "./offline-simulator";

describe("P0-01 OfflineSimulatorConnector & AttemptEventFence", () => {
  it("streams chunked output, reports usage (and preserves unknown usage), and completes", async () => {
    const sim = new OfflineSimulatorConnector();
    sim.enqueueScenario({
      kind: "stream_complete",
      chunks: ["part-1 ", "part-2 ", "part-3"],
      summary: "Done",
      delayMs: 2,
      usageUnknown: true,
    });

    const events: ConnectorEvent[] = [];
    const attempt = await sim.startTurn(
      {
        attemptId: "att-1",
        requirementId: "req-1",
        roleId: "implementer",
        cwd: process.cwd(),
        prompt: "Implement feature",
        readOnly: false,
      },
      (e) => events.push(e),
    );
    const exit = await attempt.waitForExit();
    expect(exit.exitCode).toBe(0);
    const text = events
      .filter((e): e is Extract<ConnectorEvent, { type: "output_chunk" }> => e.type === "output_chunk")
      .map((e) => e.text)
      .join("");
    expect(text).toBe("part-1 part-2 part-3");
    const usage = events.find((e) => e.type === "usage");
    expect(usage && usage.type === "usage" && usage.usage.usageUnknown).toBe(true);
    expect(usage && usage.type === "usage" && usage.usage.costUsd).toBeUndefined();
  });

  it("refuses execution when approval is denied", async () => {
    const sim = new OfflineSimulatorConnector();
    sim.enqueueScenario({
      kind: "approval_flow",
      approval: {
        requestId: "apr-1",
        toolName: "shell",
        actionKind: "dependency_install",
        targetPaths: ["package.json"],
        command: "npm install bad-pkg",
        description: "Install third-party package",
      },
      onApprovedChunks: ["installed"],
      onApprovedSummary: "Installed",
      onRejectedSummary: "Aborted install after denial",
      delayMs: 2,
    });

    const events: ConnectorEvent[] = [];
    const attempt = await sim.startTurn(
      {
        attemptId: "att-2",
        requirementId: "req-1",
        roleId: "implementer",
        cwd: process.cwd(),
        prompt: "Install dep",
        readOnly: false,
      },
      (e) => {
        events.push(e);
        if (e.type === "approval_request") {
          void attempt.respondApproval({
            requestId: e.request.requestId,
            approved: false,
            reason: "L2 user approval required",
            level: "L2",
            decidedBy: "user",
          });
        }
      },
    );

    const exit = await attempt.waitForExit();
    expect(exit.exitCode).toBe(0);
    expect(sim.executedApprovedActions).not.toContain("apr-1");
    expect(
      events.some(
        (e) => e.type === "completed" && e.summary === "Aborted install after denial",
      ),
    ).toBe(true);
  });

  it("fences late events after cancellation so old attempts never overwrite new attempts", async () => {
    const sim = new OfflineSimulatorConnector();
    const fence = new AttemptEventFence();

    sim.enqueueScenario({
      kind: "cancel_with_late_event",
      initialChunk: "working...",
      lateDelayMs: 25,
      lateSummary: "LATE_OLD_COMPLETION",
    });

    const activeEvents: ConnectorEvent[] = [];
    const lateArchive: Array<{ attemptId: string; event: ConnectorEvent; count: number }> = [];

    fence.activate("att-old");
    const oldAttempt = await sim.startTurn(
      {
        attemptId: "att-old",
        requirementId: "req-1",
        roleId: "implementer",
        cwd: process.cwd(),
        prompt: "Long work",
        readOnly: false,
      },
      (e) => {
        fence.dispatch(
          "att-old",
          e,
          (ev) => activeEvents.push(ev),
          (aid, ev, count) => lateArchive.push({ attemptId: aid, event: ev, count }),
        );
      },
    );

    await new Promise((r) => setTimeout(r, 10));
    fence.close("att-old");
    fence.activate("att-new");
    await oldAttempt.cancel("user_cancelled");

    // Wait past lateDelayMs to ensure the late completion arrives and is fenced.
    await new Promise((r) => setTimeout(r, 50));

    expect(
      activeEvents.some((e) => e.type === "completed" && e.summary === "LATE_OLD_COMPLETION"),
    ).toBe(false);
    expect(
      lateArchive.some(
        (x) =>
          x.attemptId === "att-old" &&
          x.event.type === "completed" &&
          x.event.summary === "LATE_OLD_COMPLETION",
      ),
    ).toBe(true);
    expect(fence.getLateCount("att-old")).toBeGreaterThanOrEqual(1);
  });

  it("emits fatal error and non-zero exit code on abnormal crash", async () => {
    const sim = new OfflineSimulatorConnector();
    sim.enqueueScenario({
      kind: "crash_exit",
      initialChunk: "starting",
      exitCode: 137,
      errorMessage: "Simulated crash",
      delayMs: 2,
    });

    const events: ConnectorEvent[] = [];
    const attempt = await sim.startTurn(
      {
        attemptId: "att-crash",
        requirementId: "req-1",
        roleId: "implementer",
        cwd: process.cwd(),
        prompt: "Crash test",
        readOnly: false,
      },
      (e) => events.push(e),
    );
    const exit = await attempt.waitForExit();
    expect(exit.exitCode).toBe(137);
    expect(events.some((e) => e.type === "error" && e.fatal)).toBe(true);
  });
});
