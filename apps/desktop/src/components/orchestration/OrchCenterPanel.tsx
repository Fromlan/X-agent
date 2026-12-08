/**
 * Center workbench for X-agent 2.0: calm Graphite editorial layout with connected progress rail,
 * single-focus hero card (decision gate / composer / delivery confirmation), tasks & sandboxes,
 * Godot E1-E3 verification, and causal trace log.
 */
import { Fragment, useState, type ReactNode } from "react";
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  Download,
  GitBranch,
  GitMerge,
  ListChecks,
  MessageSquare,
  PanelLeft,
  PanelRight,
  FolderOpen,
  Plus,
  Play,
  RotateCcw,
  Send,
  ShieldAlert,
  Sparkles,
  X,
  XCircle,
} from "lucide-react";
import type {
  OrchestrationSnapshot,
  RequirementRecord,
  RequirementState,
} from "@shared/orchestration";

type CenterTab = "discussion" | "tasks" | "verification" | "events";

const PROFILE_LABELS: Record<string, string> = {
  quick: "快速轨道",
  standard: "标准轨道",
  full: "完整团队",
};

const TASK_STATUS_LABELS: Record<string, string> = {
  pending: "待执行",
  claimed: "已认领",
  running: "执行中",
  completed: "已完成",
  failed: "失败",
  blocked: "已阻塞",
  cancelled: "已取消",
};

const EVIDENCE_STATUS_LABELS: Record<string, string> = {
  PASSED: "通过",
  FAILED: "失败",
  BLOCKED: "阻塞",
  UNVERIFIED: "未验证",
  STALE: "已过期",
};

const RAIL_STEPS: Array<{ key: RequirementState; label: string }> = [
  { key: "RESEARCH_DISCUSSING", label: "调研" },
  { key: "AWAITING_DESIGN_CHOICE", label: "方案" },
  { key: "AWAITING_PLAN_APPROVAL", label: "计划" },
  { key: "IMPLEMENTING", label: "实施" },
  { key: "VERIFYING", label: "验收" },
  { key: "AWAITING_USER_CONFIRMATION", label: "确认" },
  { key: "ARCHIVED", label: "归档" },
];

/** Map all requirement states (including rework/delivery intermediates) onto the 7-stage rail. */
function resolveRailIndex(state: RequirementState): number {
  switch (state) {
    case "QUEUED":
      return -1;
    case "RESEARCH_DISCUSSING":
      return 0;
    case "AWAITING_DESIGN_CHOICE":
      return 1;
    case "AWAITING_PLAN_APPROVAL":
      return 2;
    case "IMPLEMENTING":
    case "REWORKING":
    case "JOINT_DIAGNOSIS":
      return 3;
    case "VERIFYING":
    case "MERGING_DELIVERING":
      return 4;
    case "AWAITING_USER_CONFIRMATION":
    case "SEDIMENTING_ARCHIVING":
      return 5;
    case "ARCHIVED":
      return 6;
    default:
      return -1;
  }
}

/** Choose the first useful view when opening a requirement. */
function stageTab(state?: RequirementState): CenterTab {
  if (state === "IMPLEMENTING" || state === "REWORKING") return "tasks";
  if (state === "VERIFYING" || state === "AWAITING_USER_CONFIRMATION" || state === "MERGING_DELIVERING") return "verification";
  if (state === "ARCHIVED") return "verification";
  if (state === "ABORTED") return "tasks";
  return "discussion";
}

interface Props {
  drafts: Map<string, string>;
  showLeft: boolean;
  showRight: boolean;
  onToggleLeft: () => void;
  onToggleRight: () => void;
  onStart: () => void;
  composer: ReactNode;
  composing: boolean;
  snapshot: OrchestrationSnapshot;
  requirement: RequirementRecord | null;
  busy: boolean;
  notice: { kind: "info" | "error"; text: string } | null;
  onClearNotice: () => void;
  onResumeRestart: () => Promise<void>;
  onResolveBreaker: (reqId: string, action: "continue" | "abort") => Promise<void>;
  onDecideApproval: (approvalId: string, approved: boolean, decidedBy: "lead" | "user") => Promise<void>;
  onSendDirective: (reqId: string, text: string) => Promise<boolean>;
  onRunLeadTurn: (reqId: string, instruction?: string) => Promise<boolean>;
  onSelectDesign: (reqId: string, optionId: string) => Promise<void>;
  onApprovePlan: (reqId: string, planVersion: number) => Promise<boolean>;
  onCoreChange: (reqId: string, desc: string) => Promise<boolean>;
  onDispatchTasks: (reqId: string) => Promise<void>;
  onRunVerification: (reqId: string, level: "E1" | "E2" | "E3", scenePath?: string, requireVideo?: boolean) => Promise<void>;
  onDeliver: (reqId: string, summary: string) => Promise<void>;
  onRestoreDelivery: (reqId: string, deliveryVersion: number) => Promise<void>;
  onRework: (reqId: string, feedback: string) => Promise<boolean>;
  onConfirmComplete: (reqId: string, deliveryVersion: number) => Promise<void>;
  onExportDiagnostics: () => Promise<void>;
}

