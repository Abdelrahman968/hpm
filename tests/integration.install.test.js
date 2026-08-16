import { test } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { tmpDir } from '../src/utils/fsUtils.js';

const CLI = path.resolve(new URL('../bin/hpm.js', import.meta.url).pathname);
// Use a real, tiny, stable package to keep this fast while still hitting
// the real npm registry end-to-end (network required for this file only).
const PKG = 'is-odd';
const RANGE = '3.0.1';

function runCli(args, cwd, env = {}) {
  return execFileSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

test('integration: install against the real registry, then a second project reuses the store with zero downloads', { timeout: 60000 }, async () => {
  const fakeHome = await tmpDir('hpm-test-home-');
  const env = { HOME: fakeHome, USERPROFILE: fakeHome };

  const projectA = await tmpDir('hpm-test-proj-a-');
  await fsp.writeFile(path.join(projectA, 'package.json'), JSON.stringify({ name: 'proj-a', version: '1.0.0', dependencies: { [PKG]: RANGE } }));
  const outA = runCli(['install'], projectA, env);
  assert.match(outA, /downloaded/);

  const projectB = await tmpDir('hpm-test-proj-b-');
  await fsp.writeFile(path.join(projectB, 'package.json'), JSON.stringify({ name: 'proj-b', version: '1.0.0', dependencies: { [PKG]: RANGE } }));
  const outB = runCli(['install'], projectB, env);
  assert.match(outB, /0 downloaded/, 'second project with the same version must download nothing');

  // require() actually works end to end
  const script = `console.log(typeof require(${JSON.stringify(path.join(projectB, 'node_modules', PKG))}))`;
  const requireOut = execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' });
  assert.equal(requireOut.trim(), 'function');

  // same physical inode shared across both projects
  const statA = await fsp.stat(path.join(projectA, 'node_modules', PKG, 'index.js'));
  const statB = await fsp.stat(path.join(projectB, 'node_modules', PKG, 'index.js'));
  assert.equal(statA.ino, statB.ino);
});

test('integration: lockfile makes installs reproducible (second install uses pinned versions, no re-resolution)', { timeout: 60000 }, async () => {
  const fakeHome = await tmpDir('hpm-test-home-');
  const env = { HOME: fakeHome, USERPROFILE: fakeHome };
  const projectRoot = await tmpDir('hpm-test-proj-lock-');
  await fsp.writeFile(path.join(projectRoot, 'package.json'), JSON.stringify({ name: 'p', version: '1.0.0', dependencies: { [PKG]: '^3.0.0' } }));

  runCli(['install'], projectRoot, env);
  const lockPath = path.join(projectRoot, 'hpm-lock.yaml');
  const lockContentBefore = await fsp.readFile(lockPath, 'utf8');

  const outSecond = runCli(['install'], projectRoot, env);
  assert.match(outSecond, /Using hpm-lock\.yaml/);
  const lockContentAfter = await fsp.readFile(lockPath, 'utf8');
  assert.equal(lockContentBefore, lockContentAfter, 'lockfile must be stable across repeat installs');
});

test('integration: hpm why reports the store path and sharing info', { timeout: 60000 }, async () => {
  const fakeHome = await tmpDir('hpm-test-home-');
  const env = { HOME: fakeHome, USERPROFILE: fakeHome };
  const projectRoot = await tmpDir('hpm-test-proj-why-');
  await fsp.writeFile(path.join(projectRoot, 'package.json'), JSON.stringify({ name: 'p', version: '1.0.0', dependencies: { [PKG]: RANGE } }));
  runCli(['install'], projectRoot, env);
  const out = runCli(['why', PKG], projectRoot, env);
  assert.match(out, /Global Store/);
  assert.match(out, /Store path/);
});

test('integration: offline install clearly announces offline mode and lists packages served from the local store', { timeout: 60000 }, async () => {
  const fakeHome = await tmpDir('hpm-test-home-');
  const env = { HOME: fakeHome, USERPROFILE: fakeHome };

  // First, a normal online install to populate the store.
  const projectA = await tmpDir('hpm-test-offline-a-');
  await fsp.writeFile(path.join(projectA, 'package.json'), JSON.stringify({ name: 'proj-a', version: '1.0.0', dependencies: { [PKG]: RANGE } }));
  runCli(['install'], projectA, env);

  // A brand-new project with the same dependency, installed fully offline.
  const projectB = await tmpDir('hpm-test-offline-b-');
  await fsp.writeFile(path.join(projectB, 'package.json'), JSON.stringify({ name: 'proj-b', version: '1.0.0', dependencies: { [PKG]: RANGE } }));
  const out = runCli(['install', '--offline'], projectB, env);

  assert.match(out, /Offline mode enabled/, 'must clearly announce offline mode up front');
  assert.match(out, new RegExp(`${PKG}@${RANGE}`), 'must name the exact cached version being used');
  assert.match(out, /from local store|Offline install complete/, 'must confirm content came from the local store, not the network');

  // The install must still have actually succeeded and linked correctly.
  const script = `console.log(typeof require(${JSON.stringify(path.join(projectB, 'node_modules', PKG))}))`;
  const requireOut = execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' });
  assert.equal(requireOut.trim(), 'function');
});

test('integration: offline install fails with a clear, actionable message when content is missing', { timeout: 30000 }, async () => {
  const fakeHome = await tmpDir('hpm-test-home-empty-');
  const env = { HOME: fakeHome, USERPROFILE: fakeHome };
  const projectRoot = await tmpDir('hpm-test-offline-missing-');
  // A package that (almost certainly) has never been installed into this
  // brand-new, empty fake HOME before.
  await fsp.writeFile(path.join(projectRoot, 'package.json'), JSON.stringify({ name: 'p', version: '1.0.0', dependencies: { 'left-pad': '1.3.0' } }));

  let threw = false;
  let output = '';
  try {
    runCli(['install', '--offline'], projectRoot, env);
  } catch (err) {
    threw = true;
    output = (err.stdout || '') + (err.stderr || '');
  }
  assert.equal(threw, true, 'offline install of an uncached package must fail, not silently succeed');
  assert.match(output, /offline/i);
});
