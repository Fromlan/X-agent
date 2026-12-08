/** Typed IPC for the collaboration workbench and desktop services. */
import type {
  IpcChannelKey,
} from "./ipc-channels";
import type {
  AgentToolId,
  CircuitBreakerConfig,
  DeliveryRecord,
  DiscussionMessage,
  EnvironmentHealthReport,
  ExecutionProfile,
  HandoffPackage,
  MemoryEntry,
  MemoryProposalInput,
  OrchestrationSnapshot,
  RequirementRecord,
  ReviewVerdict,
  TeamConfig,
  TeamPresetId,
  VerificationEvidence,
} from "./orchestration";



import type {
  DiagnosticExportResult,
  DiagnosticSnapshot,
  RendererFailure,
} from "./diagnostics";
import type {
  AppWindowAction,
  AppWindowInfo,
  AppUpdateStatus,
  ClientPrefs,
  GodotEngineMutation,
  GodotEngineMutationResult,
  InstallGodotRpcAddonResult,
  PrefsRecoveryNotice,
  StartupIssue,
  GodotRpcCallDto,
  GodotRpcRequestResult,
  GodotRpcStatusDto,
} from "./ipc";

export type WorkspaceApi = {
  getWindowInfo: IpcInvokeMap["getWindowInfo"];
  controlWindow: IpcInvokeMap["controlWindow"];
};

export interface SenderUntrustedError {
  readonly __senderUntrusted: true;
  readonly channel: string;
  readonly ok: false;
}

export function isSenderUntrustedError(
  e: unknown,
): e is SenderUntrustedError {
  return (
    typeof e === "object" &&
    e !== null &&
    (e as { __senderUntrusted?: unknown }).__senderUntrusted === true &&
    typeof (e as { channel?: unknown }).channel === "string"
  );
}

export type PrefsApi = {
  get: IpcInvokeMap["getPrefs"];
  set: IpcInvokeMap["setPrefs"];
  getRecoveryNotice: IpcInvokeMap["getPrefsRecoveryNotice"];
};

export type AppReportApi = {
  getStartupReport: IpcInvokeMap["getStartupReport"];
  getDiagnosticSnapshot: IpcInvokeMap["getDiagnosticSnapshot"];
  exportDiagnosticBundle: IpcInvokeMap["exportDiagnosticBundle"];
  reportRendererFailure: IpcInvokeMap["reportRendererFailure"];
};

export type GodotApi = {
  onStatus: (handler: (status: GodotRpcStatusDto) => void) => () => void;
  status: IpcInvokeMap["godotRpcStatus"];
  start: IpcInvokeMap["godotRpcStart"];
  stop: IpcInvokeMap["godotRpcStop"];
  ping: IpcInvokeMap["godotRpcPing"];
  request: IpcInvokeMap["godotRpcRequest"];
  setActiveClient: IpcInvokeMap["godotRpcSetActiveClient"];
  installAddon: IpcInvokeMap["installGodotRpcAddon"];
  launchEditor: IpcInvokeMap["launchGodotEditor"];
  pickEditor: IpcInvokeMap["pickGodotEditor"];
  manageEngine: IpcInvokeMap["manageGodotEngine"];
  pickScene: IpcInvokeMap["pickGodotScene"];
};

export type FilesApi = {
  openExternal: IpcInvokeMap["openExternalUrl"];
};

