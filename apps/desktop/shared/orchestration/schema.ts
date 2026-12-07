/**
 * Runtime structural validators for all X-agent 2.0 MCP collaboration payloads.
 * Enforces strict schemas, plan DAG acyclicity, same-file serialization, and mention routing.
 */
import type {
  AcceptanceCriterion,
  ApprovalActionKind,
  DesignOption,
  DiscussionIntent,
  EvidenceLevel,
  ExecutionProfile,
  MemoryTier,
  PlanTask,
  ReviewFinding,
  SourceCitation,
} from "./types";

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; errors: string[] };

const VALID_PROFILES: ReadonlySet<string> = new Set(["quick", "standard", "full"]);
const VALID_EVIDENCE_LEVELS: ReadonlySet<string> = new Set(["E1", "E2", "E3", "E4"]);
const VALID_TASK_MODES: ReadonlySet<string> = new Set(["read", "write", "review", "verify"]);
const VALID_INTENTS: ReadonlySet<string> = new Set([
  "topic_open",
  "topic_reply",
  "lead_ruling",
  "peer_question",
  "peer_reply",
  "status_update",
  "user_directive",
  "user_nudge",
  "escalation",
  "joint_diagnosis",
]);
const VALID_FINDING_SEVERITIES: ReadonlySet<string> = new Set([
  "blocker",
  "major",
  "minor",
  "suggestion",
]);
const VALID_MEMORY_TIERS: ReadonlySet<string> = new Set(["personal", "project", "role"]);
const VALID_APPROVAL_ACTIONS: ReadonlySet<string> = new Set([
  "file_read",
  "file_write",
  "shell_readonly",
  "shell_build_test",
  "shell_arbitrary",
  "dependency_install",
  "plugin_install",
  "git_local",
  "git_push_publish",
  "cross_project_access",
  "system_setting",
  "godot_readonly",
  "godot_verify",
  "godot_project_setting_sensitive",
  "asset_bulk_delete",
  "scope_expansion",
  "design_deviation",
  "agent_swap",
  "web_research",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return null;
    const trimmed = item.trim();
    if (trimmed) out.push(trimmed);
  }
  return out;
}

/** Canonicalize relative file scope paths for conflict comparison (Windows case-insensitive). */
export function normalizeScopePath(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\/+/, "")
    .replace(/\/+/g, "/")
    .replace(/\/$/, "");
  return cleaned.toLowerCase();
}

/** Check whether two file scopes overlap (identical path or parent/child directory containment). */
export function fileScopesOverlap(a: string, b: string): boolean {
  const na = normalizeScopePath(a);
  const nb = normalizeScopePath(b);
  if (!na || !nb) return false;
  if (na === "*" || nb === "*" || na === "." || nb === ".") return true;
  if (na === nb) return true;
  return na.startsWith(`${nb}/`) || nb.startsWith(`${na}/`);
}

export type TeamPostMessageInput = {
  topicId?: string;
  mentions: string[];
  intent: DiscussionIntent;
  summary: string;
  body: string;
  refs: string[];
};

/** Validate structured MCP team_post_message payload (never parses plain-text @ annotations). */
export function validateTeamPostMessage(
  raw: unknown,
  validRoleIds?: ReadonlySet<string>,
): ValidationResult<TeamPostMessageInput> {
  const errors: string[] = [];
  if (!isRecord(raw)) {
    return { ok: false, errors: ["Payload must be a JSON object."] };
  }
  const intent = asNonEmptyString(raw.intent);
  if (!intent || !VALID_INTENTS.has(intent)) {
    errors.push("intent must be a valid DiscussionIntent.");
  }
  const summary = asNonEmptyString(raw.summary);
  if (!summary) errors.push("summary must be a non-empty string.");
  const body = asNonEmptyString(raw.body);
  if (!body) errors.push("body must be a non-empty string.");

  const mentions = raw.mentions === undefined ? [] : asStringArray(raw.mentions);
  if (mentions === null) {
    errors.push("mentions must be an array of role IDs.");
  } else if (validRoleIds) {
    for (const id of mentions) {
      if (!validRoleIds.has(id)) {
        errors.push(`Unknown mentioned roleId: ${id}`);
      }
    }
  }

  const refs = raw.refs === undefined ? [] : asStringArray(raw.refs);
  if (refs === null) errors.push("refs must be an array of strings.");

  const topicId =
    raw.topicId === undefined ? undefined : asNonEmptyString(raw.topicId) ?? undefined;

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      topicId,
      mentions: Array.from(new Set(mentions!)),
      intent: intent as DiscussionIntent,
      summary: summary!,
      body: body!,
      refs: refs!,
    },
  };
}

