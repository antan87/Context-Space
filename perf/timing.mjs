#!/usr/bin/env node
/**
 * Desktop timing harness (design review v2 §6B) — `npm run perf`.
 *
 * Launches the packaged desktop app on a seeded fixture once per run and times
 * what the user waits for, using the GUI's `cs:` marks:
 *   S1 cold start      launch → backend ready → shell → cards usable → git status done
 *   S2 first open      workspace not yet visited in this process → header and clickable Board card
 *   S3 cached switch   between two visited workspaces (5 per run)
 *   S4 diff open       click a changed file → diff loaded
 *   S5 sessions        open CLI chat → first source / all sources of saved sessions
 *   S6 idle            separate launch left open: requests, git runs, CPU, memory drift
 * (S7, rapid switching, is covered by rules R3a/R3b in perf/rules.mjs.)
 *
 * "Cold" means a new app process with a warm OS file cache; dropping the cache
 * needs root. Every run starts from the same app state: Electron's profile is
 * deleted before each launch.
 *
 *   node perf/timing.mjs --tier M [--runs 20] [--warmup 2] [--idle-minutes 5]
 *                        [--unpacked] [--headless] [--budgets perf/budgets.json --check]
 */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT } from './lib/backend.mjs';
import { launchDesktop } from './lib/desktop.mjs';
import { ensureFixture, fixtureDir, stopFixtureDaemons } from './lib/fixtures.mjs';
import { changedFiles, openBoard, verifyChatTabs } from './lib/workspace.mjs';
import { pageNow, readMarks, waitForMark } from './lib/marks.mjs';
import { compareBudgets, summarize } from './lib/stats.mjs';
import { describeMachine, sampleProcess } from './lib/system.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SWITCHES = 5;
const ws = (n) => `perf-ws-${String(n).padStart(3, '0')}`;
// S2 opens `a` first in each fresh app process; S3 then switches between a and b.
const TARGETS = { dirty: ws(0), a: ws(1), b: ws(2), sessions: ws(0) };

/** Milliseconds from app launch to a page mark. */
const sinceLaunch = (d, origin, mark) => Math.round(origin + mark.at - d.launchedAt);

async function resetAppProfile(home) {
  // Electron keeps localStorage (open chat tabs, layout) in its profile; start each run clean.
  for (const name of ['ContextSpace', 'contextspace-desktop']) {
    await fs.rm(path.join(home, '.config', name), { recursive: true, force: true });
  }
}

/** Exclude Playwright's scrolling, actionability checks and protocol latency. */
async function timedClick(locator) {
  await locator.evaluate((el) => {
    performance.clearMarks('perf:click');
    el.addEventListener('click', () => performance.mark('perf:click'), { capture: true, once: true });
  }, undefined, { timeout: 15_000 });
  await locator.click({ timeout: 15_000 });
  return locator.page().evaluate(() => performance.getEntriesByName('perf:click', 'mark')[0].startTime);
}

/** Every launch must exercise the entire journey, even without budgets.
 * Memory and long task diagnostics are optional on some platforms. */
export function missingTimings(sample) {
  const required = [
    'S1.backendReady', 'S1.shell', 'S1.usable', 'S1.statusFirst', 'S1.statusComplete',
    'S2.header', 'S2.ready', 'S3.header', 'S3.ready', 'S4.diff', 'S5.first', 'S5.settled',
  ];
  return required.filter((key) => {
    const values = key.startsWith('S3.') ? sample[key] : [sample[key]];
    const count = key.startsWith('S3.') ? SWITCHES : 1;
    return !Array.isArray(values) || values.length !== count || !values.every(Number.isFinite);
  });
}

/** Two repositories may both have a modified file at the same relative path. */
export function nextDiff(files, selected) {
  const file = files.find((f) => f.repo !== selected.repo || f.file !== selected.file);
  if (!file) throw new Error('fixture needs a modified file other than the automatic selection');
  return file;
}

