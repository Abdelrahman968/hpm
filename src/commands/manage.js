import { log, banner, box } from '../utils/log.js';
import { ask, choose, confirm, closePrompt } from '../utils/prompt.js';
import { cmdAdd } from './add.js';
import { cmdRemove } from './remove.js';
import { cmdUpdate } from './update.js';
import { cmdOutdated } from './outdated.js';
import { cmdList } from './list.js';
import { cmdRun } from './run.js';
import { cmdDoctor } from './doctor.js';
import { cmdStoreStatus, cmdStoreUsage, cmdStorePrune } from './store.js';
import { cmdClean } from './clean.js';
import chalk from 'chalk';

const MENU = [
  { label: 'Add a package', handler: handleAdd },
  { label: 'Remove a package', handler: handleRemove },
  { label: 'Update dependencies to latest', handler: (root) => cmdUpdate(root) },
  { label: 'Show outdated dependencies', handler: (root) => cmdOutdated(root) },
  { label: 'Show dependency tree', handler: (root) => cmdList(root, { depth: 1 }) },
  { label: 'Run a package.json script', handler: handleRun },
  { label: 'Store status', handler: () => cmdStoreStatus() },
  { label: 'Store disk usage / dedup savings', handler: () => cmdStoreUsage() },
  { label: 'Prune unreferenced store entries', handler: () => cmdStorePrune() },
  { label: 'Clean & reinstall (wipe node_modules)', handler: (root) => cmdClean(root, { yes: false }) },
  { label: 'Run diagnostics (doctor)', handler: () => cmdDoctor() },
  { label: 'Exit', handler: null },
];

export async function cmdManage(projectRoot) {
  banner('hpm manage');
  log.dim('An interactive menu for the things you reach for most often. Ctrl+C to exit anytime.\n');

  let running = true;
  while (running) {
    const labels = MENU.map((m) => m.label);
    const choice = await choose('What would you like to do?', labels, 0);
    const entry = MENU.find((m) => m.label === choice);

    if (!entry || entry.handler === null) {
      running = false;
      break;
    }

    log.blank();
    try {
      await entry.handler(projectRoot);
    } catch (err) {
      log.error(`That action failed: ${err.message}`);
    }
    log.blank();

    const again = await confirm('Do something else?', true);
    if (!again) running = false;
  }

  await closePrompt();
  log.dim('Goodbye.');
}

async function handleAdd(projectRoot) {
  const spec = await ask('Package name (e.g. express or express@5.1.0)');
  if (!spec) {
    log.warn('No package name given, skipping.');
    return;
  }
  const asDev = await confirm('Save as a devDependency?', false);
  await cmdAdd(projectRoot, [spec], { dev: asDev });
}

async function handleRemove(projectRoot) {
  const spec = await ask('Package name to remove');
  if (!spec) {
    log.warn('No package name given, skipping.');
    return;
  }
  await cmdRemove(projectRoot, [spec]);
}

async function handleRun(projectRoot) {
  await cmdRun(projectRoot, undefined, []); // no script name -> lists available scripts
  const script = await ask('Script name to run (blank to cancel)');
  if (!script) return;
  await cmdRun(projectRoot, script, []);
}
