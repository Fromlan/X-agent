/**
 * Windows short-path, same-drive workspace root resolver (P0-07).
 * Avoids Windows 260-char MAX_PATH failures and enables fast same-volume hardlinks.
 */
import { createHash } from "node:crypto";
import { accessSync, constants, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, parse, resolve } from "node:path";

/** Compute a short deterministic 8-char hash for directory naming. */
export function shortHash(input: string): string {
  return createHash("sha256").update(input.toLowerCase()).digest("hex").slice(0, 8);
}

/**
 * Pick the shortest writable workspace root on the same drive as `formalProjectPath`
 * (e.g. `D:\.xagent-ws` on Windows), falling back to a short override or OS temp dir.
 */
export function resolveShortWorkspaceRoot(
  formalProjectPath: string,
  customRoot?: string,
): string {
  if (customRoot && customRoot.trim()) {
    const abs = resolve(customRoot.trim());
    mkdirSync(abs, { recursive: true });
    return abs;
  }

  const absProject = resolve(formalProjectPath);
  const absTmp = resolve(tmpdir()).toLowerCase();
  const isInsideTmp = absProject.toLowerCase().startsWith(absTmp);
  if (process.platform === "win32" && !isInsideTmp) {
    const root = parse(absProject).root; // e.g. "D:\\"
    if (root && /^[a-zA-Z]:\\$/.test(root)) {
      const sameDriveShort = join(root, ".xagent-ws");
      try {
        mkdirSync(sameDriveShort, { recursive: true });
        accessSync(sameDriveShort, constants.W_OK);
        return sameDriveShort;
      } catch {
        // Drive root not writable (e.g. C:\ under restricted UAC); fall back below.
      }
    }
  }

  const fallback = join(tmpdir(), "xa2-ws");
  mkdirSync(fallback, { recursive: true });
  return fallback;
}

/** Build a short candidate directory path for a requirement (guaranteed compact path length). */
export function buildCandidatePath(
  formalProjectPath: string,
  requirementId: string,
  customRoot?: string,
): string {
  const root = resolveShortWorkspaceRoot(formalProjectPath, customRoot);
  const projKey = shortHash(resolve(formalProjectPath));
  const reqKey = shortHash(requirementId);
  return join(root, projKey, `c-${reqKey}`);
}

/** Build a short per-writer Task Sandbox path for concurrent write tasks. */
export function buildSandboxPath(
  formalProjectPath: string,
  requirementId: string,
  taskId: string,
  attemptId: string,
  customRoot?: string,
): string {
  const root = resolveShortWorkspaceRoot(formalProjectPath, customRoot);
  const projKey = shortHash(resolve(formalProjectPath));
  const key = shortHash(`${requirementId}:${taskId}:${attemptId}`);
  return join(root, projKey, `s-${key}`);
}
