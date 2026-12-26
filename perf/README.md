# Performance checks

Two kinds of check, both run against seeded, generated data and never against
your real workspaces or assistant history.

| Check | Command | Measures | Where it runs |
|---|---|---|---|
| Rules | `npm run perf:rules` | Work, not time: requests, git processes, full history reads, cancelled requests | Any machine; deterministic |
| Timing | `npm run perf` | What the user waits for in the desktop app, against budgets | The reference machine |

Both need a production build first: `npm run build`. Timing also needs the
packaged desktop app: `npm install --prefix desktop && npm run setup --prefix desktop && npm run pack --prefix desktop`.

## Fixtures

`npm run perf:fixture -- --tier S|M|L|XL --out <dir> [--seed N]` writes a
self-contained home directory with a ContextSpace config, Git repositories,
in-place workspaces with isolated worktrees, a distinct Board checkpoint per
workspace, and Claude/Codex history.

| Tier | Workspaces | Repositories | History |
|---|---|---|---|
| S | 3 | 1 × 1k files | 10 Codex rollouts, 5 Claude transcripts |
| M | 31 | 20k / 5k / 1k files | 75 Codex (257 MB, max 29 MB), 5 Claude (15 MB) — the reference laptop on 2026-09-28 |
| L | 50 × 3 repos | 100k / 20k / 20k / 5k / 1k files | 500 Codex (1.2 GB, five ≥ 50 MB), 200 Claude (200 MB) |
| XL | 100 sharing two source repositories | 20k and 5k files, 12 isolated worktrees | 8 open chats × 1,000 entries, 500 Codex rollouts and 200 Claude transcripts |

XL exercises workspace and chat scale. L remains the large-repository test.
The XL fixture includes one missing path within its 100 workspaces. Each Board
has 12 checkpoints and 111 steps. The built CLI migrates workspaces 002, 004
and 006 to SQLite, so the timed switches cross both plan stores. The digest
covers the logical inputs before migration, excluding random database IDs.

The eight saved conversations alternate messages from two synthetic participants
and the user. No agents run. Each fresh launch restores the tabs before the
app loads. The startup scenario opens Home explicitly because the default route
would otherwise return to the last conversation. The harness checks the workspace
count and the app's requests for the eight tabs. Compare a packaged build with
the [XL baseline](../docs/performance/baseline-2026-12-23.md) on the reference laptop
using `npm run perf -- --tier XL --budgets perf/budgets.json --check`.

M and L also include a workspace whose repository path does not exist and a
worktree the app cannot read. The same tier and seed always produce the same
tree and commits.

The harness keeps fixtures in `~/.cache/contextspace-perf` (override with
`CONTEXTSPACE_PERF_DIR`) and regenerates one when the generator changes. It
deliberately avoids `/tmp`, which is often RAM-backed and would hide disk costs.
It refuses to start the app on any home directory that is not a generated
fixture, and clears variables such as `CLAUDE_CONFIG_DIR` and `CODEX_HOME` so
nothing real leaks in.

## Rules

`node perf/rules.mjs [--only R1,R3a] [--idle-seconds 60] [--enforce]` drives the
real backend and production GUI in headless Chromium on tier S:

| Rule | Passes when |
|---|---|
| R1 | A hidden window makes no API requests and starts no git processes, apart from the check that alerts you when an AI waits |
| R2a | A repeated sessions request re-reads no transcript in full |
| R2b | An idle, visible Code panel starts at most one git process per 10 s |
| R3a | The workspace overview discards delayed changes and sessions for both A and B after showing C |
| R3b | Leaving each Board aborts its in-flight requests, including duplicate requests for the same URL |
| R4 | The overview is usable while optional calls are delayed 5 s |
| R5 | New sessions in nested folders and new files appear on the next request |
| R6 | Switching workspaces leaves one visible Board and stops polling the previous workspace’s plan and Board |
| R7 | One more character in a reply sends under 2 KB, however long the chat is |
| R8 | The menu shows the state of other workspaces’ chats without loading their messages |

`--enforce` fails when a rule listed in `perf/rules-enforced.json` does not
pass. Add a rule there in the change that makes it pass.

## Timing

`node perf/timing.mjs --tier M [--runs 20] [--warmup 2] [--idle-minutes 5] [--budgets perf/budgets.json --check]`

Each run launches the packaged app with a fresh profile. The harness combines
the GUI's `cs:` marks with checks of the visible screen.

- **S1 cold start:** backend ready, shell, cards usable, git status complete, long tasks, memory
- **S2 first open** and **S3 cached switches** (five per run) measure navigation
  to the header and to a clickable checkpoint on the destination Board. Earlier
  reports measured the arrival of workspace data. Re-run both builds with the
  same harness before comparing them.
- **S4 diff** measures a click on a different file from the one Code opened
  automatically. The ready signal must match the repository and full path.
- **S5 saved sessions** switches to Sessions in that same workspace, then times
  the Open terminal click in the chat's options to the first and last sources. All sources must
  succeed and a saved conversation must appear.
- **S6 idle:** requests, git runs, backend CPU and memory drift, on the overview and on a workspace.
  The idle window starts after ten seconds without a new API route. Repeated
  polls count toward the idle total.

"Cold" means a new app process with a warm OS file cache. Percentiles are
nearest-rank; p95 is shown only with at least 20 samples. With `--check`, a
metric fails when it exceeds its budget by more than the file's tolerance (10%).

The command fails on missing actions, launch errors or failed idle measurements,
including during warm-up. It saves the incomplete report and stops further launches.
`--check` also requires a budget for this tier and enough samples for every limit.

For a functional smoke test after building and setting up Electron, run
`npm run perf -- --tier S --unpacked --headless --runs 1 --warmup 0 --idle-minutes 0`.
Headless mode uses a 1450 × 950 viewport. Use a real display for baseline timings.
Leave the machine idle and on AC power.
Reports go to `perf/results/` (ignored by Git). Baselines are copied to
`docs/performance/`.

## Endpoint profile

`node perf/profile-api.mjs --tier L [--samples 5] [--cpu-prof]` starts a fresh
backend per sample and times each endpoint the GUI calls at startup, with the
processes, git runs and history reads of each request. Each request is capped at
120 s. `--cpu-prof` also writes a V8 CPU profile of one startup sequence.

## Work sweep

`node perf/sweep.mjs [--tier L] [--idle-seconds 60]` takes the real backend and production GUI through a session of
ordinary use: startup, opening a workspace, a minute idle on the chat, the plan and the code, twenty switches across
up to five workspaces, and a minute idle after them. Each phase reports requests and git processes by route, history read
and backend CPU (Linux). The idle minute after the switches should cost what the one before them did; more means
something the user left keeps working. Page elements before and after the switches show what stays behind.

## Instrumentation in the product

- **GUI:** `gui/src/lib/perfMarks.ts` records `cs:` User Timing marks and the
  first long tasks. They are inert.
- **Backend:** `src/core/app/perf-counters.ts` counts child processes, file reads and
  requests only when `CONTEXTSPACE_PERF_COUNTERS=1`, and exposes them at
  `GET /api/perf/counters`. Nothing is patched or registered without the flag.
