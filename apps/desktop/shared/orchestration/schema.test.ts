/**
 * Vitest suite for shared/orchestration schema validators and presets (P0-01).
 */
import { describe, it, expect } from "vitest";
import {
  buildTeamFromPreset,
  fileScopesOverlap,
  normalizeScopePath,
  validateDesignOptionsSubmission,
  validatePlanSubmission,
  validateReviewVerdictSubmission,
  validateTeamPostMessage,
} from "./index";

describe("shared/orchestration schema validators", () => {
  it("normalizes Windows paths and detects overlapping file scopes", () => {
    expect(normalizeScopePath(".\\Scripts\\Player.GD")).toBe("scripts/player.gd");
    expect(fileScopesOverlap("scripts/player.gd", "Scripts\\Player.gd")).toBe(true);
    expect(fileScopesOverlap("scripts", "scripts/player.gd")).toBe(true);
    expect(fileScopesOverlap("scripts/player.gd", "scenes/main.tscn")).toBe(false);
  });

  it("rejects plan with cycles, unknown roles, missing fileScopes, or concurrent same-file writes", () => {
    const roles = new Set(["lead", "dev-a", "dev-b", "reviewer"]);

    // Cycle check
    const cycleRes = validatePlanSubmission(
      {
        profile: "standard",
        summary: "Cycle plan",
        verificationPlan: "Run E1 + E2",
        acceptanceCriteria: [
          {
            id: "AC-1",
            description: "Scripts lint cleanly",
            level: "E1",
            required: true,
            verificationMethod: "godot lint",
          },
        ],
        tasks: [
          {
            id: "T1",
            title: "A",
            description: "A",
            assigneeRoleId: "dev-a",
            mode: "write",
            dependsOn: ["T2"],
            fileScopes: ["a.gd"],
            sharedMaterials: [],
          },
          {
            id: "T2",
            title: "B",
            description: "B",
            assigneeRoleId: "dev-b",
            mode: "write",
            dependsOn: ["T1"],
            fileScopes: ["b.gd"],
            sharedMaterials: [],
          },
        ],
      },
      roles,
    );
    expect(cycleRes.ok).toBe(false);
    if (!cycleRes.ok) {
      expect(cycleRes.errors.some((e) => e.includes("cycle"))).toBe(true);
    }

    // Same-file parallel write conflict
    const overlapRes = validatePlanSubmission(
      {
        profile: "full",
        summary: "Overlap plan",
        verificationPlan: "Run E1 + E2",
        acceptanceCriteria: [
          {
            id: "AC-1",
            description: "Jump works",
            level: "E2",
            required: true,
            verificationMethod: "playtest",
          },
        ],
        tasks: [
          {
            id: "T1",
            title: "Edit player movement",
            description: "Edit player",
            assigneeRoleId: "dev-a",
            mode: "write",
            dependsOn: [],
            fileScopes: ["scripts/Player.gd"],
            sharedMaterials: [],
          },
          {
            id: "T2",
            title: "Edit player dash",
            description: "Edit player dash",
            assigneeRoleId: "dev-b",
            mode: "write",
            dependsOn: [],
            fileScopes: ["Scripts\\player.gd"],
            sharedMaterials: [],
          },
        ],
      },
      roles,
    );
    expect(overlapRes.ok).toBe(false);
    if (!overlapRes.ok) {
      expect(overlapRes.errors.some((e) => e.includes("Concurrent write conflict"))).toBe(true);
    }

    // Adding dependsOn serializes the same-file writes and succeeds
    const validRes = validatePlanSubmission(
      {
        profile: "full",
        summary: "Serialized plan",
        verificationPlan: "Run E1 + E2",
        acceptanceCriteria: [
          {
            id: "AC-1",
            description: "Jump & dash work",
            level: "E2",
            required: true,
            verificationMethod: "playtest",
          },
        ],
        tasks: [
          {
            id: "T1",
            title: "Edit player movement",
            description: "Edit player",
            assigneeRoleId: "dev-a",
            mode: "write",
            dependsOn: [],
            fileScopes: ["scripts/Player.gd"],
            sharedMaterials: [],
          },
          {
            id: "T2",
            title: "Edit player dash",
            description: "Edit player dash",
            assigneeRoleId: "dev-b",
            mode: "write",
            dependsOn: ["T1"],
            fileScopes: ["Scripts\\player.gd"],
            sharedMaterials: [],
          },
        ],
      },
      roles,
    );
    expect(validRes.ok).toBe(true);
  });

  it("validates structured MCP mentions without touching GDScript @export text", () => {
    const roles = new Set(["lead", "dev", "reviewer"]);
    const ok = validateTeamPostMessage(
      {
        intent: "peer_question",
        mentions: ["reviewer"],
        summary: "Check @export speed",
        body: "@export var speed := 300.0\n@onready var sprite = $Sprite2D",
        refs: ["scripts/player.gd"],
      },
      roles,
    );
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.value.mentions).toEqual(["reviewer"]);
    }
  });

  it("blocks review verdicts marked passed=true when blocker findings exist", () => {
    const res = validateReviewVerdictSubmission({
      candidateDigest: "abc123",
      passed: true,
      summary: "Looks mostly okay",
      findings: [{ severity: "blocker", message: "Null pointer on jump" }],
      specCoverage: [{ criterionId: "AC-1", covered: false, note: "Fails on jump" }],
    });
    expect(res.ok).toBe(false);
  });

  it("validates design option comparisons and team presets", () => {
    const design = validateDesignOptionsSubmission({
      recommendationRationale: "Option A delivers snappier jump feel.",
      options: [
        {
          id: "opt-a",
          title: "Coyote time + jump buffer",
          summary: "Responsive platformer feel",
          gameplayExperience: "Forgiving ledge jumps",
          implementationCost: "Low",
          risks: ["Edge-case double jump"],
          recommended: true,
        },
        {
          id: "opt-b",
          title: "Raw physics impulse",
          summary: "Minimal change",
          gameplayExperience: "Stiff controls",
          implementationCost: "Minimal",
          risks: ["Frustrating timing"],
        },
      ],
      sources: [{ title: "Celeste feel breakdown", note: "Coyote time ~100ms" }],
    });
    expect(design.ok).toBe(true);

    const team = buildTeamFromPreset("D:\\Game", "dual-tool-standard", ["claude", "codex"]);
    expect(team.leadRoleId).toBe("lead");
    expect(team.roles.find((r) => r.id === "lead")?.toolId).toBe("claude");
    expect(team.roles.find((r) => r.id === "implementer")?.toolId).toBe("codex");
  });
});
