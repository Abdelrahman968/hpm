import { test } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import os from 'node:os';
import { tmpDir } from '../src/utils/fsUtils.js';

const CLI = path.resolve(new URL('../bin/hpm.js', import.meta.url).pathname);

function runCli(args, cwd, env = {}) {
  const result = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
  if (result.status !== 0) {
    const err = new Error(`hpm ${args.join(' ')} exited with code ${result.status}`);
    err.stdout = result.stdout;
    err.stderr = result.stderr;
    throw err;
  }
  return (result.stdout || '') + (result.stderr || '');
}

test('--version and -v both print the bare version string', () => {
  const out1 = runCli(['--version'], process.cwd());
  const out2 = runCli(['-v'], process.cwd());
  assert.match(out1.trim(), /^\d+\.\d+\.\d+/);
  assert.equal(out1.trim(), out2.trim());
});

test('hpm version prints a detailed box (node, platform, registry, store)', { timeout: 30000 }, async () => {
  const fakeHome = await tmpDir('hpm-test-home-');
  const out = runCli(['version'], process.cwd(), { HOME: fakeHome, USERPROFILE: fakeHome });
  assert.match(out, /hpm v\d+\.\d+\.\d+/);
  assert.match(out, /Node\.js:/);
  assert.match(out, /Platform:/);
  assert.match(out, /Registry:/);
  assert.match(out, /Store:/);
});

test('hpm help prints a categorized command reference', () => {
  const out = runCli(['help'], process.cwd());
  assert.match(out, /Project setup/);
  assert.match(out, /Dependencies/);
  assert.match(out, /hpm init/);
  assert.match(out, /hpm manage/);
});

test("hpm --help includes the banner ahead of commander's own listing", () => {
  const out = runCli(['--help'], process.cwd());
  assert.match(out, /npm UX, pnpm\/Yarn-inspired internals/);
  assert.match(out, /Commands:/);
});

test("hpm help <command> shows that command's specific usage", () => {
  const out = runCli(['help', 'add'], process.cwd());
  assert.match(out, /add/);
  assert.match(out, /--dev|-D/);
});

test('hpm completion bash produces syntactically valid bash', async () => {
  const out = runCli(['completion', 'bash'], process.cwd());
  const scriptPath = path.join(os.tmpdir(), `hpm-completion-test-${Date.now()}.bash`);
  await fsp.writeFile(scriptPath, out);
  const check = spawnSync('bash', ['-n', scriptPath]);
  await fsp.unlink(scriptPath);
  assert.equal(check.status, 0, `bash -n reported a syntax error: ${check.stderr}`);
  assert.match(out, /complete -F _hpm_completions hpm/);
});

test('hpm completion zsh wraps bashcompinit', () => {
  const out = runCli(['completion', 'zsh'], process.cwd());
  assert.match(out, /bashcompinit/);
  assert.match(out, /complete -F _hpm_completions hpm/);
});

test('hpm completion with an unsupported shell errors clearly', () => {
  let threw = false;
  let output = '';
  try {
    runCli(['completion', 'fish'], process.cwd());
  } catch (err) {
    threw = true;
    output = (err.stdout || '') + (err.stderr || '');
  }
  assert.equal(threw, true);
  assert.match(output, /Unsupported shell/);
});

test('the generated completion function actually completes top-level command names', async () => {
  const scriptOut = runCli(['completion', 'bash'], process.cwd());
  const scriptPath = path.join(os.tmpdir(), `hpm-completion-func-${Date.now()}.bash`);
  await fsp.writeFile(scriptPath, scriptOut);

  const probe = `
    source "${scriptPath}"
    COMP_WORDS=(hpm in)
    COMP_CWORD=1
    _hpm_completions
    echo "\${COMPREPLY[@]}"
  `;
  const result = spawnSync('bash', ['-c', probe], { encoding: 'utf8' });
  await fsp.unlink(scriptPath);
  const completions = result.stdout.trim().split(/\s+/);
  assert.ok(completions.includes('init'));
  assert.ok(completions.includes('install'));
  assert.ok(completions.includes('info'));
});

