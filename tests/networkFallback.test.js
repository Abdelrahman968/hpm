import { test } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { tmpDir } from '../src/utils/fsUtils.js';

const CLI = path.resolve(new URL('../bin/hpm.js', import.meta.url).pathname);
const DEAD_REGISTRY = 'https://this-domain-does-not-exist-hpm-test.invalid';

function runCli(args, cwd, env = {}) {
  return execFileSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...env },
    timeout: 30000,
  });
}

test('integration: unreachable registry falls back to a previously-downloaded package with a clear message', { timeout: 60000 }, async () => {
  const fakeHome = await tmpDir('hpm-test-home-');
  const env = { HOME: fakeHome, USERPROFILE: fakeHome };

  const projectA = await tmpDir('hpm-test-netfail-a-');
  await fsp.writeFile(path.join(projectA, 'package.json'), JSON.stringify({ name: 'a', version: '1.0.0', dependencies: { 'is-odd': '3.0.1' } }));
  runCli(['install'], projectA, env);

  const projectB = await tmpDir('hpm-test-netfail-b-');
  await fsp.writeFile(path.join(projectB, 'package.json'), JSON.stringify({ name: 'b', version: '1.0.0', dependencies: { 'is-odd': '3.0.1' } }));
  const out = runCli(['install'], projectB, { ...env, HPM_REGISTRY: DEAD_REGISTRY });

  assert.match(out, /Network unstable/);
  assert.match(out, /is-odd@3\.0\.1/, 'the message must name the exact version being used');
  assert.match(out, /0 downloaded/, 'must not have needed the network for content, only for metadata');

  const script = `console.log(typeof require(${JSON.stringify(path.join(projectB, 'node_modules', 'is-odd'))}))`;
  const requireOut = execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' });
  assert.equal(requireOut.trim(), 'function');
});

test('integration: unreachable registry with nothing cached fails with a clear, honest error (not a silent hang)', { timeout: 30000 }, async () => {
  const fakeHome = await tmpDir('hpm-test-home-empty-');
  const env = { HOME: fakeHome, USERPROFILE: fakeHome, HPM_REGISTRY: DEAD_REGISTRY };
  const projectRoot = await tmpDir('hpm-test-netfail-nothing-');
  await fsp.writeFile(path.join(projectRoot, 'package.json'), JSON.stringify({ name: 'p', version: '1.0.0', dependencies: { 'left-pad': '1.3.0' } }));

  let threw = false;
  let output = '';
  try {
    runCli(['install'], projectRoot, env);
  } catch (err) {
    threw = true;
    output = (err.stdout || '') + (err.stderr || '');
  }
  assert.equal(threw, true, 'must fail clearly rather than hang or silently succeed with nothing installed');
  assert.doesNotMatch(output, /undefined/i, 'error message must not leak raw undefined values');
});

test('integration: non-interactive install with MULTIPLE cached versions auto-picks the newest and says so', { timeout: 90000 }, async () => {
  const fakeHome = await tmpDir('hpm-test-home-');
  const env = { HOME: fakeHome, USERPROFILE: fakeHome };

  const projectOld = await tmpDir('hpm-test-netfail-old-');
  await fsp.writeFile(path.join(projectOld, 'package.json'), JSON.stringify({ name: 'old', version: '1.0.0', dependencies: { chalk: '5.0.0' } }));
  runCli(['install'], projectOld, env);

  const projectNew = await tmpDir('hpm-test-netfail-new-');
  await fsp.writeFile(path.join(projectNew, 'package.json'), JSON.stringify({ name: 'new', version: '1.0.0', dependencies: { chalk: '5.6.2' } }));
  runCli(['install'], projectNew, env);

  runCli(['cache', 'clean'], projectOld, env);

  const projectThird = await tmpDir('hpm-test-netfail-third-');
  await fsp.writeFile(path.join(projectThird, 'package.json'), JSON.stringify({ name: 'third', version: '1.0.0', dependencies: { chalk: '^5.0.0' } }));
  const out = runCli(['install'], projectThird, { ...env, HPM_REGISTRY: DEAD_REGISTRY });

  assert.match(out, /Network unstable/);
  assert.match(out, /2 cached versions/);
  assert.match(out, /5\.6\.2/, 'must pick the newest of the cached versions');
  assert.match(out, /non-interactive mode/);
});

test('integration: circuit breaker keeps a many-dependency offline-network install fast (not O(n) retry cost)', { timeout: 60000 }, async () => {
  const fakeHome = await tmpDir('hpm-test-home-');
  const env = { HOME: fakeHome, USERPROFILE: fakeHome };

  // Populate the store with a real multi-dependency tree while the
  // network works (express pulls in dozens of transitive deps).
  const projectA = await tmpDir('hpm-test-circuit-a-');
  await fsp.writeFile(path.join(projectA, 'package.json'), JSON.stringify({ name: 'a', version: '1.0.0', dependencies: { express: '5.1.0' } }));
  runCli(['install'], projectA, env);

  // A second project needing the exact same tree, but the registry is
  // unreachable. Without a circuit breaker, this would cost roughly
  // (retry backoff) * (number of distinct package names) — tens of
  // seconds to minutes for a tree this size. With it, only the FIRST
  // failed lookup pays the full retry cost; everything after should be
  // near-instant.
  const projectB = await tmpDir('hpm-test-circuit-b-');
  await fsp.writeFile(path.join(projectB, 'package.json'), JSON.stringify({ name: 'b', version: '1.0.0', dependencies: { express: '5.1.0' } }));

  const start = Date.now();
  const out = runCli(['install'], projectB, { ...env, HPM_REGISTRY: DEAD_REGISTRY });
  const elapsedMs = Date.now() - start;

  assert.match(out, /Network unstable/);
  assert.match(out, /Packages:.*[6-9][0-9]/s || /69/, 'sanity check: express pulls in a real multi-package tree');
  assert.ok(elapsedMs < 15000, `expected the circuit breaker to keep a ~69-package offline install well under 15s, took ${elapsedMs}ms`);
});
