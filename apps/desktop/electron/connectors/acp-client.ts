/**
 * Generic Agent Client Protocol (ACP) stdio client (P0-04).
 * Implements initialization, capability negotiation, session/new & session/load (no replay),
 * session/prompt streaming, server-initiated session/request_permission, and session/cancel.
 */
import type {
  AgentToolId,
  ApprovalActionKind,
  ConnectorApprovalDecision,
  ConnectorTurnRequest,
} from "../../shared/orchestration";
import type {
  ActiveConnectorAttempt,
  ConnectorEventHandler,
} from "./connector-contract";
import { JsonRpcStdioClient, type JsonRpcId } from "./jsonrpc-stdio";

export type AcpLaunchSpec = {
  toolId: AgentToolId;
  executable: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
};

type PendingPermission = {
  rpcId: JsonRpcId;
  allowOptionId?: string;
  rejectOptionId?: string;
};

/** Classify an ACP permission request into our normalized ApprovalActionKind. */
export function classifyAcpAction(
  title: string,
  kind: string,
  command?: string,
): ApprovalActionKind {
  const lower = `${title} ${kind} ${command ?? ""}`.toLowerCase();
  if (/(npm\s+install|pnpm\s+add|yarn\s+add|pip\s+install|cargo\s+add|assetlib|plugin\s+install)/.test(lower)) {
    return "dependency_install";
  }
  if (/(git\s+push|git\s+tag|npm\s+publish|gh\s+release)/.test(lower)) {
    return "git_push_publish";
  }
  if (/(read|grep|search|glob|list|view)/.test(kind.toLowerCase())) {
    return "file_read";
  }
  if (/(edit|write|patch|create|delete)/.test(kind.toLowerCase())) {
    return "file_write";
  }
  if (command) {
    return "shell_arbitrary";
  }
  return "file_write";
}

/** Perform a zero-inference ACP initialize handshake against a local stdio agent. */
export async function acpHandshake(
  spec: AcpLaunchSpec,
  cwd: string,
  timeoutMs = 10_000,
): Promise<{
  ok: boolean;
  protocolVersion?: string;
  capabilities?: Record<string, unknown>;
  error?: string;
}> {
  const stderrLines: string[] = [];
  const client = new JsonRpcStdioClient(spec.executable, spec.args, cwd, {
    env: spec.env,
    hardTimeoutMs: timeoutMs + 2000,
    handlers: {
      onStderrLine: (line) => stderrLines.push(line),
    },
  });

  try {
    const res = await client.request<Record<string, unknown>>(
      "initialize",
      {
        protocolVersion: 1,
        clientInfo: { name: "x-agent", version: "2.0.0" },
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
      },
      timeoutMs,
    );
    await client.close(300);
    return {
      ok: true,
      protocolVersion: String(res?.protocolVersion ?? "1"),
      capabilities:
        typeof res?.agentCapabilities === "object" && res.agentCapabilities !== null
          ? (res.agentCapabilities as Record<string, unknown>)
          : {},
    };
  } catch (err) {
    await client.close(300);
    const detail = err instanceof Error ? err.message : String(err);
    const stderrTail = stderrLines.slice(-4).join(" | ");
    return {
      ok: false,
      error: stderrTail ? `${detail} (${stderrTail})` : detail,
    };
  }
}

/**
 * Start a full ACP turn over stdio. Never auto-retries prompts whose outcome is unknown
 * (e.g. crash/disconnect mid-turn), preserving idempotency and write safety.
 */
