# Roadmap

This project implements Phase 1–3 in full and a substantial slice of
Phase 4. Below is what's real today vs. what's next, so nothing is
overstated.

## Done

- Content-addressable global store with atomic publish
- Cross-process locking, verified under real concurrent installs
- Full semver resolution (ranges, dist-tags, engines/os/cpu gating)
- Isolated (non-hoisted) `node_modules` via the hard-link + symlink
  virtual-store strategy, verified with real `require()`/`import` calls
- Lockfile with full reproducibility data
- Offline / prefer-offline modes, plus an automatic network-instability
  fallback (registry unreachable but content already cached → proceed
  with a clear notice, multi-version choice when ambiguous)
- HTTP metadata caching (ETag), retries, timeouts
- Mark-and-sweep garbage collection (`store prune`)
- Interactive `init`, `manage` (menu-driven dashboard), `why`,
  `view`/`info`, `search`, `licenses`, `clean`, `store status/usage/path`,
  `config get/set`, `doctor`, `version`, `help`, shell completion
- Lifecycle scripts (preinstall/install/postinstall), with
  `--ignore-scripts`
- `file:`/`link:` dependency sources
- **Workspaces / monorepos** — `"workspaces"` glob patterns (single
  trailing `*` per segment), `"workspace:*"` cross-member references
  linked live, one shared virtual store + dependency graph across all
  members
- **Git dependencies** — shallow clone → CAS-published tarball, commit-SHA
  content addressing for zero-network dedup across projects on the same
  commit, re-materialization from a lockfile after the store is cleared
- **`hpm audit`** — real npm bulk security-advisory API, not fabricated data
- **`hpm publish`** — safe-by-default (preview + auth + confirmation
  required before any real write)
- **`hpm node`** — built-in Node.js version manager (nvm/n-style)
- Path-traversal-safe tar extraction, integrity verification, read-only
  CAS entries

## Not yet implemented (next up)

1. **Full workspace glob semantics.** Currently only a single trailing
   `*` per pattern segment (`"packages/*"`) is supported — `**`, brace
   expansion (`{a,b}`), and negation patterns are not. Unsupported
   patterns fail clearly (`WorkspaceError`) rather than silently
   matching nothing.
2. **Strict peer dependency resolution.** Currently peers are recorded and
   optionally warned about; a real "peer resolution context" (à la pnpm,
   where incompatible peer requirements from different consumers get
   distinct virtual-store suffixes) is not implemented.
3. **Tarball-URL dependency sources** (a direct `https://.../pkg.tgz` with
   no git involved). Classified correctly, clearly reported as
   unsupported, not silently dropped — same treatment git deps got before
   this release.
4. **Byte-identical git tarball reproducibility.** A git dependency
   re-materialized from a lockfile (store was cleared) re-clones the
   exact same commit, but the wrapper tarball we build isn't guaranteed
   byte-identical across clones (file mtimes/ordering), so its recomputed
   integrity can differ from what was originally pinned. The SOURCE is
   still exactly reproducible (same commit → same tree); only the
   tarball wrapper's exact bytes aren't pinned bit-for-bit. Documented in
   `docs/ARCHITECTURE.md`, not silently glossed over.
5. **File-level (not package-level) content addressing**, to match pnpm's
   most disk-efficient mode for packages that share individual files
   across versions.
6. **Native semver/tar acceleration.** The semver engine and tar
   extraction are the two genuinely CPU-bound hot paths on very large
   monorepos; both are isolated behind small interfaces specifically so a
   native (napi/Rust) implementation can be swapped in later.
7. **Malicious package heuristics** beyond integrity verification (e.g.
   flagging install scripts with suspicious network/filesystem access
   patterns) — currently hpm only verifies integrity + sandboxes nothing
   about lifecycle script execution beyond `--ignore-scripts`.
8. **Long-path mitigation on Windows** for extremely deep dependency
   trees, beyond the CAS's already-short hashed paths.
9. **Windows `.zip` extraction for `hpm node install`** — Node.js
   distributes Windows builds as `.zip`, not `.tar.gz`; only the
   Linux/macOS path is implemented today, and the command says so clearly
   rather than pretending to work.
10. **Reference-counted incremental GC** as an optional faster alternative
    to full mark-and-sweep for very large stores (thousands of projects).

## Deliberately out of scope for this project

- A Plug'n'Play (zero-`node_modules`) mode — real `node_modules/` was
  chosen for maximum compatibility with the existing tool ecosystem (see
  ARCHITECTURE.md §12).
- Sandboxed/containerized lifecycle script execution — flagged as a known
  gap, not attempted, since it requires OS-level sandboxing primitives
  beyond what's reasonable for this project's scope.

