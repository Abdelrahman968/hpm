import path from 'node:path';
import fsp from 'node:fs/promises';
import { pathExists, atomicWriteFile } from './fsUtils.js';

export async function readManifest(projectRoot) {
  const p = path.join(projectRoot, 'package.json');
  if (!(await pathExists(p))) {
    throw new ManifestNotFoundError(projectRoot);
  }
  return JSON.parse(await fsp.readFile(p, 'utf8'));
}

export async function writeManifest(projectRoot, manifest) {
  const p = path.join(projectRoot, 'package.json');
  await atomicWriteFile(p, JSON.stringify(manifest, null, 2) + '\n');
}

export class ManifestNotFoundError extends Error {
  constructor(dir) {
    super(`No package.json found in ${dir}`);
    this.code = 'ENOMANIFEST';
  }
}
