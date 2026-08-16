import { Lockfile } from '../lockfile/lockfile.js';
import { loadConfig } from '../config/config.js';
import { log, printFriendlyError, box } from '../utils/log.js';
import { satisfies } from '../resolver/semverEngine.js';
import chalk from 'chalk';

const SEVERITY_ORDER = ['critical', 'high', 'moderate', 'low', 'info'];
const SEVERITY_COLOR = {
  critical: chalk.bgRed.white.bold,
  high: chalk.red.bold,
  moderate: chalk.yellow,
  low: chalk.gray,
  info: chalk.gray,
};

/**
 * `hpm audit` — checks every resolved package version against npm's real
 * bulk security-advisory database (the same `-/npm/v1/security/advisories/bulk`
 * endpoint `npm audit` itself uses), not a hand-maintained or fabricated
 * vulnerability list. Only registry-sourced packages are checked — git
 * and workspace-local packages have no npm advisory identity to check
 * against, and are skipped with a note rather than silently ignored.
 */
export async function cmdAudit(projectRoot, { json = false } = {}) {
  const lockfile = await Lockfile.load(projectRoot);
  if (!lockfile) {
    log.warn('No hpm-lock.yaml found — run `hpm install` first.');
    return;
  }
  const config = await loadConfig();

  const byName = {};
  let skippedNonRegistry = 0;
  for (const pkg of Object.values(lockfile.packages)) {
    if (pkg.source !== 'registry') {
      skippedNonRegistry++;
      continue;
    }
    if (!byName[pkg.name]) byName[pkg.name] = [];
    if (!byName[pkg.name].includes(pkg.version)) byName[pkg.name].push(pkg.version);
  }

  const packageCount = Object.keys(byName).length;
  if (packageCount === 0) {
    log.success('No registry-sourced packages to audit.');
    return { findings: [] };
  }

  log.step(`Checking ${packageCount} package(s) against the npm security advisory database...`);

  let response;
  try {
    const res = await fetch(`${config.registry()}/-/npm/v1/security/advisories/bulk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(byName),
    });
    if (!res.ok) {
      throw new Error(`Registry responded with HTTP ${res.status}`);
    }
    response = await res.json();
  } catch (err) {
    printFriendlyError({
      title: 'Audit failed',
      reason: err.message,
      causes: ['Internet connection', 'Registry unavailable', 'Registry does not support the advisory endpoint'],
      suggestions: ['hpm doctor', 'hpm audit --json  (to see the raw error)'],
    });
    process.exitCode = 1;
    return;
  }

  const findings = [];
  for (const [name, advisories] of Object.entries(response)) {
    const installedVersions = byName[name] || [];
    for (const advisory of advisories) {
      for (const version of installedVersions) {
        if (satisfies(version, advisory.vulnerable_versions)) {
          findings.push({ name, version, ...advisory });
        }
      }
    }
  }

  if (json) {
    log.raw(JSON.stringify({ findings, skippedNonRegistry }, null, 2));
    const criticalOrHigh = findings.some((f) => f.severity === 'critical' || f.severity === 'high');
    if (criticalOrHigh) process.exitCode = 1;
    return { findings };
  }

  if (findings.length === 0) {
    log.success(`No known vulnerabilities found across ${packageCount} package(s).`);
    if (skippedNonRegistry) {
      log.dim(`(${skippedNonRegistry} git/workspace-local package(s) skipped — no registry advisory identity to check.)`);
    }
    return { findings };
  }

  findings.sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity));

  const counts = {};
  for (const f of findings) counts[f.severity] = (counts[f.severity] || 0) + 1;

  log.raw('');
  for (const f of findings) {
    const colorFn = SEVERITY_COLOR[f.severity] || chalk.white;
    log.raw(`${colorFn(` ${f.severity.toUpperCase()} `)}  ${chalk.bold(f.title)}`);
    log.raw(`  Package:  ${f.name}@${f.version}  ${chalk.gray(`(vulnerable: ${f.vulnerable_versions})`)}`);
    log.raw(`  More:     ${chalk.underline(f.url)}`);
    log.raw('');
  }

  const summaryLines = SEVERITY_ORDER.filter((s) => counts[s]).map((s) => `${(SEVERITY_COLOR[s] || chalk.white)(counts[s])} ${s}`);
  box({
    title: `⚠ ${findings.length} vulnerabilit${findings.length === 1 ? 'y' : 'ies'} found`,
    lines: [summaryLines.join('   '), '', chalk.gray('Run `hpm outdated` and `hpm update` to see if newer, patched versions are available.')],
    color: counts.critical || counts.high ? 'red' : 'yellow',
  });

  if (counts.critical || counts.high) process.exitCode = 1;
  return { findings };
}
