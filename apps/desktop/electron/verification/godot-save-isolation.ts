/**
 * Godot 4 Windows save-data isolation & static path-leakage audit (P0-08).
 * Godot 4 has no `--user-data-dir` CLI flag; isolation combines:
 *   1) Subprocess `APPDATA` environment override pointing to a per-run temp directory
 *   2) Ephemeral `override.cfg` setting `use_custom_user_dir=true` (when not disabled by project.godot)
 *   3) Static GDScript scan for unsafe absolute paths / OS.get_system_dir() writes
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";

export type SaveIsolationAudit = {
  safeToRun: boolean;
  disableOverrideDetected: boolean;
  warnings: string[];
  unsafePathFindings: Array<{ file: string; line: number; snippet: string }>;
};

export type IsolatedRunContext = {
  runId: string;
  isolatedAppDataDir: string;
  overrideCfgPath?: string;
  overrideInjected: boolean;
  env: NodeJS.ProcessEnv;
  audit: SaveIsolationAudit;
  cleanup: () => void;
};

/** Temporary verification artifacts that MUST NEVER leak into candidate diffs or formal delivery. */
export const EPHEMERAL_VERIFICATION_BLACKLIST: ReadonlySet<string> = new Set([
  "override.cfg",
  ".xagent_verify_harness.gd",
  ".xagent_verify_spec.json",
  ".xagent_verify_result.json",
]);

/** Scan GDScript/C# sources for writes that bypass Godot `user://` isolation. */
export function auditSaveDataIsolation(projectDir: string): SaveIsolationAudit {
  const warnings: string[] = [];
  const unsafePathFindings: Array<{ file: string; line: number; snippet: string }> = [];

  const projectGodotPath = join(projectDir, "project.godot");
  let disableOverrideDetected = false;
  if (existsSync(projectGodotPath)) {
    const content = readFileSync(projectGodotPath, "utf8");
    if (/disable_project_settings_override\s*=\s*true/i.test(content)) {
      disableOverrideDetected = true;
      warnings.push(
        "project.godot sets disable_project_settings_override=true; relying strictly on APPDATA env override.",
      );
    }
  }

  const scanFile = (absPath: string, relPath: string) => {
    const ext = extname(absPath).toLowerCase();
    if (ext !== ".gd" && ext !== ".cs") return;
    const text = readFileSync(absPath, "utf8");
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]!;
      const trimmed = line.trim();
      if (trimmed.startsWith("#") || trimmed.startsWith("//")) continue;
      // Flag explicit writes outside user:// using OS.get_system_dir or Windows drive letter paths
      const writesFile = /(FileAccess\.open|DirAccess\.open|ConfigFile|save\(|File\.Write)/i.test(
        line,
      );
      const bypassesUserDir =
        /OS\.get_system_dir\s*\(/i.test(line) ||
        /["'][A-Za-z]:\\\\/.test(line) ||
        /["']C:\//i.test(line) ||
        /Environment\.GetFolderPath/i.test(line);
      if (bypassesUserDir && (writesFile || /USER_DATA|DOCUMENTS|DESKTOP/i.test(line))) {
        unsafePathFindings.push({
          file: relPath,
          line: i + 1,
          snippet: trimmed.slice(0, 120),
        });
      }
    }
  };

  const walk = (dir: string, relBase: string) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name === ".godot" || ent.name === ".git" || ent.name === "addons") continue;
      const abs = join(dir, ent.name);
      const rel = relBase ? `${relBase}/${ent.name}` : ent.name;
      if (ent.isDirectory()) walk(abs, rel);
      else scanFile(abs, rel);
    }
  };

  walk(resolve(projectDir), "");

  if (unsafePathFindings.length > 0) {
    warnings.push(
      `Detected ${unsafePathFindings.length} script line(s) referencing host system/absolute save paths outside user://.`,
    );
  }

  return {
    safeToRun: unsafePathFindings.length === 0,
    disableOverrideDetected,
    warnings,
    unsafePathFindings,
  };
}

/**
 * Prepare dual-layer Windows save isolation for a candidate Godot verification run.
 * Always cleans up ephemeral override.cfg after the run so candidate diffs remain spotless.
 */
export function prepareGodotSaveIsolation(
  candidateDir: string,
  runId: string,
  artifactRootDir: string,
): IsolatedRunContext {
  const audit = auditSaveDataIsolation(candidateDir);
  const isolatedAppDataDir = join(artifactRootDir, `appdata-${runId}`);
  mkdirSync(isolatedAppDataDir, { recursive: true });

  const overrideCfgPath = join(candidateDir, "override.cfg");
  const hadExistingOverride = existsSync(overrideCfgPath);
  let overrideInjected = false;

  if (!audit.disableOverrideDetected && !hadExistingOverride) {
    const safeName = `XAgentVerify/${runId.replace(/[^A-Za-z0-9_-]/g, "_")}`;
    const overrideContent = [
      "; Ephemeral X-agent 2.0 isolated verification override — auto-removed after run",
      "[application]",
      "config/use_custom_user_dir=true",
      `config/custom_user_dir_name="${safeName}"`,
      "",
    ].join("\n");
    writeFileSync(overrideCfgPath, overrideContent, "utf8");
    overrideInjected = true;
  }

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    APPDATA: isolatedAppDataDir,
    LOCALAPPDATA: isolatedAppDataDir,
    XDG_DATA_HOME: isolatedAppDataDir,
    XDG_CONFIG_HOME: isolatedAppDataDir,
  };

  const cleanup = () => {
    if (overrideInjected && existsSync(overrideCfgPath)) {
      try {
        rmSync(overrideCfgPath, { force: true });
      } catch {
        // ignore cleanup race
      }
    }
  };

  return {
    runId,
    isolatedAppDataDir,
    overrideCfgPath: overrideInjected ? overrideCfgPath : undefined,
    overrideInjected,
    env,
    audit,
    cleanup,
  };
}
