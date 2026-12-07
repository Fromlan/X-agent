/**
 * Unit test suite for Godot verifier: formal-vs-candidate editor binding guard,
 * duplicate class_name scanner, missing-video E3 block, and strict delivery gate.
 */
import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  evaluateDeliveryGate,
  runGodotRuntimeEvidence,
  scanGdScriptClassNameConflicts,
  validateCandidateEditorBinding,
} from "./godot-verifier";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe("Godot verifier & strict delivery gates", () => {
  it("refuses fallback to formal project editor when candidate binding mismatches", () => {
    const formalMisroute = validateCandidateEditorBinding({
      expectedCandidatePath: "D:\\.xagent-ws\\abc\\c-1",
      formalProjectPath: "D:\\MyGodotGame",
      connectedEditorProjectPath: "D:\\MyGodotGame",
    });
    expect(formalMisroute.ok).toBe(false);

    const exact = validateCandidateEditorBinding({
      expectedCandidatePath: "D:\\.xagent-ws\\abc\\c-1",
      formalProjectPath: "D:\\MyGodotGame",
      connectedEditorProjectPath: "d:/.xagent-ws/abc/c-1/",
    });
    expect(exact.ok).toBe(true);
  });

  it("detects duplicate GDScript class_name declarations across files", () => {
    const dir = mkdtempSync(join(tmpdir(), "xagent-cls-"));
    tempDirs.push(dir);
    writeFileSync(join(dir, "a.gd"), "class_name PlayerHero\nextends Node2D\n", "utf8");
    writeFileSync(join(dir, "b.gd"), "class_name PlayerHero\nextends CharacterBody2D\n", "utf8");
    const conflicts = scanGdScriptClassNameConflicts(dir);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toContain("PlayerHero");
  });

  it("blocks E3 delivery when required video capability is absent or editor binding mismatches", async () => {
    const dir = mkdtempSync(join(tmpdir(), "xagent-e3-"));
    tempDirs.push(dir);
    writeFileSync(join(dir, "project.godot"), '[application]\nconfig/name="Demo"\n', "utf8");

    const misrouted = await runGodotRuntimeEvidence({
      requirementId: "r1",
      planVersion: 1,
      candidatePath: dir,
      formalProjectPath: "D:\\FormalGame",
      candidateDigest: "dig-1",
      artifactDir: join(dir, "art"),
      level: "E3",
      godotBin: process.execPath,
      playtestSpec: { scenePath: "res://main.tscn", steps: [] },
      editorBinding: {
        expectedCandidatePath: dir,
        formalProjectPath: "D:\\FormalGame",
        connectedEditorProjectPath: "D:\\FormalGame",
      },
      recordedByRoleId: "tester",
    });
    expect(misrouted.status).toBe("BLOCKED");

    const noVideo = await runGodotRuntimeEvidence({
      requirementId: "r1",
      planVersion: 1,
      candidatePath: dir,
      formalProjectPath: "D:\\FormalGame",
      candidateDigest: "dig-1",
      artifactDir: join(dir, "art"),
      level: "E3",
      godotBin: process.execPath,
      ffmpegPath: "Z:\\nonexistent\\ffmpeg.exe",
      requireVideo: true,
      playtestSpec: { scenePath: "res://main.tscn", steps: [] },
      recordedByRoleId: "tester",
    });
    expect(noVideo.status).toBe("BLOCKED");
    expect(noVideo.summary).toContain("视频");

    const noSpec = await runGodotRuntimeEvidence({
      requirementId: "r1",
      planVersion: 1,
      candidatePath: dir,
      formalProjectPath: "D:\\FormalGame",
      candidateDigest: "dig-1",
      artifactDir: join(dir, "art"),
      level: "E2",
      godotBin: process.execPath,
      recordedByRoleId: "tester",
    });
    expect(noSpec.status).toBe("UNVERIFIED");
  });

  it("blocks delivery when required evidence is STALE or missing fresh independent review", () => {
    const gate = evaluateDeliveryGate({
      criteria: [
        { id: "AC-1", description: "Health", level: "E1", required: true, verificationMethod: "E1" },
        { id: "AC-2", description: "Feel", level: "E4", required: true, verificationMethod: "Manual" },
      ],
      evidence: [
        {
          id: "ev-1",
          requirementId: "r1",
          planVersion: 1,
          candidateDigest: "old-digest",
          level: "E1",
          criterionId: "AC-1",
          status: "PASSED",
          summary: "Old pass",
          details: [],
          artifacts: [],
          saveIsolated: true,
          recordedByRoleId: "tester",
          recordedAt: "",
        },
      ],
      reviews: [],
      currentCandidateDigest: "new-digest",
      requireIndependentReview: true,
    });
    expect(gate.canDeliver).toBe(false);
    expect(gate.blockers).toHaveLength(2);
  });
});