export type IpcInvokeMap = {
  getWindowInfo: () => Promise<AppWindowInfo>;
  controlWindow: (action: AppWindowAction) => Promise<AppWindowInfo>;
  getPrefs: () => Promise<ClientPrefs>;
  setPrefs: (patch: Partial<ClientPrefs>) => Promise<ClientPrefs>;
  getPrefsRecoveryNotice: () => Promise<PrefsRecoveryNotice | null>;
  getStartupReport: () => Promise<StartupIssue[]>;
  getDiagnosticSnapshot: () => Promise<DiagnosticSnapshot>;
  exportDiagnosticBundle: () => Promise<DiagnosticExportResult>;
  reportRendererFailure: (failure?: RendererFailure) => Promise<{ ok: true }>;
  godotRpcStatus: () => Promise<GodotRpcStatusDto>;
  godotRpcStart: () => Promise<GodotRpcStatusDto>;
  godotRpcStop: () => Promise<{ ok: boolean }>;
  godotRpcPing: () => Promise<GodotRpcRequestResult>;
  godotRpcRequest: (
    call: GodotRpcCallDto,
    options?: { clientId?: string | null },
  ) => Promise<GodotRpcRequestResult>;
  godotRpcSetActiveClient: (
    clientId: string | null,
  ) => Promise<{ ok: boolean; status: GodotRpcStatusDto }>;
  pickGodotEditor: (candidatePath?: string) => Promise<{ ok: boolean; path?: string; canceled?: boolean; error?: string }>;
  manageGodotEngine: (input: GodotEngineMutation) => Promise<GodotEngineMutationResult>;
  launchGodotEditor: () => Promise<{
    ok: boolean;
    error?: string;
    port?: number;
    hint?: string;
  }>;
  installGodotRpcAddon: () => Promise<InstallGodotRpcAddonResult>;
  pickGodotScene: () => Promise<{
    ok: boolean;
    path?: string;
    canceled?: boolean;
    error?: string;
  }>;
  openExternalUrl: (url: string) => Promise<{ ok: boolean; error?: string }>;
  getUpdateStatus: () => Promise<AppUpdateStatus>;
  checkForUpdates: () => Promise<AppUpdateStatus>;
  downloadUpdate: () => Promise<AppUpdateStatus>;
  installUpdate: () => Promise<{ ok: boolean; error?: string }>;
  appReady: () => Promise<{ ok: boolean }>;
  orchGetSnapshot: () => Promise<OrchestrationSnapshot>;
  orchSetProject: (projectPath: string | null) => Promise<OrchestrationSnapshot>;
  orchPickProject: () => Promise<{ ok: boolean; projectPath?: string; canceled?: boolean }>;
  orchProbeEnvironment: (includeSimulator?: boolean) => Promise<EnvironmentHealthReport>;
  orchApplyTeamPreset: (input: {
    projectPath: string;
    presetId: TeamPresetId;
    tools?: AgentToolId[];
  }) => Promise<TeamConfig>;
  orchSaveTeamConfig: (config: TeamConfig) => Promise<TeamConfig>;
  orchSwapRoleAgent: (input: {
    projectPath: string;
    roleId: string;
    newToolId: AgentToolId;
    newModel?: string;
  }) => Promise<{ ok: boolean; team?: TeamConfig; error?: string }>;
  orchUpdateCircuitBreaker: (patch: Partial<CircuitBreakerConfig>) => Promise<CircuitBreakerConfig>;
  orchResumeAfterRestart: () => Promise<{ ok: boolean; awaitingManualResume: boolean }>;
  orchEnqueueRequirement: (input: {
    projectPath?: string;
    title: string;
    description: string;
    profile?: ExecutionProfile;
    isHotfix?: boolean;
  }) => Promise<{ ok: boolean; requirement?: RequirementRecord; error?: string }>;
  orchShelveForHotfix: (input: {
    title: string;
    description: string;
  }) => Promise<{ ok: boolean; shelvedId?: string; hotfix?: RequirementRecord; error?: string }>;
  orchResumeShelved: (requirementId: string) => Promise<{ ok: boolean; baselineChanged?: boolean; error?: string }>;
  orchEnablePreResearch: (queuedRequirementId: string) => Promise<{ ok: boolean; error?: string }>;
  orchSendLeadDirective: (input: {
    requirementId: string;
    content: string;
  }) => Promise<{ ok: boolean; message?: DiscussionMessage; error?: string }>;
  orchRunLeadTurn: (input: {
    requirementId: string;
    instruction?: string;
  }) => Promise<{ ok: boolean; attemptId?: string; error?: string }>;
  orchPauseMember: (roleId: string) => Promise<{ ok: boolean }>;
  orchResumeMember: (roleId: string) => Promise<{ ok: boolean }>;
  orchNudgeMember: (input: {
    requirementId: string;
    targetRoleId: string;
    note: string;
  }) => Promise<{ ok: boolean; message?: DiscussionMessage; error?: string }>;
  orchSubmitDesignOptions: (input: {
    requirementId: string;
    payload: unknown;
  }) => Promise<{ ok: boolean; errors?: string[] }>;
  orchSelectDesignOption: (input: {
    requirementId: string;
    optionId: string;
  }) => Promise<{ ok: boolean; error?: string }>;
  orchSubmitPlan: (input: {
    requirementId: string;
    createdByRoleId: string;
    payload: unknown;
  }) => Promise<{ ok: boolean; planVersion?: number; errors?: string[] }>;
  orchApprovePlan: (input: {
    requirementId: string;
    planVersion: number;
  }) => Promise<{ ok: boolean; error?: string }>;
  orchRequestCoreChange: (input: {
    requirementId: string;
    newDescription: string;
  }) => Promise<{ ok: boolean; error?: string }>;
  orchDispatchReadyTasks: (requirementId: string) => Promise<{
    ok: boolean;
    dispatchedAttemptIds: string[];
    error?: string;
  }>;
  orchDecideApproval: (input: {
    approvalId: string;
    approved: boolean;
    decidedBy: "lead" | "user";
    note?: string;
  }) => Promise<{ ok: boolean; error?: string }>;
  orchResolveCircuitBreaker: (input: {
    requirementId: string;
    action: "continue" | "abort";
  }) => Promise<{ ok: boolean; error?: string }>;
  orchRunVerification: (input: {
    requirementId: string;
    level: "E1" | "E2" | "E3";
    recordedByRoleId?: string;
    criterionId?: string;
    scenePath?: string;
    requireVideo?: boolean;
  }) => Promise<{ ok: boolean; evidence?: VerificationEvidence; error?: string }>;
  orchRecordReview: (input: {
    requirementId: string;
    reviewerRoleId: string;
    attemptId: string;
    payload: unknown;
  }) => Promise<{ ok: boolean; verdict?: ReviewVerdict; errors?: string[] }>;
  orchDeliverCandidate: (input: {
    requirementId: string;
    summary: string;
    optimizationSuggestions?: string[];
  }) => Promise<{
    ok: boolean;
    delivery?: DeliveryRecord;
    needsReverification?: boolean;
    conflicts?: DeliveryRecord["mergeConflicts"];
    blockers?: string[];
    error?: string;
  }>;
  orchRestoreDelivery: (input: {
    requirementId: string;
    deliveryVersion: number;
  }) => Promise<{
    ok: boolean;
    restored?: string[];
    deleted?: string[];
    preservedUserEdits?: string[];
    warnings?: string[];
    error?: string;
  }>;
  orchRequestInScopeRework: (input: {
    requirementId: string;
    feedback: string;
  }) => Promise<{ ok: boolean; error?: string }>;
  orchConfirmDelivery: (input: {
    requirementId: string;
    deliveryVersion: number;
    memoryProposals?: MemoryProposalInput[];
  }) => Promise<{
    ok: boolean;
    sedimentedCount?: number;
    supersededIds?: string[];
    nextActiveRequirementId?: string | null;
    error?: string;
  }>;
  orchUpdateMemory: (input: {
    id: string;
    title?: string;
    content?: string;
    tags?: string[];
    scope?: string;
    status?: MemoryEntry["status"];
  }) => Promise<{ ok: boolean; entry?: MemoryEntry; error?: string }>;
  orchDeleteMemory: (id: string) => Promise<{ ok: boolean }>;
  orchSearchGodotDocs: (input: {
    query: string;
    limit?: number;
  }) => Promise<{
    ok: boolean;
    available: boolean;
    hits: Array<{ path: string; title: string; score: number; excerpt: string }>;
  }>;
  orchReadGodotDoc: (path: string) => Promise<
    | { ok: true; path: string; title: string; content: string; truncated: boolean }
    | { ok: false; error: string }
  >;
  orchPreviewHandoff: (input: {
    requirementId: string;
    fromRoleId: string;
    toRoleId: string;
  }) => Promise<HandoffPackage | null>;
  orchExportDiagnostics: () => Promise<{ ok: boolean; path?: string; error?: string }>;
};

