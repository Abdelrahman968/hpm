import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';

export const IS_WINDOWS = process.platform === 'win32';

/** Recursively ensure a directory exists. */
export async function ensureDir(dir) {
  await fsp.mkdir(dir, { recursive: true });
}

/** Check whether a path exists without throwing. */
export async function pathExists(p) {
  try {
    await fsp.access(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Write a file atomically: write to a temp file in the same directory,
 * then rename. Rename is atomic on POSIX and NTFS within the same volume,
 * which guarantees readers never observe a partially-written file.
 */
export async function atomicWriteFile(destPath, data) {
  await ensureDir(path.dirname(destPath));
  const tmp = `${destPath}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  await fsp.writeFile(tmp, data);
  await fsp.rename(tmp, destPath);
}

/**
 * Atomically "publish" a directory into place. We build the content in a
 * staging directory first, then rename() it into its final location.
 * rename() on a directory is atomic on the same filesystem, which is how we
 * guarantee the global store never contains a half-extracted package even
 * if the process is killed mid-install.
 */
export async function atomicRenameDir(stagingDir, finalDir) {
  await ensureDir(path.dirname(finalDir));
  try {
    await fsp.rename(stagingDir, finalDir);
  } catch (err) {
    if (err.code === 'ENOTEMPTY' || err.code === 'EEXIST') {
      // Another concurrent process already published this exact content
      // (same address => same bytes), so we can discard our staging copy.
      await fsp.rm(stagingDir, { recursive: true, force: true });
      return;
    }
    if (err.code === 'EXDEV') {
      // staging dir is on a different filesystem/volume than the store;
      // fall back to copy + remove (still "atomic enough": we copy to a
      // sibling temp dir on the destination volume, then rename there).
      const fallbackTmp = `${finalDir}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
      await copyDir(stagingDir, fallbackTmp);
      await fsp.rename(fallbackTmp, finalDir).catch(async (e2) => {
        if (e2.code === 'ENOTEMPTY' || e2.code === 'EEXIST') {
          await fsp.rm(fallbackTmp, { recursive: true, force: true });
          return;
        }
        throw e2;
      });
      await fsp.rm(stagingDir, { recursive: true, force: true });
      return;
    }
    throw err;
  }
}

export async function copyDir(src, dest) {
  await fsp.cp(src, dest, { recursive: true, force: true, errorOnExist: false });
}

/** sha512 hash of a buffer/stream source, base64-encoded like npm's `integrity` field. */
export function sha512Integrity(buffer) {
  const hash = crypto.createHash('sha512').update(buffer).digest('base64');
  return `sha512-${hash}`;
}

export function shortHash(integrity) {
  // integrity looks like "sha512-<base64>". Use a filesystem-safe hex prefix
  // derived from the base64 payload for directory bucketing (like git's
  // object store: 2-char bucket + rest), avoiding "/" and "+" from base64.
  const payload = integrity.split('-')[1] || integrity;
  const hex = Buffer.from(payload, 'base64').toString('hex');
  return hex;
}

/**
 * Link a single file from `src` into `dest`. Tries a hard link first
 * (zero extra disk usage, instant, and — crucially — if the user or a
 * postinstall script *mutates* a file in node_modules, it will NOT affect
 * the global store because filesystems apply mutations to a *new* extent
 * only when using copy-on-write filesystems; on classic hard links a write
 * done via `open(O_TRUNC)+write` mutates shared bytes for *both* links.
 * To stay safe we make linked files read-only, see `installer/link.js`).
 * Falls back to copy if hard links are unsupported (e.g. cross-device).
 */
export async function hardLinkOrCopy(src, dest) {
  await ensureDir(path.dirname(dest));
  try {
    await fsp.link(src, dest);
    return 'link';
  } catch (err) {
    if (err.code === 'EEXIST') return 'exists';
    // EXDEV: cross-device link (store and project on different volumes/drives)
    await fsp.copyFile(src, dest);
    return 'copy';
  }
}

/**
 * Recursively hard-link a whole directory tree from src into dest,
 * mirroring structure. Directories are always real directories (you
 * cannot hard link a directory on any mainstream filesystem), only leaf
 * files are hard linked.
 */
export async function hardLinkTree(src, dest) {
  await ensureDir(dest);
  const entries = await fsp.readdir(src, { withFileTypes: true });
  let linked = 0;
  let copied = 0;
  for (const entry of entries) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      const sub = await hardLinkTree(s, d);
      linked += sub.linked;
      copied += sub.copied;
    } else if (entry.isSymbolicLink()) {
      const target = await fsp.readlink(s);
      await ensureDir(path.dirname(d));
      await fsp.symlink(target, d).catch(() => {});
    } else {
      const result = await hardLinkOrCopy(s, d);
      if (result === 'link') linked++;
      else if (result === 'copy') copied++;
    }
  }
  return { linked, copied };
}

/**
 * Create a symlink (POSIX/macOS) or junction (Windows dirs don't require
 * admin rights for junctions, unlike symlinks which need Developer Mode or
 * elevation prior to Windows 10 1703). We always request 'junction' type
 * on Windows for directory links.
 */
export async function linkDir(target, linkPath) {
  await ensureDir(path.dirname(linkPath));
  await fsp.rm(linkPath, { recursive: true, force: true });
  if (IS_WINDOWS) {
    // Junctions require an absolute path and do not support relative targets.
    await fsp.symlink(path.resolve(target), linkPath, 'junction');
  } else {
    // Relative symlinks keep the store portable if the project directory
    // (and store, if colocated) is moved together.
    const rel = path.relative(path.dirname(linkPath), target);
    await fsp.symlink(rel, linkPath, 'dir');
  }
}

export async function dirSize(dir) {
  let total = 0;
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const p = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      total += await dirSize(p);
    } else {
      const st = await fsp.stat(p).catch(() => null);
      if (st) total += st.size;
    }
  }
  return total;
}

export function humanBytes(bytes) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let n = bytes;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  const rounded = Math.round(n * 10) / 10;
  const isWhole = Number.isInteger(rounded);
  return `${isWhole ? rounded : rounded.toFixed(1)} ${units[i]}`;
}

export async function makeTreeReadOnly(dir) {
  const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const p = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      await makeTreeReadOnly(p);
      await fsp.chmod(p, 0o555).catch(() => {});
    } else {
      await fsp.chmod(p, 0o444).catch(() => {});
    }
  }
}

export function tmpDir(prefix = 'hpm-') {
  return fsp.mkdtemp(path.join(os.tmpdir(), prefix));
}
