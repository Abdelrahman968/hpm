# hpm Architecture

## 1. High-level diagram

```
                         ┌────────────────────────┐
                         │          CLI            │  bin/hpm.js (commander)
                         └───────────┬─────────────┘
                                     │
          ┌──────────────────────────┼──────────────────────────┐
          │                          │                          │
   ┌──────▼──────┐           ┌───────▼───────┐          ┌───────▼───────┐
   │Config Manager│           │ Command Layer │          │  Diagnostics  │
   │ (~/.hpmrc)  │           │ (init/add/rm/ │          │   (doctor)    │
   └──────────────┘           │ update/run/…) │          └───────────────┘
                               └───────┬───────┘
                                       │
             ┌─────────────────────────┼─────────────────────────┐
             │                         │                         │
     ┌───────▼────────┐        ┌───────▼────────┐        ┌───────▼────────┐
     │Dependency       │        │ Lockfile        │        │ Workspace       │
     │Resolver         │───────▶│ Manager         │        │ Manager (Phase 4)│
     │(semver engine)  │        │ (hpm-lock.yaml)│        └────────────────┘
     └───────┬────────┘        └────────────────┘
             │
     ┌───────▼────────┐        ┌────────────────┐        ┌────────────────┐
     │Registry Client  │───────▶│  Installer      │───────▶│  Global Store   │
     │(HTTP+ETag cache)│        │ (parallel fetch)│        │  (CAS, sha512)  │
     └────────────────┘        └────────────────┘        └───────┬────────┘
                                                                    │
                                                            ┌───────▼────────┐
                                                            │    Linker       │
                                                            │ (virtual store, │
                                                            │  hard links +   │
                                                            │  symlinks)      │
                                                            └───────┬────────┘
                                                                    │
                                                            ┌───────▼────────┐
                                                            │  node_modules/  │
                                                            │  (per project)  │
                                                            └────────────────┘

  Cross-cutting: Store Lock (concurrency), Garbage Collector, Script Runner
```

## 2. The package lifecycle (one `hpm install`)

1. **Load config** — `~/.hpmrc`, env vars (`HPM_*`), CLI flags, in that
   increasing order of precedence.
2. **Read manifest** — `package.json` in the project root.
3. **Resolve or reuse** — if `hpm-lock.yaml` exists and this is a plain
   `hpm install` (not `add`/`remove`/`update`/`--force`), the resolution
   step is skipped entirely: the lockfile's pinned `name@version` graph is
   used verbatim. Otherwise the **Resolver** walks the manifest's
   `dependencies`/`devDependencies`/`optionalDependencies`, fetching
   registry metadata (through the **Registry Client**'s ETag-cached HTTP
   layer) and picking the highest version satisfying each semver range.
4. **Materialize the store** — for every resolved `name@version`, the
   **Installer** asks the **Store** to `ensurePackage()`. The store checks,
   in order: (a) a fast name@version → hash index, (b) direct
   content-address existence if the registry already told us the expected
   integrity, (c) — only if truly absent and not `--offline` — download the
   tarball, verify its integrity, extract it, and atomically publish it
   into the CAS. Concurrent installs of the same package block on a
   cross-process lock so N parallel `hpm install`s cause at most 1
   download.
