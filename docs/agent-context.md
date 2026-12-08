# 排查协作工作台的模型输入

核对[编排器](../apps/desktop/electron/orchestration/orchestrator-runtime.ts)发出的角色请求、外部工具自行加载的内容、工具实际读取的文件。三者分别取证。界面显示的历史消息、可用文件目录和技能名称都不能证明正文进入模型。

独立审查需核对候选摘要、验收标准和证据是否对应同一版本。实现者的解释会影响判断。排查时可从 [审查隔离测试](../apps/desktop/electron/orchestration/orchestrator-e2e-invariants.test.ts) 和 [MCP 访问控制](../apps/desktop/electron/orchestration/mcp-control-plane.ts) 入手。

工作台可通过[本地知识服务](../apps/desktop/electron/knowledge/godot-docs-service.ts)检索 Godot 文档。外部工具的上下文加载规则由各自的客户端决定。[Pi 扩展包](pi-plugin-guide.md)另行分发。
