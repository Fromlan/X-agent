/** Verify static rules catch actual syntax and renderer imports without flagging comments. */
import { expect, it } from "vitest";
import { lintSource, lintStyles } from "../scripts/lint-project";

it.each([
  'export { readFile } from "node:fs";',
  'export * from "fs/promises";',
  'export * as api from "electron";',
  'export type { Agent } from "@earendil-works/pi-ai";',
  'import fs = require("fs");',
  'type T = import("node:fs").Stats;',
  'type T = typeof import("electron/renderer");',
  'import("electron/main");',
  'import(`node:path`);',
  'require(`elect${"ron"}`);',
  'require("node:" + "fs");',
])("checks static module references once in the renderer only: %s", (source) => {
  expect(lintSource("src\\widget.ts", source)).toEqual([expect.stringContaining("renderer-process-boundary")]);
  expect(lintSource("electron/main.ts", source)).toEqual([]);
});

it("preserves source locations across a large barrel and ignores unrelated names", () => {
  const barrel = Array(500).fill('export * from "node:fs";').join("\n");
  const errors = lintSource("src/index.ts", barrel);
  expect(errors).toHaveLength(500);
  errors.forEach((error, i) => expect(error).toContain(`src/index.ts:${i + 1}:1 `));
  expect(lintSource("src/index.ts", 'export * from "electron-store"; import "fs-extra"; export * from "@shared/ipc"; import(`./${name}`);')).toEqual([]);
});

it("checks theme declarations without matching comments, selectors or relative colors", () => {
  const path = "src/styles/app.css";
  expect(lintStyles(path, "#abc { /* color: #fff */ color: oklch(from var(--accent) l c h / 0.5); border-radius: var(--radius-control); }")).toEqual([]);
  expect(lintStyles(path, "a { color: #fff; background: rgb(1 2 3); font-weight: 600; border-radius: 9px; box-shadow: 1px 2px black; }")).toHaveLength(5);
  expect(lintStyles("src\\styles\\themes.css", ":root { --text: #fff; }")).toEqual([]);
});
it("catches debugger, dynamic execution and renderer Node access", () => {
  expect(lintSource("src/widget.ts", 'import fs from "node:fs"; debugger; eval("x"); new Function("x");')).toHaveLength(4);
  expect(lintSource("src/widget.ts", 'const fs = await import("node:fs");')).toHaveLength(1);
});
it("accepts main-process Node imports and ignores comments and literal examples", () => {
  expect(lintSource("electron/worker.ts", 'import fs from "node:fs"; // debugger;\nconst s = "eval(x)";')).toEqual([]);
  expect(lintSource("src/widget.ts", 'import { x } from "@shared/ipc";')).toEqual([]);
});

it.each(["node:fs", "fs", "electron", "@earendil-works/pi-coding-agent"])("rejects renderer dynamic imports of %s", (module) => {
  expect(lintSource("src/widget.ts", `const dependency = await import("${module}");`)).toHaveLength(1);
});

it("accepts main-process and shared renderer dynamic imports", () => {
  expect(lintSource("electron/worker.ts", 'const fs = await import("node:fs");')).toEqual([]);
  expect(lintSource("src/widget.ts", 'const ipc = await import("@shared/ipc");')).toEqual([]);
});
