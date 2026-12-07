/**
 * Typed IPC handler registration for X-agent 2.0 multi-agent orchestration workbench.
 * Every channel goes through `handle()` (sender trust validation + i18n error translation)
 * and enforces dual-runtime mutual exclusion with the legacy SessionHost on the same project.
 */
import { dialog, type BrowserWindow, type IpcMain } from "electron";
import { resolve } from "node:path";
import { IPC_CHANNELS } from "../../shared/ipc-channels";
import type { OrchestrationRuntime } from "../orchestration/orchestrator-runtime";
import type { SessionHost } from "../agent/session-host";
import { handle } from "./register-ipc";

function sameProjectPath(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  return resolve(a).toLowerCase() === resolve(b).toLowerCase();
}

/** Register all X-agent 2.0 orchestration IPC handlers on `ipcMain`. */
export function registerOrchestrationIpc(
  ipcMain: IpcMain,
  orchestration: OrchestrationRuntime,
  sessionHost: SessionHost,
  getMainWindow: () => BrowserWindow | null,
): void {
  const ensureNoSessionHostWriteConflict = (targetProject?: string | null): string | null => {
    const status = sessionHost.getStatus();
    if (
      (status.status === "streaming" || status.status === "retrying") &&
      sameProjectPath(status.cwd, targetProject ?? orchestration.getSnapshot().projectPath)
    ) {
      return "旧版单会话运行时正在同一项目执行中，请先停止旧会话后再启动 2.0 写入操作（双运行时互斥保护）。";
    }
    return null;
  };

  handle(ipcMain, IPC_CHANNELS.orchGetSnapshot, async () => orchestration.getSnapshot());

  handle(ipcMain, IPC_CHANNELS.orchSetEnabled, async (_ev, enabled) => {
    if (enabled) {
      const st = sessionHost.getStatus();
      if (st.cwd && !orchestration.getSnapshot().projectPath) {
        orchestration.setProjectPath(st.cwd);
      }
    }
    return orchestration.setEnabled(Boolean(enabled));
  });

  handle(ipcMain, IPC_CHANNELS.orchSetProject, async (_ev, projectPath) =>
    orchestration.setProjectPath(projectPath),
  );

  handle(ipcMain, IPC_CHANNELS.orchPickProject, async () => {
    const win = getMainWindow();
    const res = win
      ? await dialog.showOpenDialog(win, {
          title: "选择项目目录（Godot 4 或通用工程）",
          properties: ["openDirectory"],
        })
      : await dialog.showOpenDialog({
          title: "选择项目目录（Godot 4 或通用工程）",
          properties: ["openDirectory"],
        });
    if (res.canceled || res.filePaths.length === 0) {
      return { ok: false, canceled: true };
    }
    const chosen = res.filePaths[0]!;
    orchestration.setProjectPath(chosen);
    return { ok: true, projectPath: chosen };
  });

  handle(ipcMain, IPC_CHANNELS.orchProbeEnvironment, async (_ev, includeSimulator) =>
    orchestration.probeEnvironment(includeSimulator ?? true),
  );

  handle(ipcMain, IPC_CHANNELS.orchApplyTeamPreset, async (_ev, input) =>
    orchestration.applyTeamPreset(input.projectPath, input.presetId, input.tools),
  );

  handle(ipcMain, IPC_CHANNELS.orchSaveTeamConfig, async (_ev, config) =>
    orchestration.saveTeamConfig(config),
  );

  handle(ipcMain, IPC_CHANNELS.orchSwapRoleAgent, async (_ev, input) =>
    orchestration.swapRoleAgent(input.projectPath, input.roleId, input.newToolId, input.newModel),
  );

  handle(ipcMain, IPC_CHANNELS.orchUpdateCircuitBreaker, async (_ev, patch) =>
    orchestration.updateCircuitBreakerConfig(patch),
  );

  handle(ipcMain, IPC_CHANNELS.orchResumeAfterRestart, async () =>
    orchestration.resumeAfterRestart(),
  );

  handle(ipcMain, IPC_CHANNELS.orchEnqueueRequirement, async (_ev, input) =>
    orchestration.enqueueRequirement(input),
  );

  handle(ipcMain, IPC_CHANNELS.orchShelveForHotfix, async (_ev, input) =>
    orchestration.shelveCurrentForHotfix(input),
  );

  handle(ipcMain, IPC_CHANNELS.orchResumeShelved, async (_ev, requirementId) =>
    orchestration.resumeShelvedRequirement(requirementId),
  );

  handle(ipcMain, IPC_CHANNELS.orchEnablePreResearch, async (_ev, queuedRequirementId) =>
    orchestration.enableReadOnlyPreResearch(queuedRequirementId),
  );

  handle(ipcMain, IPC_CHANNELS.orchSendLeadDirective, async (_ev, input) =>
    orchestration.sendUserDirectiveToLead(input.requirementId, input.content),
  );

  handle(ipcMain, IPC_CHANNELS.orchRunLeadTurn, async (_ev, input) =>
    orchestration.runLeadTurn(input.requirementId, input.instruction),
  );

  handle(ipcMain, IPC_CHANNELS.orchPauseMember, async (_ev, roleId) =>
    orchestration.pauseMember(roleId),
  );

  handle(ipcMain, IPC_CHANNELS.orchResumeMember, async (_ev, roleId) =>
    orchestration.resumeMember(roleId),
  );

  handle(ipcMain, IPC_CHANNELS.orchNudgeMember, async (_ev, input) =>
    orchestration.nudgeMember(input.requirementId, input.targetRoleId, input.note),
  );

  handle(ipcMain, IPC_CHANNELS.orchSubmitDesignOptions, async (_ev, input) =>
    orchestration.submitDesignOptions(input.requirementId, input.payload),
  );

  handle(ipcMain, IPC_CHANNELS.orchSelectDesignOption, async (_ev, input) =>
    orchestration.selectDesignOption(input.requirementId, input.optionId),
  );

  handle(ipcMain, IPC_CHANNELS.orchSubmitPlan, async (_ev, input) =>
    orchestration.submitPlan(input.requirementId, input.createdByRoleId, input.payload),
  );

  handle(ipcMain, IPC_CHANNELS.orchApprovePlan, async (_ev, input) => {
    const conflict = ensureNoSessionHostWriteConflict();
    if (conflict) return { ok: false, error: conflict };
    return orchestration.approvePlan(input.requirementId, input.planVersion);
  });

  handle(ipcMain, IPC_CHANNELS.orchRequestCoreChange, async (_ev, input) =>
    orchestration.requestCoreRequirementChange(input.requirementId, input.newDescription),
  );

  handle(ipcMain, IPC_CHANNELS.orchDispatchReadyTasks, async (_ev, requirementId) => {
    const conflict = ensureNoSessionHostWriteConflict();
    if (conflict) return { ok: false, dispatchedAttemptIds: [], error: conflict };
    return orchestration.dispatchReadyTasks(requirementId);
  });

  handle(ipcMain, IPC_CHANNELS.orchDecideApproval, async (_ev, input) =>
    orchestration.decideApproval(input),
  );

  handle(ipcMain, IPC_CHANNELS.orchResolveCircuitBreaker, async (_ev, input) =>
    orchestration.resolveCircuitBreakerAction(input.requirementId, input.action),
  );

  handle(ipcMain, IPC_CHANNELS.orchRunVerification, async (_ev, input) =>
    orchestration.runVerification({
      requirementId: input.requirementId,
      level: input.level,
      recordedByRoleId: input.recordedByRoleId,
      criterionId: input.criterionId,
      requireVideo: input.requireVideo,
      playtestSpec: input.scenePath
        ? {
            scenePath: input.scenePath,
            headless: input.level === "E2",
            generateVideo: Boolean(input.requireVideo),
            steps: [
              { type: "wait_frames", frames: 10 },
              { type: "screenshot", label: "initial_state" },
            ],
          }
        : undefined,
    }),
  );

  handle(ipcMain, IPC_CHANNELS.orchRecordReview, async (_ev, input) =>
    orchestration.recordReviewVerdict(
      input.requirementId,
      input.reviewerRoleId,
      input.attemptId,
      input.payload,
    ),
  );

  handle(ipcMain, IPC_CHANNELS.orchDeliverCandidate, async (_ev, input) => {
    const conflict = ensureNoSessionHostWriteConflict();
    if (conflict) return { ok: false, error: conflict };
    return orchestration.deliverCandidate(input);
  });

  handle(ipcMain, IPC_CHANNELS.orchRestoreDelivery, async (_ev, input) => {
    const conflict = ensureNoSessionHostWriteConflict();
    if (conflict) return { ok: false, error: conflict };
    return orchestration.restoreDelivery(input.requirementId, input.deliveryVersion);
  });

  handle(ipcMain, IPC_CHANNELS.orchRequestInScopeRework, async (_ev, input) =>
    orchestration.requestInScopeRework(input.requirementId, input.feedback),
  );

  handle(ipcMain, IPC_CHANNELS.orchConfirmDelivery, async (_ev, input) =>
    orchestration.confirmDeliveryComplete({
      requirementId: input.requirementId,
      deliveryVersion: input.deliveryVersion,
      triggeredBy: "user_confirm_button",
      memoryProposals: input.memoryProposals,
    }),
  );

  handle(ipcMain, IPC_CHANNELS.orchUpdateMemory, async (_ev, input) => {
    const updated = orchestration.memory.updateMemoryEntry(input.id, {
      title: input.title,
      content: input.content,
      tags: input.tags,
      scope: input.scope,
      status: input.status,
    });
    if (!updated) return { ok: false, error: "记忆条目不存在。" };
    return { ok: true, entry: updated };
  });

  handle(ipcMain, IPC_CHANNELS.orchDeleteMemory, async (_ev, id) => ({
    ok: orchestration.memory.deleteMemoryEntry(id),
  }));

  handle(ipcMain, IPC_CHANNELS.orchSearchGodotDocs, async (_ev, input) => ({
    ok: true,
    available: orchestration.godotDocs.isAvailable(),
    hits: orchestration.godotDocs.isAvailable()
      ? orchestration.godotDocs.search(input.query, input.limit ?? 6)
      : [],
  }));

  handle(ipcMain, IPC_CHANNELS.orchReadGodotDoc, async (_ev, path) =>
    orchestration.godotDocs.readChapter(path),
  );

  handle(ipcMain, IPC_CHANNELS.orchPreviewHandoff, async (_ev, input) =>
    orchestration.previewHandoff(input.requirementId, input.fromRoleId, input.toRoleId),
  );

  handle(ipcMain, IPC_CHANNELS.orchExportDiagnostics, async () =>
    orchestration.exportCausalDiagnostics(),
  );
}
