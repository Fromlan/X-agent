/**
 * Windows-first process host for external CLI agents and verification runners.
 * Handles npm .cmd/.ps1 shim resolution, Chinese/space paths, heartbeat timeouts,
 * process-tree termination, pid+createTime orphan reconciliation, and log redaction.
 */
import { spawn, execFile, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, extname, resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export type ResolvedExecutable = {
  command: string;
  prefixArgs: string[];
  originalPath: string;
  resolvedFromShim: boolean;
  resolvedEntryPath?: string;
};

export type ManagedProcessOptions = {
  executable: string;
  args: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  silentTimeoutMs?: number;
  hardTimeoutMs?: number;
  onStdoutLine?: (line: string) => void;
  onStderrLine?: (line: string) => void;
  onSilentTimeout?: (elapsedMs: number) => void;
  onExit?: (info: { exitCode: number | null; signal: string | null }) => void;
};

export type OrphanCheckRecord = {
  attemptId: string;
  pid: number;
  processCreateTime?: string;
};

export type OrphanReconcileResult = {
  attemptId: string;
  pid: number;
  wasAlive: boolean;
  matchedCreateTime: boolean;
  cleaned: boolean;
  note: string;
};

const SECRET_PATTERNS: ReadonlyArray<{ re: RegExp; replacement: string }> = [
  { re: /\bsk-[A-Za-z0-9_-]{16,}\b/g, replacement: "sk-[REDACTED]" },
  { re: /\bsk-ant-[A-Za-z0-9_-]{16,}\b/g, replacement: "sk-ant-[REDACTED]" },
  { re: /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}\b/gi, replacement: "Bearer [REDACTED]" },
  {
    re: /\b(ANTHROPIC_API_KEY|OPENAI_API_KEY|DEEPSEEK_API_KEY|API_KEY|ACCESS_TOKEN|AUTH_TOKEN|X_AGENT_MCP_TOKEN)\s*([=:])\s*([^\s"',;]+)/gi,
    replacement: "$1$2[REDACTED]",
  },
  {
    re: /("(?:token|apiKey|api_key|secret|password|authorization)"\s*:\s*")([^"]+)(")/gi,
    replacement: "$1[REDACTED]$3",
  },
];

/** Scrub API keys, bearer tokens, and secret JSON fields before logging or diagnostics export. */
export function redactSensitiveText(input: string): string {
  let out = input;
  for (const { re, replacement } of SECRET_PATTERNS) {
    out = out.replace(re, replacement);
  }
  return out;
}

/**
 * Resolve Windows npm .cmd/.ps1 shims directly to `node <entry.js>` so we never need
 * `shell: true` (preventing EINVAL, cmd.exe quoting bugs, and orphaned grandchildren).
 */
export function resolveWindowsExecutable(executablePath: string): ResolvedExecutable {
  const originalPath = executablePath;
  if (process.platform !== "win32") {
    return {
      command: executablePath,
      prefixArgs: [],
      originalPath,
      resolvedFromShim: false,
    };
  }

  let candidate = executablePath;
  const ext = extname(candidate).toLowerCase();

  // If caller pointed at a PowerShell shim (e.g. dsh.ps1), check sibling .cmd first.
  if (ext === ".ps1") {
    const siblingCmd = candidate.slice(0, -4) + ".cmd";
    if (existsSync(siblingCmd)) {
      candidate = siblingCmd;
    }
  }

  if (extname(candidate).toLowerCase() === ".cmd" && existsSync(candidate)) {
    try {
      const content = readFileSync(candidate, "utf8");
      // Match standard npm cmd-shim target: "%dp0%\node_modules\...\bin.js"
      const match = content.match(/"%dp0%\\([^"]+\.(?:c?m?js))"/i);
      if (match?.[1]) {
        const shimDir = dirname(candidate);
        const entryPath = resolve(shimDir, match[1]);
        if (existsSync(entryPath)) {
          const siblingNode = resolve(shimDir, "node.exe");
          const nodeExe = existsSync(siblingNode) ? siblingNode : process.execPath;
          return {
            command: nodeExe,
            prefixArgs: [entryPath],
            originalPath,
            resolvedFromShim: true,
            resolvedEntryPath: entryPath,
          };
        }
      }
    } catch {
      // Fall through to raw executable handling.
    }
  }

  return {
    command: candidate,
    prefixArgs: [],
    originalPath,
    resolvedFromShim: false,
  };
}

/**
 * Safely execute a short-lived Windows/POSIX command (like `--version` or `--help`).
 * Resolves npm .cmd/.ps1 shims to Node directly, and falls back to `cmd.exe /d /s /c`
 * for custom .cmd/.bat scripts so Node 24 never throws `EINVAL`.
 */
export async function execWindowsSafe(
  executable: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {},
): Promise<{ stdout: string; stderr: string }> {
  const resolved = resolveWindowsExecutable(executable);
  const fullArgs = [...resolved.prefixArgs, ...args];
  const isCmdFallback =
    process.platform === "win32" &&
    !resolved.resolvedFromShim &&
    /\.(cmd|bat)$/i.test(resolved.command);
  const cmd = isCmdFallback ? process.env.ComSpec || "cmd.exe" : resolved.command;
  const cmdArgs = isCmdFallback ? ["/d", "/s", "/c", resolved.command, ...fullArgs] : fullArgs;
  const res = await execFileAsync(cmd, cmdArgs, {
    cwd: options.cwd,
    env: options.env,
    timeout: options.timeoutMs ?? 6000,
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
  });
  return { stdout: String(res.stdout ?? ""), stderr: String(res.stderr ?? "") };
}

/** Query the OS creation timestamp for a PID (Windows) so PID reuse cannot cause wrong kills. */
export async function getProcessCreateTime(pid: number): Promise<string | undefined> {
  if (!Number.isInteger(pid) || pid <= 0) return undefined;
  if (process.platform !== "win32") return undefined;
  try {
    const { stdout } = await execFileAsync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `(Get-Process -Id ${pid} -ErrorAction SilentlyContinue).StartTime.ToUniversalTime().ToString('o')`,
      ],
      { timeout: 3000, windowsHide: true },
    );
    const trimmed = stdout.trim();
    return trimmed || undefined;
  } catch {
    return undefined;
  }
}

