/**
 * Godot-safe three-way merge guard, hardened pre-delivery checkpoint, atomic apply,
 * and post-edit-preserving one-click restore (X-agent 2.0 §5).
 * Key invariants:
 *   - Never silently text-merges `.tscn`, `.tres`, `.import`, `.uid`, `project.godot`, or binaries.
 *   - Refuses delivery if checkpoint creation fails or formal project changed mid-flight.
 *   - Filters all ephemeral verification harness files (`override.cfg`, `.xagent_verify_*`).
 *   - Restores rollback safely while preserving manual edits made by the user after delivery.
 */
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import type {
  CandidateWorkspaceRecord,
  DeliveryRecord,
  MergeConflictItem,
} from "../../shared/orchestration";
import { execWindowsSafe } from "../connectors/windows-process";
import { getXAgent2DataRoot } from "../orchestration/store";
import { EPHEMERAL_VERIFICATION_BLACKLIST } from "../verification/godot-save-isolation";
import {
  computeDirectoryDiff,
  computeDirectoryDigest,
  listWorkspaceFiles,
} from "./workspace-manager";

const GODOT_SEMANTIC_EXTS = new Set([".tscn", ".tres", ".import", ".uid"]);
const BINARY_ASSET_EXTS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".bmp",
  ".tga",
  ".glb",
  ".gltf",
  ".fbx",
  ".obj",
  ".wav",
  ".ogg",
  ".mp3",
  ".mp4",
  ".avi",
  ".ttf",
  ".otf",
  ".res",
  ".scn",
  ".bin",
  ".exe",
  ".dll",
  ".pck",
]);

/** Classify a relative path for Godot-safe merge policy. */
export function classifyMergeCategory(relPath: string): MergeConflictItem["category"] {
  const lower = relPath.replace(/\\/g, "/").toLowerCase();
  const base = lower.split("/").pop() ?? lower;
  if (base === "project.godot") return "godot_semantic";
  const ext = extname(lower);
  if (GODOT_SEMANTIC_EXTS.has(ext)) return "godot_semantic";
  if (BINARY_ASSET_EXTS.has(ext)) return "binary";
  return "code";
}

