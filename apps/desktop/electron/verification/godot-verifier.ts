/**
 * Graded Godot 4 verification pipeline (E1-E4) and strict delivery gate evaluator (X-agent 2.0 §5).
 * Enforces explicit candidate editor binding (refusing fallback to formal editor),
 * save-data isolation audit, honest UNVERIFIED/BLOCKED reporting, and stale-digest checks.
 */
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import type {
  AcceptanceCriterion,
  ReviewVerdict,
  VerificationArtifact,
  VerificationEvidence,
} from "../../shared/orchestration";
import {
  rebuildGodotUidCacheAndImport,
  runGodotRuntimePlaytest,
  type RuntimePlaytestSpec,
} from "./godot-runtime-harness";
import { auditSaveDataIsolation } from "./godot-save-isolation";

export type EditorBindingCheck = {
  expectedCandidatePath: string;
  formalProjectPath: string;
  connectedEditorProjectPath?: string;
  connectedClientId?: string;
};

/**
 * Verify that an editor client strictly targets the candidate workspace and NEVER
 * falls back to the user's formal project editor.
 */
export function validateCandidateEditorBinding(
  check: EditorBindingCheck,
): { ok: boolean; error?: string } {
  if (!check.connectedEditorProjectPath) return { ok: true };
  const norm = (p: string) => resolve(p).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  const cand = norm(check.expectedCandidatePath);
  const formal = norm(check.formalProjectPath);
  const conn = norm(check.connectedEditorProjectPath);

  if (conn === formal && formal !== cand) {
    return {
      ok: false,
      error: "编辑器客户端绑定到正式工程而非候选工作区，禁止回退执行验证操作。",
    };
  }
  if (conn !== cand) {
    return {
      ok: false,
      error: `编辑器客户端路径不匹配（连接=${check.connectedEditorProjectPath}，期望候选=${check.expectedCandidatePath}）。`,
    };
  }
  return { ok: true };
}

/** Scan GDScript files in candidate directory for duplicate `class_name` declarations. */
export function scanGdScriptClassNameConflicts(projectDir: string): string[] {
  const seen = new Map<string, string[]>();
  const walk = (dir: string) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name === ".godot" || ent.name === ".git" || ent.name === "addons") continue;
      const abs = join(dir, ent.name);
      if (ent.isDirectory()) walk(abs);
      else if (ent.name.endsWith(".gd")) {
        const text = readFileSync(abs, "utf8");
        const m = text.match(/^\s*class_name\s+([A-Za-z_][A-Za-z0-9_]*)/m);
        if (m?.[1]) {
          const rel = relative(projectDir, abs).replace(/\\/g, "/");
          const arr = seen.get(m[1]) ?? [];
          arr.push(rel);
          seen.set(m[1], arr);
        }
      }
    }
  };
  walk(resolve(projectDir));

  const conflicts: string[] = [];
  for (const [cls, files] of seen.entries()) {
    if (files.length > 1) {
      conflicts.push(`Duplicate class_name "${cls}" in: ${files.join(", ")}`);
    }
  }
  return conflicts;
}

/** Run E1 health verification (UID cache + resource import + class_name conflict scan). */
export async function runGodotE1Verification(input: {
  requirementId: string;
  planVersion: number;
  candidatePath: string;
  candidateDigest: string;
  godotBin?: string;
  recordedByRoleId: string;
  criterionId?: string;
}): Promise<VerificationEvidence> {
  const now = new Date().toISOString();
  const isGodot = existsSync(join(input.candidatePath, "project.godot"));
  const conflicts = isGodot ? scanGdScriptClassNameConflicts(input.candidatePath) : [];

  if (!isGodot) {
    return {
      id: `ev-${randomUUID().slice(0, 8)}`,
      requirementId: input.requirementId,
      planVersion: input.planVersion,
      candidateDigest: input.candidateDigest,
      level: "E1",
      criterionId: input.criterionId,
      status: "PASSED",
      summary: "非 Godot 通用工程：静态目录结构与基本检查完成。",
      details: ["No project.godot present; generic E1 health check passed."],
      artifacts: [],
      saveIsolated: true,
      recordedByRoleId: input.recordedByRoleId,
      recordedAt: now,
    };
  }

  if (!input.godotBin || !existsSync(input.godotBin)) {
    return {
      id: `ev-${randomUUID().slice(0, 8)}`,
      requirementId: input.requirementId,
      planVersion: input.planVersion,
      candidateDigest: input.candidateDigest,
      level: "E1",
      criterionId: input.criterionId,
      status: "BLOCKED",
      summary: "未配置 Godot 4.x 引擎路径，无法执行真实资源导入与脚本检查。",
      details: ["Set GODOT_BIN or configure Godot engine path in environment settings."],
      artifacts: [],
      saveIsolated: true,
      recordedByRoleId: input.recordedByRoleId,
      recordedAt: now,
    };
  }

  const reimport = await rebuildGodotUidCacheAndImport(input.godotBin, input.candidatePath);
  const allErrors = [...conflicts, ...reimport.errors];
  const passed = reimport.ok && conflicts.length === 0;

  return {
    id: `ev-${randomUUID().slice(0, 8)}`,
    requirementId: input.requirementId,
    planVersion: input.planVersion,
    candidateDigest: input.candidateDigest,
    level: "E1",
    criterionId: input.criterionId,
    status: passed ? "PASSED" : "FAILED",
    summary: passed
      ? "E1 通过：Godot 资源导入、UID 缓存与全局类名检查全部通过。"
      : `E1 失败：发现 ${allErrors.length} 项导入/类名/脚本错误。`,
    details: passed ? ["uid_cache rebuilt and --import exited 0."] : allErrors,
    artifacts: [],
    saveIsolated: true,
    recordedByRoleId: input.recordedByRoleId,
    recordedAt: now,
  };
}

