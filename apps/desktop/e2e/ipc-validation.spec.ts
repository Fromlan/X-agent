/** A missing project must never implicitly select the desktop application's directory. */
import { test, expect } from "@playwright/test";
import { launchApp } from "./helpers";

test("未选择工程时拒绝需求并保持队列为空", async () => {
  const { app, main } = await launchApp();
  try {
    const result = await main.evaluate(() => window.xAgent.orchestration.enqueueRequirement({
      title: "未绑定工程", description: "检查工程边界", profile: "quick",
    }));
    expect(result.ok).toBe(false);
    expect(await main.evaluate(async () => (await window.xAgent.orchestration.getSnapshot()).requirements)).toEqual([]);
  } finally { await app.close(); }
});
