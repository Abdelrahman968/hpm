# hpm

A JavaScript/Node.js package manager that combines **npm's familiar CLI**
with **pnpm/Yarn-inspired internals**: a global, deduplicated,
content-addressable package store and an isolated (non-hoisted)
`node_modules` layout.

The central guarantee: **if two projects on the same machine need the
same package version, it is downloaded and stored on disk exactly once.**

```
Machine
│
├── project-a  → express@5.1.0   ┐
├── project-b  → express@5.1.0   ├── ONE physical copy in the global store
├── project-c  → express@5.1.0   ┘
└── project-d  → express@5.2.0   → a SECOND physical copy (different version)
```

This isn't aspirational — it's tested. See [`tests/integration.install.test.js`](./tests/integration.install.test.js)
and the verification log in [`docs/VERIFICATION.md`](./docs/VERIFICATION.md).

## Quick start

```bash
npm install          # install hpm's own dependencies (once)
node bin/hpm.js init
node bin/hpm.js add express
node bin/hpm.js run dev
```

Or link it globally as `hpm`:

```bash
npm link
hpm init
hpm add express
```

For a full walkthrough of every command with real examples, see
[`docs/USAGE.md`](./docs/USAGE.md).

## Commands

| Command | Aliases | Description |
|---|---|---|
| `hpm init [-y]` | | create a package.json (interactive, or `--yes` for defaults) |
| `hpm install` | `hpm i` | install everything from package.json / hpm-lock.yaml |
| `hpm install --offline` | | use only what's already downloaded; fails clearly, naming exactly what's missing |
| `hpm install --prefer-offline` | | prefer store/cache, only hit network if missing |
| `hpm install --ignore-scripts` | | skip lifecycle scripts |
| `hpm install --force` | | ignore the lockfile, re-resolve from ranges |
| `hpm add <pkg> [-D] [-O] [-E]` | | add a dependency (dev / optional / exact) |
| `hpm remove <pkg>` | `hpm rm`, `hpm uninstall` | remove a dependency |
| `hpm update` | `hpm up`, `hpm upgrade` | re-resolve to newest satisfying versions |
| `hpm outdated` | | show current vs. wanted vs. latest |
| `hpm list` | `hpm ls` | print the resolved dependency tree |
| `hpm run <script>` | | run a package.json script |
| `hpm exec <cmd>` | | run a command with node_modules/.bin on PATH |
| `hpm why <pkg>` | | explain why a package is installed + show store sharing |
| `hpm view <pkg> [field]` | `hpm info` | show registry metadata, or one field (`version`, `license`, …) |
| `hpm search <term>` | | search the registry for packages |
| `hpm licenses` | | summarize every installed package's license |
| `hpm audit` | | check dependencies against the npm security advisory database |
| `hpm clean` | | wipe node_modules + lockfile and reinstall (store untouched) |
| `hpm publish` | | pack and publish (safe by default: preview + auth + confirm) |
| `hpm completion [bash\|zsh]` | | print a shell completion script |
| `hpm manage` | | interactive menu for the commands above |
| `hpm node list/install/use/current` | | manage Node.js versions (built-in, nvm/n-style) |
| `hpm store path/status/usage/prune` | | manage the global store |
| `hpm cache clean` | | clear the metadata cache |
| `hpm config get/set` | | read/write ~/.hpmrc |
| `hpm doctor` | | diagnose your environment |
| `hpm version` | | detailed version + environment info |
| `hpm --version` | `hpm -v` | bare version string (script-friendly) |
| `hpm help [cmd]` | `hpm --help`, `hpm -h` | categorized command reference |

## How it works (short version)

1. **Resolve** — semver ranges in `package.json` are resolved to exact
   versions against the npm registry (or any registry you configure).
2. **Store** — each resolved `name@version` is fetched *only if missing*
   from `~/.hpm/store/sha512/<hash>/`, a global directory keyed by the
   sha512 of the package's extracted content (not its name — see
   [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md#3-why-content-addressable-storage)
   for why).
