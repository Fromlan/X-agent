/**
 * Three-tier permission & approval policy engine (X-agent 2.0 §3):
 *   - L0: Deterministic host policy (sub-millisecond auto-allow or hard-deny, zero LLM cost)
 *   - L1: Scoped External Lead coordination approval (secondary-validated by host)
 *   - L2: Mandatory explicit User authorization (dependency/plugin installs, git push, cross-project,
 *         sensitive Godot settings, bulk asset deletion, design deviation, agent swap)
 */
import { isAbsolute, relative, resolve } from "node:path";
import type {
  ApprovalActionKind,
  PermissionLevel,
  PlanTask,
  PlanVersion,
} from "../../shared/orchestration";
import { fileScopesOverlap, normalizeScopePath } from "../../shared/orchestration";
import { isSensitiveProjectFile } from "../workspaces/workspace-manager";

export type PolicyEvalInput = {
  actionKind: ApprovalActionKind;
  targetPaths: string[];
  command?: string;
  roleId: string;
  roleReadOnly: boolean;
  workspacePath: string;
  formalProjectPath: string;
  approvedPlan?: PlanVersion;
  activeTask?: PlanTask;
};

export type PolicyDecision =
  | {
      level: "L0";
      outcome: "allow" | "deny";
      reason: string;
      decidedBy: "host_policy";
    }
  | {
      level: "L1";
      outcome: "route_to_lead";
      reason: string;
    }
  | {
      level: "L2";
      outcome: "require_user";
      reason: string;
    };

const ALWAYS_L2_ACTIONS: ReadonlySet<ApprovalActionKind> = new Set([
  "dependency_install",
  "plugin_install",
  "git_push_publish",
  "cross_project_access",
  "system_setting",
  "godot_project_setting_sensitive",
  "asset_bulk_delete",
  "design_deviation",
  "agent_swap",
]);

const L2_COMMAND_PATTERNS: readonly RegExp[] = [
  /\b(npm|pnpm|yarn|bun)\s+(install|i|add|dlx|publish)\b/i,
  /\b(pip|pip3|uv|poetry)\s+(install|add)\b/i,
  /\b(cargo|dotnet)\s+(add|install)\b/i,
  /\b(winget|choco|scoop)\s+install\b/i,
  /\b(curl|wget|irm|iwr)\b.*(\||iex|Invoke-Expression|bash|sh|powershell)/i,
  /\bgit\s+(push|tag|remote\s+add|remote\s+set-url)\b/i,
  /\b(reg\s+add|setx|schtasks|netsh|icacls)\b/i,
];

const L0_READONLY_COMMAND_PATTERNS: readonly RegExp[] = [
  /^(git\s+(status|diff|log|show|rev-parse|branch\s+--list)|rg|grep|findstr|dir|ls|cat|type|head|tail|wc|pwd|echo)\b/i,
];

const L0_BUILD_TEST_COMMAND_PATTERNS: readonly RegExp[] = [
  /^(npm\s+(run\s+)?(test|typecheck|lint|build)|npx\s+(vitest|tsc|tsx)|dotnet\s+(build|test))\b/i,
];

function isPathInsideDir(targetPath: string, rootDir: string): boolean {
  const absRoot = resolve(rootDir);
  const absTarget = isAbsolute(targetPath) ? resolve(targetPath) : resolve(absRoot, targetPath);
  const rel = relative(absRoot, absTarget);
  if (!rel) return true;
  if (rel.startsWith("..") || isAbsolute(rel)) return false;
  return true;
}

function toRelInsideDir(targetPath: string, rootDir: string): string | null {
  if (!isPathInsideDir(targetPath, rootDir)) return null;
  const absRoot = resolve(rootDir);
  const absTarget = isAbsolute(targetPath) ? resolve(targetPath) : resolve(absRoot, targetPath);
  return normalizeScopePath(relative(absRoot, absTarget));
}

/**
 * Evaluate a requested action deterministically against L0/L1/L2 boundaries.
 */
