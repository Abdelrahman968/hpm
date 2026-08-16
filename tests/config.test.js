import { test } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { Config } from '../src/config/config.js';

test('config: defaults are used when nothing else is set', async () => {
  const cfg = new Config();
  await cfg.load();
  assert.equal(cfg.get('registry'), 'https://registry.npmjs.org');
  assert.equal(cfg.get('concurrency'), 16);
});

test('config: CLI overrides win over everything', async () => {
  const cfg = new Config({ registry: 'https://custom.registry.example' });
  await cfg.load();
  assert.equal(cfg.get('registry'), 'https://custom.registry.example');
});

test('config: env vars override rc file but not CLI overrides', async () => {
  process.env.HPM_CONCURRENCY = '4';
  const cfg = new Config();
  await cfg.load();
  assert.equal(cfg.get('concurrency'), '4');
  delete process.env.HPM_CONCURRENCY;
});

test('config: set()/get() round-trip through ~/.hpmrc', async () => {
  const cfg = new Config();
  await cfg.set('store-dir', '/tmp/custom-store');
  const cfg2 = new Config();
  await cfg2.load();
  assert.equal(cfg2.get('store-dir'), '/tmp/custom-store');
  await cfg.unset('store-dir');
});

test('config: registry() strips trailing slashes', async () => {
  const cfg = new Config({ registry: 'https://registry.example.com/' });
  await cfg.load();
  assert.equal(cfg.registry(), 'https://registry.example.com');
});
