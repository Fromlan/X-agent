/**
 * Decoupled local Godot 4.7 documentation knowledge service (X-agent 2.0 asset continuity).
 * Serves `godot-docs-4-7` markdown chapters via built-in MCP tools (`godot_docs_search`,
 * `godot_docs_read`) to Codex, Claude Code, and DSH with zero Pi runtime dependency.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type GodotDocEntry = {
  path: string;
  title: string;
  sizeBytes: number;
  snippet: string;
};

export type GodotDocSearchHit = {
  path: string;
  title: string;
  score: number;
  excerpt: string;
};

const DOCS_REL = join("packages", "godot-pi", "skills", "godot-docs-4-7");

/** Locate the bundled or monorepo `godot-docs-4-7` markdown root without importing Pi. */
export function findGodotDocsRoot(explicitRoot?: string): string | null {
  if (explicitRoot && existsSync(join(explicitRoot, "SKILL.md"))) {
    return resolve(explicitRoot);
  }
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (resourcesPath) {
    const packaged = join(resourcesPath, "godot-pi", "skills", "godot-docs-4-7");
    if (existsSync(join(packaged, "SKILL.md"))) return packaged;
  }

  const walk = (start: string): string | null => {
    let dir = resolve(start);
    for (let i = 0; i < 8; i += 1) {
      const cand = join(dir, DOCS_REL);
      if (existsSync(join(cand, "SKILL.md"))) return cand;
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    return null;
  };

  return (
    walk(dirname(fileURLToPath(import.meta.url))) ??
    walk(process.cwd())
  );
}

/** Indexed read-only local knowledge base for Godot 4.7 docs. */
export class GodotDocsService {
  readonly rootDir: string | null;
  private cache = new Map<string, { title: string; content: string; lower: string }>();
  private loaded = false;

  constructor(explicitRoot?: string) {
    this.rootDir = findGodotDocsRoot(explicitRoot);
  }

  isAvailable(): boolean {
    return this.rootDir !== null;
  }

  private ensureLoaded(): void {
    if (this.loaded || !this.rootDir) return;
    this.loaded = true;

    const visit = (dir: string) => {
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        const abs = join(dir, ent.name);
        if (ent.isDirectory()) {
          visit(abs);
        } else if (ent.name.toLowerCase().endsWith(".md")) {
          const rel = relative(this.rootDir!, abs).replace(/\\/g, "/");
          const content = readFileSync(abs, "utf8");
          const headingMatch = content.match(/^#\s+(.+)$/m);
          const title = headingMatch?.[1]?.trim() || rel;
          this.cache.set(rel, { title, content, lower: content.toLowerCase() });
        }
      }
    };

    visit(this.rootDir);
  }

  listTopics(): GodotDocEntry[] {
    this.ensureLoaded();
    return Array.from(this.cache.entries())
      .map(([path, doc]) => ({
        path,
        title: doc.title,
        sizeBytes: Buffer.byteLength(doc.content, "utf8"),
        snippet: doc.content.slice(0, 180).replace(/\s+/g, " ").trim(),
      }))
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  search(query: string, limit = 6): GodotDocSearchHit[] {
    this.ensureLoaded();
    const terms = query
      .toLowerCase()
      .split(/[\s,/\\:;()[\]{}]+/)
      .filter((t) => t.length >= 2)
      .slice(0, 12);
    if (terms.length === 0) return [];

    const hits: GodotDocSearchHit[] = [];
    for (const [path, doc] of this.cache.entries()) {
      const pathLower = path.toLowerCase();
      const titleLower = doc.title.toLowerCase();
      let score = 0;
      let firstPos = -1;

      for (const term of terms) {
        if (titleLower.includes(term)) score += 8;
        if (pathLower.includes(term)) score += 5;
        let idx = doc.lower.indexOf(term);
        let occurrences = 0;
        while (idx !== -1 && occurrences < 6) {
          if (firstPos === -1 || idx < firstPos) firstPos = idx;
          occurrences += 1;
          idx = doc.lower.indexOf(term, idx + term.length);
        }
        score += occurrences * 2;
      }

      if (score > 0) {
        const start = Math.max(0, firstPos - 80);
        const excerpt = doc.content
          .slice(start, start + 340)
          .replace(/\r?\n+/g, " ")
          .trim();
        hits.push({ path, title: doc.title, score, excerpt });
      }
    }

    return hits.sort((a, b) => b.score - a.score).slice(0, Math.max(1, Math.min(limit, 20)));
  }

  readChapter(
    relPath: string,
    maxChars = 12_000,
  ): { ok: true; path: string; title: string; content: string; truncated: boolean } | { ok: false; error: string } {
    this.ensureLoaded();
    const normalized = relPath.trim().replace(/\\/g, "/").replace(/^\/+/, "");
    if (normalized.includes("..")) {
      return { ok: false, error: "Invalid chapter path." };
    }
    const doc = this.cache.get(normalized);
    if (!doc) {
      return { ok: false, error: `Godot doc chapter not found: ${normalized}` };
    }
    const truncated = doc.content.length > maxChars;
    return {
      ok: true,
      path: normalized,
      title: doc.title,
      content: truncated ? doc.content.slice(0, maxChars) : doc.content,
      truncated,
    };
  }
}
