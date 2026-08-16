import path from 'node:path';
import { loadConfig } from '../config/config.js';
import { RegistryClient } from '../registry/registryClient.js';
import { Store } from '../store/store.js';
import { Resolver } from '../resolver/resolver.js';
import { GitResolver } from '../resolver/gitResolver.js';
import { materializeStore, reconcileGitIntegrities } from '../installer/installer.js';
import { Linker } from '../linker/linker.js';
import { Lockfile } from '../lockfile/lockfile.js';
import { readManifest } from '../utils/manifest.js';
import { log, printFriendlyError, box, isVerbose } from '../utils/log.js';
import { runLifecycleScript } from '../scripts/lifecycle.js';
import { humanBytes, atomicWriteFile, pathExists } from '../utils/fsUtils.js';
import fsp from 'node:fs/promises';
import chalk from 'chalk';
import cliProgress from 'cli-progress';

/**
 * Full install pipeline:
 *   1. Load manifest (+ lockfile if present and not forcing re-resolve)
 *   2. Resolve dependency graph (semver -> exact versions)
 *   3. Materialize the CAS (download only what's missing)
 *   4. Link node_modules (virtual store + direct symlinks + bins)
 *   5. Write/refresh the lockfile
 *   6. Run lifecycle scripts (unless --ignore-scripts)
 */
export async function runInstall({
  projectRoot,
  offline = false,
  preferOffline = false,
  ignoreScripts = false,
  // `useLockfile`: reproducible installs (`hpm install` with no manifest
  // changes) reuse exactly the versions the lockfile pinned. Commands that
  // intentionally change the resolution (`add`, `remove`, `update`) pass
  // useLockfile:false to force fresh semver resolution.
  useLockfile = true,
  cliOverrides = {},
} = {}) {
  const manifest = await readManifest(projectRoot);

  // A "workspaces" field marks this package.json as a monorepo root —
  // dispatch to the workspace install pipeline (src/commands/_workspaceInstall.js),
  // which shares one resolved dependency graph + one virtual store across
  // every member instead of installing each member in isolation.
  if (manifest.workspaces) {
    const { runWorkspaceInstall } = await import('./_workspaceInstall.js');
    return runWorkspaceInstall({ rootDir: projectRoot, manifest, offline, preferOffline, ignoreScripts, useLockfile, cliOverrides });
  }

  const config = await loadConfig(cliOverrides);
  const startedAt = Date.now();

  if (offline) {
    log.offline(
      'Offline mode enabled — no network requests will be made. Only packages already available in the local store will be used.'
    );
  } else if (preferOffline) {
    log.step('Prefer-offline mode: using the local store/cache first, network only for what is missing.');
  }

  const registryClient = new RegistryClient({
    registryUrl: config.registry(),
    cacheDir: config.cacheDir(),
    fetchRetries: Number(config.get('fetch-retries')),
    fetchTimeout: Number(config.get('fetch-timeout')),
  });

  const store = new Store({ storeDir: config.storeDir(), locksDir: config.locksDir() });
  await store.init();
  const gitResolver = new GitResolver({ store });

  const existingLockfile = await Lockfile.load(projectRoot);
  let directEdges;
  let nodes;
  let warnings = [];

  const devNames = new Set(Object.keys(manifest.devDependencies || {}));

  if (existingLockfile && useLockfile) {
    log.step('Using hpm-lock.yaml (reproducible install, no re-resolution)');
    directEdges = { ...existingLockfile.root.dependencies, ...existingLockfile.root.devDependencies };
    nodes = existingLockfile.toNodesMap();
  } else {
    log.step('Resolving dependencies...');
    const resolver = new Resolver({ registryClient, offline, preferOffline, gitResolver, store, interactive: process.stdin.isTTY === true });
    const result = await resolver.resolveProject(manifest, { includeDev: true, includeOptional: true });
    directEdges = result.directEdges;
    nodes = result.nodes;
    warnings = result.warnings;
  }

  for (const w of warnings) log.warn(w);

  const verbose = isVerbose();
  const showProgressBar = nodes.size > 3 && !verbose;
  let progressBar;
  if (showProgressBar) {
    progressBar = new cliProgress.SingleBar(
      {
        format: `${chalk.cyan('→')} Installing |${chalk.cyan('{bar}')}| {percentage}% | {value}/{total} packages | {status}`,
        hideCursor: true,
        clearOnComplete: true,
      },
      cliProgress.Presets.shades_classic
    );
    progressBar.start(nodes.size, 0, { status: 'starting...' });
  } else {
    log.step(`Fetching ${nodes.size} package${nodes.size === 1 ? '' : 's'} (checking store first)...`);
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
      if (offline && result.fromCache) {
        offlineHits.push(`${node.name}@${node.version}`);
      }
      progressBar?.update(completed, { status: `${node.name}@${node.version}` });
    },
  });
  progressBar?.stop();
  reconcileGitIntegrities(nodes, results);

  log.dim(`${total} package${total === 1 ? '' : 's'} resolved — ${reused} from store, ${downloaded} downloaded`);
  if (offline && offlineHits.length) {
    const preview = offlineHits.slice(0, 12);
    const extra = offlineHits.length - preview.length;
    box({
      title: '📡 Offline install — used packages already on this machine',
      lines: [
        ...preview.map((p) => `${chalk.green('✔')} ${p}`),
        ...(extra > 0 ? [chalk.gray(`  … and ${extra} more`)] : []),
      ],
      color: 'magenta',
    });
  }

  log.step('Linking node_modules...');
  const linker = new Linker({ store });
  await linker.link({ projectRoot, directEdges, nodes });
  log.success('node_modules linked');

  const lockfile = Lockfile.fromResolution({
    registry: config.registry(),
    directEdges,
    devKeys: devNames,
    nodes,
  });
  await lockfile.write(projectRoot);
  log.success('hpm-lock.yaml written');

  if (!ignoreScripts && !config.get('ignore-scripts')) {
    await runLifecycleScripts(projectRoot, nodes, directEdges);
  }

  await recordKnownProject(config, projectRoot);

  const elapsedMs = Date.now() - startedAt;
  printInstallSummary({ totalNodes: nodes.size, total, downloaded, reused, offline, offlineHitCount: offlineHits.length, elapsedMs });

  return { nodes, directEdges, downloaded, reused, total, store, config };
}

