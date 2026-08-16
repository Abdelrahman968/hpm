import os from 'node:os';
import path from 'node:path';
import fsp from 'node:fs/promises';
import semver from 'semver';
import { maxSatisfying, classifySpecifier, isValidVersion, compare } from './semverEngine.js';
import { log } from '../utils/log.js';
import { choose } from '../utils/prompt.js';
import { PackageNotFoundError, RegistryUnreachableError } from '../registry/registryClient.js';

/**
 * Resolution strategy
 * --------------------
 * We resolve to a flat map of "resolved nodes" keyed by `name@version`
 * (NOT by position in the tree). This is the key deduplication decision at
 * the *dependency graph* level (separate from, but complementary to, the
 * content-addressable store's deduplication at the *storage* level):
 *
 *   - If ten different packages all depend on `debug@^4.0.0`, and it
 *     resolves to `debug@4.3.4` everywhere, we resolve/fetch/store
 *     metadata for `debug@4.3.4` exactly once, and every dependent simply
 *     references the same node key.
 *   - If two packages need incompatible ranges (`debug@^2` vs `debug@^4`),
 *     they naturally resolve to two different node keys (`debug@2.6.9`,
 *     `debug@4.3.4`) and both are kept — this mirrors real npm/pnpm
 *     behavior (nested resolution, no phantom hoisting).
 *
 * Peer dependencies are NOT auto-added as regular dependencies. Instead we
 * record them on the node and validate them against the set of packages
 * that would actually be reachable (ancestor chain to the workspace root),
 * matching how Node module resolution + pnpm's peer resolution behaves:
 * a peer dep is satisfied by whatever version the *consumer* of the
 * package with the peer dep can see.
 */
export class Resolver {
  constructor({
    registryClient,
    offline = false,
    preferOffline = false,
    workspaceMembers = null,
    gitResolver = null,
    store = null,
    interactive = true,
  }) {
    this.registryClient = registryClient;
    this.offline = offline;
    this.preferOffline = preferOffline;
    /** @type {Map<string, {name, dir, manifest}>|null} name -> workspace member, when resolving inside a monorepo */
    this.workspaceMembers = workspaceMembers;
    this.gitResolver = gitResolver;
    /** @type {import('../store/store.js').Store|null} needed for the
     * network-instability fallback: if the registry is unreachable but a
     * version of this package was downloaded before (for this project or
     * any other), fall back to it instead of hard-failing. */
    this.store = store;
    /** whether the network-instability fallback may prompt interactively
     * when multiple cached versions are available (set to false for
     * non-interactive/CI use, which auto-picks the newest cached version) */
    this.interactive = interactive;
    /** @type {Map<string, ResolvedNode>} key = `${name}@${version}` */
    this.nodes = new Map();
    /** memoize name+range -> chosen version, to avoid re-resolving identical ranges */
    this._rangeCache = new Map();
    this.warnings = [];
    /** names the network-fallback already reported this run, so we don't
     * spam the same "network unstable" message once per dependency edge */
    this._networkFallbackReported = new Set();
  }

  async resolveProject(manifest, { includeDev = true, includeOptional = true } = {}) {
    const rootDeps = {
      ...(manifest.dependencies || {}),
      ...(includeDev ? manifest.devDependencies || {} : {}),
    };
    const optionalDeps = manifest.optionalDependencies || {};

    const directEdges = {};
    for (const [name, spec] of Object.entries(rootDeps)) {
      const key = await this._resolveDependency(name, spec, { optional: false, path: [manifest.name || 'root'] });
      if (key) directEdges[name] = key;
    }
    if (includeOptional) {
      for (const [name, spec] of Object.entries(optionalDeps)) {
        if (directEdges[name]) continue;
        const key = await this._resolveDependency(name, spec, { optional: true, path: [manifest.name || 'root'] });
        if (key) directEdges[name] = key;
      }
    }

    return { directEdges, nodes: this.nodes, warnings: this.warnings };
  }

