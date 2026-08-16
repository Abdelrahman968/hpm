import path from 'node:path';
import fsp from 'node:fs/promises';
import YAML from 'yaml';
import { pathExists, atomicWriteFile } from '../utils/fsUtils.js';

export const LOCKFILE_VERSION = 1;
export const LOCKFILE_NAME = 'hpm-lock.yaml';

/**
 * Lockfile specification
 * -----------------------
 * lockfileVersion: 1
 * registry: https://registry.npmjs.org
 * root:
 *   dependencies: { express: 'express@5.1.0' }
 *   devDependencies: { nodemon: 'nodemon@3.1.0' }
 * packages:
 *   express@5.1.0:
 *     resolved: https://registry.npmjs.org/express/-/express-5.1.0.tgz
 *     integrity: sha512-...
 *     dependencies: { body-parser: 'body-parser@2.0.1', ... }
 *     optionalDependencies: {}
 *     peerDependencies: {}
 *     peerDependenciesMeta: {}
 *     optional: false
 *     hasInstallScripts: false
 *
 * Every field needed to reproduce the exact install (versions, integrity,
 * resolved URLs, full dependency edges, peer/optional metadata) lives here
 * — nothing is inferred from the registry at install time UNLESS the
 * lockfile is missing/stale, so `hpm install` on a machine with an
 * existing lockfile never needs to re-resolve ranges, only to verify the
 * store has (or fetch) the exact pinned content.
 */
export class Lockfile {
  constructor({ registry }) {
    this.registry = registry;
    this.root = { dependencies: {}, devDependencies: {} };
    this.packages = {};
    /** @type {Object<string, {path: string, dependencies: object, devDependencies: object}>|undefined} */
    this.workspaces = undefined;
  }

  static async load(projectRoot) {
    const p = path.join(projectRoot, LOCKFILE_NAME);
    if (!(await pathExists(p))) return null;
    const raw = await fsp.readFile(p, 'utf8');
    const doc = YAML.parse(raw);
    const lf = new Lockfile({ registry: doc.registry });
    lf.root = doc.root || { dependencies: {}, devDependencies: {} };
    lf.packages = doc.packages || {};
    lf.workspaces = doc.workspaces;
    lf.lockfileVersion = doc.lockfileVersion;
    return lf;
  }

  static fromResolution({ registry, directEdges, devKeys, nodes }) {
    const lf = new Lockfile({ registry });
    for (const [name, key] of Object.entries(directEdges)) {
      if (devKeys.has(name)) lf.root.devDependencies[name] = key;
      else lf.root.dependencies[name] = key;
    }
    lf._fillPackages(nodes);
    return lf;
  }

  /**
   * Workspace variant: `root` holds the monorepo root's OWN direct deps
   * (usually empty), `workspaces` holds each member's direct deps keyed
   * by member name, and `packages` is the single deduplicated pool shared
   * by the root and every member — the same dedup guarantee that applies
   * across separate projects on a machine also applies across workspace
   * members within one monorepo, for the same reason (content-addressed
   * store, shared virtual store directory).
   */
  static fromWorkspaceResolution({ registry, rootDir, rootDirectEdges, rootDevKeys, members, memberDirectEdges, nodes }) {
    const lf = new Lockfile({ registry });
    for (const [name, key] of Object.entries(rootDirectEdges)) {
      if (rootDevKeys.has(name)) lf.root.devDependencies[name] = key;
      else lf.root.dependencies[name] = key;
    }
    lf.workspaces = {};
    for (const member of members) {
      const edges = memberDirectEdges[member.name] || {};
      const devKeys = new Set(Object.keys(member.manifest.devDependencies || {}));
      const dependencies = {};
      const devDependencies = {};
      for (const [name, key] of Object.entries(edges)) {
        if (devKeys.has(name)) devDependencies[name] = key;
        else dependencies[name] = key;
      }
      lf.workspaces[member.name] = {
        path: path.relative(rootDir, member.dir),
        dependencies,
        devDependencies,
      };
    }
    lf._fillPackages(nodes);
    return lf;
  }

  _fillPackages(nodes) {
    for (const [key, node] of nodes.entries()) {
      this.packages[key] = {
        name: node.name,
        version: node.version,
        resolved: node.resolved,
        integrity: node.integrity,
        dependencies: node.dependencies,
        optionalDependencies: node.optionalDependencies,
        peerDependencies: node.peerDependencies,
        peerDependenciesMeta: node.peerDependenciesMeta,
        optional: !!node.optional,
        hasInstallScripts: !!node.hasInstallScripts,
        source: node.source,
      };
    }
  }

  toNodesMap() {
    const nodes = new Map();
    for (const [key, pkg] of Object.entries(this.packages)) {
      nodes.set(key, { ...pkg });
    }
    return nodes;
  }

  async write(projectRoot) {
    const doc = {
      lockfileVersion: LOCKFILE_VERSION,
      registry: this.registry,
      root: this.root,
      ...(this.workspaces ? { workspaces: sortObject(this.workspaces) } : {}),
      packages: sortObject(this.packages),
    };
    const yamlStr = YAML.stringify(doc, { sortMapEntries: true });
    await atomicWriteFile(path.join(projectRoot, LOCKFILE_NAME), yamlStr);
  }
}

function sortObject(obj) {
  const out = {};
  for (const key of Object.keys(obj).sort()) out[key] = obj[key];
  return out;
}
