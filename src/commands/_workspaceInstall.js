import path from 'node:path';
import { loadConfig } from '../config/config.js';
import { RegistryClient } from '../registry/registryClient.js';
import { Store } from '../store/store.js';
import { GitResolver } from '../resolver/gitResolver.js';
import { Resolver } from '../resolver/resolver.js';
import { materializeStore, reconcileGitIntegrities } from '../installer/installer.js';
import { Linker } from '../linker/linker.js';
import { Lockfile } from '../lockfile/lockfile.js';
import { discoverWorkspaces } from '../workspace/workspace.js';
import { log, box, isVerbose } from '../utils/log.js';
import { runLifecycleScript } from '../scripts/lifecycle.js';
import chalk from 'chalk';
import cliProgress from 'cli-progress';

/**
 * Workspace install
 * -------------------
 * The key architectural point: EVERY workspace member is resolved
 * against the SAME `Resolver` instance, so its `nodes` Map accumulates
 * across all members — a dependency needed by three different members at
 * the same version is resolved/fetched/stored exactly once, exactly the
 * same dedup guarantee that applies across separate projects on a
 * machine, just within one monorepo. The virtual store
 * (`node_modules/.hpm/`) lives once at the workspace ROOT; every member's
 * own `node_modules/` only gets symlinks for ITS direct dependencies,
 * pointing into that single shared virtual store — this is exactly how
 * pnpm workspaces link, and it's what makes `debug@4.x` needed by both
 * `packages/api` and `packages/web` physically exist on disk exactly
 * once, linked from two places.
 */
