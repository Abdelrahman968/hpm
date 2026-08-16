# Contributing to hpm

## Getting set up

```bash
git clone <this-repo> && cd hpm
npm install
npm test
```

`npm test` runs the full `node:test` suite (39 tests). A handful of
filesystem-permission tests are skipped automatically when running as
root (permission bits are meaningless for root), which is expected in
some CI/container setups.

Two of the test files hit the real npm registry
(`tests/integration.install.test.js`, and indirectly `store.test.js`'s
network-free fixtures do not — only the integration file needs network).
If you're offline, run everything else with:

```bash
node --test tests/*.test.js --test-name-pattern='^(?!.*integration).*$'
```

or simply skip `tests/integration.install.test.js` manually.

## Project layout

See the "Project structure" section of `README.md`. The short version:
each `src/` subdirectory is one architectural module (store, resolver,
linker, lockfile, etc.), and `src/commands/` has one file per CLI
subcommand plus a shared `_installCore.js` pipeline that `install`,
`add`, `remove`, and `update` all funnel through.

## Before opening a PR

1. **Read `docs/ARCHITECTURE.md` first**, especially §4 (hard links vs.
   symlinks) if you're touching `src/linker/`. This is the single easiest
   place to introduce a subtle, hard-to-notice `require()` regression —
   any change there should be verified by actually spawning a `node -e
   "require(...)"` subprocess against the built tree, the way
   `tests/linker.test.js` does, not just by checking that the right files
   exist.
2. **Run the full test suite** and add tests for new behavior in the same
   style as the existing files: prefer testing through the public
   interface of a module (`Store.ensurePackage`, `Linker.link`, CLI
   subprocess calls) over reaching into internals.
3. **Update `docs/ROADMAP.md`** if you're closing a gap it lists, and
   **update `CHANGELOG.md`** under `[Unreleased]`.
4. **Don't silently expand scope.** If you're implementing something
   `docs/ROADMAP.md` flags as not-yet-done (workspaces, git dependency
   sources, etc.), say so explicitly in the PR description and update the
   roadmap doc in the same PR — the project's whole ethos is not
   overstating what's implemented.

## Style notes

- ESM throughout (`"type": "module"` in `package.json`) — no `require()`
  in `src/`, only in generated test fixtures where we're deliberately
  exercising CJS resolution.
- Prefer small, single-purpose modules with a comment block at the top
  explaining *why*, not just *what* — see any file in `src/store/` or
  `src/linker/` for the expected level of detail on non-obvious decisions.
- Errors surfaced to the CLI should go through `printFriendlyError()`
  (`src/utils/log.js`), not a raw thrown stack trace — see
  `src/commands/install.js`'s `handleInstallError` for the pattern.

## Reporting bugs

Please include:
- Your OS and Node.js version (`hpm doctor` output is ideal)
- The exact command you ran
- Whether the issue reproduces with a fresh `~/.hpm` store
  (`mv ~/.hpm ~/.hpm.bak` to test), which helps distinguish a store
  corruption issue from a resolution/linking bug
