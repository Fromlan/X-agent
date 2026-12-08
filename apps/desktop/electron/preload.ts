import { contextBridge, ipcRenderer } from "electron";
import type { AppUpdateStatus, GodotRpcStatusDto, XAgentApi } from "../shared/ipc";
import type { OrchestrationSnapshot } from "../shared/orchestration";
import { IPC_CHANNELS, IPC_EVENTS } from "../shared/ipc-channels";
import { mountXAgentPath } from "./preload-path-helper";

/**
 * Builds the invoke surface for every channel from the single source of truth
 * (IPC_CHANNELS + IpcInvokeMap). The generated methods are plain
 * `(...args) => ipcRenderer.invoke(channel, ...args)` forwards; key name ==
 * channel name is guaranteed by the compile-time coverage gate in shared/ipc.ts.
 *
 * **Sender-trust 透传契约 (issue #65 主题 H, 2026-08-31)**:
 * 不可信 sender 抛的 `SenderUntrustedError` 是 main 端 `ipcMain.handle` 抛出,
 * IPC 协议把它序列化进 reject payload, 这里的 forwarder **不 catch 不 wrap**,
 * 让它原样作为 rejected promise 传到 renderer 端 `await` 的 catch 块.
 * 渲染端用 `isSenderUntrustedError(e)` typeguard 区分业务错误.
 *
 * 这是 forwarder 必须保持的最小契约: 一旦 wrap 成 `throw new Error(...)`,
 * SenderUntrustedError tag 与 channel 字段都会丢, 渲染端退化到不能区分 sender
 * 不可信 vs 业务错误.
 */
function makeInvokeApi(): Record<string, (...args: unknown[]) => Promise<unknown>> {
  const api: Record<string, (...args: unknown[]) => Promise<unknown>> = {};
  for (const key of Object.keys(IPC_CHANNELS)) {
    const channelKey = key as keyof typeof IPC_CHANNELS;
    // 故意吞下 catch: ipcRenderer.invoke 的 reject 必须透传到 renderer 端,
    // 这里 wrap 会破坏 SenderUntrustedError 契约.
    const invoke = ((...args: unknown[]) =>
      ipcRenderer.invoke(channelKey, ...args)) as (...args: unknown[]) => Promise<unknown>;
    api[channelKey] = invoke;
  }
  return api;
}

const api = makeInvokeApi();

const onUpdateStatus = (handler: (status: AppUpdateStatus) => void) => {
  const listener = (_: Electron.IpcRendererEvent, status: AppUpdateStatus) => {
    handler(status);
  };
  ipcRenderer.on(IPC_EVENTS.updateStatus, listener);
  return () => {
    ipcRenderer.removeListener(IPC_EVENTS.updateStatus, listener);
  };
};

const onOrchestrationSnapshot = (handler: (snapshot: OrchestrationSnapshot) => void) => {
  const listener = (_: Electron.IpcRendererEvent, snapshot: OrchestrationSnapshot) => {
    handler(snapshot);
  };
  ipcRenderer.on(IPC_EVENTS.orchestrationSnapshot, listener);
  return () => {
    ipcRenderer.removeListener(IPC_EVENTS.orchestrationSnapshot, listener);
  };
};

