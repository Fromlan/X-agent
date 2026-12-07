/**
 * Unit test suite for L0/L1/L2 permission stratification and Lead secondary validation.
 */
import { describe, it, expect } from "vitest";
import { join } from "node:path";
import type { PlanTask, PlanVersion } from "../../shared/orchestration";
import { evaluatePermissionPolicy, validateLeadApproval } from "./policy-engine";

const WS = join("D:", "ws", "cand-1");
const FORMAL = join("D:", "game");

const WRITE_TASK: PlanTask = {
  id: "T1",
  title: "Player jump",
  description: "Edit player script",
  assigneeRoleId: "dev",
  mode: "write",
  dependsOn: [],
  fileScopes: ["scripts/player.gd"],
  sharedMaterials: [],
  status: "running",
};

const APPROVED_PLAN: PlanVersion = {
  version: 1,
  requirementId: "req-1",
  profile: "standard",
  summary: "Plan",
  tasks: [WRITE_TASK],
  acceptanceCriteria: [],
  verificationPlan: "E1",
  status: "approved",
  createdByRoleId: "lead",
  createdAt: new Date().toISOString(),
};

describe("PolicyEngine L0 / L1 / L2 boundaries", () => {
  it("routes L2 high-risk operations strictly to User (dependencies, push, cross-project, sensitive files)", () => {
    expect(
      evaluatePermissionPolicy({
        actionKind: "dependency_install",
        targetPaths: [],
        roleId: "dev",
        roleReadOnly: false,
        workspacePath: WS,
        formalProjectPath: FORMAL,
        approvedPlan: APPROVED_PLAN,
        activeTask: WRITE_TASK,
      }).level,
    ).toBe("L2");

    expect(
      evaluatePermissionPolicy({
        actionKind: "shell_arbitrary",
        targetPaths: [],
        command: "git push origin main",
        roleId: "dev",
        roleReadOnly: false,
        workspacePath: WS,
        formalProjectPath: FORMAL,
        approvedPlan: APPROVED_PLAN,
        activeTask: WRITE_TASK,
      }).level,
    ).toBe("L2");

    // Cross-project escape -> L2
    expect(
      evaluatePermissionPolicy({
        actionKind: "file_read",
        targetPaths: ["D:\\other-project\\secret.txt"],
        roleId: "dev",
        roleReadOnly: true,
        workspacePath: WS,
        formalProjectPath: FORMAL,
      }).level,
    ).toBe("L2");

    // Sensitive Godot export preset / keystore -> L2
    expect(
      evaluatePermissionPolicy({
        actionKind: "file_write",
        targetPaths: [join(WS, "export_presets.cfg")],
        roleId: "dev",
        roleReadOnly: false,
        workspacePath: WS,
        formalProjectPath: FORMAL,
        approvedPlan: APPROVED_PLAN,
        activeTask: WRITE_TASK,
      }).level,
    ).toBe("L2");
  });

  it("auto-allows L0 in-scope writes, read-only queries, and build/test commands", () => {
    const inScopeWrite = evaluatePermissionPolicy({
      actionKind: "file_write",
      targetPaths: [join(WS, "scripts", "player.gd")],
      roleId: "dev",
      roleReadOnly: false,
      workspacePath: WS,
      formalProjectPath: FORMAL,
      approvedPlan: APPROVED_PLAN,
      activeTask: WRITE_TASK,
    });
    expect(inScopeWrite.level).toBe("L0");
    expect(inScopeWrite.outcome).toBe("allow");

    const roShell = evaluatePermissionPolicy({
      actionKind: "shell_readonly",
      targetPaths: [],
      command: "git status",
      roleId: "reviewer",
      roleReadOnly: true,
      workspacePath: WS,
      formalProjectPath: FORMAL,
    });
    expect(roShell.level).toBe("L0");
    expect(roShell.outcome).toBe("allow");

    const testCmd = evaluatePermissionPolicy({
      actionKind: "shell_build_test",
      targetPaths: [],
      command: "npm run test",
      roleId: "dev",
      roleReadOnly: false,
      workspacePath: WS,
      formalProjectPath: FORMAL,
      approvedPlan: APPROVED_PLAN,
      activeTask: WRITE_TASK,
    });
    expect(testCmd.level).toBe("L0");
    expect(testCmd.outcome).toBe("allow");
  });

  it("denies writes in read-only mode or without an approved plan at L0", () => {
    const roDeny = evaluatePermissionPolicy({
      actionKind: "file_write",
      targetPaths: [join(WS, "scripts", "player.gd")],
      roleId: "reviewer",
      roleReadOnly: true,
      workspacePath: WS,
      formalProjectPath: FORMAL,
      approvedPlan: APPROVED_PLAN,
      activeTask: WRITE_TASK,
    });
    expect(roDeny.level).toBe("L0");
    expect(roDeny.outcome).toBe("deny");

    const noPlanDeny = evaluatePermissionPolicy({
      actionKind: "file_write",
      targetPaths: [join(WS, "scripts", "player.gd")],
      roleId: "dev",
      roleReadOnly: false,
      workspacePath: WS,
      formalProjectPath: FORMAL,
    });
    expect(noPlanDeny.level).toBe("L0");
    expect(noPlanDeny.outcome).toBe("deny");
  });

  it("routes adjacent out-of-scope workspace writes to L1 Lead and validates Lead authority", () => {
    const outScope = evaluatePermissionPolicy({
      actionKind: "file_write",
      targetPaths: [join(WS, "scripts", "enemy.gd")],
      roleId: "dev",
      roleReadOnly: false,
      workspacePath: WS,
      formalProjectPath: FORMAL,
      approvedPlan: APPROVED_PLAN,
      activeTask: WRITE_TASK,
    });
    expect(outScope.level).toBe("L1");
    expect(outScope.outcome).toBe("route_to_lead");

    expect(validateLeadApproval("scope_expansion", "L1", false).ok).toBe(true);
    expect(validateLeadApproval("scope_expansion", "L1", true).ok).toBe(false);
    expect(validateLeadApproval("dependency_install", "L2", false).ok).toBe(false);
  });
});
