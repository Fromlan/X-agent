/**
 * DeepSeek Harness (DSH) connector via native ACP stdio (`dsh --profile acp`) (P0-04).
 * Resolves Windows npm shims directly to Node entrypoints and prefers `pwsh` for UTF-8 safety.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { ConnectorTurnRequest, ToolProbeReport } from "../../shared/orchestration";
import type {
  ActiveConnectorAttempt,
  AgentConnector,
  ConnectorEventHandler,
} from "./connector-contract";
import { acpHandshake, startAcpTurn } from "./acp-client";
import { resolveWindowsExecutable } from "./windows-process";

const execFileAsync = promisify(execFile);

export type DshConnectorOptions = {
  executablePath?: string;
  pwshPath?: string;
};

/** DSH connector speaking native ACP over stdio. */
export class DshConnector implements AgentConnector {
  readonly toolId = "dsh" as const;
  private executablePath: string;
  private pwshPath?: string;

  constructor(options: DshConnectorOptions = {}) {
    this.executablePath = options.executablePath ?? "dsh";
    this.pwshPath = options.pwshPath;
  }

  setExecutablePath(path: string): void {
    this.executablePath = path;
  }

  private buildEnv(): NodeJS.ProcessEnv {
    return {
      ...process.env,
      PYTHONIOENCODING: "utf-8",
      ...(this.pwshPath ? { DSH_PWSH_PATH: this.pwshPath } : {}),
    };
  }

  async probe(): Promise<ToolProbeReport> {
    const checkedAt = new Date().toISOString();
    const resolved = resolveWindowsExecutable(this.executablePath);
    try {
      const { stdout } = await execFileAsync(
        resolved.command,
        [...resolved.prefixArgs, "--version"],
        { timeout: 6000, windowsHide: true },
      );
      const version = stdout.trim();
      const hs = await this.handshake(process.cwd());
      const loadSession = Boolean(hs.capabilities?.loadSession);
      return {
        toolId: "dsh",
        installed: true,
        executablePath: this.executablePath,
        resolvedEntryPath: resolved.resolvedEntryPath,
        version,
        protocol: "acp-stdio",
        authMode: "acp_native",
        complianceStatus: "compliant",
        complianceNotes: [
          "Uses official `dsh --profile acp` native ACP profile with local DSH settings and credentials.",
          "Windows npm .cmd/.ps1 shim resolved directly to Node entrypoint to eliminate cmd.exe wrapper traps.",
        ],
        knownWindowsCaveats: [
          "Windows PowerShell 5.1 can garble UTF-8 reads; prefer PowerShell 7 (pwsh) when installed.",
          "Ensure workspace isolation so DSH Windows ACL rules never touch installation directories.",
        ],
        capabilities: {
          handshake: hs.ok ? "verified" : "unavailable",
          streaming: "unverified",
          approvals: "unverified",
          cancel: "unverified",
          resume: hs.ok ? (loadSession ? "limited" : "unverified") : "unverified",
          mcp: "unverified",
          usageReporting: "unverified",
          windowsNative: hs.ok && resolved.resolvedFromShim ? "verified" : "limited",
        },
        checkedAt,
        error: hs.ok ? undefined : hs.error,
      };
    } catch (err) {
      return {
        toolId: "dsh",
        installed: false,
        executablePath: this.executablePath,
        resolvedEntryPath: resolved.resolvedEntryPath,
        protocol: "acp-stdio",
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
        checkedAt,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async handshake(cwd: string) {
    return acpHandshake(
      {
        toolId: "dsh",
        executable: this.executablePath,
        args: ["--profile", "acp"],
        env: this.buildEnv(),
      },
      cwd,
      12_000,
    );
  }

  async startTurn(
    request: ConnectorTurnRequest,
    onEvent: ConnectorEventHandler,
  ): Promise<ActiveConnectorAttempt> {
    return startAcpTurn(
      {
        toolId: "dsh",
        executable: this.executablePath,
        args: ["--profile", "acp"],
        env: this.buildEnv(),
      },
      request,
      onEvent,
    );
  }
}