export type DesignOptionsSubmission = {
  options: DesignOption[];
  recommendationRationale: string;
  sources: SourceCitation[];
};

/** Validate structured design-option comparison submitted by the Lead Agent. */
export function validateDesignOptionsSubmission(
  raw: unknown,
  minOptions = 2,
): ValidationResult<DesignOptionsSubmission> {
  const errors: string[] = [];
  if (!isRecord(raw)) {
    return { ok: false, errors: ["Payload must be a JSON object."] };
  }
  const rationale = asNonEmptyString(raw.recommendationRationale);
  if (!rationale) errors.push("recommendationRationale is required.");

  const options: DesignOption[] = [];
  if (!Array.isArray(raw.options) || raw.options.length < minOptions) {
    errors.push(`At least ${minOptions} design option(s) are required.`);
  } else {
    const seenIds = new Set<string>();
    for (let i = 0; i < raw.options.length; i += 1) {
      const item = raw.options[i];
      if (!isRecord(item)) {
        errors.push(`options[${i}] must be an object.`);
        continue;
      }
      const id = asNonEmptyString(item.id);
      const title = asNonEmptyString(item.title);
      const summary = asNonEmptyString(item.summary);
      const gameplayExperience = asNonEmptyString(item.gameplayExperience);
      const implementationCost = asNonEmptyString(item.implementationCost);
      const risks = asStringArray(item.risks);
      if (!id) errors.push(`options[${i}].id is required.`);
      else if (seenIds.has(id)) errors.push(`Duplicate option id: ${id}`);
      else seenIds.add(id);
      if (!title) errors.push(`options[${i}].title is required.`);
      if (!summary) errors.push(`options[${i}].summary is required.`);
      if (!gameplayExperience) {
        errors.push(`options[${i}].gameplayExperience is required.`);
      }
      if (!implementationCost) {
        errors.push(`options[${i}].implementationCost is required.`);
      }
      if (!risks) errors.push(`options[${i}].risks must be a string array.`);
      if (id && title && summary && gameplayExperience && implementationCost && risks) {
        options.push({
          id,
          title,
          summary,
          gameplayExperience,
          implementationCost,
          risks,
          recommended: Boolean(item.recommended),
        });
      }
    }
  }

  const sources: SourceCitation[] = [];
  if (raw.sources !== undefined) {
    if (!Array.isArray(raw.sources)) {
      errors.push("sources must be an array.");
    } else {
      for (let i = 0; i < raw.sources.length; i += 1) {
        const s = raw.sources[i];
        if (!isRecord(s)) {
          errors.push(`sources[${i}] must be an object.`);
          continue;
        }
        const title = asNonEmptyString(s.title);
        const note = asNonEmptyString(s.note);
        if (!title || !note) {
          errors.push(`sources[${i}] requires title and note.`);
          continue;
        }
        sources.push({
          title,
          note,
          url: typeof s.url === "string" && s.url.trim() ? s.url.trim() : undefined,
          untrustedExternal: Boolean(s.untrustedExternal),
        });
      }
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      options,
      recommendationRationale: rationale!,
      sources,
    },
  };
}

export type PlanSubmissionInput = {
  profile: ExecutionProfile;
  summary: string;
  tasks: Omit<PlanTask, "status" | "activeAttemptId" | "lastError">[];
  acceptanceCriteria: AcceptanceCriterion[];
  verificationPlan: string;
};

