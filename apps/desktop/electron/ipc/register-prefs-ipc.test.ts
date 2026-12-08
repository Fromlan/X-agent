/**
 * register-prefs-ipc (主题 E #62 主题 E-3) — 显式 deps 注入, schema 校验,
 * 工具白名单与技能重载。 不依赖 ~/.pi/agent 真实读写.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { registerPrefsIpc } from "./register-prefs-ipc";
import { IPC_CHANNELS } from "../../shared/ipc-channels";
import { DEFAULT_PREFS } from "../../shared/ipc";

const calls: Array<[string, (...args: unknown[]) => unknown]> = [];
const ipcMain = {
  handle: vi.fn((c: string, f: never) => calls.push([c, f])),
};

beforeEach(() => {
  calls.length = 0;
  vi.clearAllMocks();
});

function getHandler(channel: string): (...args: unknown[]) => unknown {
  const entry = calls.find(([c]) => c === channel);
  if (!entry) throw new Error(`no handler for ${channel}`);
  return entry[1];
}

function makeDeps(overrides?: {
  loadPrefs?: () => typeof DEFAULT_PREFS;
  patchPrefs?: (patch: unknown) => Promise<typeof DEFAULT_PREFS>;
}) {
  return {
    loadPrefs: overrides?.loadPrefs ?? (() => ({ ...DEFAULT_PREFS })),
    patchPrefs: overrides?.patchPrefs ?? (async () => ({ ...DEFAULT_PREFS })),
  };
}

describe("register-prefs-ipc / getPrefs", () => {
  it("通过 deps.loadPrefs 同步读 prefs", async () => {
    const deps = makeDeps({
      loadPrefs: () => ({ ...DEFAULT_PREFS, goalMaxTurns: 42 }),
    });
    registerPrefsIpc(ipcMain as never, deps);
    const handler = getHandler(IPC_CHANNELS.getPrefs);
    const result = (await handler({})) as { goalMaxTurns: number };
    expect(result.goalMaxTurns).toBe(42);
  });
});

describe("register-prefs-ipc / setPrefs schema 校验 (S4)", () => {
  it("拒绝非对象 patch (string / number / null)", async () => {
    const deps = makeDeps();
    registerPrefsIpc(ipcMain as never, deps);
    const handler = getHandler(IPC_CHANNELS.setPrefs);
    // handler 签名 (event, patch), 所以传两个位置参
    await expect(handler({}, null)).rejects.toThrow(/必须是对象/);
    await expect(handler({}, "string")).rejects.toThrow(/必须是对象/);
    await expect(handler({}, 123)).rejects.toThrow(/必须是对象/);
    await expect(handler({}, [])).rejects.toThrow(/必须是对象/);
  });

  it("拒绝未声明字段 (legacy language / theme)", async () => {
    const deps = makeDeps();
    registerPrefsIpc(ipcMain as never, deps);
    const handler = getHandler(IPC_CHANNELS.setPrefs);
    await expect(handler({}, { clientLogoId: "preset:01-neon-cyber" })).rejects.toThrow(/prefs patch 校验失败/);
    await expect(handler({}, { language: "zh" })).rejects.toThrow(
      /prefs patch 校验失败/,
    );
    await expect(handler({}, { theme: "dark" })).rejects.toThrow(
      /prefs patch 校验失败/,
    );
  });

  it("接受合法字段, 走 patchPrefs 写回", async () => {
    const patchSpy = vi.fn(async () => ({
      ...DEFAULT_PREFS,
      goalMaxTurns: 100,
    }));
    const deps = makeDeps({ patchPrefs: patchSpy });
    registerPrefsIpc(ipcMain as never, deps);
    const handler = getHandler(IPC_CHANNELS.setPrefs);
    const result = (await handler({}, { goalMaxTurns: 100 })) as {
      goalMaxTurns: number;
    };
    expect(patchSpy).toHaveBeenCalledWith({ goalMaxTurns: 100 });
    expect(result.goalMaxTurns).toBe(100);
  });
});

describe("register-prefs-ipc / setPrefs 工具白名单", () => {
  it("filters unknown tools and propagates save errors", async () => {
    const patchPrefs = vi.fn().mockRejectedValueOnce(new Error("disk full"));
    registerPrefsIpc(ipcMain as never, makeDeps({ patchPrefs }));
    await expect(getHandler(IPC_CHANNELS.setPrefs)({}, { tools: ["godot_editor_info", "unknown"] })).rejects.toThrow("disk full");
    expect(patchPrefs).toHaveBeenCalledWith({ tools: ["godot_editor_info"] });
  });
});
