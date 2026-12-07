/**
 * Zero-pollution Godot 4 Runtime Verification Harness (P0-08).
 * Injects an ephemeral SceneTree `--script` harness ONLY during candidate verification
 * (never mutating `project.godot` `[autoload]`), supporting:
 *   - Deterministic player input simulation via `Input.parse_input_event`
 *   - Live runtime node property assertions
 *   - Direct GPU/Viewport PNG screenshot capture (no OS screen capture / desktop bleed)
 *   - Optional MP4 storyboard video synthesis via FFmpeg (or Godot `--write-movie`)
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { execWindowsSafe, ManagedProcess } from "../connectors/windows-process";
import { prepareGodotSaveIsolation } from "./godot-save-isolation";

export type PlaytestStep =
  | { type: "wait_frames"; frames: number }
  | { type: "key"; keycode: string; pressed: boolean }
  | { type: "action"; action: string; pressed: boolean; strength?: number }
  | { type: "mouse_click"; x: number; y: number; button?: "left" | "right" }
  | { type: "assert_node_exists"; nodePath: string }
  | {
      type: "assert_property";
      nodePath: string;
      property: string;
      operator: "eq" | "neq" | "gt" | "lt" | "contains";
      expected: string | number | boolean;
    }
  | { type: "screenshot"; label: string };

export type RuntimePlaytestSpec = {
  scenePath: string;
  steps: PlaytestStep[];
  /** True for pure logic runs without rendering; false for Viewport PNG capture. */
  headless?: boolean;
  /** Optional video output via ffmpeg from captured storyboard frames. */
  generateVideo?: boolean;
  ffmpegPath?: string;
  timeoutMs?: number;
};

export type RuntimePlaytestResult = {
  ok: boolean;
  saveIsolated: boolean;
  saveAuditWarnings: string[];
  exitCode: number | null;
  sceneLoaded: boolean;
  assertions: Array<{ label: string; passed: boolean; actual?: string; expected?: string }>;
  screenshots: Array<{ label: string; path: string; width: number; height: number }>;
  videoPath?: string;
  errors: string[];
  stdout: string[];
  stderr: string[];
  durationMs: number;
};

/**
 * Generate the self-contained GDScript SceneTree verification harness.
 * Runs via `godot --path <candidate> --script res://.xagent_verify_harness.gd` without modifying project.godot.
 */
