/**
 * Offline protocol Vitest suite for P0-03 (Codex App Server), P0-04 (ACP / DSH),
 * and P0-05 (Claude stream-json) using real Node child-process stdio mocks.
 */
import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { ConnectorEvent } from "../../shared/orchestration";
import { acpHandshake, startAcpTurn } from "./acp-client";
import { CodexConnector } from "./codex-connector";
import { ClaudeConnector } from "./claude-connector";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {
      // ignore Windows handle release timing
    }
  }
});

function makeTempScript(filename: string, code: string): string {
  const dir = mkdtempSync(join(tmpdir(), "xagent-proto-"));
  tempDirs.push(dir);
  const full = join(dir, filename);
  writeFileSync(full, code, "utf8");
  return full;
}

describe("P0-04 ACP stdio client (DSH protocol contract)", () => {
  it("completes handshake, streaming, approval rejection, and resume without replay", async () => {
    const mockAcp = makeTempScript(
      "mock-acp.mjs",
      `
      import readline from "node:readline";
      const rl = readline.createInterface({ input: process.stdin });
      const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
      let loadedSession = null;
      let pendingPromptId = null;

      rl.on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
        } else if (msg.method === "session/new") {
          send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "acp-s-1" } });
        } else if (msg.method === "session/load") {
          loadedSession = msg.params.sessionId;
          send({ jsonrpc: "2.0", id: msg.id, result: {} });
        } else if (msg.method === "session/prompt") {
          pendingPromptId = msg.id;
          send({
            jsonrpc: "2.0",
            method: "session/update",
            params: { update: { sessionUpdate: "agent_message_chunk", content: { text: loadedSession ? "resumed:" : "fresh:" } } }
          });
          // Ask permission for a destructive command
          send({
            jsonrpc: "2.0",
            id: 99,
            method: "session/request_permission",
            params: {
              toolCall: { title: "npm install shady-lib", kind: "execute", rawInput: { command: "npm install shady-lib" } },
              options: [
                { optionId: "allow_once", kind: "allow_once" },
                { optionId: "reject_once", kind: "reject_once" }
              ]
            }
          });
        } else if (msg.id === 99 && msg.result) {
          const opt = msg.result?.outcome?.optionId;
          send({
            jsonrpc: "2.0",
            method: "session/update",
            params: { update: { sessionUpdate: "agent_message_chunk", content: { text: "decision=" + opt } } }
          });
          send({ jsonrpc: "2.0", id: pendingPromptId, result: { stopReason: "end_turn" } });
        }
      });
      `,
    );

    const hs = await acpHandshake(
      { toolId: "dsh", executable: process.execPath, args: [mockAcp] },
      process.cwd(),
    );
    expect(hs.ok).toBe(true);
    expect(hs.capabilities?.loadSession).toBe(true);

    const events: ConnectorEvent[] = [];
    const attempt = await startAcpTurn(
      { toolId: "dsh", executable: process.execPath, args: [mockAcp] },
      {
        attemptId: "att-acp-1",
        requirementId: "req-1",
        roleId: "implementer",
        cwd: process.cwd(),
        prompt: "Do work",
        readOnly: false,
        resumeSessionId: "acp-prev-42",
      },
      (e) => {
        events.push(e);
        if (e.type === "approval_request") {
          expect(e.request.actionKind).toBe("dependency_install");
          void attempt.respondApproval({
            requestId: e.request.requestId,
            approved: false,
            level: "L2",
            decidedBy: "user",
          });
        }
      },
    );

    await attempt.waitForExit();
    const text = events
      .filter((e): e is Extract<ConnectorEvent, { type: "output_chunk" }> => e.type === "output_chunk")
      .map((e) => e.text)
      .join("");
    expect(text).toBe("resumed:decision=reject_once");
    expect(events.some((e) => e.type === "completed")).toBe(true);
  });

  it("does not silently retry when ACP process crashes mid-turn", async () => {
    const crashAcp = makeTempScript(
      "crash-acp.mjs",
      `
      import readline from "node:readline";
      const rl = readline.createInterface({ input: process.stdin });
      const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
        else if (msg.method === "session/new") send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "s-crash" } });
        else if (msg.method === "session/prompt") process.exit(42);
      });
      `,
    );

    const events: ConnectorEvent[] = [];
    const attempt = await startAcpTurn(
      { toolId: "dsh", executable: process.execPath, args: [crashAcp] },
      {
        attemptId: "att-acp-crash",
        requirementId: "req-1",
        roleId: "implementer",
        cwd: process.cwd(),
        prompt: "Crash now",
        readOnly: false,
      },
      (e) => events.push(e),
    );
    const exit = await attempt.waitForExit();
    expect(exit.exitCode).toBe(42);
    expect(events.some((e) => e.type === "error" && e.fatal)).toBe(true);
    expect(events.some((e) => e.type === "completed")).toBe(false);
  });
});

