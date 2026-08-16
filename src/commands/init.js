import path from 'node:path';
import { pathExists, atomicWriteFile } from '../utils/fsUtils.js';
import { log, banner, box } from '../utils/log.js';
import { ask, confirm, choose, closePrompt } from '../utils/prompt.js';
import chalk from 'chalk';

const LICENSE_CHOICES = ['MIT', 'ISC', 'Apache-2.0', 'GPL-3.0', 'BSD-3-Clause', 'Unlicense', 'UNLICENSED'];
const MODULE_TYPE_CHOICES = ['module (ESM — import/export)', 'commonjs (require/module.exports)'];

function defaultNameFrom(dir) {
  return path.basename(dir).toLowerCase().replace(/[^a-z0-9-_.]/g, '-');
}

export async function cmdInit(projectRoot, { yes = false } = {}) {
  const pkgPath = path.join(projectRoot, 'package.json');
  if (await pathExists(pkgPath)) {
    log.warn('package.json already exists, skipping.');
    return;
  }

  const suggestedName = defaultNameFrom(projectRoot);

  let manifest;
  if (yes) {
    manifest = {
      name: suggestedName,
      version: '1.0.0',
      description: '',
      main: 'index.js',
      type: 'module',
      scripts: { test: 'echo "Error: no test specified" && exit 1' },
      keywords: [],
      author: '',
      license: 'ISC',
    };
    log.step(`Creating package.json with defaults (--yes) for "${suggestedName}"`);
  } else {
    manifest = await runInteractivePrompts(suggestedName);
  }

  const previewLines = formatManifestPreview(manifest);
  if (!yes) {
    log.blank();
    box({ title: 'package.json preview', lines: previewLines, color: 'cyan' });
    const proceed = await confirm('Is this OK?', true);
    await closePrompt();
    if (!proceed) {
      log.warn('Aborted — no package.json was created.');
      return;
    }
  }

  await atomicWriteFile(pkgPath, JSON.stringify(manifest, null, 2) + '\n');
  log.success(`Created ${path.relative(process.cwd(), pkgPath) || 'package.json'}`);
}

async function runInteractivePrompts(suggestedName) {
  banner('hpm init');
  log.dim('Press Enter to accept the default shown in parentheses.\n');

  const name = await ask('Package name', suggestedName);
  const version = await ask('Version', '1.0.0');
  const description = await ask('Description', '');
  const entryPoint = await ask('Entry point', 'index.js');
  const moduleTypeChoice = await choose('Module type', MODULE_TYPE_CHOICES, 0);
  const type = moduleTypeChoice.startsWith('module') ? 'module' : 'commonjs';
  const testCommand = await ask('Test command', '');
  const gitRepository = await ask('Git repository', '');
  const keywordsRaw = await ask('Keywords (comma-separated)', '');
  const author = await ask('Author', '');
  const license = await choose('License', LICENSE_CHOICES, 1);

  const manifest = {
    name,
    version,
    description,
    main: entryPoint,
    type,
    scripts: {
      test: testCommand || 'echo "Error: no test specified" && exit 1',
    },
    keywords: keywordsRaw
      ? keywordsRaw.split(',').map((k) => k.trim()).filter(Boolean)
      : [],
    author,
    license,
  };
  if (gitRepository) {
    manifest.repository = { type: 'git', url: gitRepository };
  }
  return manifest;
}

function formatManifestPreview(manifest) {
  const lines = [];
  lines.push(`${chalk.gray('name:')}        ${manifest.name}`);
  lines.push(`${chalk.gray('version:')}     ${manifest.version}`);
  if (manifest.description) lines.push(`${chalk.gray('description:')} ${manifest.description}`);
  lines.push(`${chalk.gray('main:')}        ${manifest.main}`);
  lines.push(`${chalk.gray('type:')}        ${manifest.type}`);
  lines.push(`${chalk.gray('test command:')} ${manifest.scripts.test}`);
  if (manifest.repository) lines.push(`${chalk.gray('repository:')}  ${manifest.repository.url}`);
  if (manifest.keywords?.length) lines.push(`${chalk.gray('keywords:')}    ${manifest.keywords.join(', ')}`);
  if (manifest.author) lines.push(`${chalk.gray('author:')}      ${manifest.author}`);
  lines.push(`${chalk.gray('license:')}     ${manifest.license}`);
  return lines;
}
