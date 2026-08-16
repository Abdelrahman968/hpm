import path from 'node:path';
import fsp from 'node:fs/promises';
import os from 'node:os';
import * as tar from 'tar';
import { loadConfig } from '../config/config.js';
import { log, box, printFriendlyError } from '../utils/log.js';
import { ensureDir, pathExists, tmpDir, linkDir, IS_WINDOWS } from '../utils/fsUtils.js';
import { compare, maxSatisfying } from '../resolver/semverEngine.js';
import chalk from 'chalk';

/**
 * `hpm node` — a small, built-in nvm/n-style Node.js version manager.
 *
 * Layout (mirrors the rest of hpm's store conventions):
 *   ~/.hpm/node-versions/
 *     v20.11.0/            <- extracted Node.js distribution
 *       bin/node, bin/npm, ...
 *     v22.22.2/
 *     current -> v22.22.2  <- symlink/junction, updated by `hpm node use`
 *   ~/.hpm/node-shims/
 *     node, npm, npx        <- tiny wrapper scripts that exec whatever
 *                              "current" points at, so the PATH entry
 *                              never has to change when you switch
 *                              versions — only the symlink target does
 *
 * One-time setup: add ~/.hpm/node-shims to PATH (hpm tells you the exact
 * line to add the first time you run `hpm node use`).
 *
 * IMPORTANT — network dependency: downloading a Node.js version requires
 * reaching nodejs.org (https://nodejs.org/dist/...), which is a
 * DIFFERENT host than the npm registry hpm otherwise talks to. If your
 * environment's network/egress settings only allow the npm registry
 * (some sandboxes and locked-down CI environments do this), `hpm node
 * install` will fail with a network error — that's a network policy
 * issue in your environment, not a bug in hpm; update your egress/allow
 * list to include nodejs.org if you want this feature to work there.
 */

const NODE_DIST_BASE = 'https://nodejs.org/dist';

function versionsDir(config) {
  return path.join(config.storeDir(), '..', 'node-versions');
}
function shimsDir(config) {
  return path.join(config.storeDir(), '..', 'node-shims');
}

export async function cmdNodeList(opts = {}) {
  const config = await loadConfig();
  if (opts.remote) {
    return listRemote(config);
  }
  const dir = versionsDir(config);
  const versions = await listInstalledVersions(dir);
  if (versions.length === 0) {
    log.warn('No Node.js versions installed via hpm yet. Try `hpm node install <version>`.');
    return [];
  }
  versions.sort((a, b) => compare(b.slice(1), a.slice(1)));

  let current = null;
  const currentLink = path.join(dir, 'current');
  if (await pathExists(currentLink)) {
    current = path.basename(await fsp.realpath(currentLink));
  }

  log.raw(chalk.bold('Installed Node.js versions:'));
  for (const v of versions) {
    const marker = v === current ? chalk.green('❯ ') : '  ';
    log.raw(`${marker}${v}${v === current ? chalk.gray('  (current)') : ''}`);
  }
  return versions;
}

async function listRemote() {
  log.step('Fetching available Node.js versions from nodejs.org...');
  let list;
  try {
    const res = await fetch(`${NODE_DIST_BASE}/index.json`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    list = await res.json();
  } catch (err) {
    printFriendlyError({
      title: 'Could not reach nodejs.org',
      reason: err.message,
      causes: [
        'No internet connection',
        "Your environment's network/egress settings block nodejs.org (a different host than the npm registry)",
      ],
      suggestions: ['Check your network settings and allow nodejs.org if this is a sandboxed/restricted environment.'],
    });
    process.exitCode = 1;
    return [];
  }
  const latest = list.slice(0, 10);
  log.raw(chalk.bold('Latest versions:'));
  for (const v of latest) log.raw(`  ${v.version}${v.lts ? chalk.gray(`  (LTS: ${v.lts})`) : ''}`);
  return list;
}

export async function cmdNodeInstall(versionSpec) {
  if (!versionSpec) {
    log.error('Usage: hpm node install <version>   (e.g. 20, 20.11.0, lts, latest)');
    process.exitCode = 1;
    return;
  }
  const config = await loadConfig();

  log.step('Resolving version against nodejs.org...');
  let resolved;
  try {
    resolved = await resolveNodeVersion(versionSpec);
  } catch (err) {
    printFriendlyError({
      title: `Could not resolve Node.js version "${versionSpec}"`,
      reason: err.message,
      causes: [
        'No internet connection',
        "Your environment's network/egress settings block nodejs.org",
        `"${versionSpec}" is not a valid version, "lts", or "latest"`,
      ],
      suggestions: ['Check your network settings and allow nodejs.org if this is a sandboxed/restricted environment.'],
    });
    process.exitCode = 1;
    return;
  }

  const dir = versionsDir(config);
  const targetDir = path.join(dir, `v${resolved}`);
  if (await pathExists(targetDir)) {
    log.success(`Node.js v${resolved} is already installed.`);
    return { version: resolved, alreadyInstalled: true };
  }

  const platform = os.platform() === 'win32' ? 'win' : os.platform();
  const arch = os.arch();
  const isWin = platform === 'win';
  const filename = `node-v${resolved}-${platform}-${arch}.${isWin ? 'zip' : 'tar.gz'}`;
  const url = `${NODE_DIST_BASE}/v${resolved}/${filename}`;

  log.step(`Downloading ${filename}...`);
  let buffer;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    buffer = Buffer.from(await res.arrayBuffer());
  } catch (err) {
    printFriendlyError({
      title: `Could not download Node.js v${resolved}`,
      reason: err.message,
      causes: ['No internet connection', 'Your environment blocks nodejs.org', `No prebuilt binary for ${platform}-${arch}`],
      suggestions: ['Check your network settings and allow nodejs.org.'],
    });
    process.exitCode = 1;
    return;
  }

  if (isWin) {
    printFriendlyError({
      title: 'Windows .zip extraction is not yet implemented',
      reason: 'Only tar.gz (Linux/macOS) extraction is supported in this version.',
      suggestions: ['Download and extract manually from https://nodejs.org/dist/, or use nvm-windows.'],
    });
    process.exitCode = 1;
    return;
  }

  log.step('Extracting...');
  await ensureDir(dir);
  const staging = await tmpDir('hpm-node-install-');
  const { Readable } = await import('node:stream');
  await new Promise((resolve, reject) => {
    const extractor = tar.x({ cwd: staging, strip: 1, gzip: true });
    extractor.on('error', reject);
    extractor.on('close', resolve);
    extractor.on('finish', resolve);
    Readable.from(buffer).pipe(extractor);
  });

  await fsp.rename(staging, targetDir).catch(async (err) => {
    await fsp.rm(staging, { recursive: true, force: true });
    throw err;
  });

  log.success(`Installed Node.js v${resolved} -> ${targetDir}`);
  log.dim(`Run \`hpm node use ${resolved}\` to make it active.`);
  return { version: resolved, alreadyInstalled: false };
}