const exposed: XAgentApi = {
  workspace: {
    getWindowInfo: api.getWindowInfo,
    controlWindow: api.controlWindow,
  },
  prefs: {
    get: api.getPrefs,
    set: api.setPrefs,
    getRecoveryNotice: api.getPrefsRecoveryNotice,
  },
  appReport: {
    getStartupReport: api.getStartupReport,
    getDiagnosticSnapshot: api.getDiagnosticSnapshot,
    exportDiagnosticBundle: api.exportDiagnosticBundle,
    // The generated forwarder passes only RendererFailure enum metadata; raw exceptions stay in renderer.
    reportRendererFailure: api.reportRendererFailure,
  },
  godot: {
    onStatus: (handler) => {
      const listener = (_: Electron.IpcRendererEvent, status: GodotRpcStatusDto): void => handler(status);
      ipcRenderer.on(IPC_EVENTS.godotStatus, listener);
      return () => ipcRenderer.removeListener(IPC_EVENTS.godotStatus, listener);
    },
    status: api.godotRpcStatus,
    start: api.godotRpcStart,
    stop: api.godotRpcStop,
    ping: api.godotRpcPing,
    request: api.godotRpcRequest,
    setActiveClient: api.godotRpcSetActiveClient,
    installAddon: api.installGodotRpcAddon,
    launchEditor: api.launchGodotEditor,
    pickEditor: api.pickGodotEditor,
    manageEngine: api.manageGodotEngine,
    pickScene: api.pickGodotScene,
  },
  updates: {
    getStatus: api.getUpdateStatus,
    check: api.checkForUpdates,
    download: api.downloadUpdate,
    install: api.installUpdate,
    onStatus: onUpdateStatus,
  },
  files: {
    openExternal: api.openExternalUrl,
  },
  orchestration: {
    onSnapshot: onOrchestrationSnapshot,
    getSnapshot: api.orchGetSnapshot,
    setProject: api.orchSetProject,
    pickProject: api.orchPickProject,
    probeEnvironment: api.orchProbeEnvironment,
    applyTeamPreset: api.orchApplyTeamPreset,
    saveTeamConfig: api.orchSaveTeamConfig,
    swapRoleAgent: api.orchSwapRoleAgent,
    updateCircuitBreaker: api.orchUpdateCircuitBreaker,
    resumeAfterRestart: api.orchResumeAfterRestart,
    enqueueRequirement: api.orchEnqueueRequirement,
    shelveForHotfix: api.orchShelveForHotfix,
    resumeShelved: api.orchResumeShelved,
    enablePreResearch: api.orchEnablePreResearch,
    sendLeadDirective: api.orchSendLeadDirective,
    runLeadTurn: api.orchRunLeadTurn,
    pauseMember: api.orchPauseMember,
    resumeMember: api.orchResumeMember,
    nudgeMember: api.orchNudgeMember,
    submitDesignOptions: api.orchSubmitDesignOptions,
    selectDesignOption: api.orchSelectDesignOption,
    submitPlan: api.orchSubmitPlan,
    approvePlan: api.orchApprovePlan,
    requestCoreChange: api.orchRequestCoreChange,
    dispatchReadyTasks: api.orchDispatchReadyTasks,
    decideApproval: api.orchDecideApproval,
    resolveCircuitBreaker: api.orchResolveCircuitBreaker,
    runVerification: api.orchRunVerification,
    recordReview: api.orchRecordReview,
    deliverCandidate: api.orchDeliverCandidate,
    restoreDelivery: api.orchRestoreDelivery,
    requestInScopeRework: api.orchRequestInScopeRework,
    confirmDelivery: api.orchConfirmDelivery,
    updateMemory: api.orchUpdateMemory,
    deleteMemory: api.orchDeleteMemory,
    searchGodotDocs: api.orchSearchGodotDocs,
    readGodotDoc: api.orchReadGodotDoc,
    previewHandoff: api.orchPreviewHandoff,
    exportDiagnostics: api.orchExportDiagnostics,
  },
  notifyAppReady: () => ipcRenderer.invoke(IPC_CHANNELS.appReady),
} as XAgentApi;

contextBridge.exposeInMainWorld("xAgent", exposed);

// Drag-and-drop helper: Electron 32+ no longer augments File with `.path`
// (security: cross-origin drag). Renderer 进程需要走 webUtils.getPathForFile
// 拿绝对路径, 用于 @<path> 引用 / cwd-sandbox resolve. Expose it via
// contextBridge so the sandboxed renderer can call it without importing
// 'electron' directly.
//
// 实现抽到 ./preload-path-helper.ts (issue #60 主题 D C-304, 2026-08-31):
// preload.ts 只剩 1 个 global (xAgent) + 1 行 mount 调用. 测试可以 mock
// helper 不必走真实 contextBridge.
mountXAgentPath();