/** Check if a PID is currently running on the host OS. */
export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    const code = (err as { code?: string } | null)?.code;
    return code === "EPERM";
  }
}

/**
 * Terminate an entire process tree on Windows via `taskkill /PID /T /F` (or POSIX process kill).
 * Only terminates PIDs explicitly launched by this host.
 */
export async function killProcessTree(pid: number): Promise<boolean> {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (!isPidAlive(pid)) return true;

  if (process.platform === "win32") {
    try {
      await execFileAsync("taskkill", ["/PID", String(pid), "/T", "/F"], {
        timeout: 5000,
        windowsHide: true,
      });
      return true;
    } catch {
      return !isPidAlive(pid);
    }
  }

  try {
    process.kill(pid, "SIGTERM");
  } catch {
    // ignore
  }
  await new Promise((r) => setTimeout(r, 300));
  if (isPidAlive(pid)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // ignore
    }
  }
  return !isPidAlive(pid);
}

/**
 * Reconcile persisted in-flight processes after a crash/restart.
 * Verifies PID + StartTime before reaping so a reused OS PID is never killed.
 */
export async function reconcileOrphanProcesses(
  records: readonly OrphanCheckRecord[],
): Promise<OrphanReconcileResult[]> {
  const results: OrphanReconcileResult[] = [];
  for (const rec of records) {
    if (!isPidAlive(rec.pid)) {
      results.push({
        attemptId: rec.attemptId,
        pid: rec.pid,
        wasAlive: false,
        matchedCreateTime: false,
        cleaned: true,
        note: "Process already exited before restart.",
      });
      continue;
    }

    const liveCreateTime = await getProcessCreateTime(rec.pid);
    if (rec.processCreateTime && liveCreateTime && liveCreateTime !== rec.processCreateTime) {
      results.push({
        attemptId: rec.attemptId,
        pid: rec.pid,
        wasAlive: true,
        matchedCreateTime: false,
        cleaned: true,
        note: `Skipped kill: PID ${rec.pid} was reused by another process (${liveCreateTime} != ${rec.processCreateTime}).`,
      });
      continue;
    }

    if (rec.processCreateTime && !liveCreateTime && process.platform === "win32") {
      results.push({
        attemptId: rec.attemptId,
        pid: rec.pid,
        wasAlive: true,
        matchedCreateTime: false,
        cleaned: false,
        note: `Cannot verify StartTime for PID ${rec.pid}; holding workspace lock until verified.`,
      });
      continue;
    }

    const killed = await killProcessTree(rec.pid);
    results.push({
      attemptId: rec.attemptId,
      pid: rec.pid,
      wasAlive: true,
      matchedCreateTime: Boolean(!rec.processCreateTime || liveCreateTime === rec.processCreateTime),
      cleaned: killed,
      note: killed
        ? `Terminated orphaned process tree PID ${rec.pid}.`
        : `Failed to terminate orphaned PID ${rec.pid}.`,
    });
  }
  return results;
}

