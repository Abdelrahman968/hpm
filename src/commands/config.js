import { loadConfig } from '../config/config.js';
import { log } from '../utils/log.js';

export async function cmdConfigGet(key) {
  const config = await loadConfig();
  if (!key) {
    const all = config.getAll();
    for (const [k, v] of Object.entries(all)) log.raw(`${k}=${v}`);
    return;
  }
  log.raw(String(config.get(key)));
}

export async function cmdConfigSet(key, value) {
  if (!key || value === undefined) {
    log.error('Usage: hpm config set <key> <value>');
    process.exitCode = 1;
    return;
  }
  const config = await loadConfig();
  await config.set(key, value);
  log.success(`${key}=${value}`);
}
