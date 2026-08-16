import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ensureDir, pathExists } from '../utils/fsUtils.js';

const DEFAULTS = {
  registry: 'https://registry.npmjs.org',
  'store-dir': path.join(os.homedir(), '.hpm', 'store'),
  'cache-dir': path.join(os.homedir(), '.hpm', 'cache'),
  'locks-dir': path.join(os.homedir(), '.hpm', 'locks'),
  concurrency: 16,
  'strict-peer-dependencies': false,
  'ignore-scripts': false,
  'fetch-retries': 2,
  'fetch-timeout': 60000,
  'auto-install-peers': true,
};

const RC_PATH = path.join(os.homedir(), '.hpmrc');

function parseRcFile(content) {
  const out = {};
  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (value === 'true') value = true;
    else if (value === 'false') value = false;
    else if (!Number.isNaN(Number(value)) && value !== '') value = Number(value);
    out[key] = value;
  }
  return out;
}

function serializeRc(obj) {
  return (
    Object.entries(obj)
      .map(([k, v]) => `${k}=${v}`)
      .join('\n') + '\n'
  );
}

export class Config {
  constructor(overrides = {}) {
    this.overrides = overrides;
    this.rc = {};
    this._loaded = false;
  }

  async load() {
    if (this._loaded) return this;
    if (fs.existsSync(RC_PATH)) {
      const content = await fsp.readFile(RC_PATH, 'utf8');
      this.rc = parseRcFile(content);
    }
    this._loaded = true;
    return this;
  }

  get(key) {
    if (key in this.overrides) return this.overrides[key];
    const envKey = `HPM_${key.toUpperCase().replace(/-/g, '_')}`;
    if (process.env[envKey] !== undefined) return process.env[envKey];
    if (key in this.rc) return this.rc[key];
    return DEFAULTS[key];
  }

  getAll() {
    return { ...DEFAULTS, ...this.rc, ...this.overrides };
  }

  async set(key, value) {
    await this.load();
    this.rc[key] = value;
    await ensureDir(path.dirname(RC_PATH));
    await fsp.writeFile(RC_PATH, serializeRc(this.rc));
  }

  async unset(key) {
    await this.load();
    delete this.rc[key];
    await fsp.writeFile(RC_PATH, serializeRc(this.rc));
  }

  storeDir() {
    return this.get('store-dir');
  }
  cacheDir() {
    return this.get('cache-dir');
  }
  locksDir() {
    return this.get('locks-dir');
  }
  registry() {
    return (this.get('registry') || DEFAULTS.registry).replace(/\/+$/, '');
  }
}

export async function loadConfig(overrides = {}) {
  const cfg = new Config(overrides);
  await cfg.load();
  return cfg;
}

export { DEFAULTS as CONFIG_DEFAULTS, RC_PATH };
