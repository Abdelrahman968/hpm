# Using hpm

A practical, example-driven walkthrough of every command. For *why* hpm
is built this way, see `docs/ARCHITECTURE.md`. For the lockfile format,
see `docs/LOCKFILE.md`.

## Setup

```bash
git clone <this-repo> && cd hpm
npm install          # installs hpm's OWN dependencies (commander, semver, tar, yaml, chalk)
npm link             # optional: makes the `hpm` command available globally
```

Without `npm link`, run it as `node /path/to/hpm/bin/hpm.js <command>`.
Everything below assumes `hpm` is on your PATH.

---

## Starting a new project

```bash
mkdir my-app && cd my-app
hpm init
```

This walks you through an interactive setup, the same way `npm init`
does — press Enter on any question to accept the default shown in
parentheses:

```
hpm init
────────
Press Enter to accept the default shown in parentheses.

? Package name (my-app):
? Version (1.0.0):
? Description:
? Entry point (index.js):
? Module type
  ❯ 1) module (ESM — import/export)
    2) commonjs (require/module.exports)
  Enter a number (default: 1):
? Test command:
? Git repository:
? Keywords (comma-separated):
? Author:
? License
    1) MIT
  ❯ 2) ISC
    3) Apache-2.0
    ...
  Enter a number (default: 2):

┌─────────────────────────────────┐
│ package.json preview            │
├─────────────────────────────────┤
│ name:        my-app             │
│ version:     1.0.0              │
│ main:        index.js           │
│ type:        module             │
│ license:     ISC                │
└─────────────────────────────────┘
? Is this OK? (Y/n):
✔ Created package.json
```

Answering "n" at the final confirmation aborts without writing anything.

Skip all the prompts and get npm's classic all-defaults behavior with:

```bash
hpm init --yes    # or -y
```

## Adding dependencies

```bash
hpm add express                 # dependencies: "^<latest>"
hpm add express@5.1.0           # dependencies: "5.1.0" (exact spec you gave)
hpm add express --exact         # dependencies: "5.1.0" (pinned to resolved version)
hpm add nodemon --dev           # devDependencies
hpm add fsevents --optional     # optionalDependencies
hpm add lodash chalk debug      # multiple at once
```

Every `add` writes to `package.json`, resolves, downloads only what's
missing from the global store, links `node_modules`, and updates
`hpm-lock.yaml` — all in one step.

## Installing an existing project

```bash
git clone <someone-elses-project>
cd their-project
hpm install
```

If `hpm-lock.yaml` is present, this **does not re-resolve any semver
range** — it reproduces the exact graph the lockfile pins, downloading
only whatever content isn't already in your global store. If you've
installed any of these dependencies before (for any other project), this
can genuinely complete with zero network calls.

```bash
hpm install --offline          # fail loudly instead of touching the network
hpm install --prefer-offline   # use cached/store content, network only if missing
hpm install --ignore-scripts   # skip preinstall/install/postinstall
hpm install --force            # ignore the lockfile, re-resolve from package.json ranges
```

### What offline mode actually looks like

`--offline` doesn't just silently succeed or fail — it tells you clearly
what's happening and exactly which cached versions it's using:

```
$ hpm install --offline
📡 Offline mode enabled — no network requests will be made. Only packages
   already available in the local store will be used.
→ Resolving dependencies...
3 packages resolved — 3 from store, 0 downloaded
┌────────────────────────────────────────────────────────────┐
│ 📡 Offline install — used packages already on this machine │
├────────────────────────────────────────────────────────────┤
│ ✔ chalk@5.6.2                                              │
│ ✔ is-odd@3.0.1                                             │
│ ✔ is-number@6.0.0                                          │
└────────────────────────────────────────────────────────────┘
→ Linking node_modules...
✔ node_modules linked
✔ hpm-lock.yaml written
┌───────────────────────────────────────────────┐
│ 📡 Offline install complete                   │
├───────────────────────────────────────────────┤
│ Packages:   3                                 │
│ Downloaded: 0                                 │
│ From store: 3                                 │
│ Mode:       offline (3 used from local store) │
│ Time:       0.0s                              │
└───────────────────────────────────────────────┘
```

