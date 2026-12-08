/** Validate desktop preferences before persisting changes to shared settings. */
import { type IpcMain } from "electron";
import { Value } from "typebox/value";
import { ALL_TOGGLEABLE_TOOLS, ClientPrefs, ClientPrefsPatchSchema } from "../../shared/ipc";
import { IPC_CHANNELS } from "../../shared/ipc-channels";
import { handle } from "./register-ipc";

export type PrefsIpcDeps = {
  loadPrefs: () => ClientPrefs;
  patchPrefs: (patch: Partial<ClientPrefs>) => Promise<ClientPrefs>;
  onGodotPreferencesChanged?: () => void;
};

export function registerPrefsIpc(ipcMain: IpcMain, deps: PrefsIpcDeps): void {
  handle(ipcMain, IPC_CHANNELS.getPrefs, async () => deps.loadPrefs());

  handle(ipcMain, IPC_CHANNELS.setPrefs, async (_e, patch: unknown) => {
    // S4: 运行时 schema 校验. 拒绝任何未声明字段(如 `language` / `theme` legacy),
    // 拒绝类型越界, 挡下被攻陷 renderer 写入任意路径或布尔值.
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
      throw new Error("prefs patch 必须是对象");
    }
    if (!Value.Check(ClientPrefsPatchSchema, patch)) {
      const errors = Value.Errors(ClientPrefsPatchSchema, patch);
      throw new Error(
        `prefs patch 校验失败:${errors
          .slice(0, 3)
          .map((e) => `${e.instancePath || "/"}${e.message ? `: ${e.message}` : ""}`)
          .join("; ")}`,
      );
    }
    const typedPatch = { ...patch } as Partial<ClientPrefs>;
    if (typedPatch.tools) {
      const allowed = new Set<string>(ALL_TOGGLEABLE_TOOLS as readonly string[]);
      typedPatch.tools = typedPatch.tools.filter((t) => allowed.has(t));
    }
    const next = await deps.patchPrefs(typedPatch);
    if (typedPatch.godotAutoConnect !== undefined) deps.onGodotPreferencesChanged?.();
    return next;
  });
}
