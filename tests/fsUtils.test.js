import { test } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {
  ensureDir,
  pathExists,
  atomicWriteFile,
  atomicRenameDir,
  sha512Integrity,
  shortHash,
  hardLinkOrCopy,
  hardLinkTree,
  dirSize,
  humanBytes,
  makeTreeReadOnly,
  tmpDir,
} from '../src/utils/fsUtils.js';

test('atomicWriteFile never leaves a partial file on the destination path', async () => {
  const dir = await tmpDir();
  const dest = path.join(dir, 'file.txt');
  await atomicWriteFile(dest, 'hello world');
  const content = await fsp.readFile(dest, 'utf8');
  assert.equal(content, 'hello world');
  // no leftover .tmp- files
  const entries = await fsp.readdir(dir);
  assert.deepEqual(entries, ['file.txt']);
});

test('atomicRenameDir publishes a staging directory atomically', async () => {
  const dir = await tmpDir();
  const staging = path.join(dir, 'staging');
  const final = path.join(dir, 'final');
  await ensureDir(staging);
  await fsp.writeFile(path.join(staging, 'a.txt'), 'a');
  await atomicRenameDir(staging, final);
  assert.equal(await pathExists(final), true);
  assert.equal(await pathExists(staging), false);
  assert.equal(await fsp.readFile(path.join(final, 'a.txt'), 'utf8'), 'a');
});

test('atomicRenameDir: concurrent publish to the same address is a safe no-op', async () => {
  const dir = await tmpDir();
  const final = path.join(dir, 'final');
  await ensureDir(final);
  await fsp.writeFile(path.join(final, 'existing.txt'), 'already-here');

  const staging = path.join(dir, 'staging2');
  await ensureDir(staging);
  await fsp.writeFile(path.join(staging, 'new.txt'), 'race-loser');

  // Should not throw, and should discard the staging dir rather than corrupt `final`.
  await atomicRenameDir(staging, final);
  assert.equal(await pathExists(staging), false);
  assert.equal(await pathExists(path.join(final, 'existing.txt')), true);
});

test('sha512Integrity is deterministic and content-sensitive', () => {
  const a = sha512Integrity(Buffer.from('hello'));
  const b = sha512Integrity(Buffer.from('hello'));
  const c = sha512Integrity(Buffer.from('world'));
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.match(a, /^sha512-/);
});

test('shortHash produces a filesystem-safe hex string', () => {
  const integrity = sha512Integrity(Buffer.from('content'));
  const hex = shortHash(integrity);
  assert.match(hex, /^[0-9a-f]+$/);
});

test('hardLinkOrCopy shares an inode when possible', async () => {
  const dir = await tmpDir();
  const src = path.join(dir, 'src.txt');
  const dest = path.join(dir, 'dest.txt');
  await fsp.writeFile(src, 'shared content');
  const result = await hardLinkOrCopy(src, dest);
  assert.equal(result, 'link');
  const [statA, statB] = await Promise.all([fsp.stat(src), fsp.stat(dest)]);
  assert.equal(statA.ino, statB.ino, 'hard-linked files must share the same inode');
});

test('hardLinkTree recursively links a whole directory, preserving structure', async () => {
  const dir = await tmpDir();
  const src = path.join(dir, 'src');
  const dest = path.join(dir, 'dest');
  await ensureDir(path.join(src, 'nested'));
  await fsp.writeFile(path.join(src, 'a.txt'), 'a');
  await fsp.writeFile(path.join(src, 'nested', 'b.txt'), 'b');

  const { linked } = await hardLinkTree(src, dest);
  assert.equal(linked, 2);
  assert.equal(await fsp.readFile(path.join(dest, 'a.txt'), 'utf8'), 'a');
  assert.equal(await fsp.readFile(path.join(dest, 'nested', 'b.txt'), 'utf8'), 'b');

  const [statA, statB] = await Promise.all([
    fsp.stat(path.join(src, 'a.txt')),
    fsp.stat(path.join(dest, 'a.txt')),
  ]);
  assert.equal(statA.ino, statB.ino);
});

test('makeTreeReadOnly prevents accidental mutation of shared content', { skip: process.getuid && process.getuid() === 0 ? 'root bypasses file mode permission bits' : false }, async () => {
  const dir = await tmpDir();
  await fsp.writeFile(path.join(dir, 'f.txt'), 'x');
  await makeTreeReadOnly(dir);
  await assert.rejects(() => fsp.writeFile(path.join(dir, 'f.txt'), 'y'), /EACCES|EPERM/);
  // cleanup: restore write perms so tmp cleanup doesn't fail
  await fsp.chmod(path.join(dir, 'f.txt'), 0o644);
});

test('dirSize sums file sizes recursively', async () => {
  const dir = await tmpDir();
  await fsp.writeFile(path.join(dir, 'a.txt'), 'x'.repeat(100));
  await ensureDir(path.join(dir, 'nested'));
  await fsp.writeFile(path.join(dir, 'nested', 'b.txt'), 'y'.repeat(50));
  const size = await dirSize(dir);
  assert.equal(size, 150);
});

test('humanBytes formats sizes readably', () => {
  assert.equal(humanBytes(500), '500 B');
  assert.equal(humanBytes(2048), '2 KB');
  assert.equal(humanBytes(5 * 1024 * 1024), '5 MB');
});
