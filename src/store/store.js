import path from 'node:path';
import fsp from 'node:fs/promises';
import crypto from 'node:crypto';
import * as tar from 'tar';
import {
  ensureDir,
  pathExists,
  atomicRenameDir,
  atomicWriteFile,
  sha512Integrity,
  shortHash,
  dirSize,
  tmpDir,
  makeTreeReadOnly,
} from '../utils/fsUtils.js';
import { log } from '../utils/log.js';
import { withLock } from './storeLock.js';

/**
 * Content-Addressable Store (CAS)
 * --------------------------------
 * Layout on disk:
 *
 *   <storeDir>/
 *     sha512/
 *       <2-char bucket>/
 *         <rest-of-hex-hash>/          <- one physical, fully-extracted package
 *           package/                     (mirrors npm tarball's `package/` root)
 *             package.json
 *             lib/...
 *           .hpm-meta.json              (name, version, integrity, resolved url, dedup refs)
 *     metadata/                        <- registry metadata cache (see registryClient.js)
 *     indexes/
 *       by-name/<name>/<version>.json  <- maps name@version -> content hash (fast lookup,
 *                                          rebuildable, NOT the source of truth)
 *
 * WHY CONTENT ADDRESSING (vs. name@version directories):
 *   pnpm's original store used name+version as the directory key. The
 *   problem: two different registries (or a registry vs. a local `npm
 *   pack` tarball, or a patched package) can produce DIFFERENT bytes for
 *   the exact same name@version. Keying strictly by the sha512 of the
 *   tarball's *contents* means:
 *     1. Identical bytes are ALWAYS deduplicated, even across differently
 *        named/versioned dist-tags, forked registries, or `overrides`.
 *     2. Corruption is self-evident: if extracted content doesn't hash
 *        back to its own directory name, the entry is provably corrupt
 *        and safe to auto-heal (delete + re-fetch), because the name IS
 *        the checksum.
 *     3. It gives us tamper-evidence for free: nothing can silently
 *        overwrite a store entry without changing its address.
 *
 *   The by-name/by-version index exists purely as a fast lookup cache
 *   ("what hash did name@version resolve to last time") — it is NEVER
 *   trusted for integrity, only used to skip a metadata round-trip. The
 *   sha512/ tree is the single source of truth.
 */
export class Store {
  constructor({ storeDir, locksDir }) {
    this.storeDir = storeDir;
    this.locksDir = locksDir;
    this.packagesRoot = path.join(storeDir, 'sha512');
    this.indexRoot = path.join(storeDir, 'indexes', 'by-name');
    this.gitIndexRoot = path.join(storeDir, 'indexes', 'by-git');
  }

  async init() {
    await ensureDir(this.packagesRoot);
    await ensureDir(this.indexRoot);
    await ensureDir(this.gitIndexRoot);
  }

  _addressDir(integrity) {
    const hex = shortHash(integrity);
    const bucket = hex.slice(0, 2);
    const rest = hex.slice(2);
    return path.join(this.packagesRoot, bucket, rest);
  }

  /** True if a fully-published (not staging) store entry exists for this integrity. */
  async has(integrity) {
    const dir = this._addressDir(integrity);
    return pathExists(path.join(dir, '.hpm-meta.json'));
  }

  packageContentDir(integrity) {
    return path.join(this._addressDir(integrity), 'package');
  }

  async readMeta(integrity) {
    const p = path.join(this._addressDir(integrity), '.hpm-meta.json');
    if (!(await pathExists(p))) return null;
    return JSON.parse(await fsp.readFile(p, 'utf8'));
  }

  _indexPath(name, version) {
    const safe = name.replace('/', '__');
    return path.join(this.indexRoot, safe, `${version}.json`);
  }

  /** Fast lookup: name@version -> integrity, without touching the network. */
  async lookupIndex(name, version) {
    const p = this._indexPath(name, version);
    if (!(await pathExists(p))) return null;
    try {
      const data = JSON.parse(await fsp.readFile(p, 'utf8'));
      // Trust but verify: only return it if the addressed content still exists.
      if (await this.has(data.integrity)) return data.integrity;
      return null;
    } catch {
      return null;
    }
  }

  async _writeIndex(name, version, integrity) {
    await atomicWriteFile(this._indexPath(name, version), JSON.stringify({ integrity }));
  }