5. **Link** — the **Linker** builds `node_modules/.hpm/<name>@<version>/…`
   virtual-store entries (hard-linking each package's own files from the
   CAS, symlinking to its dependencies' virtual-store entries), then
   symlinks the project's direct dependencies into the real
   `node_modules/`.
6. **Write the lockfile** — every resolved node's exact version, resolved
   URL, integrity, and dependency edges are serialized to
   `hpm-lock.yaml`.
7. **Run lifecycle scripts** — unless `--ignore-scripts`, any resolved
   package declaring `preinstall`/`install`/`postinstall` has those run
   with `node_modules/.bin` on `PATH`.

## 3. Why content-addressable storage?

Keying the store by **sha512 of the tarball's extracted content**, not by
`name@version`, was the single most important architectural decision:

- **Correctness under multiple sources.** Two different registries (or a
  private registry mirror, or a hand-built tarball) can legally produce
  different bytes for the same `name@version`. A version-keyed store would
  either silently prefer whichever copy arrived first, or need extra
  bookkeeping to disambiguate. A hash-keyed store makes this a non-issue:
  identical bytes always collide onto the same entry; different bytes
  never do, regardless of what version string they claim.
- **Free corruption detection.** If a store directory's actual content
  doesn't hash back to its own directory name, it's provably corrupt —
  the address IS the checksum. This makes `hpm doctor`/self-healing
  straightforward in principle (delete + refetch), rather than requiring
  a separate manifest of "known-good" hashes to cross-check against.
- **Tamper evidence.** Nothing can overwrite a store entry's bytes without
  changing what address those bytes live at.

The tradeoff: content addressing means you cannot "peek" at what's in the
store by name alone — hence the `indexes/by-name/` lookup table, which
exists purely as a fast, disposable cache (never trusted for integrity;
always re-verified against the CAS before being returned).

## 4. Why hard links (not symlinks) for a package's own files?

This was the trickiest bug in building hpm, and worth explaining in
detail because it's exactly the kind of thing that looks fine until you
actually run `require()`.

**The naive approach:** symlink each package's content directory straight
from the global store into its virtual-store slot:

```
node_modules/.hpm/express@5.1.0/node_modules/express  --(symlink)-->  ~/.hpm/store/sha512/0d/3f5c.../package/
```

This looks elegant and costs zero extra inodes. It is also broken. Node's
CommonJS loader calls `fs.realpath()` on every resolved module file (this
is how it dedupes the module cache and is the default unless you pass
`--preserve-symlinks`). Once `realpath()` resolves through that symlink,
`module.filename`/`__dirname` become the **physical CAS path** —
`~/.hpm/store/sha512/0d/3f5c.../package/lib/express.js` — which has no
sibling `node_modules/` at all. Any `require('body-parser')` from inside
`express`'s source fails with `MODULE_NOT_FOUND`, even though body-parser
*is* correctly linked as a sibling in the virtual store — Node never gets
there because it already "escaped" the virtual store's directory
structure via the symlink.

**The fix (and what pnpm actually does):** hard-link the individual
*files* — not the directory — from the CAS into
`node_modules/.hpm/express@5.1.0/node_modules/express/`. A hard link is a
second directory entry pointing at the same inode; it is indistinguishable
from a "real" file to `realpath()`, which just returns the path you asked
about (minus any symlink components) — and there are none in this path.
`__dirname` now correctly stays inside the virtual store, where
`node_modules/body-parser` (itself a symlink to *body-parser*'s own
virtual-store entry, which was hard-linked the same way) is reachable by
Node's normal upward directory walk.

Only the **links between different packages' virtual-store entries** are
symlinks/junctions — that's fine, because those targets are themselves
hard-linked real directories, so `realpath()` resolving through one just
lands you inside another legitimate part of the virtual store, not outside
it.

**Known limitation vs. pnpm:** pnpm's production implementation stores a
*content-addressed index per file* (not per package) inside the CAS, so
hard-linking is truly file-granular and immune to whole-package identical
subsets being duplicated. hpm's MVP hard-links an entire package
directory as a unit, which is simpler but means it can't share individual
identical files *across different package versions* the way pnpm's most
aggressive mode can. This is a reasonable Phase-4 optimization, not a
correctness issue.

## 5. Store safety: read-only CAS entries

Because hard-linked files share an inode with the CAS master copy, a
mutation performed *through any hard-linked path* (e.g. a broken
postinstall script that does `fs.writeFileSync` on one of its own files)
would silently corrupt that content for **every other project on the
machine** sharing that hash. hpm makes every published CAS entry
read-only (`chmod 555` dirs / `444` files) immediately after
extraction and before it's linked into any project. A script that tries
to mutate its own package files now fails loudly with `EACCES` instead of
silently poisoning shared state — a deliberate corruption→crash tradeoff.

*(Note: on Linux/macOS, the `root` user bypasses file-mode permission
bits entirely — this protection is only meaningful for regular, non-root
users, which is the expected operating mode for a package manager.)*

## 6. Peer dependencies

Peer dependencies are **not** auto-installed as regular dependencies and
are **not** duplicated per-consumer. They are recorded on each resolved
node (`peerDependencies`, `peerDependenciesMeta`) for `hpm why`/`doctor`
inspection, and hpm's default behavior (`auto-install-peers: true` in
config) is to let the consuming project's own resolution supply them —
i.e. a peer dep is expected to already be reachable via the ordinary
dependency graph (typically because the top-level project itself declares
it, or a sibling package does). This mirrors how peer deps work at
runtime: they're resolved via Node's directory walk exactly like any other
`require()`, so as long as *some* virtual-store entry higher up the chain
provides a satisfying version, it works. Strict peer dependency validation
(`strict-peer-dependencies: true`) is implemented as a warning pass over
the resolved graph; hard-failing on unmet peers is a Phase-4 item (see
ROADMAP.md).

