# 工作台交互设计

## 视觉层次

让当前需求和下一步操作最醒目。侧栏和工具记录使用较低对比度。强调色用于选择、焦点和状态。错误同时提供文字或形状提示。图标采用 lucide-react，避免使用 emoji 代替控件。

[主题变量](../apps/desktop/src/styles/themes.css) · [样式检查](../apps/desktop/scripts/lint-project.ts) · [主题回归](../apps/desktop/e2e/appearance-themes.spec.ts)

## 布局与反馈

小窗口优先保留任务名称、进度和关键操作，再收起辅助图标和次要面板。浮层关闭后将焦点交还触发控件。拖动和流式输出直接更新，动效只用来交代变化来源。

用控件状态表达默认值，只在影响当前操作时补充说明。错误提示指出可采取的下一步，内部参数和实现细节留给诊断视图。

[焦点与输入法](../apps/desktop/e2e/workbench-focus.spec.ts) · [Windows 缩放与诊断入口](../apps/desktop/e2e/diagnostics-layout.spec.ts)
