/** Trace approved IPC and agent operations with anonymous IDs, never their arguments or results. */
import { randomUUID } from "node:crypto";
import { DIAGNOSTIC_OPERATIONS, type DiagnosticOperation, type DiagnosticOutcome } from "../../shared/diagnostics";
import { ALL_TOGGLEABLE_TOOLS } from "../../shared/tools/derived";
import { diagnosticReason, diagnosticTracingEnabled, recordDiagnostic } from "./diagnostics";

const IPC_OPERATIONS = new Set<string>(DIAGNOSTIC_OPERATIONS);
const TOOLS = new Set<string>([...ALL_TOGGLEABLE_TOOLS, "godot_detect_project"]);
type Completion = ((outcome: Exclude<DiagnosticOutcome, "started">, error?: unknown) => void) & { operationId: string };

/** Persist a start immediately so a hung or crashed operation remains visible after restart. */
export function startDiagnosticOperation(operation: DiagnosticOperation, tool?: string, parentOperationId?: string): Completion {
  const operationId = randomUUID();
  const startedAt = performance.now();
  const metadata = { operation, operationId, parentOperationId, ...(tool ? { tool: TOOLS.has(tool) ? tool : "extension" } : {}) };
  let completed = false;
  recordDiagnostic("operation", "none", { ...metadata, outcome: "started" });
  const complete = (outcome: Exclude<DiagnosticOutcome, "started">, error?: unknown): void => {
    if (completed) return;
    completed = true;
    recordDiagnostic("operation", outcome === "failed" ? diagnosticReason(error) : outcome === "canceled" ? "aborted" : "none", {
      ...metadata, outcome, durationMs: Math.max(0, performance.now() - startedAt),
    });
  };
  return Object.assign(complete, { operationId });
}

/** Recognize expected cancellations and handled Result failures without exporting their contents. */
export function diagnosticResultOutcome(result: unknown): Exclude<DiagnosticOutcome, "started"> {
  if (!result || typeof result !== "object") return "succeeded";
  const value = result as { ok?: unknown; canceled?: unknown; silent?: unknown; error?: unknown };
  if (value.canceled === true || value.error === "已取消" || (value.ok === false && value.silent === true)) return "canceled";
  return value.ok === false || (typeof value.error === "string" && value.error.length > 0) ? "failed" : "succeeded";
}

/** Ignore polling; completion receives only the result's error category, never the result payload. */
export function traceDiagnosticIpc(channel: string): { resolved(result: unknown): void; rejected(error: unknown): void } | null {
  if (!diagnosticTracingEnabled() || !IPC_OPERATIONS.has(channel)) return null;
  const complete = startDiagnosticOperation(channel as DiagnosticOperation);
  return {
    resolved(result) { complete(diagnosticResultOutcome(result), (result as { error?: unknown } | null)?.error); },
    rejected(error) { complete(diagnosticReason(error) === "aborted" ? "canceled" : "failed", error); },
  };
}