/** Build transitive dependency reachability map for cycle & parallel-overlap checks. */
function buildReachability(
  tasks: ReadonlyArray<{ id: string; dependsOn: string[] }>,
): { hasCycle: boolean; cycleNodes: string[]; ancestors: Map<string, Set<string>> } {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const state = new Map<string, 0 | 1 | 2>();
  const cycleNodes: string[] = [];

  const dfs = (id: string): boolean => {
    state.set(id, 1);
    const task = byId.get(id);
    if (task) {
      for (const dep of task.dependsOn) {
        const s = state.get(dep) ?? 0;
        if (s === 1) {
          cycleNodes.push(`${id}->${dep}`);
          return true;
        }
        if (s === 0 && dfs(dep)) return true;
      }
    }
    state.set(id, 2);
    return false;
  };

  let hasCycle = false;
  for (const t of tasks) {
    if ((state.get(t.id) ?? 0) === 0 && dfs(t.id)) {
      hasCycle = true;
    }
  }

  const ancestors = new Map<string, Set<string>>();
  if (!hasCycle) {
    const computeAncestors = (id: string): Set<string> => {
      const existing = ancestors.get(id);
      if (existing) return existing;
      const set = new Set<string>();
      const task = byId.get(id);
      if (task) {
        for (const dep of task.dependsOn) {
          set.add(dep);
          for (const a of computeAncestors(dep)) set.add(a);
        }
      }
      ancestors.set(id, set);
      return set;
    };
    for (const t of tasks) computeAncestors(t.id);
  }
  return { hasCycle, cycleNodes, ancestors };
}

/**
 * Validate a submitted implementation plan:
 * - Required fields on plan, tasks, and acceptance criteria
 * - All assignee roles exist and are available
 * - Dependency DAG is valid and acyclic
 * - Any two write tasks with overlapping fileScopes MUST be ordered by dependsOn
 */