/** Global set of live PIDs launched in this Electron lifetime for graceful shutdown cleanup. */
const activeHostPids = new Set<number>();

/** Terminate all still-running subprocess trees started during this app lifetime. */
export async function terminateAllManagedProcesses(): Promise<void> {
  const pids = Array.from(activeHostPids);
  activeHostPids.clear();
  await Promise.all(pids.map((pid) => killProcessTree(pid)));
}

/**
 * Managed subprocess with line-buffered stdio, heartbeat timeout detection,
 * graceful + forced process-tree teardown, and StartTime tracking.
 */
export class ManagedProcess {
  readonly child: ChildProcess;
  readonly resolved: ResolvedExecutable;
  readonly pid: number | undefined;
  private createTime: string | undefined;
  private createTimeReady: Promise<string | undefined>;
  private exited = false;
  private exitInfo: { exitCode: number | null; signal: string | null } | null = null;
  private exitResolvers: Array<(info: { exitCode: number | null; signal: string | null }) => void> = [];
  private lastActivityMs = Date.now();
  private silentTimer: NodeJS.Timeout | null = null;
  private hardTimer: NodeJS.Timeout | null = null;
  private stdoutBuf = "";
  private stderrBuf = "";
  private silentFired = false;

  constructor(private readonly options: ManagedProcessOptions) {
    this.resolved = resolveWindowsExecutable(options.executable);
    const fullArgs = [...this.resolved.prefixArgs, ...options.args];

    const isCmdFallback =
      process.platform === "win32" &&
      !this.resolved.resolvedFromShim &&
      /\.(cmd|bat)$/i.test(this.resolved.command);

    const spawnCmd = isCmdFallback ? process.env.ComSpec || "cmd.exe" : this.resolved.command;
    const spawnArgs = isCmdFallback
      ? ["/d", "/s", "/c", this.resolved.command, ...fullArgs]
      : fullArgs;

    this.child = spawn(spawnCmd, spawnArgs, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });

    this.pid = this.child.pid;
    if (this.pid) {
      activeHostPids.add(this.pid);
    }

    this.createTimeReady = this.pid
      ? getProcessCreateTime(this.pid).then((t) => {
          this.createTime = t;
          return t;
        })
      : Promise.resolve(undefined);

