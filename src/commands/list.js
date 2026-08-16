import { readManifest } from '../utils/manifest.js';
import { Lockfile } from '../lockfile/lockfile.js';
import { log } from '../utils/log.js';
import chalk from 'chalk';

export async function cmdList(projectRoot, { depth = 0, all = false } = {}) {
  const manifest = await readManifest(projectRoot);
  const lockfile = await Lockfile.load(projectRoot);
  log.raw(`${manifest.name || 'project'}@${manifest.version || '0.0.0'} ${chalk.gray(projectRoot)}`);

  if (!lockfile) {
    log.warn('No hpm-lock.yaml found — run `hpm install` first.');
    return;
  }

  const printed = new Set();
  const directEntries = [
    ...Object.entries(lockfile.root.dependencies).map(([n, k]) => [n, k, false]),
    ...Object.entries(lockfile.root.devDependencies).map(([n, k]) => [n, k, true]),
  ];

  directEntries.forEach(([name, key, isDev], i) => {
    const isLast = i === directEntries.length - 1;
    printNode(lockfile, key, name, '', isLast, depth, all, printed, isDev);
  });
}

function printNode(lockfile, key, displayName, prefix, isLast, maxDepth, all, printed, isDev, currentDepth = 0) {
  const pkg = lockfile.packages[key];
  const branch = isLast ? '└── ' : '├── ';
  const version = pkg ? pkg.version : '(unresolved)';
  const label = `${displayName}@${version}${isDev ? chalk.gray(' (dev)') : ''}`;
  log.raw(`${prefix}${branch}${label}`);

  if (!pkg || (!all && currentDepth >= maxDepth)) return;
  const seenKey = `${key}:${currentDepth}`;
  if (printed.has(seenKey) && !all) return;
  printed.add(seenKey);

  const childPrefix = prefix + (isLast ? '    ' : '│   ');
  const deps = Object.entries(pkg.dependencies || {});
  deps.forEach(([depName, depKey], i) => {
    printNode(lockfile, depKey, depName, childPrefix, i === deps.length - 1, maxDepth, all, printed, false, currentDepth + 1);
  });
}
