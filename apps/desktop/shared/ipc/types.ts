/**
 * shared/ipc 子模块 — 纯 DTO 类型 (issue #60 主题 D C-301).
 *
 * 之前 shared/ipc.ts 是 1300+ 行 god file, 同一文件里塞了
 *   - 协议 (IpcInvokeMap)  — 拆到 ./ipc-invoke-map.ts
 *   - 工具注册表           — 拆到 ../tools/* (C-306)
 *   - 偏好 (ClientPrefs + schema)  — 拆到 ./prefs.ts
 *   - 9 个 facade 类型      — 拆到 ./facades.ts
 *   - 纯 DTO (本文件)
 *
 * 拆分后 shared/ipc.ts 变薄壳 barrel re-export, 老的 100+ consumer
 * 不用改 import 路径. 本文件保持"无函数逻辑" — 只有 `type` / `interface`
 * 声明 + 几个与 DTO 强绑定的常量 (THINKING_LEVELS / DEFAULT_GOAL_MAX_*).
 */
import type { GodotRpcBridgeStatus, GodotRpcCall } from "../godot-rpc";

// -----------------------------------------------------------------------
// Agent status / thinking level — used by UiAgentEvent, ClientPrefs, etc.
// -----------------------------------------------------------------------


export type ThinkingLevel =
  | "off"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max";

/** Thinking levels in UI display order (low → high intensity). */
export const THINKING_LEVELS: ThinkingLevel[] = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

// -----------------------------------------------------------------------
// Model / token / usage accounting
// -----------------------------------------------------------------------

export interface ModelInfo {
  provider: string;
  id: string;
  name: string;
  /** Main-process verified support for the official DeepSeek chatbot tools. */
  deepseekChatbot?: boolean;
  /** Model context window in tokens (from Pi Model). */
  contextWindow?: number;
  /**
   * 模型接受的输入类型 (与 Pi SDK `Model.input` 对齐).
   *
   * - `["text"]`           : 纯文本模型
   * - `["text", "image"]`  : 多模态模型
   *
   * 部分 provider (比如 mistral-conversations) 会基于该字段在 user message
   * 含 image 时把整条 message 替换为 `(image omitted: model does not support
   * images)` 占位文本 — X-agent 端必须能读到该字段, 才能在 send 前
   * 给出"当前模型不收图"的明确反馈, 而不是让 AI 在回复里说"看不到图".
   *
   * 缺省 = 未知, 宁按纯文本判断 (保守: 不假设支持).
   */
  input?: ("text" | "image")[];
}

/** Pi Usage: input/cacheRead/cacheWrite are disjoint buckets; all three form complete input. */
export interface TokenUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
}

export interface UsageCost {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
}

/** Single-turn usage snapshot (assistant message). */
export interface TurnUsage {
  tokens: TokenUsage;
  cost: UsageCost;
}

export type ContextSegmentId =
  | "system"
  | "project"
  | "skills"
  | "tools"
  | "messages"
  /** Assistant toolCall arguments + toolResult bodies in the history. */
  | "toolHistory"
  /** Assistant thinking blocks (reasoning effort ≠ off). */
  | "thinking"
  /** Unattributed difference between the context anchor and heuristic estimates. */
  | "overhead";

export interface ContextSegment {
  id: ContextSegmentId;
  label: string;
  tokens: number;
}

/** Estimated context fill + component breakdown. */
export interface ContextBreakdown {
  contextWindow: number;
  /** Estimated context tokens, or null if unknown. */
  tokens: number | null;
  /** Percent of context window, or null if tokens unknown. */
  percent: number | null;
  /** Heuristic segment split; tokens are estimates. */
  segments: ContextSegment[];
  estimated: true;
  /** Current context estimate uses a valid request anchor or falls back to text estimates. */
  source?: "usage" | "estimate" | "unknown";
}

/** Live session usage pushed to the renderer. */
export interface SessionUsageSnapshot {
  tokens: TokenUsage;
  cost: number;
  context: ContextBreakdown | null;
  lastTurn?: TurnUsage;
  /** Message counts from getSessionStats. */
  userMessages: number;
  assistantMessages: number;
  toolCalls: number;
}

export interface CompactSessionResult {
  ok: boolean;
  error?: string;
  tokensBefore?: number;
  estimatedTokensAfter?: number;
}

export interface UsageModelBucket {
  tokens: TokenUsage;
  cost: number;
  turns: number;
}

export interface UsageDayBucket {
  tokens: TokenUsage;
  cost: number;
  turns: number;
  byModel: Record<string, UsageModelBucket>;
}