test('integration: hpm search returns real results from the registry', { timeout: 30000 }, async () => {
  const fakeHome = await tmpDir('hpm-test-home-');
  const out = runCli(['search', 'is-odd', '--size', '3'], process.cwd(), { HOME: fakeHome, USERPROFILE: fakeHome });
  assert.match(out, /Search results for "is-odd"/);
  assert.match(out, /is-odd/);
});

test('integration: hpm view <pkg> <field> prints just that field', { timeout: 30000 }, async () => {
  const fakeHome = await tmpDir('hpm-test-home-');
  const env = { HOME: fakeHome, USERPROFILE: fakeHome };
  const version = runCli(['view', 'is-odd', 'version'], process.cwd(), env).trim();
  assert.match(version, /^\d+\.\d+\.\d+/);

  const license = runCli(['view', 'is-odd', 'license'], process.cwd(), env).trim();
  assert.ok(license.length > 0);
});

test('integration: hpm view with an unknown field warns clearly and exits non-zero', { timeout: 30000 }, async () => {
  const fakeHome = await tmpDir('hpm-test-home-');
  const env = { HOME: fakeHome, USERPROFILE: fakeHome };
  let threw = false;
  let output = '';
  try {
    runCli(['view', 'is-odd', 'totallyNotARealField'], process.cwd(), env);
  } catch (err) {
    threw = true;
    output = (err.stdout || '') + (err.stderr || '');
  }
  assert.equal(threw, true);
  assert.match(output, /not found/);
});

test('integration: hpm licenses summarizes installed packages by license', { timeout: 60000 }, async () => {
  const fakeHome = await tmpDir('hpm-test-home-');
  const env = { HOME: fakeHome, USERPROFILE: fakeHome };
  const projectRoot = await tmpDir('hpm-test-licenses-');
  await fsp.writeFile(
    path.join(projectRoot, 'package.json'),
    JSON.stringify({ name: 'p', version: '1.0.0', dependencies: { 'is-odd': '3.0.1' } })
  );
  runCli(['install'], projectRoot, env);
  const out = runCli(['licenses'], projectRoot, env);
  assert.match(out, /Licenses across/);
});

test('integration: hpm licenses --json produces valid JSON keyed by license', { timeout: 60000 }, async () => {
  const fakeHome = await tmpDir('hpm-test-home-');
  const env = { HOME: fakeHome, USERPROFILE: fakeHome };
  const projectRoot = await tmpDir('hpm-test-licenses-json-');
  await fsp.writeFile(
    path.join(projectRoot, 'package.json'),
    JSON.stringify({ name: 'p', version: '1.0.0', dependencies: { 'is-odd': '3.0.1' } })
  );
  runCli(['install'], projectRoot, env);
  const out = runCli(['licenses', '--json'], projectRoot, env);
  const parsed = JSON.parse(out);
  assert.equal(typeof parsed, 'object');
  const allKeys = Object.values(parsed).flat();
  assert.ok(allKeys.some((k) => k.startsWith('is-odd@')));
});

test('integration: hpm clean -y wipes node_modules and lockfile, then reinstalls', { timeout: 60000 }, async () => {
  const fakeHome = await tmpDir('hpm-test-home-');
  const env = { HOME: fakeHome, USERPROFILE: fakeHome };
  const projectRoot = await tmpDir('hpm-test-clean-');
  await fsp.writeFile(
    path.join(projectRoot, 'package.json'),
    JSON.stringify({ name: 'p', version: '1.0.0', dependencies: { 'is-odd': '3.0.1' } })
  );
  runCli(['install'], projectRoot, env);

  const beforeStat = await fsp.stat(path.join(projectRoot, 'node_modules', 'is-odd'));
  assert.ok(beforeStat.isSymbolicLink() || beforeStat.isDirectory());

  const out = runCli(['clean', '-y'], projectRoot, env);
  assert.match(out, /Removed node_modules/);
  assert.match(out, /Removed hpm-lock\.yaml/);
  assert.match(out, /Install complete/);

  const script = `console.log(typeof require(${JSON.stringify(path.join(projectRoot, 'node_modules', 'is-odd'))}))`;
  const requireOut = execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' });
  assert.equal(requireOut.trim(), 'function');
});