export async function startAcpTurn(
  spec: AcpLaunchSpec,
  request: ConnectorTurnRequest,
  onEvent: ConnectorEventHandler,
): Promise<ActiveConnectorAttempt> {
  const pendingPermissions = new Map<string, PendingPermission>();
  let externalSessionId: string | undefined;
  let cancelled = false;
  let terminalEmitted = false;
  const startedAt = Date.now();
  let lastUsage: {
    inputTokens?: number;
    outputTokens?: number;
    costUsd?: number;
  } | null = null;

  const client = new JsonRpcStdioClient(spec.executable, spec.args, request.cwd, {
    env: { ...process.env, ...spec.env, ...request.envOverrides },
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
          message: `ACP agent silent for ${Math.round(elapsedMs / 1000)}s`,
          fatal: false,
        });
      },
      onNotification: ({ method, params }) => {
        if (method !== "session/update") return;
        const update =
          typeof params.update === "object" && params.update !== null
            ? (params.update as Record<string, unknown>)
            : params;
        const kind = String(update.sessionUpdate ?? update.type ?? "");

        if (kind === "agent_message_chunk") {
          const content = update.content as { text?: unknown } | undefined;
          const text = typeof content?.text === "string" ? content.text : String(update.text ?? "");
          if (text) onEvent({ type: "output_chunk", stream: "assistant", text });
        } else if (kind === "agent_thought_chunk") {
          const content = update.content as { text?: unknown } | undefined;
          const text = typeof content?.text === "string" ? content.text : String(update.text ?? "");
          if (text) onEvent({ type: "output_chunk", stream: "thinking", text });
        } else if (kind === "tool_call") {
          onEvent({
            type: "tool_call",
            callId: String(update.toolCallId ?? `tc-${Date.now()}`),
            toolName: String(update.title ?? update.kind ?? "tool"),
            inputSummary: JSON.stringify(update.rawInput ?? {}).slice(0, 300),
          });
        } else if (kind === "tool_call_update") {
          const status = String(update.status ?? "");
          if (status === "completed" || status === "failed") {
            onEvent({
              type: "tool_result",
              callId: String(update.toolCallId ?? ""),
              ok: status === "completed",
              outputSummary: String(update.title ?? status),
            });
          }
        } else if (kind === "usage_update") {
          const inputTokens =
            typeof update.used === "number"
              ? update.used
              : typeof update.inputTokens === "number"
                ? update.inputTokens
                : undefined;
          const outputTokens =
            typeof update.outputTokens === "number" ? update.outputTokens : undefined;
          const costObj = update.cost as { amount?: unknown } | undefined;
          const costUsd = typeof costObj?.amount === "number" ? costObj.amount : undefined;
          lastUsage = { inputTokens, outputTokens, costUsd };
          onEvent({
            type: "usage",
            usage: {
              inputTokens,
              outputTokens,
              costUsd,
              durationMs: Date.now() - startedAt,
              usageUnknown: inputTokens === undefined && outputTokens === undefined && costUsd === undefined,
            },
          });
        }
      },
      onServerRequest: ({ id, method, params }) => {
        if (method === "session/request_permission") {
          const toolCall = (params.toolCall ?? {}) as Record<string, unknown>;
          const options = Array.isArray(params.options)
            ? (params.options as Array<Record<string, unknown>>)
            : [];
          const allowOpt = options.find((o) =>
            String(o.kind ?? "").startsWith("allow"),
          );
          const rejectOpt = options.find((o) =>
            String(o.kind ?? "").startsWith("reject"),
          );
          const reqId = `acp-perm-${String(id)}`;
          pendingPermissions.set(reqId, {
            rpcId: id,
            allowOptionId: typeof allowOpt?.optionId === "string" ? allowOpt.optionId : "allow_once",
            rejectOptionId: typeof rejectOpt?.optionId === "string" ? rejectOpt.optionId : "reject_once",
          });

          const title = String(toolCall.title ?? "Tool permission request");
          const toolKind = String(toolCall.kind ?? "other");
          const rawInput = (toolCall.rawInput ?? {}) as Record<string, unknown>;
          const command =
            typeof rawInput.command === "string" ? rawInput.command : undefined;
          const locations = Array.isArray(toolCall.locations)
            ? (toolCall.locations as Array<Record<string, unknown>>)
                .map((loc) => (typeof loc.path === "string" ? loc.path : ""))
                .filter(Boolean)
            : [];
          const filePath =
            typeof rawInput.path === "string"
              ? [rawInput.path]
              : typeof rawInput.file_path === "string"
                ? [rawInput.file_path]
                : [];

          onEvent({
            type: "approval_request",
            request: {
              requestId: reqId,
              toolName: title,
              actionKind: classifyAcpAction(title, toolKind, command),
              targetPaths: Array.from(new Set([...locations, ...filePath])),
              command,
              description: title,
            },
          });
          return;
        }

        // Reject unsupported server-initiated client FS/terminal requests so ACP cannot bypass host guards.
        client.respondError(id, -32601, `Unsupported client method: ${method}`);
      },
      onExit: (info) => {
        if (!terminalEmitted && !cancelled) {
          onEvent({
            type: "error",
            code: "UNEXPECTED_EXIT",
            message: `ACP process exited before completion (code=${info.exitCode}); outcome unknown and not retried.`,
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

  const runTurn = async () => {
    try {
      const initRes = await client.request<Record<string, unknown>>("initialize", {
        protocolVersion: 1,
        clientInfo: { name: "x-agent", version: "2.0.0" },
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
      });
      const agentCaps =
        typeof initRes?.agentCapabilities === "object" && initRes.agentCapabilities !== null
          ? (initRes.agentCapabilities as Record<string, unknown>)
          : {};

      const mcpServers = request.mcpEndpoint
        ? [
            {
              name: "x-agent-control",
              type: "http",
              url: request.mcpEndpoint.url,
              headers: [
                {
                  name: "Authorization",
                  value: `Bearer ${request.mcpEndpoint.token}`,
                },
              ],
            },
          ]
        : [];

      if (request.resumeSessionId && agentCaps.loadSession) {
        // Resume without replaying prior turns as new prompts.
        await client.request("session/load", {
          sessionId: request.resumeSessionId,
          cwd: request.cwd,
          mcpServers,
        });
        externalSessionId = request.resumeSessionId;
      } else {
        const sessionRes = await client.request<Record<string, unknown>>("session/new", {
          cwd: request.cwd,
          mcpServers,
        });
        externalSessionId = String(sessionRes?.sessionId ?? `acp-${request.attemptId}`);
      }

      onEvent({
        type: "initialized",
        externalSessionId,
        protocolVersion: String(initRes?.protocolVersion ?? "1"),
        capabilities: agentCaps,
      });

      const promptRes = await client.request<Record<string, unknown>>(
        "session/prompt",
        {
          sessionId: externalSessionId,
          prompt: [{ type: "text", text: request.prompt }],
        },
        0, // no fixed hard request timeout; heartbeat & cancel guard runtime
      );

      if (cancelled) return;
      const stopReason = String(promptRes?.stopReason ?? "end_turn");
      terminalEmitted = true;
      onEvent({
        type: "completed",
        summary: `ACP turn finished (${stopReason})`,
        externalSessionId,
        usage: {
          inputTokens: lastUsage?.inputTokens,
          outputTokens: lastUsage?.outputTokens,
          costUsd: lastUsage?.costUsd,
          durationMs: Date.now() - startedAt,
          usageUnknown: !lastUsage,
        },
      });
      await client.close(300);
    } catch (err) {
      if (cancelled) return;
      const msg = err instanceof Error ? err.message : String(err);
      terminalEmitted = true;
      if (/quota|rate limit|insufficient_quota|429|credit/i.test(msg)) {
        onEvent({ type: "quota_exhausted", message: msg });
      } else {
        onEvent({ type: "error", message: msg, fatal: true });
      }
      await client.close(300);
    }
  };

  void runTurn();

  return {
    attemptId: request.attemptId,
    toolId: spec.toolId,
    getPid: () => client.process.pid,
    getProcessCreateTime: () => client.process.getProcessCreateTimeSync(),
    getExternalSessionId: () => externalSessionId,
    respondApproval: async (decision: ConnectorApprovalDecision) => {
      const pending = pendingPermissions.get(decision.requestId);
      if (!pending) return;
      pendingPermissions.delete(decision.requestId);
      const optionId = decision.approved
        ? (pending.allowOptionId ?? "allow_once")
        : (pending.rejectOptionId ?? "reject_once");
      client.respondResult(pending.rpcId, {
        outcome: {
          outcome: "selected",
          optionId,
        },
      });
    },
    cancel: async (reason: string) => {
      if (cancelled) return;
      cancelled = true;
      terminalEmitted = true;
      if (externalSessionId) {
        client.notify("session/cancel", { sessionId: externalSessionId });
      }
      onEvent({ type: "cancelled", reason });
      await client.close(500);
    },
    waitForExit: () => client.process.waitForExit(),
  };
}