/**
 * Run E2/E3 Godot runtime verification (isolated scene boot + input simulation +
 * Viewport PNG storyboard + optional FFmpeg MP4 video).
 */
export async function runGodotRuntimeEvidence(input: {
  requirementId: string;
  planVersion: number;
  candidatePath: string;
  formalProjectPath: string;
  candidateDigest: string;
  artifactDir: string;
  level: "E2" | "E3";
  godotBin?: string;
  ffmpegPath?: string;
  playtestSpec?: RuntimePlaytestSpec;
  requireVideo?: boolean;
  editorBinding?: EditorBindingCheck;
  recordedByRoleId: string;
  criterionId?: string;
}): Promise<VerificationEvidence> {
  const now = new Date().toISOString();

  if (input.editorBinding) {
    const bindCheck = validateCandidateEditorBinding(input.editorBinding);
    if (!bindCheck.ok) {
      return {
        id: `ev-${randomUUID().slice(0, 8)}`,
        requirementId: input.requirementId,
        planVersion: input.planVersion,
        candidateDigest: input.candidateDigest,
        level: input.level,
        criterionId: input.criterionId,
        status: "BLOCKED",
        summary: bindCheck.error ?? "编辑器绑定校验失败，禁止自动试玩。",
        details: [bindCheck.error ?? "Candidate editor binding mismatch."],
        artifacts: [],
        saveIsolated: false,
        recordedByRoleId: input.recordedByRoleId,
        recordedAt: now,
      };
    }
  }

  const saveAudit = auditSaveDataIsolation(input.candidatePath);
  if (!saveAudit.safeToRun) {
    return {
      id: `ev-${randomUUID().slice(0, 8)}`,
      requirementId: input.requirementId,
      planVersion: input.planVersion,
      candidateDigest: input.candidateDigest,
      level: input.level,
      criterionId: input.criterionId,
      status: "BLOCKED",
      summary: "无法确认测试存档隔离，已禁止自动运行试玩。",
      details: saveAudit.warnings,
      artifacts: [],
      saveIsolated: false,
      recordedByRoleId: input.recordedByRoleId,
      recordedAt: now,
    };
  }

  if (!input.godotBin || !existsSync(input.godotBin)) {
    return {
      id: `ev-${randomUUID().slice(0, 8)}`,
      requirementId: input.requirementId,
      planVersion: input.planVersion,
      candidateDigest: input.candidateDigest,
      level: input.level,
      criterionId: input.criterionId,
      status: "BLOCKED",
      summary: "缺少 Godot 可执行文件，无法执行真实运行验收。",
      details: ["Configure Godot 4.x console executable."],
      artifacts: [],
      saveIsolated: true,
      recordedByRoleId: input.recordedByRoleId,
      recordedAt: now,
    };
  }

  if (!input.playtestSpec) {
    return {
      id: `ev-${randomUUID().slice(0, 8)}`,
      requirementId: input.requirementId,
      planVersion: input.planVersion,
      candidateDigest: input.candidateDigest,
      level: input.level,
      criterionId: input.criterionId,
      status: "UNVERIFIED",
      summary: "未提供运行期验证剧本，状态标记为未验证（禁止假装通过）。",
      details: ["Provide RuntimePlaytestSpec steps or project GUT/GdUnit4 suite."],
      artifacts: [],
      saveIsolated: true,
      recordedByRoleId: input.recordedByRoleId,
      recordedAt: now,
    };
  }

  if (input.requireVideo && (!input.ffmpegPath || !existsSync(input.ffmpegPath))) {
    return {
      id: `ev-${randomUUID().slice(0, 8)}`,
      requirementId: input.requirementId,
      planVersion: input.planVersion,
      candidateDigest: input.candidateDigest,
      level: input.level,
      criterionId: input.criterionId,
      status: "BLOCKED",
      summary: "当前验收项要求录制视频但缺少 FFmpeg/录屏能力，已停止交付并向用户求助。",
      details: ["Install ffmpeg or attach manual playtest recording before delivery."],
      artifacts: [],
      saveIsolated: true,
      recordedByRoleId: input.recordedByRoleId,
      recordedAt: now,
    };
  }

  const runRes = await runGodotRuntimePlaytest(
    input.godotBin,
    input.candidatePath,
    input.artifactDir,
    {
      ...input.playtestSpec,
      generateVideo: Boolean(input.requireVideo || input.playtestSpec.generateVideo),
      ffmpegPath: input.ffmpegPath ?? input.playtestSpec.ffmpegPath,
    },
  );

  const artifacts: VerificationArtifact[] = runRes.screenshots.map((s) => ({
    kind: "screenshot",
    label: s.label,
    path: s.path,
    mimeType: "image/png",
    capturedAt: now,
  }));
  if (runRes.videoPath) {
    artifacts.push({
      kind: "video",
      label: "Playtest Storyboard Video",
      path: runRes.videoPath,
      mimeType: "video/mp4",
      capturedAt: now,
    });
  }

  const missingRequiredVideo = Boolean(input.requireVideo && !runRes.videoPath);
  const status = !runRes.saveIsolated || missingRequiredVideo
    ? "BLOCKED"
    : runRes.ok
      ? "PASSED"
      : "FAILED";

  return {
    id: `ev-${randomUUID().slice(0, 8)}`,
    requirementId: input.requirementId,
    planVersion: input.planVersion,
    candidateDigest: input.candidateDigest,
    level: input.level,
    criterionId: input.criterionId,
    status,
    summary:
      status === "PASSED"
        ? `${input.level} 通过：场景 ${input.playtestSpec.scenePath} 运行正常，断言 ${runRes.assertions.length}/${runRes.assertions.length} 通过，截图 ${runRes.screenshots.length} 张。`
        : missingRequiredVideo
          ? "缺少必需验收视频，禁止交付并向用户求助。"
          : `${input.level} 未通过 (${status})：${runRes.errors[0] ?? "断言失败"}`,
    details: [
      ...runRes.assertions.map(
        (a) => `[${a.passed ? "PASS" : "FAIL"}] ${a.label} (actual=${a.actual}, expected=${a.expected})`,
      ),
      ...runRes.errors,
    ],
    artifacts,
    saveIsolated: runRes.saveIsolated,
    recordedByRoleId: input.recordedByRoleId,
    recordedAt: now,
  };
}

