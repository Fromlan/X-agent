/** Compare executable sources directly. Only user-visible counts belong in the READMEs. */
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = path => readFileSync(resolve(root, path), 'utf8');
const desktop = 'apps/desktop/';
const addon = 'packages/godot-editor-rpc/addons/x_agent_rpc/';

/** Detect omitted, duplicated and stale offline scripts even when the total count stays constant. */
export function checkScripts(files, scripts) {
  const expected = files.filter(name => /^test-.*\.ts$/.test(name)).sort();
  const failures = [];
  const chain = scripts.test.split(/\s*&&\s*/);
  const actual = [];
  for (const step of [...chain, scripts['test:godot']]) {
    const match = step.match(/^tsx (?:--tsconfig[= ]\S+ )?scripts\/(test-[\w-]+\.ts)$/);
    if (match) actual.push(match[1]);
    else if (step !== 'node ../../packages/godot-pi/scripts/check-skills.mjs') failures.push('Unexpected test step: ' + step);
  }
  if (!scripts['test:godot'].endsWith(' scripts/test-godot-integration.ts') ||
      chain.some(step => step.includes('test-godot-integration.ts'))) failures.push('Keep Godot integration separate');
  if (chain.filter(step => step === 'node ../../packages/godot-pi/scripts/check-skills.mjs').length !== 1) failures.push('Missing or repeated skill check');
  if (expected.join() !== actual.sort().join()) {
    const mismatch = [...new Set([...expected, ...actual])].filter(name =>
      !expected.includes(name) || actual.filter(value => value === name).length !== 1);
    failures.push('Test script mismatch: ' + mismatch.join(', '));
  }
  return failures;
}

/** Verify manifest, addon runtime and published tool counts without duplicating them in agent prompts. */
export function checkSources(load = read, files = readdirSync(resolve(root, desktop, 'scripts'))) {
  const pkg = JSON.parse(load(desktop + 'package.json'));
  const locked = JSON.parse(load(desktop + 'package-lock.json')).packages[''];
  const failures = checkScripts(files, pkg.scripts);
  for (const group of ['dependencies', 'devDependencies']) {
    for (const name of new Set([...Object.keys(pkg[group]), ...Object.keys(locked[group])])) {
      if (pkg[group][name] !== locked[group][name]) failures.push(group + ' mismatch: ' + name);
    }
  }
  const version = load(addon + 'plugin.cfg').match(/^version\s*=\s*"([^"]+)"\s*$/m)?.[1];
  const runtime = load(addon + 'plugin.gd').match(/^const ADDON_VERSION\s*:=\s*"([^"]+)"\s*$/m)?.[1];
  if (!version || version !== runtime) failures.push('Godot addon version mismatch');
  const tools = load(desktop + 'electron/agent/godot-tools.ts').matchAll(/name:\s*"(godot_[a-z_]+)"/g);
  const count = new Set(Array.from(tools, match => match[1])).size;
  for (const [path, pattern] of [['README.md', /\*\*(\d+)\s*个\s*Godot\s*工具\*\*/], ['README.en.md', /\*\*(\d+)\s*Godot\s*tools\*\*/]]) {
    if (!count || Number(load(path).match(pattern)?.[1]) !== count) failures.push(path + ' Godot tool count mismatch');
  }
  return failures;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const errors = checkSources();
  if (errors.length) {
    console.error(errors.join('\n'));
    process.exitCode = 1;
  } else console.log('Manifest, test chain, addon and README checks passed');
}
