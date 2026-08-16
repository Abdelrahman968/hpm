import path from 'node:path';
import fsp from 'node:fs/promises';
import { ensureDir, pathExists, linkDir, hardLinkTree, IS_WINDOWS } from '../utils/fsUtils.js';
import { log } from '../utils/log.js';

/**
 * Linker — the "isolated node_modules" (pnpm-style virtual store) strategy
 * ==========================================================================
 *
 * Why not flat/hoisted node_modules (classic npm <=v2, and npm v3+'s
 * best-effort hoisting)?
 *   Hoisting silently exposes "phantom dependencies" — code can
 *   `require('lodash')` even if lodash is only a transitive dependency of
 *   something else, purely because hoisting happened to place it at the
 *   top level. This works until a hoisting decision changes (a sibling
 *   package bumps its own version of lodash) and previously-working code
 *   breaks with no corresponding change in *your* package.json. It is
 *   also fundamentally what makes multi-version dedup hard: only ONE
 *   version can occupy `node_modules/lodash`.
 *
 * Our strategy (matching pnpm's core idea):
 *   1. Every resolved node gets a "virtual store directory":
 *        node_modules/.hpm/<encoded-name>@<version>/node_modules/<name>
 *      which is a symlink (junction on Windows) directly to the package's
 *      content in the global CAS.
 *   2. Inside that SAME node_modules/.hpm/<name>@<version>/node_modules/
 *      directory, we ALSO add a symlink for each of that package's own
 *      dependencies, pointing at THEIR virtual store node_modules/<dep>
 *      entry (not directly at the CAS). This nests correctly and means
 *      package P can `require()` exactly what's declared in its
 *      dependencies — nothing more, nothing less. That's what makes this
 *      "isolated" rather than hoisted: Node's own module resolution
 *      algorithm (walk up node_modules directories) does all the work; we
 *      just shape the directories so that walk only ever finds legitimate
 *      dependencies.
 *   3. The actual project's node_modules/<name> gets a symlink only for
 *      the package's DIRECT dependencies, into their virtual store entry.
 *
 * This means multiple versions of the same package coexist trivially:
 * `debug@2.6.9` and `debug@4.3.4` each get their own
 * `node_modules/.hpm/debug@2.6.9/...` and `node_modules/.hpm/debug@4.3.4/...`
 * directories, and whichever dependent needed which version links to the
 * correct one. No collision is possible because the virtual store key
 * includes the version.
 *
 * File-level strategy inside each package's content directory: we do NOT
 * copy files into the virtual store — we link the ENTIRE package directory
 * (a single symlink/junction to the CAS `package/` dir). This is safe
 * because the CAS entry is treated as immutable/read-only content: any
 * script that needs to mutate a package's own files (rare, but some
 * postinstall scripts do) would mutate the *shared* CAS copy, so we make
 * every published CAS entry read-only (see store.js) to fail loudly rather
 * than silently corrupt shared state, and document this as a known
 * limitation vs. pnpm (which hard-links at the *file* level into a
 * package-private directory, permitting per-file mutation without
 * affecting the CAS). See docs/ARCHITECTURE.md for the tradeoff writeup.
 */

export function encodeVirtualDirName(name, version) {
  // "@scope/name" -> "@scope+name" (matches pnpm's encoding), since "/"
  // cannot appear in a single path segment.
  return `${name.replace('/', '+')}@${version}`;
}

export class Linker {
  constructor({ store }) {
    this.store = store;
  }

  /**
   * @param projectRoot absolute path to the project (has package.json)
   * @param directEdges { name: resolvedKey } for direct deps (incl. dev)
   * @param nodes Map<resolvedKey, ResolvedNode>
   */
  async link({ projectRoot, directEdges, nodes }) {
    const nodeModules = path.join(projectRoot, 'node_modules');
    const virtualRoot = path.join(nodeModules, '.hpm');
    await this.buildVirtualStore({ virtualStoreDir: virtualRoot, nodes });
    const { linkedCount } = await this.linkDirect({ nodeModulesDir: nodeModules, virtualStoreDir: virtualRoot, directEdges, nodes });
    return { linkedCount, nodeModules };
  }

  /**
   * Build (or reuse) the shared virtual store at `virtualStoreDir`. Safe
   * to call once for a whole monorepo: every resolved node across every
   * workspace member is deduplicated into the SAME `.hpm/` directory, so
   * two members depending on the same external package share one set of
   * hard links regardless of which member's node_modules you look from.
   */
  async buildVirtualStore({ virtualStoreDir, nodes }) {
    await ensureDir(virtualStoreDir);
    const built = new Set();
    for (const [key, node] of nodes.entries()) {
      await this._buildVirtualNode(key, node, nodes, virtualStoreDir, built);
    }
    return { builtCount: built.size };
  }

  /**
   * Link one project/workspace-member's DIRECT dependencies (and their
   * bins) from an already-built virtual store into that project's own
   * node_modules/. Call this once per workspace member (all pointing at
   * the same shared `virtualStoreDir`), or once for a standalone project.
   */
  async linkDirect({ nodeModulesDir, virtualStoreDir, directEdges, nodes }) {
    await ensureDir(nodeModulesDir);
    let linkedCount = 0;
    for (const [name, key] of Object.entries(directEdges)) {
      const node = nodes.get(key);
      if (!node) continue;
      const target = this._virtualPkgDir(virtualStoreDir, node.name, node.version);
      const dest = path.join(nodeModulesDir, ...name.split('/'));
      if (await pathExists(target)) {
        await linkDir(target, dest);
        linkedCount++;
      }
    }
    await this._linkBins({ nodeModules: nodeModulesDir, directEdges, nodes, virtualRoot: virtualStoreDir });
    return { linkedCount };
  }

