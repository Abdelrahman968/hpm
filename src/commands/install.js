import { runInstall } from './_installCore.js';
import { log, printFriendlyError } from '../utils/log.js';
import { OfflineError, PackageNotFoundError, RegistryUnreachableError } from '../registry/registryClient.js';
import { OfflinePackageMissingError } from '../store/store.js';
import { InstallError } from '../installer/installer.js';

export async function cmdInstall(projectRoot, opts = {}) {
  try {
    const result = await runInstall({
      projectRoot,
      offline: opts.offline,
      preferOffline: opts.preferOffline,
      ignoreScripts: opts.ignoreScripts,
      useLockfile: opts.force ? false : true,
    });
    return result;
  } catch (err) {
    handleInstallError(err);
    process.exitCode = 1;
  }
}

export function handleInstallError(err) {
  const cause = err instanceof InstallError ? err.cause : err;

  if (cause instanceof OfflinePackageMissingError) {
    printFriendlyError({
      title: `Offline install failed: "${cause.name_}@${cause.version}" not found on this machine`,
      reason: 'This exact version has never been downloaded here before, so there is nothing in the local store to reuse.',
      causes: ['First time installing this package/version', 'The local store (~/.hpm/store) was cleared or pruned since it was last used'],
      suggestions: [
        'hpm install                 (without --offline, to download it once)',
        'hpm install --prefer-offline (uses the store when possible, network only for what is missing)',
        `hpm why ${cause.name_}       (check if a different version is already available)`,
      ],
    });
    return;
  }
  if (cause instanceof OfflineError) {
    printFriendlyError({
      title: `Cannot resolve "${cause.pkgName}" while offline`,
      reason: 'No cached registry metadata exists for this package.',
      causes: ['This package has never been resolved on this machine before.'],
      suggestions: ['hpm install (without --offline, to populate the cache once)', 'hpm doctor'],
    });
    return;
  }
  if (cause instanceof PackageNotFoundError) {
    printFriendlyError({
      title: `Package not found: ${cause.pkgName}`,
      reason: 'The registry returned a 404 for this package name.',
      causes: ['Typo in the package name', 'Private/scoped package requiring authentication', 'Package was unpublished'],
      suggestions: [`hpm info ${cause.pkgName}`, 'hpm config get registry'],
    });
    return;
  }
  if (cause instanceof RegistryUnreachableError) {
    printFriendlyError({
      title: `Failed to install ${cause.pkgName}`,
      reason: 'The package tarball or metadata could not be downloaded.',
      causes: ['Internet connection', 'Registry unavailable', 'Invalid registry configuration'],
      suggestions: ['hpm doctor', 'hpm install --prefer-offline'],
    });
    return;
  }
  printFriendlyError({
    title: 'Install failed',
    reason: cause.message,
    suggestions: ['hpm doctor', 'hpm install --verbose'],
  });
  if (process.env.HPM_DEBUG) console.error(cause.stack);
}
