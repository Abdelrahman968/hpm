import { readManifest, writeManifest } from '../utils/manifest.js';
import { loadConfig } from '../config/config.js';
import { RegistryClient } from '../registry/registryClient.js';
import { maxSatisfying } from '../resolver/semverEngine.js';
import { runInstall } from './_installCore.js';
import { handleInstallError } from './install.js';
import { log } from '../utils/log.js';

/**
 * `hpm add <specs...>` — resolves each requested package's latest version
 * satisfying an implicit `^` range (npm's default), writes it into the
 * manifest, then runs a full install pass (which reuses anything already
 * resolved/stored for other dependencies).
 */
export async function cmdAdd(projectRoot, specs, { dev = false, optional = false, exact = false, ...installOpts } = {}) {
  if (!specs.length) {
    log.error('Specify at least one package, e.g. `hpm add express`');
    process.exitCode = 1;
    return;
  }
  const config = await loadConfig();
  const registryClient = new RegistryClient({
    registryUrl: config.registry(),
    cacheDir: config.cacheDir(),
  });

  const manifest = await readManifest(projectRoot);
  const field = optional ? 'optionalDependencies' : dev ? 'devDependencies' : 'dependencies';
  manifest[field] = manifest[field] || {};

  for (const spec of specs) {
    const { name, range } = parseSpec(spec);
    let versionRange = range;
    if (!versionRange) {
      const metadata = await registryClient.getPackageMetadata(name);
      const latest = metadata['dist-tags']?.latest;
      versionRange = exact ? latest : `^${latest}`;
    } else if (exact) {
      const metadata = await registryClient.getPackageMetadata(name);
      const versions = Object.keys(metadata.versions || {});
      const resolved = maxSatisfying(versions, versionRange);
      if (resolved) versionRange = resolved;
    }
    manifest[field][name] = versionRange;
    log.step(`${dev ? 'devDependencies' : optional ? 'optionalDependencies' : 'dependencies'}: ${name}@${versionRange}`);
  }

  await writeManifest(projectRoot, manifest);

  try {
    const result = await runInstall({ projectRoot, useLockfile: false, ...installOpts });
    log.success(`Added ${specs.length} package(s) to ${dev ? 'devDependencies' : optional ? 'optionalDependencies' : 'dependencies'}.`);
  } catch (err) {
    handleInstallError(err);
    process.exitCode = 1;
  }
}

function parseSpec(spec) {
  if (spec.startsWith('@')) {
    const idx = spec.indexOf('@', 1);
    if (idx === -1) return { name: spec, range: null };
    return { name: spec.slice(0, idx), range: spec.slice(idx + 1) };
  }
  const idx = spec.indexOf('@');
  if (idx === -1) return { name: spec, range: null };
  return { name: spec.slice(0, idx), range: spec.slice(idx + 1) };
}
