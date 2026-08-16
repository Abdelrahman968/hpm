import { loadConfig } from '../config/config.js';
import { RegistryClient, PackageNotFoundError } from '../registry/registryClient.js';
import { log, printFriendlyError } from '../utils/log.js';
import chalk from 'chalk';

/**
 * `hpm view <pkg> [field]` (aliased as `hpm info <pkg>` for the
 * no-field/summary case) — mirrors `npm view`'s two modes:
 *   - no field: a human-readable summary
 *   - a dot-path field (e.g. `dependencies.express`, `versions`,
 *     `dist.tarball`): prints just that value, which is what scripts
 *     piping into `jq`/shell tooling actually want.
 */
export async function cmdInfo(pkgName, field) {
  if (!pkgName) {
    log.error('Usage: hpm view <package> [field]');
    process.exitCode = 1;
    return;
  }
  const config = await loadConfig();
  const registryClient = new RegistryClient({ registryUrl: config.registry(), cacheDir: config.cacheDir() });
  try {
    const metadata = await registryClient.getPackageMetadata(pkgName);
    const latest = metadata['dist-tags']?.latest;
    const latestMeta = metadata.versions?.[latest] || {};

    if (field) {
      const value = resolveField({ ...metadata, ...latestMeta }, field);
      if (value === undefined) {
        log.warn(`Field "${field}" not found on ${pkgName}@${latest}.`);
        process.exitCode = 1;
        return;
      }
      log.raw(typeof value === 'string' ? value : JSON.stringify(value, null, 2));
      return value;
    }

    log.raw(chalk.bold(`${metadata.name}@${latest}`));
    if (latestMeta.description) log.raw(latestMeta.description);
    log.raw('');
    log.raw(`${chalk.gray('Versions:')} ${Object.keys(metadata.versions || {}).length}`);
    log.raw(`${chalk.gray('Latest:')}   ${latest}`);
    if (latestMeta.license) log.raw(`${chalk.gray('License:')}  ${latestMeta.license}`);
    if (latestMeta.homepage) log.raw(`${chalk.gray('Homepage:')} ${latestMeta.homepage}`);
    const deps = Object.keys(latestMeta.dependencies || {});
    if (deps.length) log.raw(`${chalk.gray('Dependencies:')} ${deps.join(', ')}`);
    log.raw(`${chalk.gray('dist-tags:')} ${Object.entries(metadata['dist-tags'] || {}).map(([t, v]) => `${t}: ${v}`).join(', ')}`);
    log.raw('');
    log.dim(`hpm view ${pkgName} <field>   e.g. version, license, dependencies, dist.tarball`);
  } catch (err) {
    if (err instanceof PackageNotFoundError) {
      printFriendlyError({ title: `Package not found: ${pkgName}` });
    } else {
      printFriendlyError({ title: `Failed to fetch info for ${pkgName}`, reason: err.message });
    }
    process.exitCode = 1;
  }
}

function resolveField(obj, dotPath) {
  return dotPath.split('.').reduce((acc, key) => (acc == null ? undefined : acc[key]), obj);
}
