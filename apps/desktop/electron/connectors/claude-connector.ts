/**
 * Claude Code native CLI connector (P0-05).
 * Drives the unmodified local `claude` binary over `--output-format stream-json`
 * rather than proxying OAuth through third-party Agent SDK wrappers, preserving
 * official auth compliance and avoiding claude-agent-acp Windows .cmd/resume bugs.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  ConnectorApprovalDecision,
  ConnectorTurnRequest,
  ToolProbeReport,
} from "../../shared/orchestration";
import type {
  ActiveConnectorAttempt,
  AgentConnector,
  ConnectorEventHandler,
} from "./connector-contract";
import { execWindowsSafe, ManagedProcess, redactSensitiveText } from "./windows-process";

export type ClaudeConnectorOptions = {
  executablePath?: string;
  acpAdapterPath?: string;
};

/** Native Claude Code CLI connector with explicit P0-05 compliance and Windows diagnostics. */
export class ClaudeConnector implements AgentConnector {
  readonly toolId = "claude" as const;
  private executablePath: string;
  private acpAdapterPath?: string;

  constructor(options: ClaudeConnectorOptions = {}) {
    this.executablePath = options.executablePath ?? "claude";
    this.acpAdapterPath = options.acpAdapterPath;
  }

  setExecutablePath(path: string): void {
    this.executablePath = path;
  }