export function validatePlanSubmission(
  raw: unknown,
  availableRoleIds: ReadonlySet<string>,
  unavailableRoleIds: ReadonlySet<string> = new Set(),
): ValidationResult<PlanSubmissionInput> {
  const errors: string[] = [];
  if (!isRecord(raw)) {
    return { ok: false, errors: ["Plan payload must be a JSON object."] };
  }

  const profile = asNonEmptyString(raw.profile);
  if (!profile || !VALID_PROFILES.has(profile)) {
    errors.push("profile must be one of quick | standard | full.");
  }
  const summary = asNonEmptyString(raw.summary);
  if (!summary) errors.push("summary is required.");
  const verificationPlan = asNonEmptyString(raw.verificationPlan);
  if (!verificationPlan) errors.push("verificationPlan is required.");

  const tasks: Omit<PlanTask, "status" | "activeAttemptId" | "lastError">[] = [];
  const taskIds = new Set<string>();
  if (!Array.isArray(raw.tasks) || raw.tasks.length === 0) {
    errors.push("tasks must contain at least one task.");
  } else {
    for (let i = 0; i < raw.tasks.length; i += 1) {
      const t = raw.tasks[i];
      if (!isRecord(t)) {
        errors.push(`tasks[${i}] must be an object.`);
        continue;
      }
      const id = asNonEmptyString(t.id);
      const title = asNonEmptyString(t.title);
      const description = asNonEmptyString(t.description);
      const assigneeRoleId = asNonEmptyString(t.assigneeRoleId);
      const mode = asNonEmptyString(t.mode);
      const dependsOn = t.dependsOn === undefined ? [] : asStringArray(t.dependsOn);
      const fileScopes = t.fileScopes === undefined ? [] : asStringArray(t.fileScopes);
      const sharedMaterials =
        t.sharedMaterials === undefined ? [] : asStringArray(t.sharedMaterials);

      if (!id) errors.push(`tasks[${i}].id is required.`);
      else if (taskIds.has(id)) errors.push(`Duplicate task id: ${id}`);
      else taskIds.add(id);

      if (!title) errors.push(`tasks[${i}].title is required.`);
      if (!description) errors.push(`tasks[${i}].description is required.`);
      if (!assigneeRoleId) {
        errors.push(`tasks[${i}].assigneeRoleId is required.`);
      } else {
        if (!availableRoleIds.has(assigneeRoleId)) {
          errors.push(`tasks[${i}].assigneeRoleId "${assigneeRoleId}" does not exist.`);
        } else if (unavailableRoleIds.has(assigneeRoleId)) {
          errors.push(`tasks[${i}].assigneeRoleId "${assigneeRoleId}" is currently unavailable.`);
        }
      }
      if (!mode || !VALID_TASK_MODES.has(mode)) {
        errors.push(`tasks[${i}].mode must be read | write | review | verify.`);
      }
      if (dependsOn === null) errors.push(`tasks[${i}].dependsOn must be string[].`);
      if (fileScopes === null) errors.push(`tasks[${i}].fileScopes must be string[].`);
      if (mode === "write" && fileScopes && fileScopes.length === 0) {
        errors.push(`Write task "${id ?? i}" must declare explicit fileScopes.`);
      }
      if (sharedMaterials === null) {
        errors.push(`tasks[${i}].sharedMaterials must be string[].`);
      }

      if (
        id &&
        title &&
        description &&
        assigneeRoleId &&
        mode &&
        VALID_TASK_MODES.has(mode) &&
        dependsOn !== null &&
        fileScopes !== null &&
        sharedMaterials !== null
      ) {
        tasks.push({
          id,
          title,
          description,
          assigneeRoleId,
          mode: mode as PlanTask["mode"],
          dependsOn,
          fileScopes,
          sharedMaterials,
        });
      }
    }
  }

  for (const task of tasks) {
    for (const dep of task.dependsOn) {
      if (dep === task.id) {
        errors.push(`Task "${task.id}" cannot depend on itself.`);
      } else if (!taskIds.has(dep)) {
        errors.push(`Task "${task.id}" depends on unknown task "${dep}".`);
      }
    }
  }

  if (tasks.length > 0 && errors.length === 0) {
    const dag = buildReachability(tasks);
    if (dag.hasCycle) {
      errors.push(`Task dependency graph contains a cycle: ${dag.cycleNodes.join(", ")}`);
    } else {
      // Enforce same-file serialization: overlapping write tasks must have an ancestor relationship.
      const writeTasks = tasks.filter((t) => t.mode === "write");
      for (let i = 0; i < writeTasks.length; i += 1) {
        for (let j = i + 1; j < writeTasks.length; j += 1) {
          const a = writeTasks[i]!;
          const b = writeTasks[j]!;
          const ordered =
            dag.ancestors.get(a.id)?.has(b.id) || dag.ancestors.get(b.id)?.has(a.id);
          if (ordered) continue;
          for (const sa of a.fileScopes) {
            for (const sb of b.fileScopes) {
              if (fileScopesOverlap(sa, sb)) {
                errors.push(
                  `Concurrent write conflict on overlapping scope ("${sa}" vs "${sb}") between tasks "${a.id}" and "${b.id}"; add dependsOn to serialize.`,
                );
              }
            }
          }
        }
      }
    }
  }

  const acceptanceCriteria: AcceptanceCriterion[] = [];
  if (!Array.isArray(raw.acceptanceCriteria) || raw.acceptanceCriteria.length === 0) {
    errors.push("acceptanceCriteria must contain at least one criterion.");
  } else {
    const seenCrit = new Set<string>();
    for (let i = 0; i < raw.acceptanceCriteria.length; i += 1) {
      const c = raw.acceptanceCriteria[i];
      if (!isRecord(c)) {
        errors.push(`acceptanceCriteria[${i}] must be an object.`);
        continue;
      }
      const id = asNonEmptyString(c.id);
      const description = asNonEmptyString(c.description);
      const level = asNonEmptyString(c.level);
      const verificationMethod = asNonEmptyString(c.verificationMethod);
      if (!id) errors.push(`acceptanceCriteria[${i}].id is required.`);
      else if (seenCrit.has(id)) errors.push(`Duplicate criterion id: ${id}`);
      else seenCrit.add(id);
      if (!description) errors.push(`acceptanceCriteria[${i}].description is required.`);
      if (!level || !VALID_EVIDENCE_LEVELS.has(level)) {
        errors.push(`acceptanceCriteria[${i}].level must be E1 | E2 | E3 | E4.`);
      }
      if (!verificationMethod) {
        errors.push(`acceptanceCriteria[${i}].verificationMethod is required.`);
      }
      if (id && description && level && VALID_EVIDENCE_LEVELS.has(level) && verificationMethod) {
        acceptanceCriteria.push({
          id,
          description,
          level: level as EvidenceLevel,
          required: c.required !== false,
          verificationMethod,
        });
      }
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      profile: profile as ExecutionProfile,
      summary: summary!,
      tasks,
      acceptanceCriteria,
      verificationPlan: verificationPlan!,
    },
  };
}