export async function runWorkspaceInstall({
  rootDir,
  manifest,
  offline = false,
  preferOffline = false,
  ignoreScripts = false,
  useLockfile = true,
  cliOverrides = {},
} = {}) {
  const startedAt = Date.now();
  const config = await loadConfig(cliOverrides);

  if (offline) {
    log.offline('Offline mode enabled — no network requests will be made. Only packages already available in the local store will be used.');
  } else if (preferOffline) {
    log.step('Prefer-offline mode: using the local store/cache first, network only for what is missing.');
  }

  const members = await discoverWorkspaces(rootDir, manifest.workspaces);
  if (members.length === 0) {
    log.warn('No workspace members matched the "workspaces" patterns in package.json.');
  } else {
    log.step(`Discovered ${members.length} workspace member(s): ${members.map((m) => m.name).join(', ')}`);
  }
  const memberMap = new Map(members.map((m) => [m.name, m]));

  const registryClient = new RegistryClient({
    registryUrl: config.registry(),
    cacheDir: config.cacheDir(),
    fetchRetries: Number(config.get('fetch-retries')),
    fetchTimeout: Number(config.get('fetch-timeout')),
  });
  const store = new Store({ storeDir: config.storeDir(), locksDir: config.locksDir() });
  await store.init();
  const gitResolver = new GitResolver({ store });

  const existingLockfile = await Lockfile.load(rootDir);

  let nodes;
  let rootDirectEdges = {};
  let memberDirectEdges = {};
  let warnings = [];

  if (existingLockfile && useLockfile && existingLockfile.workspaces) {
    log.step('Using hpm-lock.yaml (reproducible install, no re-resolution)');
    nodes = existingLockfile.toNodesMap();
    rootDirectEdges = { ...existingLockfile.root.dependencies, ...existingLockfile.root.devDependencies };
    for (const [name, entry] of Object.entries(existingLockfile.workspaces)) {
      memberDirectEdges[name] = { ...entry.dependencies, ...entry.devDependencies };
    }
  } else {
    log.step('Resolving dependencies across all workspace members...');
    const resolver = new Resolver({ registryClient, offline, preferOffline, workspaceMembers: memberMap, gitResolver, store, interactive: process.stdin.isTTY === true });

    if (manifest.dependencies || manifest.devDependencies) {
      const rootResult = await resolver.resolveProject(manifest, { includeDev: true, includeOptional: true });
      rootDirectEdges = rootResult.directEdges;
      warnings.push(...rootResult.warnings);
    }
    for (const member of members) {
      const result = await resolver.resolveProject(member.manifest, { includeDev: true, includeOptional: true });
      memberDirectEdges[member.name] = result.directEdges;
      warnings.push(...result.warnings);
    }
    nodes = resolver.nodes;
  }

  for (const w of warnings) log.warn(w);

  const verbose = isVerbose();
  const showProgressBar = nodes.size > 3 && !verbose;
  let progressBar;
  if (showProgressBar) {
    progressBar = new cliProgress.SingleBar(
      { format: `${chalk.cyan('→')} Installing |${chalk.cyan('{bar}')}| {percentage}% | {value}/{total} packages | {status}`, hideCursor: true, clearOnComplete: true },
      cliProgress.Presets.shades_classic
    );
    progressBar.start(nodes.size, 0, { status: 'starting...' });
  } else {
    log.step(`Fetching ${nodes.size} package${nodes.size === 1 ? '' : 's'} across the workspace (checking store first)...`);
  }

  const offlineHits = [];
  const { results, downloaded, reused, total } = await materializeStore({
    nodes,
    store,
    registryClient,
    gitResolver,
    offline,
    preferOffline,
    concurrency: Number(config.get('concurrency')),
    onProgress: ({ node, result, completed }) => {
      if (offline && result.fromCache) offlineHits.push(`${node.name}@${node.version}`);
      progressBar?.update(completed, { status: `${node.name}@${node.version}` });
    },
  });
  progressBar?.stop();
  reconcileGitIntegrities(nodes, results);
  log.dim(`${total} package${total === 1 ? '' : 's'} resolved — ${reused} from store, ${downloaded} downloaded`);

  log.step('Linking workspace...');
  const linker = new Linker({ store });
  const rootNodeModules = path.join(rootDir, 'node_modules');
  const virtualStoreDir = path.join(rootNodeModules, '.hpm');
  await linker.buildVirtualStore({ virtualStoreDir, nodes });
  await linker.linkDirect({ nodeModulesDir: rootNodeModules, virtualStoreDir, directEdges: rootDirectEdges, nodes });
  for (const member of members) {
    await linker.linkDirect({
      nodeModulesDir: path.join(member.dir, 'node_modules'),
      virtualStoreDir,
      directEdges: memberDirectEdges[member.name] || {},
      nodes,
    });
  }
  log.success(`node_modules linked for ${members.length} workspace member(s) + root`);

  const rootDevKeys = new Set(Object.keys(manifest.devDependencies || {}));
  const lockfile = Lockfile.fromWorkspaceResolution({
    registry: config.registry(),
    rootDir,
    rootDirectEdges,
    rootDevKeys,
    members,
    memberDirectEdges,
    nodes,
  });
  await lockfile.write(rootDir);
  log.success('hpm-lock.yaml written');

  if (!ignoreScripts && !config.get('ignore-scripts')) {
    const withScripts = [...nodes.entries()].filter(([, n]) => n.hasInstallScripts && (n.source === 'registry' || n.source === 'git'));
    if (withScripts.length) {
      log.step(`Running install scripts for ${withScripts.length} package(s)...`);
      for (const [key, node] of withScripts) {
        try {
          await runLifecycleScript({ projectRoot: rootDir, node, key });
        } catch (err) {
          log.warn(`Lifecycle script failed for ${key}: ${err.message}`);
        }
      }
    }
  }

  const elapsedMs = Date.now() - startedAt;
  const lines = [
    `${chalk.gray('Members:')}    ${members.length}`,
    `${chalk.gray('Packages:')}   ${nodes.size}`,
    `${chalk.gray('Downloaded:')} ${downloaded > 0 ? chalk.yellow(downloaded) : downloaded}`,
    `${chalk.gray('From store:')} ${chalk.green(reused)}`,
  ];
  if (offline) lines.push(`${chalk.gray('Mode:')}       ${chalk.magenta('offline')} (${offlineHits.length} used from local store)`);
  lines.push(`${chalk.gray('Time:')}       ${(elapsedMs / 1000).toFixed(1)}s`);
  box({ title: offline ? '📡 Offline workspace install complete' : '✔ Workspace install complete', lines, color: offline ? 'magenta' : 'green' });

  return { nodes, members, downloaded, reused, total, store, config };
}
