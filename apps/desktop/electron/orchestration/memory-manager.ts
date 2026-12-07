/**
 * Three-tier long-term memory governance (X-agent 2.0 §3):
 *   - Personal (`~/.x-agent/memory/personal/`) — tagged by generic or engine scope
 *   - Project (`<project>/.x-agent/memory/` or private local fallback) — Git-shareable Markdown
 *   - Role (`~/.x-agent/memory/roles/<roleId>/`) — role-specific engineering lessons
 * Dual storage: human-readable Markdown + YAML frontmatter on disk, indexed in SQLite FTS5.
 * Supports atomic single-point sedimentation on explicit "确认完成", `superseded_by` revision,
 * and full user view/edit/delete.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { MemoryEntry, MemoryProposalInput } from "../../shared/orchestration";
import { shortHash } from "../workspaces/short-path";
import { getXAgent2DataRoot, type OrchestrationStore } from "./store";

/** Serialize a MemoryEntry into human-readable Markdown with YAML frontmatter. */
export function formatMemoryMarkdown(entry: MemoryEntry): string {
  const fmLines = [
    "---",
    `id: ${entry.id}`,
    `tier: ${entry.tier}`,
    `scope: ${entry.scope}`,
    ...(entry.roleId ? [`roleId: ${entry.roleId}`] : []),
    `tags: [${entry.tags.map((t) => JSON.stringify(t)).join(", ")}]`,
    `sourceRequirementId: ${entry.sourceRequirementId}`,
    `sourceDeliveryVersion: ${entry.sourceDeliveryVersion}`,
    `status: ${entry.status}`,
    ...(entry.supersededBy ? [`supersededBy: ${entry.supersededBy}`] : []),
    `createdAt: ${entry.createdAt}`,
    `updatedAt: ${entry.updatedAt}`,
    "---",
    "",
    `# ${entry.title}`,
    "",
    entry.content.trim(),
    "",
  ];
  return fmLines.join("\n");
}

export class MemoryManager {
  constructor(
    private readonly store: OrchestrationStore,
    private readonly dataRoot = getXAgent2DataRoot(),
    private readonly projectMemoryPrivateMode = false,
  ) {}

  private resolveMemoryFilePath(entry: MemoryEntry): string {
    const safeId = entry.id.replace(/[^a-zA-Z0-9_-]/g, "_");
    if (entry.tier === "personal") {
      const dir = join(this.dataRoot, "memory", "personal");
      mkdirSync(dir, { recursive: true });
      return join(dir, `${safeId}.md`);
    }
    if (entry.tier === "role") {
      const safeRole = (entry.roleId ?? "default").replace(/[^a-zA-Z0-9_-]/g, "_");
      const dir = join(this.dataRoot, "memory", "roles", safeRole);
      mkdirSync(dir, { recursive: true });
      return join(dir, `${safeId}.md`);
    }
    // Project tier: human-readable `<project>/.x-agent/memory/` by default (Git-shareable)
    if (entry.projectPath && !this.projectMemoryPrivateMode) {
      const dir = join(resolve(entry.projectPath), ".x-agent", "memory");
      mkdirSync(dir, { recursive: true });
      return join(dir, `${safeId}.md`);
    }
    const key = shortHash(entry.projectPath ?? "global");
    const dir = join(this.dataRoot, "memory", "projects", key);
    mkdirSync(dir, { recursive: true });
    return join(dir, `${safeId}.md`);
  }

