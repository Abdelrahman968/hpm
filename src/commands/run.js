import path from 'node:path';
import { spawn } from 'node:child_process';
import { readManifest } from '../utils/manifest.js';
import { log, printFriendlyError } from '../utils/log.js';
import { IS_WINDOWS, pathExists } from '../utils/fsUtils.js';

export async function cmdRun(projectRoot, scriptName, extraArgs = []) {
  const manifest = await readManifest(projectRoot);
  const scripts = manifest.scripts || {};

  if (!scriptName) {
    log.raw('Available scripts:');
    for (const [name, cmd] of Object.entries(scripts)) {
      log.raw(`  ${name}\n    ${cmd}`);
    }
    return;
  }

  if (!scripts[scriptName]) {
    printFriendlyError({
      title: `Missing script: "${scriptName}"`,
      reason: `package.json does not define a "${scriptName}" script.`,
      suggestions: ['hpm run   (with no arguments, to list available scripts)'],
    });
    process.exitCode = 1;
    return;
  }

  const command = `${scripts[scriptName]}${extraArgs.length ? ' ' + extraArgs.join(' ') : ''}`;
  await execWithProjectBin(projectRoot, command, scriptName);
}

export async function cmdExec(projectRoot, command) {
  if (!command) {
    log.error('Usage: hpm exec <command> [args...]');
    process.exitCode = 1;
    return;
  }
  await execWithProjectBin(projectRoot, command, command.split(' ')[0]);
}

function execWithProjectBin(projectRoot, command, label) {
  return new Promise((resolve) => {
    const binDir = path.join(projectRoot, 'node_modules', '.bin');
    const env = {
      ...process.env,
      PATH: `${binDir}${IS_WINDOWS ? ';' : ':'}${process.env.PATH}`,
    };
    log.step(`Running: ${command}`);
    const child = spawn(command, {
      cwd: projectRoot,
      env,
      shell: true,
      stdio: 'inherit',
    });
    child.on('error', (err) => {
      printFriendlyError({
        title: `Failed to run "${label}"`,
        reason: err.message,
      });
      process.exitCode = 1;
      resolve();
    });
    child.on('close', (code) => {
      process.exitCode = code ?? 0;
      resolve();
    });
  });
}
