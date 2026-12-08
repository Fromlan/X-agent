/**
 * X-agent 2.0 Authoritative Multi-Agent Orchestration Runtime (P1/P2/P3).
 * Owns the requirement state machine, strict serial delivery queue, Quick/Standard/Full
 * profiles, Hotfix shelving, L0/L1/L2 permission engine, structured MCP control plane,
 * per-writer Task Sandbox parallelism, debiased review isolation, Godot E1-E4 verification,
 * Godot-safe three-way merge & atomic delivery checkpoints, crash recovery requiring manual
 * resume, circuit breakers, and explicit-confirmation three-tier memory sedimentation.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type {
  AgentToolId,
  ApprovalRequest,
  CircuitBreakerConfig,
  ConnectorApprovalRequest,
  ConnectorEvent,
  DeliveryRecord,
  DesignOptionsSubmission,
  DiscussionMessage,
  EnvironmentHealthReport,
  EscalationSubmission,
  ExecutionAttempt,
  ExecutionProfile,
  HandoffPackage,
  MemberRuntimeStatus,
  MemoryProposalInput,
  OrchestrationEvent,
  OrchestrationEventType,
  OrchestrationSnapshot,
  PlanSubmissionInput,
  PlanTask,
  PlanVersion,
  RequirementRecord,
  RequirementState,
  ReviewVerdict,
  ReviewVerdictSubmission,
  RoleDefinition,
  TaskResultSubmission,
  TeamConfig,
  TeamPresetId,
  TeamPostMessageInput,
  VerificationEvidence,
} from "../../shared/orchestration";
import {
  buildTeamFromPreset,
  TEAM_PRESETS,
  validateDesignOptionsSubmission,
  validatePlanSubmission,
  validateReviewVerdictSubmission,
} from "../../shared/orchestration";
import {
  AttemptEventFence,
  createConnectorRegistry,
  reconcileOrphanProcesses,
  redactSensitiveText,
  terminateAllManagedProcesses,
  type ActiveConnectorAttempt,
  type ConnectorRegistry,
} from "../connectors";
import { GodotDocsService } from "../knowledge/godot-docs-service";
import {
  applyVerifiedDelivery,
  createDeliveryCheckpoint,
  prepareGodotSafeThreeWayMerge,
  restoreDeliveryCheckpoint,
} from "../workspaces/delivery-manager";
import {
  buildCrossToolHandoffPackage,
  computeDirectoryDiff,
  computeDirectoryDigest,
  WorkspaceManager,
} from "../workspaces/workspace-manager";
import {
  evaluateDeliveryGate,
  runGodotE1Verification,
  runGodotRuntimeEvidence,
  type EditorBindingCheck,
} from "../verification/godot-verifier";
import {
  rebuildGodotUidCacheAndImport,
  type RuntimePlaytestSpec,
} from "../verification/godot-runtime-harness";
import {
  createInitialCircuitBreakerState,
  evaluateSoftThresholdAlerts,
  recordFailureForCircuitBreaker,
  recordReworkProgress,
  recordSilentTimeoutTrip,
  resetCircuitBreaker,
} from "./circuit-breaker";
import { routeTeamMessage } from "./discussion-router";
import { McpControlPlaneServer, type ScopedAttemptToken } from "./mcp-control-plane";
import { MemoryManager } from "./memory-manager";
import { evaluatePermissionPolicy, validateLeadApproval } from "./policy-engine";
import { getXAgent2DataRoot, OrchestrationStore } from "./store";

export type OrchestrationRuntimeOptions = {
  dbPath?: string;
  dataRoot?: string;
  workspaceRoot?: string;
  checkpointRoot?: string;
  godotDocsRoot?: string;
  projectMemoryPrivateMode?: boolean;
  connectors?: ConnectorRegistry;
  /** Callback to inspect whether formal project's Godot editor has unsaved scenes. */
  checkFormalEditorUnsaved?: (projectPath: string) => Promise<boolean>;
  /** Callback to reload formal project's Godot editor after verified delivery. */
  notifyFormalEditorDelivered?: (projectPath: string) => Promise<void>;
};

export type SnapshotListener = (snapshot: OrchestrationSnapshot) => void;

/** Only one requirement occupies the delivery queue, including while waiting for a decision. */
function occupiesQueue(r: RequirementRecord): boolean {
  return r.state !== "QUEUED" && r.state !== "ARCHIVED" && r.state !== "ABORTED" && r.state !== "SHELVED";
}

const ACTIVE_EXECUTION_STATES: ReadonlySet<RequirementState> = new Set([
  "RESEARCH_DISCUSSING",
  "IMPLEMENTING",
  "VERIFYING",
  "REWORKING",
  "JOINT_DIAGNOSIS",
  "MERGING_DELIVERING",
]);

