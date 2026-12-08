/**
 * Workspace manager for candidate directories and per-writer Task Sandboxes (P1/P2).
 * Handles:
 *   - Compact same-drive short paths (avoiding Windows MAX_PATH)
 *   - Git worktree or controlled copy creation with sensitive credential exclusion
 *   - Read-only `.godot/imported/` cache warm-up (NEVER copying `uid_cache.bin`)
 *   - Deterministic content digest calculation for stale-evidence invalidation
 *   - Post-execution diff inspection, out-of-scope write blocking, and serial merge into candidate
 *   - Cross-tool redacted handoff package generation
 */
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import type {
  AgentToolId,
  CandidateWorkspaceRecord,
  ExecutionAttempt,
  HandoffPackage,
  TaskSandboxRecord,
} from "../../shared/orchestration";
import { fileScopesOverlap, normalizeScopePath } from "../../shared/orchestration";
import { execWindowsSafe, redactSensitiveText } from "../connectors/windows-process";
import { EPHEMERAL_VERIFICATION_BLACKLIST } from "../verification/godot-save-isolation";
import { buildCandidatePath, buildSandboxPath } from "./short-path";

/** Directories never copied or digested across candidate workspaces. */
export const WORKSPACE_EXCLUDED_DIRS: ReadonlySet<string> = new Set([
  ".git",
  ".godot",
  "node_modules",
  "dist",
  "build",
  "out",
  "release",
  ".x-agent",
  "__pycache__",
  ".venv",
]);

/** Patterns matching credential / signing files excluded by default from external agent workspaces. */
const SENSITIVE_FILE_PATTERNS: readonly RegExp[] = [
  /^\.env(?:\..+)?$/i,
  /^export_presets\.cfg$/i,
  /\.(?:keystore|jks|p12|pfx|pem|key)$/i,
  /^id_(?:rsa|ed25519)(?:\.pub)?$/i,
  /secrets?\.(?:json|ya?ml|toml|cfg)$/i,
];

/** Check if a relative file path is considered a sensitive credential file. */
export function isSensitiveProjectFile(relPath: string): boolean {
  const base = relPath.replace(/\\/g, "/").split("/").pop() ?? relPath;
  return SENSITIVE_FILE_PATTERNS.some((re) => re.test(base));
}

/** Check if a directory is inside a Git working tree. */
export async function detectGitRepo(projectPath: string): Promise<{
  isGit: boolean;
  headRef?: string;
}> {
  try {
    const { stdout } = await execWindowsSafe("git", ["rev-parse", "--is-inside-work-tree"], {
      cwd: projectPath,
      timeoutMs: 4000,
    });
    if (stdout.trim() !== "true") return { isGit: false };
    const head = await execWindowsSafe("git", ["rev-parse", "HEAD"], {
      cwd: projectPath,
      timeoutMs: 4000,
    });
    return { isGit: true, headRef: head.stdout.trim() };
  } catch {
    return { isGit: false };
  }
}

/** Collect all tracked/content project files (relative POSIX paths) excluding build/cache/ephemeral files. */
export function listWorkspaceFiles(
  rootDir: string,
  options: { includeSensitive?: boolean } = {},
): { files: string[]; excludedSensitive: string[] } {
  const absRoot = resolve(rootDir);
  const files: string[] = [];
  const excludedSensitive: string[] = [];

  const walk = (dir: string) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.isDirectory()) {
        if (WORKSPACE_EXCLUDED_DIRS.has(ent.name)) continue;
        walk(join(dir, ent.name));
      } else if (ent.isFile()) {
        const rel = relative(absRoot, join(dir, ent.name)).replace(/\\/g, "/");
        if (EPHEMERAL_VERIFICATION_BLACKLIST.has(rel)) continue;
        if (!options.includeSensitive && isSensitiveProjectFile(rel)) {
          excludedSensitive.push(rel);
          continue;
        }
        files.push(rel);
      }
    }
  };

  walk(absRoot);
  files.sort();
  excludedSensitive.sort();
  return { files, excludedSensitive };
}

