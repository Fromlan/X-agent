/** Register only collaboration and desktop services behind the shared sender guard. */
import type { IpcMain, BrowserWindow } from "electron";
import type { GodotRpcBridge } from "../agent/godot-rpc-bridge";
import type { GodotConnectionManager } from "../agent/godot-connection-manager";
import type { AppAutoUpdater } from "../agent/auto-updater";
import type { OrchestrationRuntime } from "../orchestration/orchestrator-runtime";
import type { PrefsRecoveryNotice } from "../agent/prefs";
import type { StartupIssue } from "../boot/startup-issues";
import type { ClientPrefs } from "../../shared/ipc";
import { configureIpcSenderGuard } from "./register-ipc";
import { registerCoreIpc } from "./register-core-ipc";
import { registerPrefsIpc } from "./register-prefs-ipc";
import { registerWindowIpc } from "./register-window-ipc";
import { registerGodotIpc } from "./register-godot-ipc";
import { registerUpdateIpc } from "./register-update-ipc";
import { registerOrchestrationIpc } from "./register-orchestration-ipc";

export type RegisterIpcDeps = {
  ipcMain: IpcMain;
  godotRpc: GodotRpcBridge;
  godotConnection: GodotConnectionManager;
  orchestration: OrchestrationRuntime;
  updater: AppAutoUpdater;
  getMainWindow: () => BrowserWindow | null;
  revealMainWindow: () => void;
  openExternalHttpUrl: (
    url: string,
  ) => Promise<{ ok: boolean; error?: string }>;
  // Prefs port (issue #62 主题 E-3, 显式注入而非 module-singleton)
  loadPrefs: () => ClientPrefs;
  patchPrefs: (patch: Partial<ClientPrefs>) => Promise<ClientPrefs>;
  // 启动期一次性 queue
  consumePrefsRecoveryNotice: () => PrefsRecoveryNotice | null;
  consumeStartupIssues: () => StartupIssue[];
};

/** Configure trusted senders before exposing any channel. */
export function registerIpcHandlers(deps: RegisterIpcDeps): void {
  const {
    ipcMain,
    godotRpc,
    updater,
    getMainWindow,
    revealMainWindow,
    openExternalHttpUrl,
  } = deps;

  // 统一 IPC sender 守卫: 仅主窗口 webContents 可调用任何 channel.
  configureIpcSenderGuard(
    getMainWindow,
    process.env.ELECTRON_RENDERER_URL ?? null,
  );

  registerWindowIpc(ipcMain, getMainWindow);

  registerGodotIpc(ipcMain, godotRpc, deps.godotConnection);
  registerCoreIpc(ipcMain, {
    hasProject: () => !!godotRpc.getCurrentCwd(),
    isRunning: () => deps.orchestration.running,
    openExternalHttpUrl,
    revealMainWindow,
    consumePrefsRecoveryNotice: deps.consumePrefsRecoveryNotice,
    consumeStartupIssues: deps.consumeStartupIssues,
    getGodotClientCount: () => godotRpc.getStatus().authenticatedClients ?? 0,
  });
  registerPrefsIpc(ipcMain, {
    loadPrefs: deps.loadPrefs,
    patchPrefs: deps.patchPrefs,
    onGodotPreferencesChanged: () => deps.godotConnection.preferencesChanged(),
  });
  registerUpdateIpc(ipcMain, updater);
  registerOrchestrationIpc(ipcMain, deps.orchestration, getMainWindow);
}
