/**
 * Left sidebar for X-agent 2.0: project selector, Quick/Standard/Full requirement composer,
 * Hotfix preemption trigger, and serial requirement queue.
 */
import { useState } from "react";
import {
  ArrowLeft,
  ChevronDown,
  Flame,
  FolderOpen,
  Layers,
  Play,
  Plus,
  Search,
  Settings,
  X,
} from "lucide-react";
import type {
  ExecutionProfile,
  OrchestrationSnapshot,
  RequirementRecord,
  RequirementState,
} from "@shared/orchestration";

const STATE_LABELS: Record<RequirementState, string> = {
  QUEUED: "排队中",
  RESEARCH_DISCUSSING: "调研中",
  AWAITING_DESIGN_CHOICE: "待选方案",
  AWAITING_PLAN_APPROVAL: "待批计划",
  IMPLEMENTING: "实施中",
  VERIFYING: "验收中",
  REWORKING: "返工中",
  JOINT_DIAGNOSIS: "联合诊断",
  MERGING_DELIVERING: "交付中",
  AWAITING_USER_CONFIRMATION: "待确认",
  SEDIMENTING_ARCHIVING: "归档中",
  ARCHIVED: "已归档",
  PAUSED: "已暂停",
  SHELVED: "已搁置",
  ABORTED: "已中止",
};

const PROFILE_LABELS: Record<ExecutionProfile, string> = {
  quick: "快速",
  standard: "标准",
  full: "完整",
};

interface Props {
  snapshot: OrchestrationSnapshot;
  selectedReqId: string | null;
  busy: boolean;
  onSelectReq: (id: string) => void;
  onPickProject: () => void;
  onEnqueue: (title: string, description: string, profile: ExecutionProfile) => Promise<void>;
  onHotfix: (title: string, description: string) => Promise<void>;
  onResumeShelved: (id: string) => Promise<void>;
  onEnablePreResearch: (id: string) => Promise<void>;
  onReturnToLegacy?: () => void;
  onOpenSettings?: () => void;
}

/** Resolve soft tonal badge class for a requirement lifecycle state. */
function stateChipTone(req: RequirementRecord): string {
  if (req.state === "AWAITING_USER_CONFIRMATION" || req.state === "ARCHIVED") {
    return "orch-chip-green";
  }
  if (req.state === "PAUSED" || req.state === "ABORTED" || req.circuitBreaker.tripped) {
    return "orch-chip-red";
  }
  if (req.state === "SHELVED" || req.state === "REWORKING" || req.state === "JOINT_DIAGNOSIS") {
    return "orch-chip-yellow";
  }
  return "orch-chip-blue";
}

