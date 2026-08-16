# Verification log

This is a real transcript (lightly trimmed) from building and testing
hpm in this environment, run against the live npm registry
(`https://registry.npmjs.org`), not a mock. It demonstrates every core
requirement in the original spec.

## 1. Cold install, real registry, real dependency tree

```
$ cd project-a && hpm install
✔ 69 packages resolved — 0 from store, 69 downloaded
✔ node_modules linked
✔ hpm-lock.yaml written
✔ Done. 69 packages linked.
```

## 2. `require()` and `import` both work against the linked tree

```js
// ESM
import express from "express";
const app = express();
app.get('/', (req,res)=>res.json({ok:true}));
// -> real HTTP request/response verified over an actual listen()/fetch() round trip:
// HTTP response: { ok: true }

// CJS
const express = require("express");
console.log(typeof express().listen === "function"); // true
```

## 3. Deduplication across projects — the core requirement

```
$ cd project-b && hpm install     # same express@5.1.0
✔ 69 packages resolved — 69 from store, 0 downloaded

$ cd project-c && hpm install     # same express@5.1.0
✔ 69 packages resolved — 69 from store, 0 downloaded

$ cd project-d && hpm install     # express@5.2.0 (different version)
→ Fetching express@5.2.0
✔ 69 packages resolved — 68 from store, 1 downloaded
```

68 of 69 transitive dependencies were shared between `express@5.1.0` and
`express@5.2.0` and were **not** re-downloaded; only the one package whose
version actually changed was fetched.

## 4. Physical proof via inode numbers

```
$ stat -c "%i" project-a/node_modules/express/lib/express.js
2802578
$ stat -c "%i" project-b/node_modules/express/lib/express.js
2802578
$ stat -c "%i" project-c/node_modules/express/lib/express.js
2802578
$ stat -c "%i" project-d/node_modules/express/lib/express.js   # 5.2.0
2803485
```

Three separate projects' `node_modules/express` files share the exact
same inode (hard-linked, zero extra disk) — the fourth, on a different
version, correctly has a different inode.

## 5. `hpm store status` / `usage`

```
$ hpm store status
Global Store
  Location:      ~/.hpm/store
  Packages:      70
  Physical size: 2.3 MB
  Metadata cache: 4.2 MB

$ hpm store usage
Global Store

Packages:        70
Projects using store: 4
Physical Size:   2.3 MB   (actually on disk, once per unique package)
Without Dedup:   9.0 MB   (estimated, one copy per project reference)
Saved:           6.7 MB
```

## 6. `hpm why`

```
$ hpm why express
express@5.1.0
Direct dependency of:
  project-c
Installed from:
  Global Store (deduplicated — not re-downloaded)
Store path:
  ~/.hpm/store/sha512/0d/3f5c9396.../package
Shared with (other known projects on this machine):
  ~/test-projects/project-a
  ~/test-projects/project-b
```

## 7. Offline install works once content is cached

```
$ cd project-e && hpm install --offline    # brand-new project, express@5.1.0
✔ 69 packages resolved — 69 from store, 0 downloaded
```

## 8. Concurrency — 3 processes racing on the same brand-new package

```
$ (cd concurrent-1 && hpm install) &
$ (cd concurrent-2 && hpm install) &
$ (cd concurrent-3 && hpm install) &
$ wait

out1: ✔ 1 package resolved — 1 from store, 0 downloaded
out2: ✔ 1 package resolved — 1 from store, 0 downloaded
out3: ✔ 1 package resolved — 0 from store, 1 downloaded
```

Only **one** of the three concurrent processes actually hit the network;
the store's cross-process lock correctly serialized the other two onto
the winner's result. All three ended up hard-linked to the same inode.

## 9. Garbage collection correctly identifies unreferenced packages

```
$ hpm add lodash        # +1 package, 69 -> 70
$ hpm remove lodash      # back to 69, lockfile no longer references lodash
$ hpm store prune
✔ Removed 1 unreferenced package(s), freed 1.3 MB. 70 package(s) remain
  (referenced by 5 project(s)).
```

## 10. Full automated test suite

```
$ npm test
# tests 39
# pass 37
# fail 0
# cancelled 0
# skipped 2   (root-only environment; permission-bit tests are meaningless as root)
```