/** Keep project actions reachable even with both side panels closed. */
export function OrchCenterPanel({
  drafts, showLeft, showRight, onToggleLeft, onToggleRight, onStart, composer, composing,
  snapshot,
  requirement,
  busy,
  notice,
  onClearNotice,
  onResumeRestart,
  onResolveBreaker,
  onDecideApproval,
  onSendDirective,
  onRunLeadTurn,
  onSelectDesign,
  onApprovePlan,
  onCoreChange,
  onDispatchTasks,
  onRunVerification,
  onDeliver,
  onRestoreDelivery,
  onRework,
  onConfirmComplete,
  onExportDiagnostics,
}: Props) {
  const [tab, setTab] = useState<CenterTab>(() => stageTab(requirement?.state));
  const id = requirement?.id ?? "";
  const [directive, setText] = useState(() => drafts.get(id) ?? "");
  /** Restore per-requirement input after a switch without persisting private text. */
  const setDirective = (value: string) => {
    if (value) drafts.set(id, value);
    else drafts.delete(id);
    setText(value);
  };
  const closed = requirement?.state === "ARCHIVED" || requirement?.state === "ABORTED";
  const [reworkNote, setReworkNote] = useState("");
  const [coreChangeNote, setCoreChangeNote] = useState("");
  const [showCoreChange, setShowCoreChange] = useState(false);
  const [verifyScene, setVerifyScene] = useState("res://main.tscn");
  const [requireVideo, setRequireVideo] = useState(false);
  const [handoffPreview, setHandoffPreview] = useState<string | null>(null);

  const activePlan = requirement?.plans.find(
    (p) => p.version === requirement.activePlanVersion,
  );
  const activeDelivery = requirement?.deliveries.find(
    (d) => d.deliveryVersion === requirement.activeDeliveryVersion,
  );

  const railIdx = requirement ? resolveRailIndex(requirement.state) : -1;
  const isArchived = requirement?.state === "ARCHIVED";

  const reqDiscussions = requirement
    ? snapshot.discussions.filter((d) => d.requirementId === requirement.id)
    : [];

  const events = snapshot.recentEvents.filter((event) => event.requirementId === requirement?.id);
  const hasOpenGate =
    Boolean(requirement?.designDecision && requirement.state === "AWAITING_DESIGN_CHOICE") ||
    Boolean(activePlan && activePlan.status === "draft");

  const handleSendDirective = async () => {
    if (!requirement || !directive.trim() || busy) return;
    if (await onSendDirective(requirement.id, directive.trim())) setDirective("");
  };

  return (
    <main className="orch-pane orch-center">
      <div className="orch-pane-header">
        <button className="orch-btn orch-btn-ghost orch-btn-icon" aria-label="需求队列" aria-expanded={showLeft}
          title={showLeft ? "收起需求队列" : "展开需求队列"} onClick={onToggleLeft}><PanelLeft size={16} /></button>
        {requirement && !composing ? <div className="orch-tabs" role="tablist" aria-label="工作台视图">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "discussion"}
            className={`orch-tab ${tab === "discussion" ? "active" : ""}`}
            onClick={() => setTab("discussion")}
          >
            <MessageSquare size={13} /> 讨论
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "tasks"}
            className={`orch-tab ${tab === "tasks" ? "active" : ""}`}
            onClick={() => setTab("tasks")}
          >
            <ListChecks size={13} /> 任务
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "verification"}
            className={`orch-tab ${tab === "verification" ? "active" : ""}`}
            onClick={() => setTab("verification")}
          >
            <GitMerge size={13} /> 验收
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "events"}
            className={`orch-tab ${tab === "events" ? "active" : ""}`}
            onClick={() => setTab("events")}
          >
            <Activity size={13} /> 日志
          </button>
        </div> : <span className="orch-pane-title orch-truncate">{composing ? snapshot.projectPath?.split(/[\\/]/).pop() : "工作台"}</span>}
        <span className="orch-flex-1" />
        {busy && <span role="status" className="orch-muted">处理中…</span>}
        {!showLeft && snapshot.projectPath && !composing &&
          <button className="orch-btn orch-btn-ghost orch-btn-icon" aria-label="新建需求" title="新建需求 (Ctrl+N)"
            disabled={busy} onClick={onStart}><Plus size={16} /></button>}
        <button
          type="button"
          className="orch-btn orch-btn-ghost orch-btn-icon"
          disabled={busy}
          onClick={() => void onExportDiagnostics()}
          aria-label="导出协作诊断包" title="导出协作诊断包（已脱敏）"
        >
          <Download size={15} />
        </button>
        <button className="orch-btn orch-btn-ghost orch-btn-icon" aria-label="团队与工具" aria-expanded={showRight}
          title={showRight ? "收起团队与工具" : "展开团队与工具"} onClick={onToggleRight}><PanelRight size={16} /></button>
      </div>

      <div className="orch-center-scroll" key={composing ? "new" : tab}>
        <div className="orch-center-inner">
          {/* Actionable Global Attention Strip: Restart Resume / Circuit Breaker / Approvals */}

          {snapshot.awaitingManualResume && (
            <div className="orch-banner orch-banner-warning">
              <div className="orch-banner-body">
                <div className="orch-banner-title">
                  <AlertTriangle size={14} /> 重启恢复现场 · 已核对 {snapshot.recoveredOrphans.length} 个残留进程
                </div>
                <div className="orch-banner-sub">
                  点击继续前不会自动发起模型推理，待决审批与确认状态已保留。
                </div>
              </div>
              <button
                type="button"
                className="orch-btn orch-btn-primary orch-btn-sm"
                disabled={busy}
                onClick={() => void onResumeRestart()}
              >
                <Play size={12} /> 继续执行
              </button>
            </div>
          )}

          {requirement?.circuitBreaker.tripped && (
            <div className="orch-banner orch-banner-danger">
              <div className="orch-banner-body">
                <div className="orch-banner-title">
                  <ShieldAlert size={14} /> 熔断保护已暂停当前需求
                </div>
                <div className="orch-banner-sub">{requirement.circuitBreaker.detail}</div>
              </div>
              <div className="orch-row">
                <button
                  type="button"
                  className="orch-btn orch-btn-primary orch-btn-sm"
                  disabled={busy}
                  onClick={() => void onResolveBreaker(requirement.id, "continue")}
                >
                  解除继续
                </button>
                <button
                  type="button"
                  className="orch-btn orch-btn-danger orch-btn-sm"
                  disabled={busy}
                  onClick={() => void onResolveBreaker(requirement.id, "abort")}
                >
                  中止需求
                </button>
              </div>
            </div>
          )}

          {snapshot.pendingApprovals.map((apr) => (
            <div key={apr.id} className="orch-banner orch-banner-warning">
              <div className="orch-banner-body">
                <div className="orch-banner-title">
                  <ShieldAlert size={14} />
                  <span>[{apr.level}] {apr.actionKind}</span>
                  <span className="orch-chip">{apr.requesterRoleId}</span>
                </div>
                <div className="orch-banner-sub">{apr.reason}</div>
                {apr.command && <div className="orch-mono">{apr.command}</div>}
                {apr.targetPaths.length > 0 && (
                  <div className="orch-muted">{apr.targetPaths.join(", ")}</div>
                )}
              </div>
              <div className="orch-row">
                <button
                  type="button"
                  className="orch-btn orch-btn-primary orch-btn-sm"
                  disabled={busy}
                  onClick={() => void onDecideApproval(apr.id, true, "user")}
                >
                  <Check size={12} /> 批准
                </button>
                <button
                  type="button"
                  className="orch-btn orch-btn-danger orch-btn-sm"
                  disabled={busy}
                  onClick={() => void onDecideApproval(apr.id, false, "user")}
                >
                  <XCircle size={12} /> 拒绝
                </button>
              </div>
            </div>
          ))}

          {composer}
          {composing ? null : !requirement ? (
            <div className="orch-empty-state">
              <div className="orch-empty-icon"><FolderOpen size={24} /></div>
              <h1 className="orch-empty-title">{snapshot.projectPath ? "想为工程添加什么？" : "打开工程，开始协作"}</h1>
              <div className="orch-empty-hint">
                {snapshot.projectPath ? "写下目标和验收要求，再选择执行方式。" : "选择 Godot 4 或其他本地工程目录。"}
              </div>
              <button className="orch-btn orch-btn-primary" disabled={busy} onClick={onStart}>
                {snapshot.projectPath ? <><Plus size={15} /> 创建首个需求</> : <><FolderOpen size={15} /> 选择工程</>}
              </button>
            </div>
          ) : (
            <>
              {/* Borderless Editorial Header & Connected Progress Rail */}
              <header className="orch-req-header">
                <div className="orch-row-between">
                  <h1 className="orch-req-heading">{requirement.title}</h1>
                  <div className="orch-row">
                    <span className="orch-chip orch-chip-blue">
                      {PROFILE_LABELS[requirement.profile] ?? requirement.profile}
                    </span>
                    {requirement.leadFaulted && (
                      <span className="orch-chip orch-chip-red">负责人故障</span>
                    )}
                    {!closed && <button
                      type="button"
                      className="orch-btn orch-btn-ghost orch-btn-sm"
                      disabled={busy}
                      onClick={() => setShowCoreChange((v) => !v)}
                    >
                      <GitBranch size={12} /> 变更需求
                    </button>}
                  </div>
                </div>

                {requirement.description && requirement.description !== requirement.title && (
                  <p className="orch-req-desc">{requirement.description}</p>
                )}

                <div className="orch-rail" aria-label="需求进度">
                  {RAIL_STEPS.map((step, i) => {
                    const done = isArchived || railIdx > i;
                    const current = !isArchived && railIdx === i;
                    return (
                      <Fragment key={step.key}>
                        {i > 0 && <span className={`orch-rail-sep ${done ? "done" : ""}`} />}
                        <button type="button" aria-current={current ? "step" : undefined}
                          onClick={() => setTab(step.key === "ARCHIVED" ? "events" : stageTab(step.key))}
                          className={`orch-rail-node ${done ? "done" : current ? "current" : ""}`}>
                          {done ? (
                            <Check size={11} />
                          ) : current ? (
                            <span className="orch-dot orch-dot-blue" />
                          ) : null}
                          {step.label}
                        </button>
                      </Fragment>
                    );
                  })}
                </div>

                {showCoreChange && (
                  <div className="orch-card-subtle orch-section-stack">
                    <div className="orch-muted">
                      变更后将暂停全队、撤销旧计划并重新进入方案比选。
                    </div>
                    <textarea
                      className="orch-textarea"
                      placeholder="输入新的核心需求说明"
                      disabled={busy}
                      value={coreChangeNote}
                      onChange={(e) => setCoreChangeNote(e.target.value)}
                    />
                    <div className="orch-row-between">
                      <button
                        type="button"
                        className="orch-btn orch-btn-ghost orch-btn-sm"
                        onClick={() => setShowCoreChange(false)}
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        className="orch-btn orch-btn-danger orch-btn-sm"
                        disabled={busy || !coreChangeNote.trim()}
                        onClick={async () => {
                          if (!await onCoreChange(requirement.id, coreChangeNote.trim())) return;
                          setTab("discussion");
                          setCoreChangeNote("");
                          setShowCoreChange(false);
                        }}
                      >
                        确认变更并重开调研
                      </button>
                    </div>
                  </div>
                )}
              </header>

              {/* TAB 1: Discussion & Lead */}
              {tab === "discussion" && (
                <div key="discussion" className="orch-section-stack">
                  {requirement.designDecision &&
                    requirement.state === "AWAITING_DESIGN_CHOICE" && (
                      <section className="orch-hero-card">
                        <div className="orch-row-between">
                          <span className="orch-pane-title">
                            <Sparkles size={14} /> 选择设计方案
                          </span>
                          <span className="orch-chip orch-chip-blue">待决策</span>
                        </div>
                        <div className="orch-muted">
                          {requirement.designDecision.recommendationRationale}
                        </div>
                        {requirement.designDecision.options.map((opt) => (
                          <div
                            key={opt.id}
                            className={`orch-option-card ${opt.recommended ? "orch-option-recommended" : ""}`}
                          >
                            <div className="orch-row-between">
                              <div className="orch-row">
                                <span className="orch-label-strong">{opt.title}</span>
                                {opt.recommended && (
                                  <span className="orch-chip orch-chip-green">推荐</span>
                                )}
                              </div>
                              <button
                                type="button"
                                className={`orch-btn orch-btn-sm ${opt.recommended ? "orch-btn-primary" : ""}`}
                                disabled={busy}
                                onClick={() => void onSelectDesign(requirement.id, opt.id)}
                              >
                                采用此方案
                              </button>
                            </div>
                            <div className="orch-muted">{opt.summary}</div>
                            <div className="orch-meta-row">
                              <span>体验 · {opt.gameplayExperience}</span>
                              <span>代价 · {opt.implementationCost}</span>
                            </div>
                          </div>
                        ))}
                      </section>
                    )}

                  {activePlan && activePlan.status === "draft" && (
                    <section className="orch-hero-card">
                      <div className="orch-row-between">
                        <span className="orch-pane-title">
                          <ListChecks size={14} /> 确认实施计划 v{activePlan.version}
                        </span>
                        <button
                          type="button"
                          className="orch-btn orch-btn-primary"
                          disabled={busy}
                          onClick={async () => { if (await onApprovePlan(requirement.id, activePlan.version)) setTab("tasks"); }}
                        >
                          <Check size={13} /> 批准计划并实施
                        </button>
                      </div>
                      <div className="orch-muted">{activePlan.summary}</div>
                      <div className="orch-meta-row">
                        <span>{activePlan.tasks.length} 项任务</span>
                        <span>{activePlan.acceptanceCriteria.length} 条验收标准</span>
                      </div>
                    </section>
                  )}

                  {!closed && <section className={hasOpenGate ? "orch-card" : "orch-hero-card"}>
                    <textarea
                      className="orch-composer-textarea"
                      placeholder="向负责人下达指令或补充需求..."
                      disabled={busy}
                      value={directive}
                      onChange={(e) => setDirective(e.target.value)}
                      onKeyDown={(e) => {
                        if (!e.nativeEvent.isComposing && (e.ctrlKey || e.metaKey) && e.key === "Enter") {
                          e.preventDefault();
                          void handleSendDirective();
                        }
                      }}
                    />
                    <div className="orch-composer-footer">
                      {hasOpenGate ? <span className="orch-muted">等待你的决定</span> : <button
                        type="button"
                        className={directive.trim() ? "orch-btn" : "orch-btn orch-btn-primary"}
                        disabled={busy || snapshot.awaitingManualResume || requirement.circuitBreaker.tripped || requirement.state === "SHELVED" || (requirement.state === "QUEUED" && !requirement.preResearchOnly)}
                        onClick={async () => {
                          if (await onRunLeadTurn(requirement.id, directive.trim() || undefined)) setDirective("");
                        }}
                      >
                        <Play size={13} /> 推进当前阶段
                      </button>}
                      <button
                        type="button"
                        className={directive.trim() ? "orch-btn orch-btn-primary" : "orch-btn"}
                        title="发送指令 (Ctrl+Enter)"
                        disabled={busy || !directive.trim()}
                        onClick={() => void handleSendDirective()}
                      >
                        <Send size={13} /> 发送
                      </button>
                    </div>
                  </section>}

                  {reqDiscussions.length === 0 ? (
                    <div className="orch-empty-quiet">暂无讨论记录</div>
                  ) : (
                    reqDiscussions.map((msg) => (
                      <article
                        key={msg.id}
                        className={`orch-msg ${msg.senderKind === "user" ? "orch-msg-user" : ""}`}
                      >
                        <div className="orch-row-between">
                          <div className="orch-row">
                            <span className="orch-label-strong">{msg.senderRoleId}</span>
                            <span className="orch-chip">{msg.intent}</span>
                            {msg.round !== undefined && (
                              <span className="orch-chip">R{msg.round}/5</span>
                            )}
                            {msg.mentions.map((m) => (
                              <span key={m} className="orch-chip orch-chip-blue">
                                @{m}
                              </span>
                            ))}
                          </div>
                          <span className="orch-mono orch-muted">
                            {new Date(msg.createdAt).toLocaleTimeString()}
                          </span>
                        </div>
                        <div className="orch-label-strong">{msg.summary}</div>
                        <div className="orch-msg-body">{msg.body}</div>
                      </article>
                    ))
                  )}
                </div>
              )}

              {/* TAB 2: Tasks & Attempts */}
              {tab === "tasks" && (
                <div key="tasks" className="orch-section-stack">
                  <div className="orch-row-between">
                    <div className="orch-meta-row">
                      <span>{activePlan ? `计划 v${activePlan.version} · ${activePlan.status}` : "未提交计划"}</span>
                      <span>{requirement.sandboxes.length} 个隔离沙箱</span>
                    </div>
                    <div className="orch-row">
                      <button
                        type="button"
                        className="orch-btn orch-btn-ghost orch-btn-sm"
                        disabled={busy || snapshot.members.length < 2}
                        onClick={async () => {
                          const from = snapshot.members[0]?.roleId;
                          const to = snapshot.members[1]?.roleId;
                          if (!from || !to) return;
                          const pkg = await window.xAgent.orchestration.previewHandoff({
                            requirementId: requirement.id,
                            fromRoleId: from,
                            toRoleId: to,
                          });
                          setHandoffPreview(pkg ? JSON.stringify(pkg, null, 2) : null);
                        }}
                      >
                        交接预览
                      </button>
                      <button
                        type="button"
                        className="orch-btn orch-btn-primary"
                        disabled={closed || busy || !activePlan || activePlan.status !== "approved" || snapshot.awaitingManualResume}
                        onClick={() => void onDispatchTasks(requirement.id)}
                      >
                        <Play size={13} /> 派发就绪任务
                      </button>
                    </div>
                  </div>

                  {handoffPreview && (
                    <div className="orch-card-subtle">
                      <div className="orch-row-between">
                        <span className="orch-label-strong">跨工具交接摘要（已脱敏）</span>
                        <button
                          type="button"
                          className="orch-btn orch-btn-ghost orch-btn-icon"
                          aria-label="关闭交接预览"
                          onClick={() => setHandoffPreview(null)}
                        >
                          <X size={13} />
                        </button>
                      </div>
                      <div className="orch-code-box">{handoffPreview}</div>
                    </div>
                  )}

                  {!activePlan ? (
                    <div className="orch-empty">等待负责人提交实施计划。</div>
                  ) : (
                    activePlan.tasks.map((task) => (
                      <div key={task.id} className="orch-card">
                        <div className="orch-row-between">
                          <div className="orch-row">
                            <span className="orch-mono">{task.id}</span>
                            <span className="orch-label-strong">{task.title}</span>
                            <span className="orch-chip">{task.mode}</span>
                            <span className="orch-chip orch-chip-blue">{task.assigneeRoleId}</span>
                          </div>
                          <span
                            className={`orch-chip ${
                              task.status === "completed"
                                ? "orch-chip-green"
                                : task.status === "failed" || task.status === "blocked"
                                  ? "orch-chip-red"
                                  : "orch-chip-yellow"
                            }`}
                          >
                            {TASK_STATUS_LABELS[task.status] ?? task.status}
                          </span>
                        </div>
                        <div className="orch-muted">{task.description}</div>
                        <div className="orch-meta-row">
                          <span>依赖 · {task.dependsOn.length ? task.dependsOn.join(", ") : "无"}</span>
                          <span>范围 · {task.fileScopes.length ? task.fileScopes.join(", ") : "只读"}</span>
                        </div>
                        {task.lastError && (
                          <div className="orch-error-text">错误：{task.lastError}</div>
                        )}
                      </div>
                    ))
                  )}

                  {requirement.attempts.length > 0 && (
                    <details className="orch-disclosure">
                      <summary>
                        <span>执行记录 · {requirement.attempts.length} 次</span>
                        <ChevronDown size={14} className="orch-disclosure-chevron" />
                      </summary>
                      <div className="orch-disclosure-body">
                        {requirement.attempts.map((att) => (
                          <div key={att.attemptId} className="orch-attempt-row">
                            <span className="orch-mono">{att.attemptId}</span>
                            <span>{att.roleId} ({att.toolId})</span>
                            <span className="orch-chip">{att.status}</span>
                            {att.isIsolatedSandbox && <span className="orch-chip orch-chip-purple">独立沙箱</span>}
                            <span className="orch-mono">
                              {att.usage
                                ? att.usage.usageUnknown
                                  ? `${att.usage.durationMs}ms · 用量未知`
                                  : `in:${att.usage.inputTokens ?? "?"} out:${att.usage.outputTokens ?? "?"} · ${att.usage.durationMs}ms`
                                : "运行中"}
                            </span>
                            {att.lateEventsCount > 0 && (
                              <span className="orch-chip orch-chip-yellow">拦截迟到事件 {att.lateEventsCount}</span>
                            )}
                          </div>
                        ))}
                      </div>
                    </details>
                  )}
                </div>
              )}

              {/* TAB 3: Verification & Delivery */}
              {tab === "verification" && (
                <div key="verification" className="orch-section-stack">
                  {activeDelivery && requirement.state === "AWAITING_USER_CONFIRMATION" && (
                    <section className="orch-hero-card orch-hero-confirm">
                      <div className="orch-row-between">
                        <span className="orch-pane-title">
                          <CheckCircle2 size={15} className="orch-icon-green" /> 交付 v{activeDelivery.deliveryVersion} · 等待试玩确认
                        </span>
                        <span className="orch-mono orch-muted">{activeDelivery.checkpointId}</span>
                      </div>

                      <div className="orch-row-between">
                        <div className="orch-row">
                          <span className="orch-chip orch-diff-add">
                            +{activeDelivery.appliedFiles.added.length} 新增
                          </span>
                          <span className="orch-chip orch-diff-mod">
                            ~{activeDelivery.appliedFiles.modified.length} 修改
                          </span>
                          <span className="orch-chip orch-diff-del">
                            -{activeDelivery.appliedFiles.deleted.length} 删除
                          </span>
                        </div>

                        <div className="orch-row">
                          <button
                            type="button"
                            className="orch-btn orch-btn-danger"
                            disabled={busy}
                            title="将工作区恢复至交付前检查点"
                            onClick={() => void onRestoreDelivery(requirement.id, activeDelivery.deliveryVersion)}
                          >
                            <RotateCcw size={13} /> 一键恢复
                          </button>
                          <button
                            type="button"
                            className="orch-btn orch-btn-primary"
                            disabled={busy || !activeDelivery.confirmationEligible}
                            title="沉淀长期记忆、归档并推进下一项"
                            onClick={() => void onConfirmComplete(requirement.id, activeDelivery.deliveryVersion)}
                          >
                            <CheckCircle2 size={14} /> 确认完成
                          </button>
                        </div>
                      </div>

                      <hr className="orch-divider" />

                      <div className="orch-row">
                        <input
                          className="orch-input orch-flex-1"
                          placeholder="提出修改意见，打回原范围返工..."
                          disabled={busy}
                          value={reworkNote}
                          onChange={(e) => setReworkNote(e.target.value)}
                        />
                        <button
                          type="button"
                          className="orch-btn"
                          disabled={busy || !reworkNote.trim()}
                          onClick={async () => {
                            if (!await onRework(requirement.id, reworkNote.trim())) return;
                            setTab("tasks");
                            setReworkNote("");
                          }}
                        >
                          打回返工
                        </button>
                      </div>
                    </section>
                  )}

                  <section className="orch-card">
                    <div className="orch-pane-title">Godot 分级验收</div>
                    <div className="orch-row">
                      <input
                        className="orch-input orch-flex-1"
                        value={verifyScene}
                        onChange={(e) => setVerifyScene(e.target.value)}
                        placeholder="目标场景（如 res://main.tscn）"
                      />
                      <label className="orch-checkbox-label">
                        <input
                          type="checkbox"
                          checked={requireVideo}
                          onChange={(e) => setRequireVideo(e.target.checked)}
                        />
                        故事板视频
                      </label>
                    </div>
                    <div className="orch-row-between">
                      <div className="orch-row">
                        <button
                          type="button"
                          className="orch-btn"
                          disabled={closed || busy || !requirement.candidate}
                          onClick={() => void onRunVerification(requirement.id, "E1")}
                        >
                          运行 E1
                        </button>
                        <button
                          type="button"
                          className="orch-btn"
                          disabled={closed || busy || !requirement.candidate}
                          onClick={() => void onRunVerification(requirement.id, "E2", verifyScene, false)}
                        >
                          运行 E2
                        </button>
                        <button
                          type="button"
                          className="orch-btn"
                          disabled={closed || busy || !requirement.candidate}
                          onClick={() => void onRunVerification(requirement.id, "E3", verifyScene, requireVideo)}
                        >
                          运行 E3
                        </button>
                      </div>
                      <button
                        type="button"
                        className={`orch-btn ${
                          requirement.state === "AWAITING_USER_CONFIRMATION" ? "" : "orch-btn-primary"
                        }`}
                        disabled={closed || busy || !requirement.candidate || requirement.state === "AWAITING_USER_CONFIRMATION"}
                        onClick={() => void onDeliver(requirement.id, `交付：${requirement.title}`)}
                      >
                        <GitMerge size={13} /> 合并并交付
                      </button>
                    </div>
                  </section>

                  {requirement.evidence.length > 0 && (
                    <section className="orch-group">
                      <div className="orch-group-label">验收证据 · {requirement.evidence.length}</div>
                      <div className="orch-section-stack">
                        {requirement.evidence.map((ev) => (
                          <div key={ev.id} className="orch-card-subtle">
                            <div className="orch-row-between">
                              <div className="orch-row">
                                <span className="orch-chip orch-chip-purple">{ev.level}</span>
                                <span
                                  className={`orch-chip ${
                                    ev.status === "PASSED"
                                      ? "orch-chip-green"
                                      : ev.status === "STALE" || ev.status === "UNVERIFIED"
                                        ? "orch-chip-yellow"
                                        : "orch-chip-red"
                                  }`}
                                >
                                  {EVIDENCE_STATUS_LABELS[ev.status] ?? ev.status}
                                </span>
                                {ev.saveIsolated && (
                                  <span className="orch-chip">存档隔离</span>
                                )}
                              </div>
                              <span className="orch-mono orch-muted">{ev.candidateDigest.slice(0, 8)}</span>
                            </div>
                            <div className="orch-msg-body">{ev.summary}</div>
                            {ev.artifacts.length > 0 && (
                              <div className="orch-meta-row">
                                {ev.artifacts.map((a, idx) => (
                                  <span key={idx} className="orch-chip">
                                    {a.kind} · {a.label}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </section>
                  )}

                  {requirement.candidate && (
                    <details className="orch-disclosure">
                      <summary>
                        <span>
                          候选工作区 · {requirement.candidate.kind} · {requirement.candidate.candidateDigest.slice(0, 8)}
                        </span>
                        <ChevronDown size={14} className="orch-disclosure-chevron" />
                      </summary>
                      <div className="orch-disclosure-body">
                        <div className="orch-mono">{requirement.candidate.candidatePath}</div>
                        <div className="orch-meta-row">
                          <span>.godot/imported · {requirement.candidate.warmedGodotImported ? "已预热" : "无"}</span>
                          <span>排除敏感文件 · {requirement.candidate.excludedSensitiveFiles.length}</span>
                        </div>
                      </div>
                    </details>
                  )}
                </div>
              )}

              {/* TAB 4: Causal Event Log */}
              {tab === "events" && (
                <div key="events" className="orch-section-stack">
                  <div className="orch-card">
                    <div className="orch-row-between">
                      <span className="orch-pane-title">因果轨迹</span>
                      <span className="orch-muted orch-mono">{events.length} 条</span>
                    </div>
                    {events.length === 0 ? (
                      <div className="orch-empty">当前快照中没有此需求的事件。</div>
                    ) : (
                      events
                        .slice()
                        .reverse()
                        .map((ev) => (
                          <div key={ev.seq} className="orch-event-row">
                            <div className="orch-row-between">
                              <div className="orch-row">
                                <span className="orch-mono">#{ev.seq}</span>
                                <span className="orch-chip">{ev.type}</span>
                                {ev.roleId && <span className="orch-chip orch-chip-blue">{ev.roleId}</span>}
                              </div>
                              <span className="orch-mono orch-muted">
                                {new Date(ev.timestamp).toLocaleTimeString()}
                              </span>
                            </div>
                            <div className="orch-muted">{ev.summary}</div>
                          </div>
                        ))
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {notice && (
        <div
          role={notice.kind === "error" ? "alert" : "status"}
          className={`orch-toast ${notice.kind === "error" ? "orch-toast-error" : ""}`}
        >
          {notice.kind === "error" ? (
            <AlertTriangle size={14} />
          ) : (
            <CheckCircle2 size={14} className="orch-icon-green" />
          )}
          <span>{notice.text}</span>
          <button
            type="button"
            className="orch-btn orch-btn-ghost orch-btn-icon"
            aria-label="关闭提示"
            onClick={onClearNotice}
          >
            <X size={12} />
          </button>
        </div>
      )}
    </main>
  );
}
