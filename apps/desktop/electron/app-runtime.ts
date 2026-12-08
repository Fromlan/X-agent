/** Start the collaboration runtime, editor bridge and desktop services. */
import type { BrowserWindow } from "electron";
import { ipcMain } from "electron";
import { GodotRpcBridge } from "./agent/godot-rpc-bridge";
import { createGodotConnectionManager, type GodotConnectionManager } from "./agent/godot-connection-manager";
import { IPC_EVENTS } from "../shared/ipc-channels";
import {
  loadPrefs,
  loadPrefsWithRecovery,
  patchPrefs,
} from "./agent/prefs";
import type { ClientPrefs } from "../shared/ipc";
import { recoverAllDisabledNestedGit } from "./agent/shadow-git";
import { AppAutoUpdater } from "./agent/auto-updater";
import { cleanupOrphanTmpFiles } from "./agent/lib/orphan-cleanup";
import { dbgLog, dbgWarn } from "../shared/debug-log";
import {
  applyStartupPrefsLoad,
  consumePrefsRecoveryNotice,
} from "./boot/prefs-recovery-notice";
import {
  consumeStartupIssues,
  pushStartupIssue,
} from "./boot/startup-issues";
import { registerIpcHandlers } from "./ipc/register-ipc-handlers";
import { OrchestrationRuntime } from "./orchestration/orchestrator-runtime";
import { resolve } from "node:path";

export type RuntimeHooks = {
  getMainWindow: () => BrowserWindow | null;
  revealMainWindow: () => void;
  openExternalHttpUrl: (
    url: string,
  ) => Promise<{ ok: boolean; error?: string }>;
};

let godotRpc: GodotRpcBridge | null = null;
let godotConnection: GodotConnectionManager | null = null;
let orchestrationRuntime: OrchestrationRuntime | null = null;
let updater: AppAutoUpdater | null = null;

/** Prefs port (issue #62 主题 E-3 显式注入). 单元测试可 mock. */
const prefsPort = {
  loadPrefs: () => loadPrefs(),
  patchPrefs: (patch: Partial<ClientPrefs>) => patchPrefs(patch),
};

/** Initialize the workbench before revealing the renderer; call only after splash is visible. */
export async function bootRuntime(hooks: RuntimeHooks): Promise<void> {
  applyStartupPrefsLoad(loadPrefsWithRecovery());
  godotRpc = new GodotRpcBridge();
  godotConnection = createGodotConnectionManager(godotRpc);
  godotConnection.onStatus((status) => {
    const window = hooks.getMainWindow();
    if (window && !window.isDestroyed()) window.webContents.send(IPC_EVENTS.godotStatus, status);
  });
  orchestrationRuntime = new OrchestrationRuntime({
    checkFormalEditorUnsaved: async (projectPath) => {
      const targetNorm = resolve(projectPath).toLowerCase();
      const formalClient = godotRpc
        ?.listClients()
        .find((c) => c.projectPath && resolve(c.projectPath).toLowerCase() === targetNorm);
      if (!formalClient || !godotRpc) return false;
      try {
        const res = await godotRpc.request(
          { id: `orch-unsaved-${Date.now()}`, method: "get_open_scenes" },
          5000,
          { clientId: formalClient.id },
        );
        if (!res.ok) return false;
        const scenes = (res.result as { scenes?: Array<{ unsaved?: boolean; modified?: boolean }> } | undefined)?.scenes;
        return Boolean(scenes?.some((s) => s.unsaved || s.modified));
      } catch {
        return false;
      }
    },
    notifyFormalEditorDelivered: async (projectPath) => {
      const targetNorm = resolve(projectPath).toLowerCase();
      const formalClient = godotRpc
        ?.listClients()
        .find((c) => c.projectPath && resolve(c.projectPath).toLowerCase() === targetNorm);
      if (!formalClient || !godotRpc) return;
      try {
        await godotRpc.request(
          { id: `orch-import-${Date.now()}`, method: "import_resources" },
          15_000,
          { clientId: formalClient.id },
        );
      } catch {
        // best-effort notify
      }
    },
  });
  orchestrationRuntime.onSnapshot((snapshot) => {
    godotRpc?.setCurrentCwd(snapshot.projectPath);
    const window = hooks.getMainWindow();
    if (window && !window.isDestroyed()) {
      window.webContents.send(IPC_EVENTS.orchestrationSnapshot, snapshot);
    }
  });
  updater = new AppAutoUpdater(hooks.getMainWindow);
  registerIpcHandlers({
    ipcMain,
    godotRpc,
    godotConnection,
    orchestration: orchestrationRuntime,
    updater,
    getMainWindow: hooks.getMainWindow,
    revealMainWindow: hooks.revealMainWindow,
    openExternalHttpUrl: hooks.openExternalHttpUrl,
    loadPrefs: prefsPort.loadPrefs,
    patchPrefs: prefsPort.patchPrefs,
    consumePrefsRecoveryNotice,
    consumeStartupIssues,
  });
  await orchestrationRuntime.boot();
  void orchestrationRuntime.probeEnvironment(true).catch((err) => dbgWarn("boot", "环境体检失败", String(err)));
  updater.init();

  void (async () => {
    try {
      // B8: 启动兜底 — 恢复上次崩溃残留的改名嵌套 .git.
      recoverAllDisabledNestedGit();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      pushStartupIssue({ stage: "shadow_recover", message });
      dbgWarn("boot", "shadow_recover failed", message);
    }
    try {
      // 1.3 清理: 上会话残留的 .tmp / failed-* / 久未动 godot-rpc endpoint.
      const orphanStats = cleanupOrphanTmpFiles();
      if (
        orphanStats.atomicTmp > 0 ||
        orphanStats.bashProbes > 0 ||
        orphanStats.oldEndpoints > 0
      ) {
        dbgLog("boot", "orphan cleanup", orphanStats);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      dbgWarn("boot", "orphan cleanup failed", message);
    }
    try {
      const bridgeStatus = await godotRpc.start();
      if (!bridgeStatus.running && bridgeStatus.error) {
        pushStartupIssue({ stage: "godot_rpc", message: bridgeStatus.error });
        dbgWarn("boot", "godot_rpc start failed", bridgeStatus.error);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      pushStartupIssue({ stage: "godot_rpc", message });
      dbgWarn("boot", "godot_rpc start threw", message);
    }
  })();
}

export async function shutdownRuntime(): Promise<void> {
  godotConnection?.dispose();
  await orchestrationRuntime?.dispose();
  await godotRpc?.stop();
}

/** Stop automatic continuation and active tools before offering recovery from a crashed renderer. */
export async function stopTurnForRecovery(): Promise<void> {
  await orchestrationRuntime?.cancelActiveAttempts();
}