## 7. Multiple versions

Because the virtual store key is `<name>@<version>` (encoded as
`name@version`, with `/` → `+` for scoped packages), two different
versions of the same package **cannot collide** — they occupy distinct
directories (`node_modules/.hpm/debug@2.6.9/` vs.
`node_modules/.hpm/debug@4.3.4/`), each with their own dependency
sub-graph linked inside. Whichever consumer needed which version has its
dependency edge point at the correct virtual-store key. This is the same
mechanism that makes deduplication possible in the other direction: when
two consumers need the *same* version, their edges point at the *same*
virtual-store key, and `_buildVirtualNode` memoizes construction (a `built`
Set) so that key's directory is built exactly once per install, no matter
how many consumers reference it.

## 8. Integrity verification

Every tarball download is hashed (`sha512`) immediately after download,
before extraction. If the registry provided an expected `integrity` (or
legacy `shasum`) in its metadata, the computed hash is checked against it
— any mismatch raises `IntegrityError` and the install aborts rather than
publishing unverified content. If no expected integrity was available
(some private registries omit it), the actual computed hash becomes the
content address the package is stored and referenced under, so integrity
is self-enforcing by construction: you can't "poison" an address, because
the address is derived from the exact bytes being stored.

## 9. Concurrency

Two independent safety mechanisms combine to make concurrent installs
safe:

1. **Locking (prevents redundant work).** `store/storeLock.js` uses
   `fs.mkdir` (without `recursive`) as an atomic test-and-set primitive —
   POSIX and NTFS both guarantee this is atomic at the kernel level. Before
   downloading `name@version`, a process must acquire
   `~/.hpm/locks/fetch-<name>-<version>.lock/`; if another process holds
   it, we poll with backoff until it's released (or judged stale — see
   below) or we time out. This is why, in our concurrency test, three
   processes racing on the same brand-new package produced exactly one
   network download.
2. **Atomic publish (prevents corruption even if locking is somehow
   bypassed).** `fsUtils.atomicRenameDir` builds new store content in a
   staging directory, then `rename()`s it into its final content-addressed
   location. `rename()` on a directory is atomic on the same filesystem —
   readers never observe a half-extracted package. If a race causes two
   processes to publish the *same* address, the loser's rename fails with
   `ENOTEMPTY`/`EEXIST`; since the address IS the hash of the content, this
   is provably a no-op (identical bytes), so we simply discard the
   staging copy rather than erroring.

Stale-lock detection (a process died mid-install, e.g. `kill -9`) is
handled by recording `{pid, acquiredAt}` in the lock directory and
treating a lock as stale if its owning PID is no longer alive (checked via
`process.kill(pid, 0)`) or it's older than a configurable threshold.

## 10. Garbage collection

A store entry is **live** if any project hpm knows about (a lightweight
`known-projects.json` registry, appended to on every successful install)
has a `hpm-lock.yaml` referencing that entry's exact content hash.
`hpm store prune` does a full mark-and-sweep on demand: read every known
project's lockfile, union all referenced integrities, then delete any CAS
entry not in that set. This is intentionally a full sweep rather than
incremental reference counting — reference counts are notoriously easy to
get wrong under crashes (a counter increment that doesn't survive a
`kill -9` leaks; a decrement that fires twice under a race deletes live
content) and a full sweep over lockfiles (pure disk reads, no network) is
cheap enough to run on demand.

