# @x-agent/godot-pi

X-agent **原生 Pi Package**：通用工程核（Core）+ Godot 4 领域技能、prompts、轻量 extension。

协作工作台通过本地知识服务读取 Godot 文档。下列安装方式适用于独立 Pi CLI。

## 安装

```bash
pi install /绝对路径/X-agent/packages/godot-pi
```

## 内容

| 类型 | 名称 |
|---|---|
| Skills · Core | `x-grill`、`x-diagnose`、`x-tdd`、`x-change-brief`、`x-handoff`、`x-glossary`、`x-review`、`x-safe-edit` |
| Skills · Godot | 见下表 |
| Prompt | `/x-next`、`/godot-next` |
| Extension | `godot_detect_project` 工具、`/godot-rpc-status` 命令 |

### Skills · Core（始终索引）

| Skill | 用途 |
|---|---|
| `x-grill` | 一次一问对齐决策 |
| `x-diagnose` | 单会话诊断循环 |
| `x-tdd` | red-green-refactor |
| `x-change-brief` | 对话收成本地改动简报 |
| `x-handoff` | 会话交接文档 |
| `x-glossary` | 维护 `docs/context.md` 术语 |
| `x-review` | 单代理 Standards / Spec 审查 |
| `x-safe-edit` | 小步可逆编辑 + 验证 |

### Skills · Godot

| Skill | 用途 |
|---|---|
| `godot-docs-4-7` | Godot 4.7 官方文档蒸馏知识库（节点选型 / 场景结构 / GDScript / 渲染与物理 / 多人 / 导出） |

有关实时编辑器连接，请参阅 [Godot RPC 插件](../godot-editor-rpc)。
