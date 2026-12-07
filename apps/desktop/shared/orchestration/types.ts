/**
 * Core serializable domain contracts for X-agent 2.0 multi-agent orchestration.
 * Pure data types with zero Node, Electron, Pi, Godot, or vendor-protocol imports.
 */

export type AgentToolId = "codex" | "claude" | "dsh" | "simulator";

export type ExecutionProfile = "quick" | "standard" | "full";

export type RequirementState =
  | "QUEUED"
  | "RESEARCH_DISCUSSING"
  | "AWAITING_DESIGN_CHOICE"
  | "AWAITING_PLAN_APPROVAL"
  | "IMPLEMENTING"
  | "VERIFYING"
  | "REWORKING"
  | "JOINT_DIAGNOSIS"
  | "MERGING_DELIVERING"
  | "AWAITING_USER_CONFIRMATION"
  | "SEDIMENTING_ARCHIVING"
  | "ARCHIVED"
  | "PAUSED"
  | "SHELVED"
  | "ABORTED";

export type PermissionLevel = "L0" | "L1" | "L2";

export type EvidenceLevel = "E1" | "E2" | "E3" | "E4";

export type VerificationStatus =
  | "PASSED"
  | "FAILED"
  | "BLOCKED"
  | "UNVERIFIED"
  | "STALE";

export type MemoryTier = "personal" | "project" | "role";

export type MemoryStatus = "active" | "superseded" | "archived";

export type RoleKind =
  | "lead"
  | "implementer"
  | "reviewer"
  | "tester"
  | "researcher"
  | "specialist";

export type RoleDefinition = {
  id: string;
  name: string;
  kind: RoleKind;
  responsibilities: string;
  toolId: AgentToolId;
  model?: string;
  readOnly?: boolean;
};

export type TeamPresetId =
  | "single-tool-minimal"
  | "dual-tool-standard"
  | "godot-gameplay-team";

export type TeamPreset = {
  id: TeamPresetId;
  name: string;
  description: string;
  recommendedTools: AgentToolId[];
  roles: Omit<RoleDefinition, "toolId">[];
};

export type TeamConfig = {
  projectPath: string;
  leadRoleId: string;
  roles: RoleDefinition[];
  presetId?: TeamPresetId;
  updatedAt: string;
};

export type ToolSupportLevel =
  | "verified"
  | "limited"
  | "unverified"
  | "non_compliant"
  | "unavailable";

export type ToolCapabilityItem = {
  handshake: ToolSupportLevel;
  streaming: ToolSupportLevel;
  approvals: ToolSupportLevel;
  cancel: ToolSupportLevel;
  resume: ToolSupportLevel;
  mcp: ToolSupportLevel;
  usageReporting: ToolSupportLevel;
  windowsNative: ToolSupportLevel;
};

export type AuthComplianceMode =
  | "native_cli_subscription"
  | "api_key"
  | "acp_native"
  | "offline_simulator"
  | "unknown";

export type ToolProbeReport = {
  toolId: AgentToolId;
  installed: boolean;
  executablePath?: string;
  resolvedEntryPath?: string;
  version?: string;
  protocol: "codex-app-server" | "acp-stdio" | "claude-stream-json" | "simulator";
  authMode: AuthComplianceMode;
  complianceStatus: "compliant" | "requires_api_key" | "unverified";
  complianceNotes: string[];
  knownWindowsCaveats: string[];
  capabilities: ToolCapabilityItem;
  checkedAt: string;
  error?: string;
};

export type EnvironmentHealthReport = {
  checkedAt: string;
  platform: string;
  nodeVersion: string;
  sqliteMode: "node:sqlite" | "unavailable";
  gitAvailable: boolean;
  gitVersion?: string;
  pwshAvailable: boolean;
  pwshPath?: string;
  ffmpegAvailable: boolean;
  ffmpegPath?: string;
  godotAvailable: boolean;
  godotPath?: string;
  godotVersion?: string;
  tools: ToolProbeReport[];
};

export type CircuitBreakerConfig = {
  maxConsecutiveSameError: number;
  maxNoProgressReworks: number;
  silentHeartbeatTimeoutMs: number;
  softCostAlertUsd?: number;
  softDurationAlertMs?: number;
  softReworkAlertCount?: number;
};

export type CircuitBreakerTripReason =
  | "same_error_fingerprint"
  | "no_progress_rework"
  | "silent_heartbeat_timeout"
  | "soft_threshold_alert";