## 11. Windows vs. POSIX

| Concern | POSIX (Linux/macOS) | Windows |
|---|---|---|
| Directory links | `symlink(target, type='dir')`, relative path | `symlink(target, type='junction')`, **must** be absolute — junctions don't support relative targets |
| Unprivileged symlinks | Always allowed | Historically required admin/Developer Mode for *file* symlinks; **junctions do not have this restriction**, which is exactly why hpm always requests `'junction'` on Windows for directory links, sidestepping the permission issue entirely |
| Hard links | POSIX `link()`, same filesystem only | `fs.link()` maps to `CreateHardLink`, works the same way — same-volume only (`EXDEV` across drives, same fallback-to-copy path is used on both platforms) |
| Executable shims | Symlink into `node_modules/.bin`, `chmod +x` | `.cmd` wrapper script written into `node_modules/.bin` (no reliance on symlinks for bins at all) |
| Locking primitive | atomic `mkdir` | atomic `mkdir` (NTFS gives the same atomicity guarantee for directory creation) |
| Path length | Effectively unbounded | Historically 260 chars (`MAX_PATH`) unless long-path support is enabled; the CAS's short, hash-bucketed paths (`sha512/<2 chars>/<hex>/package/...`) are a deliberate mitigation — they're much shorter than an equivalent `node_modules/a/node_modules/b/node_modules/c/...` hoisted chain would be, though very deeply nested packages can still be a problem, tracked in ROADMAP.md |

## 12. How this compares to pnpm internally

- **Same core idea:** content-addressable global store + hard-linked,
  non-hoisted, symlink-nested `node_modules`. This is deliberately
  pnpm-inspired, not reinvented.
- **Coarser content addressing:** pnpm's most advanced store layout
  addresses individual *files*; hpm addresses whole *package versions*.
  Simpler, slightly less space-optimal across packages that happen to
  share individual files (rare in practice for JS source).
- **Simpler peer dependency resolution:** pnpm does full peer-dependency
  graph resolution with duplicate "peer contexts" when consumers need
  incompatible peer versions; hpm's MVP relies on the natural directory
  walk and only warns on mismatches (`strict-peer-dependencies`), not
  computing separate resolution contexts per peer signature. A real
  correctness gap for advanced peer-dep scenarios — flagged in
  ROADMAP.md, not hidden.
- **No Plug'n'Play mode:** hpm always materializes a real
  `node_modules/` tree (matching npm/pnpm's default, not Yarn Berry's
  PnP). This maximizes compatibility with the enormous number of tools
  that assume `node_modules/` exists on disk.

## 13. Why Node.js/JavaScript (not Rust/Go) for the implementation?

- **Ecosystem fit.** A JS package manager's core hard problems — HTTP
  registry semantics, npm's specific tarball/`package.json` conventions,
  lifecycle script execution, `node_modules` resolution semantics — are
  all *Node.js runtime and ecosystem* concerns. Implementing in Node means
  the resolution logic can be exercised against the exact runtime it's
  managing dependencies for, and the CLI installs via the very ecosystem
  it serves (`npm install -g hpm` requires no cross-compilation, no FFI
  boundary, no separate release pipeline per OS/arch).
- **The actual bottlenecks are I/O, not CPU.** Downloading tarballs,
  extracting archives, and hard-linking files are all I/O-bound; Node's
  event loop with `Promise.all`-style bounded concurrency (see
  `installer.js`) parallelizes this about as well as a compiled language
  would for this workload, since the limiting factor is disk/network
  throughput, not per-byte processing cost.
- **Where a compiled language WOULD matter:** semver range parsing across
  a huge dependency graph, and tarball extraction throughput on very large
  monorepos, are the two places Rust/Go could meaningfully help — which is
  why `resolver/semverEngine.js` is deliberately isolated behind a small
  functional interface (`satisfies`, `maxSatisfying`, `compare`, …) with a
  comment noting it's the intended seam for swapping in a native (napi)
  implementation later without touching resolver logic. This is a
  concrete, scoped Phase-4 item, not a vague aspiration.