export type IpcInvokeResult<K extends keyof IpcInvokeMap> =
  | Awaited<ReturnType<IpcInvokeMap[K]>>
  | SenderUntrustedError;

/** A missing or extra channel must fail compilation, not merely resolve to never. */
type AssertEmpty<T extends never> = T;
export type IpcChannelMismatch = AssertEmpty<
  Exclude<IpcChannelKey, keyof IpcInvokeMap> | Exclude<keyof IpcInvokeMap, IpcChannelKey>
>;

export type UpdatesApi = {
  getStatus: IpcInvokeMap["getUpdateStatus"];
  check: IpcInvokeMap["checkForUpdates"];
  download: IpcInvokeMap["downloadUpdate"];
  install: IpcInvokeMap["installUpdate"];
  onStatus: (handler: (status: AppUpdateStatus) => void) => () => void;
};

export type OrchestrationApi = {
  onSnapshot: (handler: (snapshot: OrchestrationSnapshot) => void) => () => void;
  getSnapshot: IpcInvokeMap["orchGetSnapshot"];
  setProject: IpcInvokeMap["orchSetProject"];
  pickProject: IpcInvokeMap["orchPickProject"];
  probeEnvironment: IpcInvokeMap["orchProbeEnvironment"];
  applyTeamPreset: IpcInvokeMap["orchApplyTeamPreset"];
  saveTeamConfig: IpcInvokeMap["orchSaveTeamConfig"];
  swapRoleAgent: IpcInvokeMap["orchSwapRoleAgent"];
  updateCircuitBreaker: IpcInvokeMap["orchUpdateCircuitBreaker"];
  resumeAfterRestart: IpcInvokeMap["orchResumeAfterRestart"];
  enqueueRequirement: IpcInvokeMap["orchEnqueueRequirement"];
  shelveForHotfix: IpcInvokeMap["orchShelveForHotfix"];
  resumeShelved: IpcInvokeMap["orchResumeShelved"];
  enablePreResearch: IpcInvokeMap["orchEnablePreResearch"];
  sendLeadDirective: IpcInvokeMap["orchSendLeadDirective"];
  runLeadTurn: IpcInvokeMap["orchRunLeadTurn"];
  pauseMember: IpcInvokeMap["orchPauseMember"];
  resumeMember: IpcInvokeMap["orchResumeMember"];
  nudgeMember: IpcInvokeMap["orchNudgeMember"];
  submitDesignOptions: IpcInvokeMap["orchSubmitDesignOptions"];
  selectDesignOption: IpcInvokeMap["orchSelectDesignOption"];
  submitPlan: IpcInvokeMap["orchSubmitPlan"];
  approvePlan: IpcInvokeMap["orchApprovePlan"];
  requestCoreChange: IpcInvokeMap["orchRequestCoreChange"];
  dispatchReadyTasks: IpcInvokeMap["orchDispatchReadyTasks"];
  decideApproval: IpcInvokeMap["orchDecideApproval"];
  resolveCircuitBreaker: IpcInvokeMap["orchResolveCircuitBreaker"];
  runVerification: IpcInvokeMap["orchRunVerification"];
  recordReview: IpcInvokeMap["orchRecordReview"];
  deliverCandidate: IpcInvokeMap["orchDeliverCandidate"];
  restoreDelivery: IpcInvokeMap["orchRestoreDelivery"];
  requestInScopeRework: IpcInvokeMap["orchRequestInScopeRework"];
  confirmDelivery: IpcInvokeMap["orchConfirmDelivery"];
  updateMemory: IpcInvokeMap["orchUpdateMemory"];
  deleteMemory: IpcInvokeMap["orchDeleteMemory"];
  searchGodotDocs: IpcInvokeMap["orchSearchGodotDocs"];
  readGodotDoc: IpcInvokeMap["orchReadGodotDoc"];
  previewHandoff: IpcInvokeMap["orchPreviewHandoff"];
  exportDiagnostics: IpcInvokeMap["orchExportDiagnostics"];
};

export interface XAgentApi {
  workspace: WorkspaceApi;
  prefs: PrefsApi;
  appReport: AppReportApi;
  godot: GodotApi;
  updates: UpdatesApi;
  files: FilesApi;
  orchestration: OrchestrationApi;
  notifyAppReady: () => Promise<{ ok: boolean }>;
}
