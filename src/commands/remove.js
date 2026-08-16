import path from 'node:path';
import fsp from 'node:fs/promises';
import { readManifest, writeManifest } from '../utils/manifest.js';
import { runInstall } from './_installCore.js';
import { handleInstallError } from './install.js';
import { log } from '../utils/log.js';
import { pathExists } from '../utils/fsUtils.js';

export async function cmdRemove(projectRoot, names, opts = {}) {
  if (!names.length) {
    log.error('Specify at least one package to remove, e.g. `hpm remove express`');
    process.exitCode = 1;
    return;
  }
  const manifest = await readManifest(projectRoot);
  let removedAny = false;
  for (const name of names) {
    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
      if (manifest[field] && name in manifest[field]) {
        delete manifest[field][name];
        removedAny = true;
        log.step(`Removed ${name} from ${field}`);
      }
    }
    // Best-effort unlink from node_modules right away, even before reinstall.
    const linkPath = path.join(projectRoot, 'node_modules', ...name.split('/'));
    if (await pathExists(linkPath)) {
      await fsp.rm(linkPath, { recursive: true, force: true });
    }
  }
  if (!removedAny) {
    log.warn('None of the specified packages were found in package.json');
  }
  await writeManifest(projectRoot, manifest);

  try {
    const result = await runInstall({ projectRoot, useLockfile: false, ...opts });
    log.success(`Removed ${names.length} package(s) and relinked node_modules.`);
  } catch (err) {
    handleInstallError(err);
    process.exitCode = 1;
  }
}
