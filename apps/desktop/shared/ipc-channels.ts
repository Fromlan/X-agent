/**
 * Central registry of every `ipcMain.handle` / `ipcRenderer.invoke` channel
 * name used across the main process, preload bridge, and IPC registrars.
 * Keep this in sync when adding/removing/renaming an IPC channel.
 */
export const IPC_CHANNELS = {
  getWindowInfo: "getWindowInfo",
  controlWindow: "controlWindow",
  getUpdateStatus: "getUpdateStatus",
  checkForUpdates: "checkForUpdates",
  downloadUpdate: "downloadUpdate",
  installUpdate: "installUpdate",
  orchGetSnapshot: "orchGetSnapshot",
  orchSetProject: "orchSetProject",
  orchPickProject: "orchPickProject",
  orchProbeEnvironment: "orchProbeEnvironment",
  orchApplyTeamPreset: "orchApplyTeamPreset",
  orchSaveTeamConfig: "orchSaveTeamConfig",
  orchSwapRoleAgent: "orchSwapRoleAgent",
  orchUpdateCircuitBreaker: "orchUpdateCircuitBreaker",
  orchResumeAfterRestart: "orchResumeAfterRestart",
  orchEnqueueRequirement: "orchEnqueueRequirement",
  orchShelveForHotfix: "orchShelveForHotfix",
  orchResumeShelved: "orchResumeShelved",
  orchEnablePreResearch: "orchEnablePreResearch",
  orchSendLeadDirective: "orchSendLeadDirective",
  orchRunLeadTurn: "orchRunLeadTurn",
  orchPauseMember: "orchPauseMember",
  orchResumeMember: "orchResumeMember",
  orchNudgeMember: "orchNudgeMember",
  orchSubmitDesignOptions: "orchSubmitDesignOptions",
  orchSelectDesignOption: "orchSelectDesignOption",
  orchSubmitPlan: "orchSubmitPlan",
  orchApprovePlan: "orchApprovePlan",
  orchRequestCoreChange: "orchRequestCoreChange",
  orchDispatchReadyTasks: "orchDispatchReadyTasks",
  orchDecideApproval: "orchDecideApproval",
  orchResolveCircuitBreaker: "orchResolveCircuitBreaker",
  orchRunVerification: "orchRunVerification",
  orchRecordReview: "orchRecordReview",
  orchDeliverCandidate: "orchDeliverCandidate",
  orchRestoreDelivery: "orchRestoreDelivery",
  orchRequestInScopeRework: "orchRequestInScopeRework",
  orchConfirmDelivery: "orchConfirmDelivery",
  orchUpdateMemory: "orchUpdateMemory",
  orchDeleteMemory: "orchDeleteMemory",
  orchSearchGodotDocs: "orchSearchGodotDocs",
  orchReadGodotDoc: "orchReadGodotDoc",
  orchPreviewHandoff: "orchPreviewHandoff",
  orchExportDiagnostics: "orchExportDiagnostics",
  godotRpcStatus: "godotRpcStatus",
  godotRpcStart: "godotRpcStart",
  godotRpcStop: "godotRpcStop",
  godotRpcPing: "godotRpcPing",
  godotRpcRequest: "godotRpcRequest",
  godotRpcSetActiveClient: "godotRpcSetActiveClient",
  pickGodotEditor: "pickGodotEditor",
  manageGodotEngine: "manageGodotEngine",
  launchGodotEditor: "launchGodotEditor",
  installGodotRpcAddon: "installGodotRpcAddon",
  pickGodotScene: "pickGodotScene",
  getPrefs: "getPrefs",
  setPrefs: "setPrefs",
  reportRendererFailure: "reportRendererFailure",
  getDiagnosticSnapshot: "getDiagnosticSnapshot",
  exportDiagnosticBundle: "exportDiagnosticBundle",
  appReady: "appReady",
  openExternalUrl: "openExternalUrl",
  getPrefsRecoveryNotice: "getPrefsRecoveryNotice",
  getStartupReport: "getStartupReport",
} as const;

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS];

/** Key names of IPC_CHANNELS — used as the single source of truth for channel identity. */
export type IpcChannelKey = keyof typeof IPC_CHANNELS;

/** Main → renderer push event channel names (`webContents.send` / `ipcRenderer.on`). */
export const IPC_EVENTS = {
  updateStatus: "update:status",
  godotStatus: "godot:status",
  orchestrationSnapshot: "orchestration:snapshot",
} as const;