export type TaskResultSubmission = {
  taskId: string;
  attemptId: string;
  changedFiles: string[];
  summary: string;
  openRisks: string[];
};

/** Validate structured task completion submission from an executing team member. */
export function validateTaskResultSubmission(
  raw: unknown,
): ValidationResult<TaskResultSubmission> {
  const errors: string[] = [];
  if (!isRecord(raw)) {
    return { ok: false, errors: ["Payload must be a JSON object."] };
  }
  const taskId = asNonEmptyString(raw.taskId);
  const attemptId = asNonEmptyString(raw.attemptId);
  const summary = asNonEmptyString(raw.summary);
  const changedFiles = raw.changedFiles === undefined ? [] : asStringArray(raw.changedFiles);
  const openRisks = raw.openRisks === undefined ? [] : asStringArray(raw.openRisks);
  if (!taskId) errors.push("taskId is required.");
  if (!attemptId) errors.push("attemptId is required.");
  if (!summary) errors.push("summary is required.");
  if (changedFiles === null) errors.push("changedFiles must be string[].");
  if (openRisks === null) errors.push("openRisks must be string[].");
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      taskId: taskId!,
      attemptId: attemptId!,
      changedFiles: changedFiles!,
      summary: summary!,
      openRisks: openRisks!,
    },
  };
}

export type ReviewVerdictSubmission = {
  candidateDigest: string;
  passed: boolean;
  summary: string;
  findings: ReviewFinding[];
  specCoverage: Array<{ criterionId: string; covered: boolean; note: string }>;
};

/** Validate structured independent review verdict mapped to acceptance criteria. */
export function validateReviewVerdictSubmission(
  raw: unknown,
): ValidationResult<ReviewVerdictSubmission> {
  const errors: string[] = [];
  if (!isRecord(raw)) {
    return { ok: false, errors: ["Payload must be a JSON object."] };
  }
  const candidateDigest = asNonEmptyString(raw.candidateDigest);
  const summary = asNonEmptyString(raw.summary);
  if (!candidateDigest) errors.push("candidateDigest is required.");
  if (typeof raw.passed !== "boolean") errors.push("passed must be boolean.");
  if (!summary) errors.push("summary is required.");

  const findings: ReviewFinding[] = [];
  if (raw.findings !== undefined) {
    if (!Array.isArray(raw.findings)) {
      errors.push("findings must be an array.");
    } else {
      for (let i = 0; i < raw.findings.length; i += 1) {
        const f = raw.findings[i];
        if (!isRecord(f)) {
          errors.push(`findings[${i}] must be an object.`);
          continue;
        }
        const severity = asNonEmptyString(f.severity);
        const message = asNonEmptyString(f.message);
        if (!severity || !VALID_FINDING_SEVERITIES.has(severity)) {
          errors.push(`findings[${i}].severity invalid.`);
        }
        if (!message) errors.push(`findings[${i}].message is required.`);
        if (severity && VALID_FINDING_SEVERITIES.has(severity) && message) {
          findings.push({
            severity: severity as ReviewFinding["severity"],
            message,
            file: typeof f.file === "string" && f.file.trim() ? f.file.trim() : undefined,
            line: typeof f.line === "number" && Number.isInteger(f.line) ? f.line : undefined,
            criterionId:
              typeof f.criterionId === "string" && f.criterionId.trim()
                ? f.criterionId.trim()
                : undefined,
          });
        }
      }
    }
  }

  const specCoverage: Array<{ criterionId: string; covered: boolean; note: string }> = [];
  if (!Array.isArray(raw.specCoverage)) {
    errors.push("specCoverage must be an array.");
  } else {
    for (let i = 0; i < raw.specCoverage.length; i += 1) {
      const s = raw.specCoverage[i];
      if (!isRecord(s)) {
        errors.push(`specCoverage[${i}] must be an object.`);
        continue;
      }
      const criterionId = asNonEmptyString(s.criterionId);
      const note = asNonEmptyString(s.note);
      if (!criterionId || typeof s.covered !== "boolean" || !note) {
        errors.push(`specCoverage[${i}] requires criterionId, covered (boolean), and note.`);
        continue;
      }
      specCoverage.push({ criterionId, covered: s.covered, note });
    }
  }

  if (raw.passed === true && findings.some((f) => f.severity === "blocker")) {
    errors.push("Review verdict cannot mark passed=true while blocker findings exist.");
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      candidateDigest: candidateDigest!,
      passed: raw.passed as boolean,
      summary: summary!,
      findings,
      specCoverage,
    },
  };
}

