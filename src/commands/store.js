import path from 'node:path';
import fsp from 'node:fs/promises';
import { loadConfig } from '../config/config.js';
import { Store } from '../store/store.js';
import { pruneStore } from '../store/gc.js';
import { humanBytes, pathExists, dirSize } from '../utils/fsUtils.js';
import { log } from '../utils/log.js';
import chalk from 'chalk';

export async function cmdStorePath() {
  const config = await loadConfig();
  log.raw(config.storeDir());
}

export async function cmdStoreStatus() {
  const config = await loadConfig();
  const store = new Store({ storeDir: config.storeDir(), locksDir: config.locksDir() });
  await store.init();
  const { packages, physicalSize } = await store.usage();
  const cacheSize = (await pathExists(config.cacheDir())) ? await dirSize(config.cacheDir()) : 0;

  log.raw(chalk.bold('Global Store'));
  log.raw(`  Location:      ${config.storeDir()}`);
  log.raw(`  Packages:      ${packages}`);
  log.raw(`  Physical size: ${humanBytes(physicalSize)}`);
  log.raw(`  Metadata cache: ${humanBytes(cacheSize)} (${config.cacheDir()})`);
}

export async function cmdStoreUsage() {
  const config = await loadConfig();
  const store = new Store({ storeDir: config.storeDir(), locksDir: config.locksDir() });
  await store.init();

  const entries = await store.listAllEntries();
  const packages = entries.length;
  let physicalSize = 0;
  for (const e of entries) physicalSize += await dirSize(e.dir);

  // "Shared size" = what disk usage WOULD have been if every project that
  // references a package got its own physical copy (the npm/no-store
  // model). We approximate this using the known-projects registry:
  // shared size = sum over projects of (their dependency count * that
  // package's physical size), i.e. physicalSize * average reference count.
  const knownProjectsPath = path.join(config.storeDir(), '..', 'known-projects.json');
  let refCount = 0;
  let projectCount = 0;
  if (await pathExists(knownProjectsPath)) {
    const { Lockfile } = await import('../lockfile/lockfile.js');
    const known = JSON.parse(await fsp.readFile(knownProjectsPath, 'utf8').catch(() => '[]'));
    for (const projectPath of known) {
      if (!(await pathExists(projectPath))) continue;
      const lf = await Lockfile.load(projectPath).catch(() => null);
      if (!lf) continue;
      projectCount++;
      refCount += Object.keys(lf.packages).length;
    }
  }

  const avgRefsPerPackage = packages > 0 ? refCount / packages : 0;
  const wouldBeSize = Math.round(physicalSize * Math.max(avgRefsPerPackage, 1));
  const saved = Math.max(wouldBeSize - physicalSize, 0);

  log.raw(chalk.bold('Global Store\n'));
  log.raw(`Packages:        ${packages}`);
  log.raw(`Projects using store: ${projectCount}`);
  log.raw(`Physical Size:   ${humanBytes(physicalSize)}  ${chalk.gray('(actually on disk, once per unique package)')}`);
  log.raw(`Without Dedup:   ${humanBytes(wouldBeSize)}  ${chalk.gray('(estimated, one copy per project reference)')}`);
  log.raw(`Saved:           ${chalk.green(humanBytes(saved))}`);
}

export async function cmdStorePrune() {
  const config = await loadConfig();
  const store = new Store({ storeDir: config.storeDir(), locksDir: config.locksDir() });
  await store.init();
  log.step('Scanning known projects for live references...');
  const result = await pruneStore(store, config);
  log.success(
    `Removed ${result.removedEntries} unreferenced package(s), freed ${humanBytes(result.freedBytes)}. ${result.remainingEntries} package(s) remain (referenced by ${result.scannedProjects} project(s)).`
  );
}

export async function cmdCacheClean() {
  const config = await loadConfig();
  await fsp.rm(config.cacheDir(), { recursive: true, force: true });
  log.success(`Cleared metadata cache at ${config.cacheDir()}`);
}