3. **Link** — a pnpm-style *virtual store* is built in each project's
   `node_modules/.hpm/`, hard-linking each package's own files from the
   global store (zero extra disk) and symlinking between packages to form
   a correct, isolated dependency graph — so `require()`/`import` work
   exactly like they do with npm, with no phantom/hoisted dependencies.
4. **Lock** — `hpm-lock.yaml` records the exact resolved graph so future
   installs (on this machine or any other) are reproducible without
   re-resolving semver ranges.

Full design rationale, including the tricky bit about *why hard links and
not symlinks* for a package's own files, is in
[`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md).

## Project structure

```
hpm/
├── bin/hpm.js              CLI entrypoint (commander)
├── src/
│   ├── commands/             one file per CLI command + shared install pipeline
│   ├── config/                ~/.hpmrc + env var + CLI-flag config
│   ├── registry/              npm-registry HTTP client, ETag caching
│   ├── resolver/               semver engine + dependency graph resolver
│   ├── store/                  content-addressable store, locking, GC
│   ├── installer/               parallel store materialization
│   ├── linker/                  virtual-store node_modules builder
│   ├── lockfile/                 hpm-lock.yaml read/write
│   ├── scripts/                   lifecycle script runner
│   └── utils/                      fs helpers, logging, manifest I/O
├── tests/                    node:test suite (unit + real-registry integration)
└── docs/                     architecture, lockfile spec, roadmap
```

## Testing

```bash
npm test
```

100 tests covering: semver resolution, atomic filesystem operations,
config precedence, the content-addressable store's dedup/multi-version/
integrity/read-only guarantees, cross-process locking (verified with real
concurrent async operations, not mocked), the linker's isolated
`node_modules` structure (verified by actually spawning `node -e
"require(...)"` and checking the output), interactive prompt flows
(`init`, `manage`) driven by a harness that waits for real prompt text
rather than guessed delays, workspace/monorepo installs (cross-member
`require()`, dedup across members), git dependencies (real GitHub clones,
re-materialization after the store is cleared, commit-level dedup),
network-instability fallback (a genuinely unreachable registry, verified
against a real dead domain), the built-in Node.js version manager, and
end-to-end integration tests against the real npm registry proving the
zero-redownload cross-project guarantee, offline-mode behavior, and the
newer discovery/management commands (`search`, `view`, `licenses`,
`clean`, `audit`, `publish` dry-run).

## Configuration

`~/.hpmrc`:

```ini
registry=https://registry.npmjs.org
store-dir=/home/you/.hpm/store
cache-dir=/home/you/.hpm/cache
concurrency=16
strict-peer-dependencies=false
```

Or via environment variables: `HPM_REGISTRY`, `HPM_CONCURRENCY`, etc.
Or via `hpm config set <key> <value>`.

## Documentation

| Doc | Contents |
|---|---|
| [`docs/USAGE.md`](./docs/USAGE.md) | Every command, with real example output |
| [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md) | Full design rationale and tradeoffs |
| [`docs/LOCKFILE.md`](./docs/LOCKFILE.md) | `hpm-lock.yaml` format specification |
| [`docs/VERIFICATION.md`](./docs/VERIFICATION.md) | Real transcript proving the dedup guarantee |
| [`docs/BENCHMARKS.md`](./docs/BENCHMARKS.md) | Benchmark methodology |
| [`docs/ROADMAP.md`](./docs/ROADMAP.md) | What's implemented vs. planned |
| [`CHANGELOG.md`](./CHANGELOG.md) | Release history |
| [`CONTRIBUTING.md`](./CONTRIBUTING.md) | How to work on hpm itself |

## Known limitations (honestly stated)

See [`docs/ROADMAP.md`](./docs/ROADMAP.md) for the full list. Headlines:
workspaces are not yet implemented; peer-dependency resolution is
simplified (no separate resolution contexts for conflicting peers); git
and tarball-URL dependency sources are recognized but not yet fetched;
lifecycle scripts are not sandboxed.

## License

MIT