function buildHarnessGdScript(): string {
  return `extends SceneTree

const SPEC_PATH := "res://.xagent_verify_spec.json"
const RESULT_PATH := "res://.xagent_verify_result.json"

var _results := {
	"ok": false,
	"sceneLoaded": false,
	"assertions": [],
	"screenshots": [],
	"errors": [],
	"userDataDir": ""
}

func _initialize() -> void:
	_results["userDataDir"] = OS.get_user_data_dir()
	call_deferred("_run")

func _run() -> void:
	var spec_text := FileAccess.get_file_as_string(SPEC_PATH)
	if spec_text.is_empty():
		_results["errors"].append("Missing verification spec JSON")
		_finish(2)
		return

	var parsed = JSON.parse_string(spec_text)
	if typeof(parsed) != TYPE_DICTIONARY:
		_results["errors"].append("Invalid verification spec JSON")
		_finish(2)
		return

	var spec: Dictionary = parsed
	var scene_path: String = str(spec.get("scenePath", ""))
	var out_dir: String = str(spec.get("outputDir", ""))
	var packed = load(scene_path)
	if packed == null or not (packed is PackedScene):
		_results["errors"].append("Failed to load PackedScene: " + scene_path)
		_finish(3)
		return

	var instance: Node = packed.instantiate()
	root.add_child(instance)
	current_scene = instance
	_results["sceneLoaded"] = true

	# Let initial layout/physics settle before steps
	for _i in range(6):
		await process_frame

	var steps: Array = spec.get("steps", [])
	var all_passed := true
	var shot_index := 0

	for raw_step in steps:
		if typeof(raw_step) != TYPE_DICTIONARY:
			continue
		var step: Dictionary = raw_step
		var stype: String = str(step.get("type", ""))
		if stype == "wait_frames":
			var count := maxi(1, int(step.get("frames", 5)))
			for _f in range(count):
				await process_frame
		elif stype == "key":
			var ev := InputEventKey.new()
			ev.keycode = OS.find_keycode_from_string(str(step.get("keycode", "Space")))
			ev.pressed = bool(step.get("pressed", true))
			Input.parse_input_event(ev)
			await process_frame
		elif stype == "action":
			var ev_a := InputEventAction.new()
			ev_a.action = StringName(str(step.get("action", "ui_accept")))
			ev_a.pressed = bool(step.get("pressed", true))
			ev_a.strength = float(step.get("strength", 1.0 if ev_a.pressed else 0.0))
			Input.parse_input_event(ev_a)
			await process_frame
		elif stype == "mouse_click":
			var down := InputEventMouseButton.new()
			down.button_index = MOUSE_BUTTON_RIGHT if str(step.get("button", "left")) == "right" else MOUSE_BUTTON_LEFT
			down.pressed = true
			down.position = Vector2(float(step.get("x", 0)), float(step.get("y", 0)))
			Input.parse_input_event(down)
			await process_frame
			var up := down.duplicate()
			up.pressed = false
			Input.parse_input_event(up)
			await process_frame
		elif stype == "assert_node_exists":
			var np := str(step.get("nodePath", ""))
			var node := instance.get_node_or_null(np)
			var passed := node != null
			if not passed:
				all_passed = false
			_results["assertions"].append({
				"label": "exists:" + np,
				"passed": passed,
				"actual": "found" if passed else "null",
				"expected": "non-null"
			})
		elif stype == "assert_property":
			var np2 := str(step.get("nodePath", ""))
			var prop := str(step.get("property", ""))
			var op := str(step.get("operator", "eq"))
			var exp_val = step.get("expected")
			var target := instance if (np2 == "." or np2.is_empty()) else instance.get_node_or_null(np2)
			if target == null:
				all_passed = false
				_results["assertions"].append({
					"label": np2 + "." + prop,
					"passed": false,
					"actual": "<node not found>",
					"expected": str(exp_val)
				})
			else:
				var actual_val = target.get(prop)
				var passed := _compare(actual_val, op, exp_val)
				if not passed:
					all_passed = false
				_results["assertions"].append({
					"label": np2 + "." + prop + " " + op + " " + str(exp_val),
					"passed": passed,
					"actual": str(actual_val),
					"expected": str(exp_val)
				})
		elif stype == "screenshot":
			shot_index += 1
			var label := str(step.get("label", "frame_" + str(shot_index)))
			await process_frame
			var tex := root.get_viewport().get_texture()
			if tex == null:
				all_passed = false
				_results["errors"].append("Viewport texture unavailable for screenshot: " + label)
			else:
				var img := tex.get_image()
				if img == null or img.is_empty():
					all_passed = false
					_results["errors"].append("Empty viewport image for screenshot: " + label)
				else:
					var safe_label := label.replace(" ", "_").replace("/", "_").replace("\\\\", "_")
					var file_name := "%02d_%s.png" % [shot_index, safe_label]
					var full_path := out_dir.path_join(file_name)
					var err := img.save_png(full_path)
					if err != OK:
						all_passed = false
						_results["errors"].append("Failed saving screenshot " + file_name + " err=" + str(err))
					else:
						_results["screenshots"].append({
							"label": label,
							"path": full_path,
							"width": img.get_width(),
							"height": img.get_height()
						})

	_results["ok"] = all_passed and _results["errors"].is_empty()
	_finish(0 if _results["ok"] else 1)

func _compare(actual, op: String, expected) -> bool:
	if op == "eq":
		return str(actual) == str(expected) or (typeof(actual) in [TYPE_INT, TYPE_FLOAT] and typeof(expected) in [TYPE_INT, TYPE_FLOAT] and is_equal_approx(float(actual), float(expected)))
	if op == "neq":
		return not _compare(actual, "eq", expected)
	if op == "gt":
		return float(actual) > float(expected)
	if op == "lt":
		return float(actual) < float(expected)
	if op == "contains":
		return str(expected) in str(actual)
	return false

func _finish(code: int) -> void:
	var f := FileAccess.open(RESULT_PATH, FileAccess.WRITE)
	if f != null:
		f.store_string(JSON.stringify(_results, "\\t"))
		f.close()
	quit(code)
`;
}