/** Compute a deterministic SHA-256 fingerprint of all workspace content files. */
export function computeDirectoryDigest(
  rootDir: string,
  options: { includeSensitive?: boolean } = {},
): string {
  const absRoot = resolve(rootDir);
  const { files } = listWorkspaceFiles(absRoot, options);
  const hash = createHash("sha256");
  for (const rel of files) {
    const abs = join(absRoot, rel);
    hash.update(rel.toLowerCase());
    hash.update("\0");
    try {
      const buf = readFileSync(abs);
      hash.update(buf);
    } catch {
      hash.update("<unreadable>");
    }
    hash.update("\n");
  }
  return hash.digest("hex");
}

/** Copy directory files using copyFileSync (optionally hardlinking immutable binary assets when requested). */
function copyFilesTree(
  srcRoot: string,
  dstRoot: string,
  relFiles: readonly string[],
  preferHardlinkForLargeBinary = false,
): void {
  const BINARY_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".glb", ".gltf", ".wav", ".ogg", ".mp3", ".mp4", ".ttf", ".otf"]);
  mkdirSync(dstRoot, { recursive: true });
  for (const rel of relFiles) {
    const src = join(srcRoot, rel);
    const dst = join(dstRoot, rel);
    mkdirSync(dirname(dst), { recursive: true });
    const ext = extname(rel).toLowerCase();
    if (preferHardlinkForLargeBinary && BINARY_EXTS.has(ext)) {
      try {
        const st = statSync(src);
        if (st.size >= 512 * 1024) {
          if (existsSync(dst)) rmSync(dst, { force: true });
          linkSync(src, dst);
          continue;
        }
      } catch {
        // Cross-drive or permission fallback -> normal copy
      }
    }
    copyFileSync(src, dst);
  }
}

/**
 * Copy `.godot/imported/` read-only cache from formal project into candidate directory
 * for fast startup on large Godot projects, strictly skipping `uid_cache.bin`.
 */
function warmupGodotImportedCache(formalDir: string, candidateDir: string): boolean {
  const srcImported = join(formalDir, ".godot", "imported");
  if (!existsSync(srcImported)) return false;

  const dstImported = join(candidateDir, ".godot", "imported");
  mkdirSync(dstImported, { recursive: true });
  let copiedAny = false;
  const walk = (src: string, dst: string) => {
    let entries;
    try {
      entries = readdirSync(src, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name.toLowerCase() === "uid_cache.bin") continue;
      const s = join(src, ent.name);
      const d = join(dst, ent.name);
      if (ent.isDirectory()) {
        mkdirSync(d, { recursive: true });
        walk(s, d);
      } else if (ent.isFile()) {
        copyFileSync(s, d);
        copiedAny = true;
      }
    }
  };
  walk(srcImported, dstImported);
  return copiedAny;
}

export type WorkspaceDiff = {
  added: string[];
  modified: string[];
  deleted: string[];
  allChanged: string[];
};

/** Compute exact added / modified / deleted relative paths between two directory snapshots. */
export function computeDirectoryDiff(
  baseDir: string,
  targetDir: string,
  options: { includeSensitive?: boolean } = {},
): WorkspaceDiff {
  const baseList = new Set(listWorkspaceFiles(baseDir, options).files);
  const targetList = new Set(listWorkspaceFiles(targetDir, options).files);

  const added: string[] = [];
  const modified: string[] = [];
  const deleted: string[] = [];

  for (const f of targetList) {
    if (!baseList.has(f)) {
      added.push(f);
    } else {
      const a = readFileSync(join(baseDir, f));
      const b = readFileSync(join(targetDir, f));
      if (!a.equals(b)) modified.push(f);
    }
  }
  for (const f of baseList) {
    if (!targetList.has(f)) deleted.push(f);
  }

  added.sort();
  modified.sort();
  deleted.sort();
  return {
    added,
    modified,
    deleted,
    allChanged: [...added, ...modified, ...deleted].sort(),
  };
}