async function measureRun(d) {
  const page = d.window;
  const sample = {};
  const errors = {};
  const attempt = async (name, fn) => { try { await fn(); } catch (e) { errors[name] = String(e?.message ?? e).split('\n')[0]; } };

  await attempt('S1', async () => {
    const complete = await waitForMark(page, 'cs:overview-status-complete', { timeout: 180_000 });
    await verifyChatTabs(page, d.fixture);
    const origin = await page.evaluate(() => performance.timeOrigin);
    const marks = await readMarks(page);
    const at = (name) => { const m = marks.find((x) => x.name === name); return m ? sinceLaunch(d, origin, m) : null; };
    const ready = d.log().find((l) => l.message.startsWith('backend ready on port'));
    const longTasks = (await page.evaluate(() => window.__csLongTasks ?? null)) ?? null;
    const untilComplete = longTasks?.filter((t) => t.at <= complete.at) ?? null;
    const heap = await page.evaluate(() => performance.memory?.usedJSHeapSize ?? null);
    Object.assign(sample, {
      'S1.backendReady': ready ? ready.at - d.launchedAt : null,
      'S1.shell': at('cs:shell'),
      'S1.usable': at('cs:overview-usable'),
      'S1.statusFirst': at('cs:overview-status-first'),
      'S1.statusComplete': at('cs:overview-status-complete'),
      'S1.longTaskCount': untilComplete ? untilComplete.length : null,
      'S1.longTaskMs': untilComplete ? Math.round(untilComplete.reduce((n, t) => n + t.duration, 0)) : null,
      'S1.backendRssMiB': d.backendPid ? sampleProcess(d.backendPid)?.rssMiB ?? null : null,
      'S1.rendererHeapMiB': heap ? Math.round((heap / 2 ** 20) * 10) / 10 : null,
    });
  });

  await attempt('S2', async () => {
    const r = await openBoard(page, TARGETS.a);
    sample['S2.header'] = r.headerMs;
    sample['S2.ready'] = r.readyMs;
  });

  await attempt('S3', async () => {
    await openBoard(page, TARGETS.b);
    const switches = [];
    for (let i = 0; i < SWITCHES; i += 1) switches.push(await openBoard(page, i % 2 === 0 ? TARGETS.a : TARGETS.b));
    sample['S3.header'] = switches.map((s) => s.headerMs);
    sample['S3.ready'] = switches.map((s) => s.readyMs);
  });

  await attempt('S4', async () => {
    const { changes } = await d.json(`/api/workspace/${TARGETS.dirty}/changes`);
    const files = changes.flatMap((r) => r.files.filter((f) => f.type === 'modified').map((f) => ({ repo: r.repoName, file: f.file })));
    await page.evaluate((id) => { location.hash = `#/workspaces/${id}/changes`; }, TARGETS.dirty);
    const trees = await changedFiles(page);
    // Code opens the first change automatically. Time a distinct file and
    // require its full path and repository, even when basenames repeat.
    const selected = await trees.locator('[aria-selected="true"][data-file-path]').first().evaluate((el) => {
      const label = el.closest('[role="tree"]')?.getAttribute('aria-label');
      const suffix = ' changed files';
      if (!label?.endsWith(suffix)) throw new Error('Cannot identify the selected repository');
      return { repo: label.slice(0, -suffix.length), file: el.dataset.filePath };
    });
    const file = nextDiff(files, selected);
    const tree = page.getByRole('tree', { name: `${file.repo} changed files`, exact: true });
    const row = tree.locator(`[data-file-path=${JSON.stringify(file.file)}][aria-selected="false"]`);
    const since = await timedClick(row);
    const ready = await waitForMark(page, 'cs:diff-ready', { match: { panel: 'code', ...file }, since });
    sample['S4.diff'] = Math.round(ready.at - since);
  });

  await attempt('S5', async () => {
    // Review owns a history entry. Leave it before changing the same
    // workspace's tab, or its pending navigation can restore the Board.
    const review = page.getByRole('region', { name: 'Review', exact: true });
    if (await review.isVisible()) {
      await review.getByRole('button', { name: /^Back to the / }).click({ timeout: 15_000 });
      await review.waitFor({ state: 'hidden', timeout: 15_000 });
    }
    const start = await pageNow(page);
    await page.evaluate((id) => { location.hash = `#/workspaces/${id}/sessions`; }, TARGETS.sessions);
    await waitForMark(page, 'cs:ws-header', { match: { id: TARGETS.sessions, tab: 'sessions' }, since: start });
    // The terminal is opened from the chat's options. A chat that already shows it needs only the first click.
    const nav = page.getByRole('navigation', { name: 'This work', exact: true });
    const menu = page.getByRole('button', { name: 'Menu', exact: true });
    if (await menu.getAttribute('aria-expanded') === 'false') await menu.click();
    let since = await timedClick(nav.getByRole('button', { name: 'Conversation', exact: true }));
    const terminal = page.getByRole('region', { name: 'CLI Chat', exact: true });
    const conversation = page.getByRole('region', { name: 'Conversation', exact: true });
    await terminal.or(conversation).waitFor({ timeout: 15_000 });
    if (await conversation.isVisible()) {
      await conversation.getByRole('button', { name: 'Conversation options' }).click();
      since = await timedClick(page.getByRole('menuitem', { name: 'Open terminal' }));
    }
    const first = await waitForMark(page, 'cs:sessions-first', { match: { workspace: TARGETS.sessions }, since });
    const settled = await waitForMark(page, 'cs:sessions-settled', { match: { workspace: TARGETS.sessions }, since, timeout: 120_000 });
    if (!(settled.detail.sources > 0) || settled.detail.failed !== 0) {
      throw new Error(`Session sources did not load cleanly: ${JSON.stringify(settled.detail)}`);
    }
    await page.getByRole('region', { name: 'Continue a conversation' })
      .getByTestId('resume-session-row').first().waitFor({ timeout: 15_000 });
    sample['S5.first'] = Math.round(first.at - since);
    sample['S5.settled'] = Math.round(settled.at - since);
  });

  for (const key of missingTimings(sample)) errors[key.split('.')[0]] ??= `Missing timing for ${key}`;
  return { sample, errors };
}

