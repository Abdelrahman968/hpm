import path from 'node:path';
import fsp from 'node:fs/promises';
import { Lockfile } from '../lockfile/lockfile.js';
import { loadConfig } from '../config/config.js';
import { Store } from '../store/store.js';
import { pathExists } from '../utils/fsUtils.js';
import { log } from '../utils/log.js';
import chalk from 'chalk';

/**
 * Reads the actual license field out of each resolved package's own
 * package.json in the global store (not registry metadata, which can
 * lag or omit it for older publishes) — this is what actually ships in
 * node_modules and is what a license audit tool would see.
 */
export async function cmdLicenses(projectRoot, { json = false } = {}) {
  const lockfile = await Lockfile.load(projectRoot);
  if (!lockfile) {
    log.warn('No hpm-lock.yaml found — run `hpm install` first.');
    return;
  }
  const config = await loadConfig();
  const store = new Store({ storeDir: config.storeDir(), locksDir: config.locksDir() });

  const byLicense = new Map();
  const unknown = [];

  for (const [key, pkg] of Object.entries(lockfile.packages)) {
    let license = 'UNKNOWN';
    if (pkg.source === 'registry' && pkg.integrity) {
      const contentDir = store.packageContentDir(pkg.integrity);
      const pkgJsonPath = path.join(contentDir, 'package.json');
      if (await pathExists(pkgJsonPath)) {
        try {
          const pkgJson = JSON.parse(await fsp.readFile(pkgJsonPath, 'utf8'));
          license = normalizeLicense(pkgJson.license || pkgJson.licenses);
        } catch {
          license = 'UNKNOWN';
        }
      }
    }
    if (license === 'UNKNOWN') unknown.push(key);
    if (!byLicense.has(license)) byLicense.set(license, []);
    byLicense.get(license).push(key);
  }

  if (json) {
    const out = Object.fromEntries(byLicense);
    log.raw(JSON.stringify(out, null, 2));
    return out;
  }

  const sorted = [...byLicense.entries()].sort((a, b) => b[1].length - a[1].length);
  log.raw(chalk.bold(`Licenses across ${Object.keys(lockfile.packages).length} resolved package(s):\n`));
  for (const [license, keys] of sorted) {
    const color = license === 'UNKNOWN' ? chalk.yellow : chalk.green;
    log.raw(`${color(license.padEnd(14))} ${chalk.gray(`(${keys.length})`)}  ${keys.slice(0, 4).join(', ')}${keys.length > 4 ? ', …' : ''}`);
  }
  if (unknown.length) {
    log.raw('');
    log.warn(`${unknown.length} package(s) have no discoverable license field — worth checking manually before distributing.`);
  }
  return Object.fromEntries(byLicense);
}

function normalizeLicense(license) {
  if (!license) return 'UNKNOWN';
  if (typeof license === 'string') return license;
  if (Array.isArray(license)) return license.map((l) => l.type || l).join(' OR ');
  if (license.type) return license.type;
  return 'UNKNOWN';
}