export type CircuitBreakerState = {
  tripped: boolean;
  reason?: CircuitBreakerTripReason;
  detail?: string;
  fingerprint?: string;
  consecutiveErrorCount: number;
  noProgressReworkCount: number;
  trippedAt?: string;
  softAlerts: Array<{
    kind: "cost" | "duration" | "rework";
    message: string;
    at: string;
  }>;
};

export type SourceCitation = {
  title: string;
  url?: string;
  note: string;
  untrustedExternal?: boolean;
};

export type DesignOption = {
  id: string;
  title: string;
  summary: string;
  gameplayExperience: string;
  implementationCost: string;
  risks: string[];
  recommended?: boolean;
};

export type DesignDecision = {
  requirementId: string;
  options: DesignOption[];
  selectedOptionId?: string;
  recommendationRationale: string;
  sources: SourceCitation[];
  decidedAt?: string;
  decidedBy?: "user";
};

export type AcceptanceCriterion = {
  id: string;
  description: string;
  level: EvidenceLevel;
  required: boolean;
  verificationMethod: string;
};

export type PlanTask = {
  id: string;
  title: string;
  description: string;
  assigneeRoleId: string;
  mode: "read" | "write" | "review" | "verify";
  dependsOn: string[];
  fileScopes: string[];
  sharedMaterials: string[];
  status:
    | "pending"
    | "claimed"
    | "running"
    | "completed"
    | "failed"
    | "blocked"
    | "cancelled";
  activeAttemptId?: string;
  lastError?: string;
};

export type PlanVersion = {
  version: number;
  requirementId: string;
  profile: ExecutionProfile;
  summary: string;
  tasks: PlanTask[];
  acceptanceCriteria: AcceptanceCriterion[];
  verificationPlan: string;
  status: "draft" | "approved" | "superseded" | "revoked";
  createdByRoleId: string;
  createdAt: string;
  approvedAt?: string;
  approvedBy?: "user";
};

export type ConnectorUsage = {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  costUsd?: number;
  durationMs: number;
  /** True when underlying tool did not report token/cost usage (never reported as 0). */
  usageUnknown?: boolean;
};

export type AttemptStatus =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "quota_exhausted"
  | "orphaned";

export type ExecutionAttempt = {
  attemptId: string;
  requirementId: string;
  planVersion: number;
  taskId: string;
  roleId: string;
  toolId: AgentToolId;
  externalSessionId?: string;
  workspacePath: string;
  isIsolatedSandbox: boolean;
  status: AttemptStatus;
  pid?: number;
  processCreateTime?: string;
  startedAt: string;
  finishedAt?: string;
  lastHeartbeatAt: string;
  changedFiles: string[];
  outOfScopeFiles: string[];
  summary?: string;
  error?: string;
  errorFingerprint?: string;
  usage?: ConnectorUsage;
  lateEventsCount: number;
};

export type CandidateWorkspaceRecord = {
  requirementId: string;
  formalProjectPath: string;
  candidatePath: string;
  kind: "git-worktree" | "controlled-copy";
  baseRef?: string;
  baseFingerprint: string;
  candidateDigest: string;
  warmedGodotImported: boolean;
  excludedSensitiveFiles: string[];
  createdAt: string;
  updatedAt: string;
};

export type TaskSandboxRecord = {
  sandboxId: string;
  requirementId: string;
  taskId: string;
  attemptId: string;
  sandboxPath: string;
  kind: "git-worktree" | "controlled-copy";
  baseDigest: string;
  mergedIntoCandidate: boolean;
  createdAt: string;
};

export type VerificationArtifact = {
  kind: "screenshot" | "storyboard" | "video" | "log" | "report" | "diff";
  label: string;
  path: string;
  mimeType?: string;
  capturedAt: string;
};

export type VerificationEvidence = {
  id: string;
  requirementId: string;
  planVersion: number;
  candidateDigest: string;
  level: EvidenceLevel;
  criterionId?: string;
  status: VerificationStatus;
  summary: string;
  details: string[];
  artifacts: VerificationArtifact[];
  saveIsolated: boolean;
  editorBinding?: {
    role: "formal" | "candidate";
    clientId?: string;
    projectPath: string;
    godotVersion?: string;
  };
  recordedByRoleId: string;
  recordedAt: string;
};

export type ReviewFinding = {
  severity: "blocker" | "major" | "minor" | "suggestion";
  file?: string;
  line?: number;
  message: string;
  criterionId?: string;
};

