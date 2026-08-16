# Changelog

All notable changes to this project are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project follows [Semantic Versioning](https://semver.org/) once it
reaches 1.0.0. Until then, minor versions may include breaking changes to
the lockfile format or store layout (see "Migration notes" below when that
happens).

## [Unreleased]

### Added
- **Workspaces / monorepo support.** `hpm install` automatically detects
  a `"workspaces"` field in the root `package.json` and switches to a
  dedicated workspace install pipeline: every member is resolved against
  ONE shared `Resolver`, so a dependency needed by multiple members is
  fetched/stored exactly once; one shared virtual store lives at the
  monorepo root (`node_modules/.hpm/`); each member's own `node_modules/`
  only gets symlinks for its OWN direct deps, including `"workspace:*"`
  references to sibling members, which link directly to that sibling's
  live source directory (edits are visible immediately, no republish
  step). Verified end-to-end: cross-member `require()` resolves to live
  source, a shared external dependency gets exactly one physical copy
  (same inode) across members, and lockfiles are reproducible. Only
  single-trailing-star glob patterns are supported (`"packages/*"`) —
  full glob semantics are a known gap, see `docs/ROADMAP.md`.
- **Git dependencies.** `git+https://...`, bare `https://...git`, and
  GitHub shorthand (`user/repo`, `user/repo#branch`) specifiers now
  resolve for real: shallow clone → tarball → published into the SAME
  content-addressable store as registry packages, so git dependencies
  get full deduplication for free. A store-level git index
  (`(repo URL, exact commit SHA) -> integrity`) means two projects
  pinned to the identical commit share one physical copy with zero
  network calls for the second one. Handles a real GitHub limitation
  (shallow clone by arbitrary commit SHA isn't broadly supported) by
  falling back to a full clone + checkout when a spec pins an exact SHA.
  Re-materializes correctly if the store is cleared but a lockfile still
  references a git-sourced package.
- **`hpm audit`** — checks every resolved registry-sourced package
  against npm's real bulk security-advisory API (the same endpoint `npm
  audit` uses). Groups findings by severity, exits non-zero for
  critical/high findings, supports `--json`.
- **`hpm completion [bash|zsh]`** — a real, working shell completion
  script (verified by sourcing it and driving `compgen`): top-level
  command completion plus context-aware completion for `hpm run`, `hpm
  store`, `hpm cache`, `hpm config`.
- **`hpm publish`** — packs and publishes via npm's documented publish
  API. Safe-by-default: always previews first, refuses `"private": true`
  packages, requires both a configured auth token AND an interactive
  confirmation before any real write.
- **Network-instability fallback.** If the registry becomes unreachable
  mid-session (not explicit `--offline`) but a package was downloaded
  before, install now proceeds automatically using the cached version
  with a clear message naming the exact version used. If multiple
  cached versions exist and a real terminal is attached, you're prompted
  to choose; non-interactive contexts auto-pick the newest.
- **`hpm node`** — a small built-in Node.js version manager (nvm/n-style):
  `list [--remote]`, `install <version>`, `use <version>`, `current`,
  `uninstall <version>`. Uses a `current` symlink + tiny PATH shims so
  switching versions never requires touching PATH again after one-time
  setup. Requires network access to `nodejs.org` specifically (a
  different host than the npm registry) — fails with a clear message if
  your network policy blocks it, rather than hanging.
- New CLI surface: `-v`/`-V`/`--version`, `hpm version` (detailed),
  `hpm help [command]`, `hpm view <pkg> [field]` (extends `info`),
  `hpm search <term>`, `hpm licenses [--json]`, `hpm clean`, `hpm manage`
  (interactive menu).

### Fixed
- **Major offline/network-fallback performance fix.** Every package
  resolution independently paid a full retry-and-backoff cost (~7s) when
  the registry was unreachable, even though the network-instability
  fallback (see above) would end up using the local store anyway — for a
  69-package tree, this meant well over a minute of pure waiting on an
  install that had nothing left to actually download. `RegistryClient`
  now has a circuit breaker: after the FIRST confirmed-unreachable
  failure (a full retry cycle exhausted), it stops retrying for
  subsequent packages for 20 seconds, making one fast probe attempt
  instead (3s timeout, no backoff) so recovery is still noticed quickly.
  Default retry backoff was also tightened (500ms–4s instead of
  1s–8s). Measured impact: a 69-package offline-network install went
  from ~14s for just 2 packages (linear per-package cost) to ~2.4s for
  the full 69-package tree. Verified with a dedicated regression test
  asserting the whole install completes well under 15s.
- Git-sourced tarballs are extracted without the npm-style `package/`
  root-stripping registry tarballs need.
- Node materialization now correctly re-clones `git`-sourced nodes
  loaded purely from a lockfile after the store is cleared, and
  reconciles the node's `integrity` field when a re-clone legitimately
  produces different tarball bytes for the same commit (previously left
  the linker looking for a stale content address).
- The network-instability fallback's interactive prompt now only
  triggers when attached to a real TTY — it previously hung indefinitely
  waiting for input in non-interactive contexts (CI, piped stdin).
- The "Packages: N" install summary previously undercounted whenever the
  graph contained non-registry-sourced nodes (git, workspace, file/link).
- De-flaked two timing-fragile tests (fixed-delay concurrency check,
  fixed-delay interactive-typing simulation) by replacing them with
  structural/wait-for-actual-output assertions; `npm test` now runs with
  `--test-concurrency=2` to reduce contention from the network- and
  subprocess-heavy integration suite.

## [0.2.0]

### Added
- **Interactive `hpm init`** — npm-init-style prompts (name, version,
  description, entry point, module type, test command, git repository,
  keywords, author, license), with a boxed `package.json` preview and a
  final "Is this OK?" confirmation before anything is written. Declining
  aborts cleanly with no file created. `hpm init --yes` (or `-y`) skips
  all prompts and writes the previous all-defaults behavior instantly,
  for scripting/CI use.
- **Richer offline-mode messaging.** `--offline` now prints a clear
  banner the moment it's enabled, lists every package it served from the
  local store (name@version, not just a count), and — if a package truly
  isn't available locally — fails with a specific, actionable error
  (`OfflinePackageMissingError`) naming the exact package/version and
  suggesting next steps, instead of a generic message.
- **Visual install summary.** Every install now ends with a bordered
  summary box (packages / downloaded / from store / mode / elapsed
  time), color-coded (green for normal installs, magenta for offline).
- **Live progress bar** during package materialization for installs of
  more than 3 packages (suppressed automatically under `--verbose`,
  where per-package log lines are more useful than a bar).
- New reusable terminal UI helpers in `src/utils/log.js`: `box()`,
  `banner()`, `log.offline()`, `isVerbose()`/`isSilent()`.
- New `src/utils/prompt.js`: minimal `ask`/`confirm`/`choose` prompt
  helpers built on `node:readline/promises`, no extra dependency.
- Tests: `tests/init.test.js` (full interactive flow, decline flow,
  `--yes` flow, existing-file-refusal, all via realistic incremental
  stdin simulating real typing) and two new offline-mode integration
  tests in `tests/integration.install.test.js`; `tests/log.test.js` for
  the new UI helpers.
- **`-v` / `-V` / `--version`** — bare version string (npm-style,
  script-friendly). **`hpm version`** (subcommand) — a boxed, detailed
  view: Node.js version, platform, configured registry, store path, and
  cached package count.
- **`hpm help [command]`** — categorized command reference grouped by
  purpose (project setup, dependencies, running code, discovering
  packages, store/cache/config, diagnostics & management); `hpm help
  <command>` shows that one command's own usage. The same banner is
  prepended to the default `-h`/`--help` output too, so both entry
  points into help look and feel consistent.
- **`hpm manage`** — an interactive, menu-driven dashboard for the
  actions used most often (add, remove, update, outdated, dependency
  tree, run a script, store status/usage/prune, clean & reinstall,
  doctor), looping until you choose to exit. Thin layer over the exact
  same command functions the direct CLI commands use — no divergent
  behavior.
- **`hpm search <term>`** — search the registry (same `-/v1/search`
  endpoint `npm search` uses) and print ranked results with version and
  description.
- **`hpm view <pkg> [field]`** (aliased as `hpm info` for the no-field
  case) — extended the previous `info` command to optionally print a
  single dot-path field (`hpm view react version`, `hpm view react
  dependencies`, `hpm view react dist.tarball`), which is what scripting
  against package metadata actually needs.
- **`hpm licenses`** — summarizes the license of every resolved
  dependency, read from each package's own `package.json` as actually
  installed (not registry metadata, which can lag), grouped by license
  with a warning for any package with no discoverable license field.
  Supports `--json` for machine-readable output.
- **`hpm clean`** — wipes `node_modules/` and the lockfile and
  reinstalls from `package.json`, with a confirmation prompt (skippable
  with `-y`/`--yes`; `--no-reinstall` to only delete). The global store
  is never touched, so the reinstall afterward typically needs zero new
  downloads.

### Fixed
- Hardened `src/utils/prompt.js` against a `readline` interface that
  auto-closes between prompts (e.g. when real work like a network
  install happens between two questions in `hpm manage`) — it now
  transparently recreates the interface instead of throwing
  `ERR_USE_AFTER_CLOSE` on the next `ask()`/`confirm()`/`choose()` call.
- De-flaked two tests that used fixed-delay timers to simulate
  interactive typing (`tests/storeLock.test.js`'s independent-locks
  test, `tests/init.test.js`'s interactive flows) — both flaked under
  CPU-contended/parallel test execution. Replaced with structural
  assertions (lock overlap by timestamp, not a wall-clock budget) and a
  wait-for-actual-prompt-text harness (instead of guessed delays)
  respectively. Verified with 15 consecutive stress runs of the full
  suite under reduced test concurrency with zero failures.

## [0.1.1]

### Changed
- **Project renamed from `mypm` to `hpm`.** All user-facing paths changed
  accordingly: config file `~/.hpmrc`, global store `~/.hpm/`, lockfile
  `hpm-lock.yaml`, environment variable prefix `HPM_*`, virtual store
  directory `node_modules/.hpm/`. If you have an existing `~/.mypmrc` or
  `~/.mypm` store from before this rename, it will not be picked up
  automatically — move/rename it (`mv ~/.mypm ~/.hpm`, `mv ~/.mypmrc
  ~/.hpmrc`) or just let a fresh store rebuild itself (existing packages
  will simply re-download once into the new location).

Tracking ground for Phase 4 work — see `docs/ROADMAP.md` for the full list.
Nothing else merged yet.

## [0.1.0] — Initial MVP

First working end-to-end release. Verified against the real npm registry
(see `docs/VERIFICATION.md` for the full transcript).

### Added

**CLI**
- `hpm init` — scaffold a `package.json`
- `hpm install` (`i`) — install from `package.json` / `hpm-lock.yaml`,
  with `--offline`, `--prefer-offline`, `--ignore-scripts`, `--force`
- `hpm add <pkg...>` — with `-D`/`--dev`, `-O`/`--optional`, `-E`/`--exact`
- `hpm remove` (`rm`, `uninstall`)
- `hpm update` (`up`, `upgrade`)
- `hpm outdated`
- `hpm list` (`ls`), with `--depth` and `--all`
- `hpm run <script>` and `hpm exec <command>`
- `hpm why <pkg>` — dependency + store-sharing transparency
- `hpm info <pkg>`
- `hpm store path/status/usage/prune`
- `hpm cache clean`
- `hpm config get/set`
- `hpm doctor`

**Core architecture**
- Content-addressable global store (`~/.hpm/store/sha512/...`), keyed by
  the sha512 hash of each package's extracted content, not by name —
  see `docs/ARCHITECTURE.md#3`
- Cross-project deduplication: verified with real inode sharing across
  four test projects (three on the same version, one on a different
  version) — see `docs/VERIFICATION.md`
- Isolated (pnpm-style, non-hoisted) `node_modules` via a virtual store
  at `node_modules/.hpm/`: package content is **hard-linked** (not
  symlinked) from the global store, with symlinks/junctions only between
  different packages' virtual-store entries — see `docs/ARCHITECTURE.md#4`
  for why the naive symlink-only approach breaks Node's `require()`
- Read-only CAS entries (protects shared hard-linked content from
  accidental mutation by lifecycle scripts)
- Full semver resolution: `^`, `~`, `>=`, exact versions, `*`, `latest`
  dist-tag, `npm:` aliases; `engines`/`os`/`cpu` gating
- Cross-process locking (atomic `mkdir`) — verified under real concurrent
  installs racing on the same new package (3 processes → 1 download)
- Atomic store publishing (staging dir + `rename()`), safe under crash
  and under a concurrent-publish race to the same content address
- `hpm-lock.yaml` — full reproducibility data (versions, integrity,
  resolved URLs, dependency edges, peer/optional metadata) —
  see `docs/LOCKFILE.md`
- HTTP registry client with ETag caching, retries, and timeouts
- Mark-and-sweep garbage collection (`store prune`), using a lightweight
  known-projects registry as the liveness source of truth
- `file:` / `link:` dependency sources
- Path-traversal-safe tar extraction, integrity verification against
  registry-provided hashes
- Lifecycle scripts (`preinstall`/`install`/`postinstall`), disableable
  via `--ignore-scripts` or config
- Human-readable, actionable error messages (no raw `ENOENT`)

**Testing**
- 39 automated tests (`node:test`): semver engine, atomic filesystem
  operations, config precedence, store dedup/multi-version/integrity/
  read-only guarantees, cross-process locking, linker correctness
  (verified by actually spawning `node -e "require(...)"`), and
  integration tests against the real npm registry

**Docs**
- `README.md`, `docs/ARCHITECTURE.md`, `docs/LOCKFILE.md`,
  `docs/ROADMAP.md`, `docs/VERIFICATION.md`, `docs/BENCHMARKS.md`,
  `docs/USAGE.md`

### Known limitations

Not yet implemented: workspaces/monorepos, strict peer-dependency
resolution contexts (conflicting peer requirements), git and tarball-URL
dependency sources, file-level (as opposed to package-level) content
addressing, sandboxed lifecycle script execution. All tracked in
`docs/ROADMAP.md` — none silently dropped.
