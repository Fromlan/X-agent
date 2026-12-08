# Windows 协作工作台开发

在 [apps/desktop](../apps/desktop/package.json) 运行 npm 脚本。环境与检查顺序见 [Windows CI](../.github/workflows/ci.yml)。真实编辑器检查读取 PowerShell 的 `$env:GODOT_BIN`，版本与校验值见 [安装脚本](../scripts/setup-godot.ps1)。

## 验证边界

离线模拟可验证调度、隔离和恢复。真实账号互操作、编辑器画面与手感需要分别验证。模型冒烟会产生用量，传入目录时会向模型发送文件名。优先使用脚本创建的临时工程。

[产品设计与待验证目标](x-agent-2-production.md) · [术语](context.md) · [模型输入](agent-context.md) · [交互设计](design.md) · [维护与发布](maintenance.md)
