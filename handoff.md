# X-agent 交接 · 2026-12-07

## 版本与交付

本轮以 [v0.7.1](https://github.com/Fromlan/X-agent/releases/tag/v0.7.1) 后的 `44edecc` 为基线，准备 Windows x64 0.7.2 候选版。对应变更见 [更新说明](CHANGELOG.md)。候选包仅供验证，正式版本以 [GitHub Releases](https://github.com/Fromlan/X-agent/releases) 为准。

## 关键路径

- 桌面入口在 `apps/desktop`。React 经受限 preload 调用主进程的 IPC 分面。Pi、认证、项目文件、检查点和 Godot 连接均由主进程管理。设置页首次打开时加载。
- 发送由 `session-prompt.ts` 保护检查点和 Pi 预检。撤回由 `retract-orchestrator.ts` 核实当前分支，中止时先等结算，再与会话替换串行执行文件恢复。测试需要覆盖未被助手修改的用户文件。
- Godot 工具经共享请求校验和 `godot-rpc-bridge.ts` 访问本地编辑器。按项目选路，只有收到请求的已鉴权连接能完成该请求。插件在 `packages/godot-editor-rpc`，内置技能在 `packages/godot-pi`。
- [领域词表](docs/context.md) 说明会话类型和模式的差异。[开发速查](docs/agent.md) 记录复验命令，敏感问题按 [安全策略](SECURITY.md) 处理。

## 验收依据与剩余工作

| 关注点 | 当前证据 | 后续检查 |
|---|---|---|
| 编辑器反馈 | 对照 [Godot MCP Bridge](https://github.com/letsagents/godot-mcp) 的运行反馈流程，已用 DeepSeek 和 Godot 4.7.2 联测随机场景树读取。另已验证脚本错误定位、设置读回、重连 | 读回场景结构无法确认画面正确。真实项目的运行画面与交互仍需单独验证 |
| 恢复能力 | 对照 [Cline 检查点](https://docs.cline.bot/core-workflows/checkpoints)，已覆盖按用户回合预览、撤回、保留用户独立修改和恢复会话 | 当前粒度是用户回合。逐工具检查点及仅恢复文件仍是候选方向，需评估大项目的存储和延迟 |
| 性能 | 同机生产构建，渲染入口 JS 从 1,947.30 kB 降至 1,793.19 kB。打包应用已核验设置页面首次打开时加载 | 此数据衡量入口体积。启动时间和长会话开销需在固定设备和工程上重复测量 |
| 供应链 | 本轮 npm 生产审计零项。包含开发依赖时有 11 项中危，涉及打包链的 glob 和 minimatch | 升级打包链时重新审计并验证 NSIS。上游依赖采用修复版后评估撤销临时 overrides |
| 发布 | 本地候选包无签名，未改动认证配置或数据格式 | 按 [发布流程](CLAUDE.md) 核对当前 PR 的五项 CI 和审阅记录，维护者确认签名安排、合并及标签后，由发布流水线重建 |

具体任务以 [开放 PR](https://github.com/Fromlan/X-agent/pulls) 与 [Issues](https://github.com/Fromlan/X-agent/issues) 为准。合并其他依赖更新前需重新核对当前锁文件，避免覆盖本轮安全升级。