/**
 * Wait until no new API route appears for `quietMs`. Initial lazy loads
 * should finish, but recurring polls (e.g. terminals every four seconds)
 * are themselves idle work. The measurement below counts every request.
 */
async function settle(d, quietMs = 10_000, maxMs = 90_000) {
  const started = Date.now();
  await d.counters(true);
  let lastCount = 0;
  let quietSince = Date.now();
  while (Date.now() - started < maxMs) {
    await sleep(1_000);
    const c = await d.counters();
    const count = Object.keys(c.requests).length;
    if (count !== lastCount) { lastCount = count; quietSince = Date.now(); }
    if (Date.now() - quietSince >= quietMs) return Date.now() - started - quietMs;
  }
  return null;
}

async function measureIdle(d, minutes) {
  const page = d.window;
  await waitForMark(page, 'cs:overview-status-complete', { timeout: 180_000 });
  await verifyChatTabs(page, d.fixture);
  const phases = {};
  for (const [label, open] of [
    ['overview', async () => {}],
    ['workspace', async () => { await openBoard(page, TARGETS.dirty); }],
  ]) {
    await open();
    const settledMs = await settle(d);
    if (settledMs === null) throw new Error(`${label} never settled before idle measurement`);
    await d.counters(true);
    const cpu0 = d.backendPid ? sampleProcess(d.backendPid) : null;
    const heap0 = await page.evaluate(() => performance.memory?.usedJSHeapSize ?? null);
    await sleep(minutes * 60_000);
    const c = await d.counters();
    const cpu1 = d.backendPid ? sampleProcess(d.backendPid) : null;
    const heap1 = await page.evaluate(() => performance.memory?.usedJSHeapSize ?? null);
    const requests = Object.values(c.requests).reduce((n, r) => n + r.count, 0);
    phases[label] = {
      minutes,
      settledMs,
      requestsPerMin: Math.round((requests / minutes) * 10) / 10,
      gitPerMin: Math.round(((c.spawns.git ?? 0) / minutes) * 10) / 10,
      backendCpuPct: cpu0 && cpu1 ? Math.round(((cpu1.cpuSeconds - cpu0.cpuSeconds) / ((cpu1.at - cpu0.at) / 1000)) * 1000) / 10 : null,
      backendRssDriftMiB: cpu0 && cpu1 ? Math.round((cpu1.rssMiB - cpu0.rssMiB) * 10) / 10 : null,
      heapDriftMiB: heap0 && heap1 ? Math.round(((heap1 - heap0) / 2 ** 20) * 10) / 10 : null,
      requestsByRoute: Object.fromEntries(Object.entries(c.requests).map(([k, v]) => [k, v.count])),
    };
  }
  return phases;
}

