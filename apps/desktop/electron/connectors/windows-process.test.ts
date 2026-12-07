/**
 * Vitest suite for P0-02: Windows process hosting, Chinese/space paths, shim resolution,
 * process-tree termination, silent heartbeat timeout, pid+createTime reconciliation, and log redaction.
 */
import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  ManagedProcess,
  getProcessCreateTime,
  isPidAlive,
  reconcileOrphanProcesses,
  redactSensitiveText,
  resolveWindowsExecutable,
} from "./windows-process";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup races on Windows
    }
  }
});

describe("P0-02 Windows process manager", () => {
  it("redacts API keys, bearer tokens, and secret JSON fields", () => {
    const raw =
      'ANTHROPIC_API_KEY=sk-ant-abc12345678901234567890 Bearer eyJhbGciOiJIUzI1NiJ9.payload {"token":"supersecretvalue123"}';
    const clean = redactSensitiveText(raw);
    expect(clean).not.toContain("sk-ant-abc12345678901234567890");
    expect(clean).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(clean).not.toContain("supersecretvalue123");
    expect(clean).toContain("[REDACTED]");
  });

  it("resolves Windows npm .cmd/.ps1 shims directly to node entry script", () => {
    const base = mkdtempSync(join(tmpdir(), "xagent-shim-"));
    tempDirs.push(base);
    const binDir = join(base, "node_modules", "@demo", "cli");
    mkdirSync(binDir, { recursive: true });
    const entry = join(binDir, "index.js");
    writeFileSync(entry, "console.log('ok');\n", "utf8");

    const cmdPath = join(base, "demo.cmd");
    const ps1Path = join(base, "demo.ps1");
    writeFileSync(
      cmdPath,
      '@ECHO off\r\n"%_prog%" "%dp0%\\node_modules\\@demo\\cli\\index.js" %*\r\n',
      "utf8",
    );
    writeFileSync(ps1Path, "# ps1 shim\n", "utf8");

    const resolvedFromCmd = resolveWindowsExecutable(cmdPath);
    const resolvedFromPs1 = resolveWindowsExecutable(ps1Path);

    if (process.platform === "win32") {
      expect(resolvedFromCmd.resolvedFromShim).toBe(true);
      expect(resolvedFromCmd.prefixArgs).toEqual([entry]);
      expect(resolvedFromPs1.resolvedFromShim).toBe(true);
      expect(resolvedFromPs1.prefixArgs).toEqual([entry]);
    }
  });

  it("handles Chinese and space directory paths and exact argument boundaries", async () => {
    const base = mkdtempSync(join(tmpdir(), "xagent-winproc-"));
    tempDirs.push(base);
    const chineseDir = join(base, "测试 项目", "子 目录");
    mkdirSync(chineseDir, { recursive: true });

    const lines: string[] = [];
    const argWithSpaces = "中文 参数 & special | chars";
    const proc = new ManagedProcess({
      executable: process.execPath,
      args: [
        "-e",
        "console.log(JSON.stringify({ cwd: process.cwd(), arg: process.argv[1] }))",
        argWithSpaces,
      ],
      cwd: chineseDir,
      onStdoutLine: (l) => lines.push(l),
    });

    const exit = await proc.waitForExit();
    expect(exit.exitCode).toBe(0);
    expect(lines.length).toBe(1);
    const parsed = JSON.parse(lines[0]!) as { cwd: string; arg: string };
    expect(parsed.cwd.toLowerCase()).toBe(chineseDir.toLowerCase());
    expect(parsed.arg).toBe(argWithSpaces);
  });

  it("detects silent heartbeat timeout and terminates entire process tree including grandchild", async () => {
    const lines: string[] = [];
    let silentTriggered = false;

    const childScript = `
      const { spawn } = require('node:child_process');
      const grand = spawn(process.execPath, ['-e', 'setInterval(() => {}, 10000)'], { stdio: 'ignore' });
      console.log('GRAND_PID:' + grand.pid);
      setInterval(() => {}, 10000);
    `;

    const proc = new ManagedProcess({
      executable: process.execPath,
      args: ["-e", childScript],
      cwd: process.cwd(),
      silentTimeoutMs: 250,
      onStdoutLine: (l) => lines.push(l),
      onSilentTimeout: () => {
        silentTriggered = true;
      },
    });

    // Wait for grandchild PID report and silent timeout
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && (!silentTriggered || lines.length === 0)) {
      await new Promise((r) => setTimeout(r, 40));
    }

    expect(lines.length).toBeGreaterThan(0);
    const grandPid = Number(lines[0]!.replace("GRAND_PID:", ""));
    expect(Number.isInteger(grandPid) && grandPid > 0).toBe(true);
    expect(isPidAlive(grandPid)).toBe(true);
    expect(silentTriggered).toBe(true);

    await proc.terminate(200);
    // Give Windows a brief moment to release process handle table entries
    await new Promise((r) => setTimeout(r, 150));
    expect(isPidAlive(proc.pid!)).toBe(false);
    expect(isPidAlive(grandPid)).toBe(false);
  });

  it("reconciles orphans safely using pid + processCreateTime (skips PID reuse mismatch)", async () => {
    const proc = new ManagedProcess({
      executable: process.execPath,
      args: ["-e", "setInterval(() => {}, 10000)"],
      cwd: process.cwd(),
    });
    const pid = proc.pid!;
    const realCreateTime = await getProcessCreateTime(pid);

    // Mismatched createTime must NOT kill the running process
    const skipped = await reconcileOrphanProcesses([
      {
        attemptId: "att-reused",
        pid,
        processCreateTime: "1999-01-01T00:00:00.0000000Z",
      },
    ]);
    expect(skipped[0]!.matchedCreateTime).toBe(false);
    expect(isPidAlive(pid)).toBe(true);

    // Matching createTime MUST terminate the orphan
    const reaped = await reconcileOrphanProcesses([
      {
        attemptId: "att-real-orphan",
        pid,
        processCreateTime: realCreateTime,
      },
    ]);
    expect(reaped[0]!.cleaned).toBe(true);
    await proc.waitForExit();
    expect(isPidAlive(pid)).toBe(false);
  });
});
