import path from 'node:path';
import fsp from 'node:fs/promises';
import crypto from 'node:crypto';
import * as tar from 'tar';
import { readManifest } from '../utils/manifest.js';
import { loadConfig } from '../config/config.js';
import { log, box, printFriendlyError } from '../utils/log.js';
import { confirm, closePrompt } from '../utils/prompt.js';
import { humanBytes, tmpDir } from '../utils/fsUtils.js';
import chalk from 'chalk';

const DEFAULT_IGNORES = new Set([
  'node_modules', '.git', '.hg', '.svn', 'hpm-lock.yaml', 'package-lock.json',
  'pnpm-lock.yaml', 'yarn.lock', '.DS_Store', '.npmrc', '.hpmrc', '.editorconfig',
  '.vscode', '.idea',
]);

/**
 * `hpm publish` — deliberately safe-by-default, because unlike every
 * other command in hpm, this one WRITES to a world-visible, effectively
 * permanent public registry (npm does not allow un-publishing after a
 * short grace window). We do not want a typo'd command, a misfired
 * script, or an over-eager `--yes`-everything habit to accidentally
 * publish something.
 *
 * Behavior:
 *   1. Always packs and shows a preview (file list, tarball size,
 *      version) — this alone is `--dry-run`'s entire behavior.
 *   2. A real publish additionally requires: an auth token configured
 *      (`hpm config set auth-token <token>`, or an env var
 *      `HPM_AUTH_TOKEN`/`NPM_TOKEN`), AND an interactive confirmation
 *      (skippable only with an explicit `--yes`, which still requires
 *      the token — `--yes` cannot substitute for authentication).
 *   3. Uses npm's documented publish API shape (PUT /<name> with a
 *      base64 tarball attachment) so it's compatible with the real
 *      registry and any npm-compatible private registry, not a
 *      home-grown format.
 */
export async function cmdPublish(projectRoot, { dryRun = false, tag = 'latest', yes = false } = {}) {
  const manifest = await readManifest(projectRoot);
  if (!manifest.name || !manifest.version) {
    printFriendlyError({
      title: 'Cannot publish',
      reason: 'package.json must have both "name" and "version" fields.',
    });
    process.exitCode = 1;
    return;
  }
  if (manifest.private) {
    printFriendlyError({
      title: 'Cannot publish',
      reason: `"${manifest.name}" is marked "private": true in package.json.`,
      suggestions: ['Remove "private": true if you really mean to publish this.'],
    });
    process.exitCode = 1;
    return;
  }

  const config = await loadConfig();
  log.step(`Packing ${manifest.name}@${manifest.version}...`);
  const { buffer, files } = await packDirectory(projectRoot, manifest);
  const shasum = crypto.createHash('sha1').update(buffer).digest('hex');
  const integrity = `sha512-${crypto.createHash('sha512').update(buffer).digest('base64')}`;

  const preview = [
    `${chalk.gray('Name:')}     ${manifest.name}`,
    `${chalk.gray('Version:')}  ${manifest.version}`,
    `${chalk.gray('Tag:')}      ${tag}`,
    `${chalk.gray('Size:')}     ${humanBytes(buffer.length)}`,
    `${chalk.gray('Files:')}    ${files.length}`,
    `${chalk.gray('Registry:')} ${config.registry()}`,
  ];
  box({ title: dryRun ? '📦 Publish preview (dry run)' : '📦 Publish preview', lines: preview, color: 'cyan' });
  if (files.length <= 30) {
    log.dim(files.map((f) => `  ${f}`).join('\n'));
  } else {
    log.dim(files.slice(0, 30).map((f) => `  ${f}`).join('\n'));
    log.dim(`  … and ${files.length - 30} more`);
  }

  if (dryRun) {
    log.success('Dry run complete — nothing was published.');
    return { published: false, dryRun: true, manifest, shasum, integrity };
  }

  const token = config.get('auth-token') || process.env.HPM_AUTH_TOKEN || process.env.NPM_TOKEN;
  if (!token) {
    printFriendlyError({
      title: 'Cannot publish: no auth token configured',
      reason: 'Publishing requires an authentication token for the target registry.',
      suggestions: [
        'hpm config set auth-token <token>',
        'or set the HPM_AUTH_TOKEN / NPM_TOKEN environment variable',
        'hpm publish --dry-run   (to preview without publishing)',
      ],
    });
    process.exitCode = 1;
    return;
  }

  if (!yes) {
    const proceed = await confirm(`Publish ${manifest.name}@${manifest.version} to ${config.registry()}?`, false);
    await closePrompt();
    if (!proceed) {
      log.warn('Aborted — nothing was published.');
      return { published: false };
    }
  }

  try {
    await publishToRegistry({ registry: config.registry(), token, manifest, buffer, shasum, integrity, tag });
    log.success(`Published ${manifest.name}@${manifest.version}`);
    return { published: true, manifest };
  } catch (err) {
    printFriendlyError({
      title: `Publish failed for ${manifest.name}@${manifest.version}`,
      reason: err.message,
      causes: ['Invalid or expired auth token', 'Version already published', 'Package name taken / insufficient permissions'],
      suggestions: ['hpm publish --dry-run', 'hpm config get registry'],
    });
    process.exitCode = 1;
  }
}

