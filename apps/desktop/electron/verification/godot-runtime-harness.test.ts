/**
 * Vitest suite for P0-08: Godot 4.7.2 zero-pollution runtime verification harness,
 * Windows save-data isolation (APPDATA + ephemeral override.cfg + static audit),
 * Input.parse_input_event simulation, Viewport PNG capture, FFmpeg storyboard video,
 * and post-merge uid_cache.bin purge + reimport.
 */
import { describe, it, expect, afterEach } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { auditSaveDataIsolation } from "./godot-save-isolation";
import {
  rebuildGodotUidCacheAndImport,
  runGodotRuntimePlaytest,
} from "./godot-runtime-harness";
import { findExecutableOnPath } from "../connectors/tool-probe";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {
      // ignore Windows file release timing
    }
  }
});

function createMinimalGodotProject(extraScriptLine = ""): {
  projectDir: string;
  projectGodotBefore: string;
} {
  const projectDir = mkdtempSync(join(tmpdir(), "xagent-godot-p08-"));
  tempDirs.push(projectDir);

  const projectGodotBefore = [
    "; Engine configuration file.",
    "config_version=5",
    "",
    "[application]",
    'config/name="XAgentSpikeGame"',
    'run/main_scene="res://main.tscn"',
    'config/features=PackedStringArray("4.7", "GL Compatibility")',
    "",
    "[rendering]",
    'renderer/rendering_method="gl_compatibility"',
    'renderer/rendering_method.mobile="gl_compatibility"',
    "",
  ].join("\n");

  writeFileSync(join(projectDir, "project.godot"), projectGodotBefore, "utf8");

  const mainScript = `extends Node2D

var jump_count: int = 0
var last_key: String = ""

func _ready() -> void:
\tvar f := FileAccess.open("user://spike_save.txt", FileAccess.WRITE)
\tif f != null:
\t\tf.store_string("isolated_ok")
\t\tf.close()
\t${extraScriptLine}

func _input(event: InputEvent) -> void:
\tif event is InputEventKey and event.pressed and event.keycode == KEY_SPACE:
\t\tjump_count += 1
\t\tlast_key = "SPACE"
\t\tvar rect := get_node_or_null("ColorRect") as ColorRect
\t\tif rect != null:
\t\t\trect.color = Color(0.2, 0.85, 0.4, 1.0)
`;
  writeFileSync(join(projectDir, "main.gd"), mainScript, "utf8");

  const mainScene = `[gd_scene load_steps=2 format=3]

[ext_resource type="Script" path="res://main.gd" id="1_script"]

[node name="Main" type="Node2D"]
script = ExtResource("1_script")

[node name="ColorRect" type="ColorRect" parent="."]
offset_right = 320.0
offset_bottom = 180.0
color = Color(0.2, 0.3, 0.7, 1)
`;
  writeFileSync(join(projectDir, "main.tscn"), mainScene, "utf8");

  return { projectDir, projectGodotBefore };
}

function resolveGodotBin(): string | null {
  const candidates = [
    process.env.GODOT_BIN,
    "D:\\Engine\\Godot\\4.7.2\\Godot_v4.7.2-stable_win64_console.exe",
  ];
  for (const c of candidates) {
    if (c && existsSync(c)) return c;
  }
  return null;
}

describe("P0-08 Godot 4.7.2 runtime verification harness & save isolation", () => {
  it("blocks unsafe projects writing outside user:// during static save audit", () => {
    const { projectDir } = createMinimalGodotProject(
      'var bad := FileAccess.open("C:\\\\temp\\\\leak.txt", FileAccess.WRITE)',
    );
    const audit = auditSaveDataIsolation(projectDir);
    expect(audit.safeToRun).toBe(false);
    expect(audit.unsafePathFindings.length).toBeGreaterThan(0);
  });

  it(
    "runs real Godot 4.7.2 playtest: zero project.godot mutation, isolated user://, Input.parse_input_event, Viewport PNGs, FFmpeg MP4, and UID cache rebuild",
    async () => {
      const godotBin = resolveGodotBin();
      if (!godotBin) {
        // Explicit skip notice only when GODOT_BIN is absent in unit-only CI jobs.
        return;
      }

      const { projectDir, projectGodotBefore } = createMinimalGodotProject();
      const artifactDir = mkdtempSync(join(tmpdir(), "xagent-godot-art-"));
      tempDirs.push(artifactDir);

      // 1) Initial import & UID cache rebuild check
      const reimport = await rebuildGodotUidCacheAndImport(godotBin, projectDir);
      expect(reimport.ok, reimport.errors.join("\n")).toBe(true);

      // 2) Run rendered playtest with key simulation + viewport screenshots + ffmpeg video
      const ffmpegPath = await findExecutableOnPath("ffmpeg");
      const result = await runGodotRuntimePlaytest(godotBin, projectDir, artifactDir, {
        scenePath: "res://main.tscn",
        headless: false,
        generateVideo: Boolean(ffmpegPath),
        ffmpegPath,
        timeoutMs: 25_000,
        steps: [
          { type: "assert_node_exists", nodePath: "ColorRect" },
          { type: "assert_property", nodePath: ".", property: "jump_count", operator: "eq", expected: 0 },
          { type: "screenshot", label: "before_jump" },
          { type: "key", keycode: "Space", pressed: true },
          { type: "wait_frames", frames: 5 },
          { type: "key", keycode: "Space", pressed: false },
          { type: "wait_frames", frames: 5 },
          { type: "assert_property", nodePath: ".", property: "jump_count", operator: "eq", expected: 1 },
          { type: "assert_property", nodePath: ".", property: "last_key", operator: "eq", expected: "SPACE" },
          { type: "screenshot", label: "after_jump" },
        ],
      });

      expect(result.ok, `Errors: ${result.errors.join(" | ")}\nStderr: ${result.stderr.join("\n")}`).toBe(true);
      expect(result.saveIsolated).toBe(true);
      expect(result.sceneLoaded).toBe(true);
      expect(result.assertions.every((a) => a.passed)).toBe(true);
      expect(result.screenshots).toHaveLength(2);
      expect(existsSync(result.screenshots[0]!.path)).toBe(true);
      expect(result.screenshots[0]!.width).toBeGreaterThan(0);
      if (ffmpegPath) {
        expect(result.videoPath && existsSync(result.videoPath)).toBe(true);
      }

      // 3) Verify ZERO pollution of candidate directory
      expect(readFileSync(join(projectDir, "project.godot"), "utf8")).toBe(projectGodotBefore);
      expect(existsSync(join(projectDir, "override.cfg"))).toBe(false);
      expect(existsSync(join(projectDir, ".xagent_verify_harness.gd"))).toBe(false);
    },
    45_000,
  );
});
