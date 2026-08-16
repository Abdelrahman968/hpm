import { log } from '../utils/log.js';

/**
 * Downloads/extracts every resolved node into the global store, in
 * parallel up to `concurrency`, but skips anything already present.
 * This is where the "second project needs zero downloads" guarantee is
 * observable: `store.ensurePackage` returns `fromCache: true` for every
 * node whose content hash is already on disk, and we never call
 * `downloadTarball` for those.
 *
 * `git`-sourced nodes are included too: when resolution happened fresh
 * (via GitResolver.resolve during Resolver walk), their content is
 * already in the CAS by the time we get here, so this is a fast
 * store.has() confirmation. When loaded purely from a lockfile (no fresh
 * resolution), and the store no longer has that content (e.g. pruned),
 * this re-clones the exact pinned commit via GitResolver.ensureFromLockfile.
 */
export async function materializeStore({ nodes, store, registryClient, gitResolver, offline, preferOffline, concurrency = 16, onProgress }) {
  const entries = [...nodes.entries()].filter(([, node]) => node.source === 'registry' || node.source === 'git');
  const results = new Map();
  let downloaded = 0;
  let reused = 0;
  let inFlight = 0;
  let index = 0;
  let completed = 0;

  await new Promise((resolve, reject) => {
    let settled = false;
    const next = () => {
      if (settled) return;
      if (index >= entries.length && inFlight === 0) {
        settled = true;
        resolve();
        return;
      }
      while (inFlight < concurrency && index < entries.length) {
        const [key, node] = entries[index++];
        inFlight++;
        const work =
          node.source === 'git'
            ? materializeGitNode({ node, store, gitResolver, offline })
            : store.ensurePackage({
                name: node.name,
                version: node.version,
                tarballUrl: node.resolved,
                expectedIntegrity: node.integrity,
                registryClient,
                offline,
                preferOffline,
              });
        work
          .then((result) => {
            results.set(key, result);
            if (result.fromCache) reused++;
            else downloaded++;
            inFlight--;
            completed++;
            onProgress?.({ key, node, result, completed, total: entries.length });
            next();
          })
          .catch((err) => {
            settled = true;
            reject(new InstallError(key, err));
          });
      }
    };
    next();
  });

  return { results, downloaded, reused, total: entries.length };
}

async function materializeGitNode({ node, store, gitResolver, offline }) {
  if (node.integrity && (await store.has(node.integrity))) {
    return { integrity: node.integrity, contentDir: store.packageContentDir(node.integrity), fromCache: true };
  }
  if (offline) {
    throw new Error(`Git dependency "${node.name}" (${node.resolved}) is not in the local store and --offline was specified.`);
  }
  if (!gitResolver) {
    throw new Error(`Git dependency "${node.name}" needs re-cloning but no git resolver was configured for this install.`);
  }
  const result = await gitResolver.ensureFromLockfile({ name: node.name, resolved: node.resolved });
  return { integrity: result.integrity, contentDir: result.contentDir, fromCache: false };
}

export class InstallError extends Error {
  constructor(pkgKey, cause) {
    super(`Failed to install ${pkgKey}: ${cause.message}`);
    this.pkgKey = pkgKey;
    this.cause = cause;
  }
}

/**
 * Git dependencies re-cloned from a lockfile (see materializeGitNode)
 * can legitimately produce a NEW integrity hash even for the exact same
 * commit, because the tarball we build from a fresh checkout isn't
 * guaranteed byte-identical to the one built the first time (file
 * ordering/mtimes). If we didn't update the node's `integrity` field
 * here, the linker would go looking for the OLD (no-longer-existing)
 * address and silently skip linking that package. This keeps the
 * in-memory graph consistent with whatever the store actually
 * materialized, for every node the installer touched.
 */
export function reconcileGitIntegrities(nodes, results) {
  for (const [key, result] of results.entries()) {
    const node = nodes.get(key);
    if (node && node.source === 'git' && result.integrity !== node.integrity) {
      log.verbose(`git dependency ${key} re-resolved to a new content address (${result.integrity.slice(0, 24)}...)`);
      node.integrity = result.integrity;
    }
  }
}
