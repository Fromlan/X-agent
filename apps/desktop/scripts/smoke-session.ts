/** Prove that a real model can discover a fresh file through the read-only Pi tool. */
import { verifyModel } from "./smoke-model";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

// Use an unpredictable filename so a canned answer cannot pass the tool check.
const fixture = process.argv[2] ? undefined : mkdtempSync(join(tmpdir(), "x-agent-smoke-"));
const cwd = fixture ?? resolve(process.argv[2]);
const filename = `scene-${randomUUID()}.tscn`;
try {
  if (fixture) writeFileSync(join(cwd, filename), "[gd_scene format=3]\n");
  await verifyModel(cwd, "请调用 ls 工具列出当前目录（.）的顶层文件，只回答完整文件名，保留扩展名。", fixture ? filename : undefined);
} finally {
  if (fixture) rmSync(fixture, { recursive: true, force: true });
}