function sha256File(filePath: string): string | null {
  if (!existsSync(filePath)) return null;
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

export type ThreeWayMergePlanResult = {
  ok: boolean;
  needsReverification: boolean;
  mergedDir?: string;
  autoMergedPaths: string[];
  conflicts: MergeConflictItem[];
};

/**
 * Inspect baseline vs formal project vs candidate workspace.
 * Auto-merges only safe code/text files in an isolated staging dir;
 * blocks silent merging on `.tscn` / `.tres` / `.import` / `.uid` / `project.godot` / binaries.
 */
export async function prepareGodotSafeThreeWayMerge(input: {
  baseDir: string;
  formalDir: string;
  candidateDir: string;
  stagingDir: string;
}): Promise<ThreeWayMergePlanResult> {
  const { baseDir, formalDir, candidateDir, stagingDir } = input;
  const formalDiff = computeDirectoryDiff(baseDir, formalDir);
  const candDiff = computeDirectoryDiff(baseDir, candidateDir);

  const formalTouched = new Set(formalDiff.allChanged);
  const overlap = candDiff.allChanged.filter((p) => formalTouched.has(p));

  if (overlap.length === 0) {
    return {
      ok: true,
      needsReverification: false,
      autoMergedPaths: [],
      conflicts: [],
    };
  }

  // Prepare isolated staging dir seeded from candidate
  if (existsSync(stagingDir)) rmSync(stagingDir, { recursive: true, force: true });
  mkdirSync(stagingDir, { recursive: true });
  const { files: formalFiles } = listWorkspaceFiles(formalDir);
  for (const rel of formalFiles) {
    const dst = join(stagingDir, rel);
    mkdirSync(dirname(dst), { recursive: true });
    copyFileSync(join(formalDir, rel), dst);
  }
  // Apply non-overlapping candidate edits into staging
  for (const rel of [...candDiff.added, ...candDiff.modified]) {
    if (formalTouched.has(rel)) continue;
    const dst = join(stagingDir, rel);
    mkdirSync(dirname(dst), { recursive: true });
    copyFileSync(join(candidateDir, rel), dst);
  }
  for (const rel of candDiff.deleted) {
    if (formalTouched.has(rel)) continue;
    const dst = join(stagingDir, rel);
    if (existsSync(dst)) rmSync(dst, { force: true });
  }

  const autoMergedPaths: string[] = [];
  const conflicts: MergeConflictItem[] = [];

  for (const rel of overlap) {
    const category = classifyMergeCategory(rel);
    const baseFile = join(baseDir, rel);
    const formalFile = join(formalDir, rel);
    const candFile = join(candidateDir, rel);

    // Identical content in formal and candidate is not a conflict
    if (sha256File(formalFile) === sha256File(candFile)) {
      continue;
    }

    if (category !== "code") {
      conflicts.push({
        path: rel,
        category,
        reason:
          category === "godot_semantic"
            ? `Godot 语义文件 (${rel}) 双方同时修改，禁止静默自动文本三方合并，请人工裁决或专项合并并清 uid_cache.bin 复测。`
            : `二进制资产 (${rel}) 双方同时修改，无法自动文本合并，请人工选边。`,
        resolution: "pending",
      });
      continue;
    }

    if (!existsSync(baseFile) || !existsSync(formalFile) || !existsSync(candFile)) {
      conflicts.push({
        path: rel,
        category: "code",
        reason: `文件 (${rel}) 存在新增/删除并发冲突，需人工处理。`,
        resolution: "pending",
      });
      continue;
    }

    // Attempt isolated `git merge-file` on code file
    const mergedTarget = join(stagingDir, rel);
    mkdirSync(dirname(mergedTarget), { recursive: true });
    copyFileSync(formalFile, mergedTarget);
    try {
      await execWindowsSafe(
        "git",
        ["merge-file", "-L", "formal", "-L", "base", "-L", "candidate", mergedTarget, baseFile, candFile],
        { timeoutMs: 8000 },
      );
      autoMergedPaths.push(rel);
    } catch {
      conflicts.push({
        path: rel,
        category: "code",
        reason: `代码文件 (${rel}) 三方合并出现行级冲突，需人工解决后重新独立审查与验证。`,
        resolution: "pending",
      });
    }
  }

  return {
    ok: conflicts.length === 0,
    needsReverification: true,
    mergedDir: stagingDir,
    autoMergedPaths,
    conflicts,
  };
}

type CheckpointManifest = {
  checkpointId: string;
  requirementId: string;
  deliveryVersion: number;
  formalProjectPath: string;
  createdAt: string;
  entries: Array<{
    relPath: string;
    action: "added" | "modified" | "deleted";
    existedBefore: boolean;
    beforeBackupFile?: string;
    deliveredHash?: string;
  }>;
};

/**
 * Create a content-addressed pre-delivery checkpoint on disk for one-click restore.
 * Handles arbitrary binary assets safely without bloating Git packs.
 */
export function createDeliveryCheckpoint(input: {
  requirementId: string;
  deliveryVersion: number;
  formalProjectPath: string;
  candidateDir: string;
  checkpointRoot?: string;
}): {
  ok: boolean;
  checkpointId: string;
  manifestPath?: string;
  appliedFiles?: { added: string[]; modified: string[]; deleted: string[] };
  error?: string;
} {
  const checkpointId = `ckpt-${input.requirementId}-v${input.deliveryVersion}-${Date.now()}`;
  const root =
    input.checkpointRoot ?? join(getXAgent2DataRoot(), "delivery-checkpoints");
  const ckptDir = join(root, checkpointId);
  const blobsDir = join(ckptDir, "before");

  try {
    mkdirSync(blobsDir, { recursive: true });
    const diff = computeDirectoryDiff(input.formalProjectPath, input.candidateDir);
    const filterValid = (list: string[]) =>
      list.filter((p) => !EPHEMERAL_VERIFICATION_BLACKLIST.has(p));
    const added = filterValid(diff.added);
    const modified = filterValid(diff.modified);
    const deleted = filterValid(diff.deleted);

    const manifest: CheckpointManifest = {
      checkpointId,
      requirementId: input.requirementId,
      deliveryVersion: input.deliveryVersion,
      formalProjectPath: resolve(input.formalProjectPath),
      createdAt: new Date().toISOString(),
      entries: [],
    };

    const record = (relPath: string, action: "added" | "modified" | "deleted") => {
      const formalFile = join(input.formalProjectPath, relPath);
      const candFile = join(input.candidateDir, relPath);
      const existedBefore = existsSync(formalFile);
      let beforeBackupFile: string | undefined;
      if (existedBefore) {
        const safeBlob = createHash("sha256").update(relPath).digest("hex");
        beforeBackupFile = join(blobsDir, safeBlob);
        copyFileSync(formalFile, beforeBackupFile);
      }
      manifest.entries.push({
        relPath,
        action,
        existedBefore,
        beforeBackupFile,
        deliveredHash: action === "deleted" ? undefined : (sha256File(candFile) ?? undefined),
      });
    };

    for (const f of added) record(f, "added");
    for (const f of modified) record(f, "modified");
    for (const f of deleted) record(f, "deleted");

    const manifestPath = join(ckptDir, "manifest.json");
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf8");
    return {
      ok: true,
      checkpointId,
      manifestPath,
      appliedFiles: { added, modified, deleted },
    };
  } catch (err) {
    return {
      ok: false,
      checkpointId,
      error: `创建恢复检查点失败：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/**
 * Atomically apply verified candidate diff to formal project after checkpoint creation
 * and final fingerprint check. Rolls back every touched path if any write fails.
 */
export function applyVerifiedDelivery(input: {
  candidate: CandidateWorkspaceRecord;
  expectedFormalFingerprint: string;
  checkpointId: string;
  checkpointRoot?: string;
  hasUnsavedFormalEditorScenes?: boolean;
}): {
  ok: boolean;
  appliedFiles?: { added: string[]; modified: string[]; deleted: string[] };
  formalChangedDuringApply?: boolean;
  error?: string;
} {
  if (input.hasUnsavedFormalEditorScenes) {
    return {
      ok: false,
      error: "正式工程的 Godot 编辑器存在未保存场景，请先保存或关闭后再自动交付，防止内存覆写磁盘。",
    };
  }

  const root =
    input.checkpointRoot ?? join(getXAgent2DataRoot(), "delivery-checkpoints");
  const manifestPath = join(root, input.checkpointId, "manifest.json");
  if (!existsSync(manifestPath)) {
    return { ok: false, error: `恢复检查点不存在 (${input.checkpointId})，禁止交付。` };
  }

  const currentFormalFp = computeDirectoryDigest(input.candidate.formalProjectPath);
  if (currentFormalFp !== input.expectedFormalFingerprint) {
    return {
      ok: false,
      formalChangedDuringApply: true,
      error: "应用前二次校验发现正式工程已被并发修改，已停止应用，请重新合并并复测。",
    };
  }

  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as CheckpointManifest;
  const touched: CheckpointManifest["entries"] = [];

  try {
    for (const entry of manifest.entries) {
      const formalFile = join(manifest.formalProjectPath, entry.relPath);
      const candFile = join(input.candidate.candidatePath, entry.relPath);
      touched.push(entry);
      if (entry.action === "deleted") {
        if (existsSync(formalFile)) rmSync(formalFile, { force: true });
      } else {
        mkdirSync(dirname(formalFile), { recursive: true });
        copyFileSync(candFile, formalFile);
      }
    }
    return {
      ok: true,
      appliedFiles: {
        added: manifest.entries.filter((e) => e.action === "added").map((e) => e.relPath),
        modified: manifest.entries.filter((e) => e.action === "modified").map((e) => e.relPath),
        deleted: manifest.entries.filter((e) => e.action === "deleted").map((e) => e.relPath),
      },
    };
  } catch (err) {
    // Rollback every touched file immediately from checkpoint
    for (const entry of touched.reverse()) {
      const formalFile = join(manifest.formalProjectPath, entry.relPath);
      try {
        if (entry.existedBefore && entry.beforeBackupFile && existsSync(entry.beforeBackupFile)) {
          mkdirSync(dirname(formalFile), { recursive: true });
          copyFileSync(entry.beforeBackupFile, formalFile);
        } else if (!entry.existedBefore && existsSync(formalFile)) {
          rmSync(formalFile, { force: true });
        }
      } catch {
        // best-effort rollback
      }
    }
    return {
      ok: false,
      error: `应用交付时写入失败（已自动回滚已触碰路径）：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/**
 * One-click restore of a delivered version while protecting user's subsequent manual edits.
 */
export function restoreDeliveryCheckpoint(input: {
  delivery: DeliveryRecord;
  checkpointRoot?: string;
}): {
  ok: boolean;
  restored: string[];
  deleted: string[];
  preservedUserEdits: string[];
  warnings: string[];
  error?: string;
} {
  const root =
    input.checkpointRoot ?? join(getXAgent2DataRoot(), "delivery-checkpoints");
  const manifestPath = join(root, input.delivery.checkpointId, "manifest.json");
  if (!existsSync(manifestPath)) {
    return {
      ok: false,
      restored: [],
      deleted: [],
      preservedUserEdits: [],
      warnings: [],
      error: `未找到检查点清单：${input.delivery.checkpointId}`,
    };
  }

  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as CheckpointManifest;
  const restored: string[] = [];
  const deleted: string[] = [];
  const preservedUserEdits: string[] = [];
  const warnings: string[] = [
    "磁盘恢复已执行；注意磁盘回滚无法承诺撤回 Godot 编辑器内存状态、运行存档或外部副作用。",
  ];

  for (const entry of manifest.entries) {
    const formalFile = join(manifest.formalProjectPath, entry.relPath);
    const liveHash = sha256File(formalFile);

    // Protect manual edits made by the user AFTER delivery!
    if (entry.action !== "deleted" && entry.deliveredHash && liveHash && liveHash !== entry.deliveredHash) {
      preservedUserEdits.push(entry.relPath);
      warnings.push(`检测到交付后人工修改，已保留当前文件：${entry.relPath}`);
      continue;
    }
    if (entry.action === "deleted" && liveHash !== null) {
      preservedUserEdits.push(entry.relPath);
      warnings.push(`文件在交付删除后已被人工重建，已保留：${entry.relPath}`);
      continue;
    }

    if (entry.existedBefore && entry.beforeBackupFile && existsSync(entry.beforeBackupFile)) {
      mkdirSync(dirname(formalFile), { recursive: true });
      copyFileSync(entry.beforeBackupFile, formalFile);
      restored.push(entry.relPath);
    } else if (!entry.existedBefore && existsSync(formalFile)) {
      rmSync(formalFile, { force: true });
      deleted.push(entry.relPath);
    }
  }

  return {
    ok: true,
    restored,
    deleted,
    preservedUserEdits,
    warnings,
  };
}
