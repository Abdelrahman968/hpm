import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { tmpDir } from '../src/utils/fsUtils.js';

const CLI = path.resolve(new URL('../bin/hpm.js', import.meta.url).pathname);

/**
 * Same robust "wait for the actual prompt text" harness used in
 * tests/init.test.js — see that file for why fixed-delay timers are
 * flaky under parallel/CPU-contended test execution.
 */
function runInteractive(args, cwd, steps, env = {}, { timeoutMs = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...env },
    });
    let output = '';
    let stepIndex = 0;
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`Timed out waiting for prompt "${steps[stepIndex]?.waitFor}". Output so far:\n${output}`));
    }, timeoutMs);

    const tryAdvance = () => {
      while (stepIndex < steps.length) {
        const step = steps[stepIndex];
        if (!step.waitFor || output.includes(step.waitFor)) {
          child.stdin.write(step.answer + '\n');
          stepIndex++;
        } else {
          break;
        }
      }
      if (stepIndex >= steps.length) {
        child.stdin.end();
      }
    };

    child.stdout.on('data', (d) => {
      output += d.toString();
      tryAdvance();
    });
    child.stderr.on('data', (d) => {
      output += d.toString();
      tryAdvance();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, output });
    });
    setTimeout(tryAdvance, 50);
  });
}

test('hpm manage: view dependency tree then exit', { timeout: 30000 }, async () => {
  const fakeHome = await tmpDir('hpm-test-home-');
  const projectRoot = await tmpDir('hpm-test-manage-');
  await fsp.writeFile(
    path.join(projectRoot, 'package.json'),
    JSON.stringify({ name: 'manage-test', version: '1.0.0', dependencies: { 'is-odd': '3.0.1' } })
  );

  // First install normally so there's a lockfile for "show dependency tree" to read.
  await new Promise((resolve, reject) => {
    const install = spawn(process.execPath, [CLI, 'install'], {
      cwd: projectRoot,
      env: { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome },
    });
    install.on('close', (code) => (code === 0 ? resolve() : reject(new Error('install failed'))));
  });

  const steps = [
    { waitFor: 'What would you like to do?', answer: '5' }, // Show dependency tree
    { waitFor: 'Do something else?', answer: 'n' },
  ];
  const { code, output } = await runInteractive(['manage'], projectRoot, steps, { HOME: fakeHome, USERPROFILE: fakeHome });

  assert.equal(code, 0, `manage should exit cleanly; output:\n${output}`);
  assert.match(output, /manage-test@1\.0\.0/);
  assert.match(output, /is-odd@3\.0\.1/);
  assert.match(output, /Goodbye/);
});

test('hpm manage: add a package through the menu', { timeout: 60000 }, async () => {
  const fakeHome = await tmpDir('hpm-test-home-');
  const projectRoot = await tmpDir('hpm-test-manage-add-');
  await fsp.writeFile(path.join(projectRoot, 'package.json'), JSON.stringify({ name: 'manage-add-test', version: '1.0.0' }));

  const steps = [
    { waitFor: 'What would you like to do?', answer: '1' }, // Add a package
    { waitFor: 'Package name', answer: 'is-odd@3.0.1' },
    { waitFor: 'devDependency?', answer: 'n' },
    { waitFor: 'Do something else?', answer: 'n' },
  ];
  const { code, output } = await runInteractive(['manage'], projectRoot, steps, { HOME: fakeHome, USERPROFILE: fakeHome });

  assert.equal(code, 0, `manage should exit cleanly; output:\n${output}`);
  const manifest = JSON.parse(await fsp.readFile(path.join(projectRoot, 'package.json'), 'utf8'));
  assert.equal(manifest.dependencies['is-odd'], '3.0.1');
});
