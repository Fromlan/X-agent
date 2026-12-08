/**
 * Environment health check, local CLI discovery, and versioned capability matrix (P0-06).
 * Probes local Codex, Claude Code, DSH, Git, PowerShell 7, FFmpeg, Godot 4.x, and node:sqlite
 * with zero model inference.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type {
  AgentToolId,
  EnvironmentHealthReport,
  ToolProbeReport,
} from "../../shared/orchestration";
import type { AgentConnector } from "./connector-contract";
import { CodexConnector } from "./codex-connector";
import { DshConnector } from "./dsh-connector";
import { ClaudeConnector } from "./claude-connector";
import { OfflineSimulatorConnector } from "./offline-simulator";

const execFileAsync = promisify(execFile);

/** Locate an executable on Windows PATH via `where.exe` (or `which` on POSIX). */
export async function findExecutableOnPath(name: string): Promise<string | undefined> {
  const cmd = process.platform === "win32" ? "where.exe" : "which";
  try {
    const { stdout } = await execFileAsync(cmd, [name], {
      timeout: 3000,
      windowsHide: true,
    });
    const lines = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) return undefined;
    // Prefer native .exe over .cmd/.ps1 on Windows when both exist
    const exe = lines.find((l) => l.toLowerCase().endsWith(".exe"));
    if (exe) return exe;
    const cmdShim = lines.find((l) => l.toLowerCase().endsWith(".cmd"));
    return cmdShim ?? lines[0];
  } catch {
    return undefined;
  }
}

async function runVersionCmd(exe: string, args = ["--version"]): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync(exe, args, {
      timeout: 4000,
      windowsHide: true,
    });
    return stdout.trim().split(/\r?\n/)[0]?.trim() || undefined;
  } catch {
    return undefined;
  }
}

async function probeGodotBinary(): Promise<{ path?: string; version?: string }> {
  const candidates: string[] = [];
  if (process.env.GODOT_BIN && existsSync(process.env.GODOT_BIN)) {
    candidates.push(process.env.GODOT_BIN);
  }
  const onPath = await findExecutableOnPath("godot");
  if (onPath) candidates.push(onPath);

  if (process.platform === "win32") {
    const common = [
      "D:\\Engine\\Godot\\4.7.2\\Godot_v4.7.2-stable_win64_console.exe",
      "C:\\Program Files\\Godot\\Godot_v4.7.2-stable_win64_console.exe",
      join(homedir(), "scoop", "shims", "godot.exe"),
    ];
    for (const c of common) {
      if (existsSync(c)) candidates.push(c);
    }
  }

  for (const c of candidates) {
    const ver = await runVersionCmd(c, ["--version"]);
    if (ver) return { path: c, version: ver };
  }
  return {};
}

async function checkNodeSqliteAvailable(): Promise<"node:sqlite" | "unavailable"> {
  try {
    const mod = await import("node:sqlite");
    return typeof mod.DatabaseSync === "function" ? "node:sqlite" : "unavailable";
  } catch {
    return "unavailable";
  }
}

export type ConnectorRegistry = {
  codex: CodexConnector;
  claude: ClaudeConnector;
  dsh: DshConnector;
  simulator: OfflineSimulatorConnector;
  get(toolId: AgentToolId): AgentConnector;
  probeEnvironment(options?: { includeSimulator?: boolean }): Promise<EnvironmentHealthReport>;
};

/** Create the unified connector registry with auto-discovered Windows paths. */
export function createConnectorRegistry(
  overrides: {
    codexPath?: string;
    claudePath?: string;
    dshPath?: string;
    simulator?: OfflineSimulatorConnector;
  } = {},
): ConnectorRegistry {
  const codex = new CodexConnector({ executablePath: overrides.codexPath });
  const claude = new ClaudeConnector({ executablePath: overrides.claudePath });
  const dsh = new DshConnector({ executablePath: overrides.dshPath });
  const simulator = overrides.simulator ?? new OfflineSimulatorConnector();

  const get = (toolId: AgentToolId): AgentConnector => {
    switch (toolId) {
      case "codex":
        return codex;
      case "claude":
        return claude;
      case "dsh":
        return dsh;
      case "simulator":
        return simulator;
    }
  };

  const probeEnvironment = async (
    options: { includeSimulator?: boolean } = {},
  ): Promise<EnvironmentHealthReport> => {
    const [
      codexExe,
      claudeExe,
      dshExe,
      gitExe,
      pwshExe,
      ffmpegExe,
      godotInfo,
      sqliteMode,
    ] = await Promise.all([
      overrides.codexPath ? Promise.resolve(overrides.codexPath) : findExecutableOnPath("codex"),
      overrides.claudePath ? Promise.resolve(overrides.claudePath) : findExecutableOnPath("claude"),
      overrides.dshPath ? Promise.resolve(overrides.dshPath) : findExecutableOnPath("dsh"),
      findExecutableOnPath("git"),
      findExecutableOnPath("pwsh"),
      findExecutableOnPath("ffmpeg"),
      probeGodotBinary(),
      checkNodeSqliteAvailable(),
    ]);

    if (codexExe) codex.setExecutablePath(codexExe);
    if (claudeExe) claude.setExecutablePath(claudeExe);
    if (dshExe) dsh.setExecutablePath(dshExe);

    const gitVersion = gitExe ? await runVersionCmd(gitExe, ["--version"]) : undefined;

    const toolProbes: Promise<ToolProbeReport>[] = [
      codexExe ? codex.probe() : Promise.resolve(unavailableReport("codex", "codex-app-server")),
      claudeExe ? claude.probe() : Promise.resolve(unavailableReport("claude", "claude-stream-json")),
      dshExe ? dsh.probe() : Promise.resolve(unavailableReport("dsh", "acp-stdio")),
    ];
    if (options.includeSimulator) {
      toolProbes.push(simulator.probe());
    }

    const tools = await Promise.all(toolProbes);

    return {
      checkedAt: new Date().toISOString(),
      platform: `${process.platform}-${process.arch}`,
      nodeVersion: process.version,
      sqliteMode,
      gitAvailable: Boolean(gitExe && gitVersion),
      gitVersion,
      pwshAvailable: Boolean(pwshExe),
      pwshPath: pwshExe,
      ffmpegAvailable: Boolean(ffmpegExe),
      ffmpegPath: ffmpegExe,
      godotAvailable: Boolean(godotInfo.path),
      godotPath: godotInfo.path,
      godotVersion: godotInfo.version,
      tools,
    };
  };

  return { codex, claude, dsh, simulator, get, probeEnvironment };
}

function unavailableReport(
  toolId: AgentToolId,
  protocol: ToolProbeReport["protocol"],
): ToolProbeReport {
  return {
    toolId,
    installed: false,
    protocol,
    authMode: "unknown",
    complianceStatus: "unverified",
    complianceNotes: [],
    knownWindowsCaveats: [],
    capabilities: {
      handshake: "unavailable",
      streaming: "unavailable",
      approvals: "unavailable",
      cancel: "unavailable",
      resume: "unavailable",
      mcp: "unavailable",
      usageReporting: "unavailable",
      windowsNative: "unavailable",
    },
    checkedAt: new Date().toISOString(),
    error: `${toolId} not found on PATH`,
  };
}