  async probe(): Promise<ToolProbeReport> {
    const checkedAt = new Date().toISOString();
    try {
      const { stdout } = await execWindowsSafe(this.executablePath, ["--version"], {
        timeoutMs: 5000,
      });
      const version = stdout.trim();
      const hs = await this.handshake(process.cwd());
      const hasApiKeyEnv = Boolean(process.env.ANTHROPIC_API_KEY);
      const authMode = hasApiKeyEnv ? "api_key" : "native_cli_subscription";

      return {
        toolId: "claude",
        installed: true,
        executablePath: this.executablePath,
        version,
        protocol: "claude-stream-json",
        authMode,
        complianceStatus: hasApiKeyEnv ? "compliant" : "requires_api_key",
        complianceNotes: [
          "Selected native unmodified Claude Code CLI (`--print --output-format stream-json`) over `@agentclientprotocol/claude-agent-acp`.",
          "X-agent preserves user's local Claude authentication and never collects, extracts, or resells OAuth tokens.",
          "Per Anthropic 2026 terms: automated third-party orchestrator integrations should authenticate via API Key (Console/Bedrock/Vertex) rather than consumer OAuth wrappers; verify local enterprise/personal usage compliance before unattended runs.",
          this.acpAdapterPath
            ? `Optional ACP adapter detected at ${this.acpAdapterPath}, kept secondary due to Windows .cmd EINVAL and over-limit resume stalls.`
            : "No claude-agent-acp adapter installed locally; native stream-json CLI path active.",
        ],
        knownWindowsCaveats: [
          "Native claude.exe avoids claude-agent-acp Windows .cmd shim `spawn EINVAL` (#1744) and `-32603` over-limit compaction stalls (#1024).",
          "Non-interactive `-p` mode uses `--permission-mode plan` + `--disallowedTools` for read-only roles and scoped `--mcp-config` for structured orchestration tools.",
        ],
        capabilities: {
          handshake: hs.ok ? "verified" : "unavailable",
          streaming: "unverified",
          approvals: "limited",
          cancel: "unverified",
          resume: "unverified",
          mcp: "unverified",
          usageReporting: "unverified",
          windowsNative: hs.ok ? "verified" : "unavailable",
        },
        checkedAt,
        error: hs.ok ? undefined : hs.error,
      };
    } catch (err) {
      return {
        toolId: "claude",
        installed: false,
        executablePath: this.executablePath,
        protocol: "claude-stream-json",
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

  /**
   * Zero-inference capability verification: confirms required stream-json, MCP,
   * permission-mode, and resume flags exist on the installed Claude CLI binary.
   */
  async handshake(_cwd: string): Promise<{
    ok: boolean;
    protocolVersion?: string;
    capabilities?: Record<string, unknown>;
    error?: string;
  }> {
    try {
      const { stdout } = await execWindowsSafe(this.executablePath, ["--help"], {
        timeoutMs: 6000,
      });
      const requiredFlags = [
        "--output-format",
        "--input-format",
        "--permission-mode",
        "--mcp-config",
        "--resume",
      ];
      const missing = requiredFlags.filter((f) => !stdout.includes(f));
      if (missing.length > 0) {
        return {
          ok: false,
          error: `Claude CLI missing required flags: ${missing.join(", ")}`,
        };
      }
      return {
        ok: true,
        protocolVersion: "claude-stream-json/v1",
        capabilities: {
          streamJson: true,
          mcpConfig: true,
          resume: true,
          disallowedTools: stdout.includes("--disallowedTools"),
          planPermissionMode: stdout.includes('"plan"'),
        },
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async startTurn(
    request: ConnectorTurnRequest,
    onEvent: ConnectorEventHandler,
  ): Promise<ActiveConnectorAttempt> {
    let externalSessionId: string | undefined = request.resumeSessionId;
    let cancelled = false;
    let terminalEmitted = false;
    const startedAt = Date.now();
    let tempMcpDir: string | null = null;

    const args: string[] = [
      "-p",
      "--verbose",
      "--output-format",
      "stream-json",
      "--include-partial-messages",
      "--permission-mode",
      request.readOnly ? "plan" : "default",
    ];

    if (request.readOnly) {
      args.push("--disallowedTools", "Write,Edit,NotebookEdit,Bash");
    }

    if (request.resumeSessionId) {
      args.push("--resume", request.resumeSessionId);
    }

    if (request.mcpEndpoint) {
      tempMcpDir = mkdtempSync(join(tmpdir(), "xagent-claude-mcp-"));
      const mcpCfgPath = join(tempMcpDir, "mcp.json");
      writeFileSync(
        mcpCfgPath,
        JSON.stringify(
          {
            mcpServers: {
              "x-agent-control": {
                type: "http",
                url: request.mcpEndpoint.url,
                headers: {
                  Authorization: `Bearer ${request.mcpEndpoint.token}`,
                },
              },
            },
          },
          null,
          2,
        ),
        "utf8",
      );
      args.push("--mcp-config", mcpCfgPath, "--strict-mcp-config");
    }

    args.push(request.prompt);

    const cleanupMcp = () => {
      if (!tempMcpDir) return;
      try {
        rmSync(tempMcpDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup race
      }
      tempMcpDir = null;
    };

    const proc = new ManagedProcess({
      executable: this.executablePath,
      args,
      cwd: request.cwd,
      env: { ...process.env, ...request.envOverrides },
      silentTimeoutMs: request.silentTimeoutMs,
      onStdoutLine: (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(trimmed) as Record<string, unknown>;
        } catch {
          return;
        }

        if (typeof msg.session_id === "string" && !externalSessionId) {
          externalSessionId = msg.session_id;
          onEvent({
            type: "initialized",
            externalSessionId,
            protocolVersion: "claude-stream-json/v1",
          });
        }

        const type = String(msg.type ?? "");
        if (type === "system" && msg.subtype === "init" && typeof msg.session_id === "string") {
          externalSessionId = msg.session_id;
          onEvent({
            type: "initialized",
            externalSessionId,
            protocolVersion: "claude-stream-json/v1",
          });
        } else if (type === "stream_event") {
          const ev = (msg.event ?? {}) as Record<string, unknown>;
          const delta = (ev.delta ?? {}) as Record<string, unknown>;
          if (delta.type === "text_delta" && typeof delta.text === "string") {
            onEvent({ type: "output_chunk", stream: "assistant", text: delta.text });
          } else if (delta.type === "thinking_delta" && typeof delta.thinking === "string") {
            onEvent({ type: "output_chunk", stream: "thinking", text: delta.thinking });
          }
        } else if (type === "assistant") {
          const message = (msg.message ?? {}) as Record<string, unknown>;
          const content = Array.isArray(message.content)
            ? (message.content as Array<Record<string, unknown>>)
            : [];
          for (const block of content) {
            if (block.type === "tool_use") {
              onEvent({
                type: "tool_call",
                callId: String(block.id ?? `claude-tc-${Date.now()}`),
                toolName: String(block.name ?? "tool"),
                inputSummary: JSON.stringify(block.input ?? {}).slice(0, 300),
              });
            }
          }
        } else if (type === "result") {
          if (cancelled || terminalEmitted) return;
          terminalEmitted = true;
          const isError = Boolean(msg.is_error);
          const usageObj = (msg.usage ?? {}) as Record<string, unknown>;
          const inputTokens =
            typeof usageObj.input_tokens === "number" ? usageObj.input_tokens : undefined;
          const outputTokens =
            typeof usageObj.output_tokens === "number" ? usageObj.output_tokens : undefined;
          const cacheReadTokens =
            typeof usageObj.cache_read_input_tokens === "number"
              ? usageObj.cache_read_input_tokens
              : undefined;
          const costUsd =
            typeof msg.total_cost_usd === "number" ? msg.total_cost_usd : undefined;
          const usage = {
            inputTokens,
            outputTokens,
            cacheReadTokens,
            costUsd,
            durationMs:
              typeof msg.duration_ms === "number" ? msg.duration_ms : Date.now() - startedAt,
            usageUnknown:
              inputTokens === undefined && outputTokens === undefined && costUsd === undefined,
          };
          onEvent({ type: "usage", usage });

          const resultText = String(msg.result ?? "");
          if (isError) {
            if (/rate limit|quota|overloaded|credit|limit reached/i.test(resultText)) {
              onEvent({ type: "quota_exhausted", message: resultText });
            } else {
              onEvent({ type: "error", message: resultText || "Claude execution error", fatal: true });
            }
          } else {
            onEvent({
              type: "completed",
              summary: resultText.slice(0, 400) || "Claude turn completed",
              externalSessionId,
              usage,
            });
          }
        }
      },
      onStderrLine: (line) => {
        if (!line.trim()) return;
        onEvent({
          type: "output_chunk",
          stream: "stderr",
          text: redactSensitiveText(line) + "\n",
        });
      },
      onSilentTimeout: (elapsedMs) => {
        onEvent({
          type: "error",
          code: "SILENT_TIMEOUT",
          message: `Claude Code silent for ${Math.round(elapsedMs / 1000)}s`,
          fatal: false,
        });
      },
      onExit: (info) => {
        cleanupMcp();
        if (!terminalEmitted && !cancelled) {
          onEvent({
            type: "error",
            code: "UNEXPECTED_EXIT",
            message: `Claude Code exited before result event (code=${info.exitCode})`,
            fatal: true,
          });
        }
        onEvent({
          type: "process_exited",
          exitCode: info.exitCode,
          signal: info.signal,
        });
      },
    });

    return {
      attemptId: request.attemptId,
      toolId: "claude",
      getPid: () => proc.pid,
      getProcessCreateTime: () => proc.getProcessCreateTimeSync(),
      getExternalSessionId: () => externalSessionId,
      respondApproval: async (_decision: ConnectorApprovalDecision) => {
        // Native `-p` mode uses permission-mode & disallowedTools pre-authorization;
        // interactive tool approvals are gated via X-agent MCP tools.
      },
      cancel: async (reason: string) => {
        if (cancelled) return;
        cancelled = true;
        terminalEmitted = true;
        onEvent({ type: "cancelled", reason });
        await proc.terminate(500);
        cleanupMcp();
      },
      waitForExit: () => proc.waitForExit(),
    };
  }
}
