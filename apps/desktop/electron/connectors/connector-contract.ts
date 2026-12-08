/**
 * Connector interface and attempt-scoped event dispatcher for external CLI agents.
 * Isolates all vendor-specific protocols behind a uniform streaming/approval lifecycle.
 */
import type {
  AgentToolId,
  ConnectorApprovalDecision,
  ConnectorEvent,
  ConnectorTurnRequest,
  ToolProbeReport,
} from "../../shared/orchestration";

export type ConnectorEventHandler = (event: ConnectorEvent) => void;

export interface ActiveConnectorAttempt {
  readonly attemptId: string;
  readonly toolId: AgentToolId;
  getPid(): number | undefined;
  getProcessCreateTime(): string | undefined;
  getExternalSessionId(): string | undefined;
  /** Respond to a pending server-initiated approval request. */
  respondApproval(decision: ConnectorApprovalDecision): Promise<void>;
  /** Request graceful cancellation; escalates to process-tree termination on timeout. */
  cancel(reason: string): Promise<void>;
  /** Wait for the underlying process/turn to reach a terminal state. */
  waitForExit(): Promise<{ exitCode: number | null; signal: string | null }>;
}

export interface AgentConnector {
  readonly toolId: AgentToolId;
  /** Inspect local installation, version, auth mode, and compliance boundaries (no inference). */
  probe(): Promise<ToolProbeReport>;
  /** Verify protocol handshake without spending model tokens. */
  handshake(cwd: string): Promise<{
    ok: boolean;
    protocolVersion?: string;
    capabilities?: Record<string, unknown>;
    error?: string;
  }>;
  /** Start an isolated attempt for a role turn and stream normalized ConnectorEvents. */
  startTurn(
    request: ConnectorTurnRequest,
    onEvent: ConnectorEventHandler,
  ): Promise<ActiveConnectorAttempt>;
}

/**
 * Attempt-fenced event gate: once an attempt is superseded or closed, late events
 * are routed to `onLateEvent` for archival and NEVER advance active task state.
 */
export class AttemptEventFence {
  private activeAttemptId: string | null = null;
  private closedAttempts = new Set<string>();
  private lateCounts = new Map<string, number>();

  activate(attemptId: string): void {
    if (this.activeAttemptId && this.activeAttemptId !== attemptId) {
      this.closedAttempts.add(this.activeAttemptId);
    }
    this.activeAttemptId = attemptId;
  }

  close(attemptId: string): void {
    this.closedAttempts.add(attemptId);
    if (this.activeAttemptId === attemptId) {
      this.activeAttemptId = null;
    }
  }

  isActive(attemptId: string): boolean {
    return this.activeAttemptId === attemptId && !this.closedAttempts.has(attemptId);
  }

  getLateCount(attemptId: string): number {
    return this.lateCounts.get(attemptId) ?? 0;
  }

  dispatch(
    attemptId: string,
    event: ConnectorEvent,
    onActive: (event: ConnectorEvent) => void,
    onLate: (attemptId: string, event: ConnectorEvent, count: number) => void,
  ): boolean {
    if (this.isActive(attemptId)) {
      onActive(event);
      return true;
    }
    const next = (this.lateCounts.get(attemptId) ?? 0) + 1;
    this.lateCounts.set(attemptId, next);
    onLate(attemptId, event, next);
    return false;
  }
}