  async _resolveDependency(name, spec, { optional, path: chain }) {
    const kind = classifySpecifier(spec);

    if (kind !== 'range' && kind !== 'alias') {
      // git / tarball / file / link / workspace / github-shorthand specifiers
      // are architecturally supported (see registry/sources.js) but for the
      // MVP we resolve them via a pluggable source resolver.
      return this._resolveNonRegistry(name, spec, kind, { optional, path: chain });
    }

    let realName = name;
    let range = spec;
    if (kind === 'alias') {
      // npm:realName@range
      const m = spec.match(/^npm:(@?[^@]+(?:\/[^@]+)?)@(.+)$/) || spec.match(/^npm:(@?[^@]+(?:\/[^@]+)?)$/);
      if (m) {
        realName = m[1];
        range = m[2] || 'latest';
      }
    }

    const cacheKey = `${realName}@${range}`;
    if (this._rangeCache.has(cacheKey)) {
      return this._rangeCache.get(cacheKey);
    }

    let metadataUsedNetworkFallback = false;
    let metadata;
    try {
      metadata = await this.registryClient.getPackageMetadata(realName, {
        offline: this.offline,
        preferOffline: this.preferOffline,
        onNetworkFallback: () => {
          metadataUsedNetworkFallback = true;
        },
      });
    } catch (err) {
      // Genuine network unreachability (not "package doesn't exist" or
      // explicit --offline with nothing cached): if we've downloaded ANY
      // version of this package before, on this machine, for this project
      // or any other, use it instead of failing the whole install. This
      // is deliberately separate from --offline/--prefer-offline: the
      // user didn't ask to work offline, the network just isn't
      // cooperating right now, and hard-failing when a perfectly usable
      // cached copy exists is worse than proceeding with a clear notice.
      if (err instanceof RegistryUnreachableError && this.store) {
        const fallbackKey = await this._resolveFromCacheOnNetworkFailure(realName, range, { optional, path: chain });
        if (fallbackKey !== undefined) {
          this._rangeCache.set(cacheKey, fallbackKey);
          return fallbackKey;
        }
      }
      if (optional) {
        this.warnings.push(`Skipping optional dependency "${name}": ${err.message}`);
        return null;
      }
      throw err;
    }

    const versions = Object.keys(metadata.versions || {});
    let target = range === 'latest' ? metadata['dist-tags']?.latest : maxSatisfying(versions, range);
    if (!target && metadata['dist-tags']?.[range]) target = metadata['dist-tags'][range];
    if (!target) {
      const err = new Error(`No version of "${realName}" satisfies "${range}" (available: ${versions.slice(-5).join(', ')})`);
      if (optional) {
        this.warnings.push(`Skipping optional dependency "${name}": ${err.message}`);
        this._rangeCache.set(cacheKey, null);
        return null;
      }
      throw err;
    }

    const versionMeta = metadata.versions[target];
    const key = `${realName}@${target}`;

    if (metadataUsedNetworkFallback && !this._networkFallbackReported.has(realName)) {
      log.offline(`Network unstable — couldn't reach the registry for "${realName}". Using previously cached info: resolved to ${key}${target !== undefined ? ' (already downloaded on this machine)' : ''}.`);
      this._networkFallbackReported.add(realName);
    }

    // Platform (os/cpu) gating — packages like `fsevents` declare os:["darwin"].
    const platformOk = checkPlatform(versionMeta);
    if (!platformOk.ok) {
      this.warnings.push(`Skipping "${key}": ${platformOk.reason}`);
      this._rangeCache.set(cacheKey, null);
      return null;
    }
    const enginesOk = checkEngines(versionMeta);
    if (!enginesOk.ok) {
      this.warnings.push(`"${key}" expects ${enginesOk.reason} (current: node ${process.version}) — continuing, but this may not work correctly.`);
    }

    this._rangeCache.set(cacheKey, key);

    if (this.nodes.has(key)) {
      // Already fully resolved (or in progress) elsewhere in the graph —
      // this is the dedup win: we do not re-walk its subtree again.
      return key;
    }

    if (chain.includes(key)) {
      // Circular dependency (e.g. A -> B -> A). Register a stub now; the
      // in-progress resolution higher up the stack will fill it in.
      return key;
    }

    const node = {
      name: realName,
      alias: realName === name ? undefined : name,
      version: target,
      resolved: versionMeta.dist?.tarball,
      integrity: versionMeta.dist?.integrity || (versionMeta.dist?.shasum ? `sha1-${versionMeta.dist.shasum}` : undefined),
      dependencies: {},
      optionalDependencies: {},
      peerDependencies: versionMeta.peerDependencies || {},
      peerDependenciesMeta: versionMeta.peerDependenciesMeta || {},
      hasInstallScripts: !!(versionMeta.scripts && (versionMeta.scripts.preinstall || versionMeta.scripts.install || versionMeta.scripts.postinstall)),
      bin: versionMeta.bin,
      optional,
      source: 'registry',
    };
    this.nodes.set(key, node); // insert before recursing to correctly break cycles

    const deps = versionMeta.dependencies || {};
    for (const [depName, depSpec] of Object.entries(deps)) {
      try {
        const depKey = await this._resolveDependency(depName, depSpec, { optional: false, path: [...chain, key] });
        if (depKey) node.dependencies[depName] = depKey;
      } catch (err) {
        throw new Error(`Failed resolving dependency "${depName}" of "${key}": ${err.message}`);
      }
    }

    const optDeps = versionMeta.optionalDependencies || {};
    for (const [depName, depSpec] of Object.entries(optDeps)) {
      const depKey = await this._resolveDependency(depName, depSpec, { optional: true, path: [...chain, key] });
      if (depKey) node.optionalDependencies[depName] = depKey;
    }

    return key;
  }

