import { describe, it, expect } from "vitest";
import {
  ALL_TOGGLEABLE_TOOLS,
  AVAILABLE_TOOLS,
  GODOT_TOOLS,
  WEB_TOOLS,
  type BuiltinToolName,
  type GodotToolName,
} from "./ipc";
describe("工具注册表 derive + boundary (主题 D C-306)", () => {
  it("AVAILABLE_TOOLS / GODOT_TOOLS 各自非空, 是 source-of-truth", () => {
    expect(AVAILABLE_TOOLS.length).toBeGreaterThan(0);
    expect(GODOT_TOOLS.length).toBeGreaterThan(0);
    // 命名约定: 内置工具无 godot_ 前缀
    for (const t of AVAILABLE_TOOLS) {
      expect(t.startsWith("godot_"), `内置工具不应有 godot_ 前缀: ${t}`).toBe(false);
    }
    // Godot 工具必须有 godot_ 前缀
    for (const t of GODOT_TOOLS) {
      expect(t.startsWith("godot_"), `Godot 工具必须有 godot_ 前缀: ${t}`).toBe(true);
    }
  });

  it("ALL_TOGGLEABLE_TOOLS = AVAILABLE ∪ Godot, 无重名", () => {
    const set = new Set<string>();
    for (const t of ALL_TOGGLEABLE_TOOLS) {
      expect(set.has(t), `ALL_TOGGLEABLE_TOOLS 有重名: ${t}`).toBe(false);
      set.add(t);
    }
    expect(ALL_TOGGLEABLE_TOOLS.length).toBe(AVAILABLE_TOOLS.length + WEB_TOOLS.length + GODOT_TOOLS.length);
  });

  it("BuiltinToolName / GodotToolName 类型与数组同步 (compile-time)", () => {
    // 这一行编译过即通过 — typecheck 已经覆盖.
    const builtin: BuiltinToolName = AVAILABLE_TOOLS[0];
    const godot: GodotToolName = GODOT_TOOLS[0];
    expect(typeof builtin).toBe("string");
    expect(typeof godot).toBe("string");
  });
});
