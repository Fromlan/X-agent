/**
 * Sidebar 顶层壳 —— 组合 head / group list / context menu / resize handle。
 * 业务状态由 `useSidebarState` 提供,子组件只渲染。
 */
import { memo, useEffect, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { PanelLeftClose, PanelLeftOpen, RefreshCw, Settings, Users, X } from "lucide-react";
import type { AgentStatus, SessionInfo, SessionType } from "@shared/ipc";
import { SidebarWorkspace } from "./SidebarWorkspace";
import { useSidebarState } from "./useSidebarState";
import { SidebarGroupList } from "./SidebarGroupList";
import { SidebarItemMenu } from "./SidebarItemMenu";
import { useModalFocus } from "../../hooks/useModalFocus";

interface Props {
  modal?: boolean;
  onCloseDrawer?: () => void;
  sessions: SessionInfo[];
  hiddenProjectKeys: string[];
  activeSessionId: string | null;
  activeCwd: string | null;
  isGodotProject: boolean;
  sessionType: SessionType;
  appVersion: string;
  onOpen: () => void;
  onNew: (type: SessionType) => void;
  onSettings: () => void;
  onOpenOrchestration?: () => void;
  agentStatus: AgentStatus;
  busy: boolean;
  /** True while context compaction is in progress. */
  compacting?: boolean;
  /** True while `listSessions` is in flight; surfaces skeleton in the list. */
  sessionsLoading?: boolean;
  /** Collapsed to icon-only mode (56px). */
  collapsed?: boolean;
  onResume: (path: string) => void;
  onDelete: (path: string) => void;
  onDeleteProjectSessions: (cwd: string) => void;
  onHideProject: (cwd: string, label: string) => void;
  onRename: (path: string, name: string) => void | Promise<void>;
  onRefresh: () => void;
  onToggleCollapsed?: () => void;
  onResizePointerDown?: (e: ReactPointerEvent) => void;
  onResizeDoubleClick?: () => void;
  resizing?: boolean;
}

function SidebarImpl({
  modal = false,
  onCloseDrawer,
  sessions,
  hiddenProjectKeys,
  activeSessionId,
  activeCwd,
  isGodotProject,
  sessionType,
  appVersion,
  onOpen,
  onNew,
  onSettings,
  onOpenOrchestration,
  agentStatus,
  busy,
  compacting = false,
  sessionsLoading = false,
  collapsed = false,
  onResume,
  onDelete,
  onDeleteProjectSessions,
  onHideProject,
  onRename,
  onRefresh,
  onToggleCollapsed,
  onResizePointerDown,
  onResizeDoubleClick,
  resizing = false,
}: Props) {
  const drawerRef = useModalFocus(modal, () => onCloseDrawer?.());
  const [selectedType, setSelectedType] = useState<SessionType>(sessionType);
  useEffect(() => setSelectedType(sessionType), [sessionType, activeSessionId]);
  const state = useSidebarState({
    sessions,
    hiddenProjectKeys,
    activeCwd,
    busy,
    onDelete,
    onDeleteProjectSessions,
    onHideProject,
    onRename,
  });
  const locked =
    busy ||
    compacting ||
    agentStatus === "streaming" ||
    agentStatus === "retrying";

  const className = [
    "sidebar",
    state.menuOpen ? "is-context-menu-open" : "",
    collapsed ? "is-collapsed" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <aside ref={drawerRef} className={className} data-collapsed={collapsed ? "true" : undefined}
      aria-label="会话栏" role={modal ? "dialog" : undefined} aria-modal={modal || undefined} tabIndex={-1}>
      <SidebarWorkspace state={state} cwd={activeCwd} isGodotProject={isGodotProject} collapsed={collapsed} busy={busy} locked={locked} selectedType={selectedType} onOpen={onOpen} onNew={onNew} onResume={onResume} />
      <div className="sidebar-head">
        {!collapsed && <h2>会话</h2>}
        <div className="sidebar-head-actions">
          {!collapsed && (
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              onClick={onRefresh}
              title="刷新"
              aria-label="刷新会话列表"
            >
              <RefreshCw size={13} />
            </button>
          )}
          {modal ? <button type="button" className="btn btn-ghost btn-icon" aria-label="关闭会话栏" title="关闭会话栏"
            data-drawer-close onClick={onCloseDrawer}><X size={16} aria-hidden /></button> : onToggleCollapsed && (
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              onClick={onToggleCollapsed}
              title={collapsed ? "展开会话栏" : "折叠会话栏"}
              aria-label={collapsed ? "展开会话栏" : "折叠会话栏"}
              aria-pressed={collapsed}
            >
              {collapsed ? (
                <PanelLeftOpen size={13} />
              ) : (
                <PanelLeftClose size={13} />
              )}
            </button>
          )}
        </div>
      </div>
      {!collapsed && (
        <div className="sidebar-session-types" role="group" aria-label="会话类型筛选">
          <button type="button" data-session-type="code" aria-pressed={selectedType === "code"} onClick={() => setSelectedType("code")}>代码</button>
          <button type="button" data-session-type="design" aria-pressed={selectedType === "design"} onClick={() => setSelectedType("design")}>策划</button>
        </div>
      )}
      <SidebarGroupList
        state={state}
        activeSessionId={activeSessionId}
        agentStatus={agentStatus}
        locked={locked}
        loading={sessionsLoading}
        onResume={onResume}
        collapsed={collapsed}
        selectedType={selectedType}
      />
      <div className="sidebar-footer">
        <div className="sidebar-footer-group">
          <button type="button" className="btn btn-ghost" title="设置（Ctrl+,）" aria-label="设置" onClick={onSettings}><Settings size={20} aria-hidden />{!collapsed && <span>设置</span>}</button>
          {onOpenOrchestration && (
            <button
              type="button"
              className="btn btn-ghost"
              title="2.0 团队协作工作台"
              aria-label="2.0 团队"
              data-testid="open-orch-2-btn"
              onClick={onOpenOrchestration}
            >
              <Users size={18} aria-hidden />{!collapsed && <span>2.0 团队</span>}
            </button>
          )}
        </div>
        {!collapsed && <span className="sidebar-version">{appVersion ? `v${appVersion}` : ""}</span>}
      </div>
      <SidebarItemMenu state={state} busy={busy} locked={locked} renaming={false} />
      {!collapsed && onResizePointerDown && (
        <div
          className={`column-resize-handle column-resize-handle--right${resizing ? " is-dragging" : ""}`}
          onPointerDown={onResizePointerDown}
          onDoubleClick={onResizeDoubleClick}
          role="separator"
          aria-orientation="vertical"
          aria-label="调整侧栏宽度"
          title="拖动调整宽度 · 双击恢复默认"
        />
      )}
    </aside>
  );
}

/** Sidebar 顶层 memo 包装,屏蔽父级 App state 变化引发的子树重渲染。 */
export const Sidebar = memo(SidebarImpl);