test('integration: hpm clean with nothing to clean says so and does nothing', { timeout: 15000 }, async () => {
  const fakeHome = await tmpDir('hpm-test-home-');
  const env = { HOME: fakeHome, USERPROFILE: fakeHome };
  const projectRoot = await tmpDir('hpm-test-clean-empty-');
  await fsp.writeFile(path.join(projectRoot, 'package.json'), JSON.stringify({ name: 'p', version: '1.0.0' }));
  const out = runCli(['clean', '-y'], projectRoot, env);
  assert.match(out, /Nothing to clean/);
});

test('integration: hpm audit with nothing to audit says so and exits 0', { timeout: 15000 }, async () => {
  const fakeHome = await tmpDir('hpm-test-home-');
  const env = { HOME: fakeHome, USERPROFILE: fakeHome };
  const projectRoot = await tmpDir('hpm-test-audit-empty-');
  await fsp.writeFile(path.join(projectRoot, 'package.json'), JSON.stringify({ name: 'p', version: '1.0.0' }));
  await fsp.writeFile(path.join(projectRoot, 'hpm-lock.yaml'), 'lockfileVersion: 1\nregistry: https://registry.npmjs.org\nroot:\n  dependencies: {}\n  devDependencies: {}\npackages: {}\n');
  const out = runCli(['audit'], projectRoot, env);
  assert.match(out, /No registry-sourced packages/);
});

test('integration: hpm audit detects a real, known vulnerability and exits non-zero for critical findings', { timeout: 60000 }, async () => {
  const fakeHome = await tmpDir('hpm-test-home-');
  const env = { HOME: fakeHome, USERPROFILE: fakeHome };
  const projectRoot = await tmpDir('hpm-test-audit-vuln-');
  // minimist@0.0.8 has a well-documented, long-standing critical prototype
  // pollution advisory (GHSA-xvch-5gv4-984h) — stable enough to assert on.
  await fsp.writeFile(
    path.join(projectRoot, 'package.json'),
    JSON.stringify({ name: 'p', version: '1.0.0', dependencies: { minimist: '0.0.8' } })
  );
  runCli(['install', '--ignore-scripts'], projectRoot, env);

  let threw = false;
  let output = '';
  try {
    runCli(['audit'], projectRoot, env);
  } catch (err) {
    threw = true;
    output = (err.stdout || '') + (err.stderr || '');
  }
  assert.equal(threw, true, 'a critical finding must cause a non-zero exit code');
  assert.match(output, /CRITICAL/);
  assert.match(output, /minimist@0\.0\.8/);
  assert.match(output, /vulnerabilit/);
});

test('integration: hpm audit finds nothing for a clean, small package', { timeout: 60000 }, async () => {
  const fakeHome = await tmpDir('hpm-test-home-');
  const env = { HOME: fakeHome, USERPROFILE: fakeHome };
  const projectRoot = await tmpDir('hpm-test-audit-clean-');
  await fsp.writeFile(
    path.join(projectRoot, 'package.json'),
    JSON.stringify({ name: 'p', version: '1.0.0', dependencies: { 'is-odd': '3.0.1' } })
  );
  runCli(['install'], projectRoot, env);
  const out = runCli(['audit'], projectRoot, env);
  assert.match(out, /No known vulnerabilities/);
});

test('integration: hpm audit --json produces machine-readable output', { timeout: 60000 }, async () => {
  const fakeHome = await tmpDir('hpm-test-home-');
  const env = { HOME: fakeHome, USERPROFILE: fakeHome };
  const projectRoot = await tmpDir('hpm-test-audit-json-');
  await fsp.writeFile(
    path.join(projectRoot, 'package.json'),
    JSON.stringify({ name: 'p', version: '1.0.0', dependencies: { minimist: '0.0.8' } })
  );
  runCli(['install', '--ignore-scripts'], projectRoot, env);

  let output = '';
  try {
    output = runCli(['audit', '--json'], projectRoot, env);
  } catch (err) {
    output = err.stdout || '';
  }
  const jsonStart = output.indexOf('{');
  const parsed = JSON.parse(output.slice(jsonStart));
  assert.ok(Array.isArray(parsed.findings));
  assert.ok(parsed.findings.length > 0);
  assert.equal(parsed.findings[0].name, 'minimist');
});
