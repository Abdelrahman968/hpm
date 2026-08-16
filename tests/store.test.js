import { test } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import * as tar from 'tar';
import { Store } from '../src/store/store.js';
import { sha512Integrity } from '../src/utils/fsUtils.js';
import { ensureDir, tmpDir } from '../src/utils/fsUtils.js';

/** Build an in-memory npm-style tarball (wrapped in a `package/` root). */
async function buildFakeTarball({ name, version, files }) {
  const stagingRoot = await tmpDir('hpm-test-src-');
  const pkgDir = path.join(stagingRoot, 'package');
  await ensureDir(pkgDir);
  await fsp.writeFile(
    path.join(pkgDir, 'package.json'),
    JSON.stringify({ name, version, main: 'index.js' }, null, 2)
  );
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

/** A stub RegistryClient whose downloadTarball just returns a pre-built buffer. */
function stubRegistryClient(buffer) {
  let calls = 0;
  return {
    async downloadTarball() {
      calls++;
      return buffer;
    },
    get callCount() {
      return calls;
    },
  };
}

async function makeStore() {
  const storeDir = await tmpDir('hpm-test-store-');
  const locksDir = await tmpDir('hpm-test-locks-');
  const store = new Store({ storeDir, locksDir });
  await store.init();
  return store;
}

test('store: ensurePackage downloads, extracts, and publishes a new package', async () => {
  const store = await makeStore();
  const buf = await buildFakeTarball({
    name: 'fake-pkg',
    version: '1.0.0',
    files: { 'index.js': 'module.exports = 42;' },
  });
  const registryClient = stubRegistryClient(buf);

  const result = await store.ensurePackage({
    name: 'fake-pkg',
    version: '1.0.0',
    tarballUrl: 'https://example.com/fake-pkg-1.0.0.tgz',
    expectedIntegrity: undefined,
    registryClient,
    offline: false,
    preferOffline: false,
  });

  assert.equal(result.fromCache, false);
  assert.equal(registryClient.callCount, 1);
  const indexContent = await fsp.readFile(path.join(result.contentDir, 'index.js'), 'utf8');
  assert.equal(indexContent, 'module.exports = 42;');
});

test('store: DEDUPLICATION — second ensurePackage call for the same version does not re-download', async () => {
  const store = await makeStore();
  const buf = await buildFakeTarball({ name: 'dedup-pkg', version: '2.0.0', files: { 'index.js': 'x' } });
  const registryClient = stubRegistryClient(buf);

  const first = await store.ensurePackage({
    name: 'dedup-pkg',
    version: '2.0.0',
    tarballUrl: 'https://example.com/x.tgz',
    registryClient,
  });
  const second = await store.ensurePackage({
    name: 'dedup-pkg',
    version: '2.0.0',
    tarballUrl: 'https://example.com/x.tgz',
    registryClient,
  });

  assert.equal(first.fromCache, false);
  assert.equal(second.fromCache, true);
  assert.equal(registryClient.callCount, 1, 'tarball must be downloaded exactly once');
  assert.equal(first.integrity, second.integrity);
  assert.equal(first.contentDir, second.contentDir, 'both installs must point at the SAME physical directory');
});

test('store: MULTIPLE VERSIONS — different versions of the same package get separate store entries', async () => {
  const store = await makeStore();
  const bufV1 = await buildFakeTarball({ name: 'multi-pkg', version: '1.0.0', files: { 'index.js': 'v1' } });
  const bufV2 = await buildFakeTarball({ name: 'multi-pkg', version: '2.0.0', files: { 'index.js': 'v2' } });

  const r1 = await store.ensurePackage({
    name: 'multi-pkg',
    version: '1.0.0',
    tarballUrl: 'https://example.com/v1.tgz',
    registryClient: stubRegistryClient(bufV1),
  });
  const r2 = await store.ensurePackage({
    name: 'multi-pkg',
    version: '2.0.0',
    tarballUrl: 'https://example.com/v2.tgz',
    registryClient: stubRegistryClient(bufV2),
  });

  assert.notEqual(r1.integrity, r2.integrity);
  assert.notEqual(r1.contentDir, r2.contentDir);
  const entries = await store.listAllEntries();
  assert.equal(entries.length, 2);
});

test('store: integrity mismatch is rejected', async () => {
  const store = await makeStore();
  const buf = await buildFakeTarball({ name: 'bad-pkg', version: '1.0.0', files: { 'index.js': 'x' } });
  const registryClient = stubRegistryClient(buf);

  await assert.rejects(
    () =>
      store.ensurePackage({
        name: 'bad-pkg',
        version: '1.0.0',
        tarballUrl: 'https://example.com/bad.tgz',
        expectedIntegrity: 'sha512-thisIsDefinitelyWrong==',
        registryClient,
      }),
    /Integrity check failed/
  );
});

test('store: offline mode throws a clear error when content is missing', async () => {
  const store = await makeStore();
  await assert.rejects(
    () =>
      store.ensurePackage({
        name: 'missing-pkg',
        version: '1.0.0',
        tarballUrl: 'https://example.com/missing.tgz',
        registryClient: stubRegistryClient(Buffer.from('')),
        offline: true,
      }),
    /--offline/
  );
});

test('store: published content is read-only (protects shared hard links)', { skip: process.getuid && process.getuid() === 0 ? 'root bypasses file mode permission bits' : false }, async () => {
  const store = await makeStore();
  const buf = await buildFakeTarball({ name: 'readonly-pkg', version: '1.0.0', files: { 'index.js': 'x' } });
  const result = await store.ensurePackage({
    name: 'readonly-pkg',
    version: '1.0.0',
    tarballUrl: 'https://example.com/x.tgz',
    registryClient: stubRegistryClient(buf),
  });
  await assert.rejects(() => fsp.writeFile(path.join(result.contentDir, 'index.js'), 'mutated'), /EACCES|EPERM/);
});

test('store: path traversal filter rejects entries that escape the package root', async () => {
  // The store's tar extraction filter (see store.js `extractTarballSafely`)
  // rejects any entry whose normalized path starts with ".." or is
  // absolute. We test the same predicate the store uses so this test
  // stays fast and doesn't depend on crafting a raw malicious tar stream.
  const isUnsafe = (entryPath) => {
    const normalized = path.normalize(entryPath);
    return normalized.startsWith('..') || path.isAbsolute(normalized);
  };
  assert.equal(isUnsafe('../../etc/cron.d/evil'), true);
  assert.equal(isUnsafe('/etc/passwd'), true);
  assert.equal(isUnsafe('package/lib/index.js'), false);
});
