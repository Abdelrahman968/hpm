# Benchmark strategy

## Scenarios to measure

1. **Cold install** — empty store, empty cache, fresh `node_modules`.
   Measures raw network + extraction throughput.
2. **Warm install (same project, `node_modules` deleted)** — store and
   cache populated, only linking work remains. This isolates the CAS +
   linker's overhead from network variance.
3. **Second project, same dependencies** — the headline scenario from the
   spec: `hpm install` in a brand-new project directory that shares
   dependencies with an already-installed one. Expected: **near-zero
   network calls**, dominated entirely by hard-linking/symlinking time.
4. **Large dependency tree** — a realistic monorepo-scale `package.json`
   (100+ direct dependencies, thousands of transitive nodes) to stress the
   resolver's semver range solving and the linker's recursive virtual-store
   construction.
5. **Offline install** — store populated, network disabled entirely
   (`--offline`), confirming installs still succeed and fail clearly for
   anything genuinely missing.

## Metrics to capture per run

- Wall-clock time (cold vs. warm)
- Network bytes transferred
- Number of tarballs actually downloaded vs. reused from store
- Disk space consumed (physical vs. "would-be without dedup", as reported
  by `hpm store usage`)
- Peak memory (resolver holds the full graph in memory; worth tracking on
  very large trees)

## Comparative methodology (npm / pnpm / Yarn)

For a fair comparison:

- Use the exact same `package.json` across all four tools.
- Clear each tool's own cache/store between "cold" runs, but preserve it
  between "warm" runs, matching each tool's own semantics for those terms.
- Run the "second project, same dependencies" scenario for pnpm too, since
  it is hpm's closest architectural relative and the most meaningful
  point of comparison for the dedup claim; npm and Yarn Classic have no
  cross-project store at all, so their equivalent numbers are expected (by
  design) to show a full second download — that's the entire point being
  benchmarked, not a flaw in the methodology.
- Report medians over ≥5 runs per scenario to smooth out registry/network
  variance; note network conditions since registry latency dominates cold
  install time far more than any tool's internal overhead.

## What we actually measured in this environment

Full network isolation between "tool A's timing run" and "tool B's timing
run" wasn't practical in this sandboxed session (single shared network
path, no ability to install/compare npm/pnpm/Yarn side-by-side under
controlled conditions), so formal comparative numbers are **not**
included here — reporting fabricated benchmark numbers would be worse
than reporting none. What **is** verified with real commands and real
timings is documented in `VERIFICATION.md`: the qualitative claims (zero
re-download for shared dependencies, exactly one download among three
concurrent racers, correct multi-version coexistence) are all backed by
actual command output, not estimates.

Recommended next step for real comparative numbers: a dedicated benchmark
harness (e.g. `hyperfine` wrapping each tool's install command) run in an
isolated container per tool, which is a natural Phase-4 addition once the
tool is used somewhere with more controlled infrastructure.