    this.attachStreams();
    this.attachTimers();
    this.attachLifecycle();
  }

  getProcessCreateTimeSync(): string | undefined {
    return this.createTime;
  }

  async waitForProcessCreateTime(): Promise<string | undefined> {
    return this.createTimeReady;
  }

  isExited(): boolean {
    return this.exited;
  }

  getLastActivityMs(): number {
    return this.lastActivityMs;
  }

  writeStdin(text: string): boolean {
    if (this.exited || !this.child.stdin || this.child.stdin.destroyed) {
      return false;
    }
    this.touch();
    this.child.stdin.write(text, "utf8");
    return true;
  }

  endStdin(): void {
    if (this.child.stdin && !this.child.stdin.destroyed) {
      this.child.stdin.end();
    }
  }

  async terminate(graceMs = 800): Promise<void> {
    if (this.exited) return;
    this.endStdin();
    try {
      this.child.kill("SIGTERM");
    } catch {
      // ignore
    }
    const done = await Promise.race([
      this.waitForExit().then(() => true),
      new Promise<boolean>((r) => setTimeout(() => r(false), graceMs)),
    ]);
    if (!done && this.pid) {
      await killProcessTree(this.pid);
      await Promise.race([
        this.waitForExit(),
        new Promise((r) => setTimeout(r, 1500)),
      ]);
    }
  }

  waitForExit(): Promise<{ exitCode: number | null; signal: string | null }> {
    if (this.exitInfo) return Promise.resolve(this.exitInfo);
    return new Promise((resolveExit) => {
      this.exitResolvers.push(resolveExit);
    });
  }

  private touch(): void {
    this.lastActivityMs = Date.now();
    this.silentFired = false;
  }

  private attachStreams(): void {
    this.child.stdout?.setEncoding("utf8");
    this.child.stderr?.setEncoding("utf8");

    this.child.stdout?.on("data", (chunk: string) => {
      this.touch();
      this.stdoutBuf += chunk;
      let idx = this.stdoutBuf.indexOf("\n");
      while (idx !== -1) {
        const line = this.stdoutBuf.slice(0, idx).replace(/\r$/, "");
        this.stdoutBuf = this.stdoutBuf.slice(idx + 1);
        this.options.onStdoutLine?.(line);
        idx = this.stdoutBuf.indexOf("\n");
      }
    });

    this.child.stderr?.on("data", (chunk: string) => {
      this.touch();
      this.stderrBuf += chunk;
      let idx = this.stderrBuf.indexOf("\n");
      while (idx !== -1) {
        const line = this.stderrBuf.slice(0, idx).replace(/\r$/, "");
        this.stderrBuf = this.stderrBuf.slice(idx + 1);
        this.options.onStderrLine?.(line);
        idx = this.stderrBuf.indexOf("\n");
      }
    });
  }

  private attachTimers(): void {
    const silentMs = this.options.silentTimeoutMs;
    if (silentMs && silentMs > 0) {
      const interval = Math.max(50, Math.min(1000, Math.floor(silentMs / 4)));
      this.silentTimer = setInterval(() => {
        if (this.exited || this.silentFired) return;
        const elapsed = Date.now() - this.lastActivityMs;
        if (elapsed >= silentMs) {
          this.silentFired = true;
          this.options.onSilentTimeout?.(elapsed);
        }
      }, interval);
      this.silentTimer.unref?.();
    }

    const hardMs = this.options.hardTimeoutMs;
    if (hardMs && hardMs > 0) {
      this.hardTimer = setTimeout(() => {
        if (!this.exited) {
          void this.terminate(300);
        }
      }, hardMs);
      this.hardTimer.unref?.();
    }
  }

  private attachLifecycle(): void {
    const finalize = (exitCode: number | null, signal: string | null) => {
      if (this.exited) return;
      this.exited = true;
      if (this.silentTimer) clearInterval(this.silentTimer);
      if (this.hardTimer) clearTimeout(this.hardTimer);
      if (this.pid) activeHostPids.delete(this.pid);

      if (this.stdoutBuf.length > 0) {
        this.options.onStdoutLine?.(this.stdoutBuf.replace(/\r$/, ""));
        this.stdoutBuf = "";
      }
      if (this.stderrBuf.length > 0) {
        this.options.onStderrLine?.(this.stderrBuf.replace(/\r$/, ""));
        this.stderrBuf = "";
      }

      this.exitInfo = { exitCode, signal };
      this.options.onExit?.(this.exitInfo);
      for (const r of this.exitResolvers) r(this.exitInfo);
      this.exitResolvers = [];
    };

    this.child.on("close", (code, signal) => {
      finalize(code, signal);
    });

    this.child.on("error", (err) => {
      this.options.onStderrLine?.(`spawn error: ${redactSensitiveText(err.message)}`);
      finalize(-1, null);
    });
  }
}
