/**
 * Comprehensive P1/P2/P3 invariant test suite covering every checklist item in
 * docs/x-agent-2-production.md §6 (Opening Acceptance Checklist).
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  buildDebiasedReviewPrompt,
  OrchestrationRuntime,
  routeTeamMessage,
  evaluatePermissionPolicy,
} from "./index";
import { createConnectorRegistry, OfflineSimulatorConnector } from "../connectors";
import { GodotDocsService } from "../knowledge/godot-docs-service";

const tempDirs: string[] = [];
const runtimes: OrchestrationRuntime[] = [];

afterEach(async () => {
  while (runtimes.length > 0) {
    const rt = runtimes.pop()!;
    await rt.dispose();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore Windows handle release race
    }
  }
});

function makeWorkspaceFixture(): {
  root: string;
  projectDir: string;
  dataRoot: string;
  wsRoot: string;
  ckptRoot: string;
} {
  const root = mkdtempSync(join(tmpdir(), "xagent-2-e2e-"));
  tempDirs.push(root);
  const projectDir = join(root, "game");
  const dataRoot = join(root, "data");
  const wsRoot = join(root, "ws");
  const ckptRoot = join(root, "ckpt");
  mkdirSync(join(projectDir, "scripts"), { recursive: true });
  mkdirSync(join(projectDir, "scenes"), { recursive: true });
  mkdirSync(join(projectDir, ".godot", "imported"), { recursive: true });

  writeFileSync(join(projectDir, "scripts", "player.gd"), "extends Node2D\nvar speed := 200\n", "utf8");
  writeFileSync(join(projectDir, "scripts", "enemy.gd"), "extends Node2D\nvar hp := 10\n", "utf8");
  writeFileSync(
    join(projectDir, "scenes", "main.tscn"),
    '[gd_scene format=3]\n[node name="Main" type="Node2D"]\n',
    "utf8",
  );
  // Sensitive files that must be excluded from candidate workspace
  writeFileSync(join(projectDir, ".env"), "SECRET_KEY=topsecret\n", "utf8");
  writeFileSync(join(projectDir, "export_presets.cfg"), "[preset.0]\nkeystore/release_password=\"1234\"\n", "utf8");
  // .godot/imported warmup + uid_cache.bin that must NOT be copied
  writeFileSync(join(projectDir, ".godot", "imported", "hero.ctex"), "cached-tex", "utf8");
  writeFileSync(join(projectDir, ".godot", "uid_cache.bin"), "old-uid-cache", "utf8");

  return { root, projectDir, dataRoot, wsRoot, ckptRoot };
}

describe("X-agent 2.0 P1/P2/P3 End-to-End Invariants", () => {
  it("loads the queue and team once per snapshot while preserving the active selection", async () => {
    const fx = makeWorkspaceFixture();
    const rt = new OrchestrationRuntime({ dataRoot: fx.dataRoot, workspaceRoot: fx.wsRoot, checkpointRoot: fx.ckptRoot });
    runtimes.push(rt);
    await rt.boot({ projectPath: fx.projectDir });
    const active = rt.enqueueRequirement({ title: "First", description: "Active" }).requirement!;
    rt.enqueueRequirement({ title: "Second", description: "Queued" });
    const queue = vi.spyOn(rt.store, "listRequirements");
    const team = vi.spyOn(rt.store, "getTeamConfig");
    const snapshot = rt.getSnapshot();
    expect(snapshot.activeRequirementId).toBe(active.id);
    expect(snapshot.requirements).toHaveLength(2);
    expect(queue).toHaveBeenCalledTimes(1);
    expect(team).toHaveBeenCalledTimes(1);
  });

  it("serves decoupled godot-docs-4-7 knowledge via built-in MCP with scoped attempt tokens", async () => {
    const docs = new GodotDocsService();
    expect(docs.isAvailable()).toBe(true);
    const hits = docs.search("CharacterBody2D physics", 5);
    expect(hits.length).toBeGreaterThan(0);

    const fx = makeWorkspaceFixture();
    const rt = new OrchestrationRuntime({
      dataRoot: fx.dataRoot,
      workspaceRoot: fx.wsRoot,
      checkpointRoot: fx.ckptRoot,
    });
    runtimes.push(rt);
    await rt.boot({ projectPath: fx.projectDir });
    const req = rt.enqueueRequirement({ title: "Jump", description: "Add jump" }).requirement!;

    const url = rt.mcpServer.getUrl()!;
    // Unauthenticated call -> 401
    const unauth = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(unauth.status).toBe(401);

    // Scoped token can search godot docs, CANNOT call forbidden approve_plan
    const token = rt.mcpServer.issueToken({
      requirementId: req.id,
      attemptId: "att-mcp-1",
      roleId: "implementer",
      isLead: false,
      readOnly: true,
      workspacePath: fx.projectDir,
    });

    const docRes = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token.token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "godot_docs_search", arguments: { query: "CharacterBody2D", limit: 3 } },
      }),
    });
    const docJson = (await docRes.json()) as { result: { isError: boolean; content: Array<{ text: string }> } };
    expect(docJson.result.isError).toBe(false);
    expect(docJson.result.content[0]!.text).toContain("hits");

    const forbiddenRes = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token.token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "approve_plan", arguments: {} },
      }),
    });
    const forbJson = (await forbiddenRes.json()) as { result: { isError: boolean } };
    expect(forbJson.result.isError).toBe(true);
  });

  it("P1: enforces serial queue, restart manual Resume, Hotfix shelving, and quota non-auto-swap", async () => {
    const fx = makeWorkspaceFixture();
    const sim = new OfflineSimulatorConnector();
    const rt1 = new OrchestrationRuntime({
      dataRoot: fx.dataRoot,
      workspaceRoot: fx.wsRoot,
      checkpointRoot: fx.ckptRoot,
      connectors: createConnectorRegistry({ simulator: sim }),
    });
    await rt1.boot({ projectPath: fx.projectDir });

    const r1 = rt1.enqueueRequirement({ title: "Req 1", description: "First", profile: "full" }).requirement!;
    const r2 = rt1.enqueueRequirement({ title: "Req 2", description: "Second", profile: "standard" }).requirement!;
    expect(r1.state).toBe("RESEARCH_DISCUSSING");
    expect(r2.state).toBe("QUEUED");

    // Hotfix preemption shelves r1 and activates urgent quick hotfix
    const hotfix = await rt1.shelveCurrentForHotfix({ title: "Fix crash", description: "Null check" });
    expect(hotfix.ok).toBe(true);
    expect(rt1.store.getRequirement(r1.id)?.state).toBe("SHELVED");
    expect(hotfix.hotfix?.profile).toBe("quick");
    expect(hotfix.hotfix?.state).toBe("RESEARCH_DISCUSSING");

    // Submit & approve plan for hotfix, then simulate restart before finishing
    const planSub = rt1.submitPlan(hotfix.hotfix!.id, "lead", {
      profile: "quick",
      summary: "Quick fix",
      verificationPlan: "E1 check",
      acceptanceCriteria: [
        { id: "AC-1", description: "Health", level: "E1", required: true, verificationMethod: "lint" },
      ],
      tasks: [
        {
          id: "T1",
          title: "Patch player",
          description: "Fix null",
          assigneeRoleId: "implementer",
          mode: "write",
          dependsOn: [],
          fileScopes: ["scripts/player.gd"],
          sharedMaterials: [],
        },
      ],
    });
    expect(planSub.ok).toBe(true);
    await rt1.approvePlan(hotfix.hotfix!.id, planSub.planVersion!);

    // Verify sensitive files excluded & .godot/imported warmed without uid_cache.bin
    const activeAfterApprove = rt1.store.getRequirement(hotfix.hotfix!.id)!;
    expect(activeAfterApprove.candidate?.warmedGodotImported).toBe(true);
    expect(activeAfterApprove.candidate?.excludedSensitiveFiles).toContain(".env");
    expect(activeAfterApprove.candidate?.excludedSensitiveFiles).toContain("export_presets.cfg");
    expect(existsSync(join(activeAfterApprove.candidate!.candidatePath, ".env"))).toBe(false);
    expect(existsSync(join(activeAfterApprove.candidate!.candidatePath, ".godot", "uid_cache.bin"))).toBe(false);
    expect(existsSync(join(activeAfterApprove.candidate!.candidatePath, ".godot", "imported", "hero.ctex"))).toBe(true);

    await rt1.dispose();

    // Reopen runtime as after crash/restart -> awaitingManualResume MUST block dispatch!
    const sim2 = new OfflineSimulatorConnector();
    const rt2 = new OrchestrationRuntime({
      dataRoot: fx.dataRoot,
      workspaceRoot: fx.wsRoot,
      checkpointRoot: fx.ckptRoot,
      connectors: createConnectorRegistry({ simulator: sim2 }),
    });
    runtimes.push(rt2);
    await rt2.boot({ projectPath: fx.projectDir });
    expect(rt2.getSnapshot().awaitingManualResume).toBe(true);

    const blockedDispatch = await rt2.dispatchReadyTasks(hotfix.hotfix!.id);
    expect(blockedDispatch.ok).toBe(false);

    // Clicking "继续执行" unlocks dispatch; simulate quota exhaustion -> must NOT auto-swap agent!
    rt2.resumeAfterRestart();
    sim2.enqueueScenario({ kind: "quota_exhausted", message: "Quota exceeded" });
    const disp = await rt2.dispatchReadyTasks(hotfix.hotfix!.id);
    expect(disp.ok).toBe(true);
    await new Promise((r) => setTimeout(r, 40));

    const snap = rt2.getSnapshot();
    const implMember = snap.members.find((m) => m.roleId === "implementer");
    expect(implMember?.state).toBe("quota_exhausted");
    expect(implMember?.toolId).toBe("simulator"); // unchanged until user swaps!
  });

  it("P2: enforces structured @ mention routing, GDScript @export immunity, 5-round topic cap, 3-hop peer escalation, and debiased review prompt", () => {
    const roles = new Set(["lead", "gameplay-dev", "scene-assets", "reviewer", "qa-tester"]);
    const messages = [];

    // 5-member visibility, mentioning 1 wakes ONLY 1 (even with @export / @onready in body)
    const open = routeTeamMessage({
      requirementId: "req-1",
      senderRoleId: "lead",
      senderKind: "agent",
      leadRoleId: "lead",
      validRoleIds: roles,
      existingMessages: messages,
      payload: {
        intent: "topic_open",
        mentions: ["gameplay-dev"],
        summary: "Discuss jump physics",
        body: "@export var jump_velocity := -400.0\n@onready var anim = $Anim",
        refs: [],
      },
      traceId: "tr-1",
    });
    expect(open.ok).toBe(true);
    expect(open.wokenRoles).toEqual(["gameplay-dev"]);
    messages.push(open.message!);

    // 5 rounds pass, 6th round is BLOCKED and hands off to Lead ruling
    for (let r = 1; r <= 5; r += 1) {
      const rep = routeTeamMessage({
        requirementId: "req-1",
        senderRoleId: "gameplay-dev",
        senderKind: "agent",
        leadRoleId: "lead",
        validRoleIds: roles,
        existingMessages: messages,
        payload: {
          topicId: open.message!.topicId,
          intent: "topic_reply",
          mentions: ["lead"],
          summary: `Round ${r}`,
          body: `Proposal round ${r}`,
          refs: [],
        },
        traceId: "tr-1",
      });
      expect(rep.ok).toBe(true);
      expect(rep.message!.round).toBe(r);
      messages.push(rep.message!);
    }

    const sixth = routeTeamMessage({
      requirementId: "req-1",
      senderRoleId: "gameplay-dev",
      senderKind: "agent",
      leadRoleId: "lead",
      validRoleIds: roles,
      existingMessages: messages,
      payload: {
        topicId: open.message!.topicId,
        intent: "topic_reply",
        mentions: ["lead"],
        summary: "Round 6",
        body: "Should be blocked",
        refs: [],
      },
      traceId: "tr-1",
    });
    expect(sixth.ok).toBe(false);
    expect(sixth.requiresLeadRuling).toBe(true);
    expect(sixth.wokenRoles).toEqual(["lead"]);

    // Peer-to-peer A->B->A ping-pong auto-escalates to Lead
    const peerMsgs = [];
    const p1 = routeTeamMessage({
      requirementId: "req-1",
      senderRoleId: "gameplay-dev",
      senderKind: "agent",
      leadRoleId: "lead",
      validRoleIds: roles,
      existingMessages: peerMsgs,
      payload: { intent: "peer_question", mentions: ["scene-assets"], summary: "Q1", body: "Node name?", refs: [] },
      traceId: "tr-1",
    });
    peerMsgs.push(p1.message!);
    const p2 = routeTeamMessage({
      requirementId: "req-1",
      senderRoleId: "scene-assets",
      senderKind: "agent",
      leadRoleId: "lead",
      validRoleIds: roles,
      existingMessages: peerMsgs,
      payload: { topicId: p1.message!.topicId, intent: "peer_reply", mentions: ["gameplay-dev"], summary: "A1", body: "HeroNode", refs: [] },
      traceId: "tr-1",
    });
    peerMsgs.push(p2.message!);
    const p3 = routeTeamMessage({
      requirementId: "req-1",
      senderRoleId: "gameplay-dev",
      senderKind: "agent",
      leadRoleId: "lead",
      validRoleIds: roles,
      existingMessages: peerMsgs,
      payload: { topicId: p1.message!.topicId, intent: "peer_reply", mentions: ["scene-assets"], summary: "Q2", body: "Are you sure?", refs: [] },
      traceId: "tr-1",
    });
    expect(p3.autoEscalatedToLead).toBe(true);
    expect(p3.message!.mentions).toContain("lead");

    // Debiased review prompt excludes implementer debate chatter
    const reviewPrompt = buildDebiasedReviewPrompt({
      requirement: {
        id: "r",
        projectPath: "D:\\G",
        title: "Dash",
        description: "Add dash",
        preResearchBaseRef: "private-branch-canary",
        profile: "standard",
        state: "VERIFYING",
        queueOrder: 1,
        plans: [],
        attempts: [],
        sandboxes: [],
        evidence: [],
        reviews: [],
        deliveries: [],
        circuitBreaker: { tripped: false, consecutiveErrorCount: 0, noProgressReworkCount: 0, softAlerts: [] },
        createdAt: "",
        updatedAt: "",
      },
      plan: {
        version: 1,
        requirementId: "r",
        profile: "standard",
        summary: "implementer-argument-canary",
        tasks: [],
        acceptanceCriteria: [{ id: "AC-1", description: "Dash cooldown", level: "E2", required: true, verificationMethod: "test" }],
        verificationPlan: "E1+E2",
        status: "approved",
        createdByRoleId: "lead",
        createdAt: "",
      },
      diffSummary: "modified scripts/player.gd",
      evidenceSummary: "[E1 PASSED]",
    });
    expect(reviewPrompt).not.toMatch(/private-branch-canary|implementer-argument-canary/);
    for (const required of ["Add dash", "AC-1", "Dash cooldown", "modified scripts/player.gd", "[E1 PASSED]", "submit_review_verdict"]) {
      expect(reviewPrompt).toContain(required);
    }
  });

  it("P2: enforces L0/L1/L2 permission stratification, per-writer sandbox isolation, Lead fault freeze, and core requirement revocation", async () => {
    const fx = makeWorkspaceFixture();
    // Policy engine unit assertions
    const l2Dep = evaluatePermissionPolicy({
      actionKind: "shell_arbitrary",
      targetPaths: [],
      command: "npm install left-pad",
      roleId: "implementer",
      roleReadOnly: false,
      workspacePath: fx.projectDir,
      formalProjectPath: fx.projectDir,
    });
    expect(l2Dep.level).toBe("L2");

    const l0WebBlockedOnWrite = evaluatePermissionPolicy({
      actionKind: "web_research",
      targetPaths: [],
      roleId: "implementer",
      roleReadOnly: false,
      workspacePath: fx.projectDir,
      formalProjectPath: fx.projectDir,
      activeTask: {
        id: "T1",
        title: "Write",
        description: "Write",
        assigneeRoleId: "implementer",
        mode: "write",
        dependsOn: [],
        fileScopes: ["scripts/player.gd"],
        sharedMaterials: [],
        status: "running",
      },
    });
    expect(l0WebBlockedOnWrite.level).toBe("L0");
    expect(l0WebBlockedOnWrite.outcome).toBe("deny");

    // Per-writer Task Sandbox parallel execution + out-of-scope write interception
    const sim = new OfflineSimulatorConnector((req) => {
      // Simulate real writes inside the assigned sandbox directory!
      if (req.taskId === "T1") {
        writeFileSync(join(req.cwd, "scripts", "player.gd"), "extends Node2D\nvar speed := 350\n", "utf8");
      } else if (req.taskId === "T2") {
        // Deliberately write out-of-scope file `scenes/main.tscn` in addition to `scripts/enemy.gd`
        writeFileSync(join(req.cwd, "scripts", "enemy.gd"), "extends Node2D\nvar hp := 20\n", "utf8");
        writeFileSync(join(req.cwd, "scenes", "main.tscn"), "UNAUTHORIZED_EDIT", "utf8");
      }
      return { kind: "stream_complete", chunks: ["done"], summary: `Finished ${req.taskId}`, delayMs: 5 };
    });

    const rt = new OrchestrationRuntime({
      dataRoot: fx.dataRoot,
      workspaceRoot: fx.wsRoot,
      checkpointRoot: fx.ckptRoot,
      connectors: createConnectorRegistry({ simulator: sim }),
    });
    runtimes.push(rt);
    await rt.boot({ projectPath: fx.projectDir });
    rt.applyTeamPreset(fx.projectDir, "godot-gameplay-team", ["simulator"]);

    const r = rt.enqueueRequirement({ title: "Parallel combat", description: "Player & enemy", profile: "full" }).requirement!;
    const sub = rt.submitPlan(r.id, "lead", {
      profile: "full",
      summary: "Two parallel writes",
      verificationPlan: "E1",
      acceptanceCriteria: [{ id: "AC-1", description: "Health", level: "E1", required: true, verificationMethod: "lint" }],
      tasks: [
        { id: "T1", title: "Player", description: "Update player", assigneeRoleId: "gameplay-dev", mode: "write", dependsOn: [], fileScopes: ["scripts/player.gd"], sharedMaterials: [] },
        { id: "T2", title: "Enemy", description: "Update enemy", assigneeRoleId: "scene-assets", mode: "write", dependsOn: [], fileScopes: ["scripts/enemy.gd"], sharedMaterials: [] },
      ],
    });
    expect(sub.ok).toBe(true);

    // Unapproved plan MUST NOT dispatch!
    expect((await rt.dispatchReadyTasks(r.id)).ok).toBe(false);

    await rt.approvePlan(r.id, sub.planVersion!);
    const disp = await rt.dispatchReadyTasks(r.id);
    expect(disp.ok).toBe(true);
    expect(disp.dispatchedAttemptIds).toHaveLength(2);

    await new Promise((res) => setTimeout(res, 80));
    const updated = rt.store.getRequirement(r.id)!;
    // Both write tasks ran in isolated Task Sandboxes (no dual-write to same folder!)
    expect(updated.sandboxes).toHaveLength(2);
    expect(updated.sandboxes[0]!.sandboxPath).not.toBe(updated.sandboxes[1]!.sandboxPath);
    // T1 cleanly merged into candidate; T2 was BLOCKED due to out-of-scope write!
    const activePlan = updated.plans.find((p) => p.version === updated.activePlanVersion)!;
    expect(activePlan.tasks.find((t) => t.id === "T1")?.status).toBe("completed");
    expect(activePlan.tasks.find((t) => t.id === "T2")?.status).toBe("blocked");
    expect(readFileSync(join(updated.candidate!.candidatePath, "scripts", "player.gd"), "utf8")).toContain("350");
    expect(readFileSync(join(updated.candidate!.candidatePath, "scenes", "main.tscn"), "utf8")).not.toContain("UNAUTHORIZED_EDIT");

    // Lead fault freezes new dispatch & delivery
    rt.markLeadFaulted(r.id, "Lead crashed");
    expect((await rt.dispatchReadyTasks(r.id)).ok).toBe(false);
    expect((await rt.deliverCandidate({ requirementId: r.id, summary: "Try" })).ok).toBe(false);

    // Core requirement change revokes old plan and resets to RESEARCH_DISCUSSING
    await rt.requestCoreRequirementChange(r.id, "Switch from 2D to top-down isometric");
    const afterChange = rt.store.getRequirement(r.id)!;
    expect(afterChange.state).toBe("RESEARCH_DISCUSSING");
    expect(afterChange.plans.every((p) => p.status !== "approved")).toBe(true);
  });

  it("P3: enforces joint diagnosis + circuit breaker, Godot-safe merge guard, checkpoint failure safety, post-edit-preserving restore, explicit confirmation, memory supersede, and next-item promotion", async () => {
    const fx = makeWorkspaceFixture();
    // Keep a pristine baseline snapshot for three-way merge tests
    const baseDir = join(fx.root, "base-snapshot");
    mkdirSync(join(baseDir, "scripts"), { recursive: true });
    mkdirSync(join(baseDir, "scenes"), { recursive: true });
    writeFileSync(join(baseDir, "scripts", "player.gd"), readFileSync(join(fx.projectDir, "scripts", "player.gd")));
    writeFileSync(join(baseDir, "scripts", "enemy.gd"), readFileSync(join(fx.projectDir, "scripts", "enemy.gd")));
    writeFileSync(join(baseDir, "scenes", "main.tscn"), readFileSync(join(fx.projectDir, "scenes", "main.tscn")));

    let formalUnsaved = false;
    const rt = new OrchestrationRuntime({
      dataRoot: fx.dataRoot,
      workspaceRoot: fx.wsRoot,
      checkpointRoot: fx.ckptRoot,
      checkFormalEditorUnsaved: async () => formalUnsaved,
    });
    runtimes.push(rt);
    await rt.boot({ projectPath: fx.projectDir });

    const r1 = rt.enqueueRequirement({ title: "Player speed", description: "Tune speed", profile: "standard" }).requirement!;
    const r2 = rt.enqueueRequirement({ title: "Next feature", description: "Audio", profile: "quick" }).requirement!;
    expect(r2.state).toBe("QUEUED");

    const plan = rt.submitPlan(r1.id, "lead", {
      profile: "standard",
      summary: "Tune player speed",
      verificationPlan: "E1 + independent review",
      acceptanceCriteria: [
        { id: "AC-1", description: "Health check", level: "E1", required: true, verificationMethod: "E1" },
      ],
      tasks: [
        { id: "T1", title: "Edit player", description: "Speed", assigneeRoleId: "implementer", mode: "write", dependsOn: [], fileScopes: ["scripts/player.gd"], sharedMaterials: [] },
      ],
    });
    await rt.approvePlan(r1.id, plan.planVersion!);
    const candPath = rt.store.getRequirement(r1.id)!.candidate!.candidatePath;

    // 1) Simulate consecutive failures -> round 2 triggers JOINT_DIAGNOSIS, round 3 trips circuit breaker!
    const digest0 = rt.store.getRequirement(r1.id)!.candidate!.candidateDigest;
    rt.recordReviewVerdict(r1.id, "reviewer-qa", "att-rev-1", {
      candidateDigest: digest0,
      passed: false,
      summary: "Null jump reference",
      findings: [{ severity: "blocker", message: "Null jump reference" }],
      specCoverage: [{ criterionId: "AC-1", covered: false, note: "fail" }],
    });
    rt.recordReviewVerdict(r1.id, "reviewer-qa", "att-rev-2", {
      candidateDigest: digest0,
      passed: false,
      summary: "Null jump reference",
      findings: [{ severity: "blocker", message: "Null jump reference" }],
      specCoverage: [{ criterionId: "AC-1", covered: false, note: "fail" }],
    });
    expect(rt.store.getRequirement(r1.id)?.state).toBe("JOINT_DIAGNOSIS");

    rt.recordReviewVerdict(r1.id, "reviewer-qa", "att-rev-3", {
      candidateDigest: digest0,
      passed: false,
      summary: "Null jump reference",
      findings: [{ severity: "blocker", message: "Null jump reference" }],
      specCoverage: [{ criterionId: "AC-1", covered: false, note: "fail" }],
    });
    expect(rt.store.getRequirement(r1.id)?.circuitBreaker.tripped).toBe(true);
    expect(rt.store.getRequirement(r1.id)?.state).toBe("PAUSED");

    // User resets circuit breaker and applies candidate edit
    rt.resolveCircuitBreakerAction(r1.id, "continue");
    writeFileSync(join(candPath, "scripts", "player.gd"), "extends Node2D\nvar speed := 420\n", "utf8");
    // Run E1 verification + fresh independent review
    const e1 = await rt.runVerification({ requirementId: r1.id, level: "E1", criterionId: "AC-1" });
    expect(e1.ok).toBe(true);
    const digest1 = rt.store.getRequirement(r1.id)!.candidate!.candidateDigest;
    const revPass = rt.recordReviewVerdict(r1.id, "reviewer-qa", "att-rev-4", {
      candidateDigest: digest1,
      passed: true,
      summary: "Looks solid",
      findings: [],
      specCoverage: [{ criterionId: "AC-1", covered: true, note: "Passed E1" }],
    });
    expect(revPass.ok).toBe(true);

    // 2) Concurrent formal edit to `.tscn` MUST refuse silent auto-merge!
    writeFileSync(join(candPath, "scenes", "main.tscn"), '[gd_scene format=3]\n[node name="Main" type="Node2D"]\n; cand\n', "utf8");
    writeFileSync(join(fx.projectDir, "scenes", "main.tscn"), '[gd_scene format=3]\n[node name="Main" type="Node2D"]\n; formal\n', "utf8");
    await rt.runVerification({ requirementId: r1.id, level: "E1", criterionId: "AC-1" });
    const digest2 = rt.store.getRequirement(r1.id)!.candidate!.candidateDigest;
    rt.recordReviewVerdict(r1.id, "reviewer-qa", "att-rev-5", {
      candidateDigest: digest2,
      passed: true,
      summary: "Pass",
      findings: [],
      specCoverage: [{ criterionId: "AC-1", covered: true, note: "ok" }],
    });
    const blockedTscn = await rt.deliverCandidate({
      requirementId: r1.id,
      summary: "Try merge tscn",
      baseSnapshotDir: baseDir,
    });
    expect(blockedTscn.ok).toBe(false);
    expect(blockedTscn.conflicts?.some((c) => c.category === "godot_semantic")).toBe(true);

    // Restore formal & candidate main.tscn to clean baseline for safe delivery tests
    const origTscn = readFileSync(join(baseDir, "scenes", "main.tscn"), "utf8");
    writeFileSync(join(fx.projectDir, "scenes", "main.tscn"), origTscn, "utf8");
    writeFileSync(join(candPath, "scenes", "main.tscn"), origTscn, "utf8");
    await rt.runVerification({ requirementId: r1.id, level: "E1", criterionId: "AC-1" });
    const digest3 = rt.store.getRequirement(r1.id)!.candidate!.candidateDigest;
    rt.recordReviewVerdict(r1.id, "reviewer-qa", "att-rev-6", {
      candidateDigest: digest3,
      passed: true,
      summary: "Clean pass",
      findings: [],
      specCoverage: [{ criterionId: "AC-1", covered: true, note: "ok" }],
    });

    // 3) Unsaved formal editor blocks delivery; checkpoint failure leaves formal untouched
    formalUnsaved = true;
    expect((await rt.deliverCandidate({ requirementId: r1.id, summary: "v1" })).ok).toBe(false);
    formalUnsaved = false;

    const ckptFail = await rt.deliverCandidate({
      requirementId: r1.id,
      summary: "v1",
      simulateCheckpointFailure: true,
    });
    expect(ckptFail.ok).toBe(false);
    expect(readFileSync(join(fx.projectDir, "scripts", "player.gd"), "utf8")).toContain("200");

    // 4) Normal delivery v1 -> formal updated -> one-click restore protects manual edit & revokes confirm!
    const d1 = await rt.deliverCandidate({ requirementId: r1.id, summary: "Speed tuned to 420" });
    expect(d1.ok).toBe(true);
    expect(readFileSync(join(fx.projectDir, "scripts", "player.gd"), "utf8")).toContain("420");

    // User manually tweaks player.gd after delivery, then triggers restore -> manual edit preserved!
    writeFileSync(join(fx.projectDir, "scripts", "player.gd"), "extends Node2D\nvar speed := 425 # user tweak\n", "utf8");
    const restored = rt.restoreDelivery(r1.id, d1.delivery!.deliveryVersion);
    expect(restored.ok).toBe(true);
    expect(restored.preservedUserEdits).toContain("scripts/player.gd");
    expect(readFileSync(join(fx.projectDir, "scripts", "player.gd"), "utf8")).toContain("425");

    // Restored delivery v1 can NO LONGER confirm completion!
    expect(
      rt.confirmDeliveryComplete({
        requirementId: r1.id,
        deliveryVersion: 1,
        triggeredBy: "user_confirm_button",
      }).ok,
    ).toBe(false);

    // 5) Re-deliver v2 cleanly, confirm via explicit button -> sediments ONCE, supersedes old memory, promotes r2!
    writeFileSync(join(fx.projectDir, "scripts", "player.gd"), readFileSync(join(baseDir, "scripts", "player.gd")));
    await rt.runVerification({ requirementId: r1.id, level: "E1", criterionId: "AC-1" });
    const digest4 = rt.store.getRequirement(r1.id)!.candidate!.candidateDigest;
    rt.recordReviewVerdict(r1.id, "reviewer-qa", "att-rev-7", {
      candidateDigest: digest4,
      passed: true,
      summary: "v2 pass",
      findings: [],
      specCoverage: [{ criterionId: "AC-1", covered: true, note: "ok" }],
    });
    const d2 = await rt.deliverCandidate({ requirementId: r1.id, summary: "Final v2 delivery" });
    expect(d2.ok).toBe(true);
    expect(d2.delivery!.deliveryVersion).toBe(2);

    // Old v1 button fails
    expect(
      rt.confirmDeliveryComplete({
        requirementId: r1.id,
        deliveryVersion: 1,
        triggeredBy: "user_confirm_button",
      }).ok,
    ).toBe(false);

    // Seed an older active memory so we verify `supersedesId` retires it
    const oldMem = rt.memory.sedimentConfirmedDelivery({
      requirementId: "req-seed",
      deliveryVersion: 1,
      projectPath: fx.projectDir,
      proposals: [{ tier: "project", scope: "player", title: "Old speed 200", content: "Old default", tags: ["speed"] }],
    }).entries[0]!;

    // Current v2 button succeeds -> writes memory once, supersedes oldMem, advances r2!
    const conf = rt.confirmDeliveryComplete({
      requirementId: r1.id,
      deliveryVersion: 2,
      triggeredBy: "user_confirm_button",
      memoryProposals: [
        {
          tier: "project",
          scope: "player",
          title: "Player speed tuned to 420",
          content: "420 px/s feels responsive across levels.",
          tags: ["speed", "movement"],
          supersedesId: oldMem.id,
        },
      ],
    });
    expect(conf.ok).toBe(true);
    expect(conf.sedimentedCount).toBe(1);
    expect(conf.supersededIds).toEqual([oldMem.id]);
    expect(conf.nextActiveRequirementId).toBe(r2.id);

    // Second click cannot duplicate memory or re-advance queue
    const dup = rt.confirmDeliveryComplete({
      requirementId: r1.id,
      deliveryVersion: 2,
      triggeredBy: "user_confirm_button",
    });
    expect(dup.ok).toBe(false);

    // Project memory Markdown written to `<project>/.x-agent/memory/` & FTS5 returns only new active memory
    const recalled = rt.memory.recallForSession({
      query: "speed",
      projectPath: fx.projectDir,
      roleId: "implementer",
    });
    expect(recalled.some((m) => m.title.includes("420"))).toBe(true);
    expect(recalled.some((m) => m.id === oldMem.id)).toBe(false);

    // Next item r2 is now active!
    expect(rt.store.getRequirement(r2.id)?.state).toBe("RESEARCH_DISCUSSING");

    // Export redacted causal diagnostics
    const diag = rt.exportCausalDiagnostics();
    expect(diag.ok).toBe(true);
    expect(diag.path && existsSync(diag.path)).toBe(true);
  });
});