export interface UsageSummary {
  days: Array<{ date: string } & UsageDayBucket>;
  byModel: Array<{ modelKey: string } & UsageModelBucket>;
  totals: UsageModelBucket;
}

// -----------------------------------------------------------------------
// Session / workspace lifecycle
// -----------------------------------------------------------------------

/** Window chrome commands are explicit so renderer code cannot invoke arbitrary native methods. */
export type AppWindowAction = "minimize" | "toggleMaximize" | "close";

/** Native window state and the authoritative package version used by custom chrome. */
export interface AppWindowInfo {
  maximized: boolean;
  version: string;
}

export interface BashCheckResult {
  ok: boolean;
  shellPath: string | null;
  message: string;
  /** Detected candidate that can be written to settings.json */
  suggestedShellPath?: string | null;
  /** Non-fatal warning (e.g. path outside common trusted directories). */
  warning?: string;
}

/**
 * Result of probeBashLiveness. Tri-state plus a "no tool" terminal state:
 * - live       round-trip works (commands + stdout both observable)
 * - half_dead  commands run (file side-effects) but stdout is not returned
 * - full_dead  bash did not produce the probe (timeout / non-zero / wrong)
 * - no_bash    no usable bash binary on this machine
 */
export type BashLivenessKind = "live" | "half_dead" | "full_dead" | "no_bash";

export interface BashLivenessResult {
  kind: BashLivenessKind;
  ok: boolean;
  shellPath: string | null;
  message: string;
  marker: string;
  probePath: string;
  ranSomething: boolean;
  timedOut: boolean;
  exitNonZero: boolean;
  stdoutPreview: string;
  stderrPreview: string;
}

export interface GitCheckResult {
  ok: boolean;
  gitPath: string | null;
  message: string;
}

export interface AuthStatus {
  ok: boolean;
  message: string;
  authPath: string;
}

export interface PiCliStatus {
  ok: boolean;
  piPath: string | null;
  message: string;
  /** True when npm is available for a global install */
  canInstall: boolean;
}

// -----------------------------------------------------------------------
// Compatibility defaults for previously saved preferences.
/** Default auto-continue turn budget for Goal mode. */
export const DEFAULT_GOAL_MAX_TURNS = 20;

/** Default auto-continue token budget (input+output+cache) for Goal mode. */
export const DEFAULT_GOAL_MAX_TOKENS = 500_000;

/** Surface the `secret-codec` fallback status to the renderer for UI banner. */
export type SecretCodecReason =
  | "no-electron"
  | "keychain-unavailable"
  | "encrypt-failed";

export interface SecretCodecStatus {
  available: boolean;
  reason?: SecretCodecReason;
}

/** Bridge status for renderer (same shape as main-process bridge status). */
export type GodotRpcStatusDto = GodotRpcBridgeStatus;

/** Godot RPC call from renderer (id assigned in main). */
export type GodotRpcCallDto = GodotRpcCall;

export interface GodotRpcRequestResult {
  ok: boolean;
  error?: string;
  result?: unknown;
  /** C1: 请求实际送达的客户端 id（preferred 未鉴权时的 fallback）。*/
  routedTo?: string;
}

export interface ToolDetailDto {
  toolCallId: string;
  toolName: string;
  args: unknown;
  result?: unknown;
  isError?: boolean;
  done: boolean;
  truncated?: boolean;
}

// -----------------------------------------------------------------------
// Project filesystem DTOs
// -----------------------------------------------------------------------

export interface ProjectDirEntryDto {
  name: string;
  isDir: boolean;
}

export interface ListProjectDirResult {
  ok: boolean;
  entries?: ProjectDirEntryDto[];
  error?: string;
}

export interface ReadProjectFileResult {
  ok: boolean;
  path?: string;
  content?: string;
  truncated?: boolean;
  error?: string;
}

export interface InstallGodotRpcAddonResult {
  ok: boolean;
  projectPath?: string;
  installed?: boolean;
  enabled?: boolean;
  error?: string;
  hint?: string;
}

// -----------------------------------------------------------------------
// Plugin DTOs
// -----------------------------------------------------------------------

export type PluginKind = "prompt" | "skill" | "extension" | "theme";
export type PluginScope = "global" | "project";

export interface PluginItem {
  kind: PluginKind;
  scope: PluginScope;
  id: string;
  name: string;
  path: string;
  description?: string;
  /** False for resources that live inside an installed Pi package. */
  editable: boolean;
  /** Present when the item comes from `pi install` package resources. */
  packageName?: string;
}

export interface PluginCreateInput {
  kind: PluginKind;
  scope: PluginScope;
  name: string;
  cwd?: string | null;
}

export interface PluginReadResult {
  ok: boolean;
  content?: string;
  warnings?: string[];
  error?: string;
}

