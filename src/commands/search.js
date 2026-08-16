import { loadConfig } from '../config/config.js';
import { log, printFriendlyError } from '../utils/log.js';
import chalk from 'chalk';

/**
 * Registry search uses the same npm-compatible `-/v1/search` endpoint
 * `npm search` itself uses. This is a read, so it doesn't go through
 * RegistryClient's ETag-caching metadata layer (that layer is keyed by
 * package name for `getPackageMetadata`, not by arbitrary search text) —
 * a plain fetch is the right tool here.
 */
export async function cmdSearch(term, { size = 10 } = {}) {
  if (!term) {
    log.error('Usage: hpm search <term>');
    process.exitCode = 1;
    return;
  }
  const config = await loadConfig();
  const url = `${config.registry()}/-/v1/search?text=${encodeURIComponent(term)}&size=${size}`;

  let res;
  try {
    res = await fetch(url);
  } catch (err) {
    printFriendlyError({
      title: `Search failed for "${term}"`,
      reason: err.message,
      suggestions: ['hpm doctor', 'hpm config get registry'],
    });
    process.exitCode = 1;
    return;
  }
  if (!res.ok) {
    printFriendlyError({ title: `Search failed for "${term}"`, reason: `Registry responded with HTTP ${res.status}` });
    process.exitCode = 1;
    return;
  }

  const data = await res.json();
  const results = data.objects || [];
  if (results.length === 0) {
    log.warn(`No packages found for "${term}".`);
    return;
  }

  log.raw(chalk.bold(`Search results for "${term}" (${results.length}):\n`));
  const nameWidth = Math.min(28, Math.max(...results.map((r) => r.package.name.length)));
  for (const { package: pkg } of results) {
    const name = pkg.name.length > nameWidth ? pkg.name.slice(0, nameWidth - 1) + '…' : pkg.name.padEnd(nameWidth);
    const desc = (pkg.description || '').slice(0, 60);
    log.raw(`${chalk.cyan(name)}  ${chalk.gray(pkg.version.padEnd(10))}  ${desc}`);
  }
  log.raw('');
  log.dim(`hpm add <name>  to install one of these, or  hpm view <name>  for full details.`);
  return results;
}
