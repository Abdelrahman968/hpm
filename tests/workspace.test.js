import { test } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { discoverWorkspaces, WorkspaceError } from '../src/workspace/workspace.js';
import { ensureDir, tmpDir } from '../src/utils/fsUtils.js';

async function makePkg(dir, manifest) {
  await ensureDir(dir);
  await fsp.writeFile(path.join(dir, 'package.json'), JSON.stringify(manifest));
}

test('discoverWorkspaces expands a trailing-star glob to member directories', async () => {
  const root = await tmpDir('hpm-test-ws-');
  await makePkg(path.join(root, 'packages', 'a'), { name: 'pkg-a', version: '1.0.0' });
  await makePkg(path.join(root, 'packages', 'b'), { name: 'pkg-b', version: '1.0.0' });
  // a directory with no package.json should be skipped, not error
  await ensureDir(path.join(root, 'packages', 'not-a-package'));

  const members = await discoverWorkspaces(root, ['packages/*']);
  const names = members.map((m) => m.name).sort();
  assert.deepEqual(names, ['pkg-a', 'pkg-b']);
});

test('discoverWorkspaces supports multiple patterns', async () => {
  const root = await tmpDir('hpm-test-ws-');
  await makePkg(path.join(root, 'packages', 'a'), { name: 'pkg-a', version: '1.0.0' });
  await makePkg(path.join(root, 'apps', 'web'), { name: 'app-web', version: '1.0.0' });

  const members = await discoverWorkspaces(root, ['packages/*', 'apps/*']);
  const names = members.map((m) => m.name).sort();
  assert.deepEqual(names, ['app-web', 'pkg-a']);
});

test('discoverWorkspaces supports a bare directory with no glob', async () => {
  const root = await tmpDir('hpm-test-ws-');
  await makePkg(path.join(root, 'tools', 'cli'), { name: 'my-cli', version: '1.0.0' });
  const members = await discoverWorkspaces(root, ['tools/cli']);
  assert.equal(members.length, 1);
  assert.equal(members[0].name, 'my-cli');
});

test('discoverWorkspaces returns [] for an empty/missing patterns list', async () => {
  const root = await tmpDir('hpm-test-ws-');
  assert.deepEqual(await discoverWorkspaces(root, []), []);
  assert.deepEqual(await discoverWorkspaces(root, undefined), []);
});

test('discoverWorkspaces throws on duplicate member names', async () => {
  const root = await tmpDir('hpm-test-ws-');
  await makePkg(path.join(root, 'packages', 'a'), { name: 'dup-name', version: '1.0.0' });
  await makePkg(path.join(root, 'packages', 'b'), { name: 'dup-name', version: '1.0.0' });
  await assert.rejects(() => discoverWorkspaces(root, ['packages/*']), WorkspaceError);
});

test('discoverWorkspaces throws on a member with no "name" field', async () => {
  const root = await tmpDir('hpm-test-ws-');
  await makePkg(path.join(root, 'packages', 'a'), { version: '1.0.0' });
  await assert.rejects(() => discoverWorkspaces(root, ['packages/*']), WorkspaceError);
});

test('discoverWorkspaces rejects unsupported glob shapes clearly', async () => {
  const root = await tmpDir('hpm-test-ws-');
  await ensureDir(root);
  await assert.rejects(() => discoverWorkspaces(root, ['packages/**']), WorkspaceError);
});
