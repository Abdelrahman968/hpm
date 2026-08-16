import path from 'node:path';
import fsp from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as tar from 'tar';
import { tmpDir, sha512Integrity } from '../utils/fsUtils.js';
import { log } from '../utils/log.js';

const execFileAsync = promisify(execFile);

/**
 * Git dependency support
 * ------------------------
 * A git specifier ("git+https://github.com/user/repo.git#branch",
 * "https://github.com/user/repo.git", or GitHub shorthand "user/repo")
 * is resolved by:
 *
 *   1. Parse the URL and optional #ref (branch/tag/commit).
 *   2. Shallow-clone (`--depth 1`) into a scratch directory.
 *   3. `git rev-parse HEAD` to get the exact resolved commit SHA — this
 *      is what makes the result cacheable/reproducible: the same
 *      "user/repo#main" specifier can point at different commits over
 *      time, but a specific commit SHA is immutable, so we key our
 *      "already resolved this" cache by (repo URL + commit SHA), not by
 *      the human-typed ref.
 *   4. Package the working tree (minus .git) into a tarball.
 *   5. From here on it is IDENTICAL to a registry package: the tarball's
 *      sha512 becomes its content address in the CAS, so a git dependency
 *      that happens to produce byte-identical output to another install
 *      of the same commit is deduplicated automatically, for free — no
 *      special-casing needed anywhere else in the system.
 */
export class GitResolver {
  constructor({ store }) {
    this.store = store;
    this._cache = new Map(); // `${url}#${sha}` -> result
  }

  parseSpec(spec) {
    let url = spec.replace(/^git\+/, '');
    let ref;
    const hashIdx = url.lastIndexOf('#');
    if (hashIdx !== -1) {
      ref = url.slice(hashIdx + 1);
      url = url.slice(0, hashIdx);
    }
    if (/^[^/:]+\/[^/]+$/.test(url) && !url.includes('://')) {
      url = `https://github.com/${url}.git`;
    }
    if (!/\.git$/.test(url) && url.includes('github.com')) {
      url = `${url}.git`;
    }
    return { url, ref };
  }

  async resolve(name, spec) {
    const { url, ref } = this.parseSpec(spec);
    const isCommitSha = ref && /^[0-9a-f]{40}$/i.test(ref);

    // Fast path: an exact commit SHA was already resolved on this machine
    // before (by us, or by a different project) — skip git entirely. This
    // is what makes "two projects pinned to the exact same commit" cost
    // zero network calls, the same guarantee registry packages get from
    // the by-name/version index.
    if (isCommitSha) {
      const cachedIntegrity = await this.store.lookupGitIndex(url, ref);
      if (cachedIntegrity) {
        const contentDir = this.store.packageContentDir(cachedIntegrity);
        const manifest = JSON.parse(await fsp.readFile(path.join(contentDir, 'package.json'), 'utf8'));
        const result = {
          integrity: cachedIntegrity,
          contentDir,
          manifest,
          resolvedVersion: manifest.version || ref.slice(0, 7),
          resolvedRef: `${url}#${ref}`,
        };
        this._cache.set(`${url}#${ref}`, result);
        return result;
      }
    }

    // A 40-char hex ref is a pinned commit SHA. GitHub (and most hosts,
    // without server-side `uploadpack.allowReachableSHA1InWant`) reject
    // `git clone --branch <sha>` for anything that isn't an actual
    // branch/tag name — shallow-by-arbitrary-commit isn't broadly
    // supported. Fall back to a full clone + explicit checkout, the same
    // path used for lockfile-driven re-materialization.
    return this._cloneAndPublish(name, url, ref, { shallow: !isCommitSha });
  }

