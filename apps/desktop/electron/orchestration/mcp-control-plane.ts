/**
 * Scoped-token localhost HTTP JSON-RPC MCP Control Plane for X-agent 2.0 (P1/P2).
 * Exposes structured team collaboration, plan/design/review submission, memory search,
 * confirmed context retrieval, and decoupled Godot 4.7 documentation lookup.
 * Strictly validates per-attempt bearer tokens and NEVER allows agents to self-approve plans,
 * expand L2 permissions, or mark user confirmation complete.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import type {
  DesignOptionsSubmission,
  EscalationSubmission,
  PlanSubmissionInput,
  ReviewVerdictSubmission,
  TaskResultSubmission,
  TeamPostMessageInput,
} from "../../shared/orchestration";
import {
  validateDesignOptionsSubmission,
  validateEscalationSubmission,
  validatePlanSubmission,
  validateReviewVerdictSubmission,
  validateTaskResultSubmission,
  validateTeamPostMessage,
} from "../../shared/orchestration";
import type { GodotDocsService } from "../knowledge/godot-docs-service";
import type { OrchestrationStore } from "./store";

export type ScopedAttemptToken = {
  token: string;
  requirementId: string;
  planVersion?: number;
  taskId?: string;
  attemptId: string;
  roleId: string;
  isLead: boolean;
  readOnly: boolean;
  workspacePath: string;
  issuedAt: number;
  revoked: boolean;
};

export type McpControlPlaneHandlers = {
  getAvailableRoles: (requirementId: string) => { all: Set<string>; unavailable: Set<string> };
  getConfirmedContext: (scope: ScopedAttemptToken) => Record<string, unknown>;
  onTeamPostMessage: (
    scope: ScopedAttemptToken,
    input: TeamPostMessageInput,
  ) => Promise<{ ok: boolean; messageId?: string; wokenRoles?: string[]; error?: string }>;
  onSubmitDesignOptions: (
    scope: ScopedAttemptToken,
    input: DesignOptionsSubmission,
  ) => Promise<{ ok: boolean; error?: string }>;
  onSubmitPlan: (
    scope: ScopedAttemptToken,
    input: PlanSubmissionInput,
  ) => Promise<{ ok: boolean; planVersion?: number; error?: string }>;
  onSubmitTaskResult: (
    scope: ScopedAttemptToken,
    input: TaskResultSubmission,
  ) => Promise<{ ok: boolean; error?: string }>;
  onSubmitReviewVerdict: (
    scope: ScopedAttemptToken,
    input: ReviewVerdictSubmission,
  ) => Promise<{ ok: boolean; error?: string }>;
  onRequestEscalation: (
    scope: ScopedAttemptToken,
    input: EscalationSubmission,
  ) => Promise<{ ok: boolean; approvalId?: string; error?: string }>;
};

const MCP_TOOL_DEFINITIONS = [
  {
    name: "team_post_message",
    description: "Post a structured message to the team discussion room with explicit role mentions (never parsed from raw text).",
    inputSchema: {
      type: "object",
      required: ["intent", "summary", "body"],
      properties: {
        topicId: { type: "string" },
        mentions: { type: "array", items: { type: "string" } },
        intent: { type: "string" },
        summary: { type: "string" },
        body: { type: "string" },
        refs: { type: "array", items: { type: "string" } },
      },
    },
  },
  {
    name: "submit_design_options",
    description: "Lead-only: submit structured design option comparisons for user selection.",
    inputSchema: {
      type: "object",
      required: ["options", "recommendationRationale"],
      properties: {
        options: { type: "array" },
        recommendationRationale: { type: "string" },
        sources: { type: "array" },
      },
    },
  },
  {
    name: "submit_plan",
    description: "Lead-only: submit a versioned implementation plan with DAG tasks, fileScopes, and acceptance criteria.",
    inputSchema: {
      type: "object",
      required: ["profile", "summary", "tasks", "acceptanceCriteria", "verificationPlan"],
      properties: {
        profile: { type: "string", enum: ["quick", "standard", "full"] },
        summary: { type: "string" },
        tasks: { type: "array" },
        acceptanceCriteria: { type: "array" },
        verificationPlan: { type: "string" },
      },
    },
  },
  {
    name: "submit_task_result",
    description: "Submit structured completion summary for the current attempt.",
    inputSchema: {
      type: "object",
      required: ["taskId", "attemptId", "summary"],
      properties: {
        taskId: { type: "string" },
        attemptId: { type: "string" },
        changedFiles: { type: "array", items: { type: "string" } },
        summary: { type: "string" },
        openRisks: { type: "array", items: { type: "string" } },
      },
    },
  },
  {
    name: "submit_review_verdict",
    description: "Independent reviewer: submit structured verdict mapped to acceptance criteria.",
    inputSchema: {
      type: "object",
      required: ["candidateDigest", "passed", "summary", "specCoverage"],
      properties: {
        candidateDigest: { type: "string" },
        passed: { type: "boolean" },
        summary: { type: "string" },
        findings: { type: "array" },
        specCoverage: { type: "array" },
      },
    },
  },
  {
    name: "request_escalation",
    description: "Request L1 Lead or L2 User authorization / report missing prerequisites.",
    inputSchema: {
      type: "object",
      required: ["actionKind", "reason"],
      properties: {
        actionKind: { type: "string" },
        targetPaths: { type: "array", items: { type: "string" } },
        command: { type: "string" },
        reason: { type: "string" },
      },
    },
  },
  {
    name: "get_confirmed_context",
    description: "Read the host's authoritative confirmed design, active plan version, and acceptance criteria.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "memory_search",
    description: "Search active 3-tier long-term memories (personal, project, role) by keywords.",
    inputSchema: {
      type: "object",
      required: ["query"],
      properties: { query: { type: "string" }, limit: { type: "number" } },
    },
  },
  {
    name: "godot_docs_search",
    description: "Search built-in Godot 4.7 distilled documentation chapters.",
    inputSchema: {
      type: "object",
      required: ["query"],
      properties: { query: { type: "string" }, limit: { type: "number" } },
    },
  },
  {
    name: "godot_docs_read",
    description: "Read a specific Godot 4.7 documentation markdown chapter.",
    inputSchema: {
      type: "object",
      required: ["path"],
      properties: { path: { type: "string" } },
    },
  },
] as const;

/** Loopback-only HTTP MCP server hosting X-agent 2.0 structured tools. */
export class McpControlPlaneServer {
  private server: Server | null = null;
  private port = 0;
  private tokens = new Map<string, ScopedAttemptToken>();