export async function cmdNodeUse(versionSpec) {
  if (!versionSpec) {
    log.error('Usage: hpm node use <version>');
    process.exitCode = 1;
    return;
  }
  const config = await loadConfig();
  const dir = versionsDir(config);
  const installed = await listInstalledVersions(dir);
  const target = installed.find((v) => v === versionSpec || v === `v${versionSpec}`);
  if (!target) {
    printFriendlyError({
      title: `Node.js "${versionSpec}" is not installed`,
      suggestions: [`hpm node install ${versionSpec}`, 'hpm node list'],
    });
    process.exitCode = 1;
    return;
  }

  const currentLink = path.join(dir, 'current');
  await linkDir(path.join(dir, target), currentLink);

  const shims = shimsDir(config);
  await ensureDir(shims);
  await writeShims(shims, currentLink);

  box({
    title: `✔ Now using Node.js ${target}`,
    lines: [
      `${chalk.gray('Shims:')} ${shims}`,
      '',
      chalk.yellow('One-time setup — add this to your shell profile if you have not already:'),
      chalk.cyan(`  export PATH="${shims}:$PATH"`),
    ],
    color: 'green',
  });
  return { version: target };
}

export async function cmdNodeCurrent() {
  const config = await loadConfig();
  const dir = versionsDir(config);
  const currentLink = path.join(dir, 'current');
  if (!(await pathExists(currentLink))) {
    log.warn('No Node.js version is currently selected via hpm. Run `hpm node use <version>`.');
    return null;
  }
  const target = path.basename(await fsp.realpath(currentLink));
  log.raw(target);
  return target;
}

export async function cmdNodeUninstall(versionSpec) {
  if (!versionSpec) {
    log.error('Usage: hpm node uninstall <version>');
    process.exitCode = 1;
    return;
  }
  const config = await loadConfig();
  const dir = versionsDir(config);
  const installed = await listInstalledVersions(dir);
  const target = installed.find((v) => v === versionSpec || v === `v${versionSpec}`);
  if (!target) {
    log.warn(`Node.js "${versionSpec}" is not installed.`);
    return;
  }
  await fsp.rm(path.join(dir, target), { recursive: true, force: true });
  log.success(`Removed Node.js ${target}`);
}

async function listInstalledVersions(dir) {
  if (!(await pathExists(dir))) return [];
  const entries = await fsp.readdir(dir, { withFileTypes: true });
  return entries
    .filter((e) => (e.isDirectory() || e.isSymbolicLink()) && e.name !== 'current' && e.name.startsWith('v'))
    .map((e) => e.name);
}

async function resolveNodeVersion(spec) {
  const res = await fetch(`${NODE_DIST_BASE}/index.json`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const list = await res.json();
  const versions = list.map((v) => v.version.replace(/^v/, ''));

  if (spec === 'latest') return versions[0];
  if (spec === 'lts') {
    const ltsEntry = list.find((v) => v.lts);
    if (!ltsEntry) throw new Error('No LTS version found.');
    return ltsEntry.version.replace(/^v/, '');
  }
  const cleanSpec = spec.replace(/^v/, '');
  if (/^\d+$/.test(cleanSpec)) {
    const match = maxSatisfying(versions, `^${cleanSpec}.0.0`) || maxSatisfying(versions, `${cleanSpec}.x`);
    if (!match) throw new Error(`No version found matching major "${cleanSpec}".`);
    return match;
  }
  if (versions.includes(cleanSpec)) return cleanSpec;
  const satisfying = maxSatisfying(versions, cleanSpec);
  if (satisfying) return satisfying;
  throw new Error(`No Node.js version matches "${spec}".`);
}

async function writeShims(shimsDirPath, currentLinkPath) {
  const binNames = IS_WINDOWS ? ['node.exe', 'npm.cmd', 'npx.cmd'] : ['node', 'npm', 'npx'];
  for (const bin of binNames) {
    const shimPath = path.join(shimsDirPath, bin);
    await fsp.rm(shimPath, { force: true });
    if (IS_WINDOWS) {
      await fsp.writeFile(shimPath, `@ECHO off\r\n"${currentLinkPath}\\${bin}" %*\r\n`);
    } else {
      await fsp.writeFile(shimPath, `#!/bin/sh\nexec "${currentLinkPath}/bin/${bin}" "$@"\n`);
      await fsp.chmod(shimPath, 0o755);
    }
  }
}
