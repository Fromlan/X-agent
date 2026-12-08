/** Mutate one source at a time to ensure agreement is checked, not just file existence. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkSources, checkScripts } from './check-doc-drift.mjs';

test('repository contracts agree', () => assert.deepEqual(checkSources(), []));
test('missing sources fail closed', () => {
  assert.throws(() => checkSources(() => { throw Error('missing'); }), /missing/);
});
test('a duplicated step cannot mask an omitted script', () => {
  const files = ['test-one.ts', 'test-two.ts', 'test-godot-integration.ts'];
  const scripts = {
    test: 'tsx scripts/test-one.ts && tsx --tsconfig tsconfig.web.json scripts/test-two.ts && node ../../packages/godot-pi/scripts/check-skills.mjs',
    'test:godot': 'tsx scripts/test-godot-integration.ts',
  };
  assert.deepEqual(checkScripts(files, scripts), []);
  for (const bad of [scripts.test.replace('two', 'one'), scripts.test.split(' && node')[0], scripts.test + ' && ' + scripts['test:godot']]) {
    assert.ok(checkScripts(files, { ...scripts, test: bad }).length);
  }
});
for (const suffix of ['plugin.gd', 'plugin.cfg', 'README.md', 'README.en.md', 'package-lock.json']) {
  test('rejects drift in ' + suffix, () => {
    const errors = checkSources(path => {
      const text = readFileSync(new URL('../' + path, import.meta.url), 'utf8');
      if (!path.endsWith(suffix)) return text;
      if (suffix === 'package-lock.json') {
        const lock = JSON.parse(text);
        lock.packages[''].devDependencies.vite = '^99.0.0';
        return JSON.stringify(lock);
      }
      return '';
    });
    assert.equal(errors.length, 1);
  });
}
