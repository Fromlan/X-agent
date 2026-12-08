/**
 * Deterministic circuit breaker and soft-budget alert evaluator (X-agent 2.0 §1).
 * Preserves the quality-first "no global hard cap" policy while halting runaway rework loops
 * and repeated identical failures for explicit user intervention.
 */
import { createHash } from "node:crypto";
import type {
  CircuitBreakerConfig,
  CircuitBreakerState,
} from "../../shared/orchestration";

/** Normalize transient numbers/timestamps/paths to produce a stable failure fingerprint. */
export function computeErrorFingerprint(errorMessage: string): string {
  const normalized = errorMessage
    .toLowerCase()
    .replace(/\b\d{4}-\d{2}-\d{2}[t ]\d{2}:\d{2}:\d{2}(?:\.\d+)?z?\b/g, "<ts>")
    .replace(/\b0x[0-9a-f]+\b/g, "<hex>")
    .replace(/\b\d{4,}\b/g, "<num>")
    .replace(/\s+/g, " ")
    .trim();
  return createHash("sha256").update(normalized).digest("hex").slice(0, 16);
}

/** Create a clean initial circuit breaker state. */
export function createInitialCircuitBreakerState(): CircuitBreakerState {
  return {
    tripped: false,
    consecutiveErrorCount: 0,
    noProgressReworkCount: 0,
    softAlerts: [],
  };
}

/**
 * Record an execution or verification failure; trips when the same fingerprint
 * repeats `maxConsecutiveSameError` times consecutively.
 */
export function recordFailureForCircuitBreaker(
  state: CircuitBreakerState,
  config: CircuitBreakerConfig,
  errorMessage: string,
): { state: CircuitBreakerState; trippedNow: boolean; fingerprint: string } {
  const fingerprint = computeErrorFingerprint(errorMessage);
  const consecutiveErrorCount =
    state.fingerprint === fingerprint ? state.consecutiveErrorCount + 1 : 1;

  const shouldTrip = consecutiveErrorCount >= Math.max(1, config.maxConsecutiveSameError);
  const next: CircuitBreakerState = {
    ...state,
    fingerprint,
    consecutiveErrorCount,
    tripped: state.tripped || shouldTrip,
    reason: shouldTrip ? "same_error_fingerprint" : state.reason,
    detail: shouldTrip
      ? `同一错误指纹连续出现 ${consecutiveErrorCount} 次：${errorMessage.slice(0, 180)}`
      : state.detail,
    trippedAt: shouldTrip && !state.tripped ? new Date().toISOString() : state.trippedAt,
  };
  return { state: next, trippedNow: !state.tripped && shouldTrip, fingerprint };
}

/**
 * Record a rework iteration outcome; trips when `maxNoProgressReworks` consecutive
 * rework rounds neither change the candidate digest nor improve passed criteria count.
 */
export function recordReworkProgress(
  state: CircuitBreakerState,
  config: CircuitBreakerConfig,
  input: {
    previousDigest: string;
    currentDigest: string;
    previousPassedCount: number;
    currentPassedCount: number;
  },
): { state: CircuitBreakerState; trippedNow: boolean } {
  const madeProgress =
    input.currentPassedCount > input.previousPassedCount ||
    (input.currentDigest !== input.previousDigest &&
      input.currentPassedCount >= input.previousPassedCount);

  if (madeProgress) {
    return {
      state: {
        ...state,
        noProgressReworkCount: 0,
        consecutiveErrorCount: 0,
      },
      trippedNow: false,
    };
  }

  const noProgressReworkCount = state.noProgressReworkCount + 1;
  const shouldTrip = noProgressReworkCount >= Math.max(1, config.maxNoProgressReworks);
  const next: CircuitBreakerState = {
    ...state,
    noProgressReworkCount,
    tripped: state.tripped || shouldTrip,
    reason: shouldTrip ? "no_progress_rework" : state.reason,
    detail: shouldTrip
      ? `连续 ${noProgressReworkCount} 轮返工未带来验证进展（通过项未增加且候选未收敛），已暂停等待用户决策。`
      : state.detail,
    trippedAt: shouldTrip && !state.tripped ? new Date().toISOString() : state.trippedAt,
  };
  return { state: next, trippedNow: !state.tripped && shouldTrip };
}

/** Trip circuit breaker on unrecovered silent heartbeat timeout. */
export function recordSilentTimeoutTrip(
  state: CircuitBreakerState,
  elapsedMs: number,
  roleId: string,
): CircuitBreakerState {
  return {
    ...state,
    tripped: true,
    reason: "silent_heartbeat_timeout",
    detail: `角色 ${roleId} 连续静默 ${Math.round(elapsedMs / 1000)} 秒无事件响应，疑似进程挂起。`,
    trippedAt: new Date().toISOString(),
  };
}

/** Evaluate optional non-blocking soft threshold alerts (cost / duration / rework count). */
export function evaluateSoftThresholdAlerts(
  state: CircuitBreakerState,
  config: CircuitBreakerConfig,
  metrics: { totalCostUsd?: number; totalDurationMs: number; reworkCount: number },
): CircuitBreakerState {
  const alerts = [...state.softAlerts];
  const hasKind = (kind: "cost" | "duration" | "rework") => alerts.some((a) => a.kind === kind);
  const now = new Date().toISOString();

  if (
    config.softCostAlertUsd !== undefined &&
    metrics.totalCostUsd !== undefined &&
    metrics.totalCostUsd >= config.softCostAlertUsd &&
    !hasKind("cost")
  ) {
    alerts.push({
      kind: "cost",
      message: `当前需求累计可得费用 $${metrics.totalCostUsd.toFixed(3)} 已达软提醒线 $${config.softCostAlertUsd.toFixed(2)}`,
      at: now,
    });
  }

  if (
    config.softDurationAlertMs !== undefined &&
    metrics.totalDurationMs >= config.softDurationAlertMs &&
    !hasKind("duration")
  ) {
    alerts.push({
      kind: "duration",
      message: `当前需求累计耗时 ${Math.round(metrics.totalDurationMs / 60_000)} 分钟已达软提醒线`,
      at: now,
    });
  }

  if (
    config.softReworkAlertCount !== undefined &&
    metrics.reworkCount >= config.softReworkAlertCount &&
    !hasKind("rework")
  ) {
    alerts.push({
      kind: "rework",
      message: `当前需求返工轮次 (${metrics.reworkCount}) 已达软提醒线 (${config.softReworkAlertCount})`,
      at: now,
    });
  }

  return alerts.length === state.softAlerts.length ? state : { ...state, softAlerts: alerts };
}

/** Reset breaker counters after explicit user intervention ("Continue" / "Adjust" / "Swap"). */
export function resetCircuitBreaker(state: CircuitBreakerState): CircuitBreakerState {
  return {
    tripped: false,
    consecutiveErrorCount: 0,
    noProgressReworkCount: 0,
    softAlerts: state.softAlerts,
  };
}