function parseArgs(argv) {
  const args = { tier: 'M', seed: 1, runs: 20, warmup: 2, idleMinutes: 5, packaged: true, headless: false, budgets: null, check: false, apps: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--tier') args.tier = argv[++i];
    else if (a === '--seed') args.seed = Number(argv[++i]);
    else if (a === '--runs') args.runs = Number(argv[++i]);
    else if (a === '--warmup') args.warmup = Number(argv[++i]);
    else if (a === '--idle-minutes') args.idleMinutes = Number(argv[++i]);
    else if (a === '--headless') args.headless = true;
    else if (a === '--unpacked') args.packaged = false;
    else if (a === '--budgets') args.budgets = argv[++i];
    else if (a === '--check') args.check = true;
    else if (a === '--app') {
      // --app name=path: compare apps by alternating their launches (A B, B A, …).
      const [name, ...rest] = argv[++i].split('=');
      args.apps.push({ name, executable: rest.join('=') });
    }
    else throw new Error(`Unknown argument: ${a}`);
  }
  return args;
}

function flatten(samples) {
  const byMetric = {};
  for (const s of samples) {
    for (const [metric, value] of Object.entries(s)) (byMetric[metric] ??= []).push(...(Array.isArray(value) ? value : [value]));
  }
  return byMetric;
}

function markdown(report) {
  const lines = [
    `# ${report.tier} timing — ${report.finishedAt ?? report.startedAt}${report.complete ? '' : ' (incomplete)'}`, '',
    `Commit \`${report.machine.commit?.slice(0, 7)}\`${report.machine.uncommittedChanges ? ` (+${report.machine.uncommittedChanges} uncommitted)` : ''} · ${report.machine.cpu} · ${report.machine.logicalCpus} CPUs · ${report.machine.memoryGiB} GiB · ${report.machine.os} · governor ${report.machine.governor ?? 'n/a'} · AC ${report.machine.onAcPower ?? 'n/a'} · fixture on ${report.machine.fixtureFilesystem ?? 'n/a'}`,
    `App: ${report.options.packaged ? 'packaged' : 'unpacked'} Electron ${report.versions?.electron ?? '?'} · ${report.options.display} · ${report.options.runs} runs, ${report.options.warmup} warm-up discarded · cold = new app process, warm OS cache`, '',
    'S2/S3 ready measures a clickable checkpoint on the destination Board. Earlier reports measured workspace data responses.', '',
    '| Metric | n | p50 | p95 | max |', '|---|---|---|---|---|',
    ...Object.entries(report.summaries).map(([m, s]) => `| ${m} | ${s.n} | ${s.p50 ?? '—'} | ${s.p95 ?? '—'} | ${s.max ?? '—'} |`),
  ];
  if (report.apps?.length === 2) {
    const [a, b] = report.apps.map(({ name }) => name);
    lines.push('', `### Interleaved comparison: ${a} vs ${b}`, '', `| Metric | ${a} p50 | ${a} p95 | ${b} p50 | ${b} p95 | p50 change |`, '|---|---|---|---|---|---|');
    for (const metric of Object.keys(report.byApp[a] ?? {})) {
      const x = report.byApp[a][metric];
      const y = report.byApp[b]?.[metric] ?? {};
      const change = x.p50 && y.p50 !== undefined && y.p50 !== null ? `${Math.round(((y.p50 - x.p50) / x.p50) * 100)}%` : '—';
      lines.push(`| ${metric} | ${x.p50 ?? '—'} | ${x.p95 ?? '—'} | ${y.p50 ?? '—'} | ${y.p95 ?? '—'} | ${change} |`);
    }
  }
  if (report.idle?.error) lines.push('', `Idle phase failed: ${report.idle.error.message} (app alive: ${report.idle.error.appAlive})`);
  else if (report.idle) {
    lines.push('', '| Idle phase | min | requests/min | git/min | backend CPU % | RSS drift MiB | heap drift MiB |', '|---|---|---|---|---|---|---|');
    for (const [phase, p] of Object.entries(report.idle)) lines.push(`| ${phase} | ${p.minutes} | ${p.requestsPerMin} | ${p.gitPerMin} | ${p.backendCpuPct ?? '—'} | ${p.backendRssDriftMiB ?? '—'} | ${p.heapDriftMiB ?? '—'} |`);
  }
  if (report.budgets) {
    lines.push('', '| Budget | stat | budget | limit (+10%) | observed | verdict |', '|---|---|---|---|---|---|');
    for (const r of report.budgets) lines.push(`| ${r.metric} | ${r.stat} | ${r.budget} | ${r.limit} | ${r.observed ?? '—'} | ${r.verdict} |`);
  }
  const errorRuns = report.runs.filter((r) => Object.keys(r.errors).length);
  if (errorRuns.length) lines.push('', `Errors in ${errorRuns.length} run(s): ${[...new Set(errorRuns.flatMap((r) => Object.entries(r.errors).map(([k, v]) => `${k}: ${typeof v === 'string' ? v : v.message}`)))].slice(0, 5).join('; ')}`);
  return lines.join('\n') + '\n';
}

