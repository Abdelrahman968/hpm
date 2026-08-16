import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { tmpDir } from '../src/utils/fsUtils.js';

const CLI = path.resolve(new URL('../bin/hpm.js', import.meta.url).pathname);

/**
 * Simulates a real user answering prompts, but — unlike a fixed-delay
 * approach — waits for each expected prompt text to actually appear in
 * the child's output before sending the next answer. This is what makes
 * the test robust under CPU-contended CI/parallel test execution: a
 * fixed-timer approach (e.g. "wait 40ms then send the next line") is
 * exactly the kind of test that passes locally and flakes under load,
 * because the child process's actual prompt can legitimately take longer
 * to render than an arbitrary guessed delay. Waiting for the prompt text
 * itself has no such race: we only ever send an answer once we've
 * observed the question we're answering.
 */
function runInteractive(args, cwd, steps, { timeoutMs = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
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

    // Kick off in case the very first prompt is already there before any
    // 'data' event fires (unlikely, but keeps this deterministic).
    setTimeout(tryAdvance, 50);
  });
}

test('interactive init: full prompt flow produces a correct package.json', { timeout: 20000 }, async () => {
  const projectRoot = await tmpDir('hpm-test-init-');
  const steps = [
    { waitFor: 'Package name', answer: 'demo-app' },
    { waitFor: 'Version', answer: '3.2.1' },
    { waitFor: 'Description', answer: 'A demo application' },
    { waitFor: 'Entry point', answer: 'app.js' },
    { waitFor: 'Module type', answer: '2' }, // commonjs
    { waitFor: 'Test command', answer: 'node test.js' },
    { waitFor: 'Git repository', answer: 'https://github.com/me/demo-app' },
    { waitFor: 'Keywords', answer: 'demo, testing' },
    { waitFor: 'Author', answer: 'Jane Doe' },
    { waitFor: 'License', answer: '1' }, // MIT
    { waitFor: 'Is this OK?', answer: 'y' },
  ];

  const { code, output } = await runInteractive(['init'], projectRoot, steps);
  assert.equal(code, 0, `init should exit cleanly; output:\n${output}`);

  const pkgPath = path.join(projectRoot, 'package.json');
  const manifest = JSON.parse(await fsp.readFile(pkgPath, 'utf8'));

  assert.equal(manifest.name, 'demo-app');
  assert.equal(manifest.version, '3.2.1');
  assert.equal(manifest.description, 'A demo application');
  assert.equal(manifest.main, 'app.js');
  assert.equal(manifest.type, 'commonjs');
  assert.equal(manifest.scripts.test, 'node test.js');
  assert.equal(manifest.repository.url, 'https://github.com/me/demo-app');
  assert.deepEqual(manifest.keywords, ['demo', 'testing']);
  assert.equal(manifest.author, 'Jane Doe');
  assert.equal(manifest.license, 'MIT');

  assert.match(output, /package\.json preview/);
  assert.match(output, /Created/);
});

test('interactive init: declining the preview does NOT create package.json', { timeout: 20000 }, async () => {
  const projectRoot = await tmpDir('hpm-test-init-decline-');
  const steps = [
    { waitFor: 'Package name', answer: 'decline-app' },
    { waitFor: 'Version', answer: '' },
    { waitFor: 'Description', answer: '' },
    { waitFor: 'Entry point', answer: '' },
    { waitFor: 'Module type', answer: '1' },
    { waitFor: 'Test command', answer: '' },
    { waitFor: 'Git repository', answer: '' },
    { waitFor: 'Keywords', answer: '' },
    { waitFor: 'Author', answer: '' },
    { waitFor: 'License', answer: '2' },
    { waitFor: 'Is this OK?', answer: 'n' },
  ];

  const { code, output } = await runInteractive(['init'], projectRoot, steps);
  assert.equal(code, 0);
  assert.match(output, /Aborted/);

  const exists = await fsp
    .access(path.join(projectRoot, 'package.json'))
    .then(() => true)
    .catch(() => false);
  assert.equal(exists, false);
});

test('init --yes: skips all prompts and writes sensible defaults immediately', { timeout: 10000 }, async () => {
  const projectRoot = await tmpDir('hpm-test-init-yes-');
  const { code, output } = await new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, 'init', '--yes'], { cwd: projectRoot, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d.toString()));
    child.stderr.on('data', (d) => (out += d.toString()));
    child.on('close', (c) => resolve({ code: c, output: out }));
  });
  assert.equal(code, 0);
  assert.doesNotMatch(output, /Package name/, '--yes must not print any prompts');

  const manifest = JSON.parse(await fsp.readFile(path.join(projectRoot, 'package.json'), 'utf8'));
  assert.equal(manifest.version, '1.0.0');
  assert.equal(manifest.license, 'ISC');
  assert.equal(manifest.type, 'module');
});

test('init: refuses to overwrite an existing package.json', { timeout: 10000 }, async () => {
  const projectRoot = await tmpDir('hpm-test-init-existing-');
  await fsp.writeFile(path.join(projectRoot, 'package.json'), JSON.stringify({ name: 'already-here', version: '9.9.9' }));

  const { code, output } = await new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, 'init', '--yes'], { cwd: projectRoot, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d.toString()));
    child.stderr.on('data', (d) => (out += d.toString()));
    child.on('close', (c) => resolve({ code: c, output: out }));
  });
  assert.equal(code, 0);
  assert.match(output, /already exists/);

  const manifest = JSON.parse(await fsp.readFile(path.join(projectRoot, 'package.json'), 'utf8'));
  assert.equal(manifest.name, 'already-here', 'existing package.json must not be touched');
});