function printInstallSummary({ totalNodes, total, downloaded, reused, offline, offlineHitCount, elapsedMs }) {
  const seconds = (elapsedMs / 1000).toFixed(1);
  const lines = [`${chalk.gray('Packages:')}   ${totalNodes}`];
  if (total > 0 || downloaded > 0 || reused > 0) {
    lines.push(
      `${chalk.gray('Downloaded:')} ${downloaded > 0 ? chalk.yellow(downloaded) : downloaded}`,
      `${chalk.gray('From store:')} ${chalk.green(reused)}`
    );
  }
  if (offline) {
    lines.push(`${chalk.gray('Mode:')}       ${chalk.magenta('offline')} (${offlineHitCount} used from local store)`);
  }
  lines.push(`${chalk.gray('Time:')}       ${seconds}s`);
  box({ title: offline ? '📡 Offline install complete' : '✔ Install complete', lines, color: offline ? 'magenta' : 'green' });
}

/**
 * Lightweight registry of "projects hpm has installed into on this
 * machine", used by `hpm why` to show cross-project sharing and by
 * `hpm store prune` to know which lockfiles to treat as still-referencing
 * the store (see store/gc.js).
 */
async function recordKnownProject(config, projectRoot) {
  const registryPath = path.join(config.storeDir(), '..', 'known-projects.json');
  let known = [];
  if (await pathExists(registryPath)) {
    try {
      known = JSON.parse(await fsp.readFile(registryPath, 'utf8'));
    } catch {
      known = [];
    }
  }
  if (!known.includes(projectRoot)) known.push(projectRoot);
  // Drop projects that no longer exist on disk to keep this self-cleaning.
  const alive = [];
  for (const p of known) {
    if (await pathExists(p)) alive.push(p);
  }
  await atomicWriteFile(registryPath, JSON.stringify(alive, null, 2));
}

async function runLifecycleScripts(projectRoot, nodes, directEdges) {
  // Run install-time scripts for packages that declare them, deepest-first
  // is ideal but for MVP we run in resolution order which is close enough
  // for the vast majority of real packages (native addon builders like
  // node-gyp-based ones only depend on their own sources).
  const withScripts = [...nodes.entries()].filter(([, n]) => n.hasInstallScripts && n.source === 'registry');
  if (withScripts.length === 0) return;
  log.step(`Running install scripts for ${withScripts.length} package(s)...`);
  for (const [key, node] of withScripts) {
    try {
      await runLifecycleScript({ projectRoot, node, key });
    } catch (err) {
      log.warn(`Lifecycle script failed for ${key}: ${err.message}`);
    }
  }
}
