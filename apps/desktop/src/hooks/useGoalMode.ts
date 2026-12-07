/**
 * `useGoalMode` —— Issue #61 主题 F C-202 (2026-08-31).
 *
 * 把散在 App.tsx 多处的 goal 状态机 (slash 命令解析 / mode cycle /
 * clear / pause / resume / set condition) 收到一个 hook 里, 同时把
 * `/goal ...` 的纯函数解析逻辑提到 `parseGoalCommand` 方便单测。
 *
 * 实现拆两层:
 * 1. `createGoalModeDispatcher(deps)` —— 纯工厂, 不依赖 React, 单元测试目标。
 * 2. `useGoalMode(opts)` —— 薄 React hook, useMemo 包裹, 把 setter
 *    注入到 dispatcher。
 */
import { useMemo } from "react";
import type { AgentSessionMode, GoalInfo } from "@shared/ipc";
import { isRestorableGoalStatus } from "@shared/ipc";

/**
 * `/goal ...` 纯函数解析 —— 单测锁定契约, 不依赖 React / IPC.
 *
 * | 输入                                | 输出                          |
 * |-------------------------------------|-------------------------------|
 * | "/goal" 或 "/goal "                 | "show" (打印当前目标)         |
 * | "/goal clear"                       | "clear"                       |
 * | "/goal pause"                       | "pause"                       |
 * | "/goal resume" / "/goal continue"   | "resume"                      |
 * | "/goal <自由文本>" (非 clear/...)   | "set", condition=trim(文本)   |
 * | 其它                                | null (不是 goal 命令)         |
 */
export type ParsedGoalCommand =
  | { kind: "show" }
  | { kind: "clear" }
  | { kind: "pause" }
  | { kind: "resume" }
  | { kind: "set"; condition: string };

export function parseGoalCommand(text: string): ParsedGoalCommand | null {
  const match = text.trim().match(/^\/goal(?:\s+(.+))?$/is);
  if (!match) return null;
  const condition = match[1]?.trim() ?? "";
  // Only an entire control word is a command. "clear the cache" is a task.
  switch (condition.toLowerCase()) {
    case "": return { kind: "show" };
    case "clear": return { kind: "clear" };
    case "pause": return { kind: "pause" };
    case "resume":
    case "continue": return { kind: "resume" };
    default: return { kind: "set", condition };
  }
}

/** sessionMode 循环顺序 —— UI "下一模式" 按钮共享。 */
export const MODE_CYCLE: AgentSessionMode[] = ["agent", "ask", "plan", "goal"];

/**
 * 依赖 (dispatcher 纯函数): 只用 setter, 不依赖 React state 本身。
 * 这样 dispatcher 可以在测试里直接调, 不用 mount hook。
 */
export type GoalModeDeps = {
  setGoal: (goal: GoalInfo | null) => void;
  setSessionMode: (mode: AgentSessionMode) => void;
  setPlanPath: (path: string | null) => void;
  setFollowNonce: (n: number | ((prev: number) => number)) => void;
  setError: (error: string | null) => void;
  /** Ignore late IPC results when the user has moved to another conversation. */
  isCurrentSession: () => boolean;
  goal: GoalInfo | null;
  sessionMode: AgentSessionMode;
};

export type GoalModeApi = {
  /**
   * 解析并执行 `/goal ...` slash 命令. 返回 true 表示消费了输入,
   * false 表示不是 goal 命令, 调用方继续走正常 send。
   *
   * Goal mode also accepts plain text as the first condition. Explicit commands
   * keep their meaning when the user changes modes with an unsent draft.
   */
  handleGoalCommand: (text: string, hasAttachments?: boolean) => Promise<boolean | "failed">;
  clearGoal: () => Promise<boolean>;
  pauseGoal: () => Promise<boolean>;
  resumeGoal: () => Promise<boolean>;
  setGoalCondition: (condition: string) => Promise<boolean>;
  changeSessionMode: (mode: AgentSessionMode) => Promise<void>;
  cycleSessionMode: () => Promise<void>;
};

/**
 * 纯 dispatcher —— 不依赖 React, 单元测试目标。
 * 与 useGoalMode 行为等价, 但可以直接在测试里调。
 */
