import { test } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Store } from '../src/store/store.js';
import { Linker, encodeVirtualDirName } from '../src/linker/linker.js';
import { ensureDir, tmpDir, pathExists } from '../src/utils/fsUtils.js';

async function buildFakeTarball(name, version, files) {
  const tar = await import('tar');
  const stagingRoot = await tmpDir('hpm-test-src-');
  const pkgDir = path.join(stagingRoot, 'package');
  await ensureDir(pkgDir);
  await fsp.writeFile(path.join(pkgDir, 'package.json'), JSON.stringify({ name, version, main: 'index.js' }, null, 2));
  for (const [relPath, content] of Object.entries(files || {})) {
    const full = path.join(pkgDir, relPath);
    await ensureDir(path.dirname(full));
    await fsp.writeFile(full, content);
  }
  const chunks = [];
  await new Promise((resolve, reject) => {
    const stream = tar.c({ cwd: stagingRoot, gzip: false }, ['package']);
    stream.on('data', (c) => chunks.push(c));
    stream.on('end', resolve);
    stream.on('error', reject);
  });
  await fsp.rm(stagingRoot, { recursive: true, force: true });
  return Buffer.concat(chunks);
}

test('encodeVirtualDirName escapes scoped package slashes', () => {
  assert.equal(encodeVirtualDirName('express', '5.1.0'), 'express@5.1.0');
  assert.equal(encodeVirtualDirName('@scope/pkg', '1.0.0'), '@scope+pkg@1.0.0');
});

test('linker: builds isolated node_modules where require() resolves nested deps correctly', async () => {
  const storeDir = await tmpDir('hpm-test-store-');
  const locksDir = await tmpDir('hpm-test-locks-');
  const store = new Store({ storeDir, locksDir });
  await store.init();

  const childBuf = await buildFakeTarball('dep-child', '1.0.0', {
    'index.js': "module.exports = 'child-value';",
  });
  const parentBuf = await buildFakeTarball('dep-parent', '1.0.0', {
    'index.js': "module.exports = require('dep-child') + '-from-parent';",
  });

  const childResult = await store.ensurePackage({
    name: 'dep-child',
    version: '1.0.0',
    tarballUrl: 'x',
    registryClient: { downloadTarball: async () => childBuf },
  });
  const parentResult = await store.ensurePackage({
    name: 'dep-parent',
    version: '1.0.0',
    tarballUrl: 'x',
    registryClient: { downloadTarball: async () => parentBuf },
  });

  const nodes = new Map([
    [
      'dep-parent@1.0.0',
      {
        name: 'dep-parent',
        version: '1.0.0',
        integrity: parentResult.integrity,
        dependencies: { 'dep-child': 'dep-child@1.0.0' },
        optionalDependencies: {},
        source: 'registry',
      },
    ],
    [
      'dep-child@1.0.0',
      {
        name: 'dep-child',
        version: '1.0.0',
        integrity: childResult.integrity,
        dependencies: {},
        optionalDependencies: {},
        source: 'registry',
      },
    ],
  ]);
  const directEdges = { 'dep-parent': 'dep-parent@1.0.0' };

  const projectRoot = await tmpDir('hpm-test-project-');
  await fsp.writeFile(path.join(projectRoot, 'package.json'), JSON.stringify({ name: 'test-project', version: '1.0.0' }));

  const linker = new Linker({ store });
  await linker.link({ projectRoot, directEdges, nodes });

  const directPath = path.join(projectRoot, 'node_modules', 'dep-parent');
  assert.equal(await pathExists(directPath), true);

  const phantomPath = path.join(projectRoot, 'node_modules', 'dep-child');
  assert.equal(await pathExists(phantomPath), false, 'transitive deps must not be hoisted to the project root');

  const nestedPath = path.join(
    projectRoot,
    'node_modules',
    '.hpm',
    'dep-parent@1.0.0',
    'node_modules',
    'dep-child'
  );
  assert.equal(await pathExists(nestedPath), true);

  const script = `console.log(require(${JSON.stringify(path.join(projectRoot, 'node_modules', 'dep-parent'))}))`;
  const output = execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' });
  assert.equal(output.trim(), 'child-value-from-parent');
});

test('linker: two different versions of the same package coexist without collision', async () => {
  const storeDir = await tmpDir('hpm-test-store-');
  const locksDir = await tmpDir('hpm-test-locks-');
  const store = new Store({ storeDir, locksDir });
  await store.init();

  const v1Buf = await buildFakeTarball('multi-ver', '1.0.0', { 'index.js': "module.exports = 'v1';" });
  const v2Buf = await buildFakeTarball('multi-ver', '2.0.0', { 'index.js': "module.exports = 'v2';" });
  const r1 = await store.ensurePackage({ name: 'multi-ver', version: '1.0.0', tarballUrl: 'x', registryClient: { downloadTarball: async () => v1Buf } });
  const r2 = await store.ensurePackage({ name: 'multi-ver', version: '2.0.0', tarballUrl: 'x', registryClient: { downloadTarball: async () => v2Buf } });

  const nodes = new Map([
    ['multi-ver@1.0.0', { name: 'multi-ver', version: '1.0.0', integrity: r1.integrity, dependencies: {}, optionalDependencies: {}, source: 'registry' }],
    ['multi-ver@2.0.0', { name: 'multi-ver', version: '2.0.0', integrity: r2.integrity, dependencies: {}, optionalDependencies: {}, source: 'registry' }],
  ]);

  const projectRoot = await tmpDir('hpm-test-project-');
  await fsp.writeFile(path.join(projectRoot, 'package.json'), JSON.stringify({ name: 'p', version: '1.0.0' }));
  const linker = new Linker({ store });
  await linker.link({ projectRoot, directEdges: {}, nodes });

  const p1 = path.join(projectRoot, 'node_modules', '.hpm', 'multi-ver@1.0.0', 'node_modules', 'multi-ver', 'index.js');
  const p2 = path.join(projectRoot, 'node_modules', '.hpm', 'multi-ver@2.0.0', 'node_modules', 'multi-ver', 'index.js');
  assert.equal(await fsp.readFile(p1, 'utf8'), "module.exports = 'v1';");
  assert.equal(await fsp.readFile(p2, 'utf8'), "module.exports = 'v2';");
});
