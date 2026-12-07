/**
 * Offline deterministic simulator connector for P0-01 and end-to-end orchestration tests.
 * Never touches network, real credentials, or external accounts.
 */
import type {
  ConnectorApprovalDecision,
  ConnectorApprovalRequest,
  ConnectorEvent,
  ConnectorTurnRequest,
  ToolProbeReport,
} from "../../shared/orchestration";
import type {
  ActiveConnectorAttempt,
  AgentConnector,
  ConnectorEventHandler,
} from "./connector-contract";

export type SimulatorScenario =
  | {
      kind: "stream_complete";
      chunks: string[];
      summary: string;
      delayMs?: number;
      usageUnknown?: boolean;
    }
  | {
      kind: "approval_flow";
      approval: ConnectorApprovalRequest;
      onApprovedChunks: string[];
      onApprovedSummary: string;
      onRejectedSummary: string;
      delayMs?: number;
    }
  | {
      kind: "cancel_with_late_event";
      initialChunk: string;
      lateDelayMs: number;
      lateSummary: string;
    }
  | {
      kind: "crash_exit";
      initialChunk?: string;
      exitCode: number;
      errorMessage: string;
      delayMs?: number;
    }
  | {
      kind: "quota_exhausted";
      message: string;
      delayMs?: number;
    };

export type SimulatorHandler = (request: ConnectorTurnRequest) => SimulatorScenario;

/**
 * Deterministic in-process simulator implementing the full AgentConnector contract.
 * Supports scripted scenarios per role/attempt for automated testing and offline demos.
 */
export class OfflineSimulatorConnector implements AgentConnector {
  readonly toolId = "simulator" as const;
  private scenarioQueue: SimulatorScenario[] = [];
  private customHandler?: SimulatorHandler;
  readonly executedApprovedActions: string[] = [];

  constructor(handler?: SimulatorHandler) {
    this.customHandler = handler;
  }

  enqueueScenario(scenario: SimulatorScenario): void {
    this.scenarioQueue.push(scenario);
  }

  setHandler(handler: SimulatorHandler): void {
    this.customHandler = handler;
  }

  async probe(): Promise<ToolProbeReport> {
    return {
      toolId: "simulator",
      installed: true,
      executablePath: "builtin://offline-simulator",
      version: "2.0.0-sim",
      protocol: "simulator",
      authMode: "offline_simulator",
      complianceStatus: "compliant",
      complianceNotes: ["Offline deterministic simulator; never accesses external credentials."],
      knownWindowsCaveats: [],
      capabilities: {
        handshake: "verified",
        streaming: "verified",
        approvals: "verified",
        cancel: "verified",
        resume: "verified",
        mcp: "verified",
        usageReporting: "verified",
        windowsNative: "verified",
      },
      checkedAt: new Date().toISOString(),
    };
  }

  async handshake(_cwd: string) {
    return {
      ok: true,
      protocolVersion: "sim/1.0",
      capabilities: { streaming: true, approvals: true, cancel: true, resume: true },
    };
  }

