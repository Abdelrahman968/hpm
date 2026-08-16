import path from 'node:path';
import fsp from 'node:fs/promises';
import { readManifest } from '../utils/manifest.js';
import { Lockfile } from '../lockfile/lockfile.js';
import { loadConfig } from '../config/config.js';
import { Store } from '../store/store.js';
import { pathExists } from '../utils/fsUtils.js';
import { log } from '../utils/log.js';
import chalk from 'chalk';

export async function cmdWhy(projectRoot, pkgName) {
  if (!pkgName) {
    log.error('Usage: hpm why <package>');
    process.exitCode = 1;
    return;
  }
  const manifest = await readManifest(projectRoot);
  const lockfile = await Lockfile.load(projectRoot);
  if (!lockfile) {
    log.warn('No hpm-lock.yaml found — run `hpm install` first.');
    return;
  }

  const matches = Object.entries(lockfile.packages).filter(([key, pkg]) => pkg.name === pkgName);
  if (matches.length === 0) {
    log.warn(`"${pkgName}" is not in the resolved dependency graph.`);
    return;
  }

  const config = await loadConfig();
  const store = new Store({ storeDir: config.storeDir(), locksDir: config.locksDir() });

  for (const [key, pkg] of matches) {
    log.raw(chalk.bold(`\n${key}`));

    const isDirect =
      lockfile.root.dependencies[pkgName] === key || lockfile.root.devDependencies[pkgName] === key;
    if (isDirect) {
      log.raw(chalk.gray('Direct dependency of:'));
      log.raw(`  ${manifest.name || path.basename(projectRoot)}`);
    }

    const requiredBy = Object.entries(lockfile.packages)
      .filter(([, p]) => Object.values(p.dependencies || {}).includes(key) || Object.values(p.optionalDependencies || {}).includes(key))
      .map(([k]) => k);
    if (requiredBy.length) {
      log.raw(chalk.gray('Required by:'));
      for (const r of requiredBy) log.raw(`  ${r}`);
    }

    if (pkg.integrity && (await store.has(pkg.integrity))) {
      log.raw(chalk.gray('Installed from:'));
      log.raw('  Global Store (deduplicated — not re-downloaded)');
      log.raw(chalk.gray('Store path:'));
      log.raw(`  ${store.packageContentDir(pkg.integrity)}`);

      const shared = await findOtherProjectsUsingStoreEntry(pkg.integrity, config, projectRoot);
      log.raw(chalk.gray('Shared with (other known projects on this machine):'));
      if (shared.length) {
        for (const s of shared) log.raw(`  ${s}`);
      } else {
        log.raw('  (none tracked yet — hpm records this the next time you run `hpm install` in another project)');
      }
    } else {
      log.raw(chalk.yellow('Not currently present in the global store — run `hpm install`.'));
    }
  }
}

/**
 * We don't maintain a central "which projects reference this hash" DB in
 * the MVP (that's part of the Phase-3 garbage collector's reverse index —
 * see docs/ROADMAP.md). As a lightweight approximation for `why`, we scan
 * a small registry of recently-installed project paths that `hpm install`
 * appends to on every run.
 */
async function findOtherProjectsUsingStoreEntry(integrity, config, currentProjectRoot) {
  const registryPath = path.join(config.storeDir(), '..', 'known-projects.json');
  if (!(await pathExists(registryPath))) return [];
  const known = JSON.parse(await fsp.readFile(registryPath, 'utf8').catch(() => '[]'));
  const results = [];
  for (const projectPath of known) {
    if (projectPath === currentProjectRoot) continue;
    const lf = await Lockfile.load(projectPath).catch(() => null);
    if (!lf) continue;
    const uses = Object.values(lf.packages).some((p) => p.integrity === integrity);
    if (uses) results.push(projectPath);
  }
  return results;
}
