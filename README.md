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

1. 在 Windows 上启动客户端，选择工程目录。Godot 项目请选择包含 `project.godot` 的目录。
2. 在团队面板检查环境和角色绑定。真实任务需要提前安装并登录对应的 Codex、Claude Code 或 DeepSeek Harness。模拟器用于离线验证流程。
3. 点击「新建需求」，填写目标与验收条件，选择执行轨道并加入队列。
4. 按工作台提示推进阶段，审阅方案和计划。验收并交付后，点击「确认完成」归档。

## 功能

- 左栏管理工程、需求队列和紧急热修。中间区域用于团队讨论、任务派发和验收。右栏可查看团队配置、记忆与 Godot 文档。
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
