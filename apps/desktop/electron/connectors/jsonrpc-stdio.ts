/**
 * Bidirectional newline-delimited JSON-RPC 2.0 transport over ManagedProcess stdio.
 * Shared by Codex App Server and ACP connectors for requests, notifications, and server-initiated approvals.
 */
import { ManagedProcess, redactSensitiveText } from "./windows-process";

export type JsonRpcId = number | string;

export type JsonRpcServerRequest = {
  id: JsonRpcId;
  method: string;
  params: Record<string, unknown>;
};

export type JsonRpcNotification = {
  method: string;
  params: Record<string, unknown>;
};

export type JsonRpcStdioHandlers = {
  onServerRequest?: (req: JsonRpcServerRequest) => void | Promise<void>;
  onNotification?: (note: JsonRpcNotification) => void;
  onStderrLine?: (line: string) => void;
  onSilentTimeout?: (elapsedMs: number) => void;
  onExit?: (info: { exitCode: number | null; signal: string | null }) => void;
};

type PendingCall = {
  method: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer?: NodeJS.Timeout;
};

/** Bidirectional NDJSON JSON-RPC 2.0 client bound to a ManagedProcess lifecycle. */
export class JsonRpcStdioClient {
  readonly process: ManagedProcess;
  private nextId = 1;
  private pending = new Map<JsonRpcId, PendingCall>();

  constructor(
    executable: string,
    args: string[],
    cwd: string,
    options: {
      env?: NodeJS.ProcessEnv;
      silentTimeoutMs?: number;
      hardTimeoutMs?: number;
      handlers?: JsonRpcStdioHandlers;
    } = {},
  ) {
    const handlers = options.handlers ?? {};
    this.process = new ManagedProcess({
      executable,
      args,
      cwd,
      env: options.env,
      silentTimeoutMs: options.silentTimeoutMs,
      hardTimeoutMs: options.hardTimeoutMs,
      onStdoutLine: (line) => this.handleLine(line, handlers),
      onStderrLine: (line) => handlers.onStderrLine?.(redactSensitiveText(line)),
      onSilentTimeout: handlers.onSilentTimeout,
      onExit: (info) => {
        for (const [id, call] of this.pending.entries()) {
          if (call.timer) clearTimeout(call.timer);
          call.reject(
            new Error(
              `JSON-RPC process exited before response for ${call.method} (id=${id}, exitCode=${info.exitCode})`,
            ),
          );
        }
        this.pending.clear();
        handlers.onExit?.(info);
      },
    });
  }

  request<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 15_000,
  ): Promise<T> {
    const id = this.nextId++;
    const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";

    return new Promise<T>((resolve, reject) => {
      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              this.pending.delete(id);
              reject(new Error(`JSON-RPC timeout after ${timeoutMs}ms for ${method}`));
            }, timeoutMs)
          : undefined;
      timer?.unref?.();

      this.pending.set(id, {
        method,
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
      });

      const ok = this.process.writeStdin(payload);
      if (!ok) {
        if (timer) clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error(`Failed to write JSON-RPC request ${method}: stdin closed`));
      }
    });
  }

  notify(method: string, params: Record<string, unknown> = {}): boolean {
    const payload = JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n";
    return this.process.writeStdin(payload);
  }

  respondResult(id: JsonRpcId, result: unknown): boolean {
    const payload = JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n";
    return this.process.writeStdin(payload);
  }

  respondError(id: JsonRpcId, code: number, message: string): boolean {
    const payload =
      JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }) + "\n";
    return this.process.writeStdin(payload);
  }

  async close(graceMs = 600): Promise<void> {
    await this.process.terminate(graceMs);
  }

  private handleLine(line: string, handlers: JsonRpcStdioHandlers): void {
    const trimmed = line.trim();
    if (!trimmed) return;

    let msg: Record<string, unknown>;
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        return;
      }
      msg = parsed as Record<string, unknown>;
    } catch {
      // Ignore non-JSON diagnostic banners on stdout.
      return;
    }

    const hasId = msg.id !== undefined && msg.id !== null;
    const hasMethod = typeof msg.method === "string";

    // Response to our outgoing request
    if (hasId && !hasMethod) {
      const id = msg.id as JsonRpcId;
      const call = this.pending.get(id);
      if (!call) return;
      this.pending.delete(id);
      if (call.timer) clearTimeout(call.timer);
      if (msg.error && typeof msg.error === "object") {
        const errObj = msg.error as { message?: unknown; code?: unknown };
        call.reject(
          new Error(
            `JSON-RPC error (${String(errObj.code ?? "unknown")}): ${String(errObj.message ?? "Unknown error")}`,
          ),
        );
      } else {
        call.resolve(msg.result);
      }
      return;
    }

    // Server-initiated request (e.g., approval prompt)
    if (hasId && hasMethod) {
      const params =
        typeof msg.params === "object" && msg.params !== null && !Array.isArray(msg.params)
          ? (msg.params as Record<string, unknown>)
          : {};
      void handlers.onServerRequest?.({
        id: msg.id as JsonRpcId,
        method: msg.method as string,
        params,
      });
      return;
    }

    // Server notification
    if (hasMethod) {
      const params =
        typeof msg.params === "object" && msg.params !== null && !Array.isArray(msg.params)
          ? (msg.params as Record<string, unknown>)
          : {};
      handlers.onNotification?.({
        method: msg.method as string,
        params,
      });
    }
  }
}
