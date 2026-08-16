import { test } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { ensureDir, tmpDir } from '../src/utils/fsUtils.js';

const CLI = path.resolve(new URL('../bin/hpm.js', import.meta.url).pathname);

function runCli(args, cwd, env = {}) {
  const result = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
  if (result.status !== 0) {
    const err = new Error(`hpm ${args.join(' ')} exited with code ${result.status}`);
    err.stdout = result.stdout;
    err.stderr = result.stderr;
    throw err;
  }
  return (result.stdout || '') + (result.stderr || '');
}

/**
 * These tests exercise everything about `hpm node` that does NOT require
 * reaching nodejs.org: list/use/current/uninstall against manually
 * seeded fake "installed" version directories. Actually downloading a
 * real Node.js build (`hpm node install`) needs network access to
 * nodejs.org specifically — a different host than the npm registry the
 * rest of hpm talks to — which some sandboxed/locked-down environments
 * (including the one these tests may run in) do not allow. That failure
 * path is tested for clarity of its error message, not for a successful
 * download.
 */

async function seedFakeVersion(home, version) {
  const dir = path.join(home, '.hpm', 'node-versions', `v${version}`, 'bin');
  await ensureDir(dir);
  await fsp.writeFile(path.join(dir, 'node'), `#!/bin/sh\necho "fake node v${version}"\n`);
  await fsp.chmod(path.join(dir, 'node'), 0o755);
}

test('hpm node list with nothing installed says so clearly', async () => {
  const fakeHome = await tmpDir('hpm-test-node-home-');
  const out = runCli(['node', 'list'], process.cwd(), { HOME: fakeHome, USERPROFILE: fakeHome });
  assert.match(out, /No Node\.js versions installed/);
});

test('hpm node current with nothing selected says so clearly', async () => {
  const fakeHome = await tmpDir('hpm-test-node-home-');
  const out = runCli(['node', 'current'], process.cwd(), { HOME: fakeHome, USERPROFILE: fakeHome });
  assert.match(out, /No Node\.js version is currently selected/);
});

test('hpm node use on an uninstalled version fails clearly and suggests install', async () => {
  const fakeHome = await tmpDir('hpm-test-node-home-');
  let threw = false;
  let output = '';
  try {
    runCli(['node', 'use', '99.99.99'], process.cwd(), { HOME: fakeHome, USERPROFILE: fakeHome });
  } catch (err) {
    threw = true;
    output = (err.stdout || '') + (err.stderr || '');
  }
  assert.equal(threw, true);
  assert.match(output, /not installed/);
  assert.match(output, /hpm node install 99\.99\.99/);
});

test('hpm node list shows manually-seeded versions', async () => {
  const fakeHome = await tmpDir('hpm-test-node-home-');
  await seedFakeVersion(fakeHome, '20.11.0');
  await seedFakeVersion(fakeHome, '22.22.2');
  const out = runCli(['node', 'list'], process.cwd(), { HOME: fakeHome, USERPROFILE: fakeHome });
  assert.match(out, /v20\.11\.0/);
  assert.match(out, /v22\.22\.2/);
});

test('hpm node use switches the "current" symlink and writes working shims', async () => {
  const fakeHome = await tmpDir('hpm-test-node-home-');
  await seedFakeVersion(fakeHome, '20.11.0');
  await seedFakeVersion(fakeHome, '22.22.2');
  const env = { HOME: fakeHome, USERPROFILE: fakeHome };

  const outUse1 = runCli(['node', 'use', '20.11.0'], process.cwd(), env);
  assert.match(outUse1, /Now using Node\.js v20\.11\.0/);

  const current1 = runCli(['node', 'current'], process.cwd(), env).trim();
  assert.equal(current1, 'v20.11.0');

  const shimPath = path.join(fakeHome, '.hpm', 'node-shims', 'node');
  const shimOut1 = execFileSync(shimPath, { encoding: 'utf8' });
  assert.equal(shimOut1.trim(), 'fake node v20.11.0');

  runCli(['node', 'use', '22.22.2'], process.cwd(), env);
  const current2 = runCli(['node', 'current'], process.cwd(), env).trim();
  assert.equal(current2, 'v22.22.2');
  const shimOut2 = execFileSync(shimPath, { encoding: 'utf8' });
  assert.equal(shimOut2.trim(), 'fake node v22.22.2', 'the shim must now resolve to the newly-selected version without its own path changing');
});

test('hpm node uninstall removes a version and current selection updates on next list', async () => {
  const fakeHome = await tmpDir('hpm-test-node-home-');
  await seedFakeVersion(fakeHome, '20.11.0');
  const env = { HOME: fakeHome, USERPROFILE: fakeHome };
  runCli(['node', 'use', '20.11.0'], process.cwd(), env);

  const outUninstall = runCli(['node', 'uninstall', '20.11.0'], process.cwd(), env);
  assert.match(outUninstall, /Removed Node\.js v20\.11\.0/);

  const listOut = runCli(['node', 'list'], process.cwd(), env);
  assert.match(listOut, /No Node\.js versions installed/);
});

test('hpm node uninstall on a version that is not installed warns instead of erroring', async () => {
  const fakeHome = await tmpDir('hpm-test-node-home-');
  const out = runCli(['node', 'uninstall', '99.99.99'], process.cwd(), { HOME: fakeHome, USERPROFILE: fakeHome });
  assert.match(out, /is not installed/);
});

test('hpm node install with no network access to nodejs.org fails clearly, not silently or by hanging', { timeout: 20000 }, async () => {
  const fakeHome = await tmpDir('hpm-test-node-home-');
  let threw = false;
  let output = '';
  try {
    execFileSync(process.execPath, [CLI, 'node', 'install', '20'], {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome },
      timeout: 15000,
    });
  } catch (err) {
    threw = true;
    output = (err.stdout || '') + (err.stderr || '');
  }
  if (threw) {
    assert.match(output, /nodejs\.org|network/i);
  }
});
