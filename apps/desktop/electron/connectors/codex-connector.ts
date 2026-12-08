/**
 * OpenAI Codex App Server connector (P0-03).
 * Uses `codex app-server --stdio` bidirectional JSON-RPC 2.0 for zero-inference handshake,
 * streaming turns, server-initiated approvals, cancellation, and thread resume.
 */
import type {
  ApprovalActionKind,
  ConnectorApprovalDecision,
  ConnectorTurnRequest,
  ToolProbeReport,
} from "../../shared/orchestration";
import type {
  ActiveConnectorAttempt,
  AgentConnector,
  ConnectorEventHandler,
} from "./connector-contract";
import { JsonRpcStdioClient, type JsonRpcId } from "./jsonrpc-stdio";
import { execWindowsSafe } from "./windows-process";

export type CodexConnectorOptions = {
  executablePath?: string;
  extraArgs?: string[];
};

function classifyCodexApproval(method: string, params: Record<string, unknown>): ApprovalActionKind {
  const command = typeof params.command === "string"
    ? params.command
    : Array.isArray(params.command)
      ? params.command.join(" ")
      : "";
  const lower = `${method} ${command}`.toLowerCase();
  if (/(npm\s+install|pnpm\s+add|yarn\s+add|pip\s+install|godot.*plugin|assetlib)/.test(lower)) {
    return "dependency_install";
  }
  if (/(git\s+push|git\s+tag|npm\s+publish)/.test(lower)) {
    return "git_push_publish";
  }
  if (method.includes("fileChange") || method.includes("applyPatch")) {
    return "file_write";
  }
  if (command) return "shell_arbitrary";
  return "file_write";
}

/** Codex connector backed by `codex app-server --stdio`. */
export class CodexConnector implements AgentConnector {
  readonly toolId = "codex" as const;
  private executablePath: string;
  private extraArgs: string[];