## 14. Alternate sources (`file:`, `link:`, git, workspace)

The resolver classifies every dependency specifier
(`resolver/semverEngine.js#classifySpecifier`) before deciding how to
resolve it.

- **`file:`/`link:`** resolve to a node whose "content" is the given
  local path, symlinked rather than hard-linked into the virtual store,
  since local dev packages are expected to change live.
- **`workspace:*`** (see §15) resolves to a sibling monorepo member's
  live source directory, symlinked the same way as `file:`/`link:` for
  the same reason.
- **git** (`git+https://...`, `github:user/repo`, bare `user/repo`)
  resolves via `resolver/gitResolver.js`: shallow clone → tarball →
  published into the CAS exactly like a registry tarball, so it gets the
  full deduplication story for free. See §16 for the details and the one
  real wrinkle this surfaced.
- **Tarball URLs** (a direct `https://.../pkg.tgz`, no git involved) are
  recognized and reported clearly as not-yet-implemented (a warning
  naming the exact package + specifier, not a silent skip) — tracked in
  `docs/ROADMAP.md`.

## 15. Workspaces / monorepos

A root `package.json` with a `"workspaces"` array switches `hpm install`
onto a dedicated pipeline (`src/commands/_workspaceInstall.js`) rather
than the single-project one. The key decision: every member is resolved
against **one shared `Resolver` instance**, so its `nodes` Map
accumulates across all members exactly the way a single project's does
across its own dependency tree — a package needed by three different
workspace members at the same version is fetched/stored once, not three
times, for the identical reason cross-*project* dedup works (see §3–4).

The virtual store (`node_modules/.hpm/`) is built **once**, at the
monorepo root, from that combined graph. Each member then only needs its
own direct-dependency symlinks pointing into that one shared store — this
is why the Linker is split into `buildVirtualStore()` (call once) and
`linkDirect()` (call once per member): calling the old combined `link()`
once per member would have rebuilt the entire shared store redundantly
for every member, correct but wasteful.

`"workspace:*"` dependencies are resolved to the sibling member's actual
directory (not a copy, not the CAS) and linked with a symlink, matching
`file:`/`link:` semantics — editing the sibling's source is immediately
visible to anything depending on it, with no republish/reinstall step,
which is the entire point of a workspace reference.

The lockfile format gained a `workspaces:` section (see
`docs/LOCKFILE.md`) mapping each member name to its own direct
dependencies, while `packages:` remains the single deduplicated pool
shared by the root and every member.

**Known limitation:** only a single trailing `*` per glob segment is
supported (`"packages/*"`). Anything else (`**`, brace expansion,
negation) fails with a clear `WorkspaceError` rather than silently
matching the wrong thing or nothing at all.

## 16. Git dependencies — the SHA shallow-clone wrinkle

Building git dependency support surfaced a real, non-obvious platform
limitation worth documenting explicitly, the same way §4 documents the
hard-link-vs-symlink issue.

The naive approach — `git clone --depth 1 --branch <ref> <url>` — works
fine for branch and tag names. It does **not** work when `<ref>` is an
exact commit SHA: GitHub (and most git hosts, without server-side
`uploadpack.allowReachableSHA1InWant` enabled) reject shallow-cloning an
arbitrary commit that isn't the tip of an advertised ref. A dependency
pinned like `github:user/repo#a1b2c3d...` would fail outright with this
naive approach.

The fix: `GitResolver` detects a 40-hex-character ref and, only in that
case, falls back to a full clone followed by an explicit `git checkout
<sha>` — heavier, but correct. This same "exact commit" path is also
what re-materializes a git dependency from a lockfile after the store has
been cleared (the lockfile only ever records a resolved commit SHA, never
a floating branch name, precisely so re-materialization is unambiguous).

A second, deliberate optimization: before doing ANY git operation for a
SHA-pinned spec, `GitResolver` checks a store-level index —
`(repo URL, commit SHA) → content integrity` — the same pattern as the
by-name/version index registry packages use. If a different project on
the machine already resolved this exact commit, the second one costs
**zero** git operations, not just zero *extra disk*. This is what makes
"two projects pinned to the same commit" match the "second project needs
zero downloads" guarantee that's the whole point of the tool, rather than
being a second-class citizen relative to registry packages.