  async startTurn(
    request: ConnectorTurnRequest,
    onEvent: ConnectorEventHandler,
  ): Promise<ActiveConnectorAttempt> {
    const scenario: SimulatorScenario =
      this.scenarioQueue.shift() ??
      this.customHandler?.(request) ?? {
        kind: "stream_complete",
        chunks: [`[${request.roleId}] Processed: `, request.prompt.slice(0, 60)],
        summary: `Completed task ${request.taskId ?? request.attemptId}`,
        delayMs: 5,
      };

    const sessionId = request.resumeSessionId ?? `sim-sess-${request.roleId}-${request.attemptId}`;
    let cancelled = false;
    let exited = false;
    let exitResolver: ((info: { exitCode: number | null; signal: string | null }) => void) | null =
      null;
    const exitPromise = new Promise<{ exitCode: number | null; signal: string | null }>(
      (resolve) => {
        exitResolver = resolve;
      },
    );

    let approvalResolver: ((decision: ConnectorApprovalDecision) => void) | null = null;
    const pendingTimers: NodeJS.Timeout[] = [];

    const finish = (exitCode: number | null, signal: string | null = null) => {
      if (exited) return;
      exited = true;
      onEvent({ type: "process_exited", exitCode, signal });
      exitResolver?.({ exitCode, signal });
    };

    const sleep = (ms: number) =>
      new Promise<void>((resolve) => {
        const t = setTimeout(resolve, ms);
        pendingTimers.push(t);
      });

    const emit = (ev: ConnectorEvent) => {
      onEvent(ev);
    };

    const run = async () => {
      const started = Date.now();
      emit({
        type: "initialized",
        externalSessionId: sessionId,
        protocolVersion: "sim/1.0",
      });

      if (scenario.kind === "stream_complete") {
        const delay = scenario.delayMs ?? 5;
        for (const chunk of scenario.chunks) {
          if (cancelled) return;
          await sleep(delay);
          if (cancelled) return;
          emit({ type: "output_chunk", stream: "assistant", text: chunk });
        }
        if (cancelled) return;
        const usage = scenario.usageUnknown
          ? { durationMs: Math.max(1, Date.now() - started), usageUnknown: true }
          : {
              inputTokens: 120,
              outputTokens: 64,
              durationMs: Math.max(1, Date.now() - started),
            };
        emit({ type: "usage", usage });
        emit({
          type: "completed",
          summary: scenario.summary,
          externalSessionId: sessionId,
          usage,
        });
        finish(0);
        return;
      }

      if (scenario.kind === "approval_flow") {
        await sleep(scenario.delayMs ?? 5);
        if (cancelled) return;
        const decisionPromise = new Promise<ConnectorApprovalDecision>((resolve) => {
          approvalResolver = resolve;
        });
        emit({ type: "approval_request", request: scenario.approval });
        const decision = await decisionPromise;
        if (cancelled) return;

        if (!decision.approved) {
          emit({
            type: "output_chunk",
            stream: "assistant",
            text: `Approval rejected (${decision.reason ?? "denied"}); action not executed.`,
          });
          emit({
            type: "completed",
            summary: scenario.onRejectedSummary,
            externalSessionId: sessionId,
          });
          finish(0);
          return;
        }

        this.executedApprovedActions.push(scenario.approval.requestId);
        for (const chunk of scenario.onApprovedChunks) {
          if (cancelled) return;
          await sleep(scenario.delayMs ?? 5);
          if (cancelled) return;
          emit({ type: "output_chunk", stream: "assistant", text: chunk });
        }
        emit({
          type: "completed",
          summary: scenario.onApprovedSummary,
          externalSessionId: sessionId,
        });
        finish(0);
        return;
      }

      if (scenario.kind === "cancel_with_late_event") {
        emit({ type: "output_chunk", stream: "assistant", text: scenario.initialChunk });
        // Wait until cancel() fires; cancel() schedules the simulated late completion event.
        await exitPromise;
        return;
      }

      if (scenario.kind === "crash_exit") {
        if (scenario.initialChunk) {
          emit({ type: "output_chunk", stream: "assistant", text: scenario.initialChunk });
        }
        await sleep(scenario.delayMs ?? 5);
        if (cancelled) return;
        emit({
          type: "error",
          message: scenario.errorMessage,
          code: "PROCESS_CRASH",
          fatal: true,
        });
        finish(scenario.exitCode);
        return;
      }

      if (scenario.kind === "quota_exhausted") {
        await sleep(scenario.delayMs ?? 5);
        if (cancelled) return;
        emit({ type: "quota_exhausted", message: scenario.message });
        finish(1);
      }
    };

    void run();

    return {
      attemptId: request.attemptId,
      toolId: "simulator",
      getPid: () => undefined,
      getProcessCreateTime: () => undefined,
      getExternalSessionId: () => sessionId,
      respondApproval: async (decision) => {
        approvalResolver?.(decision);
        approvalResolver = null;
      },
      cancel: async (reason) => {
        if (cancelled) return;
        cancelled = true;
        for (const t of pendingTimers) clearTimeout(t);
        emit({ type: "cancelled", reason });
        finish(null, "SIGTERM");
        if (scenario.kind === "cancel_with_late_event") {
          setTimeout(() => {
            emit({
              type: "completed",
              summary: scenario.lateSummary,
              externalSessionId: sessionId,
            });
          }, scenario.lateDelayMs);
        }
      },
      waitForExit: () => exitPromise,
    };
  }
}
