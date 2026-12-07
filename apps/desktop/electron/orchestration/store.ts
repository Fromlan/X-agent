/**
 * Local SQLite persistence store for X-agent 2.0 orchestration (P0-07).
 * Uses Node 24 / Electron 43 built-in `node:sqlite` (zero native rebuild friction on Windows)
 * with WAL mode, busy_timeout, schema migrations, atomic Outbox state transitions,
 * FTS5 memory search indexing, and crash-recovery orphan tracking.
 */
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import type {
  ApprovalRequest,
  CircuitBreakerConfig,
  DiscussionMessage,
  ExecutionAttempt,
  MemoryEntry,
  MemoryTier,
  OrchestrationEvent,
  RequirementRecord,
  TeamConfig,
} from "../../shared/orchestration";
import { DEFAULT_CIRCUIT_BREAKER_CONFIG } from "../../shared/orchestration";

type SqliteStatement = {
  run: (...params: unknown[]) => { changes: number | bigint; lastInsertRowid: number | bigint };
  get: (...params: unknown[]) => Record<string, unknown> | undefined;
  all: (...params: unknown[]) => Array<Record<string, unknown>>;
};

type SqliteDatabase = {
  exec: (sql: string) => void;
  prepare: (sql: string) => SqliteStatement;
  close: () => void;
};

const requireNode = createRequire(import.meta.url);

function openNativeSqlite(dbPath: string): SqliteDatabase {
  const mod = requireNode("node:sqlite") as {
    DatabaseSync: new (path: string) => SqliteDatabase;
  };
  return new mod.DatabaseSync(dbPath);
}

/** Resolve default isolated X-agent 2.0 data root (`~/.x-agent`, decoupled from `~/.pi/agent`). */
export function getXAgent2DataRoot(): string {
  return process.env.X_AGENT_2_HOME?.trim() || join(homedir(), ".x-agent");
}

export function getDefaultOrchestrationDbPath(): string {
  return join(getXAgent2DataRoot(), "orchestration.db");
}

const SCHEMA_VERSION = 1;

/**
 * Single-writer SQLite persistence backing all X-agent 2.0 authoritative state.
 * Guarantees atomic state + event + outbox persistence and crash-safe WAL recovery.
 */
export class OrchestrationStore {
  private readonly db: SqliteDatabase;
  readonly dbPath: string;
  private closed = false;