export type ReviewVerdict = {
  id: string;
  requirementId: string;
  planVersion: number;
  candidateDigest: string;
  reviewerRoleId: string;
  attemptId: string;
  passed: boolean;
  summary: string;
  findings: ReviewFinding[];
  specCoverage: Array<{
    criterionId: string;
    covered: boolean;
    note: string;
  }>;
  recordedAt: string;
  stale: boolean;
};

export type MergeConflictItem = {
  path: string;
  category: "code" | "godot_semantic" | "binary";
  reason: string;
  resolution?: "pending" | "keep_formal" | "keep_candidate" | "manual_resolved";
};

export type DeliveryRecord = {
  deliveryVersion: number;
  requirementId: string;
  planVersion: number;
  candidateDigest: string;
  checkpointId: string;
  checkpointKind: "shadow-git" | "file-snapshot";
  appliedFiles: {
    added: string[];
    modified: string[];
    deleted: string[];
  };
  mergeConflicts: MergeConflictItem[];
  optimizationSuggestions: string[];
  summary: string;
  status:
    | "delivered"
    | "restored"
    | "rework_requested"
    | "confirmed"
    | "failed";
  deliveredAt: string;
  confirmedAt?: string;
  restoredAt?: string;
  confirmationEligible: boolean;
};

export type ApprovalActionKind =
  | "file_read"
  | "file_write"
  | "shell_readonly"
  | "shell_build_test"
  | "shell_arbitrary"
  | "dependency_install"
  | "plugin_install"
  | "git_local"
  | "git_push_publish"
  | "cross_project_access"
  | "system_setting"
  | "godot_readonly"
  | "godot_verify"
  | "godot_project_setting_sensitive"
  | "asset_bulk_delete"
  | "scope_expansion"
  | "design_deviation"
  | "agent_swap"
  | "web_research";

export type ApprovalRequest = {
  id: string;
  requirementId: string;
  planVersion?: number;
  taskId?: string;
  attemptId?: string;
  requesterRoleId: string;
  level: PermissionLevel;
  actionKind: ApprovalActionKind;
  targetPaths: string[];
  command?: string;
  reason: string;
  status: "pending" | "approved" | "rejected" | "timed_out" | "escalated_to_user";
  decidedBy?: "host_policy" | "lead" | "user";
  decisionNote?: string;
  createdAt: string;
  decidedAt?: string;
};

export type DiscussionIntent =
  | "topic_open"
  | "topic_reply"
  | "lead_ruling"
  | "peer_question"
  | "peer_reply"
  | "status_update"
  | "user_directive"
  | "user_nudge"
  | "escalation"
  | "joint_diagnosis";

export type DiscussionMessage = {
  id: string;
  requirementId: string;
  topicId?: string;
  round?: number;
  hopCount?: number;
  senderRoleId: string;
  senderKind: "user" | "agent" | "system";
  mentions: string[];
  intent: DiscussionIntent;
  summary: string;
  body: string;
  refs: string[];
  createdAt: string;
  traceId: string;
  causationId?: string;
};

export type MemoryEntry = {
  id: string;
  tier: MemoryTier;
  scope: string;
  roleId?: string;
  projectPath?: string;
  title: string;
  content: string;
  tags: string[];
  sourceRequirementId: string;
  sourceDeliveryVersion: number;
  status: MemoryStatus;
  supersededBy?: string;
  createdAt: string;
  updatedAt: string;
  filePath?: string;
};

export type RequirementRecord = {
  id: string;
  projectPath: string;
  title: string;
  description: string;
  profile: ExecutionProfile;
  state: RequirementState;
  previousActiveState?: RequirementState;
  queueOrder: number;
  isHotfix?: boolean;
  preResearchOnly?: boolean;
  preResearchBaseRef?: string;
  leadFaulted?: boolean;
  activePlanVersion?: number;
  activeDeliveryVersion?: number;
  designDecision?: DesignDecision;
  plans: PlanVersion[];
  attempts: ExecutionAttempt[];
  candidate?: CandidateWorkspaceRecord;
  sandboxes: TaskSandboxRecord[];
  evidence: VerificationEvidence[];
  reviews: ReviewVerdict[];
  deliveries: DeliveryRecord[];
  circuitBreaker: CircuitBreakerState;
  sedimentedDeliveryKey?: string;
  pauseReason?: string;
  createdAt: string;
  updatedAt: string;
  archivedAt?: string;
};