**Documented tradeoff, not silently glossed over:** the tarball we build
from a fresh clone/checkout isn't guaranteed byte-identical across
separate clones of the exact same commit (file mtimes, directory
traversal order). So a git dependency re-materialized after the store was
cleared can end up with a *different* computed integrity than the one
originally pinned in the lockfile, even though the underlying *source* is
byte-for-byte the same commit. We consider the commit SHA the actual unit
of reproducibility here (which is what a human reading `#a1b2c3d` expects
"reproducible" to mean), and explicitly do not claim wrapper-tarball-level
bit-for-bit reproducibility the way registry tarballs get for free
(because we don't control how the registry originally built theirs
either — we just trust their published hash). See `docs/ROADMAP.md` item
4 for the honest status of this.

## 17. Network-instability fallback vs. `--offline`

These are deliberately two different mechanisms, not one feature with two
names:

- **`--offline`/`--prefer-offline`** are things the *person* asks for —
  an explicit statement of intent ("I know I'm offline, work with what
  you've got"). This lives in `RegistryClient`/`Store` as an explicit
  parameter threaded through the whole call chain.
- **The network-instability fallback** is not requested — it's the
  system noticing, mid-resolution, that the registry genuinely can't be
  reached (`RegistryUnreachableError`, not a 404, not an explicit offline
  flag) and choosing not to fail an entire install over it when a
  perfectly good cached copy exists. This lives in `Resolver`, gated on
  whether a `Store` reference was provided to it.

Two layers of fallback exist, matching two different "how much do we
already know" situations:

1. **Metadata-cache fallback** (in `RegistryClient.getPackageMetadata`):
   if this package's metadata was already fetched successfully at some
   point (an ETag-cached JSON document listing all versions/dist-tags),
   and the live fetch fails, the cached metadata is used as-is — normal
   resolution proceeds against it. This is the common case: you've
   resolved this package before, so you have everything needed to pick a
   version the exact same way you would online.
2. **Store-level fallback** (`Resolver._resolveFromCacheOnNetworkFailure`):
   only reached if there's no cached metadata *at all* for this package
   name (e.g. `hpm cache clean` was run, or metadata was somehow never
   fetched despite the content being in the store — a git dependency
   reusing a name, for instance). Here the resolver can't consult a
   version list at all, so it asks the *store* directly:
   `listCachedVersions(name)` scans the by-name index for every version
   actually materialized on disk. Zero cached versions → the real
   network error surfaces (nothing to fall back to). One cached version
   → used automatically, named explicitly in the message. Multiple
   cached versions → the person is asked to choose, but **only if a real
   interactive terminal is attached** (`process.stdin.isTTY`) — this is a
   correctness-critical guard: early testing of this feature surfaced
   that prompting in a non-interactive context (CI, piped stdin,
   sandboxed automation with no TTY) hangs forever waiting for input
   that will never arrive. Non-interactive contexts instead auto-pick
   the newest cached version and say so explicitly in the log, never
   silently.

In both fallback layers, the message always names the exact resolved
`name@version` being used — "network is being flaky, here's specifically
what I did about it" is the whole design intent, not just "offline mode
enabled" as a blanket statement.

**Performance: the circuit breaker.** The first version of this fallback
had a real performance bug: each package's metadata fetch independently
ran the FULL retry-and-backoff cycle (2 retries, up to ~1.5s of pure
waiting) before falling back — for a 69-package tree with the registry
down, that's over a minute of waiting on an install that had nothing
left to download at all. `RegistryClient` now tracks whether the
registry was just confirmed unreachable and, if so, skips the retry
cycle for the next 20 seconds — subsequent packages in the same install
get one fast probe (3s timeout, zero backoff) instead of the full cycle.
This keeps genuine transient blips well-handled (the first failure still
gets real retries) while making "the network is actually down and
everything's already cached anyway" fast, which is the common case this
fallback exists for. Measured: a 69-package offline-network install went
from a linear ~7s-per-package cost to ~2.4s total.