export interface PluginWriteResult {
  ok: boolean;
  warnings?: string[];
  error?: string;
}

export interface PluginMutateResult {
  ok: boolean;
  item?: PluginItem;
  error?: string;
}

// -----------------------------------------------------------------------
// Skill + slash menu DTOs
// -----------------------------------------------------------------------

/** Skills available to the active session (after X-agent skillsOverride filters). */
export interface SessionSkillInfo {
  name: string;
  description: string;
}

/** Slash menu entry source (Pi runtime: skills / prompt templates / extension commands). */
export type SessionSlashSource = "skill" | "prompt" | "command";

/** Unified slash autocomplete item for the chat composer. */
export interface SessionSlashItem {
  /** Display + match name (skills omit the `skill:` insert prefix). */
  name: string;
  description: string;
  source: SessionSlashSource;
  /** Prompt templates may expose frontmatter `argument-hint`. */
  argumentHint?: string;
}

// -----------------------------------------------------------------------
// Provider profile / preset DTOs
// -----------------------------------------------------------------------

export type ProviderApiKind =
  | "openai-completions"
  | "openai-responses"
  | "anthropic-messages"
  | "google-generative-ai";

/**
 * 模型接受的输入类型。与 Pi SDK `Model.input` 对齐。
 *
 * - "text"  : 文字输入
 * - "image" : 图片输入
 *
 * 缺省 = `undefined` (= 未表态) —— 不要在保存路径里强行塞 ["text"] 把它
 * 变成"已表态"；让 Pi SDK `applyModelsJson` 走 `override.input ?? model.input`
 * 自然 fall-through 到 builtin input。
 */
export type ModelInput = "text" | "image";

export interface ProviderModelEntry {
  id: string;
  name?: string;
  /** Context window in tokens; written to Pi models.json as contextWindow. */
  contextWindow?: number;
  /** Missing on legacy entries: preserve their value as user configuration. */
  contextWindowSource?: "explicit" | "api" | "catalog";
  /** Independent input ceiling; must not be renamed to contextWindow. */
  maxInputTokens?: number;
  /**
   * 模型接受的输入类型。透传到 Pi `models.json` 的 `input` 字段。
   *
   * 缺省 = 未表态（与 `ModelInfo.input` undefined 对齐）—— Pi SDK
   * `applyModelsJson` 用 `override.input ?? model.input` 兜底到 builtin；
   * X-agent UI 端 `modelSupportsImage` 在 undefined 时保守返回 false。
   *
   * 至少包含 "text" 的模型才会被允许发起普通对话；带 "image" 才允许在
   * user message 中附图（否则 `mistral-conversations` adapter 等会把整条
   * message 替换为 `(image omitted: model does not support images)`）。
   */
  input?: ModelInput[];
  /**
   * 单条响应的输出 token 上限。透传到 Pi `models.json` 的 `maxTokens` 字段
   * （Pi SDK 字段名是 camelCase）。原 `/v1/models` 端点（如 DeepSeek）返回
   * 的 `max_output_tokens` 由 model-fetch 转写为这个字段。
   */
  maxOutputTokens?: number;
  /**
   * 可选：thinkingLevelMap 的显式值；fetch 从 `/v1/models` 拿到 `effort`
   * 字段后由 model-fetch 翻译为 Pi 形态 (user-level -> api-level)。
   * 设置后 `deepseekProxyModelExtras` / `minimaxModelExtras` 不再覆盖。
   */
  thinkingLevelMap?: Record<string, string | null>;
}

export interface ProviderProfile {
  id: string;
  name: string;
  providerId: string;
  api: ProviderApiKind;
  baseUrl: string;
  apiKey: string;
  models: ProviderModelEntry[];
  notes?: string;
  updatedAt: string;
  /** When true, profile is synced into Pi auth/models and appears in TopBar. */
  enabled: boolean;
  /**
   * 盘上密文（safeStorage 解不开时的保留备份）。
   * 解密失败时 apiKey 为空、此字段保留原 `enc:v1:` 串,保存时写回原密文，
   * 避免"换机器/密钥重置"后一次保存把密钥永久覆盖丢失.
   */
  encryptedKey?: string;
}

export interface ProviderProfileSummary {
  id: string;
  name: string;
  providerId: string;
  api: ProviderApiKind;
  baseUrl: string;
  modelCount: number;
  /** Synced into Pi / visible in TopBar model list. */
  enabled: boolean;
  updatedAt: string;
  /** Masked key hint for UI, e.g. sk-…xxx */
  apiKeyHint: string;
}

