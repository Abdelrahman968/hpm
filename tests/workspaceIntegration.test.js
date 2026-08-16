import { test } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ensureDir, tmpDir } from '../src/utils/fsUtils.js';

const CLI = path.resolve(new URL('../bin/hpm.js', import.meta.url).pathname);

function runCli(args, cwd, env = {}) {
  return execFileSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

test('integration: workspace install links a sibling member live and dedups a shared external dep', { timeout: 60000 }, async () => {
  const fakeHome = await tmpDir('hpm-test-home-');
  const env = { HOME: fakeHome, USERPROFILE: fakeHome };

  const root = await tmpDir('hpm-test-monorepo-');
  await fsp.writeFile(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'monorepo-root', version: '1.0.0', private: true, workspaces: ['packages/*'] })
  );

  const sharedDir = path.join(root, 'packages', 'shared');
  await ensureDir(sharedDir);
  await fsp.writeFile(
    path.join(sharedDir, 'package.json'),
    JSON.stringify({ name: '@test/shared', version: '1.0.0', main: 'index.js', dependencies: { 'is-odd': '3.0.1' } })
  );
  await fsp.writeFile(path.join(sharedDir, 'index.js'), 'module.exports = { greet: () => "hello from shared" };');

  const appDir = path.join(root, 'packages', 'app');
  await ensureDir(appDir);
  await fsp.writeFile(
    path.join(appDir, 'package.json'),
    JSON.stringify({
      name: '@test/app',
      version: '1.0.0',
      main: 'index.js',
      dependencies: { '@test/shared': 'workspace:*', 'is-odd': '3.0.1' },
    })
  );
  await fsp.writeFile(path.join(appDir, 'index.js'), 'const s = require("@test/shared"); console.log(s.greet());');

  const out = runCli(['install'], root, env);
  assert.match(out, /Discovered 2 workspace member/);
  assert.match(out, /Workspace install complete/);

  // Cross-member require works and resolves LIVE to the sibling's actual source.
  const runOut = execFileSync(process.execPath, [path.join(appDir, 'index.js')], { encoding: 'utf8' });
  assert.equal(runOut.trim(), 'hello from shared');

  const linkTarget = await fsp.realpath(path.join(appDir, 'node_modules', '@test', 'shared'));
  const sharedRealDir = await fsp.realpath(sharedDir);
  assert.equal(linkTarget, sharedRealDir, '@test/app must link directly to the LIVE source of @test/shared, not a copy');

  // Dedup: is-odd is a dependency of both @test/shared and @test/app —
  // there must be exactly ONE physical copy in the shared virtual store.
  const virtualStoreDir = path.join(root, 'node_modules', '.hpm');
  const entries = await fsp.readdir(virtualStoreDir);
  const isOddEntries = entries.filter((e) => e.startsWith('is-odd@'));
  assert.equal(isOddEntries.length, 1, 'is-odd must be deduplicated into exactly one virtual-store entry across the whole workspace');

  const appIsOdd = await fsp.stat(path.join(appDir, 'node_modules', 'is-odd', 'index.js'));
  const sharedIsOdd = await fsp.stat(path.join(sharedDir, 'node_modules', 'is-odd', 'index.js'));
  assert.equal(appIsOdd.ino, sharedIsOdd.ino, 'both workspace members must share the same physical inode for is-odd');
});

test('integration: workspace reinstall is reproducible via the lockfile', { timeout: 60000 }, async () => {
  const fakeHome = await tmpDir('hpm-test-home-');
  const env = { HOME: fakeHome, USERPROFILE: fakeHome };
  const root = await tmpDir('hpm-test-monorepo-lock-');
  await fsp.writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'root', version: '1.0.0', workspaces: ['packages/*'] }));
  const pkgDir = path.join(root, 'packages', 'one');
  await ensureDir(pkgDir);
  await fsp.writeFile(path.join(pkgDir, 'package.json'), JSON.stringify({ name: 'pkg-one', version: '1.0.0', dependencies: { 'is-odd': '3.0.1' } }));

  runCli(['install'], root, env);
  const lockBefore = await fsp.readFile(path.join(root, 'hpm-lock.yaml'), 'utf8');
  assert.match(lockBefore, /workspaces:/);
  assert.match(lockBefore, /pkg-one/);

  const secondOut = runCli(['install'], root, env);
  assert.match(secondOut, /Using hpm-lock\.yaml/);
  const lockAfter = await fsp.readFile(path.join(root, 'hpm-lock.yaml'), 'utf8');
  assert.equal(lockBefore, lockAfter);
});
