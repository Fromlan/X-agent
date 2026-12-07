/**
 * `AppMainRow` —— Issue #61 主题 F C-201 (2026-08-31).
 *
 * 把 App.tsx 内的 main-row (Sidebar / ChatPanel / RightPanel) 抽成
 * 独立组件。Props 分两组: state (renderer-side) + actions (事件回调),
 * 减少 60+ 个独立 prop。
 */
import type {
  AgentSessionMode,
  AgentStatus,
  AppUpdateStatus,
  ClientPrefs,
  GoalInfo,
  GodotRpcStatusDto,
  ImageContent,
  ModelInfo,
  SessionInfo,
  ThinkingLevel,
  SessionUsageSnapshot,
} from "@shared/ipc";
import { THINKING_LEVELS } from "@shared/ipc";
import type { SessionType } from "@shared/session-type";
import { Sidebar } from "./Sidebar";
import { ChatPanel } from "./ChatPanel";
import { ChatHeader } from "./ChatHeader";
import { WorkspaceMenu } from "./WorkspaceMenu";
import { RightPanel } from "./RightPanel";
import type { ChatItem } from "../stores/chat-store";
import { hasGodotEditorToolsEnabled } from "../lib/ready-checklist";
import { startersForProject, type ChatStarter } from "../lib/chat-starters";
import { buildImageUnsupportedMessage } from "../hooks/useComposer";
import { useAppLayout } from "../hooks/useAppLayout";
import { useOverlayPresence } from "../hooks/useOverlayPresence";
import { useMemo, type CSSProperties, type RefObject } from "react";
import type { FileReference } from "../lib/file-attachment";

export type AppMainRowSidebarActions = {
  onOpen: () => void;
  onNew: (type: SessionType) => void;
  onSettings: () => void;
  onOpenOrchestration?: () => void;
  onToggleTheme: () => void;
  onToggleRightPanel: () => void;
  onUpdate: () => void;
  onResume: (path: string) => Promise<void>;
  onDelete: (path: string) => Promise<void>;
  onDeleteProjectSessions: (projectCwd: string) => Promise<void>;
  onHideProject: (projectCwd: string) => Promise<void>;
  onRename: (path: string, name: string) => Promise<void>;
  onRefresh: () => Promise<void>;
};

export type AppMainRowChatActions = {
  setInput: (v: string | ((prev: string) => string)) => void;
  restoreNextDraft?: () => void;
  onSend: () => Promise<boolean>;
  onAbort: () => Promise<void>;
  onAddFiles: (files: File[]) => Promise<void>;
  onRemoveImage: (index: number) => void;
  onRemoveFile: (index: number) => void;
  onPickStarter: (prompt: string) => void;
  onOpenToolInPanel: (toolId: string, args: unknown) => void;
  onEditDraftChange: (s: string) => void;
  onStartEdit: (id: string, text: string) => void;
  onCancelEdit: () => void;
  onConfirmEdit: () => void;
  onRetract: (id: string) => void;
  onRegenerate: (id: string) => void;
  onSessionModeChange: (mode: AgentSessionMode) => Promise<void>;
  onBuildPlan: () => Promise<void>;
  onClearGoal: () => Promise<boolean>;
  onPauseGoal: () => Promise<boolean>;
  onResumeGoal: () => Promise<boolean>;
  onCycleSessionMode: () => void;
  onClarifySelect: (reply: string) => Promise<void>;
  onModelChange: (value: string) => Promise<void>;
  onThinkingChange: (level: ThinkingLevel) => Promise<void>;
  onToggleThinking: () => Promise<void>;
  onAutoCompactPercentChange: (percent: number) => void;
  onCloseRightPanel: () => Promise<void>;
  onAddPathToChat: (relPath: string) => void;
  onPlanPathChange: (path: string | null) => void;
  onEnableGodotTools: () => Promise<void>;
  openSettingsAt: (tab: "godot" | "general") => void;
};