  async _resolveNonRegistry(name, spec, kind, { optional, path: chain }) {
    // Extension point documented in docs/ARCHITECTURE.md#alternate-sources.
    if (kind === 'file' || kind === 'link') {
      const key = `${name}@${spec}`;
      this.nodes.set(key, {
        name,
        version: spec,
        resolved: spec,
        integrity: undefined,
        dependencies: {},
        optionalDependencies: {},
        peerDependencies: {},
        peerDependenciesMeta: {},
        source: kind, // 'file' | 'link'
        optional,
      });
      return key;
    }

    if (kind === 'workspace') {
      return this._resolveWorkspaceDependency(name, spec, { optional, path: chain });
    }

    if (kind === 'git' || kind === 'github-shorthand') {
      return this._resolveGitDependency(name, spec, { optional, path: chain });
    }

    this.warnings.push(`"${name}": specifier "${spec}" (${kind}) is not yet implemented — see docs/ARCHITECTURE.md#alternate-sources.`);
    return null;
  }

  /**
   * `"workspace:*"`, `"workspace:^1.0.0"`, `"workspace:~1.0.0"` — the
   * dependency's exact version doesn't matter for resolution purposes: a
   * workspace reference ALWAYS resolves to the sibling member's live
   * source directory, never a store/registry copy, because the whole
   * point is that editing the sibling's code should be immediately
   * visible without republishing. The version range after `workspace:` is
   * only used (elsewhere, at publish time) to decide what to rewrite the
   * dependency to in a published tarball — irrelevant for local installs,
   * so we don't even validate it here.
   */
  /**
   * Network-instability fallback. Called only when the registry itself
   * could not be reached (not for a 404/"package doesn't exist", and not
   * when --offline was explicitly requested — that path is handled
   * earlier, in RegistryClient itself, via its own metadata cache).
   *
   * Returns:
   *   - a resolved node key, if a usable cached version was found
   *   - `null` if the dependency was optional and skipped
   *   - `undefined` if there's nothing cached at all, meaning the caller
   *     should fall through to its normal (throwing) error handling
   */
  async _resolveFromCacheOnNetworkFailure(name, range, { optional, path: chain }) {
    const cached = await this.store.listCachedVersions(name);
    if (cached.length === 0) {
      return undefined; // nothing to fall back to — let the real error surface
    }

    cached.sort((a, b) => compare(b.version, a.version));
    let chosen;

    if (cached.length === 1) {
      chosen = cached[0];
      if (!this._networkFallbackReported.has(name)) {
        log.offline(`Network unstable — "${name}" couldn't be resolved against the registry. Using the version already downloaded on this machine: ${name}@${chosen.version}.`);
        this._networkFallbackReported.add(name);
      }
    } else if (this.interactive) {
      log.offline(`Network unstable while resolving "${name}" (requested "${range}"). Multiple versions are already downloaded on this machine:`);
      const choice = await choose(`Which version of "${name}" would you like to use?`, cached.map((c) => c.version), 0);
      chosen = cached.find((c) => c.version === choice);
    } else {
      chosen = cached[0];
      if (!this._networkFallbackReported.has(name)) {
        log.offline(`Network unstable — "${name}" has ${cached.length} cached versions; using the newest, ${chosen.version} (non-interactive mode).`);
        this._networkFallbackReported.add(name);
      }
    }

    const key = `${name}@${chosen.version}`;
    if (this.nodes.has(key)) return key;
    if (chain.includes(key)) return key;

    const contentDir = this.store.packageContentDir(chosen.integrity);
    let pkgJson = {};
    try {
      pkgJson = JSON.parse(await fsp.readFile(path.join(contentDir, 'package.json'), 'utf8'));
    } catch {
      /* fall back to a minimal node if the cached package.json is unreadable */
    }

    const node = {
      name,
      version: chosen.version,
      resolved: undefined, // no network round-trip happened, so no tarball URL is known — harmless, since the content is already in the store
      integrity: chosen.integrity,
      dependencies: {},
      optionalDependencies: {},
      peerDependencies: pkgJson.peerDependencies || {},
      peerDependenciesMeta: pkgJson.peerDependenciesMeta || {},
      hasInstallScripts: !!(pkgJson.scripts && (pkgJson.scripts.preinstall || pkgJson.scripts.install || pkgJson.scripts.postinstall)),
      bin: pkgJson.bin,
      optional,
      source: 'registry',
      resolvedOffline: true,
    };
    this.nodes.set(key, node);

    const deps = pkgJson.dependencies || {};
    for (const [depName, depSpec] of Object.entries(deps)) {
      const depKey = await this._resolveDependency(depName, depSpec, { optional: false, path: [...chain, key] });
      if (depKey) node.dependencies[depName] = depKey;
    }
    const optDeps = pkgJson.optionalDependencies || {};
    for (const [depName, depSpec] of Object.entries(optDeps)) {
      const depKey = await this._resolveDependency(depName, depSpec, { optional: true, path: [...chain, key] });
      if (depKey) node.optionalDependencies[depName] = depKey;
    }

    return key;
  }