/**
 * Run an isolated, zero-pollution Godot 4 runtime playtest verification against `candidateDir`.
 * Refuses to execute if static save-data isolation audit fails.
 */
export async function runGodotRuntimePlaytest(
  godotBin: string,
  candidateDir: string,
  artifactDir: string,
  spec: RuntimePlaytestSpec,
): Promise<RuntimePlaytestResult> {
  const startedAt = Date.now();
  const absCandidate = resolve(candidateDir);
  const absArtifacts = resolve(artifactDir);
  mkdirSync(absArtifacts, { recursive: true });

  const runId = `run-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const isolation = prepareGodotSaveIsolation(absCandidate, runId, absArtifacts);

  if (!isolation.audit.safeToRun) {
    isolation.cleanup();
    return {
      ok: false,
      saveIsolated: false,
      saveAuditWarnings: isolation.audit.warnings,
      exitCode: null,
      sceneLoaded: false,
      assertions: [],
      screenshots: [],
      errors: [
        "Save-data isolation check failed: project scripts write outside user://; refusing unsafe auto-playtest.",
        ...isolation.audit.warnings,
      ],
      stdout: [],
      stderr: [],
      durationMs: Date.now() - startedAt,
    };
  }

  const harnessPath = join(absCandidate, ".xagent_verify_harness.gd");
  const specPath = join(absCandidate, ".xagent_verify_spec.json");
  const resultPath = join(absCandidate, ".xagent_verify_result.json");

  const cleanupTempFiles = () => {
    isolation.cleanup();
    for (const p of [harnessPath, specPath, resultPath]) {
      if (existsSync(p)) {
        try {
          rmSync(p, { force: true });
        } catch {
          // ignore
        }
      }
    }
  };

  try {
    writeFileSync(harnessPath, buildHarnessGdScript(), "utf8");
    writeFileSync(
      specPath,
      JSON.stringify(
        {
          scenePath: spec.scenePath,
          outputDir: absArtifacts,
          steps: spec.steps,
        },
        null,
        2,
      ),
      "utf8",
    );

    const args = ["--path", absCandidate];
    if (spec.headless) {
      args.push("--headless");
    } else {
      // Compact non-intrusive window so DisplayServer renders full Viewport textures without fullscreen hijack.
      args.push("--resolution", "640x360", "--position", "20,20", "--rendering-driver", "opengl3");
    }
    args.push("--script", "res://.xagent_verify_harness.gd");

    const stdout: string[] = [];
    const stderr: string[] = [];
    const proc = new ManagedProcess({
      executable: godotBin,
      args,
      cwd: absCandidate,
      env: isolation.env,
      hardTimeoutMs: spec.timeoutMs ?? 25_000,
      onStdoutLine: (l) => stdout.push(l),
      onStderrLine: (l) => stderr.push(l),
    });

    const exit = await proc.waitForExit();

    let parsed: {
      ok?: boolean;
      sceneLoaded?: boolean;
      assertions?: RuntimePlaytestResult["assertions"];
      screenshots?: RuntimePlaytestResult["screenshots"];
      errors?: string[];
      userDataDir?: string;
    } = {};

    if (existsSync(resultPath)) {
      try {
        parsed = JSON.parse(readFileSync(resultPath, "utf8")) as typeof parsed;
      } catch (err) {
        stderr.push(`Failed parsing harness result: ${String(err)}`);
      }
    }

    const errors = [...(parsed.errors ?? [])];
    for (const line of stderr) {
      if (/(SCRIPT ERROR|ERROR:|Parse Error)/i.test(line)) {
        errors.push(line);
      }
    }

    // Verify Godot actually resolved user:// inside our isolated APPDATA directory
    const resolvedUserDir = (parsed.userDataDir ?? "").replace(/\\/g, "/").toLowerCase();
    const expectedIsolatedRoot = isolation.isolatedAppDataDir.replace(/\\/g, "/").toLowerCase();
    const actuallyIsolated =
      !resolvedUserDir || resolvedUserDir.startsWith(expectedIsolatedRoot);
    if (!actuallyIsolated) {
      errors.push(
        `Runtime user:// resolved outside isolated APPDATA (${resolvedUserDir} vs ${isolation.isolatedAppDataDir})`,
      );
    }

    const screenshots = parsed.screenshots ?? [];
    let videoPath: string | undefined;
    if (spec.generateVideo && screenshots.length > 0 && spec.ffmpegPath && existsSync(spec.ffmpegPath)) {
      const mp4 = join(absArtifacts, `playtest-${runId}.mp4`);
      try {
        // Stitch captured PNG storyboard frames into a smooth playable MP4 video (1 fps per keyframe)
        const listFile = join(absArtifacts, `frames-${runId}.txt`);
        const concatText = screenshots
          .map((s) => `file '${s.path.replace(/\\/g, "/").replace(/'/g, "'\\''")}'\nduration 1.0`)
          .join("\n")
          .concat(`\nfile '${screenshots[screenshots.length - 1]!.path.replace(/\\/g, "/").replace(/'/g, "'\\''")}'\n`);
        writeFileSync(listFile, concatText, "utf8");
        await execWindowsSafe(
          spec.ffmpegPath,
          [
            "-y",
            "-f",
            "concat",
            "-safe",
            "0",
            "-i",
            listFile,
            "-vsync",
            "vfr",
            "-pix_fmt",
            "yuv420p",
            mp4,
          ],
          { timeoutMs: 15_000 },
        );
        if (existsSync(mp4)) videoPath = mp4;
      } catch (err) {
        errors.push(`FFmpeg storyboard video synthesis failed: ${String(err)}`);
      }
    }

    const ok =
      Boolean(parsed.ok) &&
      exit.exitCode === 0 &&
      actuallyIsolated &&
      errors.length === 0;

    return {
      ok,
      saveIsolated: actuallyIsolated,
      saveAuditWarnings: isolation.audit.warnings,
      exitCode: exit.exitCode,
      sceneLoaded: Boolean(parsed.sceneLoaded),
      assertions: parsed.assertions ?? [],
      screenshots,
      videoPath,
      errors,
      stdout,
      stderr,
      durationMs: Date.now() - startedAt,
    };
  } finally {
    cleanupTempFiles();
  }
}

