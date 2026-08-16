import path from 'node:path';
import fsp from 'node:fs/promises';
import { ensureDir, atomicWriteFile, pathExists } from '../utils/fsUtils.js';
import { log } from '../utils/log.js';

/**
 * Registry client responsible for talking to an npm-compatible registry
 * (npmjs.org, or any private registry configured via `hpm config set
 * registry <url>`). It layers HTTP caching (ETag / Last-Modified) on top
 * of a metadata cache directory so repeated resolutions of the same
 * package don't repeatedly hit the network.
 */
export class RegistryClient {
  constructor({ registryUrl, cacheDir, fetchRetries = 3, fetchTimeout = 60000 }) {
    this.registryUrl = registryUrl.replace(/\/+$/, '');
    this.metaCacheDir = path.join(cacheDir, 'metadata');
    this.fetchRetries = fetchRetries;
    this.fetchTimeout = fetchTimeout;
    // Circuit breaker: once we've confirmed the registry is genuinely
    // unreachable (a full retry cycle exhausted, not just a single
    // hiccup), remember that for the rest of this process instead of
    // paying the full retry/backoff cost again for every subsequent
    // package. Without this, a 30-dependency install with the network
    // down would cost 30 * ~7s of pure backoff waiting even though every
    // single package is already sitting in the local store — the retry
    // logic is valuable for genuine one-off blips, but re-discovering
    // "yep, still down" per package is pure waste.
    this._circuitOpenUntil = 0;
    this._circuitOpenMs = 20000; // re-probe the real network every 20s
  }

  _metaCachePath(pkgName) {
    // scoped packages (@scope/name) get encoded like npm does
    const safe = pkgName.replace('/', '__');
    return path.join(this.metaCacheDir, `${safe}.json`);
  }

  async _fetchWithRetry(url, options = {}) {
    const circuitOpen = Date.now() < this._circuitOpenUntil;
    // While the circuit is open, make exactly one quick attempt (short
    // timeout, zero backoff/retries) rather than a full retry cycle —
    // fast enough to notice recovery without re-paying the full penalty,
    // slow enough to give a real request a fair chance.
    const maxAttempts = circuitOpen ? 1 : this.fetchRetries + 1;
    const timeoutMs = circuitOpen ? Math.min(this.fetchTimeout, 3000) : this.fetchTimeout;

    let lastErr;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(url, { ...options, signal: controller.signal });
        clearTimeout(timer);
        if (res.status === 429 || res.status >= 500) {
          throw new Error(`Registry responded with HTTP ${res.status}`);
        }
        this._circuitOpenUntil = 0; // a real response means the registry is reachable again
        return res;
      } catch (err) {
        clearTimeout(timer);
        lastErr = err;
        if (attempt < maxAttempts - 1) {
          const backoff = Math.min(500 * 2 ** attempt, 4000);
          log.verbose(`Fetch failed (${err.message}), retrying in ${backoff}ms... [${attempt + 1}/${maxAttempts - 1}]`);
          await new Promise((r) => setTimeout(r, backoff));
        }
      }
    }
    if (!circuitOpen) {
      // A full retry cycle just failed — open the circuit so the NEXT
      // package's resolution doesn't pay this same cost again.
      this._circuitOpenUntil = Date.now() + this._circuitOpenMs;
      log.verbose(`Registry appears unreachable — skipping full retries for the next ${this._circuitOpenMs / 1000}s.`);
    }
    throw lastErr;
  }

  /**
   * Fetch the full package metadata document (all versions) for a package,
   * using conditional requests (If-None-Match) so unchanged metadata costs
   * just a 304 round-trip, not a full payload.
   */
  async getPackageMetadata(pkgName, { offline = false, preferOffline = false, onNetworkFallback = null } = {}) {
    const cachePath = this._metaCachePath(pkgName);
    let cached = null;
    if (await pathExists(cachePath)) {
      try {
        cached = JSON.parse(await fsp.readFile(cachePath, 'utf8'));
      } catch {
        cached = null;
      }
    }

    if (offline) {
      if (cached) return cached.body;
      throw new OfflineError(pkgName);
    }

    if (preferOffline && cached) {
      return cached.body;
    }

    const url = `${this.registryUrl}/${encodeURIComponent(pkgName).replace('%40', '@').replace('%2F', '/')}`;
    const headers = { Accept: 'application/json' };
    if (cached?.etag) headers['If-None-Match'] = cached.etag;

    let res;
    try {
      res = await this._fetchWithRetry(url, { headers });
    } catch (err) {
      if (cached) {
        // Genuine network trouble (not a 404, not explicit --offline) but
        // we have this package's metadata from a previous successful
        // resolution — use it rather than failing the whole install. The
        // resolver, which knows which exact version this ends up
        // resolving to, is responsible for surfacing a clear message
        // naming that version (see onNetworkFallback below); this is
        // intentionally not a plain log.warn any more, since "network
        // unstable, kept working anyway" deserves better visibility than
        // a generic warning buried in scrollback.
        onNetworkFallback?.(pkgName);
        return cached.body;
      }
      throw new RegistryUnreachableError(pkgName, err);
    }

    if (res.status === 304 && cached) {
      return cached.body;
    }
    if (res.status === 404) {
      throw new PackageNotFoundError(pkgName);
    }
    if (!res.ok) {
      if (cached) return cached.body;
      throw new Error(`Registry error ${res.status} for ${pkgName}`);
    }

    const body = await res.json();
    const etag = res.headers.get('etag');
    await ensureDir(this.metaCacheDir);
    await atomicWriteFile(cachePath, JSON.stringify({ etag, fetchedAt: Date.now(), body }));
    return body;
  }

  /** Download a tarball, returning the raw buffer. Caller verifies integrity. */
  async downloadTarball(tarballUrl) {
    const res = await this._fetchWithRetry(tarballUrl);
    if (!res.ok) {
      throw new Error(`Failed to download tarball ${tarballUrl}: HTTP ${res.status}`);
    }
    const arrayBuffer = await res.arrayBuffer();
    return Buffer.from(arrayBuffer);
  }
}

export class OfflineError extends Error {
  constructor(pkgName) {
    super(`No cached metadata for "${pkgName}" and --offline was specified.`);
    this.code = 'OFFLINE_NOT_CACHED';
    this.pkgName = pkgName;
  }
}

export class PackageNotFoundError extends Error {
  constructor(pkgName) {
    super(`Package "${pkgName}" not found in registry.`);
    this.code = 'PACKAGE_NOT_FOUND';
    this.pkgName = pkgName;
  }
}

export class RegistryUnreachableError extends Error {
  constructor(pkgName, cause) {
    super(`Could not reach registry while resolving "${pkgName}": ${cause.message}`);
    this.code = 'REGISTRY_UNREACHABLE';
    this.pkgName = pkgName;
    this.cause = cause;
  }
}