If a package genuinely isn't available locally yet, offline mode fails
clearly instead of hanging or giving a cryptic network error:

```
✖ Offline install failed: "left-pad@1.3.0" not found on this machine

Reason:
This exact version has never been downloaded here before, so there is
nothing in the local store to reuse.

Possible causes:
- First time installing this package/version
- The local store (~/.hpm/store) was cleared or pruned since it was last used

Try:
  hpm install                  (without --offline, to download it once)
  hpm install --prefer-offline (uses the store when possible, network only for what is missing)
  hpm why left-pad              (check if a different version is already available)
```

## Removing dependencies

```bash
hpm remove express
hpm rm express lodash chalk     # alias, multiple at once
```

Deletes from `package.json`, unlinks from `node_modules` immediately, then
reinstalls to relink whatever's left.

## Updating dependencies

```bash
hpm update                      # re-resolve every range to its newest satisfying version
hpm outdated                    # see what WOULD change, without changing anything
```

Example `outdated` output:

```
Package   Current   Wanted   Latest   Range
express   5.1.0     5.1.3    5.2.0    ^5.1.0
```

- **Current** — what's in your lockfile right now
- **Wanted** — the newest version your current range (`^5.1.0`) allows
- **Latest** — the newest version published at all, range-ignoring

## Running scripts

```bash
hpm run              # no argument: lists every script in package.json
hpm run dev
hpm run build --watch     # extra args are passed straight through
hpm exec eslint .         # run an arbitrary binary with node_modules/.bin on PATH
```

## Inspecting your dependency tree

```bash
hpm list                  # top-level tree, one level deep
hpm list --depth 3        # deeper
hpm list --all            # the whole resolved graph
```

```
my-app@1.0.0 /home/you/my-app
├── express@5.1.0
│   ├── accepts@2.0.0
│   ├── body-parser@2.3.0
│   └── ...
└── nodemon@3.1.0 (dev)
```

## Understanding *why* something is installed

```bash
hpm why express
```

```
express@5.1.0
Direct dependency of:
  my-app
Required by:
  some-other-package@2.0.0
Installed from:
  Global Store (deduplicated — not re-downloaded)
Store path:
  ~/.hpm/store/sha512/0d/3f5c9396.../package
Shared with (other known projects on this machine):
  ~/projects/another-app
  ~/projects/yet-another-app
```

This is the command that makes the deduplication system transparent —
run it any time you're curious whether a package is actually being
shared across your projects.

## Discovering packages: search & view

```bash
hpm search state management     # search the registry
```

```
Search results for "state management" (10):

zustand      5.0.3       A small, fast, and scalable bearbones state...
redux        5.0.1       Predictable state container for JavaScript apps
jotai        2.10.3      👻 Primitive and flexible state management...
...

hpm add <name>  to install one of these, or  hpm view <name>  for full details.
```

```bash
hpm view react              # full summary
hpm info react               # same thing (alias, kept for npm muscle memory)
hpm view react version        # just the field you asked for — script-friendly
hpm view react license
hpm view react dependencies
hpm view react dist.tarball
```

```
$ hpm view react
react@18.3.1
React is a JavaScript library for building user interfaces.

Versions: 2071
Latest:   18.3.1
License:  MIT
Homepage: https://react.dev/
dist-tags: latest: 18.3.1, next: 19.0.0-rc.0, ...

hpm view react <field>   e.g. version, license, dependencies, dist.tarball

$ hpm view react version
18.3.1
```

The field form is handy in scripts: `VER=$(hpm view react version)`.

## Checking licenses before you ship

```bash
hpm licenses
```

```
Licenses across 70 resolved package(s):

MIT            (64)  express@5.1.0, body-parser@2.3.0, accepts@2.0.0, debug@4.3.4, …
ISC            (4)   inherits@2.0.4, wrappy@1.0.2, once@1.4.0, glob-parent@6.0.2
BSD-3-Clause   (2)   ee-first@1.1.1, sprintf-js@1.1.3
```