function summariesOf(runs) {
  const measured = runs.filter((r) => !r.warmup).map((r) => r.sample);
  return Object.fromEntries(Object.entries(flatten(measured)).map(([m, v]) => [m, summarize(v)]));
}

function buildReport(args, state) {
  const summaries = summariesOf(state.runs);
  const byApp = args.apps.length
    ? Object.fromEntries(args.apps.map(({ name }) => [name, summariesOf(state.runs.filter((r) => r.app === name))]))
    : null;
  let budgets = null;
  // When comparing apps, budgets apply to the last one (the candidate).
  const budgeted = byApp ? byApp[args.apps.at(-1).name] : summaries;
  if (state.budgetFile) budgets = compareBudgets(budgeted, state.budgetFile.tiers?.[args.tier] ?? {}, state.budgetFile.tolerance ?? 0.1);
  const f = state.fixture;
  return {
    tier: args.tier, seed: args.seed, startedAt: state.startedAt, finishedAt: state.finishedAt ?? null,
    complete: Boolean(state.finishedAt) && !state.idle?.error && state.runs.every((r) => !Object.keys(r.errors).length),
    options: { runs: args.runs, warmup: args.warmup, idleMinutes: args.idleMinutes, packaged: args.packaged, display: args.headless ? 'headless' : 'real display' },
    machine: state.machine, versions: state.versions,
    fixture: { treeDigest: f.treeDigest, workspaces: f.workspaces, repos: f.repos, codex: f.codex, claude: f.claude, faults: f.faults, chats: f.chats, sqlite: f.sqlite },
    apps: args.apps.length ? args.apps : null,
    workspaceReady: 'clickable-board-checkpoint', targets: TARGETS, summaries, byApp, idle: state.idle, budgets, runs: state.runs,
  };
}

/**
 * Runs every launch, calling `save(report)` after each one so a later failure
 * never loses the samples already taken.
 */
