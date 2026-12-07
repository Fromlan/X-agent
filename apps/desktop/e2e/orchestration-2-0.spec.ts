/**
 * Playwright Electron E2E suite for X-agent 2.0 multi-agent workbench.
 * Exercises full end-to-end GUI flow: switch from 1.x -> 2.0 -> create Full requirement ->
 * Lead design options -> user choice -> Lead plan -> user approve -> dispatch tasks ->
 * E1 verification + review -> delivery -> explicit Confirm Complete -> 3-tier memory ->
 * Godot 4.7 docs search -> light/dark visual snapshots -> seamless switch back to 1.x.
 */
import { test, expect } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launchApp } from "./helpers";

test("X-agent 2.0 多 Agent 工作台端到端完整生命周期与无缝回退", async ({}, testInfo) => {
  let fixtureProject = "";

  const { app, main } = await launchApp({
    prepare: (home) => {
      fixtureProject = join(home, "demo-project");
      mkdirSync(join(fixtureProject, "scripts"), { recursive: true });
      writeFileSync(join(fixtureProject, "scripts", "player.gd"), "extends Node2D\nvar speed := 200\n", "utf8");
      writeFileSync(join(fixtureProject, "README.md"), "# Demo Project\n", "utf8");
    },
    env: {
      X_AGENT_2_HOME: "",
    },
  });

  try {
    await main.emulateMedia({ reducedMotion: "reduce" });
    const win = await app.browserWindow(main);
    await win.evaluate((w) => {
      w.setContentSize(1440, 900);
    });

    // 1) Legacy 1.x shell stays intact; switch into 2.0 via sidebar footer button
    await expect(main.getByTestId("open-orch-2-btn")).toBeVisible();
    await main.getByTestId("open-orch-2-btn").click();
    await expect(main.getByTestId("x-agent-2-workbench")).toBeVisible();

    // 2) Bind isolated fixture project & single-tool simulator preset via guarded IPC
    await main.evaluate(async (projectDir) => {
      await window.xAgent.orchestration.setProject(projectDir);
      await window.xAgent.orchestration.applyTeamPreset({
        projectPath: projectDir,
        presetId: "single-tool-minimal",
        tools: ["simulator"],
      });
    }, fixtureProject);

    // 3) Create a Full-profile requirement via UI
    await main.getByRole("button", { name: "新建需求" }).click();
    await main.getByPlaceholder("需求标题（如：添加土狼时间跳跃）").fill("添加土狼时间跳跃");
    await main.getByPlaceholder("目标、验收要点与约束").fill("离开平台 100ms 内按空格仍可起跳");
    await main.locator("select.orch-select").first().selectOption("full");
    await main.getByRole("button", { name: "加入队列" }).click();
    await expect(main.locator(".orch-req-title", { hasText: "添加土狼时间跳跃" })).toBeVisible();

    const settleAnimations = async () => {
      await main.evaluate(async () => {
        await Promise.all(
          document.getAnimations().map((a) => a.finished.catch(() => undefined)),
        );
      });
    };

    // 4) Trigger simulated Lead turn -> design options appear -> capture dark decision screenshot -> select option
    await main.getByRole("button", { name: "推进当前阶段" }).click();
    await expect(main.getByText("选择设计方案")).toBeVisible();
    await expect(main.getByRole("button", { name: "采用此方案" }).first()).toBeEnabled();
    await settleAnimations();
    await main.screenshot({ path: testInfo.outputPath("x-agent-2-dark-design.png") });
    await main.getByRole("button", { name: "采用此方案" }).first().click();

    // 5) Trigger Lead plan generation -> approve current plan version
    await main.getByRole("button", { name: "推进当前阶段" }).click();
    await expect(main.getByText("确认实施计划 v1")).toBeVisible();
    await main.getByRole("button", { name: "批准计划并实施" }).click();

    // 6) Tasks tab: dispatch ready tasks & preview redacted cross-tool handoff
    await main.getByRole("tab", { name: "任务" }).click();
    await main.getByRole("button", { name: "交接预览" }).click();
    await expect(main.getByText("跨工具交接摘要（已脱敏）")).toBeVisible();
    await main.getByRole("button", { name: "派发就绪任务" }).click();
    await expect(main.getByText("已完成").first()).toBeVisible();

    // 7) Verification tab: run E1 + record fresh independent review + deliver
    await main.getByRole("tab", { name: "验收" }).click();
    await main.getByRole("button", { name: "运行 E1" }).click();
    await expect(main.getByText("通过").first()).toBeVisible();

    await main.evaluate(async () => {
      const snap = await window.xAgent.orchestration.getSnapshot();
      const req = snap.requirements[0]!;
      await window.xAgent.orchestration.recordReview({
        requirementId: req.id,
        reviewerRoleId: "reviewer-qa",
        attemptId: "att-e2e-rev",
        payload: {
          candidateDigest: req.candidate!.candidateDigest,
          passed: true,
          summary: "E2E independent review passed",
          findings: [],
          specCoverage: [{ criterionId: "AC-1", covered: true, note: "Verified" }],
        },
      });
    });

    await main.getByRole("button", { name: "合并并交付" }).click();
    await expect(main.getByRole("button", { name: "确认完成" })).toBeEnabled();

    // Capture Dark & Light theme screenshots at settled confirmation stage
    await settleAnimations();
    await main.screenshot({ path: testInfo.outputPath("x-agent-2-dark-confirm.png") });
    await main.evaluate(() => {
      document.body.dataset.theme = "default-light";
    });
    await expect(main.locator("body")).toHaveAttribute("data-theme", "default-light");
    await settleAnimations();
    await main.screenshot({ path: testInfo.outputPath("x-agent-2-light-confirm.png") });
    await main.evaluate(() => {
      document.body.dataset.theme = "default-dark";
    });

    // 8) Explicit user Confirm Complete -> archives & writes 3-tier memory
    await main.getByRole("button", { name: "确认完成" }).click();
    await expect(main.getByText("已归档").first()).toBeVisible();

    // 9) Right panel: check Memory tab & Godot 4.7 built-in Docs search
    await main.locator(".orch-right").getByRole("tab", { name: "记忆" }).click();
    await expect(main.locator(".orch-right").getByText("需求完成：添加土狼时间跳跃")).toBeVisible();

    await main.locator(".orch-right").getByRole("tab", { name: "文档" }).click();
    await main.getByPlaceholder("检索 Godot 4.7 文档...").fill("CharacterBody2D");
    await main.getByPlaceholder("检索 Godot 4.7 文档...").press("Enter");
    await expect(main.locator(".orch-right .orch-req-item").first()).toBeVisible();

    // 10) Seamless rollback to legacy 1.x single-session UI
    await main.getByTestId("return-legacy-btn").click();
    await expect(main.locator(".chat-header h1")).toHaveText("开始新的创作");
  } finally {
    await app.close();
  }
});