  /**
   * Re-materialize a git dependency purely from what's in the lockfile
   * (no human-typed ref available, only the exact resolved "url#sha").
   * Used when the store was pruned/cleared but the lockfile still
   * references a git-sourced package — same situation registry sources
   * handle via re-downloading from `resolved`, just via `git` instead of
   * HTTP. Exact commit SHAs generally can't be shallow-fetched from an
   * arbitrary server, so this does a full clone + checkout instead.
   *
   * Known limitation: since we don't control file mtimes/ordering during
   * `git checkout`, the resulting tarball is not guaranteed
   * byte-identical to the one built the first time this commit was
   * cloned, so the recomputed integrity may differ from what's pinned in
   * the lockfile. The SOURCE is still exactly reproducible (same commit
   * SHA -> same source tree), which is what actually matters; only the
   * wrapper tarball's exact bytes aren't pinned bit-for-bit. This is
   * called out explicitly rather than silently treated as a lockfile
   * integrity violation. See docs/ROADMAP.md.
   */
  async ensureFromLockfile({ name, resolved }) {
    const hashIdx = resolved.lastIndexOf('#');
    const url = hashIdx === -1 ? resolved : resolved.slice(0, hashIdx);
    const sha = hashIdx === -1 ? undefined : resolved.slice(hashIdx + 1);
    return this._cloneAndPublish(name, url, sha, { shallow: false });
  }

  async _cloneAndPublish(name, url, ref, { shallow }) {
    const scratch = await tmpDir('hpm-git-clone-');
    try {
      if (shallow) {
        const cloneArgs = ['clone', '--depth', '1', '--single-branch'];
        if (ref) cloneArgs.push('--branch', ref);
        cloneArgs.push(url, scratch);
        log.step(`Cloning ${url}${ref ? `#${ref}` : ''}`);
        await this._git(cloneArgs);
      } else {
        log.step(`Cloning ${url}${ref ? ` (checking out ${ref})` : ''}`);
        await this._git(['clone', url, scratch]);
        if (ref) await this._git(['-C', scratch, 'checkout', ref]);
      }

      const { stdout: sha } = await this._git(['-C', scratch, 'rev-parse', 'HEAD']);
      const commitSha = sha.trim();
      const cacheKey = `${url}#${commitSha}`;
      if (this._cache.has(cacheKey)) return this._cache.get(cacheKey);

      const pkgJsonPath = path.join(scratch, 'package.json');
      let manifest;
      try {
        manifest = JSON.parse(await fsp.readFile(pkgJsonPath, 'utf8'));
      } catch {
        throw new GitDependencyError(`"${url}" has no readable package.json at its root.`);
      }

      await fsp.rm(path.join(scratch, '.git'), { recursive: true, force: true });
      const buffer = await tarDirectory(scratch);
      const integrity = sha512Integrity(buffer);

      const contentDir = await this.store.publishRawTarball({
        buffer,
        integrity,
        name: manifest.name || name,
        version: manifest.version || commitSha.slice(0, 7),
        resolvedFrom: `${url}#${commitSha}`,
      });
      // Index by (url, exact commit SHA) so a future resolve() of this
      // same commit — from this project or any other on the machine —
      // skips git entirely. Only meaningful for a real commit SHA, not a
      // floating branch/tag name.
      await this.store.writeGitIndex(url, commitSha, integrity);

      const result = {
        integrity,
        contentDir,
        manifest,
        resolvedVersion: manifest.version || commitSha.slice(0, 7),
        resolvedRef: `${url}#${commitSha}`,
      };
      this._cache.set(cacheKey, result);
      return result;
    } finally {
      await fsp.rm(scratch, { recursive: true, force: true });
    }
  }

  _git(args) {
    return execFileAsync('git', args, { timeout: 120000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).catch((err) => {
      throw new GitDependencyError(
        `git ${args[0]} failed for "${args.find((a) => a.includes('://')) || args.join(' ')}" — check the URL/ref and that the repo is public (or credentials are configured). ${err.message.split('\n')[0]}`
      );
    });
  }
}

async function tarDirectory(dir) {
  const entries = await fsp.readdir(dir);
  const chunks = [];
  await new Promise((resolve, reject) => {
    const stream = tar.c({ cwd: dir, gzip: false, portable: true }, entries);
    stream.on('data', (c) => chunks.push(c));
    stream.on('end', resolve);
    stream.on('error', reject);
  });
  return Buffer.concat(chunks);
}

export class GitDependencyError extends Error {
  constructor(msg) {
    super(msg);
    this.code = 'EGITDEP';
  }
}
