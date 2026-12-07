/**
 * Vitest 配置 —— 覆盖 ROADMAP 1.1 里程碑。
 *
 * node 环境（主进程核心模块 + 纯逻辑 renderer lib 测试）。
 * 命名约定：`*.test.ts` 走 Vitest，`scripts/test-*.ts` 为离线断言脚本，
 * `npm test` 仅串联离线断言，Vitest 由 `test:unit` / `test:coverage` 单独运行。
 * 0.4.0 起不再双重覆盖：cwd-sandbox / usage-store /
 * godot-rpc-bridge / shadow-checkpoints 已由 Vitest 独占。
 */
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: [
      "electron/**/*.test.ts",
      "shared/**/*.test.ts",
      "src/**/*.test.ts",
    ],
    // shadow-checkpoints 跑真实 git 操作（init/commit/diff），CI 慢时段 + coverage
    // 模式下 5s 不够。15s 是经验值，本地通常 2-3s，CI 给到 3-5x 余量。
    testTimeout: 15000,
    // 跳过 React 组件渲染测试 —— vitest 跑的是 node 环境, 没有 jsdom.
    // ComposerAttachments.test.tsx 留在仓库作为手测脚手架; 核心逻辑 (file
    // → ImageContent, 4 张 / 4MB / mimeType 校验) 由 src/lib/file-attachment.test.ts
    // 覆盖.
    exclude: [
      "src/components/ComposerAttachments.test.tsx",
    ],
    coverage: {
      provider: "v8",
      reporter: ["text", "html", "json-summary"],
      reportsDirectory: "./coverage",
      // 门槛仅作用于首批核心模块；后续逐步扩展。
      include: [
        "electron/agent/cwd-sandbox.ts",
        "electron/agent/project-fs.ts",
        "electron/agent/usage-store.ts",
        "electron/agent/shadow-checkpoints.ts",
        "electron/agent/retract-orchestrator.ts",
        "electron/agent/godot-rpc-bridge.ts",
        "shared/godot-rpc.ts",
        "shared/mode-tools.ts",
        "shared/mode-prompt.ts",
        "shared/agent-instructions.ts",
        "electron/agent/truncation-recovery.ts",
        "electron/agent/lib/path-boundary.ts",
        "electron/agent/lib/atomic-write.ts",
        "electron/agent/lib/store.ts",
        "electron/agent/prefs.ts",
        "electron/agent/pi-settings.ts",
        "electron/agent/provider-persist.ts",
        "electron/agent/provider-pi-sync/pi-auth-port.ts",
        "electron/agent/provider-pi-sync/pi-models-port.ts",
        "electron/agent/external-url.ts",
        "electron/agent/public-http.ts",
        "electron/agent/apply-tools.ts",
        "electron/agent/session-mode/goal-controller.ts",
        "electron/agent/session-mode/goal-evaluator.ts",
        "electron/agent/session-mode/goal-journal.ts",
        "electron/boot/diagnostics.ts",
        "electron/boot/diagnostic-operations.ts",
        "shared/diagnostic-feedback.ts",
        "electron/boot/window-geometry.ts",
        "src/lib/renderer-failures.ts",
        "shared/orchestration/schema.ts",
        "shared/orchestration/presets.ts",
        "electron/connectors/connector-contract.ts",
        "electron/connectors/windows-process.ts",
        "electron/connectors/offline-simulator.ts",
        "electron/connectors/jsonrpc-stdio.ts",
        "electron/connectors/acp-client.ts",
        "electron/knowledge/godot-docs-service.ts",
        "electron/orchestration/store.ts",
        "electron/orchestration/circuit-breaker.ts",
        "electron/orchestration/policy-engine.ts",
        "electron/orchestration/discussion-router.ts",
        "electron/orchestration/memory-manager.ts",
        "electron/orchestration/mcp-control-plane.ts",
        "electron/orchestration/orchestrator-runtime.ts",
        "electron/workspaces/short-path.ts",
        "electron/workspaces/workspace-manager.ts",
        "electron/workspaces/delivery-manager.ts",
        "electron/verification/godot-save-isolation.ts",
        "electron/verification/godot-runtime-harness.ts",
        "electron/verification/godot-verifier.ts",
      ],
      thresholds: {
        lines: 60,
        functions: 55,
        branches: 50,
        statements: 60,
      },
    },
    // 与 electron-vite 同步别名
    alias: {
      "@shared": new URL("./shared/", import.meta.url).pathname,
      "@/": new URL("./", import.meta.url).pathname,
    },
  },
});
