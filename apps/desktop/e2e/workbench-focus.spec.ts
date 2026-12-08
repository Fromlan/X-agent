/** Exercise compact workbench navigation and real renderer failure recovery in a disposable home. */
import { test, expect } from "@playwright/test";
import { launchApp } from "./helpers";
import { IPC_CHANNELS } from "../shared/ipc-channels";

test("窄屏工作台可切换侧栏、搜索需求并隔离草稿", async ({}, info) => {
  const { app, main, home } = await launchApp();
  try {
    const win = await app.browserWindow(main);
    await win.evaluate((w) => w.setContentSize(900, 600));
    await main.emulateMedia({ reducedMotion: "reduce" });
    await expect(main.getByRole("button", { name: "选择工程" })).toBeVisible();
    await main.screenshot({ path: info.outputPath("start.png") });
    await main.evaluate((path) => window.xAgent.orchestration.setProject(path), home);
    const queue = main.getByRole("button", { name: "需求队列" });
    const tools = main.getByRole("button", { name: "团队与工具" });
    await expect(tools).toHaveAttribute("aria-expanded", "false");
    expect(await main.locator(".orch-center").evaluate((node) => node.clientWidth)).toBeGreaterThanOrEqual(650);
    await tools.click();
    await expect(main.locator(".orch-right")).toBeVisible();
    await expect(main.locator(".orch-sidebar")).toBeHidden();
    await queue.click();
    await expect(main.locator(".orch-sidebar")).toBeVisible();
    await main.keyboard.press("Control+n");
    const title = main.getByRole("textbox", { name: "需求标题" });
    await expect(title).toBeFocused();
    await title.fill("地形碰撞");
    await main.getByRole("textbox", { name: "需求描述" }).fill("检查角色落地时的抖动");
    await main.screenshot({ path: info.outputPath("compose.png") });
    await main.keyboard.press("Escape");
    await main.getByRole("button", { name: "热修", exact: true }).click();
    await expect(title).toHaveValue("");
    await main.keyboard.press("Escape");
    await main.keyboard.press("Control+n");
    await expect(title).toHaveValue("地形碰撞");
    await title.dispatchEvent("keydown", { key: "Enter", ctrlKey: true, isComposing: true });
    await expect(title).toBeVisible();
    await title.press("Control+Enter");
    const directive = main.locator(".orch-composer-textarea");
    await expect(main.getByRole("heading", { name: "地形碰撞" })).toBeVisible();
    await directive.fill("仅检查物理层");
    await main.keyboard.press("Control+n");
    await title.fill("角色动画");
    await title.press("Control+Enter");
    await expect(main.getByRole("heading", { name: "角色动画" })).toBeVisible();
    await expect(directive).toHaveValue("");
    const search = main.getByRole("textbox", { name: "搜索需求" });
    await search.fill("不存在");
    await expect(main.getByText("没有匹配的需求")).toBeVisible();
    await search.fill("抖动");
    await search.press("Enter");
    await expect(directive).toHaveValue("仅检查物理层");
    await search.press("Escape");
    await expect(main.locator(".orch-req-title")).toHaveCount(2);
    await main.screenshot({ path: info.outputPath("queue.png") });
    await queue.click();
    await expect(main.locator(".orch-center")).toHaveJSProperty("clientWidth", await main.locator(".orch-shell").evaluate((node) => node.clientWidth));

    // Fail only this isolated app's last request to check that a rejection keeps the draft open.
    await app.evaluate(({ ipcMain }, channel) => {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, () => ({ ok: false, error: "测试拒绝" }));
    }, IPC_CHANNELS.orchEnqueueRequirement);
    await main.keyboard.press("Control+n");
    await title.fill("保留本次编辑");
    await title.press("Control+Enter");
    await expect(main.getByRole("alert")).toContainText("测试拒绝");
    await expect(title).toHaveValue("保留本次编辑");
  } finally {
    await app.close();
  }
});

test("大型归档队列按需渲染，搜索覆盖未渲染的需求", async () => {
  const { app, main, home } = await launchApp();
  try {
    const snapshot = await main.evaluate(async (path) => {
      const api = window.xAgent.orchestration;
      await api.setProject(path);
      await api.enqueueRequirement({ title: "存档", description: "历史需求", profile: "quick" });
      return api.getSnapshot();
    }, home);
    await app.evaluate(({ ipcMain }, { channel, snapshot }) => {
      const seed = snapshot.requirements[0]!;
      snapshot.activeRequirementId = null;
      snapshot.requirements = Array.from({ length: 3600 }, (_, i) => ({
        ...seed, id: "history-" + i, title: "历史需求 " + i, state: "ARCHIVED" as const,
      }));
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, () => snapshot);
    }, { channel: IPC_CHANNELS.orchGetSnapshot, snapshot });
    await main.reload();
    const rows = main.locator(".orch-sidebar .orch-req-title");
    await expect(rows).toHaveCount(30);
    await main.getByRole("button", { name: /显示更多/ }).click();
    await expect(rows).toHaveCount(60);
    const search = main.getByRole("textbox", { name: "搜索需求" });
    await search.fill("历史需求 3599");
    await expect(rows).toHaveCount(1);
    await search.press("Enter");
    await expect(main.getByRole("heading", { name: "历史需求 3599" })).toBeVisible();
  } finally {
    await app.close();
  }
});
