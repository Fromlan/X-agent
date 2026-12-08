/**
 * Keep project actions visible and search the full queue while rendering a bounded page per group.
 */
import { useEffect, useState } from "react";
import {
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
  resetSearch: number;
  onCompose: (hotfix: boolean) => void;
  onResumeShelved: (id: string) => Promise<void>;
  onEnablePreResearch: (id: string) => Promise<void>;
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

/** Filter the complete queue independently of the visible page. */
export function OrchSidebar({
  snapshot,
  selectedReqId,
  busy,
  onSelectReq,
  onPickProject,
  resetSearch,
  onCompose,
  onResumeShelved,
  onEnablePreResearch,
  onOpenSettings,
}: Props) {
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(30);
  useEffect(() => { setQuery(""); setLimit(30); }, [resetSearch]);
  const term = query.trim().toLowerCase();
  const matches = term ? snapshot.requirements.filter((r) =>
    [r.title, r.description, STATE_LABELS[r.state], r.id].some((value) => value.toLowerCase().includes(term)),
  ) : snapshot.requirements;

  const projectName = snapshot.projectPath
    ? snapshot.projectPath.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || snapshot.projectPath
    : "未选择工程";

  const activeReq = snapshot.requirements.find((r) => r.id === snapshot.activeRequirementId);
  const canPreResearch = activeReq?.state === "AWAITING_USER_CONFIRMATION";

  /** Keep a selected search result visible after the filter is cleared. */
  const renderGroup = (label: string, items: RequirementRecord[]) => {
    if (items.length === 0) return null;
    const page = items.slice(0, limit);
    const selected = items.find((item) => item.id === selectedReqId);
    if (selected && !page.includes(selected)) page.push(selected);
    return (
      <div className="orch-group">
        <div className="orch-group-label">
          {label} · {items.length}
        </div>
        {page.map((req) => (
          <div
            key={req.id}
            role="button"
            aria-current={selectedReqId === req.id ? "true" : undefined}
            tabIndex={0}
            className={`orch-req-item ${selectedReqId === req.id ? "selected" : ""}`}
            onClick={() => onSelectReq(req.id)}
            onKeyDown={(e) => {
              if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
                e.preventDefault();
                onSelectReq(req.id);
              }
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
        {items.length > page.length && (
          <button className="orch-btn orch-btn-ghost" onClick={() => setLimit((n) => n + 30)}>
            显示更多 · 剩余 {items.length - page.length}
          </button>
        )}
      </div>
    );
  };

  const activeItems = matches.filter(
    (r) => r.state !== "QUEUED" && r.state !== "ARCHIVED" && r.state !== "ABORTED" && r.state !== "SHELVED",
  );
  const shelvedItems = matches.filter((r) => r.state === "SHELVED");
  const queuedItems = matches.filter((r) => r.state === "QUEUED");
  const closedItems = matches.filter(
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

      <div className="orch-queue-tools">
        <div className="orch-row">
          <button
            type="button"
            className="orch-btn orch-btn-tonal orch-flex-1"
            disabled={busy || !snapshot.projectPath}
            title="新建需求 (Ctrl+N)"
            onClick={() => onCompose(false)}
          >
            <Plus size={14} /> 新建需求
          </button>
          <button
            type="button"
            className="orch-btn orch-btn-ghost"
            disabled={busy || !snapshot.projectPath}
            title="搁置当前需求，插队快速热修"
            onClick={() => onCompose(true)}
          >
            <Flame size={13} /> 热修
          </button>
        </div>

        {snapshot.requirements.length > 0 && (
          <div className="orch-search">
            <Search size={14} />
            <input aria-label="搜索需求" placeholder="搜索需求" value={query}
              onChange={(e) => { setQuery(e.target.value); setLimit(30); }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Escape") setQuery("");
                if (e.key === "Enter" && matches.length === 1) onSelectReq(matches[0]!.id);
              }} />
            {query && <button className="orch-btn orch-btn-ghost orch-btn-icon" aria-label="清空搜索"
              onClick={() => setQuery("")}><X size={13} /></button>}
          </div>
        )}
      </div>
      <div className="orch-scroll">
        {matches.length === 0 ? (
          term && <div className="orch-empty-quiet" role="status">没有匹配的需求</div>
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
        {onOpenSettings && (
          <button
            type="button"
            className="orch-btn orch-btn-ghost orch-btn-sm"
            title="设置（Ctrl+,）"
            onClick={onOpenSettings}
          >
            <Settings size={13} /> 设置
          </button>
        )}
      </div>
    </aside>
  );
}
