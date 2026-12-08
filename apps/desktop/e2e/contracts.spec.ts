/** Check the actual Electron bridge, including the absence of old conversation channels. */
import { test, expect } from "@playwright/test";
import { launchApp } from "./helpers";

test("仅暴露协作和桌面服务", async () => {
  const { app, main } = await launchApp();
  try {
    const report = await main.evaluate(async () => ({
      keys: Object.keys(window.xAgent).sort(),
      workspace: Object.keys(window.xAgent.workspace).sort(),
      collaboration: Object.keys(window.xAgent.orchestration),
      state: (await window.xAgent.appReport.getDiagnosticSnapshot()).state,
    }));
    expect(report.keys).toEqual(["appReport", "files", "godot", "notifyAppReady", "orchestration", "prefs", "updates", "workspace"]);
    expect(report.workspace).toEqual(["controlWindow", "getWindowInfo"]);
    expect(report.collaboration).toEqual(expect.arrayContaining(["getSnapshot", "pickProject", "enqueueRequirement", "onSnapshot"]));
    expect(report.collaboration).not.toContain("setEnabled");
    expect(report.state).toMatchObject({ mode: "collaboration", status: "idle", sessionActive: false });
  } finally { await app.close(); }
});
