/** Export the desktop IPC contracts and persisted preference types. */
// ----- ipc-channels re-exports -----
export type { RendererFailure } from "./diagnostics";
export type { DeepSeekTranscribeInput, DeepSeekTranscribeResult, DeepSeekSpeakInput, DeepSeekSpeakResult } from "./deepseek-voice";
export type { DeepSeekDocument, DeepSeekFilePurpose, DeepSeekFileUploadInput, DeepSeekFileUploadResult } from "./deepseek-documents";
export type { IpcChannelKey } from "./ipc-channels";
export type { GodotEngineConfig, GodotEngineMutation, GodotEngineMutationResult } from "./godot-engines";


// ----- protocol / facades / registries / types / prefs -----
export type { DiagnosticEvent, DiagnosticKind, DiagnosticSnapshot, DiagnosticExportResult } from "./diagnostics";
export type { IpcInvokeMap, IpcInvokeResult } from "./ipc/protocol";

// ----- error-i18n: translated IPC error class + typeguard -----
// Round 1 fix for OCR review finding #2: re-exports so renderer catch blocks
// can import `isTranslatedIpcError` / `TranslatedIpcError` from the same
// barrel as everything else (`@shared/ipc`), without reaching into
// `error-i18n` directly.
export { TranslatedIpcError, isTranslatedIpcError } from "./error-i18n";
export type {
  WorkspaceApi,
  PrefsApi,
  AppReportApi,
  GodotApi,
  UpdatesApi,
  FilesApi,
  OrchestrationApi,
  XAgentApi,
  SenderUntrustedError,
} from "./ipc/facades";
export { isSenderUntrustedError } from "./ipc/facades";
export {
  AVAILABLE_TOOLS,
  type BuiltinToolName,
  GODOT_TOOLS,
  type GodotToolName,
  WEB_TOOLS,
  type WebToolName,
  ALL_TOGGLEABLE_TOOLS,
} from "./ipc/registries";
export type {
  ThinkingLevel,
  ModelInfo,
  TokenUsage,
  UsageCost,
  TurnUsage,
  ContextSegmentId,
  ContextSegment,
  ContextBreakdown,
  SessionUsageSnapshot,
  CompactSessionResult,
  UsageModelBucket,
  UsageDayBucket,
  UsageSummary,
  AppWindowAction,
  AppWindowInfo,
  BashCheckResult,
  BashLivenessKind,
  BashLivenessResult,
  GitCheckResult,
  AuthStatus,
  PiCliStatus,
  SecretCodecReason,
  SecretCodecStatus,
  GodotRpcStatusDto,
  GodotRpcCallDto,
  GodotRpcRequestResult,
  ToolDetailDto,
  ProjectDirEntryDto,
  ListProjectDirResult,
  ReadProjectFileResult,
  InstallGodotRpcAddonResult,
  PluginKind,
  PluginScope,
  PluginItem,
  PluginCreateInput,
  PluginReadResult,
  PluginWriteResult,
  PluginMutateResult,
  SessionSkillInfo,
  SessionSlashSource,
  SessionSlashItem,
  ProviderApiKind,
  ModelInput,
  ProviderModelEntry,
  ProviderProfile,
  ProviderProfileSummary,
  ProviderPreset,
  ProviderUpsertInput,
  ProviderActivateResult,
  FetchedProviderModel,
  FetchProviderModelsInput,
  FetchProviderModelsResult,
  ProviderImportResult,
  InstalledPackageInfo,
  PackageInstallResult,
  AppUpdateStatus,
  PrefsRecoveryNotice,
  StartupIssueStage,
  StartupIssue,
  OpenProjectMode,
} from "./ipc/types";
export {
  THEME_IDS,
  type ThemeId,
  type ColorMode,
  THEME_LABELS,
  isThemeId,
  isColorMode,
  normalizeThemePrefs,
  type ClientPrefs,
  DEFAULT_PREFS,
  ClientPrefsSchema,
  ClientPrefsPatchSchema,
} from "./ipc/prefs";

// ----- value constants from types.ts (need runtime binding) -----
import { THINKING_LEVELS } from "./ipc/types";
export { THINKING_LEVELS };

import {
  DEFAULT_GOAL_MAX_TURNS,
  DEFAULT_GOAL_MAX_TOKENS,
} from "./ipc/types";
export {
  DEFAULT_GOAL_MAX_TURNS,
  DEFAULT_GOAL_MAX_TOKENS,
};