Reads the license straight out of each package's own `package.json` as
installed (not registry metadata, which can lag), and calls out any
package with no discoverable license field so you can check it manually
before distributing. Add `--json` for machine-readable output.

## Starting fresh when something's weird

```bash
hpm clean          # asks for confirmation, then wipes node_modules + lockfile and reinstalls
hpm clean -y         # skip the confirmation
hpm clean --no-reinstall   # only delete, don't reinstall
```

This only touches your project's `node_modules/` and lockfile — the
global store is never touched, so the reinstall afterward is typically
just as fast as before (nothing needs re-downloading).

## Managing the global store

```bash
hpm store path       # print ~/.hpm/store (script-friendly, one line)
hpm store status      # packages, physical size, cache size
hpm store usage        # dedup savings: physical vs. estimated without-dedup size
hpm store prune         # remove anything no longer referenced by any known project's lockfile
```

```
$ hpm store usage
Global Store

Packages:        70
Projects using store: 4
Physical Size:   2.3 MB   (actually on disk, once per unique package)
Without Dedup:   9.0 MB   (estimated, one copy per project reference)
Saved:           6.7 MB
```

## Cache

```bash
hpm cache clean    # clears cached registry metadata (not the package store itself)
```

## Configuration

```bash
hpm config get                       # print everything
hpm config get registry              # print one value
hpm config set registry https://registry.npmjs.org
hpm config set store-dir /mnt/big-disk/.hpm/store
hpm config set concurrency 32
hpm config set strict-peer-dependencies true
```

Settings persist to `~/.hpmrc` (plain `key=value` lines). Precedence,
highest to lowest: CLI flags → `HPM_*` environment variables →
`~/.hpmrc` → built-in defaults.

```bash
HPM_REGISTRY=https://my-private-registry.example.com hpm install
```

## Diagnosing problems

```bash
hpm doctor
```

```
✔ Node.js version  (v22.22.2)
✔ hpm version  (0.1.0)
✔ Registry reachable  (https://registry.npmjs.org)
✔ Global store healthy  (~/.hpm/store)
✔ Cache healthy  (~/.hpm/cache)
✔ Symlink/junction support  (symlink mode)
✔ Hard link support  (available on store volume)
✔ Store directory writable
✔ Lockfile present  (~/my-app/hpm-lock.yaml)

Everything looks good.
```

Run this first whenever an install fails in a confusing way.

## The interactive management menu

```bash
hpm manage
```

A menu-driven front-end for the commands you reach for most often — no
need to remember exact flags:

```
hpm manage
──────────
An interactive menu for the things you reach for most often. Ctrl+C to exit anytime.

? What would you like to do?
  ❯ 1) Add a package
    2) Remove a package
    3) Update dependencies to latest
    4) Show outdated dependencies
    5) Show dependency tree
    6) Run a package.json script
    7) Store status
    8) Store disk usage / dedup savings
    9) Prune unreferenced store entries
    10) Clean & reinstall (wipe node_modules)
    11) Run diagnostics (doctor)
    12) Exit
  Enter a number (default: 1):
```

Pick an action, answer any follow-up prompts (e.g. which package to add),
and it loops back asking "Do something else?" so you can chain several
actions in one sitting. This is a thin layer over the exact same command
functions `hpm add`/`hpm remove`/etc. use directly — nothing here behaves
differently than running the command yourself.

## Version & help

```bash
hpm --version    # or -v — bare version string, script-friendly (like `npm -v`)
hpm version       # detailed: node version, platform, registry, store path, cached package count
hpm help           # categorized command reference
hpm help install    # help for one specific command
hpm --help            # same categorized banner + commander's own per-command listing
```

```
$ hpm version
┌───────────────────────────────────────────────┐
│ hpm v0.1.0                                    │
├───────────────────────────────────────────────┤
│ Node.js:       v22.22.2                       │
│ Platform:      linux (x64)                    │
│ Registry:      https://registry.npmjs.org     │
│ Store:         /home/you/.hpm/store           │
│ Cached pkgs:   70                              │
└───────────────────────────────────────────────┘
```

## Verbose / quiet output

