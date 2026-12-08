/** Register desktop lifecycle and privacy-preserving diagnostics. */
import { app, dialog, type IpcMain } from "electron";
import { configureDiagnosticState, diagnosticSnapshot, normalizeRendererFailure, recordDiagnostic } from "../boot/diagnostics";
import { writeJsonAtomic } from "../agent/lib/atomic-write";
import type { PrefsRecoveryNotice } from "../agent/prefs";
import type { StartupIssue } from "../boot/startup-issues";
import { IPC_CHANNELS } from "../../shared/ipc-channels";
import { handle } from "./register-ipc";

export type CoreIpcDeps = {
  openExternalHttpUrl: (
    url: string,
  ) => Promise<{ ok: boolean; error?: string }>;
  revealMainWindow: () => void;
  /** Consume & clear pending prefs recovery notice (queue semantics). */
  consumePrefsRecoveryNotice: () => PrefsRecoveryNotice | null;
  /** Consume & clear pending startup issues (queue semantics). */
  consumeStartupIssues: () => StartupIssue[];
  hasProject: () => boolean;
  isRunning: () => boolean;
  getGodotClientCount: () => number;
};

export function registerCoreIpc(ipcMain: IpcMain, deps: CoreIpcDeps): void {
  /** Produce privacy-minimized support metadata without including cwd or transcript text. */
  const state = () => {
    return { status: deps.isRunning() ? "running" : "idle", mode: "collaboration",
      sessionActive: deps.hasProject(), godotClients: deps.getGodotClientCount() };
  };
  configureDiagnosticState(state, app.getVersion());
  const snapshot = () => diagnosticSnapshot(app.getVersion(), state());
  let rendererRecovering = false;
  handle(ipcMain, IPC_CHANNELS.reportRendererFailure, async (_event, value) => {
    const failure = normalizeRendererFailure(value);
    recordDiagnostic(failure.kind === "rejection" ? "renderer-rejection" : "renderer-error", failure.reason);
    if (failure.kind === "rejection" && (failure.reason === "network" || failure.reason === "aborted")) {
      return { ok: true as const };
    }
    if (!rendererRecovering) {
      rendererRecovering = true;
      try { await (await import("../app-runtime")).stopTurnForRecovery(); }
      catch { recordDiagnostic("main-rejection", "unknown"); }
      void dialog.showMessageBox({ type: "error", title: "界面发生未处理异常", message: "请重新启动以恢复协作工作台。诊断只保存错误类型，不包含异常正文。", buttons: ["重新启动", "退出"], defaultId: 0, cancelId: 1 }).then((choice) => {
        if (choice.response === 0) app.relaunch();
        app.quit();
      }).catch(() => app.exit(1));
    }
    return { ok: true as const };
  });
  handle(ipcMain, IPC_CHANNELS.getDiagnosticSnapshot, async () => snapshot());
  handle(ipcMain, IPC_CHANNELS.exportDiagnosticBundle, async () => {
    // Capture before the save dialog: actions during the dialog must not replace the reviewed failure.
    const report = snapshot();
    const result = await dialog.showSaveDialog({ title: "导出本地诊断包", defaultPath: `x-agent-diagnostics-${report.reportId.slice(0, 8)}.json`, filters: [{ name: "JSON", extensions: ["json"] }] });
    if (result.canceled || !result.filePath) return { ok: false, canceled: true };
    await writeJsonAtomic(result.filePath, report);
    return { ok: true, path: result.filePath, snapshot: report };
  });

  handle(ipcMain, IPC_CHANNELS.appReady, async () => {
    deps.revealMainWindow();
    return { ok: true as const };
  });

  handle(ipcMain, IPC_CHANNELS.openExternalUrl, async (_e, url: string) =>
    deps.openExternalHttpUrl(typeof url === "string" ? url : ""),
  );


  handle(ipcMain, IPC_CHANNELS.getPrefsRecoveryNotice, async () =>
    deps.consumePrefsRecoveryNotice(),
  );
  // 1.3 防御: 暴露启动期失败摘要, 让 renderer 在 ReadyChecklist 里提示
  // 用户「上次启动有 X 失败」而不是默默成功.
  handle(ipcMain, IPC_CHANNELS.getStartupReport, async () =>
    deps.consumeStartupIssues(),
  );
}