export function OrchSidebar({
  snapshot,
  selectedReqId,
  busy,
  onSelectReq,
  onPickProject,
  onEnqueue,
  onHotfix,
  onResumeShelved,
  onEnablePreResearch,
  onReturnToLegacy,
  onOpenSettings,
}: Props) {
  const [showNew, setShowNew] = useState(false);
  const [hotfixMode, setHotfixMode] = useState(false);
  const [title, setTitle] = useState("");
  const [desc, setDesc] = useState("");
  const [profile, setProfile] = useState<ExecutionProfile>("standard");

  const projectName = snapshot.projectPath
    ? snapshot.projectPath.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || snapshot.projectPath
    : "未选择工程";

  const activeReq = snapshot.requirements.find((r) => r.id === snapshot.activeRequirementId);
  const canPreResearch = activeReq?.state === "AWAITING_USER_CONFIRMATION";

  const handleSubmit = async () => {
    if (!title.trim()) return;
    if (hotfixMode) {
      await onHotfix(title.trim(), desc.trim() || title.trim());
    } else {
      await onEnqueue(title.trim(), desc.trim() || title.trim(), profile);
    }
    setTitle("");
    setDesc("");
    setShowNew(false);
    setHotfixMode(false);
  };

  const renderGroup = (label: string, items: RequirementRecord[]) => {
    if (items.length === 0) return null;
    return (
      <div className="orch-group">
        <div className="orch-group-label">
          {label} · {items.length}
        </div>
        {items.map((req) => (
          <div
            key={req.id}
            role="button"
            tabIndex={0}
            className={`orch-req-item ${selectedReqId === req.id ? "selected" : ""}`}
            onClick={() => onSelectReq(req.id)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") onSelectReq(req.id);
            }}
          >
            <div className="orch-req-title" title={req.title}>
              {req.title}
            </div>
            <div className="orch-meta-row">
              <span className={`orch-chip ${stateChipTone(req)}`}>
                {STATE_LABELS[req.state]}
              </span>
              <span>{PROFILE_LABELS[req.profile]}</span>
              {req.preResearchOnly && req.state === "QUEUED" && (
                <span className="orch-chip orch-chip-purple">预调研</span>
              )}
            </div>
            {req.state === "SHELVED" && (
              <div className="orch-row">
                <button
                  type="button"
                  className="orch-btn orch-btn-sm"
                  disabled={busy}
                  onClick={(e) => {
                    e.stopPropagation();
                    void onResumeShelved(req.id);
                  }}
                >
                  <Play size={11} /> 恢复原需求
                </button>
              </div>
            )}
            {req.state === "QUEUED" && canPreResearch && !req.preResearchOnly && (
              <div className="orch-row">
                <button
                  type="button"
                  className="orch-btn orch-btn-sm"
                  disabled={busy}
                  onClick={(e) => {
                    e.stopPropagation();
                    void onEnablePreResearch(req.id);
                  }}
                >
                  <Search size={11} /> 仅预调研
                </button>
              </div>
            )}
          </div>
        ))}
      </div>
    );
  };

  const activeItems = snapshot.requirements.filter(
    (r) => r.state !== "QUEUED" && r.state !== "ARCHIVED" && r.state !== "ABORTED" && r.state !== "SHELVED",
  );
  const shelvedItems = snapshot.requirements.filter((r) => r.state === "SHELVED");
  const queuedItems = snapshot.requirements.filter((r) => r.state === "QUEUED");
  const closedItems = snapshot.requirements.filter(
    (r) => r.state === "ARCHIVED" || r.state === "ABORTED",
  );

  return (
    <aside className="orch-pane orch-sidebar" aria-label="需求队列">
      <div className="orch-pane-header">
        <span className="orch-pane-title" title={snapshot.projectPath ?? undefined}>
          <Layers size={14} className="orch-icon-muted" />
          <span className="orch-truncate">{projectName}</span>
        </span>
        <button
          type="button"
          className="orch-btn orch-btn-ghost orch-btn-sm"
          onClick={onPickProject}
          disabled={busy}
          title="切换工程目录"
        >
          <FolderOpen size={13} /> 工程
        </button>
      </div>

      <div className="orch-scroll">
        <div className="orch-row">
          <button
            type="button"
            className="orch-btn orch-btn-tonal orch-flex-1"
            disabled={busy || !snapshot.projectPath}
            onClick={() => {
              setHotfixMode(false);
              setShowNew((v) => !v);
            }}
          >
            <Plus size={14} /> 新建需求
          </button>
          <button
            type="button"
            className="orch-btn orch-btn-ghost"
            disabled={busy || !snapshot.projectPath}
            title="搁置当前需求，插队快速热修"
            onClick={() => {
              setHotfixMode(true);
              setShowNew(true);
            }}
          >
            <Flame size={13} /> 热修
          </button>
        </div>

        {showNew && (
          <div className="orch-card-subtle orch-section-stack">
            <div className="orch-row-between">
              <span className="orch-label-strong">
                {hotfixMode ? "紧急热修" : "新建需求"}
              </span>
              <button
                type="button"
                className="orch-btn orch-btn-ghost orch-btn-icon"
                aria-label="关闭"
                onClick={() => setShowNew(false)}
              >
                <X size={13} />
              </button>
            </div>
            <input
              className="orch-input"
              placeholder="需求标题（如：添加土狼时间跳跃）"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
            <textarea
              className="orch-textarea"
              placeholder="目标、验收要点与约束"
              value={desc}
              onChange={(e) => setDesc(e.target.value)}
            />
            {!hotfixMode && (
              <div className="orch-select-wrap orch-select-wrap-full">
                <select
                  className="orch-select"
                  aria-label="执行轨道"
                  value={profile}
                  onChange={(e) => setProfile(e.target.value as ExecutionProfile)}
                >
                  <option value="quick">快速轨道 · 单脚本 / 调参</option>
                  <option value="standard">标准轨道 · 常规功能</option>
                  <option value="full">完整团队 · 核心玩法 / 架构</option>
                </select>
                <ChevronDown size={13} className="orch-select-chevron" />
              </div>
            )}
            <div className="orch-row-between">
              <button
                type="button"
                className="orch-btn orch-btn-ghost orch-btn-sm"
                onClick={() => setShowNew(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="orch-btn orch-btn-primary orch-btn-sm"
                disabled={busy || !title.trim()}
                onClick={() => void handleSubmit()}
              >
                {hotfixMode ? "开始热修" : "加入队列"}
              </button>
            </div>
          </div>
        )}

        {snapshot.requirements.length === 0 ? (
          <div className="orch-empty">
            {snapshot.projectPath ? "暂无需求，点击上方新建。" : "请先选择工程目录。"}
          </div>
        ) : (
          <>
            {renderGroup("进行中", activeItems)}
            {renderGroup("已搁置", shelvedItems)}
            {renderGroup("等待队列", queuedItems)}
            {renderGroup("已归档", closedItems)}
          </>
        )}
      </div>

      <div className="orch-pane-footer">
        {onReturnToLegacy && (
          <button
            type="button"
            className="orch-btn orch-btn-ghost orch-btn-sm"
            data-testid="return-legacy-btn"
            onClick={onReturnToLegacy}
          >
            <ArrowLeft size={13} /> 返回单会话
          </button>
        )}
        {onOpenSettings && (
          <button
            type="button"
            className="orch-btn orch-btn-ghost orch-btn-sm"
            onClick={onOpenSettings}
          >
            <Settings size={13} /> 设置
          </button>
        )}
      </div>
    </aside>
  );
}