```bash
hpm install --verbose     # show cache hits, lock waits, retry backoff, etc.
hpm install --silent      # only errors
```

## Monorepos / workspaces

```json
// root package.json
{ "name": "my-monorepo", "private": true, "workspaces": ["packages/*"] }
```

```bash
cd my-monorepo
hpm install
```

One `hpm install` at the root resolves and links every member. A member
referencing a sibling by name:

```json
// packages/app/package.json
{ "dependencies": { "@myorg/shared": "workspace:*" } }
```

links directly to `packages/shared`'s live source — editing it there is
picked up immediately, no republish or reinstall needed. External
dependencies shared by multiple members (e.g. both `app` and `shared`
using `debug`) are deduplicated across the whole monorepo exactly like
they are across separate projects: one physical copy, shared virtual
store at the repo root.

Only a single trailing `*` per pattern segment is supported
(`"packages/*"`, `"apps/*"`) — see `docs/ROADMAP.md` for full glob
support status.

## Git dependencies

```bash
hpm add my-fork@git+https://github.com/me/my-fork.git
hpm add my-fork@github:me/my-fork          # shorthand
hpm add my-fork@github:me/my-fork#a1b2c3d  # pinned to an exact commit
```

hpm shallow-clones the repo, builds a tarball, and publishes it into the
same global store as registry packages — so a git dependency benefits
from the exact same deduplication: two projects pinned to the identical
commit share one physical copy, and the second one costs zero network
calls (verified — see `tests/gitDependency.test.js`).

## Security audit

```bash
hpm audit
```

Checks every installed package against npm's real security advisory
database. Exits non-zero if anything critical or high-severity turns up.

```bash
hpm audit --json    # machine-readable, e.g. for a CI gate
```

## Publishing a package

```bash
hpm publish --dry-run     # see exactly what would be published, publish nothing
hpm config set auth-token <your-npm-token>
hpm publish                # previews, asks "Publish X@Y to <registry>?", then publishes
hpm publish --tag next --yes   # skip the confirmation (still needs the token)
```

`hpm publish` never sends anything without an explicit auth token
configured — there's no way to accidentally publish just by running the
command.

## When the network is having a bad day

If the registry becomes temporarily unreachable mid-session — not
because you asked for `--offline`, just because the connection is
flaky — hpm doesn't fail the whole install if it doesn't have to:

```
$ hpm install
→ Resolving dependencies...
📡 Network unstable — couldn't reach the registry for "express". Using
   previously cached info: resolved to express@5.1.0 (already downloaded
   on this machine).
✔ node_modules linked
```

If more than one version of that package happens to be cached (e.g. from
different projects) and you're at a real interactive terminal, you'll be
asked which one to use; in scripts/CI it automatically picks the newest
and says so. If nothing at all has ever been downloaded for that
package, you still get a clear error — this fallback only kicks in when
there's something real to fall back to.

## Managing Node.js versions

```bash
hpm node list              # installed versions
hpm node list --remote     # versions available from nodejs.org
hpm node install 20        # or: hpm node install lts / latest / 20.11.0
hpm node use 20
hpm node current
hpm node uninstall 18.19.0
```

The first time you run `hpm node use`, it prints the one-time PATH setup
line you need — after that, switching versions never requires touching
your shell config again:

```bash
export PATH="$HOME/.hpm/node-shims:$PATH"
```

Note: `hpm node install` needs network access to `nodejs.org`
specifically (a different host than the npm registry). If your network
policy only allows the registry, this command will fail with a clear
message — update your egress/allow-list to include `nodejs.org` if you
want to use it.

## Common workflows

**Cloning a repo and getting to work as fast as possible:**

```bash
git clone <repo> && cd <repo> && hpm install && hpm run dev
```

**Checking what a dependency bump would touch before committing to it:**

```bash
hpm outdated
hpm update
hpm list --depth 1
git diff hpm-lock.yaml
```

**Working offline (e.g. on a flight), on packages you've used before:**

```bash
hpm install --offline
```

**Freeing disk space after a cleanup spree across old projects:**

```bash
hpm store usage    # see what's there first
hpm store prune     # then reclaim what nothing references anymore
```