export async function runTiming(options, save = async () => {}) {
  const args = { ...parseArgs([]), ...options };
  if (!Number.isInteger(args.runs) || args.runs < 1 || !Number.isInteger(args.warmup) || args.warmup < 0 ||
      !Number.isFinite(args.idleMinutes) || args.idleMinutes < 0) throw new Error('Invalid runs, warmup or idle duration');
  if (args.apps.some((app) => !app.name || !app.executable) || new Set(args.apps.map((app) => app.name)).size !== args.apps.length) {
    throw new Error('Each --app needs a unique name and an executable path (name=path)');
  }
  const budgetFile = args.budgets ? JSON.parse(await fs.readFile(path.resolve(REPO_ROOT, args.budgets), 'utf8')) : null;
  if (args.check && !compareBudgets({}, budgetFile?.tiers?.[args.tier] ?? {}).length) {
    throw new Error(`--check requires --budgets with limits for tier ${args.tier}`);
  }
  const fixture = await ensureFixture({ tier: args.tier, seed: args.seed, log: console.error });
  const logDir = path.join(REPO_ROOT, 'perf', 'results', 'logs');
  const state = {
    startedAt: new Date().toISOString(), fixture, runs: [], versions: null, idle: null,
    machine: describeMachine(fixtureDir(args.tier, args.seed)),
    budgetFile,
  };
  const apps = args.apps.length ? args.apps : [{ name: null, executable: null }];
  launches: for (let r = 0; r < args.warmup + args.runs; r += 1) {
    // Alternate the order each round so neither app always runs first.
    const order = r % 2 === 0 ? apps : [...apps].reverse();
    for (const app of order) {
      await resetAppProfile(fixture.home);
      const label = `run ${r + 1}/${args.warmup + args.runs}${app.name ? ` [${app.name}]` : ''}${r < args.warmup ? ' (warm-up)' : ''}`;
      let d;
      try {
        d = await launchDesktop({ home: fixture.home, packaged: args.packaged, headless: args.headless, logDir, executable: app.executable });
        state.versions ??= await d.versions();
        const { sample, errors } = await measureRun(d);
        state.runs.push({ run: r, app: app.name, warmup: r < args.warmup, sample, errors });
        console.error(`${label}: usable ${sample['S1.usable']} ms, status ${sample['S1.statusComplete']} ms${Object.keys(errors).length ? `, errors ${Object.keys(errors).join(',')}` : ''}`);
      } catch (error) {
        state.runs.push({ run: r, app: app.name, warmup: r < args.warmup, sample: {}, errors: { launch: failure(error, d) } });
        console.error(`${label}: failed — ${state.runs.at(-1).errors.launch.message}`);
      } finally {
        await d?.close();
      }
      await save(buildReport(args, state));
      if (Object.keys(state.runs.at(-1).errors).length) break launches;
    }
  }
  if (args.idleMinutes > 0 && !Object.keys(state.runs.at(-1).errors).length) {
    await resetAppProfile(fixture.home);
    let d;
    try {
      d = await launchDesktop({ home: fixture.home, packaged: args.packaged, headless: args.headless, logDir, executable: apps.at(-1).executable });
      state.idle = await measureIdle(d, args.idleMinutes);
    } catch (error) {
      state.idle = { error: failure(error, d) };
      console.error(`idle: failed — ${state.idle.error.message}`);
    } finally {
      await d?.close();
    }
  }
  await stopFixtureDaemons(fixture.home);
  state.finishedAt = new Date().toISOString();
  const report = buildReport(args, state);
  await save(report);
  return report;
}

/** Error details plus whether the app was still running and the end of its log. */
function failure(error, d) {
  let appAlive = null;
  if (d?.electronPid) { try { process.kill(d.electronPid, 0); appAlive = true; } catch { appAlive = false; } }
  return {
    message: String(error?.message ?? error).split('\n')[0],
    appAlive,
    logTail: d ? d.log().slice(-5).map((l) => l.message.slice(0, 200)) : [],
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  const outDir = path.join(REPO_ROOT, 'perf', 'results');
  await fs.mkdir(outDir, { recursive: true });
  const stem = path.join(outDir, `timing-${args.tier}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  const report = await runTiming(args, (partial) => fs.writeFile(`${stem}.json`, JSON.stringify(partial, null, 2)));
  const md = markdown(report);
  await fs.writeFile(`${stem}.md`, md);
  process.stdout.write(md);
  console.error(`Report: ${path.relative(REPO_ROOT, stem)}.{json,md}`);
  // Playwright's Electron connection can keep the event loop alive; exit explicitly.
  process.exit(!report.complete || (args.check && report.budgets.some((b) => b.verdict !== 'pass')) ? 1 : 0);
}