  constructor(options: CodexConnectorOptions = {}) {
    this.executablePath = options.executablePath ?? "codex";
    this.extraArgs = options.extraArgs ?? [];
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
      return {
        toolId: "codex",
        installed: true,
        executablePath: this.executablePath,
        version,
        protocol: "codex-app-server",
        authMode: "native_cli_subscription",
        complianceStatus: "compliant",
        complianceNotes: [
          "Uses local unmodified Codex App Server over stdio with user's existing Codex authentication.",
          "X-agent never collects, stores, or proxies OpenAI tokens.",
        ],
        knownWindowsCaveats: [
          "Windows Codex sandbox may desync with UI approval state or stale daemon sockets; X-agent runs isolated stdio app-server per attempt.",
          "Full OS sandboxing is not guaranteed by protocol alone; X-agent enforces Task Sandbox isolation for concurrent writes.",
        ],
        capabilities: {
          handshake: hs.ok ? "verified" : "unavailable",
          streaming: "unverified",
          approvals: "unverified",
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
        toolId: "codex",
        installed: false,
        executablePath: this.executablePath,
        protocol: "codex-app-server",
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

  async handshake(cwd: string): Promise<{
    ok: boolean;
    protocolVersion?: string;
    capabilities?: Record<string, unknown>;
    error?: string;
  }> {
    const stderrLines: string[] = [];
    const client = new JsonRpcStdioClient(
      this.executablePath,
      ["app-server", "--stdio", ...this.extraArgs],
      cwd,
      {
        hardTimeoutMs: 12_000,
        handlers: {
          onStderrLine: (line) => stderrLines.push(line),
        },
      },
    );

    try {
      const initRes = await client.request<Record<string, unknown>>(
        "initialize",
        {
          clientInfo: {
            name: "x-agent",
            title: "X-agent 2.0",
            version: "2.0.0",
          },
          capabilities: {
            experimentalApi: true,
          },
        },
        10_000,
      );
      client.notify("initialized", {});
      await client.close(300);
      return {
        ok: true,
        protocolVersion: String(initRes?.userAgent ?? initRes?.protocolVersion ?? "codex-app-server"),
        capabilities: initRes ?? {},
      };
    } catch (err) {
      await client.close(300);
      const msg = err instanceof Error ? err.message : String(err);
      const tail = stderrLines.slice(-4).join(" | ");
      return {
        ok: false,
        error: tail ? `${msg} (${tail})` : msg,
      };
    }
  }

  async startTurn(
    request: ConnectorTurnRequest,
    onEvent: ConnectorEventHandler,
  ): Promise<ActiveConnectorAttempt> {
    const pendingApprovals = new Map<string, JsonRpcId>();
    let threadId: string | undefined;
    let activeTurnId: string | undefined;
    let cancelled = false;
    let terminalEmitted = false;
    const startedAt = Date.now();
    let latestUsage: { inputTokens?: number; outputTokens?: number } | null = null;

    const args = ["app-server", "--stdio", ...this.extraArgs];
    if (request.mcpEndpoint) {
      args.push(
        "-c",
        `mcp_servers.x_agent_control.url="${request.mcpEndpoint.url}"`,
        "-c",
        `mcp_servers.x_agent_control.bearer_token_env_var="X_AGENT_MCP_TOKEN"`,
      );
    }

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...request.envOverrides,
      ...(request.mcpEndpoint ? { X_AGENT_MCP_TOKEN: request.mcpEndpoint.token } : {}),
    };

    const client = new JsonRpcStdioClient(this.executablePath, args, request.cwd, {
      env,
      silentTimeoutMs: request.silentTimeoutMs,
      handlers: {
        onStderrLine: (line) => {
          if (!line.trim()) return;
          onEvent({ type: "output_chunk", stream: "stderr", text: line + "\n" });
        },
        onSilentTimeout: (elapsedMs) => {
          onEvent({
            type: "error",
            code: "SILENT_TIMEOUT",
            message: `Codex App Server silent for ${Math.round(elapsedMs / 1000)}s`,
            fatal: false,
          });
        },
        onNotification: ({ method, params }) => {
          if (method === "item/agentMessage/delta") {
            const delta = String(params.delta ?? "");
            if (delta) onEvent({ type: "output_chunk", stream: "assistant", text: delta });
          } else if (method === "item/reasoning/summaryTextDelta" || method === "item/reasoning/textDelta") {
            const delta = String(params.delta ?? "");
            if (delta) onEvent({ type: "output_chunk", stream: "thinking", text: delta });
          } else if (method === "item/started") {
            const item = (params.item ?? {}) as Record<string, unknown>;
            if (item.type === "commandExecution" || item.type === "mcpToolCall" || item.type === "fileChange") {
              onEvent({
                type: "tool_call",
                callId: String(item.id ?? `codex-item-${Date.now()}`),
                toolName: String(item.tool ?? item.type),
                inputSummary: JSON.stringify(item.command ?? item.arguments ?? item.changes ?? "").slice(0, 300),
              });
            }
          } else if (method === "item/completed") {
            const item = (params.item ?? {}) as Record<string, unknown>;
            if (item.type === "commandExecution" || item.type === "mcpToolCall" || item.type === "fileChange") {
              onEvent({
                type: "tool_result",
                callId: String(item.id ?? ""),
                ok: item.status !== "failed" && item.status !== "declined",
                outputSummary: String(item.status ?? "completed"),
              });
            }
          } else if (method === "thread/tokenUsage/updated") {
            const tokenUsage = (params.tokenUsage ?? params) as Record<string, unknown>;
            const last = (tokenUsage.last ?? tokenUsage) as Record<string, unknown>;
            const inputTokens =
              typeof last.inputTokens === "number" ? last.inputTokens : undefined;
            const outputTokens =
              typeof last.outputTokens === "number" ? last.outputTokens : undefined;
            latestUsage = { inputTokens, outputTokens };
            onEvent({
              type: "usage",
              usage: {
                inputTokens,
                outputTokens,
                durationMs: Date.now() - startedAt,
                usageUnknown: inputTokens === undefined && outputTokens === undefined,
              },
            });
          } else if (method === "turn/completed") {
            if (cancelled || terminalEmitted) return;
            terminalEmitted = true;
            const turn = (params.turn ?? {}) as Record<string, unknown>;
            const status = String(turn.status ?? "completed");
            if (status === "failed") {
              const errMsg = String(
                (turn.error as { message?: unknown } | undefined)?.message ?? "Codex turn failed",
              );
              if (/quota|rate limit|usage limit|429/i.test(errMsg)) {
                onEvent({ type: "quota_exhausted", message: errMsg });
              } else {
                onEvent({ type: "error", message: errMsg, fatal: true });
              }
            } else {
              onEvent({
                type: "completed",
                summary: `Codex turn ${status}`,
                externalSessionId: threadId,
                usage: {
                  inputTokens: latestUsage?.inputTokens,
                  outputTokens: latestUsage?.outputTokens,
                  durationMs: Date.now() - startedAt,
                  usageUnknown: !latestUsage,
                },
              });
            }
            void client.close(300);
          }
        },
        onServerRequest: ({ id, method, params }) => {
          if (method.includes("requestApproval") || method.includes("Approval")) {
            const reqId = `codex-apr-${String(id)}`;
            pendingApprovals.set(reqId, id);
            const command =
              typeof params.command === "string"
                ? params.command
                : Array.isArray(params.command)
                  ? params.command.join(" ")
                  : undefined;
            const targetPaths: string[] = [];
            if (typeof params.cwd === "string") targetPaths.push(params.cwd);
            if (Array.isArray(params.paths)) {
              for (const p of params.paths) if (typeof p === "string") targetPaths.push(p);
            }
            onEvent({
              type: "approval_request",
              request: {
                requestId: reqId,
                toolName: method,
                actionKind: classifyCodexApproval(method, params),
                targetPaths,
                command,
                description: String(params.reason ?? command ?? method),
              },
            });
            return;
          }
          client.respondError(id, -32601, `Unsupported server request: ${method}`);
        },
        onExit: (info) => {
          if (!terminalEmitted && !cancelled) {
            onEvent({
              type: "error",
              code: "UNEXPECTED_EXIT",
              message: `Codex App Server exited unexpectedly (code=${info.exitCode})`,
              fatal: true,
            });
          }
          onEvent({
            type: "process_exited",
            exitCode: info.exitCode,
            signal: info.signal,
          });
        },
      },
    });

    const start = async () => {
      try {
        const initRes = await client.request<Record<string, unknown>>("initialize", {
          clientInfo: { name: "x-agent", title: "X-agent 2.0", version: "2.0.0" },
          capabilities: { experimentalApi: true },
        });
        client.notify("initialized", {});

        if (request.resumeSessionId) {
          const resumed = await client.request<Record<string, unknown>>("thread/resume", {
            threadId: request.resumeSessionId,
            cwd: request.cwd,
          });
          threadId = String(
            (resumed.thread as { id?: unknown } | undefined)?.id ?? request.resumeSessionId,
          );
        } else {
          const started = await client.request<Record<string, unknown>>("thread/start", {
            cwd: request.cwd,
            approvalPolicy: "on-request",
            sandbox: request.readOnly ? "read-only" : "workspace-write",
          });
          threadId = String(
            (started.thread as { id?: unknown } | undefined)?.id ?? `codex-thread-${request.attemptId}`,
          );
        }

        onEvent({
          type: "initialized",
          externalSessionId: threadId,
          protocolVersion: String(initRes?.userAgent ?? "codex-app-server"),
        });

        const turnRes = await client.request<Record<string, unknown>>("turn/start", {
          threadId,
          input: [{ type: "text", text: request.prompt }],
        });
        activeTurnId = String(
          (turnRes.turn as { id?: unknown } | undefined)?.id ?? `turn-${request.attemptId}`,
        );
      } catch (err) {
        if (cancelled) return;
        terminalEmitted = true;
        const msg = err instanceof Error ? err.message : String(err);
        if (/quota|rate limit|usage limit|429/i.test(msg)) {
          onEvent({ type: "quota_exhausted", message: msg });
        } else {
          onEvent({ type: "error", message: msg, fatal: true });
        }
        await client.close(300);
      }
    };

    void start();

    return {
      attemptId: request.attemptId,
      toolId: "codex",
      getPid: () => client.process.pid,
      getProcessCreateTime: () => client.process.getProcessCreateTimeSync(),
      getExternalSessionId: () => threadId,
      respondApproval: async (decision: ConnectorApprovalDecision) => {
        const rpcId = pendingApprovals.get(decision.requestId);
        if (rpcId === undefined) return;
        pendingApprovals.delete(decision.requestId);
        client.respondResult(rpcId, {
          decision: decision.approved ? "accept" : "decline",
        });
      },
      cancel: async (reason: string) => {
        if (cancelled) return;
        cancelled = true;
        terminalEmitted = true;
        if (threadId && activeTurnId) {
          void client
            .request("turn/interrupt", { threadId, turnId: activeTurnId }, 1000)
            .catch(() => {});
        }
        onEvent({ type: "cancelled", reason });
        await client.close(500);
      },
      waitForExit: () => client.process.waitForExit(),
    };
  }
}