export type AppMainRowProps = {
  appVersion: string;
  updateStatus: AppUpdateStatus | null;
  updateActionBusy: boolean;
  // sidebar state
  sessions: SessionInfo[];
  hiddenProjectKeys: string[];
  activeSessionId: string | null;
  activeCwd: string | null;
  agentStatus: AgentStatus;
  busy: boolean;
  compacting: boolean;
  sessionsLoading: boolean;
  // chat state
  items: ChatItem[];
  showThinking: boolean;
  apiStatus:
    | {
        phase: "thinking" | "receiving" | "retrying";
        waitedMs?: number;
      }
    | null;
  input: string;
  externalStreamRef: RefObject<HTMLDivElement | null>;
  attachments: ImageContent[];
  readingAttachments: boolean;
  fileRefs: FileReference[];
  skillsRefreshKey: string;
  queuedSteering: string[];
  forceFollowKey: string;
  sessionType: SessionType;
  isGodotProject: boolean;
  rpcStatus: GodotRpcStatusDto | null;
  // edit / retract state
  editingEntryId: string | null;
  editDraft: string;
  // session / plan / goal state
  sessionMode: AgentSessionMode;
  planPath: string | null;
  goal: GoalInfo | null;
  // model / thinking state
  models: ModelInfo[];
  currentModelKey: string;
  thinkingLevel: ThinkingLevel;
  availableThinkingLevels: ThinkingLevel[] | null;
  // right panel state
  usage: SessionUsageSnapshot | null;
  sessionId: string | null;
  autoCompactPercent: number;
  // layout
  layout: ReturnType<typeof useAppLayout>;
  setPrefs: (
    p: ClientPrefs | null | ((prev: ClientPrefs | null) => ClientPrefs | null),
  ) => void;
  retractBusy: boolean;
  prefs: ClientPrefs | null;
  // grouped actions
  sidebarActions: AppMainRowSidebarActions;
  chatActions: AppMainRowChatActions;
};

