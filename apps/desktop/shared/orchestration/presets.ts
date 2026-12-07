/**
 * Built-in team presets and default circuit-breaker policy for X-agent 2.0 onboarding.
 * Allows single-tool or heterogeneous multi-tool setups with zero manual prompt authoring.
 */
import type {
  AgentToolId,
  CircuitBreakerConfig,
  RoleDefinition,
  TeamConfig,
  TeamPreset,
  TeamPresetId,
} from "./types";

export const DEFAULT_CIRCUIT_BREAKER_CONFIG: CircuitBreakerConfig = {
  maxConsecutiveSameError: 3,
  maxNoProgressReworks: 3,
  silentHeartbeatTimeoutMs: 10 * 60 * 1000,
};

export const TEAM_PRESETS: readonly TeamPreset[] = [
  {
    id: "single-tool-minimal",
    name: "单工具精简 3 角色组",
    description: "本机仅安装 1 款外部工具时的默认配置：同一工具以独立会话承担负责人、实现与独立审查验证。",
    recommendedTools: ["codex"],
    roles: [
      {
        id: "lead",
        name: "主程负责人",
        kind: "lead",
        responsibilities: "主持调研与讨论、制定方案与实施计划、仲裁技术分歧、处理 L1 审批并组织交付。",
      },
      {
        id: "implementer",
        name: "玩法与功能实现",
        kind: "implementer",
        responsibilities: "在已确认计划的文件范围内编写脚本、场景与配置改动，并提交自测说明。",
      },
      {
        id: "reviewer-qa",
        name: "独立审查与验收",
        kind: "reviewer",
        responsibilities: "在隔离会话中按验收标准审查 Diff、执行静态与运行期实测，绝不放过未验证项。",
        readOnly: true,
      },
    ],
  },
  {
    id: "dual-tool-standard",
    name: "双工具异构标准组",
    description: "异构交叉校验：架构与独立审查使用主工具，代码实现与测试验证使用第二工具，显著降低同源盲区。",
    recommendedTools: ["claude", "codex"],
    roles: [
      {
        id: "lead",
        name: "架构负责人",
        kind: "lead",
        responsibilities: "调研设计理论、输出多方案比选、拆解任务 DAG、制定分级验收标准并统筹交付。",
      },
      {
        id: "implementer",
        name: "主力实现工程师",
        kind: "implementer",
        responsibilities: "在隔离工作区内按计划实现核心逻辑、场景节点与测试脚本。",
      },
      {
        id: "reviewer",
        name: "独立代码审查",
        kind: "reviewer",
        responsibilities: "隔离上下文逐条核对需求规格、边界条件与代码质量，提出阻塞或改进项。",
        readOnly: true,
      },
      {
        id: "tester",
        name: "实机验证测试",
        kind: "tester",
        responsibilities: "运行 E1–E3 校验、玩家操作模拟与关键帧截图检查，确认存档隔离与零报错。",
      },
    ],
  },
  {
    id: "godot-gameplay-team",
    name: "Godot 玩法开发完整组",
    description: "面向中大型 Godot 4 玩法机制与跨场景系统的 5 角色团队配置。",
    recommendedTools: ["claude", "codex", "dsh"],
    roles: [
      {
        id: "lead",
        name: "主程负责人",
        kind: "lead",
        responsibilities: "把控玩法体验与架构一致性，主持 ≤5 轮讨论，输出方案比选、计划版本与最终交付汇总。",
      },
      {
        id: "gameplay-dev",
        name: "玩法脚本实现",
        kind: "implementer",
        responsibilities: "实现 GDScript/C# 核心状态机、物理/输入手感与战斗交互逻辑。",
      },
      {
        id: "scene-assets",
        name: "场景与资源治理",
        kind: "specialist",
        responsibilities: "维护 .tscn/.tres 场景结构、UI 布局、UID 引用完整性与资源导入参数。",
      },
      {
        id: "reviewer",
        name: "独立审查员",
        kind: "reviewer",
        responsibilities: "隔离审查 Diff、Godot 4.7 最佳实践符合度、性能风险与安全边界。",
        readOnly: true,
      },
      {
        id: "qa-tester",
        name: "实机与手感验证",
        kind: "tester",
        responsibilities: "编写并运行自动化测试、模拟玩家输入与视口抓帧，核验全部必需证据项。",
      },
    ],
  },
] as const;

/** Instantiate a concrete TeamConfig from a preset and available local tools. */
export function buildTeamFromPreset(
  projectPath: string,
  presetId: TeamPresetId,
  availableTools: AgentToolId[],
): TeamConfig {
  const preset =
    TEAM_PRESETS.find((p) => p.id === presetId) ?? TEAM_PRESETS[0]!;
  const pool: AgentToolId[] =
    availableTools.length > 0 ? availableTools : ["simulator"];
  const primary = pool[0]!;
  const secondary = pool[1] ?? primary;
  const tertiary = pool[2] ?? secondary;

  const roles: RoleDefinition[] = preset.roles.map((r) => {
    let toolId: AgentToolId = primary;
    if (r.kind === "implementer") toolId = secondary;
    else if (r.kind === "specialist") toolId = tertiary;
    else if (r.kind === "tester") toolId = secondary;
    else if (r.kind === "reviewer") toolId = primary;
    return {
      ...r,
      toolId,
    };
  });

  const lead = roles.find((r) => r.kind === "lead") ?? roles[0]!;
  return {
    projectPath,
    leadRoleId: lead.id,
    roles,
    presetId: preset.id,
    updatedAt: new Date().toISOString(),
  };
}