export type EscalationSubmission = {
  actionKind: ApprovalActionKind;
  targetPaths: string[];
  command?: string;
  reason: string;
};

/** Validate structured permission or blocker escalation request. */
export function validateEscalationSubmission(
  raw: unknown,
): ValidationResult<EscalationSubmission> {
  const errors: string[] = [];
  if (!isRecord(raw)) {
    return { ok: false, errors: ["Payload must be a JSON object."] };
  }
  const actionKind = asNonEmptyString(raw.actionKind);
  const reason = asNonEmptyString(raw.reason);
  const targetPaths = raw.targetPaths === undefined ? [] : asStringArray(raw.targetPaths);
  if (!actionKind || !VALID_APPROVAL_ACTIONS.has(actionKind)) {
    errors.push("actionKind must be a valid ApprovalActionKind.");
  }
  if (!reason) errors.push("reason is required.");
  if (targetPaths === null) errors.push("targetPaths must be string[].");
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      actionKind: actionKind as ApprovalActionKind,
      targetPaths: targetPaths!,
      command: typeof raw.command === "string" && raw.command.trim() ? raw.command.trim() : undefined,
      reason: reason!,
    },
  };
}

export type MemoryProposalInput = {
  tier: MemoryTier;
  scope: string;
  roleId?: string;
  title: string;
  content: string;
  tags: string[];
  supersedesId?: string;
};

/** Validate structured memory sedimentation proposal curated by the Lead Agent. */
export function validateMemoryProposal(raw: unknown): ValidationResult<MemoryProposalInput> {
  const errors: string[] = [];
  if (!isRecord(raw)) {
    return { ok: false, errors: ["Memory proposal must be a JSON object."] };
  }
  const tier = asNonEmptyString(raw.tier);
  const scope = asNonEmptyString(raw.scope);
  const title = asNonEmptyString(raw.title);
  const content = asNonEmptyString(raw.content);
  const tags = raw.tags === undefined ? [] : asStringArray(raw.tags);
  if (!tier || !VALID_MEMORY_TIERS.has(tier)) {
    errors.push("tier must be personal | project | role.");
  }
  if (!scope) errors.push("scope is required.");
  if (!title) errors.push("title is required.");
  if (!content) errors.push("content is required.");
  if (tags === null) errors.push("tags must be string[].");
  const roleId = typeof raw.roleId === "string" && raw.roleId.trim() ? raw.roleId.trim() : undefined;
  if (tier === "role" && !roleId) {
    errors.push("roleId is required when tier is 'role'.");
  }
  const supersedesId =
    typeof raw.supersedesId === "string" && raw.supersedesId.trim()
      ? raw.supersedesId.trim()
      : undefined;
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      tier: tier as MemoryTier,
      scope: scope!,
      roleId,
      title: title!,
      content: content!,
      tags: tags!,
      supersedesId,
    },
  };
}