  constructor(
    private readonly store: OrchestrationStore,
    private readonly godotDocs: GodotDocsService,
    private readonly handlers: McpControlPlaneHandlers,
  ) {}

  async start(): Promise<{ url: string; port: number }> {
    if (this.server && this.port > 0) {
      return { url: `http://127.0.0.1:${this.port}/mcp`, port: this.port };
    }

    this.server = createServer((req, res) => {
      void this.handleHttp(req, res);
    });

    await new Promise<void>((resolveStart, rejectStart) => {
      this.server!.once("error", rejectStart);
      this.server!.listen(0, "127.0.0.1", () => {
        const addr = this.server!.address();
        if (addr && typeof addr === "object") {
          this.port = addr.port;
        }
        resolveStart();
      });
    });

    return { url: `http://127.0.0.1:${this.port}/mcp`, port: this.port };
  }

  async stop(): Promise<void> {
    this.tokens.clear();
    if (!this.server) return;
    const srv = this.server;
    this.server = null;
    this.port = 0;
    await new Promise<void>((resolveStop) => {
      srv.close(() => resolveStop());
    });
  }

  getUrl(): string | null {
    return this.port > 0 ? `http://127.0.0.1:${this.port}/mcp` : null;
  }

  /** Mint a short-lived bearer token tightly scoped to one execution attempt. */
  issueToken(
    input: Omit<ScopedAttemptToken, "token" | "issuedAt" | "revoked">,
  ): ScopedAttemptToken {
    const token = randomBytes(24).toString("hex");
    const rec: ScopedAttemptToken = {
      ...input,
      token,
      issuedAt: Date.now(),
      revoked: false,
    };
    this.tokens.set(token, rec);
    return rec;
  }

  revokeAttemptTokens(attemptId: string): void {
    for (const rec of this.tokens.values()) {
      if (rec.attemptId === attemptId) rec.revoked = true;
    }
  }