/** Build a clean, debiased prompt for independent review (strips implementer chatter & thoughts). */
export function buildDebiasedReviewPrompt(input: {
  requirement: RequirementRecord;
  plan: PlanVersion;
  diffSummary: string;
  evidenceSummary: string;
}): string {
  const criteriaText = input.plan.acceptanceCriteria
    .map((c) => `- [${c.id}] (${c.level}${c.required ? ", 必需" : ""}): ${c.description} — 验证方式：${c.verificationMethod}`)
    .join("\n");

  const chosenOpt = input.requirement.designDecision?.options.find(
    (o) => o.id === input.requirement.designDecision?.selectedOptionId,
  );

  return [
    "你是独立审查员（全新隔离会话，已刻意剥离实现者过程辩解与思维链）。",
    "请仅依据下方原始需求、已确认方案、验收标准、实际差异与实测证据独立评估，并通过 MCP `submit_review_verdict` 提交结构化审查结论。",
    "",
    `## 原始需求\n标题：${input.requirement.title}\n描述：${input.requirement.description}`,
    chosenOpt
      ? `\n## 已确认设计方案\n${chosenOpt.title}：${chosenOpt.summary}\n玩法体验目标：${chosenOpt.gameplayExperience}`
      : "",
    `\n## 当前候选版本摘要\n${input.requirement.candidate?.candidateDigest ?? "unknown"}`,
    `\n## 验收标准（必须逐条映射到 specCoverage）\n${criteriaText}`,
    `\n## 实际工程差异\n${input.diffSummary || "(无文件变化)"}`,
    `\n## 已有实测证据\n${input.evidenceSummary || "(暂无实测证据)"}`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** Main-process X-agent 2.0 orchestration coordinator. */
export class OrchestrationRuntime {
  readonly store: OrchestrationStore;
  readonly godotDocs: GodotDocsService;
  readonly workspaces: WorkspaceManager;
  readonly memory: MemoryManager;
  readonly connectors: ConnectorRegistry;
  readonly mcpServer: McpControlPlaneServer;

  private readonly dataRoot: string;
  private readonly checkpointRoot: string;
  private readonly checkFormalEditorUnsaved?: (projectPath: string) => Promise<boolean>;
  private readonly notifyFormalEditorDelivered?: (projectPath: string) => Promise<void>;

  private projectPath: string | null = null;
  private awaitingManualResume = false;
  private recoveredOrphans: OrchestrationSnapshot["recoveredOrphans"] = [];
  private environment: EnvironmentHealthReport | null = null;
  private listeners = new Set<SnapshotListener>();

  private activeAttempts = new Map<string, ActiveConnectorAttempt>();
  private taskFences = new Map<string, AttemptEventFence>();
  private memberStates = new Map<string, MemberRuntimeStatus>();
  private pausedRoles = new Set<string>();
  private pendingConnectorApprovals = new Map<
    string,
    { attemptId: string; connectorRequestId: string }
  >();

  constructor(options: OrchestrationRuntimeOptions = {}) {
    this.dataRoot = options.dataRoot ?? getXAgent2DataRoot();
    this.checkpointRoot =
      options.checkpointRoot ?? join(this.dataRoot, "delivery-checkpoints");
    this.store = new OrchestrationStore(
      options.dbPath ?? join(this.dataRoot, "orchestration.db"),
    );
    this.godotDocs = new GodotDocsService(options.godotDocsRoot);
    this.workspaces = new WorkspaceManager(options.workspaceRoot);
    this.memory = new MemoryManager(
      this.store,
      this.dataRoot,
      options.projectMemoryPrivateMode,
    );
    this.connectors = options.connectors ?? createConnectorRegistry();
    this.checkFormalEditorUnsaved = options.checkFormalEditorUnsaved;
    this.notifyFormalEditorDelivered = options.notifyFormalEditorDelivered;

    this.mcpServer = new McpControlPlaneServer(this.store, this.godotDocs, {
      getAvailableRoles: (reqId) => this.getAvailableRoleSets(reqId),
      getConfirmedContext: (scope) => this.buildConfirmedContext(scope),
      onTeamPostMessage: (scope, input) => this.handleMcpPostMessage(scope, input),
      onSubmitDesignOptions: (scope, input) => this.handleMcpDesignOptions(scope, input),
      onSubmitPlan: (scope, input) => this.handleMcpPlan(scope, input),
      onSubmitTaskResult: (scope, input) => this.handleMcpTaskResult(scope, input),
      onSubmitReviewVerdict: (scope, input) => this.handleMcpReviewVerdict(scope, input),
      onRequestEscalation: (scope, input) => this.handleMcpEscalation(scope, input),
    });
  }

  /** Subscribe to live snapshot broadcasts for the desktop renderer. */
  onSnapshot(listener: SnapshotListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emitSnapshot(): void {
    if (this.listeners.size === 0) return;
    const snap = this.getSnapshot();
    for (const l of this.listeners) {
      try {
        l(snap);
      } catch {
        // isolate renderer listener errors
      }
    }
  }

  /**
   * Boot the orchestration runtime: start scoped MCP control plane, reconcile any
   * persisted in-flight processes after crash/restart, and lock execution until user
   * explicitly clicks "继续执行" if interrupted work exists.
   */
  async boot(options: { projectPath?: string } = {}): Promise<void> {
    if (options.projectPath) this.projectPath = resolve(options.projectPath);

    await this.mcpServer.start();

    // 1) Reconcile any persisted in-flight processes using pid + processCreateTime
    const inflight = this.store.listInflightProcesses();
    if (inflight.length > 0) {
      const reconciled = await reconcileOrphanProcesses(
        inflight.map((p) => ({
          attemptId: p.attemptId,
          pid: p.pid,
          processCreateTime: p.processCreateTime,
        })),
      );
      this.recoveredOrphans = reconciled.map((r) => ({
        attemptId: r.attemptId,
        pid: r.pid,
        cleaned: r.cleaned,
        note: r.note,
      }));
      for (const r of reconciled) {
        const procRec = inflight.find((p) => p.attemptId === r.attemptId);
        if (r.cleaned) {
          this.store.clearInflightProcess(r.attemptId);
        }
        if (procRec) {
          this.store.appendEvent({
            timestamp: new Date().toISOString(),
            traceId: `boot-${randomUUID().slice(0, 8)}`,
            requirementId: procRec.requirementId,
            roleId: procRec.roleId,
            attemptId: r.attemptId,
            type: "orphan_reconciled",
            summary: r.note,
            payload: { pid: r.pid, cleaned: r.cleaned, wasAlive: r.wasAlive },
          });
        }
      }
    }

    // 2) Inspect persisted requirements: mark interrupted attempts orphaned & require manual Resume
    const allReqs = this.store.listRequirements();
    let needsManualResume = false;
    for (const req of allReqs) {
      const orphaned = this.store.markRunningAttemptsOrphaned(req);
      if (orphaned.length > 0) {
        req.updatedAt = new Date().toISOString();
        this.store.saveRequirement(req);
        needsManualResume = true;
      }
      if (ACTIVE_EXECUTION_STATES.has(req.state)) {
        needsManualResume = true;
      }
    }
    this.awaitingManualResume = needsManualResume;
    this.syncMemberStatuses();
    this.emitSnapshot();
  }

  /** Gracefully shut down MCP server, all managed external subprocesses, and SQLite. */
  async dispose(): Promise<void> {
    await this.cancelActiveAttempts();
    await terminateAllManagedProcesses();
    await this.mcpServer.stop();
    this.store.close();
  }

  /** Stop connector work if the renderer can no longer supervise it. */
  async cancelActiveAttempts(): Promise<void> {
    const cancellations = Array.from(this.activeAttempts.values()).map((a) =>
      a.cancel("host_shutdown").catch(() => {}),
    );
    await Promise.all(cancellations);
    this.activeAttempts.clear();
  }

  /** Expose only activity, without project paths or task details. */
  get running(): boolean {
    return this.activeAttempts.size > 0;
  }

  /** Bind the active project folder and auto-provision a default preset team if none exists. */
  setProjectPath(projectPath: string | null): OrchestrationSnapshot {
    this.projectPath = projectPath ? resolve(projectPath) : null;
    if (this.projectPath && !this.store.getTeamConfig(this.projectPath)) {
      const detectedTools: AgentToolId[] = (this.environment?.tools ?? [])
        .filter((t) => t.installed && t.toolId !== "simulator")
        .map((t) => t.toolId);
      const preset: TeamPresetId =
        detectedTools.length >= 2 ? "dual-tool-standard" : "single-tool-minimal";
      const team = buildTeamFromPreset(
        this.projectPath,
        preset,
        detectedTools.length > 0 ? detectedTools : ["simulator"],
      );
      this.store.saveTeamConfig(team);
    }
    this.syncMemberStatuses();
    this.emitSnapshot();
    return this.getSnapshot();
  }

  /** Run zero-inference local environment health check across CLIs, Git, Godot, FFmpeg, SQLite. */
  async probeEnvironment(includeSimulator = true): Promise<EnvironmentHealthReport> {
    this.environment = await this.connectors.probeEnvironment({ includeSimulator });
    this.emitSnapshot();
    return this.environment;
  }

  /** Apply a built-in role preset template to the current project. */
  applyTeamPreset(
    projectPath: string,
    presetId: TeamPresetId,
    tools?: AgentToolId[],
  ): TeamConfig {
    const abs = resolve(projectPath);
    const pool =
      tools && tools.length > 0
        ? tools
        : (this.environment?.tools ?? [])
            .filter((t) => t.installed && t.toolId !== "simulator")
            .map((t) => t.toolId);
    const config = buildTeamFromPreset(
      abs,
      presetId,
      pool.length > 0 ? pool : ["simulator"],
    );
    this.store.saveTeamConfig(config);
    this.syncMemberStatuses();
    this.emitSnapshot();
    return config;
  }

  /** Save custom user-configured team roles, Lead selection, and agent bindings. */
  saveTeamConfig(config: TeamConfig): TeamConfig {
    const normalized: TeamConfig = {
      ...config,
      projectPath: resolve(config.projectPath),
      updatedAt: new Date().toISOString(),
    };
    this.store.saveTeamConfig(normalized);
    this.syncMemberStatuses();
    this.emitSnapshot();
    return normalized;
  }

  /** User-only action: swap a role's bound external agent (also recovers quota/fault state). */
  swapRoleAgent(
    projectPath: string,
    roleId: string,
    newToolId: AgentToolId,
    newModel?: string,
  ): { ok: boolean; team?: TeamConfig; error?: string } {
    const team = this.store.getTeamConfig(resolve(projectPath));
    if (!team) return { ok: false, error: "当前项目未配置团队角色。" };
    const role = team.roles.find((r) => r.id === roleId);
    if (!role) return { ok: false, error: `角色不存在：${roleId}` };

    const oldTool = role.toolId;
    role.toolId = newToolId;
    if (newModel !== undefined) role.model = newModel;
    team.updatedAt = new Date().toISOString();
    this.store.saveTeamConfig(team);

    const active = this.getActiveRequirement();
    if (active) {
      if (roleId === team.leadRoleId && active.leadFaulted) {
        active.leadFaulted = false;
        active.updatedAt = new Date().toISOString();
        this.store.saveRequirement(active);
      }
      this.appendEvent(active.id, "agent_swapped", `用户将角色 ${roleId} 的外部工具从 ${oldTool} 更换为 ${newToolId}`, {
        roleId,
        oldTool,
        newToolId,
      });
    }

    const ms = this.memberStates.get(roleId);
    if (ms) {
      ms.toolId = newToolId;
      ms.state = "idle";
      ms.lastError = undefined;
    }
    this.emitSnapshot();
    return { ok: true, team };
  }

  /** Update circuit breaker & soft alert thresholds. */
  updateCircuitBreakerConfig(patch: Partial<CircuitBreakerConfig>): CircuitBreakerConfig {
    const current = this.store.getCircuitBreakerConfig();
    const next = { ...current, ...patch };
    this.store.saveCircuitBreakerConfig(next);
    this.emitSnapshot();
    return next;
  }

  /**
   * Explicit user click on "继续执行" after crash/restart.
   * Unlocks inference while preserving all pending design/plan/approval waits.
   */
  resumeAfterRestart(): { ok: boolean; awaitingManualResume: boolean } {
    this.awaitingManualResume = false;
    const active = this.getActiveRequirement();
    if (active) {
      this.appendEvent(active.id, "requirement_resumed", "用户确认重启后「继续执行」，已恢复调度现场。", {
        state: active.state,
      });
    }
    this.emitSnapshot();
    return { ok: true, awaitingManualResume: false };
  }

  // ── Requirement Queue, Profiles, Shelving & Pre-Research ─────────────────

  /**
   * Enqueue a new requirement. Strictly respects serial delivery: if another requirement
   * is active (including AWAITING_USER_CONFIRMATION), the new item remains QUEUED.
   */
  enqueueRequirement(input: {
    projectPath?: string;
    title: string;
    description: string;
    profile?: ExecutionProfile;
    isHotfix?: boolean;
  }): { ok: boolean; requirement?: RequirementRecord; error?: string } {
    const project = input.projectPath ?? this.projectPath;
    if (!project?.trim()) return { ok: false, error: "请先选择项目目录。" };
    const targetProject = resolve(project);
    if (!input.title.trim()) return { ok: false, error: "需求标题不能为空。" };

    const existing = this.store.listRequirements(targetProject);
    const maxOrder = existing.reduce((m, r) => Math.max(m, r.queueOrder), 0);
    const hasActive = existing.some(occupiesQueue);

    const now = new Date().toISOString();
    const initialState: RequirementState = hasActive ? "QUEUED" : "RESEARCH_DISCUSSING";
    const req: RequirementRecord = {
      id: `req-${randomUUID().slice(0, 8)}`,
      projectPath: targetProject,
      title: input.title.trim(),
      description: input.description.trim(),
      profile: input.profile ?? "standard",
      state: initialState,
      queueOrder: input.isHotfix ? 0 : maxOrder + 1,
      isHotfix: input.isHotfix,
      plans: [],
      attempts: [],
      sandboxes: [],
      evidence: [],
      reviews: [],
      deliveries: [],
      circuitBreaker: createInitialCircuitBreakerState(),
      createdAt: now,
      updatedAt: now,
    };

    this.store.recordStateAndEvent(req, {
      timestamp: now,
      traceId: `tr-${req.id}`,
      requirementId: req.id,
      type: "requirement_enqueued",
      summary: `入队需求「${req.title}」（轨道=${req.profile}，初始状态=${req.state}）`,
      payload: { profile: req.profile, state: req.state, isHotfix: Boolean(req.isHotfix) },
    });

    this.emitSnapshot();
    return { ok: true, requirement: req };
  }

  /**
   * User-only controlled escape hatch: shelve current active requirement (`SHELVED`)
   * and immediately start an urgent Quick-profile hotfix.
   */
  async shelveCurrentForHotfix(input: {
    title: string;
    description: string;
  }): Promise<{ ok: boolean; shelvedId?: string; hotfix?: RequirementRecord; error?: string }> {
    const active = this.getActiveRequirement();
    if (!active) {
      const created = this.enqueueRequirement({
        title: input.title,
        description: input.description,
        profile: "quick",
        isHotfix: true,
      });
      return { ok: created.ok, hotfix: created.requirement, error: created.error };
    }

    await this.cancelRequirementAttempts(active.id, "shelved_for_hotfix");
    active.previousActiveState = active.state;
    active.state = "SHELVED";
    active.pauseReason = `因紧急插队需求「${input.title}」由用户搁置，恢复时将检查基线变化。`;
    active.updatedAt = new Date().toISOString();

    this.store.recordStateAndEvent(active, {
      timestamp: active.updatedAt,
      traceId: `tr-${active.id}`,
      requirementId: active.id,
      type: "requirement_shelved",
      summary: `当前需求「${active.title}」已搁置（保留候选现场），准备执行紧急热修。`,
      payload: { previousState: active.previousActiveState },
    });

    const created = this.enqueueRequirement({
      projectPath: active.projectPath,
      title: input.title,
      description: input.description,
      profile: "quick",
      isHotfix: true,
    });
    return { ok: created.ok, shelvedId: active.id, hotfix: created.requirement, error: created.error };
  }

  /** Resume a previously shelved requirement; automatically marks stale evidence if formal base changed. */
  resumeShelvedRequirement(requirementId: string): { ok: boolean; baselineChanged?: boolean; error?: string } {
    const req = this.store.getRequirement(requirementId);
    if (!req || req.state !== "SHELVED") {
      return { ok: false, error: "仅可恢复处于 SHELVED（搁置）状态的需求。" };
    }
    const otherActive = this.getActiveRequirement(req.projectPath);
    if (otherActive && otherActive.id !== req.id) {
      return { ok: false, error: `仍有活跃需求「${otherActive.title}」未归档，无法恢复。` };
    }

    let baselineChanged = false;
    if (req.candidate && existsSync(req.projectPath)) {
      const liveFp = computeDirectoryDigest(req.projectPath);
      if (liveFp !== req.candidate.baseFingerprint) {
        baselineChanged = true;
        this.invalidateCandidateEvidence(req, "正式工程基线在搁置期间发生变化，所有旧证据标为已过期。");
      }
    }

    req.state = baselineChanged
      ? "VERIFYING"
      : (req.previousActiveState ?? "RESEARCH_DISCUSSING");
    req.previousActiveState = undefined;
    req.pauseReason = undefined;
    req.updatedAt = new Date().toISOString();

    this.store.recordStateAndEvent(req, {
      timestamp: req.updatedAt,
      traceId: `tr-${req.id}`,
      requirementId: req.id,
      type: "requirement_resumed",
      summary: `恢复搁置需求「${req.title}」→ ${req.state}${baselineChanged ? "（检测到正式基线变化，需重新验证）" : ""}`,
      payload: { state: req.state, baselineChanged },
    });

    this.emitSnapshot();
    return { ok: true, baselineChanged };
  }

  /**
   * Optional read-only pre-research escape hatch: permitted ONLY when current active
   * requirement is in AWAITING_USER_CONFIRMATION and explicitly requested by the user.
   */
  enableReadOnlyPreResearch(queuedRequirementId: string): { ok: boolean; error?: string } {
    const target = this.store.getRequirement(queuedRequirementId);
    if (!target || target.state !== "QUEUED") {
      return { ok: false, error: "仅可对 QUEUED 队列中的下一项开启只读预调研。" };
    }
    const active = this.getActiveRequirement(target.projectPath);
    if (!active || active.state !== "AWAITING_USER_CONFIRMATION") {
      return {
        ok: false,
        error: "仅当当前需求处于「待用户确认」阶段时，才允许对下一项开展只读预调研。",
      };
    }

    target.preResearchOnly = true;
    target.preResearchBaseRef = active.candidate?.baseFingerprint;
    target.updatedAt = new Date().toISOString();
    this.store.recordStateAndEvent(target, {
      timestamp: target.updatedAt,
      traceId: `tr-${target.id}`,
      requirementId: target.id,
      type: "requirement_state_changed",
      summary: `已为队列需求「${target.title}」开启只读预调研（严禁派工或改文件）。`,
      payload: { preResearchOnly: true },
    });
    this.emitSnapshot();
    return { ok: true };
  }

  // ── User Directives, Design Choice, Plan Approval & Core Scope Change ────

  /**
   * Submit a user instruction: routed strictly to Lead (never bypassing Lead to dispatch members).
   */
  sendUserDirectiveToLead(
    requirementId: string,
    content: string,
  ): { ok: boolean; message?: DiscussionMessage; error?: string } {
    const req = this.store.getRequirement(requirementId);
    if (!req) return { ok: false, error: "需求不存在。" };
    const team = this.getTeamForProject(req.projectPath);
    const routed = routeTeamMessage({
      requirementId,
      senderRoleId: "user",
      senderKind: "user",
      leadRoleId: team.leadRoleId,
      validRoleIds: new Set(team.roles.map((r) => r.id)),
      existingMessages: this.store.listDiscussions(requirementId),
      payload: {
        intent: "user_directive",
        mentions: [team.leadRoleId],
        summary: content.slice(0, 120),
        body: content,
        refs: [],
      },
      traceId: `tr-${requirementId}`,
    });
    if (!routed.ok || !routed.message) return { ok: false, error: routed.error };
    this.store.saveDiscussion(routed.message);
    this.appendEvent(requirementId, "discussion_posted", `用户向负责人发出指令：${routed.message.summary}`, {
      messageId: routed.message.id,
      mentions: routed.message.mentions,
    });
    this.emitSnapshot();
    return { ok: true, message: routed.message };
  }

  /**
   * Soft UX override (§3): user cannot directly assign tasks to members,
   * but may pause a single member or send a transparent correction nudge copied to Lead.
   */
  async pauseMember(roleId: string): Promise<{ ok: boolean }> {
    this.pausedRoles.add(roleId);
    for (const [attId, att] of this.activeAttempts.entries()) {
      const active = this.getActiveRequirement();
      const rec = active?.attempts.find((a) => a.attemptId === attId);
      if (rec && rec.roleId === roleId) {
        await att.cancel("user_paused_member");
      }
    }
    const ms = this.memberStates.get(roleId);
    if (ms) ms.state = "paused";
    const active = this.getActiveRequirement();
    if (active) {
      this.appendEvent(active.id, "member_paused", `用户暂停了成员 ${roleId}`, { roleId });
    }
    this.emitSnapshot();
    return { ok: true };
  }

  resumeMember(roleId: string): { ok: boolean } {
    this.pausedRoles.delete(roleId);
    const ms = this.memberStates.get(roleId);
    if (ms && ms.state === "paused") ms.state = "idle";
    this.emitSnapshot();
    return { ok: true };
  }

  nudgeMember(
    requirementId: string,
    targetRoleId: string,
    note: string,
  ): { ok: boolean; message?: DiscussionMessage; error?: string } {
    const req = this.store.getRequirement(requirementId);
    if (!req) return { ok: false, error: "需求不存在。" };
    const team = this.getTeamForProject(req.projectPath);
    if (!team.roles.some((r) => r.id === targetRoleId)) {
      return { ok: false, error: `未知角色：${targetRoleId}` };
    }
    const mentions = Array.from(new Set([targetRoleId, team.leadRoleId]));
    const msg: DiscussionMessage = {
      id: `msg-${randomUUID().slice(0, 10)}`,
      requirementId,
      senderRoleId: "user",
      senderKind: "user",
      mentions,
      intent: "user_nudge",
      summary: `[人工纠偏备注 → ${targetRoleId}] ${note.slice(0, 100)}`,
      body: note,
      refs: [],
      createdAt: new Date().toISOString(),
      traceId: `tr-${requirementId}`,
    };
    this.store.saveDiscussion(msg);
    this.appendEvent(requirementId, "member_nudged", msg.summary, {
      targetRoleId,
      copiedToLead: team.leadRoleId,
    });
    this.emitSnapshot();
    return { ok: true, message: msg };
  }

  /** Lead submits structured design option comparison -> moves requirement to AWAITING_DESIGN_CHOICE. */
  submitDesignOptions(
    requirementId: string,
    raw: unknown,
  ): { ok: boolean; errors?: string[] } {
    const req = this.store.getRequirement(requirementId);
    if (!req) return { ok: false, errors: ["需求不存在。"] };
    if (req.leadFaulted) return { ok: false, errors: ["负责人故障期间禁止推进设计方案。"] };

    const minOpts = req.profile === "full" ? 2 : 1;
    const v = validateDesignOptionsSubmission(raw, minOpts);
    if (!v.ok) return { ok: false, errors: v.errors };

    req.designDecision = {
      requirementId,
      options: v.value.options,
      recommendationRationale: v.value.recommendationRationale,
      sources: v.value.sources,
    };
    req.state = "AWAITING_DESIGN_CHOICE";
    req.updatedAt = new Date().toISOString();

    this.store.recordStateAndEvent(req, {
      timestamp: req.updatedAt,
      traceId: `tr-${req.id}`,
      requirementId: req.id,
      type: "design_options_submitted",
      summary: `负责人提交了 ${v.value.options.length} 个备选设计方案，等待用户选择。`,
      payload: { optionIds: v.value.options.map((o) => o.id) },
    });
    this.emitSnapshot();
    return { ok: true };
  }

  /** User selects a design option -> unlocks Lead plan drafting. */
  selectDesignOption(requirementId: string, optionId: string): { ok: boolean; error?: string } {
    const req = this.store.getRequirement(requirementId);
    if (!req || !req.designDecision) return { ok: false, error: "当前无待选设计方案。" };
    const found = req.designDecision.options.find((o) => o.id === optionId);
    if (!found) return { ok: false, error: `方案不存在：${optionId}` };

    req.designDecision.selectedOptionId = optionId;
    req.designDecision.decidedAt = new Date().toISOString();
    req.designDecision.decidedBy = "user";
    req.state = "AWAITING_PLAN_APPROVAL";
    req.updatedAt = new Date().toISOString();

    this.store.recordStateAndEvent(req, {
      timestamp: req.updatedAt,
      traceId: `tr-${req.id}`,
      requirementId: req.id,
      type: "design_selected",
      summary: `用户选定设计方案「${found.title}」，等待负责人提交实施计划。`,
      payload: { optionId, title: found.title },
    });
    this.emitSnapshot();
    return { ok: true };
  }

  /** Lead submits versioned implementation plan; supersedes older plans & invalidates prior approvals. */
  submitPlan(
    requirementId: string,
    createdByRoleId: string,
    raw: unknown,
  ): { ok: boolean; planVersion?: number; errors?: string[] } {
    const req = this.store.getRequirement(requirementId);
    if (!req) return { ok: false, errors: ["需求不存在。"] };
    if (req.leadFaulted) return { ok: false, errors: ["负责人故障期间禁止提交新计划。"] };
    if (req.preResearchOnly && req.state === "QUEUED") {
      return { ok: false, errors: ["只读预调研阶段禁止生成可执行实施计划。"] };
    }

    const roles = this.getAvailableRoleSets(requirementId);
    const v = validatePlanSubmission(raw, roles.all, roles.unavailable);
    if (!v.ok) return { ok: false, errors: v.errors };

    // Mark all prior plans superseded so old approvals NEVER stay valid
    for (const old of req.plans) {
      if (old.status === "draft" || old.status === "approved") {
        old.status = "superseded";
      }
    }

    const nextVersion = req.plans.reduce((m, p) => Math.max(m, p.version), 0) + 1;
    const plan: PlanVersion = {
      version: nextVersion,
      requirementId,
      profile: v.value.profile,
      summary: v.value.summary,
      tasks: v.value.tasks.map((t) => ({ ...t, status: "pending" })),
      acceptanceCriteria: v.value.acceptanceCriteria,
      verificationPlan: v.value.verificationPlan,
      status: "draft",
      createdByRoleId,
      createdAt: new Date().toISOString(),
    };
    req.plans.push(plan);
    req.activePlanVersion = nextVersion;
    req.profile = v.value.profile;
    req.state = "AWAITING_PLAN_APPROVAL";
    req.updatedAt = new Date().toISOString();

    this.store.recordStateAndEvent(req, {
      timestamp: req.updatedAt,
      traceId: `tr-${req.id}`,
      requirementId: req.id,
      planVersion: nextVersion,
      roleId: createdByRoleId,
      type: "plan_submitted",
      summary: `提交实施计划 v${nextVersion}（${plan.tasks.length} 个任务），等待用户确认。`,
      payload: { version: nextVersion, taskCount: plan.tasks.length },
    });
    this.emitSnapshot();
    return { ok: true, planVersion: nextVersion };
  }

  /** User confirms the exact current plan version -> creates candidate workspace & opens IMPLEMENTING. */
  async approvePlan(
    requirementId: string,
    planVersion: number,
  ): Promise<{ ok: boolean; error?: string }> {
    const req = this.store.getRequirement(requirementId);
    if (!req) return { ok: false, error: "需求不存在。" };
    if (req.activePlanVersion !== planVersion) {
      return { ok: false, error: `计划版本 v${planVersion} 已失效，请确认当前最新版本 v${req.activePlanVersion}。` };
    }
    const plan = req.plans.find((p) => p.version === planVersion);
    if (!plan || plan.status !== "draft") {
      return { ok: false, error: "当前计划状态不可批准。" };
    }

    // Ensure isolated candidate workspace exists before any implementation task starts
    if (!req.candidate && existsSync(req.projectPath)) {
      req.candidate = await this.workspaces.createCandidateWorkspace(req.projectPath, req.id);
    }

    plan.status = "approved";
    plan.approvedAt = new Date().toISOString();
    plan.approvedBy = "user";
    req.state = "IMPLEMENTING";
    req.updatedAt = new Date().toISOString();

    this.store.recordStateAndEvent(req, {
      timestamp: req.updatedAt,
      traceId: `tr-${req.id}`,
      requirementId: req.id,
      planVersion,
      type: "plan_approved",
      summary: `用户确认实施计划 v${planVersion}，已建立隔离候选工作区并允许实施。`,
      payload: {
        planVersion,
        candidatePath: req.candidate?.candidatePath,
        excludedSensitiveFiles: req.candidate?.excludedSensitiveFiles ?? [],
      },
    });
    this.emitSnapshot();
    return { ok: true };
  }

  /**
   * Core requirement / design change (§2):
   * Immediately halts all running team tasks, preserves workspace state, revokes old plan
   * execution authority, and resets to RESEARCH_DISCUSSING for fresh design & plan confirmation.
   */
  async requestCoreRequirementChange(
    requirementId: string,
    newDescription: string,
  ): Promise<{ ok: boolean; error?: string }> {
    const req = this.store.getRequirement(requirementId);
    if (!req) return { ok: false, error: "需求不存在。" };

    await this.cancelRequirementAttempts(requirementId, "core_requirement_changed");

    for (const plan of req.plans) {
      if (plan.status === "approved" || plan.status === "draft") {
        plan.status = "revoked";
      }
    }
    for (const d of req.deliveries) {
      d.confirmationEligible = false;
    }

    req.description = `${req.description}\n\n[重大需求变更 ${new Date().toISOString()}]\n${newDescription.trim()}`;
    req.designDecision = undefined;
    req.state = "RESEARCH_DISCUSSING";
    req.circuitBreaker = resetCircuitBreaker(req.circuitBreaker);
    req.updatedAt = new Date().toISOString();

    this.store.recordStateAndEvent(req, {
      timestamp: req.updatedAt,
      traceId: `tr-${req.id}`,
      requirementId: req.id,
      type: "plan_revoked",
      summary: "用户变更核心需求：全队已暂停、现场保留、旧计划执行资格已撤销，重新进入调研与多方案比选。",
      payload: { newDescription: newDescription.trim() },
    });
    this.emitSnapshot();
    return { ok: true };
  }

  // ── Task Scheduling, Per-Writer Sandbox Dispatch & Attempt Lifecycle ─────

  /** Return all tasks in the current approved plan whose dependencies are completed. */
  getReadyTasks(requirementId: string): PlanTask[] {
    const req = this.store.getRequirement(requirementId);
    if (!req || req.state !== "IMPLEMENTING" || req.leadFaulted || this.awaitingManualResume) {
      return [];
    }
    const plan = this.getActiveApprovedPlan(req);
    if (!plan) return [];

    const completed = new Set(plan.tasks.filter((t) => t.status === "completed").map((t) => t.id));
    return plan.tasks.filter(
      (t) =>
        t.status === "pending" &&
        !this.pausedRoles.has(t.assigneeRoleId) &&
        t.dependsOn.every((dep) => completed.has(dep)),
    );
  }

  /**
   * Dispatch ready tasks from the approved plan.
   * Enforces:
   *   - Zero execution without approved plan or while awaiting manual Resume or Lead faulted
   *   - Concurrent write tasks (2+) ALWAYS run in separate per-writer Task Sandboxes
   *   - Same-file tasks are strictly serialized by DAG validation
   *   - Debiased isolated prompts for independent review tasks
   */
  async dispatchReadyTasks(
    requirementId: string,
  ): Promise<{ ok: boolean; dispatchedAttemptIds: string[]; error?: string }> {
    if (this.awaitingManualResume) {
      return { ok: false, dispatchedAttemptIds: [], error: "应用重启恢复中，请先点击「继续执行」。" };
    }
    const req = this.store.getRequirement(requirementId);
    if (!req) return { ok: false, dispatchedAttemptIds: [], error: "需求不存在。" };
    if (req.leadFaulted) {
      return { ok: false, dispatchedAttemptIds: [], error: "负责人故障，已冻结新任务派发（进行中任务可继续收尾）。" };
    }
    if (req.circuitBreaker.tripped) {
      return { ok: false, dispatchedAttemptIds: [], error: `熔断器已触发（${req.circuitBreaker.detail}），请先决策后继续。` };
    }
    const plan = this.getActiveApprovedPlan(req);
    if (!plan) {
      return { ok: false, dispatchedAttemptIds: [], error: "当前计划尚未获用户确认，禁止启动实施。" };
    }
    if (!req.candidate && existsSync(req.projectPath)) {
      req.candidate = await this.workspaces.createCandidateWorkspace(req.projectPath, req.id);
    }

    const ready = this.getReadyTasks(requirementId);
    if (ready.length === 0) return { ok: true, dispatchedAttemptIds: [] };

    const team = this.getTeamForProject(req.projectPath);
    const activeWriteCount =
      plan.tasks.filter((t) => t.mode === "write" && (t.status === "running" || t.status === "claimed")).length;
    const readyWriteCount = ready.filter((t) => t.mode === "write").length;
    const needPerWriterSandbox = activeWriteCount + readyWriteCount >= 2;

    const dispatchedAttemptIds: string[] = [];

    for (const task of ready) {
      const role = team.roles.find((r) => r.id === task.assigneeRoleId);
      if (!role) continue;

      // Atomic claim
      task.status = "claimed";
      const attemptId = `att-${randomUUID().slice(0, 8)}`;
      task.activeAttemptId = attemptId;

      let workspacePath = req.candidate?.candidatePath ?? req.projectPath;
      let isIsolatedSandbox = false;
      let sandboxRec = undefined;

      if (task.mode === "write" && needPerWriterSandbox && req.candidate) {
        sandboxRec = this.workspaces.createTaskSandbox(req.candidate, task.id, attemptId);
        req.sandboxes.push(sandboxRec);
        workspacePath = sandboxRec.sandboxPath;
        isIsolatedSandbox = true;
      }

      const now = new Date().toISOString();
      const attempt: ExecutionAttempt = {
        attemptId,
        requirementId: req.id,
        planVersion: plan.version,
        taskId: task.id,
        roleId: role.id,
        toolId: role.toolId,
        workspacePath,
        isIsolatedSandbox,
        status: "running",
        startedAt: now,
        lastHeartbeatAt: now,
        changedFiles: [],
        outOfScopeFiles: [],
        lateEventsCount: 0,
      };
      req.attempts.push(attempt);
      task.status = "running";
      req.updatedAt = now;

      // Outbox transaction: persist state + dispatch intent BEFORE spawning external process
      this.store.recordStateAndEvent(req, {
        timestamp: now,
        traceId: `tr-${req.id}`,
        causationId: `plan-v${plan.version}`,
        requirementId: req.id,
        planVersion: plan.version,
        roleId: role.id,
        attemptId,
        type: "attempt_dispatched",
        summary: `派发任务 ${task.id}「${task.title}」→ 角色 ${role.name} (${role.toolId})${isIsolatedSandbox ? " [独立子工作区]" : ""}`,
        payload: {
          taskId: task.id,
          mode: task.mode,
          workspacePath,
          isIsolatedSandbox,
          fileScopes: task.fileScopes,
        },
      });

      const scopedToken = this.mcpServer.issueToken({
        requirementId: req.id,
        planVersion: plan.version,
        taskId: task.id,
        attemptId,
        roleId: role.id,
        isLead: role.id === team.leadRoleId,
        readOnly: Boolean(role.readOnly || task.mode === "read" || task.mode === "review"),
        workspacePath,
      });

      const fenceKey = `${req.id}:${task.id}`;
      let fence = this.taskFences.get(fenceKey);
      if (!fence) {
        fence = new AttemptEventFence();
        this.taskFences.set(fenceKey, fence);
      }
      fence.activate(attemptId);

      const prompt = this.buildTaskPrompt(req, plan, task, role);
      const connector = this.connectors.get(role.toolId);
      const cbConfig = this.store.getCircuitBreakerConfig();
      const mcpUrl = this.mcpServer.getUrl();

      const active = await connector.startTurn(
        {
          attemptId,
          requirementId: req.id,
          planVersion: plan.version,
          taskId: task.id,
          roleId: role.id,
          cwd: workspacePath,
          prompt,
          readOnly: scopedToken.readOnly,
          mcpEndpoint: mcpUrl ? { url: mcpUrl, token: scopedToken.token } : undefined,
          allowedPaths: task.fileScopes,
          silentTimeoutMs: cbConfig.silentHeartbeatTimeoutMs,
        },
        (ev) => {
          this.handleConnectorEvent(req.id, plan.version, task.id, role.id, attemptId, fence!, ev);
        },
      );

      this.activeAttempts.set(attemptId, active);
      const pid = active.getPid();
      if (pid) {
        attempt.pid = pid;
        this.store.registerInflightProcess({
          attemptId,
          requirementId: req.id,
          roleId: role.id,
          pid,
          processCreateTime: active.getProcessCreateTime(),
          workspacePath,
          startedAt: now,
        });
      }

      this.setMemberStatus(role, {
        state: "running",
        activeAttemptId: attemptId,
        activeTaskId: task.id,
        lastActivityAt: now,
      });
      dispatchedAttemptIds.push(attemptId);
    }

    this.emitSnapshot();
    return { ok: true, dispatchedAttemptIds };
  }

  /** Mark the Lead role faulted/disconnected: active member work finishes, new dispatch & L1 freeze. */
  markLeadFaulted(requirementId: string, reason: string): { ok: boolean } {
    const req = this.store.getRequirement(requirementId);
    if (!req) return { ok: false };
    const team = this.getTeamForProject(req.projectPath);
    req.leadFaulted = true;
    req.pauseReason = `负责人异常（${reason}）：已派发工作继续收尾，新派发、裁决、L1 审批与交付已冻结。`;
    req.updatedAt = new Date().toISOString();

    const leadMs = this.memberStates.get(team.leadRoleId);
    if (leadMs) {
      leadMs.state = "faulted";
      leadMs.lastError = reason;
    }

    // Escalate any pending L1 approvals to user notification (never auto-approve)
    for (const apr of this.store.listApprovals(requirementId, "pending")) {
      if (apr.level === "L1") {
        apr.status = "escalated_to_user";
        apr.decisionNote = "负责人故障，L1 审批已冻结并转交用户。";
        this.store.saveApproval(apr);
      }
    }

    this.store.recordStateAndEvent(req, {
      timestamp: req.updatedAt,
      traceId: `tr-${req.id}`,
      requirementId: req.id,
      roleId: team.leadRoleId,
      type: "attempt_failed",
      summary: req.pauseReason,
      payload: { leadFaulted: true, reason },
    });
    this.emitSnapshot();
    return { ok: true };
  }

  /** Resolve a pending L1 or L2 approval request (host validates authority boundaries). */
  async decideApproval(input: {
    approvalId: string;
    approved: boolean;
    decidedBy: "lead" | "user";
    note?: string;
  }): Promise<{ ok: boolean; error?: string }> {
    const all = this.store.listApprovals();
    const apr = all.find((a) => a.id === input.approvalId);
    if (!apr) return { ok: false, error: "审批请求不存在。" };
    if (apr.status !== "pending" && apr.status !== "escalated_to_user") {
      return { ok: false, error: `审批请求已处理 (${apr.status})。` };
    }

    const req = this.store.getRequirement(apr.requirementId);
    if (input.decidedBy === "lead") {
      const check = validateLeadApproval(apr.actionKind, apr.level, Boolean(req?.leadFaulted));
      if (!check.ok) {
        return { ok: false, error: check.error };
      }
    }

    apr.status = input.approved ? "approved" : "rejected";
    apr.decidedBy = input.decidedBy;
    apr.decisionNote = input.note;
    apr.decidedAt = new Date().toISOString();
    this.store.saveApproval(apr);

    this.appendEvent(apr.requirementId, "approval_decided", `${input.decidedBy === "user" ? "用户" : "负责人"}${input.approved ? "批准" : "拒绝"}了 ${apr.level} 请求 (${apr.actionKind})`, {
      approvalId: apr.id,
      level: apr.level,
      approved: input.approved,
      decidedBy: input.decidedBy,
      note: input.note,
    });

    const binding = this.pendingConnectorApprovals.get(apr.id);
    if (binding) {
      this.pendingConnectorApprovals.delete(apr.id);
      const active = this.activeAttempts.get(binding.attemptId);
      if (active) {
        await active.respondApproval({
          requestId: binding.connectorRequestId,
          approved: input.approved,
          reason: input.note,
          level: apr.level,
          decidedBy: input.decidedBy,
        });
      }
    }

    this.emitSnapshot();
    return { ok: true };
  }

  /** Resolve a tripped circuit breaker via explicit user choice ("continue" | "abort"). */
  resolveCircuitBreakerAction(
    requirementId: string,
    action: "continue" | "abort",
  ): { ok: boolean; error?: string } {
    const req = this.store.getRequirement(requirementId);
    if (!req) return { ok: false, error: "需求不存在。" };

    if (action === "abort") {
      req.state = "ABORTED";
      req.circuitBreaker = resetCircuitBreaker(req.circuitBreaker);
      req.updatedAt = new Date().toISOString();
      this.store.recordStateAndEvent(req, {
        timestamp: req.updatedAt,
        traceId: `tr-${req.id}`,
        requirementId: req.id,
        type: "requirement_state_changed",
        summary: "用户在熔断暂停后选择中止当前需求。",
        payload: { action },
      });
      this.advanceQueueIfIdle(req.projectPath);
      this.emitSnapshot();
      return { ok: true };
    }

    req.circuitBreaker = resetCircuitBreaker(req.circuitBreaker);
    if (req.state === "PAUSED") {
      req.state = req.previousActiveState ?? "IMPLEMENTING";
      req.previousActiveState = undefined;
    }
    req.pauseReason = undefined;
    req.updatedAt = new Date().toISOString();
    this.store.recordStateAndEvent(req, {
      timestamp: req.updatedAt,
      traceId: `tr-${req.id}`,
      requirementId: req.id,
      type: "circuit_breaker_reset",
      summary: "用户解除熔断暂停并继续执行。",
      payload: { resumedState: req.state },
    });
    this.emitSnapshot();
    return { ok: true };
  }

  // ── Independent Verification, Review, Merge, Delivery & Confirmation ─────

  /** Record a structured independent review verdict (mapped to current candidate digest). */
  recordReviewVerdict(
    requirementId: string,
    reviewerRoleId: string,
    attemptId: string,
    raw: unknown,
  ): { ok: boolean; verdict?: ReviewVerdict; errors?: string[] } {
    const req = this.store.getRequirement(requirementId);
    if (!req) return { ok: false, errors: ["需求不存在。"] };
    const plan = this.getActiveApprovedPlan(req);
    if (!plan) return { ok: false, errors: ["没有已确认的有效计划版本。"] };

    const v = validateReviewVerdictSubmission(raw);
    if (!v.ok) return { ok: false, errors: v.errors };

    const verdict: ReviewVerdict = {
      id: `rev-${randomUUID().slice(0, 8)}`,
      requirementId,
      planVersion: plan.version,
      candidateDigest: v.value.candidateDigest,
      reviewerRoleId,
      attemptId,
      passed: v.value.passed,
      summary: v.value.summary,
      findings: v.value.findings,
      specCoverage: v.value.specCoverage,
      recordedAt: new Date().toISOString(),
      stale:
        Boolean(req.candidate) &&
        req.candidate!.candidateDigest !== v.value.candidateDigest,
    };

    req.reviews.push(verdict);
    req.updatedAt = new Date().toISOString();

    this.store.recordStateAndEvent(req, {
      timestamp: req.updatedAt,
      traceId: `tr-${req.id}`,
      requirementId: req.id,
      planVersion: plan.version,
      roleId: reviewerRoleId,
      attemptId,
      type: "review_recorded",
      summary: `独立审查结论：${verdict.passed ? "通过" : "未通过"}（${verdict.findings.length} 项意见）`,
      payload: { verdictId: verdict.id, passed: verdict.passed, stale: verdict.stale },
    });

    if (!verdict.passed) {
      this.handleVerificationOrReviewFailure(req, `独立审查未通过：${verdict.summary}`);
    }
    this.emitSnapshot();
    return { ok: true, verdict };
  }

  /** Run Godot E1 / E2 / E3 verification against the requirement's candidate workspace. */
  async runVerification(input: {
    requirementId: string;
    level: "E1" | "E2" | "E3";
    recordedByRoleId?: string;
    criterionId?: string;
    playtestSpec?: RuntimePlaytestSpec;
    requireVideo?: boolean;
    editorBinding?: EditorBindingCheck;
  }): Promise<{ ok: boolean; evidence?: VerificationEvidence; error?: string }> {
    const req = this.store.getRequirement(input.requirementId);
    if (!req || !req.candidate) return { ok: false, error: "需求或候选工作区不存在。" };
    const plan = this.getActiveApprovedPlan(req);
    if (!plan) return { ok: false, error: "没有已确认的有效计划版本。" };

    // Refresh candidate digest; if files changed externally, mark old evidence STALE first
    const liveDigest = computeDirectoryDigest(req.candidate.candidatePath);
    if (liveDigest !== req.candidate.candidateDigest) {
      req.candidate.candidateDigest = liveDigest;
      this.invalidateCandidateEvidence(req, "候选目录内容变化，旧审查与验证证据已过期。");
    }

    if (!this.environment) {
      this.environment = await this.connectors.probeEnvironment({ includeSimulator: true });
    }
    const roleId = input.recordedByRoleId ?? "tester";
    const artifactDir = join(this.dataRoot, "artifacts", req.id, `v${plan.version}`);
    mkdirSync(artifactDir, { recursive: true });

    let evidence: VerificationEvidence;
    if (input.level === "E1") {
      evidence = await runGodotE1Verification({
        requirementId: req.id,
        planVersion: plan.version,
        candidatePath: req.candidate.candidatePath,
        candidateDigest: req.candidate.candidateDigest,
        godotBin: this.environment.godotPath,
        recordedByRoleId: roleId,
        criterionId: input.criterionId,
      });
    } else {
      evidence = await runGodotRuntimeEvidence({
        requirementId: req.id,
        planVersion: plan.version,
        candidatePath: req.candidate.candidatePath,
        formalProjectPath: req.projectPath,
        candidateDigest: req.candidate.candidateDigest,
        artifactDir,
        level: input.level,
        godotBin: this.environment.godotPath,
        ffmpegPath: this.environment.ffmpegPath,
        playtestSpec: input.playtestSpec,
        requireVideo: input.requireVideo,
        editorBinding: input.editorBinding,
        recordedByRoleId: roleId,
        criterionId: input.criterionId,
      });
    }

    req.evidence.push(evidence);
    req.updatedAt = new Date().toISOString();
    this.store.recordStateAndEvent(req, {
      timestamp: req.updatedAt,
      traceId: `tr-${req.id}`,
      requirementId: req.id,
      planVersion: plan.version,
      roleId,
      type: "verification_recorded",
      summary: `${evidence.level} 验收记录 [${evidence.status}]：${evidence.summary}`,
      payload: {
        evidenceId: evidence.id,
        level: evidence.level,
        status: evidence.status,
        saveIsolated: evidence.saveIsolated,
        artifactCount: evidence.artifacts.length,
      },
    });

    if (evidence.status === "FAILED") {
      this.handleVerificationOrReviewFailure(req, evidence.summary);
    }

    this.emitSnapshot();
    return { ok: evidence.status === "PASSED", evidence };
  }

  /**
   * Execute safe delivery sequence (§5):
   *   1) Strict acceptance gate (fresh review + all required E1-E3 PASSED on current digest)
   *   2) Three-way merge check against formal project (blocks silent .tscn/.tres/.uid/.import merge;
   *      if auto-merged code files, merges into candidate, purges uid_cache.bin, marks old evidence STALE for re-verify!)
   *   3) Check formal editor unsaved scenes
   *   4) Create hardened checkpoint (stops if failed)
   *   5) Verify formal fingerprint unchanged & atomically apply diff
   *   6) Move to AWAITING_USER_CONFIRMATION
   */
  async deliverCandidate(input: {
    requirementId: string;
    summary: string;
    optimizationSuggestions?: string[];
    baseSnapshotDir?: string;
    simulateCheckpointFailure?: boolean;
  }): Promise<{
    ok: boolean;
    delivery?: DeliveryRecord;
    needsReverification?: boolean;
    conflicts?: DeliveryRecord["mergeConflicts"];
    blockers?: string[];
    error?: string;
  }> {
    const req = this.store.getRequirement(input.requirementId);
    if (!req || !req.candidate) return { ok: false, error: "需求或候选工作区不存在。" };
    if (req.leadFaulted) return { ok: false, error: "负责人故障，交付已冻结。" };
    const plan = this.getActiveApprovedPlan(req);
    if (!plan) return { ok: false, error: "没有已确认的有效计划版本。" };

    // Refresh candidate digest before gating
    const liveCandDigest = computeDirectoryDigest(req.candidate.candidatePath);
    if (liveCandDigest !== req.candidate.candidateDigest) {
      req.candidate.candidateDigest = liveCandDigest;
      this.invalidateCandidateEvidence(req, "交付前检测到候选目录变动，旧证据已过期，需重新审查与验证。");
    }

    // 1) Strict delivery gate
    const gate = evaluateDeliveryGate({
      criteria: plan.acceptanceCriteria,
      evidence: req.evidence,
      reviews: req.reviews,
      currentCandidateDigest: req.candidate.candidateDigest,
      requireIndependentReview: req.profile !== "quick",
    });
    if (!gate.canDeliver) {
      return {
        ok: false,
        blockers: gate.blockers,
        error: gate.blockers.join("；"),
      };
    }

    // 2) Concurrent formal-project modification check & Godot-safe three-way merge
    const liveFormalFp = computeDirectoryDigest(req.projectPath);
    if (liveFormalFp !== req.candidate.baseFingerprint) {
      if (!input.baseSnapshotDir || !existsSync(input.baseSnapshotDir)) {
        return {
          ok: false,
          error: "检测到正式工程在任务期间已被修改，但缺少基线快照以执行安全三方合并，请提供基线或人工合并后复测。",
        };
      }
      const stagingDir = join(this.dataRoot, "merge-staging", `${req.id}-${Date.now()}`);
      const mergeRes = await prepareGodotSafeThreeWayMerge({
        baseDir: input.baseSnapshotDir,
        formalDir: req.projectPath,
        candidateDir: req.candidate.candidatePath,
        stagingDir,
      });

      if (!mergeRes.ok) {
        req.state = "PAUSED";
        req.pauseReason = `三方合并发现 ${mergeRes.conflicts.length} 项冲突（含 Godot 语义/二进制文件保护），请用户裁决。`;
        req.updatedAt = new Date().toISOString();
        this.store.saveRequirement(req);
        this.emitSnapshot();
        return {
          ok: false,
          conflicts: mergeRes.conflicts,
          error: mergeRes.conflicts.map((c) => c.reason).join("；"),
        };
      }

      if (mergeRes.needsReverification && mergeRes.mergedDir) {
        // Apply merged staging into candidate, update baseFingerprint, purge uid_cache, invalidate old evidence!
        const mergedDiff = computeDirectoryDiff(req.candidate.candidatePath, mergeRes.mergedDir);
        const { copyFileSync, rmSync } = await import("node:fs");
        const { dirname } = await import("node:path");
        for (const rel of [...mergedDiff.added, ...mergedDiff.modified]) {
          const dst = join(req.candidate.candidatePath, rel);
          mkdirSync(dirname(dst), { recursive: true });
          copyFileSync(join(mergeRes.mergedDir, rel), dst);
        }
        for (const rel of mergedDiff.deleted) {
          const dst = join(req.candidate.candidatePath, rel);
          if (existsSync(dst)) rmSync(dst, { force: true });
        }
        if (this.environment?.godotPath && existsSync(join(req.candidate.candidatePath, "project.godot"))) {
          await rebuildGodotUidCacheAndImport(this.environment.godotPath, req.candidate.candidatePath);
        }
        req.candidate.baseFingerprint = liveFormalFp;
        req.candidate.candidateDigest = computeDirectoryDigest(req.candidate.candidatePath);
        this.invalidateCandidateEvidence(
          req,
          `已与正式工程并发修改完成隔离三方合并（${mergeRes.autoMergedPaths.join(", ")}），禁止沿用合并前记录，请重新审查与实测。`,
        );
        req.state = "VERIFYING";
        req.updatedAt = new Date().toISOString();
        this.store.saveRequirement(req);
        this.emitSnapshot();
        return {
          ok: false,
          needsReverification: true,
          error: "合并成功，已清缓存并作废旧证据，须重新独立审查与实测通过后才可交付。",
        };
      }
    }

    // 3) Check formal editor unsaved scenes
    const hasUnsaved = this.checkFormalEditorUnsaved
      ? await this.checkFormalEditorUnsaved(req.projectPath)
      : false;
    if (hasUnsaved) {
      return {
        ok: false,
        error: "正式工程的 Godot 编辑器存在未保存场景，请先保存或关闭后再交付。",
      };
    }

    // 4) Create pre-delivery checkpoint
    const nextDeliveryVersion = req.deliveries.reduce((m, d) => Math.max(m, d.deliveryVersion), 0) + 1;
    if (input.simulateCheckpointFailure) {
      return { ok: false, error: "创建正式工程恢复检查点失败（模拟故障），已停止交付，正式工程保持不变。" };
    }
    const ckpt = createDeliveryCheckpoint({
      requirementId: req.id,
      deliveryVersion: nextDeliveryVersion,
      formalProjectPath: req.projectPath,
      candidateDir: req.candidate.candidatePath,
      checkpointRoot: this.checkpointRoot,
    });
    if (!ckpt.ok) {
      return { ok: false, error: ckpt.error ?? "检查点创建失败，已停止交付。" };
    }

    // 5) Final fingerprint check + atomic apply
    const applied = applyVerifiedDelivery({
      candidate: req.candidate,
      expectedFormalFingerprint: liveFormalFp,
      checkpointId: ckpt.checkpointId,
      checkpointRoot: this.checkpointRoot,
      hasUnsavedFormalEditorScenes: hasUnsaved,
    });
    if (!applied.ok || !applied.appliedFiles) {
      return { ok: false, error: applied.error ?? "应用交付失败。" };
    }

    // Invalidate older deliveries' confirmation eligibility
    for (const d of req.deliveries) d.confirmationEligible = false;

    const now = new Date().toISOString();
    const delivery: DeliveryRecord = {
      deliveryVersion: nextDeliveryVersion,
      requirementId: req.id,
      planVersion: plan.version,
      candidateDigest: req.candidate.candidateDigest,
      checkpointId: ckpt.checkpointId,
      checkpointKind: "file-snapshot",
      appliedFiles: applied.appliedFiles,
      mergeConflicts: [],
      optimizationSuggestions: input.optimizationSuggestions ?? [],
      summary: input.summary,
      status: "delivered",
      deliveredAt: now,
      confirmationEligible: true,
    };

    req.deliveries.push(delivery);
    req.activeDeliveryVersion = nextDeliveryVersion;
    req.state = "AWAITING_USER_CONFIRMATION";
    req.updatedAt = now;

    this.store.recordStateAndEvent(req, {
      timestamp: now,
      traceId: `tr-${req.id}`,
      requirementId: req.id,
      planVersion: plan.version,
      type: "delivery_applied",
      summary: `已建立检查点 (${ckpt.checkpointId}) 并自动交付版本 v${nextDeliveryVersion}，等待用户试玩并点击「确认完成」。`,
      payload: {
        deliveryVersion: nextDeliveryVersion,
        checkpointId: ckpt.checkpointId,
        appliedFiles: applied.appliedFiles,
      },
    });

    if (this.notifyFormalEditorDelivered) {
      await this.notifyFormalEditorDelivered(req.projectPath).catch(() => {});
    }

    this.emitSnapshot();
    return { ok: true, delivery };
  }

  /** One-click restore of formal project from delivery checkpoint; revokes confirmation eligibility. */
  restoreDelivery(
    requirementId: string,
    deliveryVersion: number,
  ): {
    ok: boolean;
    restored?: string[];
    deleted?: string[];
    preservedUserEdits?: string[];
    warnings?: string[];
    error?: string;
  } {
    const req = this.store.getRequirement(requirementId);
    if (!req) return { ok: false, error: "需求不存在。" };
    const delivery = req.deliveries.find((d) => d.deliveryVersion === deliveryVersion);
    if (!delivery) return { ok: false, error: `交付版本 v${deliveryVersion} 不存在。` };

    const res = restoreDeliveryCheckpoint({
      delivery,
      checkpointRoot: this.checkpointRoot,
    });
    if (!res.ok) return { ok: false, error: res.error };

    delivery.status = "restored";
    delivery.restoredAt = new Date().toISOString();
    delivery.confirmationEligible = false;
    req.state = "IMPLEMENTING";
    req.updatedAt = new Date().toISOString();

    this.store.recordStateAndEvent(req, {
      timestamp: req.updatedAt,
      traceId: `tr-${req.id}`,
      requirementId: req.id,
      type: "delivery_restored",
      summary: `已一键恢复交付 v${deliveryVersion} 前状态并撤销当前版本确认资格。`,
      payload: {
        deliveryVersion,
        restored: res.restored,
        deleted: res.deleted,
        preservedUserEdits: res.preservedUserEdits,
      },
    });
    this.emitSnapshot();
    return {
      ok: true,
      restored: res.restored,
      deleted: res.deleted,
      preservedUserEdits: res.preservedUserEdits,
      warnings: res.warnings,
    };
  }

  /** Post-delivery in-scope rework feedback: immediately returns to REWORKING/IMPLEMENTING. */
  requestInScopeRework(
    requirementId: string,
    feedback: string,
  ): { ok: boolean; error?: string } {
    const req = this.store.getRequirement(requirementId);
    if (!req || req.state !== "AWAITING_USER_CONFIRMATION") {
      return { ok: false, error: "仅可在「待用户确认」阶段提出原范围返工意见。" };
    }
    for (const d of req.deliveries) {
      if (d.deliveryVersion === req.activeDeliveryVersion) {
        d.status = "rework_requested";
        d.confirmationEligible = false;
      }
    }
    req.state = "IMPLEMENTING";
    req.updatedAt = new Date().toISOString();
    this.invalidateCandidateEvidence(req, `收到用户原范围修改意见，进入返工重测：${feedback.slice(0, 120)}`);

    const team = this.getTeamForProject(req.projectPath);
    const msg: DiscussionMessage = {
      id: `msg-${randomUUID().slice(0, 10)}`,
      requirementId: req.id,
      senderRoleId: "user",
      senderKind: "user",
      mentions: [team.leadRoleId],
      intent: "user_directive",
      summary: `[原范围返工意见] ${feedback.slice(0, 100)}`,
      body: feedback,
      refs: [],
      createdAt: req.updatedAt,
      traceId: `tr-${req.id}`,
    };
    this.store.saveDiscussion(msg);
    this.store.recordStateAndEvent(req, {
      timestamp: req.updatedAt,
      traceId: `tr-${req.id}`,
      requirementId: req.id,
      type: "requirement_state_changed",
      summary: `收到原范围修改意见，已返回实施并撤销旧版交付确认资格。`,
      payload: { feedback },
    });
    this.emitSnapshot();
    return { ok: true };
  }

  /**
   * STRICT USER-ONLY CONFIRMATION GATE (§2, §3):
   * ONLY clicking "确认完成" on the current eligible delivery version triggers idempotent
   * three-tier memory sedimentation, archival, and starting the next queued requirement.
   */
  confirmDeliveryComplete(input: {
    requirementId: string;
    deliveryVersion: number;
    triggeredBy: "user_confirm_button";
    memoryProposals?: MemoryProposalInput[];
  }): {
    ok: boolean;
    sedimentedCount?: number;
    supersededIds?: string[];
    nextActiveRequirementId?: string | null;
    error?: string;
  } {
    if (input.triggeredBy !== "user_confirm_button") {
      return { ok: false, error: "仅用户点击当前交付版本的「确认完成」按钮可触发确认与沉淀。" };
    }
    const req = this.store.getRequirement(input.requirementId);
    if (!req) return { ok: false, error: "需求不存在。" };
    if (req.state !== "AWAITING_USER_CONFIRMATION") {
      return { ok: false, error: `当前状态 (${req.state}) 不可确认完成。` };
    }
    if (req.activeDeliveryVersion !== input.deliveryVersion) {
      return {
        ok: false,
        error: `旧版本确认按钮已失效（尝试 v${input.deliveryVersion}，当前最新 v${req.activeDeliveryVersion}）。`,
      };
    }
    const delivery = req.deliveries.find((d) => d.deliveryVersion === input.deliveryVersion);
    if (!delivery || !delivery.confirmationEligible) {
      return { ok: false, error: "当前交付版本已恢复或失去确认资格，无法确认完成。" };
    }

    req.state = "SEDIMENTING_ARCHIVING";
    const proposals: MemoryProposalInput[] =
      input.memoryProposals && input.memoryProposals.length > 0
        ? input.memoryProposals
        : [
            {
              tier: "project",
              scope: "delivery",
              title: `需求完成：${req.title}`,
              content: delivery.summary,
              tags: [req.profile, "confirmed"],
            },
          ];

    const sed = this.memory.sedimentConfirmedDelivery({
      requirementId: req.id,
      deliveryVersion: delivery.deliveryVersion,
      projectPath: req.projectPath,
      proposals,
    });

    const now = new Date().toISOString();
    delivery.status = "confirmed";
    delivery.confirmedAt = now;
    delivery.confirmationEligible = false;
    req.sedimentedDeliveryKey = `${req.id}::v${delivery.deliveryVersion}`;
    req.state = "ARCHIVED";
    req.archivedAt = now;
    req.updatedAt = now;

    this.store.recordStateAndEvent(req, {
      timestamp: now,
      traceId: `tr-${req.id}`,
      requirementId: req.id,
      type: "delivery_confirmed",
      summary: `用户确认交付 v${delivery.deliveryVersion} 完成，沉淀 ${sed.entries.length} 条记忆并归档。`,
      payload: {
        deliveryVersion: delivery.deliveryVersion,
        sedimented: sed.sedimented,
        memoryIds: sed.entries.map((e) => e.id),
        supersededIds: sed.supersededIds,
      },
    });

    if (sed.sedimented && sed.entries.length > 0) {
      this.appendEvent(req.id, "memory_sedimented", `已写入 ${sed.entries.length} 条长期记忆（废止 ${sed.supersededIds.length} 条旧记忆）。`, {
        entryIds: sed.entries.map((e) => e.id),
        supersededIds: sed.supersededIds,
      });
    }

    const nextActive = this.advanceQueueIfIdle(req.projectPath);
    this.emitSnapshot();
    return {
      ok: true,
      sedimentedCount: sed.entries.length,
      supersededIds: sed.supersededIds,
      nextActiveRequirementId: nextActive?.id ?? null,
    };
  }

  /** Build a sanitized cross-tool handoff preview package for user inspection. */
  previewHandoff(
    requirementId: string,
    fromRoleId: string,
    toRoleId: string,
  ): HandoffPackage | null {
    const req = this.store.getRequirement(requirementId);
    if (!req) return null;
    const team = this.getTeamForProject(req.projectPath);
    const fromRole = team.roles.find((r) => r.id === fromRoleId);
    const toRole = team.roles.find((r) => r.id === toRoleId);
    if (!fromRole || !toRole) return null;

    const plan = this.getActiveApprovedPlan(req);
    const diffSummary =
      req.candidate && existsSync(req.candidate.candidatePath) && existsSync(req.projectPath)
        ? JSON.stringify(computeDirectoryDiff(req.projectPath, req.candidate.candidatePath))
        : "No workspace diff yet.";

    return buildCrossToolHandoffPackage({
      fromRoleId,
      fromToolId: fromRole.toolId,
      toRoleId,
      toToolId: toRole.toolId,
      requirementId: req.id,
      planVersion: plan?.version,
      goal: `${req.title}: ${req.description}`,
      constraints: [
        "Strictly modify files within assigned task fileScopes.",
        "Submit outputs and mentions through structured X-agent MCP tools.",
      ],
      confirmedDecisions: req.designDecision?.selectedOptionId
        ? [
            `Selected design option: ${req.designDecision.selectedOptionId} (${req.designDecision.recommendationRationale})`,
          ]
        : [],
      diffSummary,
      failedAttempts: req.attempts.filter((a) => a.status === "failed" || a.status === "quota_exhausted"),
      requiredEvidence: (plan?.acceptanceCriteria ?? []).map(
        (c) => `${c.id} [${c.level}]: ${c.description}`,
      ),
      nextStep: `Continue role ${toRole.name} responsibilities in candidate workspace.`,
    });
  }

  /**
   * Dispatch a Lead Agent turn for the active requirement's current phase (research,
   * design comparison, or plan drafting). Works with real external CLIs via scoped MCP
   * and also provides a realistic offline simulator demonstration flow when bound to `simulator`.
   */
  async runLeadTurn(
    requirementId: string,
    instruction?: string,
  ): Promise<{ ok: boolean; attemptId?: string; error?: string }> {
    if (this.awaitingManualResume) {
      return { ok: false, error: "应用重启恢复中，请先点击「继续执行」。" };
    }
    const req = this.store.getRequirement(requirementId);
    if (!req) return { ok: false, error: "需求不存在。" };
    if (req.leadFaulted) return { ok: false, error: "负责人处于故障状态，请先更换或恢复负责人。" };

    const team = this.getTeamForProject(req.projectPath);
    const leadRole = team.roles.find((r) => r.id === team.leadRoleId) ?? team.roles[0]!;
    const attemptId = `att-lead-${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    const cwd = req.candidate?.candidatePath ?? req.projectPath;

    const attempt: ExecutionAttempt = {
      attemptId,
      requirementId: req.id,
      planVersion: req.activePlanVersion ?? 0,
      taskId: `lead-${req.state.toLowerCase()}`,
      roleId: leadRole.id,
      toolId: leadRole.toolId,
      workspacePath: cwd,
      isIsolatedSandbox: false,
      status: "running",
      startedAt: now,
      lastHeartbeatAt: now,
      changedFiles: [],
      outOfScopeFiles: [],
      lateEventsCount: 0,
    };
    req.attempts.push(attempt);
    req.updatedAt = now;

    this.store.recordStateAndEvent(req, {
      timestamp: now,
      traceId: `tr-${req.id}`,
      requirementId: req.id,
      roleId: leadRole.id,
      attemptId,
      type: "attempt_dispatched",
      summary: `启动负责人 ${leadRole.name} (${leadRole.toolId}) 推进阶段 ${req.state}`,
      payload: { state: req.state, instruction: instruction ?? "" },
    });

    const scopedToken = this.mcpServer.issueToken({
      requirementId: req.id,
      planVersion: req.activePlanVersion,
      taskId: attempt.taskId,
      attemptId,
      roleId: leadRole.id,
      isLead: true,
      readOnly: true,
      workspacePath: cwd,
    });

    const recalled = this.memory.recallForSession({
      query: `${req.title} ${req.description}`,
      projectPath: req.projectPath,
      roleId: leadRole.id,
      maxEntries: 6,
    });

    const prompt = [
      `你是外部负责人（${leadRole.name}）。当前需求：「${req.title}」`,
      `需求描述：${req.description}`,
      `执行轨道：${req.profile} · 当前阶段：${req.state}`,
      instruction ? `用户补充指令：${instruction}` : "",
      `团队成员：${team.roles.map((r) => `${r.id}(${r.name}/${r.kind})`).join(", ")}`,
      recalled.length > 0
        ? `相关长期记忆：\n${recalled.map((m) => `- [${m.tier}] ${m.title}: ${m.content}`).join("\n")}`
        : "",
      "请先使用 MCP `godot_docs_search` / `memory_search` 查阅知识，再按当前阶段调用：",
      req.state === "RESEARCH_DISCUSSING" && req.profile === "full"
        ? "- `team_post_message` 召集相关角色讨论（最多 5 轮），随后调用 `submit_design_options` 提交多方案比选。"
        : "- `submit_design_options`（如需方案比选）或 `submit_plan` 提交包含任务 DAG、fileScopes 与 E1–E3 验收标准的结构化实施计划。",
    ]
      .filter(Boolean)
      .join("\n");

    const connector = this.connectors.get(leadRole.toolId);
    const mcpUrl = this.mcpServer.getUrl();

    const fenceKey = `${req.id}:lead`;
    let fence = this.taskFences.get(fenceKey);
    if (!fence) {
      fence = new AttemptEventFence();
      this.taskFences.set(fenceKey, fence);
    }
    fence.activate(attemptId);

    this.setMemberStatus(leadRole, {
      state: "running",
      activeAttemptId: attemptId,
      activeTaskId: attempt.taskId,
      lastActivityAt: now,
    });

    const active = await connector.startTurn(
      {
        attemptId,
        requirementId: req.id,
        roleId: leadRole.id,
        cwd,
        prompt,
        readOnly: true,
        mcpEndpoint: mcpUrl ? { url: mcpUrl, token: scopedToken.token } : undefined,
        silentTimeoutMs: this.store.getCircuitBreakerConfig().silentHeartbeatTimeoutMs,
      },
      (ev) => {
        this.handleConnectorEvent(req.id, req.activePlanVersion ?? 0, attempt.taskId, leadRole.id, attemptId, fence!, ev);
      },
    );

    this.activeAttempts.set(attemptId, active);

    // Offline simulator demo auto-progression: produces realistic structured Design Options or Plan
    // without touching any external account or real model quota.
    if (leadRole.toolId === "simulator") {
      void active.waitForExit().then(() => {
        const latest = this.store.getRequirement(req.id);
        if (!latest || latest.leadFaulted) return;
        const implRole =
          team.roles.find((r) => r.kind === "implementer")?.id ?? leadRole.id;
        if (latest.state === "RESEARCH_DISCUSSING" && latest.profile === "full") {
          this.submitDesignOptions(latest.id, {
            recommendationRationale: "方案 A 兼顾玩法反馈手感与场景低耦合，维护成本最低。",
            options: [
              {
                id: "opt-experience",
                title: `体验优先方案：${latest.title}`,
                summary: "引入可调参数与显式状态转换，保证清晰反馈与稳定边界。",
                gameplayExperience: "操作响应更跟手、状态边界清晰，无突兀抖动。",
                implementationCost: "中等（1–2 个独立任务）",
                risks: ["需确保场景节点路径与既有动画同步"],
                recommended: true,
              },
              {
                id: "opt-minimal",
                title: `最小改动方案：${latest.title}`,
                summary: "在现有脚本内直接补齐核心逻辑，暂不拆分模块。",
                gameplayExperience: "满足基础功能，扩展性一般。",
                implementationCost: "低（单任务）",
                risks: ["后续扩展易造成单脚本膨胀"],
              },
            ],
            sources: [
              {
                title: "内置 Godot 4.7 知识库与项目上下文",
                note: "离线模拟器依据项目结构生成对照方案。",
              },
            ],
          });
        } else if (
          latest.state === "RESEARCH_DISCUSSING" ||
          (latest.state === "AWAITING_PLAN_APPROVAL" && !latest.plans.some((p) => p.status === "draft"))
        ) {
          this.submitPlan(latest.id, leadRole.id, {
            profile: latest.profile,
            summary: `实施方案：${latest.title}`,
            verificationPlan: "先运行 E1 基础健康与类名检查，再执行隔离场景启动与独立审查。",
            acceptanceCriteria: [
              {
                id: "AC-1",
                description: "工程资源导入、UID 与脚本静态检查通过",
                level: "E1",
                required: true,
                verificationMethod: "E1 自动验证",
              },
            ],
            tasks: [
              {
                id: "T1",
                title: `实现核心逻辑：${latest.title}`,
                description: latest.description,
                assigneeRoleId: implRole,
                mode: "write",
                dependsOn: [],
                fileScopes: ["scripts", "scenes", "README.md"],
                sharedMaterials: [],
              },
            ],
          });
        }
      });
    }

    this.emitSnapshot();
    return { ok: true, attemptId };
  }

  /** Export a redacted causal diagnostic bundle to disk for troubleshooting & replay. */
  exportCausalDiagnostics(outDir?: string): { ok: boolean; path?: string; error?: string } {
    try {
      const dir = outDir ?? join(this.dataRoot, "diagnostics");
      mkdirSync(dir, { recursive: true });
      const filePath = join(dir, `x-agent-2-diag-${Date.now()}.json`);
      const snap = this.getSnapshot();
      const rawJson = JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          snapshot: snap,
        },
        null,
        2,
      );
      writeFileSync(filePath, redactSensitiveText(rawJson), "utf8");
      return { ok: true, path: filePath };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  /** Build complete serializable snapshot for renderer UI. */
  getSnapshot(): OrchestrationSnapshot {
    const reqs = this.projectPath
      ? this.store.listRequirements(this.projectPath)
      : this.store.listRequirements();
    const active = reqs.find(occupiesQueue);
    const team = this.projectPath ? this.store.getTeamConfig(this.projectPath) : null;
    this.syncMemberStatuses(team);

    return {
      projectPath: this.projectPath,
      awaitingManualResume: this.awaitingManualResume,
      recoveredOrphans: [...this.recoveredOrphans],
      team,
      presets: [...TEAM_PRESETS],
      environment: this.environment,
      requirements: reqs,
      activeRequirementId: active?.id ?? null,
      pendingApprovals: this.store.listApprovals(active?.id, "pending").concat(
        this.store.listApprovals(active?.id, "escalated_to_user"),
      ),
      discussions: active ? this.store.listDiscussions(active.id) : [],
      members: Array.from(this.memberStates.values()),
      memories: this.store.listMemories({
        projectPath: this.projectPath ?? undefined,
        includeInactive: true,
      }),
      recentEvents: this.store.listEvents({
        requirementId: active?.id,
        limit: 120,
      }),
      circuitBreakerConfig: this.store.getCircuitBreakerConfig(),
    };
  }

  // ── Internal MCP & Connector Event Handlers ──────────────────────────────

  private getTeamForProject(projectPath: string): TeamConfig {
    const existing = this.store.getTeamConfig(projectPath);
    if (existing) return existing;
    const def = buildTeamFromPreset(projectPath, "single-tool-minimal", ["simulator"]);
    this.store.saveTeamConfig(def);
    return def;
  }

  private getActiveRequirement(projectPath?: string): RequirementRecord | null {
    const list = this.store.listRequirements(projectPath ?? this.projectPath ?? undefined);
    return list.find(occupiesQueue) ?? null;
  }

  private getActiveApprovedPlan(req: RequirementRecord): PlanVersion | undefined {
    return req.plans.find(
      (p) => p.version === req.activePlanVersion && p.status === "approved",
    );
  }

  private getAvailableRoleSets(requirementId: string): { all: Set<string>; unavailable: Set<string> } {
    const req = this.store.getRequirement(requirementId);
    const team = req ? this.getTeamForProject(req.projectPath) : null;
    const all = new Set<string>((team?.roles ?? []).map((r) => r.id));
    const unavailable = new Set<string>();
    for (const [roleId, st] of this.memberStates.entries()) {
      if (st.state === "quota_exhausted" || st.state === "faulted") {
        unavailable.add(roleId);
      }
    }
    return { all, unavailable };
  }

  private buildConfirmedContext(scope: ScopedAttemptToken): Record<string, unknown> {
    const req = this.store.getRequirement(scope.requirementId);
    if (!req) return {};
    const plan = this.getActiveApprovedPlan(req);
    const memories = this.memory.recallForSession({
      query: `${req.title} ${req.description}`,
      projectPath: req.projectPath,
      roleId: scope.roleId,
      maxEntries: 6,
    });
    return {
      requirement: {
        id: req.id,
        title: req.title,
        description: req.description,
        profile: req.profile,
        state: req.state,
      },
      confirmedDesign: req.designDecision?.selectedOptionId
        ? req.designDecision.options.find((o) => o.id === req.designDecision!.selectedOptionId)
        : null,
      activePlan: plan
        ? {
            version: plan.version,
            summary: plan.summary,
            acceptanceCriteria: plan.acceptanceCriteria,
            verificationPlan: plan.verificationPlan,
          }
        : null,
      candidateDigest: req.candidate?.candidateDigest ?? null,
      recalledMemories: memories.map((m) => ({
        id: m.id,
        tier: m.tier,
        scope: m.scope,
        title: m.title,
        content: m.content,
      })),
    };
  }

  private buildTaskPrompt(
    req: RequirementRecord,
    plan: PlanVersion,
    task: PlanTask,
    role: RoleDefinition,
  ): string {
    if (task.mode === "review" || role.kind === "reviewer") {
      const diffSummary =
        req.candidate && existsSync(req.candidate.candidatePath) && existsSync(req.projectPath)
          ? JSON.stringify(computeDirectoryDiff(req.projectPath, req.candidate.candidatePath))
          : "(no diff)";
      const evidenceSummary = req.evidence
        .filter((e) => e.candidateDigest === req.candidate?.candidateDigest)
        .map((e) => `[${e.level} ${e.status}] ${e.summary}`)
        .join("\n");
      return buildDebiasedReviewPrompt({
        requirement: req,
        plan,
        diffSummary,
        evidenceSummary,
      });
    }

    const recalled = this.memory.recallForSession({
      query: `${req.title} ${task.title} ${task.fileScopes.join(" ")}`,
      projectPath: req.projectPath,
      roleId: role.id,
      maxEntries: 5,
    });
    const memoryBlock =
      recalled.length > 0
        ? `\n## 按需召回的相关记忆\n${recalled.map((m) => `- [${m.tier}/${m.scope}] ${m.title}: ${m.content}`).join("\n")}`
        : "";

    return [
      `角色：${role.name} (${role.id})`,
      `职责：${role.responsibilities}`,
      `需求：${req.title} — ${req.description}`,
      `任务 [${task.id}]：${task.title}`,
      `详情：${task.description}`,
      `允许修改范围 (fileScopes)：${task.fileScopes.join(", ") || "(只读)"}`,
      `计划版本：v${plan.version}（禁止超越允许范围写入；跨角色沟通与提交请使用 X-agent MCP 结构化工具）`,
      memoryBlock,
    ]
      .filter(Boolean)
      .join("\n");
  }

  private async handleMcpPostMessage(
    scope: ScopedAttemptToken,
    input: TeamPostMessageInput,
  ) {
    const req = this.store.getRequirement(scope.requirementId);
    if (!req) return { ok: false, error: "Requirement not found." };
    const team = this.getTeamForProject(req.projectPath);
    const routed = routeTeamMessage({
      requirementId: scope.requirementId,
      senderRoleId: scope.roleId,
      senderKind: "agent",
      leadRoleId: team.leadRoleId,
      validRoleIds: new Set(team.roles.map((r) => r.id)),
      existingMessages: this.store.listDiscussions(scope.requirementId),
      payload: input,
      traceId: `tr-${scope.requirementId}`,
      causationId: scope.attemptId,
    });

    if (!routed.ok || !routed.message) {
      return { ok: false, error: routed.error, wokenRoles: routed.wokenRoles };
    }

    this.store.saveDiscussion(routed.message);
    this.appendEvent(scope.requirementId, "discussion_posted", `${scope.roleId} 发布结构化消息：${routed.message.summary}`, {
      messageId: routed.message.id,
      topicId: routed.message.topicId,
      round: routed.message.round,
      hopCount: routed.message.hopCount,
      mentions: routed.message.mentions,
      wokenRoles: routed.wokenRoles,
      autoEscalatedToLead: routed.autoEscalatedToLead,
      requiresLeadRuling: routed.requiresLeadRuling,
    });
    this.emitSnapshot();
    return { ok: true, messageId: routed.message.id, wokenRoles: routed.wokenRoles };
  }

  private async handleMcpDesignOptions(
    scope: ScopedAttemptToken,
    input: DesignOptionsSubmission,
  ) {
    const res = this.submitDesignOptions(scope.requirementId, input);
    return { ok: res.ok, error: res.errors?.join("; ") };
  }

  private async handleMcpPlan(scope: ScopedAttemptToken, input: PlanSubmissionInput) {
    const res = this.submitPlan(scope.requirementId, scope.roleId, input);
    return { ok: res.ok, planVersion: res.planVersion, error: res.errors?.join("; ") };
  }

  private async handleMcpTaskResult(scope: ScopedAttemptToken, input: TaskResultSubmission) {
    const req = this.store.getRequirement(scope.requirementId);
    if (!req) return { ok: false, error: "Requirement not found." };
    const att = req.attempts.find((a) => a.attemptId === scope.attemptId);
    if (att) {
      att.summary = input.summary;
      att.changedFiles = input.changedFiles;
      req.updatedAt = new Date().toISOString();
      this.store.saveRequirement(req);
      this.emitSnapshot();
    }
    return { ok: true };
  }

  private async handleMcpReviewVerdict(
    scope: ScopedAttemptToken,
    input: ReviewVerdictSubmission,
  ) {
    const res = this.recordReviewVerdict(scope.requirementId, scope.roleId, scope.attemptId, input);
    return { ok: res.ok, error: res.errors?.join("; ") };
  }

  private async handleMcpEscalation(scope: ScopedAttemptToken, input: EscalationSubmission) {
    const req = this.store.getRequirement(scope.requirementId);
    if (!req) return { ok: false, error: "Requirement not found." };
    const plan = this.getActiveApprovedPlan(req);
    const task = plan?.tasks.find((t) => t.id === scope.taskId);
    const policy = evaluatePermissionPolicy({
      actionKind: input.actionKind,
      targetPaths: input.targetPaths,
      command: input.command,
      roleId: scope.roleId,
      roleReadOnly: scope.readOnly,
      workspacePath: scope.workspacePath,
      formalProjectPath: req.projectPath,
      approvedPlan: plan,
      activeTask: task,
    });

    const apr: ApprovalRequest = {
      id: `apr-${randomUUID().slice(0, 8)}`,
      requirementId: scope.requirementId,
      planVersion: scope.planVersion,
      taskId: scope.taskId,
      attemptId: scope.attemptId,
      requesterRoleId: scope.roleId,
      level: policy.level,
      actionKind: input.actionKind,
      targetPaths: input.targetPaths,
      command: input.command,
      reason: `${input.reason} (${policy.reason})`,
      status:
        policy.level === "L0"
          ? policy.outcome === "allow"
            ? "approved"
            : "rejected"
          : req.leadFaulted && policy.level === "L1"
            ? "escalated_to_user"
            : "pending",
      decidedBy: policy.level === "L0" ? "host_policy" : undefined,
      createdAt: new Date().toISOString(),
      decidedAt: policy.level === "L0" ? new Date().toISOString() : undefined,
    };
    this.store.saveApproval(apr);
    this.appendEvent(scope.requirementId, "approval_requested", `权限请求 [${apr.level}] ${apr.actionKind} (${apr.status})`, {
      approvalId: apr.id,
      level: apr.level,
      status: apr.status,
    });
    this.emitSnapshot();
    return { ok: true, approvalId: apr.id };
  }

  private handleConnectorEvent(
    requirementId: string,
    planVersion: number,
    taskId: string,
    roleId: string,
    attemptId: string,
    fence: AttemptEventFence,
    event: ConnectorEvent,
  ): void {
    fence.dispatch(
      attemptId,
      event,
      (activeEv) => {
        void this.applyActiveConnectorEvent(requirementId, planVersion, taskId, roleId, attemptId, activeEv);
      },
      (lateAttemptId, lateEv, count) => {
        const req = this.store.getRequirement(requirementId);
        if (req) {
          const att = req.attempts.find((a) => a.attemptId === lateAttemptId);
          if (att) {
            att.lateEventsCount = count;
            this.store.saveRequirement(req);
          }
        }
        this.appendEvent(requirementId, "attempt_late_event_ignored", `已隔离旧尝试 ${lateAttemptId} 的迟到事件 (${lateEv.type})`, {
          attemptId: lateAttemptId,
          lateType: lateEv.type,
          lateCount: count,
        });
      },
    );
  }

  private async applyActiveConnectorEvent(
    requirementId: string,
    planVersion: number,
    taskId: string,
    roleId: string,
    attemptId: string,
    event: ConnectorEvent,
  ): Promise<void> {
    const req = this.store.getRequirement(requirementId);
    if (!req) return;
    const plan = req.plans.find((p) => p.version === planVersion);
    const task = plan?.tasks.find((t) => t.id === taskId);
    const att = req.attempts.find((a) => a.attemptId === attemptId);
    if (!att) return;

    const now = new Date().toISOString();
    att.lastHeartbeatAt = now;

    if (event.type === "initialized") {
      att.externalSessionId = event.externalSessionId;
      this.store.saveRequirement(req);
      return;
    }

    if (event.type === "output_chunk") {
      this.appendEvent(requirementId, "attempt_output", redactSensitiveText(event.text).slice(0, 240), {
        attemptId,
        roleId,
        stream: event.stream,
        text: redactSensitiveText(event.text),
      });
      return;
    }

    if (event.type === "usage") {
      att.usage = event.usage;
      const totalCost = req.attempts.reduce((s, a) => s + (a.usage?.costUsd ?? 0), 0);
      const totalDuration = req.attempts.reduce((s, a) => s + (a.usage?.durationMs ?? 0), 0);
      req.circuitBreaker = evaluateSoftThresholdAlerts(
        req.circuitBreaker,
        this.store.getCircuitBreakerConfig(),
        {
          totalCostUsd: totalCost > 0 ? totalCost : undefined,
          totalDurationMs: totalDuration,
          reworkCount: req.deliveries.filter((d) => d.status === "rework_requested").length,
        },
      );
      this.store.saveRequirement(req);
      return;
    }

    if (event.type === "approval_request") {
      await this.handleConnectorApprovalRequest(req, plan, task, att, event.request);
      return;
    }

    if (event.type === "quota_exhausted") {
      att.status = "quota_exhausted";
      att.error = event.message;
      att.finishedAt = now;
      if (task) {
        task.status = "blocked";
        task.lastError = event.message;
      }
      this.cleanupFinishedAttempt(attemptId);
      const team = this.getTeamForProject(req.projectPath);
      const role = team.roles.find((r) => r.id === roleId);
      if (role) {
        this.setMemberStatus(role, { state: "quota_exhausted", lastError: event.message });
      }
      if (roleId === team.leadRoleId) {
        this.markLeadFaulted(req.id, `负责人额度耗尽：${event.message}`);
      } else {
        req.updatedAt = now;
        this.store.recordStateAndEvent(req, {
          timestamp: now,
          traceId: `tr-${req.id}`,
          requirementId: req.id,
          planVersion,
          roleId,
          attemptId,
          type: "attempt_failed",
          summary: `角色 ${roleId} 额度耗尽，已保留现场等待用户决定是否换人（不自动更换 Agent）。`,
          payload: { quotaExhausted: true, message: event.message },
        });
      }
      this.emitSnapshot();
      return;
    }

    if (event.type === "error") {
      if (event.code === "SILENT_TIMEOUT") {
        req.circuitBreaker = recordSilentTimeoutTrip(
          req.circuitBreaker,
          this.store.getCircuitBreakerConfig().silentHeartbeatTimeoutMs,
          roleId,
        );
        req.previousActiveState = req.state;
        req.state = "PAUSED";
        req.pauseReason = req.circuitBreaker.detail;
        req.updatedAt = now;
        this.store.recordStateAndEvent(req, {
          timestamp: now,
          traceId: `tr-${req.id}`,
          requirementId: req.id,
          planVersion,
          roleId,
          attemptId,
          type: "circuit_breaker_tripped",
          summary: req.circuitBreaker.detail ?? "进程静默超时熔断。",
          payload: { reason: "silent_heartbeat_timeout" },
        });
        this.emitSnapshot();
        return;
      }

      if (event.fatal) {
        att.status = "failed";
        att.error = event.message;
        att.finishedAt = now;
        if (task) {
          task.status = "failed";
          task.lastError = event.message;
        }
        this.cleanupFinishedAttempt(attemptId);
        this.handleVerificationOrReviewFailure(req, event.message, att);
        this.emitSnapshot();
      }
      return;
    }

    if (event.type === "cancelled") {
      att.status = "cancelled";
      att.finishedAt = now;
      if (task && task.status === "running") task.status = "cancelled";
      this.cleanupFinishedAttempt(attemptId);
      req.updatedAt = now;
      this.store.recordStateAndEvent(req, {
        timestamp: now,
        traceId: `tr-${req.id}`,
        requirementId: req.id,
        planVersion,
        roleId,
        attemptId,
        type: "attempt_cancelled",
        summary: `尝试 ${attemptId} 已取消（${event.reason}）。`,
        payload: { reason: event.reason },
      });
      this.emitSnapshot();
      return;
    }

    if (event.type === "completed") {
      att.status = "completed";
      att.summary = att.summary ?? event.summary;
      if (event.usage) att.usage = event.usage;
      att.finishedAt = now;
      this.cleanupFinishedAttempt(attemptId);

      // If this write attempt ran in a per-writer Task Sandbox, validate fileScopes & merge serially
      if (att.isIsolatedSandbox && req.candidate && task) {
        const sandbox = req.sandboxes.find((s) => s.attemptId === attemptId);
        if (sandbox) {
          const mergeRes = this.workspaces.mergeSandboxIntoCandidate(
            req.candidate,
            sandbox,
            task.fileScopes,
          );
          att.changedFiles = mergeRes.diff.allChanged;
          att.outOfScopeFiles = mergeRes.outOfScopeFiles;
          if (!mergeRes.ok) {
            task.status = "blocked";
            task.lastError = mergeRes.error;
            req.updatedAt = now;
            this.store.recordStateAndEvent(req, {
              timestamp: now,
              traceId: `tr-${req.id}`,
              requirementId: req.id,
              planVersion,
              roleId,
              attemptId,
              type: "attempt_failed",
              summary: `子工作区合入拦截：${mergeRes.error}`,
              payload: { outOfScopeFiles: mergeRes.outOfScopeFiles },
            });
            this.emitSnapshot();
            return;
          }
          sandbox.mergedIntoCandidate = true;
          if (mergeRes.newCandidateDigest !== req.candidate.candidateDigest) {
            req.candidate.candidateDigest = mergeRes.newCandidateDigest;
            this.invalidateCandidateEvidence(req, `任务 ${task.id} 合入候选目录，旧证据已过期。`);
          }
        }
      } else if (req.candidate && task?.mode === "write" && existsSync(req.candidate.candidatePath)) {
        const nextDigest = computeDirectoryDigest(req.candidate.candidatePath);
        if (nextDigest !== req.candidate.candidateDigest) {
          req.candidate.candidateDigest = nextDigest;
          this.invalidateCandidateEvidence(req, `任务 ${task.id} 修改了候选目录，旧证据已过期。`);
        }
      }

      if (task) task.status = "completed";
      req.updatedAt = now;
      this.store.recordStateAndEvent(req, {
        timestamp: now,
        traceId: `tr-${req.id}`,
        requirementId: req.id,
        planVersion,
        roleId,
        attemptId,
        externalSessionId: att.externalSessionId,
        type: "attempt_completed",
        summary: `尝试 ${attemptId} 自报完成：${att.summary}`,
        payload: { taskId, changedFiles: att.changedFiles },
      });

      const team = this.getTeamForProject(req.projectPath);
      const role = team.roles.find((r) => r.id === roleId);
      if (role) this.setMemberStatus(role, { state: "idle", activeAttemptId: undefined, activeTaskId: undefined });

      // Check if all tasks in plan finished -> transition to VERIFYING
      if (plan && plan.tasks.every((t) => t.status === "completed") && req.state === "IMPLEMENTING") {
        req.state = "VERIFYING";
        req.updatedAt = new Date().toISOString();
        this.store.saveRequirement(req);
      }

      this.emitSnapshot();
    }
  }

  private async handleConnectorApprovalRequest(
    req: RequirementRecord,
    plan: PlanVersion | undefined,
    task: PlanTask | undefined,
    att: ExecutionAttempt,
    connReq: ConnectorApprovalRequest,
  ): Promise<void> {
    const team = this.getTeamForProject(req.projectPath);
    const role = team.roles.find((r) => r.id === att.roleId);
    const policy = evaluatePermissionPolicy({
      actionKind: connReq.actionKind,
      targetPaths: connReq.targetPaths,
      command: connReq.command,
      roleId: att.roleId,
      roleReadOnly: Boolean(role?.readOnly || task?.mode === "read" || task?.mode === "review"),
      workspacePath: att.workspacePath,
      formalProjectPath: req.projectPath,
      approvedPlan: plan,
      activeTask: task,
    });

    const now = new Date().toISOString();
    const activeConn = this.activeAttempts.get(att.attemptId);

    if (policy.level === "L0") {
      const approved = policy.outcome === "allow";
      const apr: ApprovalRequest = {
        id: `apr-${randomUUID().slice(0, 8)}`,
        requirementId: req.id,
        planVersion: plan?.version,
        taskId: task?.id,
        attemptId: att.attemptId,
        requesterRoleId: att.roleId,
        level: "L0",
        actionKind: connReq.actionKind,
        targetPaths: connReq.targetPaths,
        command: connReq.command,
        reason: policy.reason,
        status: approved ? "approved" : "rejected",
        decidedBy: "host_policy",
        createdAt: now,
        decidedAt: now,
      };
      this.store.saveApproval(apr);
      this.appendEvent(req.id, "approval_decided", `L0 策略引擎自动${approved ? "放行" : "拦截"}：${policy.reason}`, {
        approvalId: apr.id,
        level: "L0",
        approved,
      });
      if (activeConn) {
        await activeConn.respondApproval({
          requestId: connReq.requestId,
          approved,
          reason: policy.reason,
          level: "L0",
          decidedBy: "host_policy",
        });
      }
      this.emitSnapshot();
      return;
    }

    // L1 (Lead) or L2 (User): persist pending request & hold connector until decided
    const aprId = `apr-${randomUUID().slice(0, 8)}`;
    const apr: ApprovalRequest = {
      id: aprId,
      requirementId: req.id,
      planVersion: plan?.version,
      taskId: task?.id,
      attemptId: att.attemptId,
      requesterRoleId: att.roleId,
      level: policy.level,
      actionKind: connReq.actionKind,
      targetPaths: connReq.targetPaths,
      command: connReq.command,
      reason: `${connReq.description} — ${policy.reason}`,
      status: policy.level === "L1" && req.leadFaulted ? "escalated_to_user" : "pending",
      createdAt: now,
    };
    this.store.saveApproval(apr);
    this.pendingConnectorApprovals.set(aprId, {
      attemptId: att.attemptId,
      connectorRequestId: connReq.requestId,
    });
    if (role) {
      this.setMemberStatus(role, { state: "waiting_approval" });
    }
    this.appendEvent(req.id, "approval_requested", `等待 ${apr.level} 审批：${apr.reason}`, {
      approvalId: aprId,
      level: apr.level,
      actionKind: apr.actionKind,
    });
    this.emitSnapshot();
  }

  private handleVerificationOrReviewFailure(
    req: RequirementRecord,
    errorMessage: string,
    attempt?: ExecutionAttempt,
  ): void {
    const cbConfig = this.store.getCircuitBreakerConfig();
    const res = recordFailureForCircuitBreaker(req.circuitBreaker, cbConfig, errorMessage);
    req.circuitBreaker = res.state;
    if (attempt) attempt.errorFingerprint = res.fingerprint;

    if (res.trippedNow) {
      req.previousActiveState = req.state;
      req.state = "PAUSED";
      req.pauseReason = res.state.detail;
      this.store.recordStateAndEvent(req, {
        timestamp: new Date().toISOString(),
        traceId: `tr-${req.id}`,
        requirementId: req.id,
        type: "circuit_breaker_tripped",
        summary: res.state.detail ?? "同错误指纹连续失败触发熔断暂停。",
        payload: {
          reason: res.state.reason,
          fingerprint: res.fingerprint,
          consecutiveErrorCount: res.state.consecutiveErrorCount,
        },
      });
    } else if (res.state.consecutiveErrorCount >= 2 && req.state !== "JOINT_DIAGNOSIS") {
      // Multi-round failure triggers Joint Diagnosis before hitting hard breaker
      req.state = "JOINT_DIAGNOSIS";
      this.store.recordStateAndEvent(req, {
        timestamp: new Date().toISOString(),
        traceId: `tr-${req.id}`,
        requirementId: req.id,
        type: "requirement_state_changed",
        summary: `连续失败 ${res.state.consecutiveErrorCount} 次，自动召集团队联合诊断调整修复策略。`,
        payload: { fingerprint: res.fingerprint, count: res.state.consecutiveErrorCount },
      });
    } else {
      this.store.saveRequirement(req);
    }
  }

  /** Record a rework round progress check for no-progress circuit breaking. */
  recordReworkRound(
    requirementId: string,
    previousDigest: string,
    previousPassedCount: number,
  ): { trippedNow: boolean } {
    const req = this.store.getRequirement(requirementId);
    if (!req || !req.candidate) return { trippedNow: false };
    const currentPassed = req.evidence.filter(
      (e) => e.candidateDigest === req.candidate!.candidateDigest && e.status === "PASSED",
    ).length;

    const res = recordReworkProgress(req.circuitBreaker, this.store.getCircuitBreakerConfig(), {
      previousDigest,
      currentDigest: req.candidate.candidateDigest,
      previousPassedCount,
      currentPassedCount: currentPassed,
    });
    req.circuitBreaker = res.state;
    if (res.trippedNow) {
      req.previousActiveState = req.state;
      req.state = "PAUSED";
      req.pauseReason = res.state.detail;
      this.store.recordStateAndEvent(req, {
        timestamp: new Date().toISOString(),
        traceId: `tr-${req.id}`,
        requirementId: req.id,
        type: "circuit_breaker_tripped",
        summary: res.state.detail ?? "连续返工无进展触发熔断暂停。",
        payload: { reason: "no_progress_rework", count: res.state.noProgressReworkCount },
      });
    } else {
      this.store.saveRequirement(req);
    }
    this.emitSnapshot();
    return { trippedNow: res.trippedNow };
  }

  private invalidateCandidateEvidence(req: RequirementRecord, reason: string): void {
    let invalidated = 0;
    for (const ev of req.evidence) {
      if (ev.status !== "STALE") {
        ev.status = "STALE";
        invalidated += 1;
      }
    }
    for (const rev of req.reviews) {
      if (!rev.stale) {
        rev.stale = true;
        invalidated += 1;
      }
    }
    for (const d of req.deliveries) {
      d.confirmationEligible = false;
    }
    if (invalidated > 0) {
      this.appendEvent(req.id, "evidence_marked_stale", reason, {
        invalidatedCount: invalidated,
        candidateDigest: req.candidate?.candidateDigest,
      });
    }
  }

  private advanceQueueIfIdle(projectPath: string): RequirementRecord | null {
    const current = this.getActiveRequirement(projectPath);
    if (current) return current;
    const queued = this.store
      .listRequirements(projectPath)
      .filter((r) => r.state === "QUEUED")
      .sort((a, b) => a.queueOrder - b.queueOrder);
    const next = queued[0];
    if (!next) return null;

    next.state = "RESEARCH_DISCUSSING";
    next.preResearchOnly = false;
    next.updatedAt = new Date().toISOString();
    this.store.recordStateAndEvent(next, {
      timestamp: next.updatedAt,
      traceId: `tr-${next.id}`,
      requirementId: next.id,
      type: "requirement_state_changed",
      summary: `前项已确认归档，正式启动队列下一项需求「${next.title}」进入调研。`,
      payload: { state: next.state },
    });
    return next;
  }

  private async cancelRequirementAttempts(requirementId: string, reason: string): Promise<void> {
    const req = this.store.getRequirement(requirementId);
    if (!req) return;
    for (const att of req.attempts) {
      if (att.status === "running" || att.status === "pending") {
        const fence = this.taskFences.get(`${requirementId}:${att.taskId}`);
        fence?.close(att.attemptId);
        const active = this.activeAttempts.get(att.attemptId);
        if (active) {
          await active.cancel(reason).catch(() => {});
        }
        this.cleanupFinishedAttempt(att.attemptId);
        att.status = "cancelled";
        att.finishedAt = new Date().toISOString();
      }
    }
    this.store.saveRequirement(req);
  }

  private cleanupFinishedAttempt(attemptId: string): void {
    this.activeAttempts.delete(attemptId);
    this.mcpServer.revokeAttemptTokens(attemptId);
    this.store.clearInflightProcess(attemptId);
  }

  /** Reuse the configuration already read when assembling a snapshot. */
  private syncMemberStatuses(team = this.projectPath ? this.store.getTeamConfig(this.projectPath) : null): void {
    if (!team) return;
    const activeIds = new Set(team.roles.map((r) => r.id));
    for (const key of Array.from(this.memberStates.keys())) {
      if (!activeIds.has(key)) this.memberStates.delete(key);
    }
    for (const r of team.roles) {
      const existing = this.memberStates.get(r.id);
      if (!existing) {
        this.memberStates.set(r.id, {
          roleId: r.id,
          name: r.name,
          kind: r.kind,
          toolId: r.toolId,
          state: this.pausedRoles.has(r.id) ? "paused" : "idle",
        });
      } else {
        existing.name = r.name;
        existing.kind = r.kind;
        existing.toolId = r.toolId;
      }
    }
  }

  private setMemberStatus(
    role: RoleDefinition,
    patch: Partial<MemberRuntimeStatus>,
  ): void {
    const cur = this.memberStates.get(role.id) ?? {
      roleId: role.id,
      name: role.name,
      kind: role.kind,
      toolId: role.toolId,
      state: "idle" as const,
    };
    this.memberStates.set(role.id, { ...cur, ...patch });
  }

  private appendEvent(
    requirementId: string,
    type: OrchestrationEventType,
    summary: string,
    payload: Record<string, unknown>,
  ): OrchestrationEvent {
    return this.store.appendEvent({
      timestamp: new Date().toISOString(),
      traceId: `tr-${requirementId}`,
      requirementId,
      type,
      summary,
      payload,
    });
  }
}
