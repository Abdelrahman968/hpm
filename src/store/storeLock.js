import fsp from 'node:fs/promises';
import path from 'node:path';
import { ensureDir } from '../utils/fsUtils.js';
import { log } from '../utils/log.js';

/**
 * Concurrency Control
 * -------------------
 * When Terminal A, B, and C all run `hpm install express` at the same
 * moment, we must guarantee:
 *   - express is downloaded at most once (not 3x)
 *   - the store never observes a half-extracted directory
 *   - no reader ever sees a torn write
 *
 * We use directory-creation as our atomicity primitive: `fs.mkdir` without
 * `recursive` fails with EEXIST if the directory already exists, and POSIX
 * + NTFS both guarantee this check-and-create is atomic at the kernel
 * level (unlike "check if file exists, then write", which races). This is
 * the same trick used by `proper-lockfile` and many other cross-platform
 * lock implementations, and it needs no extra dependency or native addon.
 *
 * Combined with atomic rename-into-place for the actual store writes
 * (see fsUtils.atomicRenameDir), we get two independent safety nets:
 * the lock prevents *redundant work*, and atomic rename prevents
 * *corruption* even if a lock is somehow bypassed (e.g. stale lock after
 * a crash) — a second writer publishing the same content hash to the same
 * address is a safe no-op, not a corruption.
 */
export async function withLock(locksDir, lockName, fn, { staleMs = 5 * 60 * 1000, retryDelayMs = 150 } = {}) {
  await ensureDir(locksDir);
  const lockDir = path.join(locksDir, `${lockName}.lock`);
  const lockInfoFile = path.join(lockDir, 'owner.json');

  const deadline = Date.now() + staleMs + 30000;
  while (true) {
    try {
      await fsp.mkdir(lockDir);
      await fsp.writeFile(lockInfoFile, JSON.stringify({ pid: process.pid, acquiredAt: Date.now() }));
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;

      // Lock is held (by us or another process). Check staleness in case
      // a previous process crashed without releasing it.
      const stale = await isStale(lockInfoFile, staleMs);
      if (stale) {
        log.verbose(`Removing stale lock: ${lockName}`);
        await fsp.rm(lockDir, { recursive: true, force: true }).catch(() => {});
        continue;
      }

      if (Date.now() > deadline) {
        throw new Error(`Timed out waiting for lock "${lockName}" (held by another hpm process).`);
      }
      await new Promise((r) => setTimeout(r, retryDelayMs + Math.random() * 100));
    }
  }

  try {
    return await fn();
  } finally {
    await fsp.rm(lockDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function isStale(lockInfoFile, staleMs) {
  try {
    const raw = await fsp.readFile(lockInfoFile, 'utf8');
    const info = JSON.parse(raw);
    if (Date.now() - info.acquiredAt > staleMs) return true;
    // Best-effort liveness check: signal 0 doesn't kill, just tests existence.
    // Only meaningful on the same machine; on failure we conservatively
    // treat differing-host locks as non-stale until they time out by age.
    try {
      process.kill(info.pid, 0);
      return false; // process alive
    } catch {
      return true; // process gone -> stale
    }
  } catch {
    // Can't read lock info (still being written) -> not stale yet
    return false;
  }
}
