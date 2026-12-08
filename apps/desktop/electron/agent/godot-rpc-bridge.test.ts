/**
 * Vitest 套件 —— 覆盖 ROADMAP 1.1 首批关键模块迁移：godot-rpc-bridge。
 *
 * 用真实 TCP 连接验证：握手鉴权 / 请求响应配对 / 超时 / 多客户端路由 /
 * 端口回退 / token 复用。每个用例使用独立端口与隔离 endpoint 文件，
 * 避免与开发者本机状态冲突。Godot 工具契约另有 `godot-tools.test.ts`，
 * 端点查找路径另有 `scripts/test-godot-addon-install.ts`。
 */
import { describe, it, expect, afterEach } from "vitest";
import { createConnection, type Socket } from "node:net";
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  GodotRpcBridge,
  godotRpcEndpointPath,
  setGodotRpcEndpointPathForTests,
} from "./godot-rpc-bridge";

let portSeq = 18900;

function nextPort(): number {
  portSeq += 1;
  return portSeq;
}

async function waitFor(
  pred: () => boolean,
  msg: string,
  timeoutMs = 4000,
): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`timeout waiting: ${msg}`);
    }
    await new Promise((r) => setTimeout(r, 20));
  }
}

function connectMockClient(
  port: number,
  handler: (line: string, write: (obj: unknown) => void) => void,
): Promise<{ socket: Socket; close: () => void }> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: "127.0.0.1", port }, () => {
      let buf = "";
      const write = (obj: unknown) => {
        socket.write(`${JSON.stringify(obj)}\n`);
      };
      socket.setEncoding("utf8");
      socket.on("data", (chunk) => {
        buf += String(chunk);
        const parts = buf.split("\n");
        buf = parts.pop() ?? "";
        for (const line of parts) {
          const trimmed = line.trim();
          if (trimmed) handler(trimmed, write);
        }
      });
      resolve({ socket, close: () => socket.destroy() });
    });
    socket.once("error", reject);
  });
}

function authenticate(
  bridge: GodotRpcBridge,
  socket: Socket,
  projectPath = "D:/proj",
): Promise<void> {
  const before = bridge.listClients().filter((c) => Boolean(c.projectPath)).length;
  socket.write(
    `${JSON.stringify({
      type: "editor_ready",
      godotVersion: "4.3",
      projectPath,
      token: bridge.getAuthToken(),
    })}\n`,
  );
  return waitFor(
    () => bridge.listClients().filter((c) => Boolean(c.projectPath)).length > before,
    "editor_ready authenticated",
  );
}

