import path from 'node:path';
import fsp from 'node:fs/promises';
import { pathExists } from '../utils/fsUtils.js';
import { Lockfile } from '../lockfile/lockfile.js';
import { log } from '../utils/log.js';

/**
 * Garbage collection strategy
 * -----------------------------
 * A store entry (identified by its content hash) is considered LIVE if
 * ANY known project's hpm-lock.yaml references that exact integrity
 * value. "Known projects" is the same lightweight registry `hpm why`
 * uses (recorded on every successful `hpm install`).
 *
 * This is intentionally conservative and mirrors pnpm's model rather than
 * npm's (npm doesn't share a global store at all, so it has no GC problem)
 * or Yarn PnP's (which has no per-project node_modules to mark reachable
 * from). Since our store is content-addressed and shared across the whole
 * machine, "referenced by a lockfile" is the correct liveness signal: a
 * project's lockfile is exactly the durable, checked-in statement of what
 * that project needs to be reproducible. If a project deletes a dependency
 * and reinstalls, its lockfile stops referencing that hash, and once NO
 * known project references it, it's safe to reclaim.
 *
 * We do not do reference counting incrementally (no counters to keep
 * consistent under crashes) — instead `store prune` does a full mark-and-
 * sweep each time it runs, which is simpler to reason about and cheap
 * enough to run on demand (it's just reading YAML files, no network).
 */
export async function pruneStore(store, config) {
  const knownProjectsPath = path.join(config.storeDir(), '..', 'known-projects.json');
  let knownProjects = [];
  if (await pathExists(knownProjectsPath)) {
    try {
      knownProjects = JSON.parse(await fsp.readFile(knownProjectsPath, 'utf8'));
    } catch {
      knownProjects = [];
    }
  }

  const liveIntegrities = new Set();
  const stillAlive = [];
  for (const projectPath of knownProjects) {
    if (!(await pathExists(projectPath))) continue;
    stillAlive.push(projectPath);
    const lf = await Lockfile.load(projectPath).catch(() => null);
    if (!lf) continue;
    for (const pkg of Object.values(lf.packages)) {
      if (pkg.integrity) liveIntegrities.add(pkg.integrity);
    }
  }

  const allEntries = await store.listAllEntries();
  const toRemove = allEntries.filter((e) => !liveIntegrities.has(e.meta.integrity));

  let freedBytes = 0;
  for (const entry of toRemove) {
    const { dirSize } = await import('../utils/fsUtils.js');
    freedBytes += await dirSize(entry.dir);
    await store.removeEntry(entry.meta.integrity);
  }

  return {
    totalEntries: allEntries.length,
    removedEntries: toRemove.length,
    remainingEntries: allEntries.length - toRemove.length,
    freedBytes,
    scannedProjects: stillAlive.length,
  };
}