/** Check whether every changed path falls within the declared task `fileScopes`. */
export function findOutOfScopePaths(
  changedFiles: readonly string[],
  declaredScopes: readonly string[],
): string[] {
  if (declaredScopes.length === 0) return [...changedFiles];
  const out: string[] = [];
  for (const file of changedFiles) {
    const norm = normalizeScopePath(file);
    const allowed = declaredScopes.some((scope) => fileScopesOverlap(norm, scope));
    if (!allowed) out.push(file);
  }
  return out;
}

export class WorkspaceManager {
  constructor(private readonly customWorkspaceRoot?: string) {}

  /**
   * Create the primary isolated candidate workspace for a requirement.
   * Excludes sensitive credential files by default and warms `.godot/imported/`.
   */
  async createCandidateWorkspace(
    formalProjectPath: string,
    requirementId: string,
    options: { allowSensitiveFiles?: boolean } = {},
  ): Promise<CandidateWorkspaceRecord> {
    const absFormal = resolve(formalProjectPath);
    const candidatePath = buildCandidatePath(absFormal, requirementId, this.customWorkspaceRoot);

    if (existsSync(candidatePath)) {
      rmSync(candidatePath, { recursive: true, force: true });
    }
    mkdirSync(dirname(candidatePath), { recursive: true });

    const gitInfo = await detectGitRepo(absFormal);
    const { files, excludedSensitive } = listWorkspaceFiles(absFormal, {
      includeSensitive: options.allowSensitiveFiles,
    });

    // Always produce a self-contained controlled directory (or detached git worktree)
    // that mirrors the current working tree while excluding sensitive files.
    let kind: CandidateWorkspaceRecord["kind"] = "controlled-copy";
    if (gitInfo.isGit && gitInfo.headRef) {
      try {
        await execWindowsSafe(
          "git",
          ["worktree", "add", "--detach", candidatePath, gitInfo.headRef],
          { cwd: absFormal, timeoutMs: 15_000 },
        );
        kind = "git-worktree";
        // Overlay current dirty non-sensitive files from formal tree so candidate reflects exact baseline.
        copyFilesTree(absFormal, candidatePath, files, false);
        // Strip sensitive files if any were tracked in HEAD.
        if (!options.allowSensitiveFiles) {
          for (const s of excludedSensitive) {
            const p = join(candidatePath, s);
            if (existsSync(p)) rmSync(p, { force: true });
          }
        }
      } catch {
        // Fallback cleanly to controlled copy if git worktree fails (e.g. locked or bare edge case)
        if (existsSync(candidatePath)) rmSync(candidatePath, { recursive: true, force: true });
        copyFilesTree(absFormal, candidatePath, files, true);
        kind = "controlled-copy";
      }
    } else {
      copyFilesTree(absFormal, candidatePath, files, true);
    }

    const warmedGodotImported = warmupGodotImportedCache(absFormal, candidatePath);
    const baseFingerprint = computeDirectoryDigest(absFormal, {
      includeSensitive: options.allowSensitiveFiles,
    });
    const candidateDigest = computeDirectoryDigest(candidatePath, {
      includeSensitive: options.allowSensitiveFiles,
    });
    const now = new Date().toISOString();

    return {
      requirementId,
      formalProjectPath: absFormal,
      candidatePath,
      kind,
      baseRef: gitInfo.headRef,
      baseFingerprint,
      candidateDigest,
      warmedGodotImported,
      excludedSensitiveFiles: excludedSensitive,
      createdAt: now,
      updatedAt: now,
    };
  }

  /**
   * Create an isolated Task Sandbox for a concurrent write task so two unrestricted
   * external CLI agents NEVER write to the same directory simultaneously.
   */
  createTaskSandbox(
    candidate: CandidateWorkspaceRecord,
    taskId: string,
    attemptId: string,
  ): TaskSandboxRecord {
    const sandboxPath = buildSandboxPath(
      candidate.formalProjectPath,
      candidate.requirementId,
      taskId,
      attemptId,
      this.customWorkspaceRoot,
    );
    if (existsSync(sandboxPath)) {
      rmSync(sandboxPath, { recursive: true, force: true });
    }
    const { files } = listWorkspaceFiles(candidate.candidatePath);
    copyFilesTree(candidate.candidatePath, sandboxPath, files, false);
    const baseDigest = computeDirectoryDigest(candidate.candidatePath);

    return {
      sandboxId: `sb-${taskId}-${attemptId}`,
      requirementId: candidate.requirementId,
      taskId,
      attemptId,
      sandboxPath,
      kind: "controlled-copy",
      baseDigest,
      mergedIntoCandidate: false,
      createdAt: new Date().toISOString(),
    };
  }