  async _resolveWorkspaceDependency(name, spec, { optional, path: chain }) {
    if (!this.workspaceMembers || !this.workspaceMembers.has(name)) {
      const err = new Error(
        `"${name}": "${spec}" refers to a workspace member, but no workspace member named "${name}" was found. Check the "workspaces" field in the root package.json.`
      );
      if (optional) {
        this.warnings.push(err.message);
        return null;
      }
      throw err;
    }
    const member = this.workspaceMembers.get(name);
    const key = `${name}@workspace:${member.dir}`;
    if (this.nodes.has(key)) return key;
    if (chain.includes(key)) return key; // workspace<->workspace cycle guard

    const node = {
      name,
      version: member.manifest.version || '0.0.0',
      resolved: member.dir,
      integrity: undefined,
      dependencies: {},
      optionalDependencies: {},
      peerDependencies: member.manifest.peerDependencies || {},
      peerDependenciesMeta: member.manifest.peerDependenciesMeta || {},
      source: 'workspace',
      optional,
      hasInstallScripts: !!(member.manifest.scripts && (member.manifest.scripts.preinstall || member.manifest.scripts.install || member.manifest.scripts.postinstall)),
    };
    this.nodes.set(key, node);

    const deps = { ...(member.manifest.dependencies || {}), ...(member.manifest.devDependencies || {}) };
    for (const [depName, depSpec] of Object.entries(deps)) {
      const depKey = await this._resolveDependency(depName, depSpec, { optional: false, path: [...chain, key] });
      if (depKey) node.dependencies[depName] = depKey;
    }
    const optDeps = member.manifest.optionalDependencies || {};
    for (const [depName, depSpec] of Object.entries(optDeps)) {
      const depKey = await this._resolveDependency(depName, depSpec, { optional: true, path: [...chain, key] });
      if (depKey) node.optionalDependencies[depName] = depKey;
    }
    return key;
  }

