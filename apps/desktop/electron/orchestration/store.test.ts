/**
 * Vitest suite for P0-07: node:sqlite WAL persistence, Outbox atomicity, crash reopen,
 * FTS5 memory recall with supersede filtering, idempotent sedimentation ledger, and short paths.
 */
import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { RequirementRecord } from "../../shared/orchestration";
import { DEFAULT_CIRCUIT_BREAKER_CONFIG } from "../../shared/orchestration";
import { OrchestrationStore } from "./store";
import { buildCandidatePath, buildSandboxPath } from "../workspaces/short-path";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore Windows lock release timing
    }
  }
});

function makeReq(id: string, projectPath: string): RequirementRecord {
  const now = new Date().toISOString();
  return {
    id,
    projectPath,
    title: "Add coyote jump",
    description: "Implement 100ms coyote jump window",
    profile: "standard",
    state: "IMPLEMENTING",
    queueOrder: 1,
    plans: [],
    attempts: [],
    sandboxes: [],
    evidence: [],
    reviews: [],
    deliveries: [],
    circuitBreaker: {
      tripped: false,
      consecutiveErrorCount: 0,
      noProgressReworkCount: 0,
      softAlerts: [],
    },
    createdAt: now,
    updatedAt: now,
  };
}

describe("P0-07 OrchestrationStore (node:sqlite WAL) & short-path workspaces", () => {
  it("persists atomic Outbox state+event+inflight and survives reopen", () => {
    const dir = mkdtempSync(join(tmpdir(), "xagent-db-"));
    tempDirs.push(dir);
    const dbPath = join(dir, "orchestration.db");

    const store1 = new OrchestrationStore(dbPath);
    expect(store1.getSchemaVersion()).toBe(1);
    const req = makeReq("req-1", "D:\\MyGame");

    const ev = store1.recordStateAndEvent(
      req,
      {
        timestamp: new Date().toISOString(),
        traceId: "tr-1",
        causationId: "cause-0",
        requirementId: "req-1",
        planVersion: 1,
        roleId: "implementer",
        attemptId: "att-1",
        type: "attempt_dispatched",
        summary: "Dispatched T1",
        payload: { taskId: "T1" },
      },
      {
        attemptId: "att-1",
        roleId: "implementer",
        pid: 12345,
        processCreateTime: "2026-12-07T00:00:00Z",
        workspacePath: "D:\\.xagent-ws\\abc\\c-1",
      },
    );
    expect(ev.seq).toBe(1);
    store1.saveCircuitBreakerConfig({
      ...DEFAULT_CIRCUIT_BREAKER_CONFIG,
      maxConsecutiveSameError: 4,
    });
    store1.close();

    // Reopen database cleanly as after restart
    const store2 = new OrchestrationStore(dbPath);
    const loadedReq = store2.getRequirement("req-1");
    expect(loadedReq?.title).toBe("Add coyote jump");
    const events = store2.listEvents({ requirementId: "req-1" });
    expect(events).toHaveLength(1);
    expect(events[0]!.traceId).toBe("tr-1");
    expect(events[0]!.causationId).toBe("cause-0");
    const inflight = store2.listInflightProcesses();
    expect(inflight).toHaveLength(1);
    expect(inflight[0]!.pid).toBe(12345);
    expect(store2.getCircuitBreakerConfig().maxConsecutiveSameError).toBe(4);
    store2.close();
  });

  it("supports FTS5 recall, hides superseded memories, and enforces idempotent sedimentation", () => {
    const dir = mkdtempSync(join(tmpdir(), "xagent-mem-db-"));
    tempDirs.push(dir);
    const store = new OrchestrationStore(join(dir, "mem.db"));
    const now = new Date().toISOString();

    store.upsertMemory({
      id: "mem-old",
      tier: "project",
      scope: "movement",
      projectPath: "D:\\MyGame",
      title: "Use simple gravity curve",
      content: "Legacy movement used linear gravity without coyote jump.",
      tags: ["movement", "jump"],
      sourceRequirementId: "req-1",
      sourceDeliveryVersion: 1,
      status: "active",
      createdAt: now,
      updatedAt: now,
    });

    expect(store.searchMemories("coyote gravity", { projectPath: "D:\\MyGame" })).toHaveLength(1);

    // Supersede old memory with new ADR
    store.upsertMemory({
      id: "mem-old",
      tier: "project",
      scope: "movement",
      projectPath: "D:\\MyGame",
      title: "Use simple gravity curve",
      content: "Legacy movement used linear gravity without coyote jump.",
      tags: ["movement", "jump"],
      sourceRequirementId: "req-1",
      sourceDeliveryVersion: 1,
      status: "superseded",
      supersededBy: "mem-new",
      createdAt: now,
      updatedAt: now,
    });
    store.upsertMemory({
      id: "mem-new",
      tier: "project",
      scope: "movement",
      projectPath: "D:\\MyGame",
      title: "Coyote jump and jump buffer",
      content: "Player movement uses 100ms coyote window and jump buffer.",
      tags: ["movement", "jump"],
      sourceRequirementId: "req-2",
      sourceDeliveryVersion: 1,
      status: "active",
      createdAt: now,
      updatedAt: now,
    });

    const hits = store.searchMemories("coyote", { projectPath: "D:\\MyGame" });
    expect(hits.map((h) => h.id)).toEqual(["mem-new"]);

    // Idempotency ledger prevents duplicate sedimentation on double-click or crash replay
    expect(store.claimSedimentationKey("req-2", 1)).toBe(true);
    expect(store.claimSedimentationKey("req-2", 1)).toBe(false);
    expect(store.hasSedimented("req-2", 1)).toBe(true);
    store.close();
  });

  it("generates compact short-path candidate and sandbox directories", () => {
    const dir = mkdtempSync(join(tmpdir(), "xagent-wsroot-"));
    tempDirs.push(dir);
    const cand = buildCandidatePath("D:\\Very\\Deep\\Game\\Project", "requirement-1234567890", dir);
    const sand = buildSandboxPath("D:\\Very\\Deep\\Game\\Project", "requirement-1234567890", "T1", "att-1", dir);
    expect(cand.length).toBeLessThan(dir.length + 30);
    expect(sand.length).toBeLessThan(dir.length + 30);
    expect(cand).not.toBe(sand);
  });
});
