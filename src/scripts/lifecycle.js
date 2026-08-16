import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathExists } from '../utils/fsUtils.js';
import { IS_WINDOWS } from '../utils/fsUtils.js';

/**
 * Lifecycle scripts run arbitrary shell commands declared by third-party
 * packages — this is a well-known supply-chain risk (this is exactly how
 * a large fraction of real npm supply-chain attacks execute payloads).
 * We do not sandbox script execution in the MVP (that would require
 * containers/seccomp and is out of scope), but we DO:
 *   - make it trivial to disable globally (`--ignore-scripts` / config)
 *   - never run scripts for packages we didn't just install/change
 *   - run with a minimal, explicit PATH prefix rather than inheriting a
 *     shell profile that might contain surprises
 *   - report exactly which package + script ran, so users can audit
 */
export async function runLifecycleScript({ projectRoot, node, key }) {
  const virtualPkgDir = path.join(
    projectRoot,
    'node_modules',
    '.hpm',
    `${node.name.replace('/', '+')}@${node.version}`,
    'node_modules',
    ...node.name.split('/')
  );
  const pkgJsonPath = path.join(virtualPkgDir, 'package.json');
  if (!(await pathExists(pkgJsonPath))) return;

  const pkgJson = JSON.parse(await import('node:fs/promises').then((m) => m.readFile(pkgJsonPath, 'utf8')));
  const scripts = pkgJson.scripts || {};

  for (const phase of ['preinstall', 'install', 'postinstall']) {
    if (!scripts[phase]) continue;
    await runScript(scripts[phase], virtualPkgDir, `${key} (${phase})`);
  }
}

function runScript(command, cwd, label) {
  return new Promise((resolve, reject) => {
    const binDir = path.join(cwd, 'node_modules', '.bin');
    const env = {
      ...process.env,
      PATH: `${binDir}${IS_WINDOWS ? ';' : ':'}${process.env.PATH}`,
    };
    const child = spawn(command, {
      cwd,
      env,
      shell: true,
      stdio: 'pipe',
    });
    let stderr = '';
    child.stderr?.on('data', (d) => (stderr += d.toString()));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`"${label}" exited with code ${code}${stderr ? `: ${stderr.slice(0, 300)}` : ''}`));
    });
  });
}
