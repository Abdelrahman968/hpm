import { runInstall } from './_installCore.js';
import { handleInstallError } from './install.js';
import { log } from '../utils/log.js';

export async function cmdUpdate(projectRoot, opts = {}) {
  try {
    log.step('Re-resolving dependency ranges against the registry (ignoring pinned lockfile versions)...');
    const result = await runInstall({ projectRoot, useLockfile: false, preferOffline: false, ...opts });
    log.success('Dependency ranges updated to their newest satisfying versions.');
  } catch (err) {
    handleInstallError(err);
    process.exitCode = 1;
  }
}
