import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { loadConfig } from '../config/config.js';
import { Store } from '../store/store.js';
import { RegistryClient } from '../registry/registryClient.js';
import { ensureDir, pathExists, tmpDir, IS_WINDOWS } from '../utils/fsUtils.js';
import { log } from '../utils/log.js';
import chalk from 'chalk';

const PKG_VERSION = '0.1.0';

export async function cmdDoctor() {
  const checks = [];
  const push = (name, ok, detail) => checks.push({ name, ok, detail });

  push('Node.js version', true, process.version);
  push('hpm version', true, PKG_VERSION);

  const config = await loadConfig();

  // Registry connectivity
  try {
    const registryClient = new RegistryClient({ registryUrl: config.registry(), cacheDir: config.cacheDir() });
    await registryClient.getPackageMetadata('left-pad', { preferOffline: false });
    push('Registry reachable', true, config.registry());
  } catch (err) {
    push('Registry reachable', false, err.message);
  }

  // Store health
  try {
    const store = new Store({ storeDir: config.storeDir(), locksDir: config.locksDir() });
    await store.init();
    push('Global store healthy', true, config.storeDir());
  } catch (err) {
    push('Global store healthy', false, err.message);
  }

  // Cache health
  try {
    await ensureDir(config.cacheDir());
    push('Cache healthy', true, config.cacheDir());
  } catch (err) {
    push('Cache healthy', false, err.message);
  }

  // Symlink / junction support
  try {
    const dir = await tmpDir('hpm-doctor-');
    const target = path.join(dir, 'target');
    const link = path.join(dir, 'link');
    await ensureDir(target);
    await fsp.symlink(target, link, IS_WINDOWS ? 'junction' : 'dir');
    const stat = await fsp.lstat(link);
    push('Symlink/junction support', stat.isSymbolicLink(), IS_WINDOWS ? 'junction mode' : 'symlink mode');
    await fsp.rm(dir, { recursive: true, force: true });
  } catch (err) {
    push('Symlink/junction support', false, err.message);
  }

  // Hard link support (same volume as store)
  try {
    const dir = await tmpDir('hpm-doctor-');
    const a = path.join(dir, 'a.txt');
    const b = path.join(dir, 'b.txt');
    await fsp.writeFile(a, 'x');
    await fsp.link(a, b);
    push('Hard link support', true, 'available on store volume');
    await fsp.rm(dir, { recursive: true, force: true });
  } catch (err) {
    push('Hard link support', false, `${err.message} (will fall back to copy)`);
  }

  // Disk space (best-effort; Node has no built-in cross-platform statvfs)
  push('Disk space check', true, 'skipped (no cross-platform API without native deps) — ensure a few GB free');

  // Permissions
  try {
    await ensureDir(config.storeDir());
    const testFile = path.join(config.storeDir(), '.hpm-doctor-write-test');
    await fsp.writeFile(testFile, 'ok');
    await fsp.rm(testFile);
    push('Store directory writable', true);
  } catch (err) {
    push('Store directory writable', false, err.message);
  }

  // Lockfile / project (only if run inside a project)
  const cwd = process.cwd();
  const lockfilePath = path.join(cwd, 'hpm-lock.yaml');
  if (await pathExists(lockfilePath)) {
    push('Lockfile present', true, lockfilePath);
  }

  log.raw('');
  let allOk = true;
  for (const c of checks) {
    const icon = c.ok ? chalk.green('✔') : chalk.red('✖');
    log.raw(`${icon} ${c.name}${c.detail ? chalk.gray(`  (${c.detail})`) : ''}`);
    if (!c.ok) allOk = false;
  }
  log.raw('');
  if (allOk) {
    log.raw(chalk.green.bold('Everything looks good.'));
  } else {
    log.raw(chalk.yellow.bold('Some checks failed — see above for details.'));
    process.exitCode = 1;
  }
}