export interface ProviderPreset {
  id: string;
  name: string;
  providerId: string;
  api: ProviderApiKind;
  baseUrl: string;
  models: ProviderModelEntry[];
  notes?: string;
  /** UI grouping — aligned with cc-switch style categories */
  category?:
    | "official"
    | "cn"
    | "aggregator"
    | "compatible"
    | "custom";
  websiteUrl?: string;
}

export interface ProviderUpsertInput {
  id?: string;
  name: string;
  providerId: string;
  api: ProviderApiKind;
  baseUrl: string;
  apiKey: string;
  models: ProviderModelEntry[];
  notes?: string;
  /** Omit to keep existing value on edit; new profiles default to true. */
  enabled?: boolean;
}

export interface ProviderActivateResult {
  ok: boolean;
  error?: string;
  provider?: string;
  model?: string;
}

export interface FetchedProviderModel {
  id: string;
  ownedBy?: string;
  /** From API context_length / context_window / max_model_len when present. */
  contextWindow?: number;
  contextWindowSource?: "api" | "catalog";
  maxInputTokens?: number;
  /**
   * 单条响应输出 token 上限（DeepSeek `/v1/models` 返回的 `max_output_tokens`）。
   * fetch 透传到 ProviderModelEntry.maxOutputTokens → Pi models.json maxTokens。
   */
  maxOutputTokens?: number;
  /**
   * 模型接受的输入 modality（DeepSeek 等扩展 `/v1/models` 返回
   * `input_modalities: ["text","image"]`）。
   */
  input?: ModelInput[];
  /** 输出 modality（一般不需要 X-agent 用,但保留供扩展）。 */
  output?: ModelInput[];
  /**
   * Thinking effort 支持层级。DeepSeek `/v1/models` 返回
   * `effort: { supported_levels: [...], default_level: "..." }`。
   * model-fetch 端会把 supported_levels 翻译成 Pi 的 thinkingLevelMap
   * （所有非 off 档位映射到首个 supported level 作为「开」的占位值）。
   */
  effort?: {
    supportedLevels?: string[];
    defaultLevel?: string;
  };
  /**
   * 供应商返回的 API 能力元数据（DeepSeek `api_capabilities`，包含
   * `anthropic_messages.system_prompt_update` 等）。model-fetch 端
   * 透传给 sync 层，将来可据此自动选择 api=openai-completions / anthropic-messages。
   */
  apiCapabilities?: Record<string, unknown>;
  /**
   * 已翻译为 Pi `thinkingLevelMap` 形态的 `{userLevel: apiLevel}`。
   * 给 ProviderModelEntry 直接使用，无需 UI 端再做映射。
   */
  thinkingLevelMap?: Record<string, string | null>;
}

/** Select the provider's discovery protocol; omitted api keeps legacy OpenAI probing. */
export interface FetchProviderModelsInput {
  baseUrl: string;
  apiKey: string;
  api?: ProviderApiKind;
}

export interface FetchProviderModelsResult {
  ok: boolean;
  models?: FetchedProviderModel[];
  error?: string;
  tried?: string[];
}

export interface ProviderImportResult {
  ok: boolean;
  imported: number;
  skipped: number;
  /** Sources that contributed candidates, e.g. "pi", "cc-switch" */
  sources: string[];
  error?: string;
}

// -----------------------------------------------------------------------
// Package / update / startup-recovery DTOs
// -----------------------------------------------------------------------

export interface InstalledPackageInfo {
  name: string;
  source: string;
  installedAt: string;
  path?: string;
  /** Resource counts from package.json `pi` field (when path is local). */
  skillCount?: number;
  promptCount?: number;
  extensionCount?: number;
}

export interface PackageInstallResult {
  ok: boolean;
  error?: string;
  package?: InstalledPackageInfo;
  output?: string;
}

export interface AppUpdateStatus {
  supported: boolean;
  checking: boolean;
  available: boolean;
  downloading: boolean;
  downloaded: boolean;
  version?: string;
  progress?: number;
  error?: string;
  message?: string;
  /** GitHub Releases page for manual download fallback. */
  releasesUrl?: string;
}

/** Shown once when x-agent.json was corrupt and backed up on startup. */
export interface PrefsRecoveryNotice {
  backedUp: boolean;
  backupPath?: string;
  error: string;
}

/** Startup failures from shell setup, recovery, bridge or package installation. */
export type StartupIssueStage =
  | "bash_setup"
  | "shadow_recover"
  | "godot_rpc"
  | "godot_pi_install";

export interface StartupIssue {
  stage: StartupIssueStage;
  message: string;
}

// -----------------------------------------------------------------------
// Misc
// -----------------------------------------------------------------------

export type OpenProjectMode = "continue" | "new";
