import { test } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { tmpDir } from '../src/utils/fsUtils.js';

const CLI = path.resolve(new URL('../bin/hpm.js', import.meta.url).pathname);
// A small, stable, real npm package that is ALSO a git repo with a
// package.json at its root — good for exercising the git-dependency path
// without depending on a throwaway fixture repo.
const GIT_SPEC = 'https://github.com/i18next/i18next.git';

function runCli(args, cwd, env = {}) {
  return execFileSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

test('integration: git dependency clones, publishes to the CAS, and links correctly', { timeout: 60000 }, async () => {
  const fakeHome = await tmpDir('hpm-test-home-');
  const env = { HOME: fakeHome, USERPROFILE: fakeHome };
  const projectRoot = await tmpDir('hpm-test-git-');
  await fsp.writeFile(
    path.join(projectRoot, 'package.json'),
    JSON.stringify({ name: 'p', version: '1.0.0', dependencies: { i18n: `git+${GIT_SPEC}` } })
  );

  const out = runCli(['install'], projectRoot, env);
  assert.match(out, /Cloning/);
  assert.match(out, /Install complete/);

  const pkgJson = JSON.parse(await fsp.readFile(path.join(projectRoot, 'node_modules', 'i18n', 'package.json'), 'utf8'));
  assert.equal(pkgJson.name, 'i18next');

  // The lockfile must pin an exact commit SHA, not a floating ref.
  const lockContent = await fsp.readFile(path.join(projectRoot, 'hpm-lock.yaml'), 'utf8');
  assert.match(lockContent, /i18next\.git#[0-9a-f]{40}/);
});

test('integration: a git dependency re-clones the exact pinned commit after the store is cleared', { timeout: 90000 }, async () => {
  const fakeHome = await tmpDir('hpm-test-home-');
  const env = { HOME: fakeHome, USERPROFILE: fakeHome };
  const projectRoot = await tmpDir('hpm-test-git-reclone-');
  await fsp.writeFile(
    path.join(projectRoot, 'package.json'),
    JSON.stringify({ name: 'p', version: '1.0.0', dependencies: { i18n: `git+${GIT_SPEC}` } })
  );

  runCli(['install'], projectRoot, env);
  const lockBefore = await fsp.readFile(path.join(projectRoot, 'hpm-lock.yaml'), 'utf8');
  const shaMatch = lockBefore.match(/i18next\.git#([0-9a-f]{40})/);
  assert.ok(shaMatch, 'lockfile must record the resolved commit SHA');

  // Simulate `hpm store prune` / a wiped machine: remove ONLY the store,
  // keep the lockfile, and reinstall.
  await fsp.rm(path.join(fakeHome, '.hpm', 'store'), { recursive: true, force: true });

  const out = runCli(['install'], projectRoot, env);
  assert.match(out, /Cloning/, 'must re-clone since the store no longer has this content');
  assert.doesNotMatch(out, /Missing store content/, 'the linker must not lose track of re-cloned content');

  // The re-resolved commit must be the SAME commit as before (source is
  // exactly reproducible even though the wrapper tarball bytes may not
  // be bit-identical — see docs/ARCHITECTURE.md).
  const lockAfter = await fsp.readFile(path.join(projectRoot, 'hpm-lock.yaml'), 'utf8');
  assert.match(lockAfter, new RegExp(`i18next\\.git#${shaMatch[1]}`));

  // And it must still actually be usable.
  const pkgJson = JSON.parse(await fsp.readFile(path.join(projectRoot, 'node_modules', 'i18n', 'package.json'), 'utf8'));
  assert.equal(pkgJson.name, 'i18next');
});

test('integration: a second project depending on the SAME git commit reuses the CAS entry (zero re-clone)', { timeout: 90000 }, async () => {
  const fakeHome = await tmpDir('hpm-test-home-');
  const env = { HOME: fakeHome, USERPROFILE: fakeHome };

  const projectA = await tmpDir('hpm-test-git-a-');
  await fsp.writeFile(path.join(projectA, 'package.json'), JSON.stringify({ name: 'a', version: '1.0.0', dependencies: { i18n: `git+${GIT_SPEC}` } }));
  runCli(['install'], projectA, env);
  const lockA = await fsp.readFile(path.join(projectA, 'hpm-lock.yaml'), 'utf8');
  const sha = lockA.match(/i18next\.git#([0-9a-f]{40})/)[1];

  const projectB = await tmpDir('hpm-test-git-b-');
  // Pin to the exact same commit explicitly so this is a deterministic dedup check.
  await fsp.writeFile(
    path.join(projectB, 'package.json'),
    JSON.stringify({ name: 'b', version: '1.0.0', dependencies: { i18n: `git+${GIT_SPEC}#${sha}` } })
  );
  const outB = runCli(['install'], projectB, env);
  assert.doesNotMatch(outB, /Cloning/, 'the exact same commit must be served from the CAS, not re-cloned');

  const statA = await fsp.stat(path.join(projectA, 'node_modules', 'i18n', 'package.json'));
  const statB = await fsp.stat(path.join(projectB, 'node_modules', 'i18n', 'package.json'));
  assert.equal(statA.ino, statB.ino, 'both projects must share the same physical inode');
});