async function packDirectory(projectRoot, manifest) {
  const allowList = Array.isArray(manifest.files) ? manifest.files : null;
  const entries = await collectFiles(projectRoot, projectRoot, allowList);

  const staging = await tmpDir('hpm-publish-');
  const pkgDir = path.join(staging, 'package');
  await fsp.mkdir(pkgDir, { recursive: true });
  for (const rel of entries) {
    const src = path.join(projectRoot, rel);
    const dest = path.join(pkgDir, rel);
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    await fsp.copyFile(src, dest);
  }

  const chunks = [];
  await new Promise((resolve, reject) => {
    const stream = tar.c({ cwd: staging, gzip: true, portable: true }, ['package']);
    stream.on('data', (c) => chunks.push(c));
    stream.on('end', resolve);
    stream.on('error', reject);
  });
  await fsp.rm(staging, { recursive: true, force: true });

  return { buffer: Buffer.concat(chunks), files: entries };
}

async function collectFiles(root, dir, allowList, prefix = '') {
  const results = [];
  const entries = await fsp.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const rel = path.join(prefix, entry.name);
    if (DEFAULT_IGNORES.has(entry.name)) continue;
    if (allowList && !allowList.some((f) => rel === f || rel.startsWith(f + path.sep))) {
      if (!['package.json', 'README.md', 'README', 'LICENSE', 'LICENSE.md'].includes(entry.name)) {
        continue;
      }
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await collectFiles(root, full, allowList, rel)));
    } else if (entry.isFile()) {
      results.push(rel);
    }
  }
  return results;
}

async function publishToRegistry({ registry, token, manifest, buffer, shasum, integrity, tag }) {
  const tarballName = `${manifest.name.replace('/', '-').replace('@', '')}-${manifest.version}.tgz`;
  const body = {
    _id: manifest.name,
    name: manifest.name,
    description: manifest.description || '',
    'dist-tags': { [tag]: manifest.version },
    versions: {
      [manifest.version]: {
        ...manifest,
        _id: `${manifest.name}@${manifest.version}`,
        dist: {
          shasum,
          integrity,
          tarball: `${registry}/${manifest.name}/-/${tarballName}`,
        },
      },
    },
    _attachments: {
      [tarballName]: {
        content_type: 'application/octet-stream',
        data: buffer.toString('base64'),
        length: buffer.length,
      },
    },
  };

  const res = await fetch(`${registry}/${encodeURIComponent(manifest.name).replace('%40', '@').replace('%2F', '/')}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Registry responded with HTTP ${res.status}${text ? `: ${text.slice(0, 300)}` : ''}`);
  }
}