  /**
   * Git-sourced dependency. Delegates the clone/tarball/CAS-publish work
   * to GitResolver (src/resolver/gitResolver.js), then wraps the result
   * in exactly the same node shape a registry resolution produces —
   * including recursively resolving the cloned package's OWN
   * dependencies from its package.json, same as any other source.
   */
  async _resolveGitDependency(name, spec, { optional, path: chain }) {
    if (!this.gitResolver) {
      const msg = `"${name}": git dependency "${spec}" requires network access and a git resolver, which wasn't configured for this resolution.`;
      if (optional) {
        this.warnings.push(msg);
        return null;
      }
      throw new Error(msg);
    }
    let result;
    try {
      result = await this.gitResolver.resolve(name, spec);
    } catch (err) {
      if (optional) {
        this.warnings.push(`Skipping optional git dependency "${name}": ${err.message}`);
        return null;
      }
      throw err;
    }

    const key = `${name}@${result.resolvedRef}`;
    if (this.nodes.has(key)) return key;
    if (chain.includes(key)) return key;

    const node = {
      name,
      version: result.resolvedVersion,
      resolved: result.resolvedRef,
      integrity: result.integrity,
      dependencies: {},
      optionalDependencies: {},
      peerDependencies: result.manifest.peerDependencies || {},
      peerDependenciesMeta: result.manifest.peerDependenciesMeta || {},
      source: 'git',
      optional,
      hasInstallScripts: !!(result.manifest.scripts && (result.manifest.scripts.prepare || result.manifest.scripts.install || result.manifest.scripts.postinstall)),
    };
    this.nodes.set(key, node);

    const deps = result.manifest.dependencies || {};
    for (const [depName, depSpec] of Object.entries(deps)) {
      const depKey = await this._resolveDependency(depName, depSpec, { optional: false, path: [...chain, key] });
      if (depKey) node.dependencies[depName] = depKey;
    }
    return key;
  }
}

function checkPlatform(versionMeta) {
  const osList = versionMeta.os;
  const cpuList = versionMeta.cpu;
  if (Array.isArray(osList) && osList.length) {
    const negated = osList.every((o) => o.startsWith('!'));
    const platform = os.platform();
    const match = osList.includes(platform);
    const excluded = osList.includes(`!${platform}`);
    if ((negated && excluded) || (!negated && !match)) {
      return { ok: false, reason: `unsupported OS (requires ${osList.join(', ')}, current: ${platform})` };
    }
  }
  if (Array.isArray(cpuList) && cpuList.length) {
    const arch = os.arch();
    const negated = cpuList.every((c) => c.startsWith('!'));
    const match = cpuList.includes(arch);
    const excluded = cpuList.includes(`!${arch}`);
    if ((negated && excluded) || (!negated && !match)) {
      return { ok: false, reason: `unsupported CPU arch (requires ${cpuList.join(', ')}, current: ${arch})` };
    }
  }
  return { ok: true };
}

function checkEngines(versionMeta) {
  const engines = versionMeta.engines;
  if (!engines?.node) return { ok: true };
  try {
    if (!semver.satisfies(process.version, engines.node)) {
      return { ok: false, reason: `node ${engines.node}` };
    }
  } catch {
    /* best-effort */
  }
  return { ok: true };
}