describe("GodotRpcBridge", () => {
  let bridge: GodotRpcBridge | null = null;
  let endpointDir = "";

  function isolateEndpoint(): void {
    endpointDir = mkdtempSync(join(tmpdir(), "xagent-rpc-vitest-"));
    setGodotRpcEndpointPathForTests(join(endpointDir, "x-agent-godot-rpc.json"));
  }

  afterEach(async () => {
    if (bridge) {
      await bridge.stop();
      bridge = null;
    }
    setGodotRpcEndpointPathForTests(null);
    if (endpointDir) {
      rmSync(endpointDir, { recursive: true, force: true });
      endpointDir = "";
    }
  });

  it("start 发 token；无客户端时请求报错", async () => {
    isolateEndpoint();
    bridge = new GodotRpcBridge();
    const port = nextPort();
    const status = await bridge.start(port);
    expect(status.running).toBe(true);
    expect(bridge.getStatus().clients).toBe(0);
    expect(bridge.getAuthToken().length).toBeGreaterThan(0);

    const noClient = await bridge.request({ id: "n1", method: "ping" }, 500);
    expect(noClient.ok).toBe(false);
    if (!noClient.ok) expect(noClient.error).toBe("no Godot editor connected");
  });

  it("port zero advertises the actual OS-assigned endpoint", async () => {
    isolateEndpoint(); bridge = new GodotRpcBridge();
    const status = await bridge.start(0);
    expect(status.running).toBe(true); expect(status.port).toBeGreaterThan(0);
    const endpoint = JSON.parse(readFileSync(godotRpcEndpointPath(), "utf8"));
    expect(endpoint.port).toBe(status.port);
  });

  it("restarting the same bridge restores RPC calls and retains project routing", async () => {
    isolateEndpoint();
    bridge = new GodotRpcBridge();
    bridge.setCurrentCwd("D:/proj");
    await bridge.start(0);
    await bridge.stop();
    const restarted = await bridge.start(0);
    const mock = await connectMockClient(restarted.port, (line, write) => {
      const request = JSON.parse(line) as { id: string };
      write({ id: request.id, ok: true, result: "pong" });
    });
    try {
      await authenticate(bridge, mock.socket);
      expect(await bridge.request({ id: "restart-ping", method: "ping" })).toMatchObject({ ok: true });
      expect(bridge.getCurrentCwd()?.replace(/\\/g, "/").toLowerCase()).toBe("d:/proj");
      bridge.setCurrentCwd("D:/other");
      expect(await bridge.request({ id: "cross-project", method: "ping" })).toMatchObject({ ok: false });
    } finally {
      mock.close();
    }
  });

  it("coalesces concurrent starts into one listening endpoint", async () => {
    isolateEndpoint();
    bridge = new GodotRpcBridge();
    const [first, second] = await Promise.all([bridge.start(0), bridge.start(0)]);
    expect(first.running).toBe(true);
    expect(second.port).toBe(first.port);
  });

  it("editor_ready 握手 + ping 请求响应 + 超时", async () => {
    isolateEndpoint();
    bridge = new GodotRpcBridge();
    const port = nextPort();
    await bridge.start(port);

    const mock = await connectMockClient(port, (line, write) => {
      const msg = JSON.parse(line) as { id: string; method: string };
      if (msg.method === "ping") {
        write({ id: msg.id, ok: true, result: { pong: true } });
      }
    });
    await waitFor(() => bridge!.getStatus().clients === 1, "one client connected");

    await authenticate(bridge, mock.socket);
    expect(bridge.getStatus().lastEvent?.type).toBe("editor_ready");
    expect(JSON.stringify(bridge.getStatus())).not.toContain(bridge.getAuthToken());

    const ping = await bridge.request({ id: "p1", method: "ping" }, 2000);
    expect(ping.ok).toBe(true);
    if (ping.ok) {
      expect((ping as { result: { pong: boolean } }).result.pong).toBe(true);
    }

    const timed = await bridge.request({ id: "t1", method: "stop_scene" }, 150);
    expect(timed.ok).toBe(false);
    if (!timed.ok) expect(timed.error).toBe("timeout");

    mock.close();
    await waitFor(() => bridge!.getStatus().clients === 0, "client cleared");
    expect(bridge.getStatus().lastEvent?.type).toBe("disconnected");
  });

  it("only accepts responses from the authenticated editor that received the request", async () => {
    isolateEndpoint();
    bridge = new GodotRpcBridge();
    const { port } = await bridge.start(0);
    const owner = await connectMockClient(port, () => {});
    await authenticate(bridge, owner.socket);
    const other = await connectMockClient(port, () => {});
    const events: string[] = [];
    bridge.onStatus(({ lastEvent }) => {
      if (lastEvent?.type === "scene_changed") events.push(lastEvent.path);
    });
    const pending = bridge.request({ id: "ping-owner", method: "ping" }, 5000);
    // Use the next handshake and scene event as TCP ordering barriers on the other socket.
    other.socket.write('{"type":"scene_changed","path":"untrusted"}\n');
    other.socket.write('{"id":"ping-owner","ok":true,"result":"anonymous"}\n');
    await authenticate(bridge, other.socket, "D:/other");
    other.socket.write('{"id":"ping-owner","ok":true,"result":"wrong editor"}\n');
    other.socket.write('{"type":"scene_changed","path":"ready"}\n');
    await waitFor(() => events.includes("ready"), "other editor sent its frames");
    const otherId = bridge.listClients().find((c) => c.projectPath === "D:/other")!.id;
    expect(await bridge.request({ id: "ping-owner", method: "ping" }, 500, { clientId: otherId }))
      .toMatchObject({ ok: false, error: "duplicate Godot request id" });
    owner.socket.write('{"id":"ping-owner","ok":"invalid"}\n');
    owner.socket.write('{"id":"ping-owner","ok":true,"result":"owner","routedTo":"forged"}\n');
    expect(await pending).toEqual({ id: "ping-owner", ok: true, result: "owner" });
    expect(events).not.toContain("untrusted");
    owner.close();
    other.close();
  });

  it("isolates oversized and malformed handshakes from an existing editor", async () => {
    isolateEndpoint();
    bridge = new GodotRpcBridge();
    const { port } = await bridge.start(0);
    const owner = await connectMockClient(port, () => {});
    await authenticate(bridge, owner.socket);
    const ready = bridge.getStatus().lastEvent;
    for (const frame of [
      "x".repeat(256 * 1024),
      JSON.stringify({ type: "editor_ready", token: bridge.getAuthToken(), projectPath: {}, godotVersion: "4" }) + "\n",
    ]) {
      const bad = await connectMockClient(port, () => {});
      await waitFor(() => bridge!.getStatus().clients === 2, "new socket");
      bad.socket.write(frame);
      await waitFor(() => bridge!.getStatus().clients === 1, "discard invalid handshake");
      expect(bridge.getStatus().lastEvent).toEqual(ready);
      bad.close();
    }
    owner.close();
  });

  it("keeps the active editor in the workspace on connect, disconnect and reconnect", async () => {
    isolateEndpoint();
    bridge = new GodotRpcBridge();
    bridge.setCurrentCwd("D:/proj");
    const { port } = await bridge.start(0);
    const other = await connectMockClient(port, () => {});
    await authenticate(bridge, other.socket, "D:/other");
    expect(bridge.getStatus().activeClientId).toBeNull();
    const main = await connectMockClient(port, () => main.close());
    await authenticate(bridge, main.socket);
    const first = bridge.listClients().find((c) => c.projectPath === "D:/proj")!;
    expect(bridge.getStatus().activeClientId).toBe(first.id);
    const pending = bridge.request({ id: "disconnect", method: "ping" }, 5000);
    expect(await pending).toMatchObject({ ok: false, error: "Godot editor disconnected" });
    expect(bridge.getStatus().activeClientId).toBeNull();
    const reconnected = await connectMockClient(port, () => {});
    await authenticate(bridge, reconnected.socket);
    const next = bridge.listClients().find((c) => c.projectPath === "D:/proj")!;
    expect(next.id).not.toBe(first.id);
    expect(bridge.getStatus().activeClientId).toBe(next.id);
    other.close();
    reconnected.close();
  });

  it("错误 token 握手被拒并累计 handshakeFailures", async () => {
    isolateEndpoint();
    bridge = new GodotRpcBridge();
    const port = nextPort();
    await bridge.start(port);

    const mock = await connectMockClient(port, () => {});
    await waitFor(() => bridge!.getStatus().clients === 1, "connected");
    mock.socket.write(
      `${JSON.stringify({
        type: "editor_ready",
        godotVersion: "4.3",
        projectPath: "D:/proj",
        token: "wrong",
      })}\n`,
    );
    await waitFor(() => bridge!.getStatus().clients === 0, "bad token disconnects");
    expect(bridge.getStatus().handshakeFailures ?? 0).toBe(1);
    expect(bridge.getStatus().lastHandshakeFailure).toBe("bad_token");
    expect(typeof bridge.getStatus().warning).toBe("string");
    mock.close();
  });

  it("多客户端：请求路由到 active client 或显式 clientId", async () => {
    isolateEndpoint();
    bridge = new GodotRpcBridge();
    const port = nextPort();
    await bridge.start(port);

    const mockA = await connectMockClient(port, (line, write) => {
      const msg = JSON.parse(line) as { id?: string; method?: string };
      if (typeof msg.id !== "string" || typeof msg.method !== "string") return;
      write({ id: msg.id, ok: true, result: { from: "A" } });
    });
    await waitFor(() => bridge!.getStatus().clients === 1, "client A tcp");
    await authenticate(bridge, mockA.socket);

    const mockB = await connectMockClient(port, (line, write) => {
      const msg = JSON.parse(line) as { id?: string; method?: string };
      if (typeof msg.id !== "string" || typeof msg.method !== "string") return;
      write({ id: msg.id, ok: true, result: { from: "B" } });
    });
    await waitFor(() => bridge!.getStatus().clients === 2, "client B tcp");
    await authenticate(bridge, mockB.socket);

    const infos = bridge.listClients();
    expect(infos).toHaveLength(2);
    const idA = infos[0]!.id;
    const idB = infos[1]!.id;
    expect(idA).not.toBe(idB);

    expect(bridge.setActiveClient(idB)).toBe(true);
    expect(bridge.getStatus().activeClientId).toBe(idB);

    const pingB = await bridge.request({ id: "pb", method: "ping" }, 2000);
    expect((pingB as { result: { from: string } }).result.from).toBe("B");

    const unavailable = await bridge.request({ id: "empty", method: "ping" }, 2000, { clientId: "" });
    expect(unavailable).toMatchObject({ ok: false, error: "Godot client not found or not authenticated" });

    const pingA = await bridge.request({ id: "pa", method: "ping" }, 2000, {
      clientId: idA,
    });
    expect((pingA as { result: { from: string } }).result.from).toBe("A");

    mockA.close();
    mockB.close();
    await waitFor(() => bridge!.getStatus().clients === 0, "both cleared");
  });

  it("端口占用：fallbackPorts=0 失败，默认回退下一端口", async () => {
    isolateEndpoint();
    const a = new GodotRpcBridge();
    const b = new GodotRpcBridge();
    const port = nextPort();
    const started = await a.start(port, { fallbackPorts: 0 });
    expect(started.running).toBe(true);

    const noFallback = await b.start(port, { fallbackPorts: 0 });
    expect(noFallback.running).toBe(false);
    expect(noFallback.error?.length ?? 0).toBeGreaterThan(0);

    const fallback = await b.start(port);
    expect(fallback.running).toBe(true);
    expect(fallback.port).toBe(port + 1);
    expect(fallback.warning).toContain(String(port));

    await a.stop();
    await b.stop();

    const recovered = await b.start(port, { fallbackPorts: 0 });
    expect(recovered.running).toBe(true);
    expect(recovered.error).toBeUndefined();
    await b.stop();
    await a.stop();
  });

  it("start 复用上次 endpoint 的 token；stop 不删除 endpoint", async () => {
    isolateEndpoint();
    const epPath = join(endpointDir, "x-agent-godot-rpc.json");
    const b1 = new GodotRpcBridge();
    const port = nextPort();
    await b1.start(port);
    const token1 = b1.getAuthToken();
    expect(token1).toMatch(/^[0-9a-f]{32}$/);
    expect(b1.getStatus().startedAt ?? 0).toBeGreaterThan(0);
    expect(existsSync(epPath)).toBe(true);
    await b1.stop();
    expect(existsSync(epPath)).toBe(true);

    const b2 = new GodotRpcBridge();
    const status = await b2.start(port);
    expect(status.running).toBe(true);
    expect(b2.getAuthToken()).toBe(token1);
    expect(status.warning).toContain("沿用上次 endpoint");
    await b2.stop();
    bridge = null; // b1/b2 已手动 stop
  });

  it("非法 endpoint（host 非回环 / token 格式错 / JSON 损坏）不复用", async () => {
    isolateEndpoint();
    const epPath = join(endpointDir, "x-agent-godot-rpc.json");

    writeFileSync(
      epPath,
      JSON.stringify({ host: "0.0.0.0", port: 1, token: "a".repeat(32) }),
    );
    const b1 = new GodotRpcBridge();
    await b1.start(nextPort());
    expect(b1.getAuthToken()).not.toBe("a".repeat(32));
    await b1.stop();

    writeFileSync(
      epPath,
      JSON.stringify({ host: "127.0.0.1", port: 1, token: "not-hex" }),
    );
    const b2 = new GodotRpcBridge();
    await b2.start(nextPort());
    expect(b2.getAuthToken()).toMatch(/^[0-9a-f]{32}$/);
    await b2.stop();

    writeFileSync(epPath, "{ this is not valid json");
    const b3 = new GodotRpcBridge();
    const s3 = await b3.start(nextPort());
    expect(s3.running).toBe(true);
    expect(b3.getAuthToken()).toMatch(/^[0-9a-f]{32}$/);
    await b3.stop();
  });

  it("缺 token 的 editor_ready（旧插件）握手失败", async () => {
    isolateEndpoint();
    bridge = new GodotRpcBridge();
    const port = nextPort();
    await bridge.start(port);

    const mock = await connectMockClient(port, () => {});
    await waitFor(() => bridge!.getStatus().clients === 1, "connected");
    mock.socket.write(
      `${JSON.stringify({
        type: "editor_ready",
        godotVersion: "4.3",
        projectPath: "D:/proj",
      })}\n`,
    );
    await waitFor(() => bridge!.getStatus().clients === 0, "missing token 断开");
    expect(bridge.getStatus().handshakeFailures ?? 0).toBe(1);
    expect(bridge.getStatus().lastHandshakeFailure).toBe("missing_token");
    mock.close();
  });

  it("默认 endpoint 路径指向家目录", () => {
    expect(godotRpcEndpointPath()).toContain(".pi");
    expect(godotRpcEndpointPath().endsWith("x-agent-godot-rpc.json")).toBe(true);
  });

  it("setCurrentCwd 绑定后，只有匹配项目的客户端才接收请求", async () => {
    isolateEndpoint();
    bridge = new GodotRpcBridge();
    const port = nextPort();
    await bridge.start(port);

    const mockMain = await connectMockClient(port, (line, write) => {
      const msg = JSON.parse(line) as { id: string; method: string };
      write({ id: msg.id, ok: true, result: { from: "main" } });
    });
    await waitFor(() => bridge!.getStatus().clients === 1, "main tcp");
    await authenticate(bridge, mockMain.socket, "D:/proj");

    const mockOther = await connectMockClient(port, (line, write) => {
      const msg = JSON.parse(line) as { id: string; method: string };
      write({ id: msg.id, ok: true, result: { from: "other" } });
    });
    await waitFor(() => bridge!.getStatus().clients === 2, "other tcp");
    await authenticate(bridge, mockOther.socket, "D:/other");

    expect(bridge.listClients()).toHaveLength(2);

    // 绑定到 D:/proj：默认路由只会命中 main。
    bridge.setCurrentCwd("D:/proj");
    const ok = await bridge.request({ id: "main-default", method: "ping" }, 2000);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect((ok as { result: { from: string } }).result.from).toBe("main");
    }

    // 显式选中 other 项目下的客户端 → 拒绝（不静默改道）。
    const otherInfos = bridge.listClients().filter((c) => c.projectPath === "D:/other");
    expect(otherInfos).toHaveLength(1);
    const otherId = otherInfos[0]!.id;
    const cross = await bridge.request(
      { id: "cross", method: "ping" },
      2000,
      { clientId: otherId },
    );
    expect(cross.ok).toBe(false);
    if (!cross.ok) expect(cross.error).toMatch(/不属于当前会话项目/);

    // 解除绑定后又可接受任意客户端。
    bridge.setCurrentCwd(null);
    const free = await bridge.request(
      { id: "free", method: "ping" },
      2000,
      { clientId: otherId },
    );
    expect(free.ok).toBe(true);
    if (free.ok) {
      expect((free as { result: { from: string } }).result.from).toBe("other");
    }

    mockMain.close();
    mockOther.close();
    await waitFor(() => bridge!.getStatus().clients === 0, "cleared");
  });

  it("AbortSignal 已 abort 的请求立即 resolve aborted，不再等 timeout", async () => {
    isolateEndpoint();
    bridge = new GodotRpcBridge();
    const port = nextPort();
    await bridge.start(port);

    const mock = await connectMockClient(port, () => {
      // 不响应，让请求靠 timeout / abort 收尾。
    });
    await waitFor(() => bridge!.getStatus().clients === 1, "tcp");
    await authenticate(bridge, mock.socket);

    // 1) signal 在 send 之前已 abort → 同步返回 aborted。
    const c1 = new AbortController();
    c1.abort();
    const r1 = await bridge.request(
      { id: "pre-abort", method: "ping" },
      2000,
      { signal: c1.signal },
    );
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.error).toBe("aborted");

    // 2) 请求中途中途 abort → 立刻 resolve aborted，不再等 5s timeout。
    const c2 = new AbortController();
    const start = Date.now();
    const promise = bridge.request(
      { id: "mid-abort", method: "ping" },
      5000,
      { signal: c2.signal },
    );
    setTimeout(() => c2.abort(), 50);
    const r2 = await promise;
    const elapsed = Date.now() - start;
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.error).toBe("aborted");
    // 不应等满 5s；50ms abort + 余量 < 500ms。
    expect(elapsed).toBeLessThan(500);

    // pending 应已被清理。
    expect(bridge.listClients()).toHaveLength(1);
    mock.close();
    await waitFor(() => bridge!.getStatus().clients === 0, "cleared");
  });

  it("bridge.stop() 通过 bridgeAbortController 取消 pending，无需靠各自 timeout", async () => {
    isolateEndpoint();
    bridge = new GodotRpcBridge();
    const port = nextPort();
    await bridge.start(port);

    const mock = await connectMockClient(port, () => {
      // 不响应，依赖 stop() 主动 abort。
    });
    await waitFor(() => bridge!.getStatus().clients === 1, "tcp");
    await authenticate(bridge, mock.socket);

    const start = Date.now();
    const promise = bridge.request(
      { id: "stop-abort", method: "ping" },
      10_000,
    );
    // 50ms 后 stop() → bridgeAbortController.abort()
    setTimeout(() => void bridge!.stop(), 50);
    const r = await promise;
    const elapsed = Date.now() - start;
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/stopped|aborted/);
    expect(elapsed).toBeLessThan(1000);

    mock.close();
  });

  it("setCurrentCwd 切换项目时，原本 active 的客户端不匹配会重置", async () => {
    isolateEndpoint();
    bridge = new GodotRpcBridge();
    const port = nextPort();
    await bridge.start(port);

    const mockA = await connectMockClient(port, (line, write) => {
      const msg = JSON.parse(line) as { id: string; method: string };
      write({ id: msg.id, ok: true, result: { from: "A" } });
    });
    await waitFor(() => bridge!.getStatus().clients === 1, "A tcp");
    await authenticate(bridge, mockA.socket, "D:/projA");

    const mockB = await connectMockClient(port, (line, write) => {
      const msg = JSON.parse(line) as { id: string; method: string };
      write({ id: msg.id, ok: true, result: { from: "B" } });
    });
    await waitFor(() => bridge!.getStatus().clients === 2, "B tcp");
    await authenticate(bridge, mockB.socket, "D:/projB");

    const idA = bridge.listClients().find((c) => c.projectPath === "D:/projA")!.id;
    const idB = bridge.listClients().find((c) => c.projectPath === "D:/projB")!.id;

    bridge.setCurrentCwd("D:/projA");
    expect(bridge.setActiveClient(idA)).toBe(true);
    expect(bridge.getStatus().activeClientId).toBe(idA);

    // 切换到 projB：原 active 不匹配 → 重置为首个匹配客户端（idB）。
    bridge.setCurrentCwd("D:/projB");
    expect(bridge.getStatus().activeClientId).toBe(idB);

    // 显式切到 projA 的客户端 → 拒绝。
    expect(bridge.setActiveClient(idA)).toBe(false);

    mockA.close();
    mockB.close();
    await waitFor(() => bridge!.getStatus().clients === 0, "cleared");
  });
}, 30000);