export function createGoalModeDispatcher(deps: GoalModeDeps): GoalModeApi {
  const {
    setGoal,
    setSessionMode,
    setPlanPath,
    isCurrentSession,
    setFollowNonce,
    setError,
    goal,
    sessionMode,
  } = deps;

  const clearGoal = async () => {
    const result = await window.xAgent.plan.clearGoal();
    if (!isCurrentSession()) return result.ok;
    if (!result.ok) {
      setError(result.error ?? "清除目标失败");
      return false;
    }
    setGoal(null);
    setSessionMode("agent");
    return true;
  };

  const pauseGoal = async () => {
    const result = await window.xAgent.plan.pauseGoal();
    if (!isCurrentSession()) return result.ok;
    if (!result.ok) {
      setError(result.error ?? "暂停目标失败");
      return false;
    }
    if (result.goal) setGoal(result.goal);
    return true;
  };

  const resumeGoal = async () => {
    const result = await window.xAgent.plan.resumeGoal();
    if (!isCurrentSession()) return result.ok;
    if (!result.ok) {
      setError(result.error ?? "继续目标失败");
      return false;
    }
    if (result.goal) setGoal(result.goal);
    setSessionMode("goal");
    return true;
  };

  const setGoalCondition = async (condition: string) => {
    const result = await window.xAgent.plan.setGoal(condition);
    if (!isCurrentSession()) return result.ok;
    if (!result.ok) {
      setError(result.error ?? "设置目标失败");
      return false;
    }
    if (result.goal) setGoal(result.goal);
    setSessionMode("goal");
    return true;
  };

  const changeSessionMode = async (mode: AgentSessionMode) => {
    const result = await window.xAgent.plan.setMode(mode);
    if (!isCurrentSession()) return;
    if (!result.ok) {
      setError(result.error ?? "切换模式失败");
      return;
    }
    if (result.info) {
      setSessionMode(result.info.mode);
      setPlanPath(result.info.planPath);
    }
    if (mode === "agent" || mode === "ask" || mode === "plan") {
      setGoal(null);
    }
    if (mode === "goal" && result.needGoalCondition) {
      setFollowNonce((n) => n + 1);
    }
  };

  const handleGoalCommand: GoalModeApi["handleGoalCommand"] = async (text, hasAttachments) => {
    const parsed: ParsedGoalCommand | null = parseGoalCommand(text) ?? (sessionMode === "goal" && !isRestorableGoalStatus(goal?.status)
      ? { kind: "set", condition: text }
      : null);
    if (!parsed) return false;
    if (hasAttachments) {
      setError("目标命令只接收文字。请移除附件后重试。");
      return "failed";
    }

    switch (parsed.kind) {
      case "show": {
        const g = await window.xAgent.plan.getGoal();
        if (!isCurrentSession()) return "failed";
        setGoal(g);
        setError(
          g
            ? `目标 (${g.status}): ${g.condition} · ${g.turns}/${g.maxTurns} 轮 · ${g.tokensUsed}/${g.maxTokens} tok`
            : "当前无活跃目标。切换到「目标」模式后输入完成条件并发送。",
        );
        return true;
      }
      case "clear":
        return await clearGoal() ? true : "failed";
      case "pause":
        return await pauseGoal() ? true : "failed";
      case "resume":
        return await resumeGoal() ? true : "failed";
      case "set":
        return await setGoalCondition(parsed.condition) ? true : "failed";
    }
  };

  const cycleSessionMode = async () => {
    const idx = MODE_CYCLE.indexOf(sessionMode);
    const next = MODE_CYCLE[(idx + 1) % MODE_CYCLE.length]!;
    await changeSessionMode(next);
  };

  return {
    handleGoalCommand,
    clearGoal,
    pauseGoal,
    resumeGoal,
    setGoalCondition,
    changeSessionMode,
    cycleSessionMode,
  };
}

/** Bind the dispatcher to the current session without owning or clearing its draft. */
export function useGoalMode(opts: GoalModeDeps): GoalModeApi {
  return useMemo(() => createGoalModeDispatcher(opts), [
    opts.setGoal,
    opts.setSessionMode,
    opts.setPlanPath,
    opts.isCurrentSession,
    opts.setFollowNonce,
    opts.setError,
    opts.goal,
    opts.sessionMode,
  ]);
}
