#!/usr/bin/env node
import { Command } from 'commander';
import path from 'node:path';
import { setLogLevel, log } from '../src/utils/log.js';
import { bannerText, fullHelpText, VERSION } from '../src/cli/helpText.js';

import { cmdInit } from '../src/commands/init.js';
import { cmdInstall } from '../src/commands/install.js';
import { cmdAdd } from '../src/commands/add.js';
import { cmdRemove } from '../src/commands/remove.js';
import { cmdUpdate } from '../src/commands/update.js';
import { cmdOutdated } from '../src/commands/outdated.js';
import { cmdList } from '../src/commands/list.js';
import { cmdRun, cmdExec } from '../src/commands/run.js';
import { cmdWhy } from '../src/commands/why.js';
import { cmdInfo } from '../src/commands/info.js';
import { cmdSearch } from '../src/commands/search.js';
import { cmdClean } from '../src/commands/clean.js';
import { cmdLicenses } from '../src/commands/licenses.js';
import { cmdAudit } from '../src/commands/audit.js';
import { cmdCompletion } from '../src/commands/completion.js';
import { cmdPublish } from '../src/commands/publish.js';
import { cmdNodeList, cmdNodeInstall, cmdNodeUse, cmdNodeCurrent, cmdNodeUninstall } from '../src/commands/node.js';
import { cmdManage } from '../src/commands/manage.js';
import { cmdVersion } from '../src/commands/version.js';
import { cmdStorePath, cmdStoreStatus, cmdStorePrune, cmdStoreUsage, cmdCacheClean } from '../src/commands/store.js';
import { cmdConfigGet, cmdConfigSet } from '../src/commands/config.js';
import { cmdDoctor } from '../src/commands/doctor.js';

const program = new Command();
const cwd = process.cwd();

program
  .name('hpm')
  .description('A modern JavaScript package manager: npm UX, pnpm/Yarn-inspired architecture')
  .version(VERSION, '-v, --version', 'print the hpm version and exit')
  .option('--verbose', 'verbose logging')
  .option('--silent', 'suppress non-essential output')
  .addHelpText('beforeAll', bannerText())
  .hook('preAction', (thisCmd) => {
    const opts = thisCmd.optsWithGlobals();
    setLogLevel(opts.silent ? 'silent' : opts.verbose ? 'verbose' : 'info');
  });

program
  .command('help [command]')
  .description('show a categorized command reference (or help for one command)')
  .action((command) => {
    if (command) {
      const target = program.commands.find((c) => c.name() === command || c.aliases().includes(command));
      if (target) {
        target.outputHelp();
        return;
      }
      log.warn(`Unknown command "${command}".`);
    }
    log.raw(fullHelpText());
  });

program
  .command('init')
  .description('create a new package.json (interactive prompts by default)')
  .option('-y, --yes', 'skip prompts and accept all defaults')
  .action(async (opts) => cmdInit(cwd, opts));

const installCmd = program
  .command('install')
  .alias('i')
  .description('install dependencies from package.json / hpm-lock.yaml')
  .option('--offline', 'do not touch the network; fail if a package is not already in the store')
  .option('--prefer-offline', 'prefer cached metadata/store contents, only hit network if missing')
  .option('--ignore-scripts', 'do not run lifecycle scripts')
  .option('--force', 'ignore the lockfile and re-resolve from package.json ranges')
  .action(async (opts) => cmdInstall(cwd, opts));

program
  .command('add <specs...>')
  .description('add one or more packages to dependencies and install')
  .option('-D, --dev', 'save to devDependencies')
  .option('-O, --optional', 'save to optionalDependencies')
  .option('-E, --exact', 'pin the exact resolved version instead of a ^range')
  .option('--offline', 'do not touch the network')
  .option('--ignore-scripts', 'do not run lifecycle scripts')
  .action(async (specs, opts) => cmdAdd(cwd, specs, opts));

program
  .command('remove <names...>')
  .alias('rm')
  .alias('uninstall')
  .description('remove one or more packages and reinstall')
  .action(async (names, opts) => cmdRemove(cwd, names, opts));

program
  .command('update')
  .alias('up')
  .alias('upgrade')
  .description('re-resolve dependency ranges to their newest satisfying versions')
  .action(async (opts) => cmdUpdate(cwd, opts));

program
  .command('outdated')
  .description('list dependencies that have newer versions available')
  .action(async () => cmdOutdated(cwd));

program
  .command('list')
  .alias('ls')
  .description('print the resolved dependency tree')
  .option('--depth <n>', 'how many levels deep to print', (v) => Number(v), 0)
  .option('--all', 'print the full tree')
  .action(async (opts) => cmdList(cwd, opts));