  /**
   * Inspect a finished Task Sandbox against the candidate workspace, validate fileScopes,
   * and merge allowed edits serially into the requirement's primary candidate directory.
   */
  mergeSandboxIntoCandidate(
    candidate: CandidateWorkspaceRecord,
    sandbox: TaskSandboxRecord,
    declaredFileScopes: readonly string[],
  ): {
    ok: boolean;
    diff: WorkspaceDiff;
    outOfScopeFiles: string[];
    newCandidateDigest: string;
    error?: string;
  } {
    const diff = computeDirectoryDiff(candidate.candidatePath, sandbox.sandboxPath);
    const outOfScopeFiles = findOutOfScopePaths(diff.allChanged, declaredFileScopes);
    if (outOfScopeFiles.length > 0) {
      return {
        ok: false,
        diff,
        outOfScopeFiles,
        newCandidateDigest: candidate.candidateDigest,
        error: `Out-of-scope modifications detected: ${outOfScopeFiles.join(", ")}`,
      };
    }

    // Apply validated changes atomically path-by-path into candidate directory
    for (const rel of [...diff.added, ...diff.modified]) {
      const src = join(sandbox.sandboxPath, rel);
      const dst = join(candidate.candidatePath, rel);
      mkdirSync(dirname(dst), { recursive: true });
      copyFileSync(src, dst);
    }
    for (const rel of diff.deleted) {
      const dst = join(candidate.candidatePath, rel);
      if (existsSync(dst)) rmSync(dst, { force: true });
    }

    const newCandidateDigest = computeDirectoryDigest(candidate.candidatePath);
    return {
      ok: true,
      diff,
      outOfScopeFiles: [],
      newCandidateDigest,
    };
  }

  /** Clean up a Git worktree or controlled directory safely. */
  async removeWorkspace(formalProjectPath: string, workspacePath: string, kind: "git-worktree" | "controlled-copy"): Promise<void> {
    if (kind === "git-worktree") {
      try {
        await execWindowsSafe("git", ["worktree", "remove", "--force", workspacePath], {
          cwd: formalProjectPath,
          timeoutMs: 8000,
        });
      } catch {
        // fallback to rmSync
      }
    }
    if (existsSync(workspacePath)) {
      try {
        rmSync(workspacePath, { recursive: true, force: true });
      } catch {
        // ignore Windows handle release race
      }
    }
  }
}

/**
 * Build a sanitized cross-tool handoff package (X-agent 2.0 §4).
 * Strips credentials, raw thinking traces, and unrelated attachments.
 */
export function buildCrossToolHandoffPackage(input: {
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
  failedAttempts: ExecutionAttempt[];
  requiredEvidence: string[];
  nextStep: string;
}): HandoffPackage {
  return {
    fromRoleId: input.fromRoleId,
    fromToolId: input.fromToolId,
    toRoleId: input.toRoleId,
    toToolId: input.toToolId,
    requirementId: input.requirementId,
    planVersion: input.planVersion,
    goal: redactSensitiveText(input.goal),
    constraints: input.constraints.map(redactSensitiveText),
    confirmedDecisions: input.confirmedDecisions.map(redactSensitiveText),
    diffSummary: redactSensitiveText(input.diffSummary),
    failedAttempts: input.failedAttempts.map((a) => ({
      attemptId: a.attemptId,
      errorFingerprint: a.errorFingerprint,
      summary: redactSensitiveText(a.error ?? a.summary ?? a.status),
    })),
    requiredEvidence: input.requiredEvidence,
    nextStep: redactSensitiveText(input.nextStep),
    redactedFields: ["credentials", "raw_thinking_traces", "unrelated_attachments"],
    generatedAt: new Date().toISOString(),
  };
}
