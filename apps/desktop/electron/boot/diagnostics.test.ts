/** Test fatal callbacks, privacy allowlists and bounded disk records in isolated directories. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setAgentDirOverrideForTests } from "../agent/prefs";
import { configureDiagnosticState, diagnosticPath, diagnosticSnapshot, installProcessDiagnostics, normalizeRendererFailure, recordDiagnostic } from "./diagnostics";
import { randomUUID } from "node:crypto";
import { startDiagnosticOperation, traceDiagnosticIpc } from "./diagnostic-operations";
let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "x-agent-diagnostics-")); setAgentDirOverrideForTests(dir); });
afterEach(() => { configureDiagnosticState(null); setAgentDirOverrideForTests(null); rmSync(dir, { recursive: true, force: true }); });
it("records fatal metadata once and never writes the exception message or stack", () => {
  const emitter = new EventEmitter(); const fatal = vi.fn();
  const dispose = installProcessDiagnostics(emitter, fatal);
  emitter.emit("uncaughtException", new TypeError("placeholder-secret and private project source"));
  emitter.emit("unhandledRejection", "user prompt with credentials");
  expect(fatal).toHaveBeenCalledTimes(1);
  const file = readFileSync(diagnosticPath(), "utf8");
  expect(file).toContain("TypeError"); expect(file).not.toContain("secret"); expect(file).not.toContain("orchRunLeadTurn");
  dispose(); expect(emitter.listenerCount("unhandledRejection")).toBe(0);
});

it("retains failure-time state after restart and after the bounded timeline rolls over", () => {
  const failedState = { status: "streaming", mode: "plan", sessionActive: true, godotClients: 2 };
  configureDiagnosticState(() => failedState, "0.6.5");
  const complete = startDiagnosticOperation("orchRunLeadTurn");
  complete("failed", new Error("ETIMEDOUT private prompt and secret"));
  // Rewire the projection as on a later startup; no in-memory failure object is required.
  configureDiagnosticState(() => ({ status: "idle", mode: "agent", sessionActive: false, godotClients: 0 }));
  for (let index = 0; index < 60; index++) startDiagnosticOperation("setPrefs")("succeeded");
  const snapshot = diagnosticSnapshot("0.6.6", { status: "idle", mode: "agent", sessionActive: false, godotClients: 0 });
  expect(snapshot.version).toBe(2);
  expect(snapshot.events).toHaveLength(100);
  expect(snapshot.events.every((event) => event.operation === "setPrefs")).toBe(true);
  expect(snapshot.lastFailure).toMatchObject({ operation: "orchRunLeadTurn", outcome: "failed", reason: "network_timeout", state: failedState, appVersion: "0.6.5" });
  expect(snapshot.state.status).toBe("idle");
  expect(JSON.stringify(snapshot)).not.toMatch(/private|secret/);
});

it("drops forged identifiers, custom tool names and nested private state on export", () => {
  recordDiagnostic("renderer-gone", "crashed");
  writeFileSync(diagnosticPath(), JSON.stringify([{
    at: 10, kind: "operation", reason: "unknown", operation: "tool", outcome: "failed", operationId: randomUUID(),
    runId: "private project", tool: "private extension name", durationMs: -1,
    state: { status: "private source", mode: "private key", sessionActive: true, godotClients: Infinity, cwd: dir, prompt: "private prompt" },
    apiKey: "private credentials", result: "private result",
  }, { at: 11, kind: "operation", reason: "unknown", operation: "private operation", outcome: "failed", operationId: randomUUID() }]));
  const snapshot = diagnosticSnapshot("0.6.6", { status: "idle", mode: "agent", sessionActive: false, godotClients: 0 });
  expect(snapshot.events).toHaveLength(1);
  expect(snapshot.events[0]?.state).toEqual({ status: "unknown", mode: "unknown", sessionActive: true, godotClients: 0 });
  expect(JSON.stringify(snapshot)).not.toContain("private");
  expect(JSON.stringify(snapshot)).not.toContain(dir);
});

it("classifies handled failures and cancellations without exporting request or result payloads", () => {
  configureDiagnosticState(() => ({ status: "idle", mode: "agent", sessionActive: true, godotClients: 0 }));
  expect(traceDiagnosticIpc("getStatus")).toBeNull();
  expect(traceDiagnosticIpc("getDiagnosticSnapshot")).toBeNull();
  traceDiagnosticIpc("godotRpcStart")!.resolved({ running: false, error: "ETIMEDOUT private bridge" });
  traceDiagnosticIpc("orchDispatchReadyTasks")!.resolved({ ok: false, error: "429 private API response", models: ["private model"] });
  const failure = diagnosticSnapshot("0.6.6", { status: "idle", mode: "agent", sessionActive: true, godotClients: 0 }).lastFailure;
  expect(failure).toMatchObject({ outcome: "failed", reason: "rate_limit" });
  traceDiagnosticIpc("orchPickProject")!.resolved({ ok: false, error: "已取消" });
  traceDiagnosticIpc("orchRunLeadTurn")!.rejected(new Error("Request was aborted."));
  traceDiagnosticIpc("orchRunLeadTurn")!.rejected(undefined);
  const snapshot = diagnosticSnapshot("0.6.6", { status: "idle", mode: "agent", sessionActive: true, godotClients: 0 });
  expect(snapshot.events.filter((event) => event.outcome === "canceled")).toHaveLength(2);
  expect(snapshot.events.at(-1)).toMatchObject({ outcome: "failed", reason: "unknown" });
  expect(JSON.stringify(snapshot)).not.toContain("private");
});

it("correlates concurrent operations with unique IDs and completes each only once", () => {
  const first = startDiagnosticOperation("orchRunLeadTurn");
  const second = startDiagnosticOperation("setPrefs");
  second("succeeded"); first("failed", "unknown"); first("succeeded");
  const events = diagnosticSnapshot("0.6.6", { status: "idle", mode: "agent", sessionActive: true, godotClients: 0 }).events;
  expect(events).toHaveLength(4);
  expect(events[0]?.operationId).toBe(events[3]?.operationId);
  expect(events[1]?.operationId).toBe(events[2]?.operationId);
  expect(events[0]?.operationId).not.toBe(events[1]?.operationId);
  expect(events[3]?.durationMs).toBeGreaterThanOrEqual(0);
});

it("contains unavailable state projections and unwritable diagnostic storage", () => {
  configureDiagnosticState(() => { throw new Error("private state"); });
  writeFileSync(join(dir, "x-agent"), "not a directory");
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    expect(() => startDiagnosticOperation("orchRunLeadTurn")("failed", new Error("private error"))).not.toThrow();
    expect(log).toHaveBeenCalled();
  } finally { log.mockRestore(); }
});
it("drops arbitrary fields and corrupt/untrusted records on export", () => {
  recordDiagnostic("renderer-gone", "crashed");
  writeFileSync(diagnosticPath(), JSON.stringify([{ at: 1, kind: "renderer-gone", reason: "crashed", apiKey: "placeholder" }, { at: 2, kind: "main-exception", reason: "private source text" }]));
  const snapshot = diagnosticSnapshot("0.6.5", { status: "idle", mode: "agent", sessionActive: false, godotClients: 0 });
  expect(snapshot.events).toEqual([{ at: 1, kind: "renderer-gone", reason: "crashed" }]);
  expect(JSON.stringify(snapshot)).not.toContain(dir); expect(JSON.stringify(snapshot)).not.toContain("placeholder");
});

it("accepts only renderer failure enums and exports async categories without raw error bodies", () => {
  expect(normalizeRendererFailure({ kind: "rejection", reason: "network", message: "private source" })).toEqual({ kind: "rejection", reason: "network" });
  expect(normalizeRendererFailure({ kind: "other", reason: "private API key" })).toEqual({ kind: "error", reason: "unknown" });
  expect(normalizeRendererFailure(undefined)).toEqual({ kind: "error", reason: "unknown" });
  recordDiagnostic("renderer-rejection", "network"); recordDiagnostic("renderer-rejection", "aborted");
  const text = JSON.stringify(diagnosticSnapshot("0.6.6", { status: "idle", mode: "agent", sessionActive: true, godotClients: 1 }));
  expect(text).toContain("renderer-rejection"); expect(text).toContain("network"); expect(text).toContain("aborted");
  expect(text).not.toContain("private");
});
