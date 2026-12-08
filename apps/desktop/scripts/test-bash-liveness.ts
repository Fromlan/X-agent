/**
 * Tests for the bash liveness probe.
 *
 * Most cases use a real `bash` binary (git-bash on Windows, system bash on
 * Linux/macOS) so we exercise the same code path the production probe will
 * use. The probe target is injectable so CI without bash still validates
 * the resolve / error branches without hanging.
 *
 * Coverage:
 *   1. No shell at all → no_bash
 *   2. configured path missing → no_bash
 *   3. shellOverride pointing at non-binary → no_bash
 *   4. Real bash: live round-trip (stdout + probe file both readable)
 *
 * Tests that need real bash skip gracefully when no binary is on disk, so
 * the suite still passes in minimal CI images.
 */
import assert from "node:assert/strict";
import { findSuggestedBash } from "../electron/agent/bash-check";
import {
  probeBashLiveness,
  type BashLivenessResult,
} from "../electron/agent/bash-liveness";

const noneAsync = async (): Promise<null> => null;

function assertShape(result: BashLivenessResult): void {
  for (const field of [
    "kind",
    "ok",
    "shellPath",
    "message",
    "marker",
    "probePath",
    "ranSomething",
    "timedOut",
    "exitNonZero",
    "stdoutPreview",
    "stderrPreview",
  ]) {
    assert.ok(field in result, `BashLivenessResult missing field "${field}"`);
  }
}

// Match production discovery, including Git for Windows on a non-system drive.
const realBash = await findSuggestedBash();

// 1) No shell at all → no_bash
{
  const result = await probeBashLiveness({
    findSuggested: noneAsync,
    shellOverride: null,
  });
  assertShape(result);
  assert.equal(result.kind, "no_bash", "no shell → no_bash");
  assert.equal(result.ok, false);
  assert.equal(result.shellPath, null);
}

// 2) Configured path missing → no_bash
{
  const result = await probeBashLiveness({
    configuredShellPath:
      "C:\\definitely-not-a-real-bash-for-tests-foo-bar-12345.exe",
    findSuggested: noneAsync,
  });
  assert.equal(result.kind, "no_bash", "missing configured path → no_bash");
}

// 3) shellOverride pointing at non-existent binary → no_bash (spawn error)
{
  const result = await probeBashLiveness({
    findSuggested: noneAsync,
    shellOverride: "C:\\also-not-real-no-such-binary-zzz.exe",
  });
  assert.equal(result.kind, "no_bash", "spawn failure → no_bash");
}

// 4) Real bash → live (round-trip works)
{
  if (!realBash) {
    console.log("test-bash-liveness: skip live assertion (no bash found)");
  } else {
    const result = await probeBashLiveness({
      findSuggested: noneAsync,
      shellOverride: realBash,
    });
    assertShape(result);
    assert.equal(
      result.kind,
      "live",
      `real bash must report live; got ${result.kind}: ${result.message}`,
    );
    assert.equal(result.ok, true);
    assert.equal(result.shellPath, realBash);
    assert.ok(result.stdoutPreview.includes("__OK__"), "stdout saw __OK__");
    assert.ok(
      result.stdoutPreview.includes("PROBE_STDOUT_"),
      "stdout captured PROBE_STDOUT_ marker",
    );
    assert.equal(result.timedOut, false);
    assert.equal(result.exitNonZero, false);
  }
}

console.log("test-bash-liveness: ok");