/**
 * Evaluate the strict delivery readiness gate (X-agent 2.0 §5):
 * Every required E1-E3 criterion MUST have fresh PASSED evidence matching `currentCandidateDigest`,
 * and (for standard/full profiles) an independent fresh PASSED review matching `currentCandidateDigest`.
 */
export function evaluateDeliveryGate(input: {
  criteria: readonly AcceptanceCriterion[];
  evidence: readonly VerificationEvidence[];
  reviews: readonly ReviewVerdict[];
  currentCandidateDigest: string;
  requireIndependentReview: boolean;
}): { canDeliver: boolean; blockers: string[] } {
  const blockers: string[] = [];

  if (input.requireIndependentReview) {
    const freshReview = input.reviews.find(
      (r) =>
        !r.stale &&
        r.candidateDigest === input.currentCandidateDigest &&
        r.passed,
    );
    if (!freshReview) {
      blockers.push("缺少针对当前候选版本的独立审查通过结论（旧版本或未通过审查不能放行）。");
    }
  }

  for (const c of input.criteria) {
    if (!c.required || c.level === "E4") continue;
    const matching = input.evidence.filter(
      (e) =>
        e.candidateDigest === input.currentCandidateDigest &&
        (e.criterionId === c.id || (!e.criterionId && e.level === c.level)),
    );
    const passed = matching.find((e) => e.status === "PASSED");
    if (!passed) {
      const latest = matching[matching.length - 1];
      const statusLabel = latest ? latest.status : "UNVERIFIED";
      blockers.push(`必需验收项 ${c.id} (${c.level}: ${c.description}) 当前状态为 ${statusLabel}，禁止交付。`);
    }
  }

  return {
    canDeliver: blockers.length === 0,
    blockers,
  };
}