export function AppMainRow(props: AppMainRowProps) {
  const {
    sessions,
    hiddenProjectKeys,
    activeSessionId,
    activeCwd,
    agentStatus,
    busy,
    compacting,
    sessionsLoading,
    items,
    showThinking,
    apiStatus,
    input,
    externalStreamRef,
    attachments,
    fileRefs,
    skillsRefreshKey,
    queuedSteering,
    forceFollowKey,
    sessionType,
    isGodotProject,
    rpcStatus,
    editingEntryId,
    editDraft,
    sessionMode,
    planPath,
    goal,
    models,
    currentModelKey,
    thinkingLevel,
    availableThinkingLevels,
    usage,
    sessionId,
    autoCompactPercent,
    layout,
    retractBusy,
    prefs,
    sidebarActions,
    chatActions,
  } = props;

  const chatStarters: ChatStarter[] = useMemo(
    () => startersForProject(isGodotProject, sessionType),
    [isGodotProject, sessionType],
  );

  const readinessHints: { label: string; onClick: () => void }[] | undefined =
    useMemo(() => {
      if (!activeCwd) return undefined;
      const list: { label: string; onClick: () => void }[] = [];
      if (isGodotProject && !hasGodotEditorToolsEnabled(prefs)) {
        list.push({
          label: "启用 Godot 工具",
          onClick: () => {
            void chatActions.onEnableGodotTools();
          },
        });
      }
      list.push({
        label: isGodotProject ? "Godot 设置" : "打开设置",
        onClick: () => chatActions.openSettingsAt(isGodotProject ? "godot" : "general"),
      });
      return list;
    }, [activeCwd, isGodotProject, prefs, chatActions]);
  const rightDrawerMode = layout.rightPanelMode === "drawer";
  const rightDrawerOpen = rightDrawerMode && !layout.sidebarDrawerOpen;
  const drawerOpen = layout.sidebarDrawerOpen || rightDrawerOpen;
  const rightDrawer = useOverlayPresence<HTMLElement>(rightDrawerMode);
  const leftDrawer = useOverlayPresence<HTMLDivElement>(layout.sidebarDrawerOpen);
  const drawerBackdrop = useOverlayPresence<HTMLButtonElement>(drawerOpen);
  const rightDrawerClosing = layout.rightPanelMode === "closed" && rightDrawer.present;

  return (
    <div
      ref={layout.workspaceRef}
      className={`main-row${prefs?.rightPanelOpen ? " with-right-panel" : ""}${layout.sidebarResizing || layout.rightPanelResizing ? " is-resizing" : ""}`}
      data-right-panel-mode={layout.rightPanelMode}
      data-workspace-modal={drawerOpen ? "true" : undefined}
      style={
        {
          "--sidebar-width": `${layout.layoutWidths.sidebar}px`,
          "--right-panel-width": `${rightDrawerClosing ? layout.rightPanelWidth : layout.layoutWidths.right}px`,
          "--sidebar-drawer-width": `${layout.sidebarDrawerWidth}px`,
        } as CSSProperties
      }
    >
      <div ref={leftDrawer.ref} className={`workspace-sidebar-column${leftDrawer.present ? " is-drawer" : ""}`}
        data-leaving={leftDrawer.present && !layout.sidebarDrawerOpen || undefined}
        inert={rightDrawerOpen || (leftDrawer.present && !layout.sidebarDrawerOpen)}>
      <Sidebar
        appVersion={props.appVersion}
        isGodotProject={isGodotProject}
        sessionType={sessionType}
        onOpen={() => { layout.closeSidebarDrawer(); sidebarActions.onOpen(); }}
        onNew={(type) => { layout.closeSidebarDrawer(); sidebarActions.onNew(type); }}
        onSettings={() => { layout.closeSidebarDrawer(); sidebarActions.onSettings(); }}
        onOpenOrchestration={sidebarActions.onOpenOrchestration ? () => { layout.closeSidebarDrawer(); sidebarActions.onOpenOrchestration!(); } : undefined}
        sessions={sessions}
        hiddenProjectKeys={hiddenProjectKeys}
        activeSessionId={activeSessionId}
        activeCwd={activeCwd}
        agentStatus={agentStatus}
        busy={busy}
        compacting={compacting}
        sessionsLoading={sessionsLoading}
        collapsed={layout.sidebarCollapsed && !leftDrawer.present}
        modal={layout.sidebarDrawerOpen}
        onCloseDrawer={layout.closeSidebarDrawer}
        onResume={(path) => { layout.closeSidebarDrawer(); void sidebarActions.onResume(path); }}
        onDelete={sidebarActions.onDelete}
        onDeleteProjectSessions={sidebarActions.onDeleteProjectSessions}
        onHideProject={sidebarActions.onHideProject}
        onRename={sidebarActions.onRename}
        onRefresh={sidebarActions.onRefresh}
        onToggleCollapsed={() => layout.onToggleSidebarCollapsed()}
        onResizePointerDown={
          layout.sidebarCollapsed ? undefined : layout.onSidebarResizePointerDown
        }
        onResizeDoubleClick={
          layout.sidebarCollapsed
            ? undefined
            : layout.onSidebarResizeDoubleClick
        }
        resizing={layout.sidebarResizing}
      />
      </div>
      <div className="workspace-chat-column" inert={drawerOpen}>
      <ChatPanel
        header={
          <ChatHeader
            cwd={activeCwd}
            title={sessions.find((session) => session.id === activeSessionId)?.name}
            sessionType={sessionType}
            isGodotProject={isGodotProject}
            rpcStatus={rpcStatus}
            actions={<WorkspaceMenu
              theme={prefs?.colorMode ?? "dark"}
              rightPanelOpen={prefs?.rightPanelOpen ?? false}
              onToggleTheme={sidebarActions.onToggleTheme}
              onToggleRightPanel={sidebarActions.onToggleRightPanel}
              onToggleSidebar={layout.onToggleSidebarCollapsed}
              updateStatus={props.updateStatus}
              updateBusy={props.updateActionBusy}
              onUpdate={sidebarActions.onUpdate}
            />}
          />
        }
        items={items}
        showThinking={showThinking}
        status={agentStatus}
        apiStatus={apiStatus}
        input={input}
        externalStreamRef={externalStreamRef}
        setInput={chatActions.setInput}
        restoreNextDraft={chatActions.restoreNextDraft}
        onSend={chatActions.onSend}
        onAbort={chatActions.onAbort}
        attachments={attachments}
        readingAttachments={props.readingAttachments}
        fileRefs={fileRefs}
        onAddFiles={chatActions.onAddFiles}
        onRemoveImage={chatActions.onRemoveImage}
        onRemoveFile={chatActions.onRemoveFile}
        disabled={!activeCwd}
        onOpenProject={busy ? undefined : sidebarActions.onOpen}
        imageWarning={attachments.length ? buildImageUnsupportedMessage(models, currentModelKey) : null}
        currentModelLabel={currentModelKey}
        skillsRefreshKey={skillsRefreshKey}
        queuedSteering={queuedSteering}
        forceFollowKey={forceFollowKey}
        starters={chatStarters}
        sessionType={sessionType}
        readinessHints={readinessHints}
        onPickStarter={chatActions.onPickStarter}
        onOpenToolInPanel={chatActions.onOpenToolInPanel}
        editingEntryId={editingEntryId}
        editDraft={editDraft}
        onEditDraftChange={chatActions.onEditDraftChange}
        onStartEdit={chatActions.onStartEdit}
        onCancelEdit={chatActions.onCancelEdit}
        onConfirmEdit={chatActions.onConfirmEdit}
        onRetract={chatActions.onRetract}
        onRegenerate={chatActions.onRegenerate}
        sessionMode={sessionMode}
        planPath={planPath}
        goal={goal}
        onSessionModeChange={chatActions.onSessionModeChange}
        onBuildPlan={chatActions.onBuildPlan}
        onClearGoal={chatActions.onClearGoal}
        onPauseGoal={chatActions.onPauseGoal}
        onResumeGoal={chatActions.onResumeGoal}
        onCycleSessionMode={chatActions.onCycleSessionMode}
        onClarifySelect={chatActions.onClarifySelect}
        models={models}
        currentModelKey={currentModelKey}
        thinkingLevel={thinkingLevel}
        thinkingLevels={availableThinkingLevels ?? THINKING_LEVELS}
        onModelChange={chatActions.onModelChange}
        onThinkingChange={chatActions.onThinkingChange}
        onToggleThinking={chatActions.onToggleThinking}
      />
      </div>
      {drawerBackdrop.present && <button ref={drawerBackdrop.ref} type="button" className="workspace-panel-backdrop" tabIndex={-1}
        inert={!drawerOpen} data-leaving={!drawerOpen || undefined}
        aria-label={layout.sidebarDrawerOpen ? "关闭会话栏遮罩" : "关闭工具面板遮罩"}
        onClick={() => { if (layout.sidebarDrawerOpen) layout.closeSidebarDrawer(); else void chatActions.onCloseRightPanel(); }} />}
      {(prefs?.rightPanelOpen || rightDrawerClosing) && (
        <RightPanel
          modal={rightDrawerOpen}
          surfaceRef={rightDrawer.ref}
          leavingDrawer={rightDrawerClosing}
          inert={layout.sidebarDrawerOpen || rightDrawerClosing}
          isGodotProject={isGodotProject}
          rpcStatus={rpcStatus}
          cwd={activeCwd}
          items={items}
          enabledTools={prefs?.tools ?? []}
          usage={usage}
          compacting={compacting}
          sessionId={sessionId}
          planPath={planPath}
          autoCompactPercent={autoCompactPercent}
          onAutoCompactPercentChange={chatActions.onAutoCompactPercentChange}
          busy={
            busy ||
            agentStatus === "streaming" ||
            agentStatus === "retrying" ||
            retractBusy
          }
          onClose={chatActions.onCloseRightPanel}
          onAddPathToChat={chatActions.onAddPathToChat}
          onBuildPlan={() => {
            void chatActions.onBuildPlan();
          }}
          onPlanPathChange={chatActions.onPlanPathChange}
          onResizePointerDown={layout.rightPanelMode === "docked" ? layout.onRightPanelResizePointerDown : undefined}
          onResizeDoubleClick={layout.rightPanelMode === "docked" ? layout.onRightPanelResizeDoubleClick : undefined}
          resizing={layout.rightPanelResizing}
        />
      )}
    </div>
  );
}
