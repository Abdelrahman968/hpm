import { readManifest } from '../utils/manifest.js';
import { Lockfile } from '../lockfile/lockfile.js';
import { loadConfig } from '../config/config.js';
import { RegistryClient } from '../registry/registryClient.js';
import { maxSatisfying } from '../resolver/semverEngine.js';
import { log } from '../utils/log.js';
import chalk from 'chalk';

export async function cmdOutdated(projectRoot) {
  const manifest = await readManifest(projectRoot);
  const lockfile = await Lockfile.load(projectRoot);
  const config = await loadConfig();
  const registryClient = new RegistryClient({ registryUrl: config.registry(), cacheDir: config.cacheDir() });

  const allDeps = {
    ...(manifest.dependencies || {}),
    ...(manifest.devDependencies || {}),
  };

  const rows = [];
  for (const [name, range] of Object.entries(allDeps)) {
    const key = lockfile?.root.dependencies[name] || lockfile?.root.devDependencies[name];
    const current = key ? lockfile.packages[key]?.version : undefined;
    let metadata;
    try {
      metadata = await registryClient.getPackageMetadata(name, { preferOffline: false });
    } catch {
      continue;
    }
    const versions = Object.keys(metadata.versions || {});
    const latest = metadata['dist-tags']?.latest;
    const wanted = maxSatisfying(versions, range);
    if (current && latest && current !== latest) {
      rows.push({ name, current, wanted, latest, range });
    }
  }

  if (rows.length === 0) {
    log.success('All dependencies are up to date.');
    return rows;
  }

  const nameW = Math.max(7, ...rows.map((r) => r.name.length));
  log.raw(
    chalk.bold(
      `${'Package'.padEnd(nameW)}  ${'Current'.padEnd(10)}  ${'Wanted'.padEnd(10)}  ${'Latest'.padEnd(10)}  Range`
    )
  );
  for (const r of rows) {
    const latestColor = r.wanted === r.latest ? chalk.yellow : chalk.red;
    log.raw(
      `${r.name.padEnd(nameW)}  ${String(r.current).padEnd(10)}  ${chalk.green(String(r.wanted).padEnd(10))}  ${latestColor(
        String(r.latest).padEnd(10)
      )}  ${r.range}`
    );
  }
  return rows;
}