  /**
   * List every version of `name` that's actually cached on this machine
   * (has a live index entry pointing at content that still exists in the
   * CAS). Used by the network-instability fallback: when the registry
   * can't be reached but we've installed this package before — possibly
   * at several different versions across different projects — this is
   * how we offer the user a real choice instead of guessing.
   */
  async listCachedVersions(name) {
    const safe = name.replace('/', '__');
    const dir = path.join(this.indexRoot, safe);
    if (!(await pathExists(dir))) return [];
    const files = await fsp.readdir(dir).catch(() => []);
    const versions = [];
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      const version = file.slice(0, -'.json'.length);
      const integrity = await this.lookupIndex(name, version);
      if (integrity) versions.push({ version, integrity });
    }
    return versions;
  }

  _gitIndexPath(url, sha) {
    const safeUrl = crypto.createHash('sha1').update(url).digest('hex').slice(0, 16);
    return path.join(this.gitIndexRoot, safeUrl, `${sha}.json`);
  }

  /**
   * Fast lookup for a git dependency pinned to an exact commit SHA:
   * `(repo URL, commit SHA) -> integrity`, checked BEFORE touching git at
   * all. This is what makes "two projects depending on the exact same
   * commit" skip cloning entirely, the same way the by-name/version index
   * skips downloading for registry packages. Only meaningful for a fully
   * pinned SHA — a branch/tag ref can move, so there's nothing safe to
   * cache without at least a lightweight remote lookup.
   */
  async lookupGitIndex(url, sha) {
    const p = this._gitIndexPath(url, sha);
    if (!(await pathExists(p))) return null;
    try {
      const data = JSON.parse(await fsp.readFile(p, 'utf8'));
      if (await this.has(data.integrity)) return data.integrity;
      return null;
    } catch {
      return null;
    }
  }

  async writeGitIndex(url, sha, integrity) {
    await atomicWriteFile(this._gitIndexPath(url, sha), JSON.stringify({ integrity }));
  }

  /**
   * Ensure `name@version` (with known tarball URL + expected integrity from
   * registry metadata) is present in the store, downloading and extracting
   * only if necessary. Returns { integrity, contentDir, fromCache }.
   *
   * This is the single choke point that implements the "download once"
   * guarantee: every install path (fresh project, second project, third
   * project, CI) funnels through here, and step 1 is always a local check.
   */
  async ensurePackage({ name, version, tarballUrl, expectedIntegrity, registryClient, offline, preferOffline }) {
    // 1. Fast path: do we already know the hash for this exact name@version?
    const known = await this.lookupIndex(name, version);
    if (known) {
      log.verbose(`store hit (index): ${name}@${version} -> ${known.slice(0, 24)}...`);
      return { integrity: known, contentDir: this.packageContentDir(known), fromCache: true };
    }

    // 2. If the registry told us the expected integrity up front, check the
    //    CAS directly — this avoids a redundant download even on a cold
    //    index (e.g. index was pruned but content wasn't).
    if (expectedIntegrity && (await this.has(expectedIntegrity))) {
      await this._writeIndex(name, version, expectedIntegrity);
      log.verbose(`store hit (content-address): ${name}@${version}`);
      return { integrity: expectedIntegrity, contentDir: this.packageContentDir(expectedIntegrity), fromCache: true };
    }

    if (offline) {
      throw new OfflinePackageMissingError(name, version);
    }

    // 3. Not present locally -> must fetch. Serialize concurrent fetches of
    //    the exact same package so N parallel installs of `express` cause
    //    exactly one download (see storeLock.js).
    return withLock(this.locksDir, `fetch-${name.replace('/', '__')}-${version}`, async () => {
      // Re-check after acquiring the lock: another process may have just
      // finished downloading this while we were waiting.
      const knownNow = await this.lookupIndex(name, version);
      if (knownNow) {
        return { integrity: knownNow, contentDir: this.packageContentDir(knownNow), fromCache: true };
      }

      log.step(`Fetching ${name}@${version}`);
      const buffer = await registryClient.downloadTarball(tarballUrl);
      const actualIntegrity = sha512Integrity(buffer);

      if (expectedIntegrity && !integrityMatches(expectedIntegrity, actualIntegrity)) {
        throw new IntegrityError(name, version, expectedIntegrity, actualIntegrity);
      }

      const contentDir = await this._extractAndPublish(buffer, actualIntegrity, { name, version, resolvedFrom: tarballUrl }, 1);
      await this._writeIndex(name, version, actualIntegrity);
      return { integrity: actualIntegrity, contentDir, fromCache: false };
    });
  }

  /**
   * Publish an already-built tarball buffer directly (used by the git
   * dependency resolver, which builds its own tarball from a cloned repo
   * rather than downloading one from a registry). From here on this
   * content is indistinguishable from a registry package in the CAS:
   * same address space, same read-only protection, same dedup guarantees.
   * Git tarballs are NOT wrapped in an npm-style `package/` root, so we
   * extract with stripLevels 0.
   */
  async publishRawTarball({ buffer, integrity, name, version, resolvedFrom }) {
    return this._extractAndPublish(buffer, integrity, { name, version, resolvedFrom }, 0);
  }

  /**
   * Extract a tarball buffer into a staging directory, then atomically
   * publish it into the CAS under its own content hash. If the address
   * already exists (a race where another process published it between our
   * check and now), we discard the staging copy — see atomicRenameDir.
   */
  async _extractAndPublish(buffer, integrity, meta, stripLevels = 1) {
    const finalDir = this._addressDir(integrity);
    if (await pathExists(path.join(finalDir, '.hpm-meta.json'))) {
      return path.join(finalDir, 'package');
    }

    const staging = await tmpDir('hpm-extract-');
    const stagingPkgDir = path.join(staging, 'package');
    await ensureDir(stagingPkgDir);

    await extractTarballSafely(buffer, stagingPkgDir, stripLevels);

    // Make the extracted content read-only before publishing: since we
    // hard-link these files into every consuming project's node_modules
    // (see linker.js), a mutation via ANY hard-linked path would mutate
    // the shared inode for every other project too. Read-only turns that
    // failure mode from "silent cross-project corruption" into a loud
    // EACCES a broken postinstall script would surface immediately.
    await makeTreeReadOnly(stagingPkgDir);

    // Compute+store metadata inside the staging dir BEFORE the atomic
    // rename, so the published directory is complete-or-absent, never
    // partially written.
    await atomicWriteFile(
      path.join(staging, '.hpm-meta.json'),
      JSON.stringify(
        {
          name: meta.name,
          version: meta.version,
          integrity,
          resolvedFrom: meta.resolvedFrom,
          publishedAt: new Date().toISOString(),
        },
        null,
        2
      )
    );

    await atomicRenameDir(staging, finalDir);
    return path.join(finalDir, 'package');
  }

  async usage() {
    await this.init();
    let packages = 0;
    let physicalSize = 0;
    const buckets = await fsp.readdir(this.packagesRoot).catch(() => []);
    for (const bucket of buckets) {
      const bucketDir = path.join(this.packagesRoot, bucket);
      const entries = await fsp.readdir(bucketDir).catch(() => []);
      for (const entry of entries) {
        const dir = path.join(bucketDir, entry);
        const metaPath = path.join(dir, '.hpm-meta.json');
        if (await pathExists(metaPath)) {
          packages++;
          physicalSize += await dirSize(dir);
        }
      }
    }
    return { packages, physicalSize };
  }

  async listAllEntries() {
    await this.init();
    const results = [];
    const buckets = await fsp.readdir(this.packagesRoot).catch(() => []);
    for (const bucket of buckets) {
      const bucketDir = path.join(this.packagesRoot, bucket);
      const entries = await fsp.readdir(bucketDir).catch(() => []);
      for (const entry of entries) {
        const dir = path.join(bucketDir, entry);
        const metaPath = path.join(dir, '.hpm-meta.json');
        if (await pathExists(metaPath)) {
          const meta = JSON.parse(await fsp.readFile(metaPath, 'utf8'));
          results.push({ dir, meta });
        }
      }
    }
    return results;
  }

  async removeEntry(integrity) {
    const dir = this._addressDir(integrity);
    await fsp.rm(dir, { recursive: true, force: true });
  }
}

