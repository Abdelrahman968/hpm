import path from 'node:path';
import fsp from 'node:fs/promises';
import { pathExists } from '../utils/fsUtils.js';
import { log } from '../utils/log.js';
import { confirm, closePrompt } from '../utils/prompt.js';
import { runInstall } from './_installCore.js';
import { handleInstallError } from './install.js';

/**
 * A common real-world need that none of the individual commands cover
 * well: "something's weird, wipe node_modules and start over." Removing
 * only node_modules (not the global store) is safe and fast, since the
 * store is untouched — a fresh install after `clean` still benefits from
 * every deduplication guarantee, it just rebuilds the local virtual-store
 * symlinks/hard-links.
 */
export async function cmdClean(projectRoot, { yes = false, reinstall = true } = {}) {
  const nodeModulesPath = path.join(projectRoot, 'node_modules');
  const lockfilePath = path.join(projectRoot, 'hpm-lock.yaml');

  const hasNodeModules = await pathExists(nodeModulesPath);
  const hasLockfile = await pathExists(lockfilePath);

  if (!hasNodeModules && !hasLockfile) {
    log.warn('Nothing to clean — no node_modules or hpm-lock.yaml here.');
    return;
  }

  if (!yes) {
    log.step(`This will delete:${hasNodeModules ? '\n  - node_modules/' : ''}${hasLockfile ? '\n  - hpm-lock.yaml' : ''}`);
    const proceed = await confirm('Continue?', false);
    await closePrompt();
    if (!proceed) {
      log.warn('Aborted — nothing was deleted.');
      return;
    }
  }

  if (hasNodeModules) {
    await fsp.rm(nodeModulesPath, { recursive: true, force: true });
    log.success('Removed node_modules/');
  }
  if (hasLockfile) {
    await fsp.rm(lockfilePath, { force: true });
    log.success('Removed hpm-lock.yaml');
  }

  if (!reinstall) return;

  log.step('Reinstalling from package.json (global store is untouched, so this is fast)...');
  try {
    await runInstall({ projectRoot, useLockfile: false });
  } catch (err) {
    handleInstallError(err);
    process.exitCode = 1;
  }
}