program
  .command('run [script] [args...]')
  .description("run a script from package.json's \"scripts\" field (no argument: list scripts)")
  .allowUnknownOption(true)
  .action(async (script, args) => cmdRun(cwd, script, args || []));

program
  .command('exec <command...>')
  .description('run an arbitrary command with node_modules/.bin on PATH')
  .allowUnknownOption(true)
  .action(async (commandParts) => cmdExec(cwd, commandParts.join(' ')));

program
  .command('why <package>')
  .description('explain why a package is installed and show store deduplication')
  .action(async (pkg) => cmdWhy(cwd, pkg));

program
  .command('view <package> [field]')
  .alias('info')
  .description('show registry metadata for a package, optionally a single field (e.g. version, license)')
  .action(async (pkg, field) => cmdInfo(pkg, field));

program
  .command('search <term>')
  .description('search the registry for packages')
  .option('--size <n>', 'number of results to show', (v) => Number(v), 10)
  .action(async (term, opts) => cmdSearch(term, opts));

program
  .command('licenses')
  .description("summarize every installed package's license")
  .option('--json', 'print machine-readable JSON instead of a table')
  .action(async (opts) => cmdLicenses(cwd, opts));

program
  .command('audit')
  .description('check resolved dependencies against the npm security advisory database')
  .option('--json', 'print machine-readable JSON instead of a table')
  .action(async (opts) => cmdAudit(cwd, opts));

program
  .command('completion [shell]')
  .description('print a shell completion script (bash or zsh)')
  .action(async (shell) => cmdCompletion(shell));

program
  .command('publish')
  .description('pack and publish the current package (safe by default: preview + confirmation + auth required)')
  .option('--dry-run', 'pack and preview only, never publish')
  .option('--tag <tag>', 'dist-tag to publish under', 'latest')
  .option('-y, --yes', 'skip the confirmation prompt (still requires an auth token)')
  .action(async (opts) => cmdPublish(cwd, opts));

const nodeCmd = program.command('node').description('manage Node.js versions (built-in, nvm/n-style)');
nodeCmd
  .command('list')
  .alias('ls')
  .description('list installed Node.js versions')
  .option('--remote', 'list versions available to install from nodejs.org')
  .action(async (opts) => cmdNodeList(opts));
nodeCmd
  .command('install <version>')
  .alias('i')
  .description('download and install a Node.js version (e.g. 20, 20.11.0, lts, latest)')
  .action(async (version) => cmdNodeInstall(version));
nodeCmd
  .command('use <version>')
  .description('switch the active Node.js version')
  .action(async (version) => cmdNodeUse(version));
nodeCmd
  .command('current')
  .description('print the currently active hpm-managed Node.js version')
  .action(async () => cmdNodeCurrent());
nodeCmd
  .command('uninstall <version>')
  .alias('rm')
  .description('remove an installed Node.js version')
  .action(async (version) => cmdNodeUninstall(version));

program
  .command('clean')
  .description('remove node_modules + lockfile and reinstall from scratch (store is untouched)')
  .option('-y, --yes', 'skip the confirmation prompt')
  .option('--no-reinstall', 'only delete, do not reinstall afterward')
  .action(async (opts) => cmdClean(cwd, opts));

program
  .command('manage')
  .description('interactive menu for the most common tasks (add/remove/update/doctor/…)')
  .action(async () => cmdManage(cwd));

program
  .command('version')
  .description('print detailed version and environment info (node, registry, store)')
  .action(async () => cmdVersion());

const storeCmd = program.command('store').description('manage the global content-addressable store');
storeCmd.command('path').description('print the store directory').action(cmdStorePath);
storeCmd.command('status').description('print store health/summary').action(cmdStoreStatus);
storeCmd.command('usage').description('print disk usage and dedup savings').action(cmdStoreUsage);
storeCmd.command('prune').description('remove store entries unreferenced by any known project').action(cmdStorePrune);

program.command('cache').description('manage the metadata cache').command('clean').description('clear the metadata cache').action(cmdCacheClean);

const configCmd = program.command('config').description('get/set hpm configuration (~/.hpmrc)');
configCmd
  .command('get [key]')
  .description('print a config value (or all values)')
  .action(async (key) => cmdConfigGet(key));
configCmd
  .command('set <key> <value>')
  .description('set a config value')
  .action(async (key, value) => cmdConfigSet(key, value));

program
  .command('doctor')
  .description('diagnose your hpm environment')
  .action(async () => cmdDoctor());

program.parseAsync(process.argv).catch((err) => {
  log.error(err.stack || err.message);
  process.exitCode = 1;
});