/**
 * Purge `.godot/uid_cache.bin` after a Godot scene/resource merge and run headless
 * `--import` to rebuild UID caches and verify scene/script integrity.
 */
export async function rebuildGodotUidCacheAndImport(
  godotBin: string,
  projectDir: string,
  timeoutMs = 30_000,
): Promise<{ ok: boolean; cachePurged: boolean; errors: string[]; output: string[] }> {
  const abs = resolve(projectDir);
  const uidCachePath = join(abs, ".godot", "uid_cache.bin");
  let cachePurged = false;
  if (existsSync(uidCachePath)) {
    rmSync(uidCachePath, { force: true });
    cachePurged = true;
  }

  const output: string[] = [];
  const errors: string[] = [];
  const proc = new ManagedProcess({
    executable: godotBin,
    args: ["--headless", "--path", abs, "--import", "--quit"],
    cwd: abs,
    hardTimeoutMs: timeoutMs,
    onStdoutLine: (l) => output.push(l),
    onStderrLine: (l) => {
      output.push(l);
      if (/(ERROR:|SCRIPT ERROR|Parse Error|invalid UID)/i.test(l)) {
        errors.push(l);
      }
    },
  });
  const exit = await proc.waitForExit();
  return {
    ok: exit.exitCode === 0 && errors.length === 0,
    cachePurged,
    errors,
    output,
  };
}