export function evaluatePermissionPolicy(input: PolicyEvalInput): PolicyDecision {
  // 1) Hard L2 checks FIRST — Lead can NEVER approve these.
  if (ALWAYS_L2_ACTIONS.has(input.actionKind)) {
    return {
      level: "L2",
      outcome: "require_user",
      reason: `高危或越界操作 (${input.actionKind}) 必须由用户单独授权，禁止负责人代批。`,
    };
  }

  if (input.command) {
    for (const pattern of L2_COMMAND_PATTERNS) {
      if (pattern.test(input.command)) {
        return {
          level: "L2",
          outcome: "require_user",
          reason: `命令命中 L2 高危规则（依赖安装/发布/系统修改）：${input.command.slice(0, 120)}`,
        };
      }
    }
  }

  // Check for cross-project / outside-workspace paths or sensitive files
  for (const target of input.targetPaths) {
    if (!isPathInsideDir(target, input.workspacePath)) {
      return {
        level: "L2",
        outcome: "require_user",
        reason: `路径越出隔离工作区（跨项目/宿主路径访问）：${target}`,
      };
    }
    const rel = toRelInsideDir(target, input.workspacePath);
    if (rel && isSensitiveProjectFile(rel)) {
      return {
        level: "L2",
        outcome: "require_user",
        reason: `涉及敏感凭据或导出配置文件：${rel}`,
      };
    }
  }

  // 2) Web research is strictly allowed only in read-only mode (Prompt Injection isolation)
  if (input.actionKind === "web_research") {
    if (!input.roleReadOnly && input.activeTask?.mode === "write") {
      return {
        level: "L0",
        outcome: "deny",
        reason: "防 Prompt Injection 隔离：代码写入阶段禁止直接联网调研，请在只读调研阶段或只读角色执行。",
        decidedBy: "host_policy",
      };
    }
    return {
      level: "L0",
      outcome: "allow",
      reason: "只读联网调研（L0 自动放行，摘录将标注为不可信外部来源）。",
      decidedBy: "host_policy",
    };
  }

  // 3) Read-only actions inside workspace -> L0 auto-allow
  if (
    input.actionKind === "file_read" ||
    input.actionKind === "godot_readonly" ||
    input.actionKind === "shell_readonly"
  ) {
    if (
      input.actionKind === "shell_readonly" &&
      input.command &&
      !L0_READONLY_COMMAND_PATTERNS.some((re) => re.test(input.command!.trim()))
    ) {
      return {
        level: "L0",
        outcome: "deny",
        reason: `命令不符合 L0 只读白名单：${input.command.slice(0, 120)}`,
        decidedBy: "host_policy",
      };
    }
    return {
      level: "L0",
      outcome: "allow",
      reason: "工作区内只读操作（L0 宿主策略自动放行）。",
      decidedBy: "host_policy",
    };
  }

  // 4) Mutating actions require non-readOnly role AND an approved plan
  if (input.roleReadOnly || input.activeTask?.mode === "read" || input.activeTask?.mode === "review") {
    return {
      level: "L0",
      outcome: "deny",
      reason: `角色 ${input.roleId} 当前处于只读/审查模式，禁止执行写入或变更操作 (${input.actionKind})。`,
      decidedBy: "host_policy",
    };
  }

  if (!input.approvedPlan || input.approvedPlan.status !== "approved") {
    return {
      level: "L0",
      outcome: "deny",
      reason: "当前没有已获用户确认的有效计划版本，禁止任何实施写入操作。",
      decidedBy: "host_policy",
    };
  }

  // 5) Write inside declared task fileScopes -> L0 auto-allow; adjacent file in workspace -> L1 Lead
  if (input.actionKind === "file_write") {
    const scopes = input.activeTask?.fileScopes ?? [];
    const relTargets = input.targetPaths
      .map((p) => toRelInsideDir(p, input.workspacePath))
      .filter((p): p is string => Boolean(p));
    const allInScope =
      relTargets.length > 0 &&
      scopes.length > 0 &&
      relTargets.every((rel) => scopes.some((s) => fileScopesOverlap(rel, s)));
    if (allInScope) {
      return {
        level: "L0",
        outcome: "allow",
        reason: "写入路径完全落在已确认计划的 fileScopes 内（L0 自动放行）。",
        decidedBy: "host_policy",
      };
    }
    return {
      level: "L1",
      outcome: "route_to_lead",
      reason: `目标文件超出当前任务声明的 fileScopes，需负责人进行 L1 扩界审批：${relTargets.join(", ")}`,
    };
  }

  if (input.actionKind === "godot_verify" || input.actionKind === "shell_build_test") {
    if (
      input.actionKind === "shell_build_test" &&
      input.command &&
      !L0_BUILD_TEST_COMMAND_PATTERNS.some((re) => re.test(input.command!.trim()))
    ) {
      return {
        level: "L1",
        outcome: "route_to_lead",
        reason: `非常规构建/测试命令，需负责人审批：${input.command.slice(0, 120)}`,
      };
    }
    return {
      level: "L0",
      outcome: "allow",
      reason: "已确认计划内的构建与受控验证操作（L0 自动放行）。",
      decidedBy: "host_policy",
    };
  }

  // 6) Remaining scoped project operations (scope_expansion, git_local, shell_arbitrary) -> L1 Lead
  return {
    level: "L1",
    outcome: "route_to_lead",
    reason: `操作 (${input.actionKind}) 需要外部负责人 L1 审批并经主进程二次校验。`,
  };
}

/**
 * Secondary host validation when the External Lead attempts to approve an L1 request.
 * Prevents Lead from approving L2 actions or acting while faulted.
 */
export function validateLeadApproval(
  actionKind: ApprovalActionKind,
  level: PermissionLevel,
  leadFaulted: boolean,
): { ok: boolean; error?: string } {
  if (leadFaulted) {
    return {
      ok: false,
      error: "负责人当前处于故障/失联状态，已冻结所有 L1 审批，请由用户接管处理。",
    };
  }
  if (level === "L2" || ALWAYS_L2_ACTIONS.has(actionKind)) {
    return {
      ok: false,
      error: `负责人无权审批 L2 操作 (${actionKind})，必须由用户亲自确认。`,
    };
  }
  return { ok: true };
}