  /**
   * Atomically sediment Lead-curated proposals ONLY after explicit user "确认完成".
   * Strictly idempotent per `(requirementId, deliveryVersion)`.
   */
  sedimentConfirmedDelivery(input: {
    requirementId: string;
    deliveryVersion: number;
    projectPath: string;
    proposals: MemoryProposalInput[];
  }): { sedimented: boolean; entries: MemoryEntry[]; supersededIds: string[]; reason?: string } {
    const claimed = this.store.claimSedimentationKey(input.requirementId, input.deliveryVersion);
    if (!claimed) {
      return {
        sedimented: false,
        entries: [],
        supersededIds: [],
        reason: `需求 ${input.requirementId} 交付版本 v${input.deliveryVersion} 已完成沉淀，跳过重复写入。`,
      };
    }

    const now = new Date().toISOString();
    const written: MemoryEntry[] = [];
    const supersededIds: string[] = [];

    for (const p of input.proposals) {
      const newId = `mem-${randomUUID().slice(0, 10)}`;
      const entry: MemoryEntry = {
        id: newId,
        tier: p.tier,
        scope: p.scope,
        roleId: p.roleId,
        projectPath: p.tier === "project" ? resolve(input.projectPath) : undefined,
        title: p.title,
        content: p.content,
        tags: p.tags,
        sourceRequirementId: input.requirementId,
        sourceDeliveryVersion: input.deliveryVersion,
        status: "active",
        createdAt: now,
        updatedAt: now,
      };
      entry.filePath = this.resolveMemoryFilePath(entry);
      writeFileSync(entry.filePath, formatMemoryMarkdown(entry), "utf8");
      this.store.upsertMemory(entry);
      written.push(entry);

      if (p.supersedesId) {
        const all = this.store.listMemories({ includeInactive: true });
        const old = all.find((m) => m.id === p.supersedesId);
        if (old && old.status === "active") {
          const updatedOld: MemoryEntry = {
            ...old,
            status: "superseded",
            supersededBy: newId,
            updatedAt: now,
          };
          if (updatedOld.filePath) {
            writeFileSync(updatedOld.filePath, formatMemoryMarkdown(updatedOld), "utf8");
          }
          this.store.upsertMemory(updatedOld);
          supersededIds.push(old.id);
        }
      }
    }

    return { sedimented: true, entries: written, supersededIds };
  }

  /** User-facing manual edit of an existing memory entry (syncs Markdown file + FTS5). */
  updateMemoryEntry(
    id: string,
    patch: { title?: string; content?: string; tags?: string[]; scope?: string; status?: MemoryEntry["status"] },
  ): MemoryEntry | null {
    const existing = this.store
      .listMemories({ includeInactive: true })
      .find((m) => m.id === id);
    if (!existing) return null;

    const updated: MemoryEntry = {
      ...existing,
      title: patch.title !== undefined ? patch.title : existing.title,
      content: patch.content !== undefined ? patch.content : existing.content,
      tags: patch.tags !== undefined ? patch.tags : existing.tags,
      scope: patch.scope !== undefined ? patch.scope : existing.scope,
      status: patch.status !== undefined ? patch.status : existing.status,
      updatedAt: new Date().toISOString(),
    };
    updated.filePath = updated.filePath ?? this.resolveMemoryFilePath(updated);
    writeFileSync(updated.filePath, formatMemoryMarkdown(updated), "utf8");
    this.store.upsertMemory(updated);
    return updated;
  }

  /** User-facing deletion of a memory entry (removes Markdown file + SQLite/FTS5 index). */
  deleteMemoryEntry(id: string): boolean {
    const existing = this.store
      .listMemories({ includeInactive: true })
      .find((m) => m.id === id);
    if (!existing) return false;
    if (existing.filePath && existsSync(existing.filePath)) {
      try {
        rmSync(existing.filePath, { force: true });
      } catch {
        // ignore
      }
    }
    this.store.deleteMemory(id);
    return true;
  }

  /** Recall top-K active memories relevant to a role & requirement within a character budget. */
  recallForSession(options: {
    query: string;
    projectPath: string;
    roleId: string;
    maxEntries?: number;
    maxChars?: number;
  }): MemoryEntry[] {
    const maxEntries = options.maxEntries ?? 6;
    const maxChars = options.maxChars ?? 6000;
    const hits = this.store.searchMemories(options.query, {
      projectPath: options.projectPath,
      roleId: options.roleId,
      limit: maxEntries * 2,
    });
    const out: MemoryEntry[] = [];
    let chars = 0;
    for (const h of hits) {
      if (out.length >= maxEntries) break;
      const size = h.title.length + h.content.length;
      if (chars + size > maxChars && out.length > 0) break;
      out.push(h);
      chars += size;
    }
    return out;
  }
}
