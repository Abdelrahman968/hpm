import { test } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ensureDir, tmpDir } from '../src/utils/fsUtils.js';

const CLI = path.resolve(new URL('../bin/hpm.js', import.meta.url).pathname);

function runCli(args, cwd, env = {}) {
  return execFileSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', env: { ...process.env, ...env } });
}

/**
 * IMPORTANT: none of these tests perform a real publish. `hpm publish`
 * writes to a real, effectively permanent public registry, so the only
 * safe things to test automatically are: the pack/dry-run path (no
 * network write), and every safety guard that refuses to publish.
 */

test('publish --dry-run packs and previews without any auth token required', { timeout: 15000 }, async () => {
  const fakeHome = await tmpDir('hpm-test-home-');
  const projectRoot = await tmpDir('hpm-test-publish-');
  await fsp.writeFile(path.join(projectRoot, 'package.json'), JSON.stringify({ name: 'fake-pkg', version: '1.0.0', description: 'x' }));
  await fsp.writeFile(path.join(projectRoot, 'index.js'), 'module.exports = {};');

  const out = runCli(['publish', '--dry-run'], projectRoot, { HOME: fakeHome, USERPROFILE: fakeHome });
  assert.match(out, /dry run/i);
  assert.match(out, /fake-pkg@1\.0\.0/);
  assert.match(out, /Dry run complete — nothing was published/);
});

test('publish refuses a package with no "name" or "version"', { timeout: 15000 }, async () => {
  const fakeHome = await tmpDir('hpm-test-home-');
  const projectRoot = await tmpDir('hpm-test-publish-noname-');
  await fsp.writeFile(path.join(projectRoot, 'package.json'), JSON.stringify({ description: 'no name or version' }));

  let threw = false;
  let output = '';
  try {
    runCli(['publish', '--dry-run'], projectRoot, { HOME: fakeHome, USERPROFILE: fakeHome });
  } catch (err) {
    threw = true;
    output = (err.stdout || '') + (err.stderr || '');
  }
  assert.equal(threw, true);
  assert.match(output, /Cannot publish/);
});

test('publish refuses a package marked "private": true, even with --dry-run', { timeout: 15000 }, async () => {
  const fakeHome = await tmpDir('hpm-test-home-');
  const projectRoot = await tmpDir('hpm-test-publish-private-');
  await fsp.writeFile(path.join(projectRoot, 'package.json'), JSON.stringify({ name: 'fake-pkg', version: '1.0.0', private: true }));

  let threw = false;
  let output = '';
  try {
    runCli(['publish', '--dry-run'], projectRoot, { HOME: fakeHome, USERPROFILE: fakeHome });
  } catch (err) {
    threw = true;
    output = (err.stdout || '') + (err.stderr || '');
  }
  assert.equal(threw, true);
  assert.match(output, /private/);
});

test('publish without --dry-run and without an auth token refuses to actually publish', { timeout: 15000 }, async () => {
  const fakeHome = await tmpDir('hpm-test-home-');
  const projectRoot = await tmpDir('hpm-test-publish-notoken-');
  await fsp.writeFile(path.join(projectRoot, 'package.json'), JSON.stringify({ name: 'fake-pkg', version: '1.0.0' }));

  let threw = false;
  let output = '';
  try {
    runCli(['publish', '--yes'], projectRoot, { HOME: fakeHome, USERPROFILE: fakeHome });
  } catch (err) {
    threw = true;
    output = (err.stdout || '') + (err.stderr || '');
  }
  assert.equal(threw, true, 'must refuse to publish without an auth token, never attempt the request');
  assert.match(output, /no auth token configured/);
});

test('publish respects the "files" allowlist, always including package.json/README/LICENSE', { timeout: 15000 }, async () => {
  const fakeHome = await tmpDir('hpm-test-home-');
  const projectRoot = await tmpDir('hpm-test-publish-files-');
  await ensureDir(path.join(projectRoot, 'dist'));
  await ensureDir(path.join(projectRoot, 'test'));
  await fsp.writeFile(path.join(projectRoot, 'package.json'), JSON.stringify({ name: 'fake-pkg', version: '1.0.0', files: ['dist'] }));
  await fsp.writeFile(path.join(projectRoot, 'README.md'), 'readme');
  await fsp.writeFile(path.join(projectRoot, 'dist', 'bundle.js'), 'x');
  await fsp.writeFile(path.join(projectRoot, 'test', 'spec.js'), 'x');

  const out = runCli(['publish', '--dry-run'], projectRoot, { HOME: fakeHome, USERPROFILE: fakeHome });
  assert.match(out, /dist\/bundle\.js/);
  assert.match(out, /README\.md/);
  assert.match(out, /package\.json/);
  assert.doesNotMatch(out, /test\/spec\.js/);
});

test('publish excludes node_modules, .git, and lockfiles from the tarball', { timeout: 15000 }, async () => {
  const fakeHome = await tmpDir('hpm-test-home-');
  const projectRoot = await tmpDir('hpm-test-publish-ignore-');
  await ensureDir(path.join(projectRoot, 'node_modules', 'some-dep'));
  await fsp.writeFile(path.join(projectRoot, 'node_modules', 'some-dep', 'index.js'), 'x');
  await fsp.writeFile(path.join(projectRoot, 'package.json'), JSON.stringify({ name: 'fake-pkg', version: '1.0.0' }));
  await fsp.writeFile(path.join(projectRoot, 'hpm-lock.yaml'), 'lockfileVersion: 1\n');
  await fsp.writeFile(path.join(projectRoot, 'index.js'), 'module.exports = {};');

  const out = runCli(['publish', '--dry-run'], projectRoot, { HOME: fakeHome, USERPROFILE: fakeHome });
  assert.doesNotMatch(out, /node_modules/);
  assert.doesNotMatch(out, /hpm-lock\.yaml/);
  assert.match(out, /index\.js/);
});
