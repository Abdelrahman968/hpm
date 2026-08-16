# hpm-lock.yaml specification

```yaml
lockfileVersion: 1
registry: https://registry.npmjs.org
root:
  dependencies:
    express: express@5.1.0
  devDependencies:
    nodemon: nodemon@3.1.0
packages:
  express@5.1.0:
    name: express
    version: 5.1.0
    resolved: https://registry.npmjs.org/express/-/express-5.1.0.tgz
    integrity: sha512-...
    dependencies:
      body-parser: body-parser@2.3.0
      accepts: accepts@2.0.0
      # ...
    optionalDependencies: {}
    peerDependencies: {}
    peerDependenciesMeta: {}
    optional: false
    hasInstallScripts: false
    source: registry
  body-parser@2.3.0:
    # ...
```

## Fields

- **`lockfileVersion`** — schema version, bumped on breaking format changes.
- **`registry`** — the registry every unqualified resolution in this
  lockfile was resolved against (recorded so `hpm doctor`/`hpm install`
  can flag a mismatch if `hpm config set registry` changed since the
  lockfile was written).
- **`root.dependencies` / `root.devDependencies`** — maps the project's
  *direct* dependency names to the exact resolved node key
  (`name@version`) that satisfies the range in `package.json`. This is
  what a plain `hpm install` reads to skip re-resolution entirely.
- **`workspaces`** *(monorepos only)* — present only when the root
  `package.json` has a `"workspaces"` field. Maps each member's name to
  `{ path, dependencies, devDependencies }`, where `path` is relative to
  the monorepo root and `dependencies`/`devDependencies` are that
  member's own direct-dependency edges into the same shared `packages`
  pool below. See `docs/ARCHITECTURE.md` §15.
- **`packages`** — every node in the resolved dependency graph, keyed by
  `name@version` for registry/git sources (deduplicated: a package needed
  by five different dependents appears exactly once here, with five other
  packages' own `dependencies` maps pointing at the same key) — for
  workspace-sourced nodes, the key is `name@workspace:<absolute-dir>`,
  and for git-sourced nodes, the version and `resolved` field embed the
  exact resolved commit SHA (e.g. `resolved:
  https://github.com/user/repo.git#a1b2c3d...`), never a floating branch
  name, so re-materialization is always unambiguous.
  - `resolved` — the exact tarball URL used (registry), or `url#sha`
    (git), or the live directory path (workspace/file/link).
  - `integrity` — the sha512 (or algorithm-prefixed) integrity string,
    either as provided by the registry or, if absent, computed from the
    downloaded bytes on first install — this is also the CAS address the
    content is stored under. Absent for `workspace`/`file`/`link` sources
    (there's no fixed content to address; they always resolve to
    whatever's currently on disk at `resolved`).
  - `dependencies` / `optionalDependencies` — edges to other node keys in
    this same `packages` map (the dependency graph, deduplicated).
  - `peerDependencies` / `peerDependenciesMeta` — recorded, not
    auto-resolved (see ARCHITECTURE.md §6).
  - `hasInstallScripts` — precomputed so `hpm install --ignore-scripts`
    and lifecycle reporting don't need to re-read every package.json. For
    git sources this also covers a `prepare` script, which is the
    conventional git-dependency build hook.
  - `source` — `registry` | `file` | `link` | `workspace` | `git`
    (`tarball-url` remains unimplemented — see ROADMAP.md).

## Reproducibility guarantee

Running `hpm install` against a given `hpm-lock.yaml` on a different
machine (with an empty store) performs **zero semver resolution** — every
version is already pinned — and only needs network access to fetch
content this specific machine doesn't already have in its store. This is
what `--frozen`-style CI installs rely on implicitly: as long as the
lockfile exists, ranges in `package.json` are not re-evaluated.