export type OrchestrationEventType =
  | "requirement_enqueued"
  | "requirement_state_changed"
  | "requirement_shelved"
  | "requirement_resumed"
  | "design_options_submitted"
  | "design_selected"
  | "plan_submitted"
  | "plan_approved"
  | "plan_revoked"
  | "attempt_dispatched"
  | "attempt_heartbeat"
  | "attempt_output"
  | "attempt_completed"
  | "attempt_failed"
  | "attempt_cancelled"
  | "attempt_late_event_ignored"
  | "approval_requested"
  | "approval_decided"
  | "discussion_posted"
  | "review_recorded"
  | "verification_recorded"
  | "evidence_marked_stale"
  | "circuit_breaker_tripped"
  | "circuit_breaker_reset"
  | "delivery_applied"
  | "delivery_restored"
  | "delivery_confirmed"
  | "memory_sedimented"
  | "orphan_reconciled"
  | "member_paused"
  | "member_nudged"
  | "agent_swapped";

export type OrchestrationEvent = {
  seq: number;
  timestamp: string;
  traceId: string;
  causationId?: string;
  requirementId: string;
  planVersion?: number;
  roleId?: string;
  attemptId?: string;
  externalSessionId?: string;
  type: OrchestrationEventType;
  summary: string;
  payload: Record<string, unknown>;
};

export type ConnectorApprovalRequest = {
  requestId: string;
  toolName: string;
  actionKind: ApprovalActionKind;
  targetPaths: string[];
  command?: string;
  description: string;
};

export type ConnectorApprovalDecision = {
  requestId: string;
  approved: boolean;
  reason?: string;
  level: PermissionLevel;
  decidedBy: "host_policy" | "lead" | "user";
};

export type ConnectorEvent =
  | {
      type: "initialized";
      externalSessionId: string;
      protocolVersion?: string;
      capabilities?: Record<string, unknown>;
    }
  | { type: "output_chunk"; stream: "assistant" | "thinking" | "stderr"; text: string }
  | { type: "tool_call"; callId: string; toolName: string; inputSummary: string }
  | { type: "tool_result"; callId: string; ok: boolean; outputSummary: string }
  | { type: "approval_request"; request: ConnectorApprovalRequest }
  | { type: "usage"; usage: ConnectorUsage }
  | { type: "quota_exhausted"; message: string }
  | { type: "completed"; summary: string; externalSessionId?: string; usage?: ConnectorUsage }
  | { type: "cancelled"; reason: string }
  | { type: "error"; message: string; code?: string; fatal?: boolean }
  | { type: "process_exited"; exitCode: number | null; signal?: string | null };

export type ConnectorTurnRequest = {
  attemptId: string;
  requirementId: string;
  planVersion?: number;
  taskId?: string;
  roleId: string;
  cwd: string;
  prompt: string;
  readOnly: boolean;
  resumeSessionId?: string;
  mcpEndpoint?: {
    url: string;
    token: string;
  };
  allowedPaths?: string[];
  envOverrides?: Record<string, string>;
  silentTimeoutMs?: number;
};

export type HandoffPackage = {
  fromRoleId: string;
  fromToolId: AgentToolId;
  toRoleId: string;
  toToolId: AgentToolId;
  requirementId: string;
  planVersion?: number;
  goal: string;
  constraints: string[];
  confirmedDecisions: string[];
  diffSummary: string;
  failedAttempts: Array<{
    attemptId: string;
    errorFingerprint?: string;
    summary: string;
  }>;
  requiredEvidence: string[];
  nextStep: string;
  redactedFields: string[];
  generatedAt: string;
};

export type MemberRuntimeStatus = {
  roleId: string;
  name: string;
  kind: RoleKind;
  toolId: AgentToolId;
  state: "idle" | "running" | "paused" | "waiting_approval" | "quota_exhausted" | "faulted";
  activeAttemptId?: string;
  activeTaskId?: string;
  externalSessionId?: string;
  lastActivityAt?: string;
  lastError?: string;
};

export type OrchestrationSnapshot = {
  enabled: boolean;
  projectPath: string | null;
  awaitingManualResume: boolean;
  recoveredOrphans: Array<{
    attemptId: string;
    pid: number;
    cleaned: boolean;
    note: string;
  }>;
  team: TeamConfig | null;
  presets: TeamPreset[];
  environment: EnvironmentHealthReport | null;
  requirements: RequirementRecord[];
  activeRequirementId: string | null;
  pendingApprovals: ApprovalRequest[];
  discussions: DiscussionMessage[];
  members: MemberRuntimeStatus[];
  memories: MemoryEntry[];
  recentEvents: OrchestrationEvent[];
  circuitBreakerConfig: CircuitBreakerConfig;
};