  constructor(dbPath = getDefaultOrchestrationDbPath()) {
    this.dbPath = dbPath;
    if (dbPath !== ":memory:") {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = openNativeSqlite(dbPath);
    this.configurePragmas();
    this.migrate();
  }

  private configurePragmas(): void {
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.db.exec("PRAGMA synchronous = NORMAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS team_configs (
        project_path TEXT PRIMARY KEY,
        json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS kv_settings (
        key TEXT PRIMARY KEY,
        json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS requirements (
        id TEXT PRIMARY KEY,
        project_path TEXT NOT NULL,
        state TEXT NOT NULL,
        queue_order INTEGER NOT NULL,
        json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_requirements_project ON requirements(project_path, queue_order);

      CREATE TABLE IF NOT EXISTS approvals (
        id TEXT PRIMARY KEY,
        requirement_id TEXT NOT NULL,
        status TEXT NOT NULL,
        json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_approvals_req ON approvals(requirement_id, status);

      CREATE TABLE IF NOT EXISTS discussions (
        id TEXT PRIMARY KEY,
        requirement_id TEXT NOT NULL,
        topic_id TEXT,
        json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_discussions_req ON discussions(requirement_id, created_at);

      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        timestamp TEXT NOT NULL,
        trace_id TEXT NOT NULL,
        causation_id TEXT,
        requirement_id TEXT NOT NULL,
        plan_version INTEGER,
        role_id TEXT,
        attempt_id TEXT,
        external_session_id TEXT,
        type TEXT NOT NULL,
        summary TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_events_req ON events(requirement_id, seq);
      CREATE INDEX IF NOT EXISTS idx_events_trace ON events(trace_id);

      CREATE TABLE IF NOT EXISTS inflight_processes (
        attempt_id TEXT PRIMARY KEY,
        requirement_id TEXT NOT NULL,
        role_id TEXT NOT NULL,
        pid INTEGER NOT NULL,
        process_create_time TEXT,
        workspace_path TEXT NOT NULL,
        started_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS memory_entries (
        id TEXT PRIMARY KEY,
        tier TEXT NOT NULL,
        scope TEXT NOT NULL,
        role_id TEXT,
        project_path TEXT,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        tags_json TEXT NOT NULL,
        source_req_id TEXT NOT NULL,
        source_delivery_version INTEGER NOT NULL,
        status TEXT NOT NULL,
        superseded_by TEXT,
        file_path TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_memory_tier_status ON memory_entries(tier, status);

      CREATE TABLE IF NOT EXISTS sedimentation_ledger (
        dedupe_key TEXT PRIMARY KEY,
        requirement_id TEXT NOT NULL,
        delivery_version INTEGER NOT NULL,
        sedimented_at TEXT NOT NULL
      );
    `);

    // FTS5 virtual table for fast keyword recall across active memories
    this.db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
        memory_id UNINDEXED,
        title,
        content,
        tags,
        scope
      );
    `);

    this.db
      .prepare("INSERT OR REPLACE INTO schema_meta (key, value) VALUES (?, ?)")
      .run("schema_version", String(SCHEMA_VERSION));
  }

  getSchemaVersion(): number {
    const row = this.db
      .prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'")
      .get();
    return row ? Number(row.value) : 0;
  }

  /** Execute multiple store mutations atomically in a single SQLite transaction. */
  transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const result = fn();
      this.db.exec("COMMIT;");
      return result;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK;");
      } catch {
        // ignore rollback error if transaction already closed
      }
      throw err;
    }
  }

  // ── Team Config & Settings ───────────────────────────────────────────────

  saveTeamConfig(config: TeamConfig): void {
    this.db
      .prepare(
        "INSERT OR REPLACE INTO team_configs (project_path, json, updated_at) VALUES (?, ?, ?)",
      )
      .run(config.projectPath.toLowerCase(), JSON.stringify(config), config.updatedAt);
  }

  getTeamConfig(projectPath: string): TeamConfig | null {
    const row = this.db
      .prepare("SELECT json FROM team_configs WHERE project_path = ?")
      .get(projectPath.toLowerCase());
    return row ? (JSON.parse(String(row.json)) as TeamConfig) : null;
  }

  saveCircuitBreakerConfig(config: CircuitBreakerConfig): void {
    this.db
      .prepare("INSERT OR REPLACE INTO kv_settings (key, json, updated_at) VALUES (?, ?, ?)")
      .run("circuit_breaker_config", JSON.stringify(config), new Date().toISOString());
  }

  getCircuitBreakerConfig(): CircuitBreakerConfig {
    const row = this.db
      .prepare("SELECT json FROM kv_settings WHERE key = 'circuit_breaker_config'")
      .get();
    if (!row) return { ...DEFAULT_CIRCUIT_BREAKER_CONFIG };
    return {
      ...DEFAULT_CIRCUIT_BREAKER_CONFIG,
      ...(JSON.parse(String(row.json)) as Partial<CircuitBreakerConfig>),
    };
  }

  // ── Requirements ─────────────────────────────────────────────────────────

  saveRequirement(req: RequirementRecord): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO requirements (id, project_path, state, queue_order, json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        req.id,
        req.projectPath.toLowerCase(),
        req.state,
        req.queueOrder,
        JSON.stringify(req),
        req.updatedAt,
      );
  }

  getRequirement(id: string): RequirementRecord | null {
    const row = this.db.prepare("SELECT json FROM requirements WHERE id = ?").get(id);
    return row ? (JSON.parse(String(row.json)) as RequirementRecord) : null;
  }

  listRequirements(projectPath?: string): RequirementRecord[] {
    const rows = projectPath
      ? this.db
          .prepare(
            "SELECT json FROM requirements WHERE project_path = ? ORDER BY queue_order ASC, updated_at ASC",
          )
          .all(projectPath.toLowerCase())
      : this.db
          .prepare("SELECT json FROM requirements ORDER BY queue_order ASC, updated_at ASC")
          .all();
    return rows.map((r) => JSON.parse(String(r.json)) as RequirementRecord);
  }

  // ── Atomic Outbox: State + Event (+ Optional Inflight Registration) ──────

  recordStateAndEvent(
    req: RequirementRecord,
    event: Omit<OrchestrationEvent, "seq">,
    inflight?: {
      attemptId: string;
      roleId: string;
      pid: number;
      processCreateTime?: string;
      workspacePath: string;
    },
  ): OrchestrationEvent {
    return this.transaction(() => {
      this.saveRequirement(req);
      const saved = this.appendEvent(event);
      if (inflight) {
        this.registerInflightProcess({
          ...inflight,
          requirementId: req.id,
          startedAt: event.timestamp,
        });
      }
      return saved;
    });
  }

  // ── Events ───────────────────────────────────────────────────────────────

  appendEvent(event: Omit<OrchestrationEvent, "seq">): OrchestrationEvent {
    const res = this.db
      .prepare(
        `INSERT INTO events (
          timestamp, trace_id, causation_id, requirement_id, plan_version,
          role_id, attempt_id, external_session_id, type, summary, payload_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        event.timestamp,
        event.traceId,
        event.causationId ?? null,
        event.requirementId,
        event.planVersion ?? null,
        event.roleId ?? null,
        event.attemptId ?? null,
        event.externalSessionId ?? null,
        event.type,
        event.summary,
        JSON.stringify(event.payload ?? {}),
      );
    return {
      seq: Number(res.lastInsertRowid),
      ...event,
    };
  }

  listEvents(options: { requirementId?: string; traceId?: string; limit?: number } = {}): OrchestrationEvent[] {
    const limit = options.limit ?? 200;
    let rows: Array<Record<string, unknown>>;
    if (options.requirementId) {
      rows = this.db
        .prepare("SELECT * FROM events WHERE requirement_id = ? ORDER BY seq DESC LIMIT ?")
        .all(options.requirementId, limit);
    } else if (options.traceId) {
      rows = this.db
        .prepare("SELECT * FROM events WHERE trace_id = ? ORDER BY seq ASC LIMIT ?")
        .all(options.traceId, limit);
    } else {
      rows = this.db.prepare("SELECT * FROM events ORDER BY seq DESC LIMIT ?").all(limit);
    }
    const mapped = rows.map((r) => ({
      seq: Number(r.seq),
      timestamp: String(r.timestamp),
      traceId: String(r.trace_id),
      causationId: r.causation_id ? String(r.causation_id) : undefined,
      requirementId: String(r.requirement_id),
      planVersion: r.plan_version !== null && r.plan_version !== undefined ? Number(r.plan_version) : undefined,
      roleId: r.role_id ? String(r.role_id) : undefined,
      attemptId: r.attempt_id ? String(r.attempt_id) : undefined,
      externalSessionId: r.external_session_id ? String(r.external_session_id) : undefined,
      type: String(r.type) as OrchestrationEvent["type"],
      summary: String(r.summary),
      payload: JSON.parse(String(r.payload_json)) as Record<string, unknown>,
    }));
    return options.traceId ? mapped : mapped.reverse();
  }

  // ── Approvals & Discussions ──────────────────────────────────────────────

  saveApproval(approval: ApprovalRequest): void {
    this.db
      .prepare(
        "INSERT OR REPLACE INTO approvals (id, requirement_id, status, json, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(approval.id, approval.requirementId, approval.status, JSON.stringify(approval), approval.createdAt);
  }

  listApprovals(requirementId?: string, status?: ApprovalRequest["status"]): ApprovalRequest[] {
    let rows: Array<Record<string, unknown>>;
    if (requirementId && status) {
      rows = this.db
        .prepare("SELECT json FROM approvals WHERE requirement_id = ? AND status = ? ORDER BY created_at ASC")
        .all(requirementId, status);
    } else if (requirementId) {
      rows = this.db
        .prepare("SELECT json FROM approvals WHERE requirement_id = ? ORDER BY created_at ASC")
        .all(requirementId);
    } else if (status) {
      rows = this.db
        .prepare("SELECT json FROM approvals WHERE status = ? ORDER BY created_at ASC")
        .all(status);
    } else {
      rows = this.db.prepare("SELECT json FROM approvals ORDER BY created_at ASC").all();
    }
    return rows.map((r) => JSON.parse(String(r.json)) as ApprovalRequest);
  }

  saveDiscussion(message: DiscussionMessage): void {
    this.db
      .prepare(
        "INSERT OR REPLACE INTO discussions (id, requirement_id, topic_id, json, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(
        message.id,
        message.requirementId,
        message.topicId ?? null,
        JSON.stringify(message),
        message.createdAt,
      );
  }

  listDiscussions(requirementId?: string): DiscussionMessage[] {
    const rows = requirementId
      ? this.db
          .prepare("SELECT json FROM discussions WHERE requirement_id = ? ORDER BY created_at ASC")
          .all(requirementId)
      : this.db.prepare("SELECT json FROM discussions ORDER BY created_at ASC").all();
    return rows.map((r) => JSON.parse(String(r.json)) as DiscussionMessage);
  }

  // ── In-Flight Process Tracking (Crash Reconciliation) ────────────────────

  registerInflightProcess(rec: {
    attemptId: string;
    requirementId: string;
    roleId: string;
    pid: number;
    processCreateTime?: string;
    workspacePath: string;
    startedAt: string;
  }): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO inflight_processes (
          attempt_id, requirement_id, role_id, pid, process_create_time, workspace_path, started_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        rec.attemptId,
        rec.requirementId,
        rec.roleId,
        rec.pid,
        rec.processCreateTime ?? null,
        rec.workspacePath,
        rec.startedAt,
      );
  }

  updateInflightProcessCreateTime(attemptId: string, createTime: string): void {
    this.db
      .prepare("UPDATE inflight_processes SET process_create_time = ? WHERE attempt_id = ?")
      .run(createTime, attemptId);
  }

  clearInflightProcess(attemptId: string): void {
    this.db.prepare("DELETE FROM inflight_processes WHERE attempt_id = ?").run(attemptId);
  }

  listInflightProcesses(): Array<{
    attemptId: string;
    requirementId: string;
    roleId: string;
    pid: number;
    processCreateTime?: string;
    workspacePath: string;
    startedAt: string;
  }> {
    const rows = this.db.prepare("SELECT * FROM inflight_processes").all();
    return rows.map((r) => ({
      attemptId: String(r.attempt_id),
      requirementId: String(r.requirement_id),
      roleId: String(r.role_id),
      pid: Number(r.pid),
      processCreateTime: r.process_create_time ? String(r.process_create_time) : undefined,
      workspacePath: String(r.workspace_path),
      startedAt: String(r.started_at),
    }));
  }

  // ── Three-Tier Memory + FTS5 Search + Idempotent Sedimentation Ledger ────

  upsertMemory(entry: MemoryEntry): void {
    this.transaction(() => {
      this.db
        .prepare(
          `INSERT OR REPLACE INTO memory_entries (
            id, tier, scope, role_id, project_path, title, content, tags_json,
            source_req_id, source_delivery_version, status, superseded_by,
            file_path, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          entry.id,
          entry.tier,
          entry.scope,
          entry.roleId ?? null,
          entry.projectPath ? entry.projectPath.toLowerCase() : null,
          entry.title,
          entry.content,
          JSON.stringify(entry.tags),
          entry.sourceRequirementId,
          entry.sourceDeliveryVersion,
          entry.status,
          entry.supersededBy ?? null,
          entry.filePath ?? null,
          entry.createdAt,
          entry.updatedAt,
        );

      this.db.prepare("DELETE FROM memory_fts WHERE memory_id = ?").run(entry.id);
      if (entry.status === "active") {
        this.db
          .prepare(
            "INSERT INTO memory_fts (memory_id, title, content, tags, scope) VALUES (?, ?, ?, ?, ?)",
          )
          .run(entry.id, entry.title, entry.content, entry.tags.join(" "), entry.scope);
      }
    });
  }

  deleteMemory(id: string): void {
    this.transaction(() => {
      this.db.prepare("DELETE FROM memory_entries WHERE id = ?").run(id);
      this.db.prepare("DELETE FROM memory_fts WHERE memory_id = ?").run(id);
    });
  }

  listMemories(filters: {
    tier?: MemoryTier;
    projectPath?: string;
    roleId?: string;
    includeInactive?: boolean;
  } = {}): MemoryEntry[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filters.tier) {
      clauses.push("tier = ?");
      params.push(filters.tier);
    }
    if (filters.projectPath) {
      clauses.push("(project_path IS NULL OR project_path = ?)");
      params.push(filters.projectPath.toLowerCase());
    }
    if (filters.roleId) {
      clauses.push("(role_id IS NULL OR role_id = ?)");
      params.push(filters.roleId);
    }
    if (!filters.includeInactive) {
      clauses.push("status = 'active'");
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM memory_entries ${where} ORDER BY updated_at DESC`)
      .all(...params);
    return rows.map((r) => this.mapMemoryRow(r));
  }

  /** Full-text keyword recall across active memories via SQLite FTS5. */
  searchMemories(
    query: string,
    options: { projectPath?: string; roleId?: string; limit?: number } = {},
  ): MemoryEntry[] {
    const limit = options.limit ?? 8;
    const sanitized = query
      .trim()
      .replace(/["'*()^:]/g, " ")
      .split(/\s+/)
      .filter((t) => t.length >= 2)
      .slice(0, 8);
    if (sanitized.length === 0) {
      return this.listMemories({
        projectPath: options.projectPath,
        roleId: options.roleId,
      }).slice(0, limit);
    }
    const ftsQuery = sanitized.map((t) => `"${t}"`).join(" OR ");
    const rows = this.db
      .prepare(
        `SELECT m.* FROM memory_fts f
         JOIN memory_entries m ON m.id = f.memory_id
         WHERE memory_fts MATCH ?
           AND m.status = 'active'
         ORDER BY bm25(memory_fts) ASC
         LIMIT ?`,
      )
      .all(ftsQuery, limit * 3);

    const projectLower = options.projectPath?.toLowerCase();
    return rows
      .map((r) => this.mapMemoryRow(r))
      .filter((m) => {
        if (m.tier === "project" && projectLower && m.projectPath && m.projectPath.toLowerCase() !== projectLower) {
          return false;
        }
        if (m.tier === "role" && options.roleId && m.roleId && m.roleId !== options.roleId) {
          return false;
        }
        return true;
      })
      .slice(0, limit);
  }

  /** Atomically claim sedimentation idempotency key for (requirementId, deliveryVersion). */
  claimSedimentationKey(requirementId: string, deliveryVersion: number): boolean {
    const key = `${requirementId}::v${deliveryVersion}`;
    const res = this.db
      .prepare(
        "INSERT OR IGNORE INTO sedimentation_ledger (dedupe_key, requirement_id, delivery_version, sedimented_at) VALUES (?, ?, ?, ?)",
      )
      .run(key, requirementId, deliveryVersion, new Date().toISOString());
    return Number(res.changes) === 1;
  }

  hasSedimented(requirementId: string, deliveryVersion: number): boolean {
    const key = `${requirementId}::v${deliveryVersion}`;
    const row = this.db
      .prepare("SELECT 1 FROM sedimentation_ledger WHERE dedupe_key = ?")
      .get(key);
    return Boolean(row);
  }

  /** Utility to mark any running attempt in a requirement as orphaned on restart. */
  markRunningAttemptsOrphaned(req: RequirementRecord): ExecutionAttempt[] {
    const affected: ExecutionAttempt[] = [];
    for (const att of req.attempts) {
      if (att.status === "running" || att.status === "pending") {
        att.status = "orphaned";
        att.finishedAt = new Date().toISOString();
        att.error = "Host restarted while attempt was in flight.";
        affected.push(att);
      }
    }
    return affected;
  }

  private mapMemoryRow(r: Record<string, unknown>): MemoryEntry {
    return {
      id: String(r.id),
      tier: String(r.tier) as MemoryTier,
      scope: String(r.scope),
      roleId: r.role_id ? String(r.role_id) : undefined,
      projectPath: r.project_path ? String(r.project_path) : undefined,
      title: String(r.title),
      content: String(r.content),
      tags: JSON.parse(String(r.tags_json)) as string[],
      sourceRequirementId: String(r.source_req_id),
      sourceDeliveryVersion: Number(r.source_delivery_version),
      status: String(r.status) as MemoryEntry["status"],
      supersededBy: r.superseded_by ? String(r.superseded_by) : undefined,
      filePath: r.file_path ? String(r.file_path) : undefined,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}
