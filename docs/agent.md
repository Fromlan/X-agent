# 开发与验证速查

本页维护技术栈、UI 文案约定、验证命令和查阅入口。编码边界见 [AGENTS.md](../AGENTS.md)，协作与发布流程见 [CLAUDE.md](../CLAUDE.md)，模型上下文规则见 [agent-context.md](agent-context.md)。本页不会自动进入模型上下文。

## 技术栈

依赖声明以 [apps/desktop/package.json](../apps/desktop/package.json) 为准，实际安装版本由同目录锁文件确定；以下声明由 `npm run doc:drift` 核对。

- electron-vite ^6.0.0
- Vite ^8.3.5
- @earendil-works/pi-coding-agent ^1.8.0
- Electron 43、React 19、TypeScript 7；开发环境 Node.js 24+。
- 当前开发与发布平台为 Windows；真实编辑器集成检查固定 Godot 4.7.2。

## UI 文案

- 界面默认只保留简短的操作标签、必要状态和错误提示，不堆叠解释段落。
- 不在中文标签后重复内部工具名、API 参数、请求机制或生效时机；这些内容放入开发文档。
- 默认值由控件状态表达；仅在影响当前操作时提供简短提示，禁用原因可按需通过悬浮提示展示。
- 新增或修改 UI 时先删减冗余文案，详细设计规范见 [设计系统](design.md)。

## 验证命令

安装、类型检查与应用测试均在 `apps/desktop` 运行。根目录仅提供转发脚本，没有 `test` 脚本。

| 命令 | 验证内容 | 条件 |
|---|---|---|
| `npm install` | 安装应用依赖 | 锁文件位于当前目录；CI 使用 `npm ci` |
| `npm run typecheck` | 主进程与 renderer 两套 TypeScript 检查，含未使用声明检查 | 无需模型认证 |
| `npm run lint` | Babel AST 规则与发布工作流门禁 | 无需模型认证 |
| `npm test` | 离线断言与技能目录校验 | 无需模型认证 |
| `npm run test:unit` | Vitest 单元测试 | 与离线断言脚本分开执行 |
| `npm run test:coverage` | Vitest 与覆盖率门槛 | CI 必跑 |
| `npm run build` | 构建 Electron 应用 | E2E 的前置步骤 |
| `npm run test:e2e` | Playwright Electron 业务与界面回归 | 先构建 |
| `npm run test:godot` | 真实 Godot 插件、RPC、场景和脚本检查 | PowerShell 的 `$env:GODOT_BIN` 指向 Godot 4.7.2 console 可执行文件；缺少环境明确失败 |

`npm test` 当前为 25 个 test-* + 0 个 measure-context-baseline + 1 个 godot-pi/scripts/check-skills.mjs = 26 步串联。完整顺序只维护在 `package.json:scripts.test`。

测试文件分两类：`scripts/test-*.ts` 是独立离线断言脚本；`*.test.ts` 属于 Vitest。单独运行 renderer 相关离线脚本时，沿用 `scripts.test` 中的 `--tsconfig=tsconfig.web.json` 参数。

文档修改在仓库根目录执行 `npm run doc:drift` 与 `npm run test:doc-drift`。

### 协作工作台回归

在 `apps/desktop` 中先执行 `npm run build`，再执行 `npm run test:e2e -- workbench-focus orchestration-2-0 diagnostics-layout`。Playwright 使用隔离的临时用户目录。

| 测试入口 | 核对内容 |
|---|---|
| `e2e/workbench-focus.spec.ts` | 900 × 600 窗口、侧栏切换、中文输入法、草稿隔离和提交失败。用 3,600 条合成归档记录验证首批 30 条、展开至 60 条、搜索末条并打开。 |
| `e2e/orchestration-2-0.spec.ts` | 离线模拟团队从建需求到确认交付、归档、文档检索与重载。 |
| `e2e/diagnostics-layout.spec.ts` | Windows 三档缩放下的设置与诊断入口、窗口遮挡和异常恢复。 |
| `electron/orchestration/orchestrator-e2e-invariants.test.ts` | Vitest 验证活动需求选择、快照读取次数和调度约束。运行 `npm run test:unit -- orchestrator-e2e-invariants`。 |

队列测试统计渲染行数，快照测试统计存储调用次数。实际响应时间、外部模型耗时和交付效率需单独测量。

### 真实模型验证

以下两项会请求实际模型并产生用量，默认使用 Pi 可用列表中的第一个模型。可通过 `X_AGENT_SMOKE_MODEL` 指定 `provider/model`。一次性使用 DeepSeek 时可由凭据管理工具注入进程环境变量 `X_AGENT_SMOKE_DEEPSEEK_KEY`，仅用于官方 API，不读取自定义模型地址，不覆盖本机认证。不要把密钥写进脚本或命令历史。

- 在仓库根目录运行 `npm run desktop:smoke`。默认创建临时目录，要求模型调用 `ls` 并复述随机文件名，完成后清理。显式传入目录会将其中的文件名发往模型服务。
- 在 `apps/desktop` 设置好 `GODOT_BIN` 后运行 `npm run test:godot -- --live-model`。模型仅使用 `godot_get_scene_tree` 读取临时工程，必须答出随机根节点名。常规 `test:godot` 不请求模型。

未认证、工具未成功调用、回答为空或未命中随机值均视为失败。验证使用内存会话，不加载项目指令和用户扩展。

## 运行与打包

| 根目录命令 | 用途 |
|---|---|
| `npm run desktop:dev` | 启动开发应用，renderer 固定使用 `127.0.0.1:5173` |
| `npm run desktop:debug` | 启动开发应用并启用调试日志 |
| `npm run desktop:dist` | 生成 Windows NSIS 安装包 |
| `npm run release:prepare -- X.Y.Z` | 准备版本与更新说明 |
| `npm run release:notes -- X.Y.Z` | 预览 GitHub Release 正文 |
| `npm run release:test-changelog` | 校验更新说明抽取 |

`dev` / `debug` 启动前会调用 Electron 官方安装程序，检查当前依赖版本的运行时；缺少二进制或路径文件时自动下载并校验，完整安装则直接通过。首次下载需要网络。

本地产物用于验证；正式发布源是 CI 的 GitHub Release。不提交 `apps/desktop/release/`、`out/`、测试产物或本机认证数据。

## 按问题查阅

| 内容 | 入口 |
|---|---|
| 产品能力与使用步骤 | [中文 README](../README.md)、[English README](../README.en.md) |
| 编码前必须知道的边界 | [AGENTS.md](../AGENTS.md) |
| 分支、提交、PR 与发布 | [CLAUDE.md](../CLAUDE.md)、[贡献指南](../CONTRIBUTING.md) |
| 会话、模式、供应商等概念 | [领域词表](context.md) |
| 上下文加载、技能与压缩 | [Agent 上下文说明](agent-context.md) |
| Godot 安装、连接与工具 | [Godot 插件说明](../packages/godot-editor-rpc/README.md) |
| Pi 扩展与内置技能包 | [Pi 扩展指南](pi-plugin-guide.md)、[godot-pi](../packages/godot-pi/README.md) |
| UI 主题与布局 | [设计系统](design.md) |
| 2.0 多 Agent 方案与验收 | [X-agent 2.0 制作方案](x-agent-2-production.md) |
| 日常维护与分支清理 | [维护说明](maintenance.md) |