function integrityMatches(expected, actual) {
  // Registries sometimes provide multiple space-separated integrity values
  // (e.g. "sha512-xxx sha1-yyy"); match if ANY algorithm+digest pair agrees.
  const expectedList = expected.split(' ');
  return expectedList.includes(actual);
}

export class IntegrityError extends Error {
  constructor(name, version, expected, actual) {
    super(`Integrity check failed for ${name}@${version}`);
    this.code = 'EINTEGRITY';
    this.expected = expected;
    this.actual = actual;
  }
}

export class OfflinePackageMissingError extends Error {
  constructor(name, version) {
    super(`"${name}@${version}" is not available on this machine and --offline was specified.`);
    this.code = 'EOFFLINE_MISSING';
    this.name_ = name;
    this.version = version;
  }
}

/**
 * Extract a tarball buffer while guarding against path traversal
 * ("zip slip" / "tar slip"): a malicious package could include an entry
 * named `../../../../etc/cron.d/evil` or an absolute path. `tar` with
 * `strip: 1` (npm tarballs are wrapped in a `package/` root) plus
 * explicit filtering rejects/normalizes anything that would escape the
 * destination directory.
 */
async function extractTarballSafely(buffer, destDir, stripLevels = 1) {
  const { Readable } = await import('node:stream');
  const extractor = tar.x({
    cwd: destDir,
    strip: stripLevels,
    strict: true,
    onwarn: (code, message) => log.verbose(`tar warning: ${code} ${message}`),
    filter: (entryPath) => {
      const normalized = path.normalize(entryPath);
      if (normalized.startsWith('..') || path.isAbsolute(normalized)) {
        log.warn(`Blocked unsafe tar entry (path traversal): ${entryPath}`);
        return false;
      }
      return true;
    },
  });

  await new Promise((resolve, reject) => {
    extractor.on('error', reject);
    extractor.on('close', resolve);
    extractor.on('finish', resolve);
    Readable.from(buffer).pipe(extractor);
  });
}