describe("P0-03 Codex App Server protocol connector", () => {
  it("handles initialize handshake, streaming deltas, approval decline, and turn completion", async () => {
    const mockCodex = makeTempScript(
      "mock-codex.mjs",
      `
      import readline from "node:readline";
      if (process.argv.includes("--version")) {
        console.log("codex-cli 0.172.0-mock");
        process.exit(0);
      }
      const rl = readline.createInterface({ input: process.stdin });
      const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
      rl.on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ jsonrpc: "2.0", id: msg.id, result: { userAgent: "codex-mock/1.0" } });
        } else if (msg.method === "thread/start") {
          send({ jsonrpc: "2.0", id: msg.id, result: { thread: { id: "thr-1" } } });
        } else if (msg.method === "turn/start") {
          send({ jsonrpc: "2.0", id: msg.id, result: { turn: { id: "turn-1" } } });
          send({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { delta: "Hello " } });
          send({
            jsonrpc: "2.0",
            id: 77,
            method: "item/commandExecution/requestApproval",
            params: { command: "git push origin main", cwd: process.cwd(), reason: "push" }
          });
        } else if (msg.id === 77 && msg.result) {
          send({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { delta: "decision:" + msg.result.decision } });
          send({ jsonrpc: "2.0", method: "turn/completed", params: { turn: { id: "turn-1", status: "completed" } } });
        }
      });
      `,
    );

    const connector = new CodexConnector({
      executablePath: process.execPath,
      extraArgs: [],
    });
    // Use Node wrapper cmd shim to launch mockCodex as executable
    const dir = mkdtempSync(join(tmpdir(), "xagent-codex-shim-"));
    tempDirs.push(dir);
    const cmdShim = join(dir, "codex-mock.cmd");
    const rel = mockCodex;
    writeFileSync(cmdShim, `@ECHO off\r\n"${process.execPath}" "${rel}" %*\r\n`, "utf8");
    connector.setExecutablePath(cmdShim);

    const hs = await connector.handshake(process.cwd());
    expect(hs.ok).toBe(true);

    const events: ConnectorEvent[] = [];
    const attempt = await connector.startTurn(
      {
        attemptId: "att-codex-1",
        requirementId: "req-1",
        roleId: "implementer",
        cwd: process.cwd(),
        prompt: "Push code",
        readOnly: false,
      },
      (e) => {
        events.push(e);
        if (e.type === "approval_request") {
          expect(e.request.actionKind).toBe("git_push_publish");
          void attempt.respondApproval({
            requestId: e.request.requestId,
            approved: false,
            level: "L2",
            decidedBy: "user",
          });
        }
      },
    );
    await attempt.waitForExit();
    const out = events
      .filter((e): e is Extract<ConnectorEvent, { type: "output_chunk" }> => e.type === "output_chunk")
      .map((e) => e.text)
      .join("");
    expect(out).toBe("Hello decision:decline");
    expect(events.some((e) => e.type === "completed")).toBe(true);
  });
});

describe("P0-05 Claude Code native stream-json connector", () => {
  it("parses streaming deltas, enforces readOnly disallowedTools, and records usage", async () => {
    const mockClaude = makeTempScript(
      "mock-claude.mjs",
      `
      if (process.argv.includes("--version")) {
        console.log("2.1.183 (Claude Code Mock)");
        process.exit(0);
      }
      if (process.argv.includes("--help")) {
        console.log("--output-format --input-format --permission-mode --mcp-config --resume --disallowedTools \\"plan\\"");
        process.exit(0);
      }
      const isReadOnly = process.argv.includes("--disallowedTools") && process.argv.includes("plan");
      console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "cl-sess-9" }));
      console.log(JSON.stringify({ type: "stream_event", event: { delta: { type: "text_delta", text: isReadOnly ? "RO_OK" : "RW_OK" } } }));
      console.log(JSON.stringify({ type: "result", is_error: false, result: "Done", duration_ms: 42, total_cost_usd: 0.012, usage: { input_tokens: 200, output_tokens: 50 } }));
      `,
    );

    const dir = mkdtempSync(join(tmpdir(), "xagent-claude-shim-"));
    tempDirs.push(dir);
    const cmdShim = join(dir, "claude-mock.cmd");
    writeFileSync(cmdShim, `@ECHO off\r\n"${process.execPath}" "${mockClaude}" %*\r\n`, "utf8");

    const connector = new ClaudeConnector({ executablePath: cmdShim });
    const hs = await connector.handshake(process.cwd());
    expect(hs.ok).toBe(true);

    const events: ConnectorEvent[] = [];
    const attempt = await connector.startTurn(
      {
        attemptId: "att-claude-1",
        requirementId: "req-1",
        roleId: "reviewer",
        cwd: process.cwd(),
        prompt: "Review diff",
        readOnly: true,
      },
      (e) => events.push(e),
    );
    await attempt.waitForExit();

    const text = events
      .filter((e): e is Extract<ConnectorEvent, { type: "output_chunk" }> => e.type === "output_chunk")
      .map((e) => e.text)
      .join("");
    expect(text).toBe("RO_OK");
    expect(attempt.getExternalSessionId()).toBe("cl-sess-9");
    const completed = events.find((e) => e.type === "completed");
    expect(completed && completed.type === "completed" && completed.usage?.costUsd).toBe(0.012);
  });
});
