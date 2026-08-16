/**
 * Semver Engine
 * -------------
 * We deliberately do NOT hand-roll semver parsing. Semver has a huge
 * number of edge cases (prerelease precedence, build metadata, the `x`/`X`
 * partial range shorthand, `-` hyphen ranges, npm's specific interpretation
 * of `1.2.x`, etc.) that the `node-semver` package — the same library npm,
 * pnpm, and Yarn Classic all use — has spent a decade hardening against
 * real-world registry data. Reimplementing it would be a correctness risk
 * with no architectural benefit: this module is the seam where we *could*
 * swap in a different implementation (e.g. a Rust semver via napi for raw
 * speed) without touching any resolver code, because everything above only
 * talks to the functions exported here.
 */
import semver from 'semver';

export function isValidRange(range) {
  return semver.validRange(range) !== null;
}

export function isValidVersion(version) {
  return semver.valid(version) !== null;
}

/** True if `version` satisfies `range` (npm-style: includes prerelease handling). */
export function satisfies(version, range) {
  if (range === 'latest' || range === '*' || range === '') return true;
  try {
    return semver.satisfies(version, range, { includePrerelease: false });
  } catch {
    return false;
  }
}

/** Pick the highest version in `versions` that satisfies `range`. */
export function maxSatisfying(versions, range) {
  if (range === 'latest') return versions.sort(semver.rcompare)[0] ?? null;
  return semver.maxSatisfying(versions, range, { includePrerelease: false });
}

export function compare(a, b) {
  return semver.compare(a, b);
}

export function gt(a, b) {
  return semver.gt(a, b);
}

export function clean(version) {
  return semver.clean(version);
}

/**
 * Determine whether a dependency specifier string is a semver range at all,
 * as opposed to a git URL, file/link path, tarball URL/path, or an npm
 * "alias" spec (npm:name@range). Used by the resolver to branch into the
 * correct resolution strategy.
 */
export function classifySpecifier(spec) {
  if (spec.startsWith('npm:')) return 'alias';
  if (spec.startsWith('workspace:')) return 'workspace';
  if (spec.startsWith('file:')) return 'file';
  if (spec.startsWith('link:')) return 'link';
  if (/^https?:\/\/.+\.(tgz|tar\.gz)$/i.test(spec)) return 'tarball-url';
  if (/^(git\+)?(https?|ssh|git):\/\//i.test(spec) || /^git@/.test(spec)) return 'git';
  if (/^[^/]+\/[^/]+$/.test(spec) && !isValidRange(spec)) return 'github-shorthand';
  return 'range';
}
