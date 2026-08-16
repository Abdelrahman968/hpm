import path from 'node:path';
import fsp from 'node:fs/promises';
import { pathExists } from '../utils/fsUtils.js';

/**
 * Workspace discovery
 * --------------------
 * A monorepo root declares member locations as glob patterns:
 *
 *   { "workspaces": ["packages/*", "apps/*"] }
 *
 * We only support a single trailing `*` segment (covers the overwhelming
 * majority of real-world workspace configs) rather than a full glob
 * engine — full glob semantics (`**`, `{a,b}`, negation) are real gaps,
 * documented in docs/ROADMAP.md, not silently pretended away.
 *
 * Each matched directory that contains its own package.json becomes a
 * workspace member, keyed by the `name` field in ITS package.json (not
 * the directory name), because that's what other members reference it by
 * in `"dependencies": { "@myorg/shared": "workspace:*" }`.
 */
export async function discoverWorkspaces(rootDir, patterns) {
  if (!patterns || patterns.length === 0) return [];
  const members = [];
  const seenDirs = new Set();

  for (const pattern of patterns) {
    const dirs = await expandPattern(rootDir, pattern);
    for (const dir of dirs) {
      if (seenDirs.has(dir)) continue;
      const pkgPath = path.join(dir, 'package.json');
      if (!(await pathExists(pkgPath))) continue;
      seenDirs.add(dir);
      const manifest = JSON.parse(await fsp.readFile(pkgPath, 'utf8'));
      if (!manifest.name) {
        throw new WorkspaceError(`Workspace member at ${dir} has no "name" field in package.json.`);
      }
      members.push({ name: manifest.name, dir, manifest });
    }
  }

  const byName = new Map();
  for (const m of members) {
    if (byName.has(m.name)) {
      throw new WorkspaceError(`Duplicate workspace member name "${m.name}": ${byName.get(m.name).dir} and ${m.dir}`);
    }
    byName.set(m.name, m);
  }

  return members;
}

async function expandPattern(rootDir, pattern) {
  // Supports: "packages/*" (one level, trailing star) and a bare
  // directory with no star ("tools/cli" -> that single directory).
  const starIndex = pattern.indexOf('*');
  if (starIndex === -1) {
    return [path.join(rootDir, pattern)];
  }
  const prefix = pattern.slice(0, starIndex);
  const suffix = pattern.slice(starIndex + 1);
  if (suffix && suffix !== '/') {
    throw new WorkspaceError(
      `Unsupported workspace glob "${pattern}" — only a single trailing "*" segment is supported (e.g. "packages/*"). See docs/ROADMAP.md.`
    );
  }
  const baseDir = path.join(rootDir, prefix.replace(/\/$/, ''));
  if (!(await pathExists(baseDir))) return [];
  const entries = await fsp.readdir(baseDir, { withFileTypes: true });
  return entries.filter((e) => e.isDirectory()).map((e) => path.join(baseDir, e.name));
}

export class WorkspaceError extends Error {
  constructor(msg) {
    super(msg);
    this.code = 'EWORKSPACE';
  }
}