  private async handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== "POST" || req.url !== "/mcp") {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Not found" }));
      return;
    }

    const auth = req.headers.authorization ?? "";
    const match = auth.match(/^Bearer\s+([A-Za-z0-9_-]+)$/);
    const scope = match?.[1] ? this.tokens.get(match[1]) : undefined;
    if (!scope || scope.revoked) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid or revoked attempt token" }));
      return;
    }

    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > 2 * 1024 * 1024) {
        res.writeHead(413, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Payload too large" }));
        return;
      }
      chunks.push(buf);
    }

    let body: Record<string, unknown>;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }));
      return;
    }

    const id = body.id ?? null;
    const method = String(body.method ?? "");
    const params =
      typeof body.params === "object" && body.params !== null
        ? (body.params as Record<string, unknown>)
        : {};

    const sendOk = (result: unknown) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
    };
    const sendErr = (code: number, message: string) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }));
    };

    if (method === "initialize") {
      sendOk({
        protocolVersion: "2025-03-26",
        serverInfo: { name: "x-agent-control", version: "2.0.0" },
        capabilities: { tools: {} },
      });
      return;
    }

    if (method === "tools/list") {
      sendOk({ tools: MCP_TOOL_DEFINITIONS });
      return;
    }

    if (method === "tools/call") {
      const toolName = String(params.name ?? "");
      const args =
        typeof params.arguments === "object" && params.arguments !== null
          ? (params.arguments as Record<string, unknown>)
          : {};
      const out = await this.dispatchTool(scope, toolName, args);
      sendOk({
        isError: !out.ok,
        content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
      });
      return;
    }

    sendErr(-32601, `Unsupported MCP method: ${method}`);
  }

  private async dispatchTool(
    scope: ScopedAttemptToken,
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    // Hard prohibition: agents may never approve plans, expand L2 permissions, or confirm completion.
    if (
      toolName === "approve_plan" ||
      toolName === "confirm_delivery" ||
      toolName === "grant_l2_permission"
    ) {
      return { ok: false, error: `Forbidden: agents cannot invoke ${toolName}; user action required.` };
    }

    switch (toolName) {
      case "get_confirmed_context":
        return { ok: true, context: this.handlers.getConfirmedContext(scope) };

      case "team_post_message": {
        const roles = this.handlers.getAvailableRoles(scope.requirementId);
        const v = validateTeamPostMessage(args, roles.all);
        if (!v.ok) return { ok: false, errors: v.errors };
        return await this.handlers.onTeamPostMessage(scope, v.value);
      }

      case "submit_design_options": {
        if (!scope.isLead) {
          return { ok: false, error: "Only the Lead role may submit design options." };
        }
        const v = validateDesignOptionsSubmission(args);
        if (!v.ok) return { ok: false, errors: v.errors };
        return await this.handlers.onSubmitDesignOptions(scope, v.value);
      }

      case "submit_plan": {
        if (!scope.isLead) {
          return { ok: false, error: "Only the Lead role may submit implementation plans." };
        }
        const roles = this.handlers.getAvailableRoles(scope.requirementId);
        const v = validatePlanSubmission(args, roles.all, roles.unavailable);
        if (!v.ok) return { ok: false, errors: v.errors };
        return await this.handlers.onSubmitPlan(scope, v.value);
      }

      case "submit_task_result": {
        const v = validateTaskResultSubmission(args);
        if (!v.ok) return { ok: false, errors: v.errors };
        if (v.value.attemptId !== scope.attemptId) {
          return { ok: false, error: "Attempt ID mismatch with scoped MCP token." };
        }
        return await this.handlers.onSubmitTaskResult(scope, v.value);
      }

      case "submit_review_verdict": {
        const v = validateReviewVerdictSubmission(args);
        if (!v.ok) return { ok: false, errors: v.errors };
        return await this.handlers.onSubmitReviewVerdict(scope, v.value);
      }

      case "request_escalation": {
        const v = validateEscalationSubmission(args);
        if (!v.ok) return { ok: false, errors: v.errors };
        return await this.handlers.onRequestEscalation(scope, v.value);
      }

      case "memory_search": {
        const query = typeof args.query === "string" ? args.query : "";
        const limit = typeof args.limit === "number" ? args.limit : 6;
        const req = this.store.getRequirement(scope.requirementId);
        const hits = this.store.searchMemories(query, {
          projectPath: req?.projectPath,
          roleId: scope.roleId,
          limit,
        });
        return { ok: true, count: hits.length, entries: hits };
      }

      case "godot_docs_search": {
        const query = typeof args.query === "string" ? args.query : "";
        const limit = typeof args.limit === "number" ? args.limit : 6;
        if (!this.godotDocs.isAvailable()) {
          return { ok: false, error: "Godot 4.7 documentation directory not found." };
        }
        return { ok: true, hits: this.godotDocs.search(query, limit) };
      }

      case "godot_docs_read": {
        const path = typeof args.path === "string" ? args.path : "";
        return this.godotDocs.readChapter(path);
      }

      default:
        return { ok: false, error: `Unknown MCP control tool: ${toolName}` };
    }
  }
}
