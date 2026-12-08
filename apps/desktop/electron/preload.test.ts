/**
 * preload 跨进程 sender-trust 透传契约测试 (issue #65 主题 H, 2026-08-31,
 * #2 flat-API 收尾, 2026-09-08).
 *
 * 验证: 不可信 sender 在 main 端抛出 `SenderUntrustedError` 后, 走
 * `ipcRenderer.invoke(channel, ...args)` 的 reject 路径, 透传到 renderer
 * 端 `await` 的 catch 块, 不被 forwarder wrap 吞掉. 渲染端能用
 * `isSenderUntrustedError(e)` typeguard 识别.
 *
 * 2026-09-08 (issue #2): flat surface 已删, 所有 invoke 都走 facade 调.
 * 之前测 revealInFolder 走 flat 的用例换成 files.reveal (新 facade).
 *
 * 这条契约的脆弱点: 一旦 forwarder 内部 `try { ... } catch (e) { throw new Error(...) }`,
 * SenderUntrustedError 的 `__senderUntrusted` tag + `channel` 字段都会丢,
 * 渲染端退化到不能区分 sender 不可信 vs 业务错误. 下面的测试用 mock
 * `ipcRenderer.invoke` 模拟 main 端拒绝, 抓 preload forwarder 的 reject
 * payload 直接断言.
 */
import { expect, it, vi, beforeEach } from "vitest";

// vi.hoisted 让 mock refs 在 vitest hoisting 阶段就创建, vi.mock 工厂能闭包引用.
const { mockApi, getExposedXAgent, getInvokeMock } = vi.hoisted(() => {
  // 持久 expose 容器 — 用闭包 module 变量直接缓存 exposeInMainWorld
  // 第二个参数, 绕开 vitest 5 的 per-test mock 自动 reset. preload 的
  // top-level 副作用只在 import 时跑一次, 我们要拿的就是那一次的结果.
  const captured = new Map<string, unknown>();
  const invokeMock = vi.fn();
  return {
    mockApi: () => ({
      contextBridge: {
        exposeInMainWorld: (key: string, value: unknown) => {
          captured.set(key, value);
        },
      },
      ipcRenderer: {
        invoke: (...args: unknown[]) => invokeMock(...args),
        on: () => () => undefined,
        removeListener: () => undefined,
      },
    }),
    getExposedXAgent: () => {
      const v = captured.get("xAgent");
      if (!v) {
        throw new Error("preload.ts not yet loaded — exposeInMainWorld not called");
      }
      return v as Record<string, unknown>;
    },
    getInvokeMock: () => invokeMock,
  };
});

vi.mock("electron", () => mockApi());

// import 放在 vi.mock 之后, 让 vitest 抬高 mock 优先.
import { isSenderUntrustedError } from "../shared/ipc";
import type { XAgentApi } from "../shared/ipc";
import { makeSenderUntrustedError } from "./ipc/register-ipc";
import { IPC_CHANNELS } from "../shared/ipc-channels";

// 触发 preload 模块的 top-level 副作用: exposeInMainWorld("xAgent", exposed).
// 这里 import 即可触发. 必须在 vi.mock 之后 import.
import "./preload";


const exposed = getExposedXAgent() as unknown as XAgentApi;
const invoke = getInvokeMock();
beforeEach(() => { invoke.mockReset(); });

it("routes every registered channel through exactly one public forwarder", async () => {
  for (const group of Object.values(exposed)) {
    const methods = typeof group === "function" ? [group] : Object.values(group);
    for (const method of methods) await method(vi.fn());
  }
  expect(invoke.mock.calls.map(([channel]) => channel).sort()).toEqual(Object.keys(IPC_CHANNELS).sort());
});

it("exposes only the collaboration and desktop facades", () => {
  expect(Object.keys(exposed).sort()).toEqual([
    "appReport", "files", "godot", "notifyAppReady", "orchestration", "prefs", "updates", "workspace",
  ]);
  expect(Object.keys(exposed.workspace).sort()).toEqual(["controlWindow", "getWindowInfo"]);
  expect(exposed.orchestration).not.toHaveProperty("setEnabled");
});

it("preserves the sender rejection and channel on the workbench", async () => {
  const error = makeSenderUntrustedError(IPC_CHANNELS.orchGetSnapshot);
  invoke.mockRejectedValueOnce(error);
  await expect(exposed.orchestration.getSnapshot()).rejects.toBe(error);
  expect(isSenderUntrustedError(error)).toBe(true);
  expect(invoke).toHaveBeenCalledWith(IPC_CHANNELS.orchGetSnapshot);
});

it("forwards arguments, business results and errors unchanged", async () => {
  const result = { ok: false, error: "denied" };
  invoke.mockResolvedValueOnce(result);
  await expect(exposed.files.openExternal("https://example.com")).resolves.toBe(result);
  expect(invoke).toHaveBeenCalledWith(IPC_CHANNELS.openExternalUrl, "https://example.com");
  invoke.mockRejectedValueOnce(result);
  await expect(exposed.prefs.get()).rejects.toBe(result);
});