  _virtualDir(virtualRoot, name, version) {
    return path.join(virtualRoot, encodeVirtualDirName(name, version));
  }
  _virtualPkgDir(virtualRoot, name, version) {
    return path.join(this._virtualDir(virtualRoot, name, version), 'node_modules', name);
  }

  async _buildVirtualNode(key, node, nodes, virtualRoot, built) {
    if (built.has(key)) return;
    built.add(key);

    const vDir = this._virtualDir(virtualRoot, node.name, node.version);
    const vNodeModules = path.join(vDir, 'node_modules');
    await ensureDir(vNodeModules);

    // link the package's own content from the CAS, a workspace sibling,
    // or a file:/link: source
    const selfLink = path.join(vNodeModules, ...node.name.split('/'));
    let contentDir;
    if (node.source === 'registry' || node.source === 'git') {
      contentDir = this.store.packageContentDir(node.integrity);
    } else if (node.source === 'workspace') {
      contentDir = node.resolved; // the sibling member's live directory
    } else if (node.source === 'file' || node.source === 'link') {
      contentDir = node.resolved.replace(/^(file:|link:)/, '');
    }
    if (contentDir && (await pathExists(contentDir))) {
      if (node.source === 'registry' || node.source === 'git') {
        // IMPORTANT: hard-link the files (not a symlink to the CAS dir).
        // Node's CommonJS loader calls fs.realpath() on every resolved
        // module file unless --preserve-symlinks is passed. If we
        // symlinked the whole package directory straight into the virtual
        // store, realpath() would collapse that symlink and "escape" into
        // the raw store path — which has no sibling node_modules — and
        // `require('body-parser')` from inside express would fail with
        // MODULE_NOT_FOUND even though body-parser IS a correctly linked
        // sibling in the virtual store. Hard links are indistinguishable
        // from regular files (same inode, but the *path* stays put), so
        // realpath() resolves to a path still inside
        // node_modules/.hpm/express@5.1.0/node_modules/express/, keeping
        // the sibling node_modules/ (populated with this node's own
        // dependency symlinks, built below) reachable. This costs zero
        // extra disk — hard links reference the same inode as the CAS
        // copy — and is exactly why pnpm uses hard links here rather than
        // symlinks.
        await ensureDir(path.dirname(selfLink));
        await fsp.rm(selfLink, { recursive: true, force: true });
        await hardLinkTree(contentDir, selfLink);
      } else {
        // file:/link: sources: symlink so local development changes are
        // picked up live, matching npm's `file:`/`link:` behavior. These
        // are leaf packages the user controls directly (no virtual-store
        // dependents rely on being "inside" them for further nesting in
        // the same way), so the realpath-escape concern doesn't bite here
        // as long as the linked package itself has a normal node_modules.
        await linkDir(contentDir, selfLink);
      }
    } else {
      log.warn(`Missing store content for ${key}, skipping link (run "hpm install" again).`);
      return;
    }

    // recursively ensure dependency nodes are built, then link them inside
    // THIS node's node_modules (isolation)
    const allDeps = { ...node.dependencies, ...node.optionalDependencies };
    for (const [depName, depKey] of Object.entries(allDeps)) {
      const depNode = nodes.get(depKey);
      if (!depNode) continue;
      await this._buildVirtualNode(depKey, depNode, nodes, virtualRoot, built);
      const depTarget = this._virtualPkgDir(virtualRoot, depNode.name, depNode.version);
      const depDest = path.join(vNodeModules, ...depName.split('/'));
      if (depName !== node.name && (await pathExists(depTarget))) {
        await linkDir(depTarget, depDest);
      }
    }
  }

  async _linkBins({ nodeModules, directEdges, nodes, virtualRoot }) {
    const binDir = path.join(nodeModules, '.bin');
    await ensureDir(binDir);
    for (const [name, key] of Object.entries(directEdges)) {
      const node = nodes.get(key);
      if (!node?.bin) continue;
      const pkgDir = this._virtualPkgDir(virtualRoot, node.name, node.version);
      const binField = typeof node.bin === 'string' ? { [node.name.split('/').pop()]: node.bin } : node.bin;
      for (const [binName, relPath] of Object.entries(binField)) {
        const target = path.join(pkgDir, relPath);
        await createBinShim(binDir, binName, target);
      }
    }
  }
}

async function createBinShim(binDir, binName, targetScript) {
  if (IS_WINDOWS) {
    // .cmd shim so `hpm run` / direct shell invocation both work on Windows,
    // which does not reliably allow unprivileged symlink creation.
    const cmdPath = path.join(binDir, `${binName}.cmd`);
    const rel = path.relative(binDir, targetScript).replace(/\//g, '\\');
    const content = `@ECHO off\r\nnode "%~dp0\\${rel}" %*\r\n`;
    await fsp.writeFile(cmdPath, content);
  } else {
    const shimPath = path.join(binDir, binName);
    await fsp.rm(shimPath, { force: true });
    const rel = path.relative(binDir, targetScript);
    await fsp.symlink(rel, shimPath).catch(() => {});
    await fsp.chmod(shimPath, 0o755).catch(() => {});
  }
}
