<h1 align="center">X-agent</h1>

<p align="center">面向 Godot 4 的桌面 AI 开发助手</p>

<p align="center">
  <a href="https://github.com/Fromlan/X-agent/releases/latest"><img src="https://img.shields.io/github/v/release/Fromlan/X-agent?label=latest" alt="最新版本"/></a>
  <img src="https://img.shields.io/badge/platform-Windows%2010%2F11-blueviolet" alt="Windows 10/11"/>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/Fromlan/X-agent" alt="MIT License"/></a>
</p>

<p align="center">
  <a href="https://github.com/Fromlan/X-agent/releases/latest">下载</a> ·
  <a href="#开始使用">开始使用</a> ·
  <a href="#功能">功能</a> ·
  <a href="#从源码运行">开发</a> ·
  <a href="https://github.com/Fromlan/X-agent/issues">反馈</a> ·
  <a href="README.en.md">English</a>
</p>

本分支仅提供多 Agent 协作工作台。X-agent 负责管理需求、分配任务、记录决策和验证交付，推理由本机外部工具执行。旧版单会话历史保留在磁盘上，工作台不会自动导入。

## 开始使用

1. 点击「选择工程」。Godot 工程请选择包含 `project.godot` 的目录。
2. 在右栏「体检」检查环境，在「团队」确认角色绑定。真实任务需要先安装并登录对应的 Codex、Claude Code 或 DeepSeek Harness。离线试用可选择模拟器。
3. 按 **Ctrl+N** 或点击「新建需求」，在中央填写标题、目标和验收条件，选择执行轨道后按 **Ctrl+Enter** 加入队列。
4. 在「讨论」推进当前阶段。按提示选择方案、批准计划，工作台会在批准成功后打开「任务」。派发就绪任务，在「验收」检查结果并交付，试玩后点击「确认完成」归档。

![协作工作台中的方案选择、需求队列与团队配置](docs/screenshots/collaboration-workbench.png)

## 功能

- **切换工作区**。中央顶栏两端的按钮可收起或展开「需求队列」和「团队与工具」。窄窗口一次只展示一个侧栏。点击进度条可查看对应页面，不会执行审批或交付。
- **查找需求**。在左栏按标题、描述、状态或编号搜索，范围包括尚未展开的记录。只剩一个结果时按 **Enter** 打开，按 **Esc** 清空搜索。
- **保留草稿**。在新建表单内按 **Esc** 收起。普通需求和热修分别保留标题、描述，负责人指令按需求独立保存。提交失败可直接修改重试。草稿仅保存在内存中，切换工程、刷新或退出后会清空。
- **紧急热修**。点击「热修」先查看将被搁置的需求，确认「开始热修」后插队执行。需要继续原任务时，在「已搁置」中选择「恢复原需求」。
- **发送指令**。在讨论输入框按 **Ctrl+Enter** 发送补充内容。需要负责人执行下一步时，点击「推进当前阶段」。
- 通过「设置」或 Ctrl+, 调整外观、查看诊断、管理 Godot 引擎和编辑器工具权限。内置的 **27 个 Godot 工具** 默认关闭。
- 协作数据默认保存在 `%USERPROFILE%\.x-agent\`，可用 `X_AGENT_2_HOME` 指定其他目录。项目记忆保存在工程的 `.x-agent\memory\` 下。

## 安全与隐私

外部工具遵循各自的认证与计费规则。运行前请确认项目、成员权限与工具绑定，交付前检查候选工程的验证结果。桌面偏好和 Godot 连接配置继续使用原有位置。详见[协作设计与验收说明](docs/x-agent-2-production.md)。

## 从源码运行

开发和 CI 目前均以 Windows 为准，需要 Node.js 24+ 和 Git for Windows。依赖与锁文件位于 `apps/desktop`，在 PowerShell 中运行：

```powershell
git clone https://github.com/Fromlan/X-agent.git
cd X-agent/apps/desktop
npm ci
npm run dev
```

在 `apps/desktop` 目录执行检查：

```powershell
npm run typecheck
npm run lint
npm test
npm run test:coverage
npm run build
npm run test:e2e
```

真实 Godot 集成测试需要将 `$env:GODOT_BIN` 设为 Godot 4.7.2 console 可执行文件的绝对路径，再运行 `npm run test:godot`。文档修改还需在仓库根目录运行 `npm run doc:drift` 和 `npm run test:doc-drift`。

仓库中的 `apps/desktop` 是 Electron 客户端，`packages/godot-editor-rpc` 是 Godot 插件，`packages/godot-pi` 是原生技能包。架构与开发约定见 [CLAUDE.md](CLAUDE.md)，贡献流程见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 反馈与贡献

遇到问题或有功能建议，可以提交 [Issue](https://github.com/Fromlan/X-agent/issues)。请附上版本、Godot 版本、所用模型与复现步骤。「设置 → 通用 → 诊断与反馈」可以预览、导出本地诊断信息或复制反馈摘要；诊断不包含对话、源码、路径和密钥，也不会自动上传。

欢迎提交 PR。较大的改动请先开 Issue 讨论，参与前请阅读 [贡献指南](CONTRIBUTING.md) 和 [行为准则](CODE_OF_CONDUCT.md)。版本变化见 [更新日志](CHANGELOG.md)，后续计划见 [路线图](docs/roadmap.md)。

联系：[fromlan@qq.com](mailto:fromlan@qq.com) · QQ 群：`1074500101`

## 致谢与许可

X-agent 基于 [Pi SDK](https://pi.dev) 构建，使用 [thinking-orbs](https://github.com/JakubAntalik/thinking-orbs) 状态动画，Godot 知识库整理自 [Godot 官方文档](https://docs.godotengine.org/)。

本项目采用 [MIT License](LICENSE)。
