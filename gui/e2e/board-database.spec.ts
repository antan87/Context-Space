/**
 * DB3b against a REAL backend: a scratch workspace is moved to its database by the real `ctxspace plan migrate`, the real
 * server serves it, and the page's plan, board and news calls are forwarded to that server (every other call stays mocked
 * by the fixtures). A person ticks a step, answers a question, adds and edits a note and moves it to another area; each
 * change is read back from the server and from PLAN.md.
 *
 * The note-loss proof: while the person edits a note, an AI (another process, through the database) changes it. Saving
 * says so, keeps what the person typed, and only an explicit "Save yours over theirs" writes over the AI's words.
 *
 * It needs the backend built (`npm run build:backend`). Everything it writes is in its own temp folder; the server runs on
 * DB_E2E_BACKEND_PORT (4901 by default) with its own HOME, CONTEXTSPACE_HOME and PM2_HOME, and is stopped by its PID.
 */

import type { Page } from '@playwright/test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { test, expect } from './fixtures.js';
import { showStoryCard, showStoryEntry, showWaiting } from './boardHelpers.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = path.join(REPO, 'dist', 'index.js');
const PORT = Number(process.env.DB_E2E_BACKEND_PORT ?? 4901);
const SERVER = `http://127.0.0.1:${PORT}`;

// One real backend on one port per file: keep every test of this file in one worker, in order (the config is fullyParallel,
// and a second worker's backend on the same port would answer for the wrong workspace).
test.describe.configure({ mode: 'default' });

const PLAN = `# Reports CSV export

Customers export their reports.

## Checkpoints

- [x] Report rows load fast
  - [x] Query the report rows
- [ ] Reports export to CSV
  - [x] Write the CSV writer
  - [ ] Background job queue for large exports
  - [ ] Download link in the report page
  - [ ] Decide: Which time zone should export timestamps use?
    Suggested: UTC · Local time (browser)
    If no answer: UTC
- [ ] Docs
  - [ ] Write the help page
`;
const AT = '2026-11-01T10:00:00.000Z';
const BOARD = {
  version: 1, revision: 3,
  cards: [{
    id: '11111111-2222-4000-8000-333333333333', kind: 'note', title: 'Export leaks memory', body: 'Rows are buffered whole.',
    pinned: false, archived: false, by: 'user', at: AT, updatedBy: 'user', updatedAt: AT,
    area: 'checkpoint:reports-export-to-csv', step: 'background-job-queue-for-large-exports',
  }],
  links: [], positions: {},
};

let scratch: string;
let server: ChildProcess | null = null;
let counter = 0;

const env = () => ({
  ...process.env,
  HOME: path.join(scratch, 'home'),
  CONTEXTSPACE_HOME: path.join(scratch, 'cshome'),
  NEXUSFLOW_HOME: '',
  PM2_HOME: process.env.PM2_HOME ?? '/tmp/db3d-pm',
  NODE_NO_WARNINGS: '1',
});

/** A fresh workspace in the scratch folder, moved to its database by the real command. Returns its id and path. */
function movedWorkspace(options: { legacyHistory?: boolean; fileBacked?: boolean; extraSteps?: string[] } = {}): { id: string; root: string } {
  counter += 1;
  const id = `dbws${counter}`;
  const root = path.join(scratch, 'workspaces', id);
  fs.mkdirSync(path.join(root, '.contextspace'), { recursive: true });
  fs.writeFileSync(path.join(root, 'contextspace.json'), JSON.stringify({ id, name: 'Reports CSV export', branchName: id, description: 'Add CSV export', repos: [], assistants: [], workspacePath: root }));
  const plan = options.legacyHistory && !options.fileBacked
    ? PLAN.replace('- [ ] Reports export to CSV\n', '- [ ] Reports export to CSV\n  Check: `npm test`\n')
    : PLAN;
  fs.writeFileSync(path.join(root, 'PLAN.md'), plan + (options.extraSteps ?? []).map((text) => `  - [ ] ${text}\n`).join(''));
  fs.writeFileSync(path.join(root, 'contextspace-board.json'), JSON.stringify(BOARD, null, 2));
  if (options.legacyHistory) {
    fs.writeFileSync(path.join(root, '.contextspace', 'plan-changes.jsonl'), JSON.stringify({
      at: AT, by: 'claude', action: 'ticked', kind: 'step', key: 'write-the-csv-writer', text: 'Write the CSV writer',
    }) + '\n');
  }
  if (!options.fileBacked) execFileSync(process.execPath, [CLI, 'plan', 'migrate', '-w', root, '--json'], { env: env(), stdio: 'pipe' });
  return { id, root: fs.realpathSync(root) };
}

/** What an AI does from another process: one batch through the database, as `claude`. */
function aiApplies(root: string, ops: unknown[]): void {
  const moduleUrl = pathToFileURL(path.join(REPO, 'dist', 'core', 'workspace-db', 'index.js')).href;
  const script = `
    const { openWorkspaceDb, applyBatch, readRevision, readDbId } = await import(${JSON.stringify(moduleUrl)});
    const db = openWorkspaceDb(${JSON.stringify(root)}, { busy: 'cli', backups: false });
    let result;
    try {
      result = await applyBatch(db, { ops: ${JSON.stringify(ops)}, ifRevision: readRevision(db.sqlite), dbId: readDbId(db.sqlite) }, { by: 'claude' });
    } finally {
      db.close();
    }
    if (!result.ok) { console.error(JSON.stringify(result)); process.exit(1); }`;
  execFileSync(process.execPath, ['--input-type=module', '-e', script], { env: env(), stdio: 'pipe' });
}

const api = async (id: string, what: 'plan' | 'board' | 'board/history') => (await fetch(`${SERVER}/api/workspace/${id}/${what}`)).json() as Promise<any>;

const pageForwards = new WeakMap<Page, {
  closing: boolean;
  inFlight: Set<Promise<void>>;
  backendReady?: Promise<boolean>;
}>();

/** The page talks to the mocked API, except for this workspace's plan, board and news, which go to the real server. */
async function forward(page: Page, id: string, parts = 'plan|board|news|recent-commits') {
  const state = pageForwards.get(page) ?? { closing: false, inFlight: new Set<Promise<void>>() };
  pageForwards.set(page, state);
  await page.route(new RegExp(`/api/workspace/${id}/(${parts})(/|\\?|$)`), async (route) => {
    const pending = (async () => {
      try {
        const ready = state.backendReady ? await state.backendReady : true;
        if (state.closing || !ready) {
          await route.abort().catch(() => {});
          return;
        }
        const url = new URL(route.request().url());
        const response = await route.fetch({ url: `${SERVER}${url.pathname}${url.search}` });
        await route.fulfill({ response });
      } catch (error) {
        if (!state.closing && !page.isClosed()) throw error;
      }
    })();
    state.inFlight.add(pending);
    try {
      await pending;
    } finally {
      state.inFlight.delete(pending);
    }
  });
}

test.use({ viewport: { width: 1280, height: 800 }, screenshot: 'only-on-failure' });

test.afterEach(async ({ page }) => {
  // Drain forwarded refreshes while routes stay registered: Playwright's unrouteAll({ behavior: 'wait' })
  // clears _routes up front, so the first in-flight handler to finish drops interception and triggers
  // "Route is already handled!" in concurrent handlers.
  const state = pageForwards.get(page);
  if (state) {
    state.closing = true;
    const deadline = Date.now() + 10_000;
    while (state.inFlight.size > 0 && Date.now() < deadline) {
      let timer: ReturnType<typeof setTimeout>;
      await Promise.race([
        Promise.allSettled([...state.inFlight]),
        new Promise<void>((resolve) => { timer = setTimeout(resolve, Math.max(0, deadline - Date.now())); }),
      ]).finally(() => clearTimeout(timer));
    }
  }
  if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' });
});

async function startBackend() {
  const child = spawn(process.execPath, [CLI, 'ui', '--port', String(PORT), '--strict-port'], { env: env(), stdio: 'ignore' });
  server = child;
  let spawnError: Error | undefined;
  child.once('error', (error) => { spawnError = error; });
  const started = Date.now();
  for (;;) {
    if (spawnError) throw spawnError;
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`the backend stopped (${child.signalCode ?? `exit ${child.exitCode}`})`);
    }
    try { if ((await fetch(`${SERVER}/api/config`, { signal: AbortSignal.timeout(1000) })).ok) return; } catch { /* not up yet */ }
    if (Date.now() - started > 30_000) throw new Error('the backend did not start');
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

async function stopBackend() {
  const child = server;
  if (!child) return;
  if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
    const grace = AbortSignal.timeout(5000);
    child.kill('SIGTERM');
    try {
      await once(child, 'exit', { signal: grace });
    } catch (error) {
      if (!grace.aborted) throw error;
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL');
        await once(child, 'exit', { signal: AbortSignal.timeout(5000) });
      }
    }
  }
  server = null;
}

test.beforeAll(async () => {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'db3b-e2e-'));
  for (const dir of ['home', 'cshome', 'workspaces']) fs.mkdirSync(path.join(scratch, dir), { recursive: true });
  fs.writeFileSync(path.join(scratch, 'cshome', 'config.json'), JSON.stringify({ version: '0.2.7', devDir: scratch, workspacesDir: path.join(scratch, 'workspaces'), defaultAssistant: 'CLAUDE', scanDepth: 1 }));
  await startBackend();
});

test.afterAll(async () => {
  await stopBackend();
  if (scratch) fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function openBoard(page: Page, id: string, root: string) {
  await page.route('**/api/workspaces', (route) => route.fulfill({ json: [{ id, branchName: id, name: 'Reports CSV export', description: 'Add CSV export', repos: [], assistants: [], workspacePath: root, createdAt: AT }] }));
  await forward(page, id);
  await page.goto(`/#/workspaces/${id}/board`);
}

async function stepInto(page: Page, name: RegExp) {
  const area = page.locator('#board-overview button.board-area').filter({ hasText: name });
  await area.click();
  await expect(page.locator('#board-area')).toBeVisible();
}

/** Hold one reply after the database has produced its snapshot. Other mutations still go through. */
async function watchBoardSaves(page: Page, id: string) {
  let next: { number: number; ready: () => void; release: Promise<void> } | undefined;
  let sequence = 0;
  await page.evaluate(() => {
    const fetch = window.fetch;
    window.fetch = async (...args) => {
      const response = await fetch(...args);
      const held = response.headers.get('x-e2e-held-save');
      if (held) {
        const json = response.json.bind(response);
        response.json = async () => {
          const data: unknown = await json();
          // Let the mutation finish consuming the JSON and React paint the result.
          requestAnimationFrame(() => requestAnimationFrame(() => {
            document.documentElement.dataset.handledBoardSave = held;
          }));
          return data;
        };
      }
      return response;
    };
  });
  await page.route(`**/api/workspace/${id}/board/changes`, async (route) => {
    if (route.request().method() !== 'POST' || !next) return route.fallback();
    const held = next;
    next = undefined;
    const url = new URL(route.request().url());
    const response = await route.fetch({ url: `${SERVER}${url.pathname}${url.search}` });
    held.ready();
    await held.release;
    await route.fulfill({ response, headers: {
      ...response.headers(),
      'access-control-expose-headers': 'x-e2e-held-save',
      'x-e2e-held-save': String(held.number),
    } });
  });
  return () => {
    const number = ++sequence;
    let ready!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => { ready = resolve; });
    next = { number, ready, release: new Promise<void>((resolve) => { release = resolve; }) };
    return {
      started,
      release,
      async settle() {
        release();
        await expect(page.locator('html')).toHaveAttribute('data-handled-board-save', String(number));
      },
    };
  };
}

test.describe('the Board on a workspace moved to its database (real backend)', () => {
  test('Board history follows a live AI tick, survives Got it and reload, and confirms Undo after the response', async ({ page }) => {
    test.slow();
    const { id, root } = movedWorkspace({ legacyHistory: true });
    const plan = await api(id, 'plan');
    const cp = plan.checkpoints.find((c: any) => c.title === 'Reports export to CSV');
    const step = cp.steps.find((s: any) => s.text === 'Background job queue for large exports');
    const board = await api(id, 'board');
    aiApplies(root, [{ op: 'link', from: board.cards[0].id, to: `checkpoint:${cp.key}` }]);

    // Let EventSource connect to the real revision poll. Playwright route.fetch buffers streams.
    await page.route(`${SERVER}/api/workspace/${id}/screen-events**`, (route) => route.continue());
    await page.addInitScript(({ server, workspace }) => {
      const Source = window.EventSource;
      window.EventSource = class extends Source {
        constructor(url: string | URL, options?: EventSourceInit) {
          const original = new URL(url, location.href);
          const direct = original.pathname === `/api/workspace/${workspace}/screen-events`;
          super(direct ? `${server}${original.pathname}${original.search}` : url, options);
          if (direct) this.addEventListener('open', () => { document.documentElement.dataset.dbFeed = 'open'; });
        }
      };
    }, { server: SERVER, workspace: id });
    await openBoard(page, id, root);
    const trigger = page.getByTestId('board-history-button');
    const history = page.getByRole('dialog', { name: 'Board history' });
    await trigger.click();
    await expect(history.getByText('Finished lately')).toBeVisible();
    const imported = history.getByRole('listitem').filter({ hasText: 'Write the CSV writer' });
    await expect(imported).toContainText('Imported summary');
    await expect(imported.getByRole('button', { name: 'Undo', exact: false })).toHaveCount(0);
    await expect(page.locator('html')).toHaveAttribute('data-db-feed', 'open', { timeout: 22_000 });

    aiApplies(root, [{ op: 'tick', id: step.key }]);
    const entry = (await api(id, 'board/history')).entries[0];
    const undoLabel = `Undo r${entry.revision} · ${entry.summary}`;
    const undoButton = history.getByRole('button', { name: undoLabel, exact: true });
    const finished = history.getByRole('button', { name: step.text, exact: true });
    await expect(finished).toBeVisible({ timeout: 10_000 });
    await expect(undoButton).toBeVisible();
    await expect(undoButton.locator('..')).toContainText('claude');

    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    const news = page.getByTestId('board-now-news');
    await news.click();
    await page.getByRole('button', { name: 'Got it' }).click();
    await expect(news).toHaveCount(0);
    await page.reload();
    await trigger.click();
    await expect(finished).toBeVisible();
    await expect(imported).toContainText('Imported summary');
    await expect(news).toHaveCount(0);
    await finished.click();
    await expect(page.locator('#board-area')).toBeVisible();
    await trigger.click();
    await page.keyboard.press('Escape');
    await expect(history).not.toBeVisible();
    await expect(trigger).toBeFocused();
    await expect(page.locator('#board-area')).toBeVisible();
    await trigger.click();

    let release!: () => void;
    const reply = new Promise<void>((resolve) => { release = resolve; });
    await page.route(`**/api/workspace/${id}/board/history/undo`, async (route) => {
      const response = await route.fetch({ url: `${SERVER}/api/workspace/${id}/board/history/undo` });
      await reply;
      await route.fulfill({ response });
    }, { times: 1 });
    const request = page.waitForRequest(`**/api/workspace/${id}/board/history/undo`);
    try {
      await undoButton.click();
      expect((await request).postDataJSON()).toEqual({ seq: entry.seq, dbId: entry.dbId });
      await expect(history.getByText(`Undoing r${entry.revision} · ${entry.summary}…`, { exact: true })).toBeVisible();
      await expect(history.getByRole('status')).toHaveCount(0);
    } finally { release(); }
    await expect(history.getByRole('status')).toHaveText(`Undid r${entry.revision} · ${entry.summary}.`);
    await expect(finished).toHaveCount(0);
    const after = await api(id, 'plan');
    expect(after.checkpoints.find((c: any) => c.key === cp.key)).toMatchObject({
      check: 'npm test', steps: expect.arrayContaining([expect.objectContaining({ key: step.key, done: false })]),
    });
    expect((await api(id, 'board')).links).toContainEqual(expect.objectContaining({ from: board.cards[0].id }));
    expect(fs.readFileSync(path.join(root, 'PLAN.md'), 'utf8')).toContain(`- [ ] ${step.text} <!-- ${step.key} -->`);
    expect(JSON.parse(fs.readFileSync(path.join(root, 'contextspace-data.json'), 'utf8')).revision).toBe(after.revision);
    await page.reload();
    await trigger.click();
    await expect(history.getByText(entry.summary, { exact: true }).locator('..')).toContainText('Undone');
    await expect(finished).toHaveCount(0);
  });

  test('Alt+Left after a Finished lately jump returns focus to Board history', async ({ page }) => {
    const { id, root } = movedWorkspace();
    const plan = await api(id, 'plan');
    const step = plan.checkpoints.flatMap((cp: any) => cp.steps).find((s: any) => s.text === 'Background job queue for large exports');
    aiApplies(root, [{ op: 'tick', id: step.key }]);
    await openBoard(page, id, root);
    const trigger = page.getByTestId('board-history-button');
    const history = page.getByTestId('board-history-popover');
    await trigger.click();
    await history.getByRole('button', { name: step.text, exact: true }).click();
    await expect(page.locator('#board-area')).toBeVisible();
    await expect(history).toBeHidden();

    await page.keyboard.press('Alt+ArrowLeft');
    await expect(page.locator('#board-overview')).toBeVisible();
    await expect(trigger).toBeFocused();
  });

  test('Board history keeps refusals inline and refreshes an older snapshot after a 409', async ({ page }) => {
    const extraSteps = Array.from({ length: 15 }, (_, index) =>
      `Documentation review ${index + 1}: ${'Verify the screenshots, example exports, setup instructions and troubleshooting steps. '.repeat(3).trim()}`);
    const { id, root } = movedWorkspace({ extraSteps });
    const [, cp, docs] = (await api(id, 'plan')).checkpoints;
    aiApplies(root, docs.steps.filter((step: { text: string }) => extraSteps.includes(step.text))
      .map((step: { key: string }) => ({ op: 'tick', id: step.key })));
    aiApplies(root, [{ op: 'card.add', title: 'Has a later link' }]);
    const dependent = (await api(id, 'board/history')).entries[0];
    const linked = (await api(id, 'board')).cards.find((card: any) => card.title === 'Has a later link');
    aiApplies(root, [{ op: 'link', from: linked.id, to: `checkpoint:${cp.key}` }]);
    aiApplies(root, [{ op: 'card.add', title: 'Edited afterward' }]);
    const stale = (await api(id, 'board/history')).entries[0];
    const edited = (await api(id, 'board')).cards.find((card: any) => card.title === 'Edited afterward');
    aiApplies(root, [{ op: 'card.update', id: edited.id, body: 'Later edit' }]);
    aiApplies(root, [{ op: 'card.add', title: 'Already undone' }]);
    const snapshot = await api(id, 'board/history');
    const repeat = snapshot.entries[0];
    const response = await fetch(`${SERVER}/api/workspace/${id}/board/history/undo`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ seq: repeat.seq, dbId: repeat.dbId }),
    });
    expect(response.status).toBe(200);
    await openBoard(page, id, root);
    // The window keeps the older list until the first refusal, however often it reads it before that.
    let refused = false;
    await page.route(`**/api/workspace/${id}/board/history`, (route) => refused ? route.fallback() : route.fulfill({ json: snapshot }));
    await page.route(`**/api/workspace/${id}/board/history/undo`, (route) => { refused = true; return route.fallback(); }, { times: 1 });
    const history = page.getByRole('dialog', { name: 'Board history' });
    const undoButton = (entry: { revision: number; summary: string }) =>
      history.getByRole('button', { name: `Undo r${entry.revision} · ${entry.summary}`, exact: true });
    const clickUndo = (entry: { revision: number; summary: string }) => undoButton(entry).click();
    const finished = history.locator('section').filter({ has: page.getByRole('heading', { name: 'Finished lately' }) });
    const finishedItems = finished.getByRole('listitem');
    const more = finished.getByRole('button', { name: 'Show 12 more' });
    const changed = history.getByRole('heading', { name: 'What changed' });
    await page.getByTestId('board-history-button').click();
    await expect(finishedItems).toHaveCount(3);
    await expect(changed).toBeInViewport({ ratio: 1 });
    await expect(undoButton(repeat)).toBeInViewport({ ratio: 1 });
    for (const [width, height] of [[1440, 900], [1100, 700], [420, 800], [1280, 800]]) {
      await page.setViewportSize({ width, height });
      await expect(changed).toBeInViewport({ ratio: 1 });
      await expect(undoButton(repeat)).toBeInViewport({ ratio: 1 });
    }
    await more.click();
    await expect(finishedItems).toHaveCount(15);
    const fewer = finished.getByRole('button', { name: 'Show fewer' });
    await expect(fewer).toHaveAttribute('aria-expanded', 'true');
    await fewer.click();
    await expect(finishedItems).toHaveCount(3);
    await more.click();
    await expect(finishedItems).toHaveCount(15);
    await undoButton(repeat).scrollIntoViewIfNeeded();
    await expect(finished.getByRole('heading')).not.toBeInViewport();
    await clickUndo(repeat);
    const alert = history.getByRole('alert');
    await expect(alert).toContainText('was already undone');
    await expect(alert).toBeInViewport({ ratio: 1 });
    await expect(finished.getByRole('heading')).not.toBeInViewport();
    const popBox = await history.boundingBox();
    const alertBox = await alert.boundingBox();
    expect(popBox).not.toBeNull();
    expect(alertBox).not.toBeNull();
    expect(alertBox!.y).toBeGreaterThanOrEqual(popBox!.y);
    expect(alertBox!.y + alertBox!.height).toBeLessThanOrEqual(popBox!.y + popBox!.height);
    await expect(history.getByText(repeat.summary, { exact: true }).locator('..')).toContainText('Undone');
    await clickUndo(stale);
    await expect(history.getByRole('alert')).toContainText('row has changed since');
    await clickUndo(dependent);
    await expect(history.getByRole('alert')).toContainText('newer rows point at');

    // Keep the pre-restore position on screen until the refusal sends a fresh read.
    const beforeRestore = await api(id, 'board/history');
    let restoredResponse = false;
    await page.route(`**/api/workspace/${id}/board/history`, (route) =>
      restoredResponse ? route.fallback() : route.fulfill({ json: beforeRestore }));
    await page.route(`**/api/workspace/${id}/board/history/undo`, (route) => {
      restoredResponse = true;
      return route.fallback();
    }, { times: 1 });
    const mainDb = pathToFileURL(path.join(REPO, 'dist', 'core', 'workspace-db', 'index.js')).href;
    const appDb = pathToFileURL(path.join(REPO, 'dist', 'core', 'database', 'workspace-db-app.js')).href;
    // Let active requests finish and hold new polls until the backend is listening again.
    const forwarding = pageForwards.get(page)!;
    const inFlight = [...forwarding.inFlight];
    let resumeForwarding!: (ready: boolean) => void;
    forwarding.backendReady = new Promise((resolve) => { resumeForwarding = resolve; });
    let ready = false;
    try {
      await Promise.all(inFlight);
      await stopBackend();
      // On Windows the database cannot be renamed while the backend still has it open.
      try {
        execFileSync(process.execPath, ['--input-type=module', '-e', `
          const { maybeBackup, listBackups } = await import(${JSON.stringify(mainDb)});
          const { restoreBackupForApp } = await import(${JSON.stringify(appDb)});
          const root = ${JSON.stringify(root)};
          await maybeBackup(root, { now: new Date(Date.now() + 86_400_000) });
          await restoreBackupForApp(root, listBackups(root)[0]);
        `], { env: env(), stdio: 'pipe' });
      } finally {
        await startBackend();
        ready = true;
      }
    } finally {
      delete forwarding.backendReady;
      resumeForwarding(ready);
    }
    const [refusal] = await Promise.all([
      page.waitForResponse(`**/api/workspace/${id}/board/history/undo`),
      clickUndo(dependent),
    ]);
    expect(refusal.status()).toBe(409);
    await expect(history.getByRole('alert')).toContainText('a backup was restored');
    await expect(history.getByRole('heading', { name: 'What changed' })).toBeVisible();
    await expect(history.getByRole('status')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(history).toBeHidden();
    await page.getByTestId('board-history-button').click();
    await expect(finishedItems).toHaveCount(3);
    await expect(more).toHaveAttribute('aria-expanded', 'false');
    await page.keyboard.press('Escape');
    await stepInto(page, /Reports export to CSV/);
  });

  test('archived and file-backed histories are readable without Undo and close on workspace switch', async ({ page }) => {
    const archived = movedWorkspace({ legacyHistory: true });
    const file = movedWorkspace({ legacyHistory: true, fileBacked: true });
    const manifestPath = path.join(archived.root, 'contextspace.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    aiApplies(archived.root, [{ op: 'card.add', title: 'Archived project note' }]);
    fs.writeFileSync(manifestPath, JSON.stringify({ ...manifest, archivedAt: AT }));
    const workspaces = [archived, file].map(({ id, root }) => ({
      id, branchName: id, name: id === archived.id ? 'Archived project' : 'On files',
      repos: [], assistants: [], workspacePath: root, createdAt: AT,
      ...(id === archived.id ? { archivedAt: AT } : {}),
    }));
    await page.route('**/api/workspaces', (route) => route.fulfill({ json: workspaces }));
    await forward(page, archived.id);
    await forward(page, file.id);
    await page.goto(`/#/workspaces/${archived.id}/board`);
    const trigger = page.getByTestId('board-history-button');
    const history = page.getByRole('dialog', { name: 'Board history' });
    await trigger.click();
    await expect(history.getByText(/card.add.*Archived project note/)).toBeVisible();
    await expect(history.getByRole('button', { name: /^Undo/ })).toHaveCount(0);

    await page.evaluate((id) => { location.hash = `/workspaces/${id}/board`; }, file.id);
    await expect(page).toHaveURL(new RegExp(`/workspaces/${file.id}/board$`));
    await expect(history).not.toBeVisible();
    await trigger.click();
    await expect(history.getByRole('button', { name: 'Write the CSV writer' })).toBeVisible();
    await expect(history.getByText('Finished Write the CSV writer')).toBeVisible();
    await expect(history.getByRole('button', { name: /^Undo/ })).toHaveCount(0);
  });

  test('imports a hand edit on the Board at 1100 × 700', async ({ page }) => {
    const { id, root } = movedWorkspace();
    const file = path.join(root, 'PLAN.md');
    await page.setViewportSize({ width: 1100, height: 700 });
    await page.routeWebSocket(/\/ws\/terminal(?:\?|$)/, (socket) => socket.close());
    await openBoard(page, id, root);
    await stepInto(page, /Reports export to CSV/);
    const notice = page.getByTestId('plan-draft-notice');
    await expect(notice).toHaveCount(0);

    const original = fs.readFileSync(file, 'utf8');
    const edit = original.replace('Background job queue for large exports', 'Queue the CSV export in the background');
    fs.writeFileSync(file, edit);
    await expect(notice).toContainText('PLAN.md was edited by hand', { timeout: 15_000 });
    const importDraft = notice.getByRole('button', { name: 'Import' });
    await importDraft.click();
    const dialog = page.getByRole('dialog', { name: 'Import plan draft' });
    await expect(dialog).toContainText('Reword · Confirm');
    await expect(dialog).toContainText('Queue the CSV export in the background');
    await expect(dialog.getByRole('button', { name: 'Apply' })).toBeInViewport();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(importDraft).toBeFocused();

    await importDraft.click();
    await dialog.getByRole('button', { name: 'Apply' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(notice).toHaveCount(0);
    await expect(page.locator('#board-area').getByText('Queue the CSV export in the background', { exact: true }).first()).toBeVisible();
    expect(fs.readFileSync(file, 'utf8')).toContain('Queue the CSV export in the background');
  });

  test('discards a hand edit after one confirmation and keeps its saved copy', async ({ page }) => {
    const { id, root } = movedWorkspace();
    const file = path.join(root, 'PLAN.md');
    await page.setViewportSize({ width: 1100, height: 700 });
    await page.routeWebSocket(/\/ws\/terminal(?:\?|$)/, (socket) => socket.close());
    await openBoard(page, id, root);
    await stepInto(page, /Reports export to CSV/);
    const original = fs.readFileSync(file, 'utf8');
    const edit = original.replace('Background job queue for large exports', 'Discard this rewording');
    fs.writeFileSync(file, edit);

    const notice = page.getByTestId('plan-draft-notice');
    await expect(notice).toContainText('PLAN.md was edited by hand', { timeout: 15_000 });
    await notice.getByRole('button', { name: 'Discard', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Discard plan draft?' });
    await expect(dialog).toContainText('The saved draft file will be kept');
    expect(fs.readFileSync(file, 'utf8')).toBe(edit);
    await dialog.getByRole('button', { name: 'Discard draft' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(notice).toHaveCount(0);
    await expect(page.locator('#board-area').getByText('Background job queue for large exports', { exact: true }).first()).toBeVisible();
    expect(fs.readFileSync(file, 'utf8')).toBe(original);
    const kept = fs.readdirSync(path.join(root, '.contextspace', 'drafts')).filter((name) => name.endsWith('-PLAN.md'));
    expect(kept).toHaveLength(1);
    expect(fs.readFileSync(path.join(root, '.contextspace', 'drafts', kept[0]!), 'utf8')).toBe(edit);
  });

  test('chooses which of two hand edits to discard', async ({ page }) => {
    const { id, root } = movedWorkspace();
    const file = path.join(root, 'PLAN.md');
    await page.setViewportSize({ width: 1100, height: 700 });
    await page.routeWebSocket(/\/ws\/terminal(?:\?|$)/, (socket) => socket.close());
    await openBoard(page, id, root);
    const original = fs.readFileSync(file, 'utf8');
    const first = original.replace('Background job queue for large exports', 'First saved draft');
    const second = original.replace('Background job queue for large exports', 'Second saved draft');
    const listPath = `/api/workspace/${id}/plan/drafts`;
    const list = async () => (await (await fetch(`${SERVER}${listPath}`)).json()).drafts as Array<{ digest: string; path: string }>;
    const notice = page.getByTestId('plan-draft-notice');

    fs.writeFileSync(file, first);
    await expect(notice).toBeVisible({ timeout: 15_000 });
    fs.writeFileSync(file, second);
    const picker = notice.getByRole('combobox', { name: 'Pending draft' });
    await expect(picker).toBeVisible({ timeout: 15_000 });
    const entries = await list();
    const firstDraft = entries.find((entry) => fs.readFileSync(path.join(root, entry.path), 'utf8') === first)!;
    const secondDraft = entries.find((entry) => fs.readFileSync(path.join(root, entry.path), 'utf8') === second)!;
    await picker.click();
    await page.getByRole('option', { name: 'PLAN.md · ' + secondDraft.digest.slice(0, 10) }).click();

    await notice.getByRole('button', { name: 'Discard', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Discard plan draft?' });
    await expect(dialog.getByTitle(secondDraft.digest)).toBeVisible();
    const refreshed = page.waitForResponse(async (response) => {
      if (response.request().method() !== 'GET' || new URL(response.url()).pathname !== listPath || !response.ok()) return false;
      const { drafts } = await response.json();
      return drafts.length === 1 && drafts[0].digest === firstDraft.digest;
    });
    await dialog.getByRole('button', { name: 'Discard draft' }).click();
    await expect(dialog).toHaveCount(0);
    await refreshed;
    await expect(notice.getByTitle(firstDraft.digest)).toBeVisible();
    expect(await list()).toEqual([firstDraft]);
    expect(fs.readFileSync(path.join(root, secondDraft.path), 'utf8')).toBe(second);
  });

  test('ticks a step and answers a question: both land in the database and in PLAN.md', async ({ page }) => {
    const { id, root } = movedWorkspace();
    const before = await api(id, 'plan');
    const cp = before.checkpoints.find((c: any) => c.title === 'Reports export to CSV');
    const step = cp.steps.find((s: any) => s.text === 'Background job queue for large exports');
    await openBoard(page, id, root);
    await stepInto(page, /Reports export to CSV/);

    await showStoryEntry(page, `row:step:${step.key}`); // AS1: the step is shown large, with its tick box
    await page.locator(`[data-testid="step-checkbox-${step.key}"]`).click();
    await expect.poll(async () => (await api(id, 'plan')).checkpoints[1].steps.find((s: any) => s.key === step.key).done).toBe(true);
    await expect.poll(() => fs.readFileSync(path.join(root, 'PLAN.md'), 'utf8')).toContain(`- [x] Background job queue for large exports <!-- ${step.key} -->`);

    await showWaiting(page); // AS1: a decision is an entry of the story
    const frame = page.locator('#board-area').getByRole('article', { name: 'Waits for you' });
    await frame.getByRole('button', { name: 'UTC', exact: true }).click();
    await expect(page.locator('#board-area').getByRole('article', { name: 'Waits for you' })).toHaveCount(0);
    await expect.poll(async () => (await api(id, 'plan')).checkpoints[1].decisions[0]).toMatchObject({ done: true, answer: 'UTC' });
    expect(fs.readFileSync(path.join(root, 'PLAN.md'), 'utf8')).toContain('Answer: UTC');
  });

  test('adds a note, edits it, and moves it to another area; each change is in the database', async ({ page }) => {
    const { id, root } = movedWorkspace();
    const plan = await api(id, 'plan');
    const docs = plan.checkpoints.find((c: any) => c.title === 'Docs');
    await openBoard(page, id, root);
    await stepInto(page, /Reports export to CSV/);

    await page.locator('#board-area').getByRole('button', { name: 'Add a note' }).locator('visible=true').first().click();
    let dialog = page.getByRole('dialog');
    await dialog.getByPlaceholder('Note title...').fill('Queue sizing');
    await dialog.getByPlaceholder('Ideas, lists or links…').fill('Start with 4 workers.');
    await dialog.getByRole('button', { name: 'Add note' }).click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(async () => (await api(id, 'board')).cards.find((c: any) => c.title === 'Queue sizing')?.body).toBe('Start with 4 workers.');

    const card = page.locator('#board-area').getByRole('article', { name: 'Queue sizing' });
    await expect(card).toBeVisible();
    await showStoryCard(page, card); // AS1: the note is shown with the entry that holds it now
    await card.dblclick();
    dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: 'Edit note' })).toBeVisible();
    await dialog.getByPlaceholder('Ideas, lists or links…').fill('Start with 8 workers.');
    // moving it: the area a person picks for the note
    await dialog.getByLabel('Attach to', { exact: true }).selectOption({ label: 'Docs' });
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(async () => (await api(id, 'board')).cards.find((c: any) => c.title === 'Queue sizing')).toMatchObject({ body: 'Start with 8 workers.', area: `checkpoint:${docs.key}`, rev: 2, updatedBy: 'user' });
    const data = JSON.parse(fs.readFileSync(path.join(root, 'contextspace-data.json'), 'utf8'));
    expect(data.cards.find((c: any) => c.title === 'Queue sizing')).toMatchObject({ body: 'Start with 8 workers.', area: `checkpoint:${docs.key}` });
  });

  test('the note-loss proof: an AI changes the note while it is being edited; saving says so, keeps what was typed, and overwrites only on purpose', async ({ page }) => {
    const { id, root } = movedWorkspace();
    const note = (await api(id, 'board')).cards[0];
    expect(note).toMatchObject({ title: 'Export leaks memory', rev: 1 });
    await openBoard(page, id, root);
    await stepInto(page, /Reports export to CSV/);

    const card = page.locator('#board-area').getByRole('article', { name: 'Export leaks memory' });
    await showStoryCard(page, card); // AS1: the note is shown with the entry of the story that holds it
    await showStoryCard(page, card); // AS1: the note is shown with the entry that holds it now
    await card.dblclick();
    const dialog = page.getByRole('dialog');
    const body = dialog.getByPlaceholder('Ideas, lists or links…');
    await expect(body).toHaveValue('Rows are buffered whole.');
    await body.fill('My finding: stream the rows.');

    // meanwhile an AI changes the same note, through the database, from another process
    aiApplies(root, [{ op: 'card.update', id: note.id, body: 'AI finding: the buffer grows per row.' }]);

    await dialog.getByRole('button', { name: 'Save changes' }).click();
    const conflict = dialog.getByTestId('note-conflict');
    await expect(conflict).toBeVisible();
    await expect(conflict).toContainText('claude changed this note while you were editing it');
    await expect(body).toHaveValue('My finding: stream the rows.'); // what was typed is kept
    await expect(dialog).toBeVisible();
    expect((await api(id, 'board')).cards[0]).toMatchObject({ body: 'AI finding: the buffer grows per row.', updatedBy: 'claude' }); // nothing was written over
    await conflict.getByText('Their version', { exact: true }).click();
    await expect(conflict).toContainText('AI finding: the buffer grows per row.');

    await conflict.getByRole('button', { name: 'Save yours over theirs' }).click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(async () => (await api(id, 'board')).cards[0]).toMatchObject({ body: 'My finding: stream the rows.', updatedBy: 'user', rev: 3 });
  });

  test('note conflict preserves untouched AI pin/area/step on Save yours over theirs and loads them on Load their version', async ({ page }) => {
    const { id, root } = movedWorkspace();
    const plan = await api(id, 'plan');
    const docs = plan.checkpoints.find((c: any) => c.title === 'Docs');
    const note = (await api(id, 'board')).cards[0];
    await openBoard(page, id, root);
    await stepInto(page, /Reports export to CSV/);

    // Part 1: user edits ONLY body; AI pins note and clears step -> "Save yours over theirs" keeps AI pin & cleared step
    const card = page.locator('#board-area').getByRole('article', { name: 'Export leaks memory' });
    await showStoryCard(page, card); // AS1: the note is shown with the entry of the story that holds it
    await showStoryCard(page, card); // AS1: the note is shown with the entry that holds it now
    await card.dblclick();
    const dialog = page.getByRole('dialog');
    const body = dialog.getByPlaceholder('Ideas, lists or links…');
    await body.fill('Body edit that keeps AI pin');
    aiApplies(root, [{ op: 'card.update', id: note.id, body: 'AI pinned and detached', pinned: true, step: null }]);

    await dialog.getByRole('button', { name: 'Save changes' }).click();
    const conflict = dialog.getByTestId('note-conflict');
    await expect(conflict).toBeVisible();
    await conflict.getByRole('button', { name: 'Save yours over theirs' }).click();
    await expect(dialog).toHaveCount(0);

    const afterSaveOver = (await api(id, 'board')).cards.find((c: any) => c.id === note.id);
    expect(afterSaveOver).toMatchObject({ body: 'Body edit that keeps AI pin', pinned: true, rev: 3 });
    expect(afterSaveOver.step).toBeUndefined();

    // Part 1b: reverting an edit back to initial text during a 409 and clicking "Save yours over theirs" still saves over AI's rewrite (never silently closes)
    await showStoryCard(page, card); // AS1: the note is shown with the entry that holds it now
    await card.dblclick();
    await expect(dialog).toBeVisible();
    await body.fill('Body edit that keeps AI pin + temp');
    aiApplies(root, [{ op: 'card.update', id: note.id, body: 'AI rewrote everything', pinned: false }]);
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(conflict).toBeVisible();
    await body.fill('Body edit that keeps AI pin');
    await conflict.getByRole('button', { name: 'Save yours over theirs' }).click();
    await expect(dialog).toHaveCount(0);
    const afterRevertSaveOver = (await api(id, 'board')).cards.find((c: any) => c.id === note.id);
    expect(afterRevertSaveOver).toMatchObject({ body: 'Body edit that keeps AI pin', pinned: false, rev: 5 });

    // Part 2: "Load their version" loads AI's pinned/area/step so saving after appending does not revert them
    await showStoryCard(page, card); // AS1: the note is shown with the entry that holds it now
    await card.dblclick();
    await expect(dialog).toBeVisible();
    await body.fill('User draft before load theirs');
    aiApplies(root, [{ op: 'card.update', id: note.id, body: 'AI moved to Docs and unpinned', pinned: false, area: `checkpoint:${docs.key}`, step: null }]);

    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(conflict).toBeVisible();
    await conflict.getByRole('button', { name: 'Load their version' }).click();
    await expect(conflict).toHaveCount(0);
    await expect(body).toHaveValue('AI moved to Docs and unpinned');
    await expect(dialog.getByRole('checkbox')).not.toBeChecked();
    await expect(dialog.getByLabel('Attach to', { exact: true })).toHaveValue(`checkpoint:${docs.key}`);

    await body.fill('AI moved to Docs and unpinned + user addendum');
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(dialog).toHaveCount(0);
    const afterLoadSave = (await api(id, 'board')).cards.find((c: any) => c.id === note.id);
    expect(afterLoadSave).toMatchObject({
      body: 'AI moved to Docs and unpinned + user addendum',
      pinned: false,
      area: `checkpoint:${docs.key}`,
    });
  });

  test('note save survives a deleted step or checkpoint, and reports a vanished chosen step plainly with typed text kept', async ({ page }) => {
    const { id, root } = movedWorkspace();
    const plan = await api(id, 'plan');
    const cp = plan.checkpoints.find((c: any) => c.title === 'Reports export to CSV');
    const step2 = cp.steps.find((s: any) => s.text === 'Download link in the report page');
    const note = (await api(id, 'board')).cards[0];
    await openBoard(page, id, root);
    await stepInto(page, /Reports export to CSV/);

    // Part 1: AI deletes the note's step while dialog is open -> conflict -> "Save yours over theirs" succeeds (no 400 trap)
    const card = page.locator('#board-area').getByRole('article', { name: 'Export leaks memory' });
    await showStoryEntry(page, `row:step:${note.step}`);
    await card.dblclick();
    const dialog = page.getByRole('dialog');
    const body = dialog.getByPlaceholder('Ideas, lists or links…');
    await body.fill('Keep my text even though step was removed');
    aiApplies(root, [{ op: 'remove', id: note.step, rev: 1 }]);

    await dialog.getByRole('button', { name: 'Save changes' }).click();
    const conflict = dialog.getByTestId('note-conflict');
    await expect(conflict).toBeVisible();
    await conflict.getByRole('button', { name: 'Save yours over theirs' }).click();
    await expect(dialog).toHaveCount(0);
    const afterDeletedStep = (await api(id, 'board')).cards.find((c: any) => c.id === note.id);
    expect(afterDeletedStep.body).toBe('Keep my text even though step was removed');
    expect(afterDeletedStep.step).toBeUndefined();

    // Part 2: User explicitly picks a step, AI deletes THAT step before Save -> plain error, dialog stays open with typed text, user can clear step and save
    // The plan feed can still be applying the deletion when the save dialog closes.
    await expect(page.locator(`[data-story-entry="row:step:${note.step}"]`)).toHaveCount(0);
    await showStoryEntry(page, 'lane:board');
    await card.dblclick();
    await expect(dialog).toBeVisible();
    await body.fill('Text typed while targeting step 2');
    await dialog.getByLabel(/^Step/).selectOption(step2.key);
    aiApplies(root, [{ op: 'remove', id: step2.key, rev: 1 }]);

    await dialog.getByRole('button', { name: 'Save changes' }).click();
    const alert = dialog.locator('[role="alert"]');
    await expect(alert).toBeVisible();
    await expect(alert).toContainText(/step is no longer on the plan/i);
    await expect(body).toHaveValue('Text typed while targeting step 2');
    await dialog.getByLabel(/^Step/).selectOption('');
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(dialog).toHaveCount(0);
    expect((await api(id, 'board')).cards.find((c: any) => c.id === note.id).body).toBe('Text typed while targeting step 2');
  });

  test('conflict dialog stays open with typed text when AI moved the note to another area (SSE paused)', async ({ page }) => {
    const { id, root } = movedWorkspace();
    const plan = await api(id, 'plan');
    const docs = plan.checkpoints.find((c: any) => c.title === 'Docs');
    const note = (await api(id, 'board')).cards[0];

    await page.route('**/screen-events**', (route) =>
      route.fulfill({ status: 200, contentType: 'text/event-stream', body: 'event: ping\ndata: {}\n\n' }),
    );
    await openBoard(page, id, root);
    await stepInto(page, /Reports export to CSV/);

    const card = page.locator('#board-area').getByRole('article', { name: 'Export leaks memory' });
    await showStoryCard(page, card); // AS1: the note is shown with the entry of the story that holds it
    await showStoryCard(page, card); // AS1: the note is shown with the entry that holds it now
    await card.dblclick();
    const dialog = page.getByRole('dialog');
    const body = dialog.getByPlaceholder('Ideas, lists or links…');
    await body.fill('CRITICAL UNSAVED USER TEXT');

    // AI moves the note to Docs while dialog is open
    aiApplies(root, [{ op: 'card.update', id: note.id, area: `checkpoint:${docs.key}`, step: null }]);

    await dialog.getByRole('button', { name: 'Save changes' }).click();
    const conflict = dialog.getByTestId('note-conflict');
    await expect(dialog).toBeVisible();
    await expect(conflict).toBeVisible();
    await expect(body).toHaveValue('CRITICAL UNSAVED USER TEXT');

    await conflict.getByRole('button', { name: 'Save yours over theirs' }).click();
    await expect(dialog).toHaveCount(0);
    const saved = (await api(id, 'board')).cards.find((c: any) => c.id === note.id);
    expect(saved).toMatchObject({ body: 'CRITICAL UNSAVED USER TEXT', area: `checkpoint:${docs.key}` });

    // Part 2: canceling a 409 conflict refreshes the board cache (even with SSE paused) so reopening shows the AI's latest version
    await page.locator('#board-area').getByRole('button', { name: /Board/ }).first().click();
    await stepInto(page, /Docs/);
    const docsCard = page.locator('#board-area').getByRole('article', { name: 'Export leaks memory' });
    await showStoryCard(page, docsCard); // AS1: the note is shown with the entry that holds it now
    await docsCard.dblclick();
    await expect(dialog).toBeVisible();
    await body.fill('ABANDONED DRAFT');
    aiApplies(root, [{ op: 'card.update', id: note.id, body: 'AI latest text seen after cancel' }]);
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(conflict).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(docsCard).toContainText('AI latest text seen after cancel');

    // Part 3: AI deletes the checkpoint the note belongs to (moving it to plan:own) -> conflict stays open, Save yours over theirs succeeds (no 400 trap)
    await showStoryCard(page, docsCard); // AS1: the note is shown with the entry that holds it now
    await docsCard.dblclick();
    await expect(dialog).toBeVisible();
    await expect(body).toHaveValue('AI latest text seen after cancel');
    await body.fill('SAVED AFTER CHECKPOINT DELETED');
    aiApplies(root, [{ op: 'remove', id: docs.key, rev: 1, cascade: true }]);

    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(dialog).toBeVisible();
    await expect(conflict).toBeVisible();
    await expect(body).toHaveValue('SAVED AFTER CHECKPOINT DELETED');
    await conflict.getByRole('button', { name: 'Save yours over theirs' }).click();
    await expect(dialog).toHaveCount(0);
    const savedAfterDelCp = (await api(id, 'board')).cards.find((c: any) => c.id === note.id);
    expect(savedAfterDelCp).toMatchObject({ body: 'SAVED AFTER CHECKPOINT DELETED', area: 'plan:own' });
  });

  test('NoteDialog shows Busy, try again (503) and the moved sentence (409), and Pin menu errors do not throw unhandled rejections', async ({ page }) => {
    const { id, root } = movedWorkspace();
    const pageErrors: Error[] = [];
    page.on('pageerror', (err) => pageErrors.push(err));

    await openBoard(page, id, root);
    await stepInto(page, /Reports export to CSV/);

    const card = page.locator('#board-area').getByRole('article', { name: 'Export leaks memory' });
    await showStoryCard(page, card); // AS1: the note is shown with the entry of the story that holds it
    await showStoryCard(page, card); // AS1: the note is shown with the entry that holds it now
    await card.dblclick();
    const dialog = page.getByRole('dialog');
    const body = dialog.getByPlaceholder('Ideas, lists or links…');
    await body.fill('Typed during transient busy');

    // Simulate 503 Busy from the server (one request)
    let intercepted = false;
    await page.route(`**/api/workspace/${id}/board/changes`, async (route) => {
      if (!intercepted) {
        intercepted = true;
        await route.fulfill({
          status: 503,
          json: { error: 'Busy, try again in a moment: another process is using the workspace database. Nothing was changed.', code: 'busy' },
        });
        return;
      }
      await route.fallback();
    });

    await dialog.getByRole('button', { name: 'Save changes' }).click();
    const alert = dialog.locator('[role="alert"]');
    await expect(alert).toBeVisible();
    await expect(alert).toContainText(/Busy, try again/i);
    await expect(body).toHaveValue('Typed during transient busy');

    // Now switch workspace to restoring (real backend 409 moved)
    const switchPath = path.join(root, '.contextspace', 'workspace-db-switch.json');
    const origSwitch = fs.readFileSync(switchPath, 'utf8');
    fs.writeFileSync(switchPath, JSON.stringify({ ...JSON.parse(origSwitch), state: 'restoring' }));
    try {
      await dialog.getByRole('button', { name: 'Save changes' }).click();
      await expect(alert).toContainText(/being restored/i);
      await expect(body).toHaveValue('Typed during transient busy');

      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);

      // Pin click during restoring must not trigger an unhandled promise rejection
      const actionsBtn = page.locator('#board-area').getByRole('button', { name: 'Actions for Export leaks memory' });
      await actionsBtn.click({ force: true });
      await page.getByRole('menuitem', { name: 'Pin note' }).click();
      await page.waitForTimeout(300);
      expect(pageErrors).toEqual([]);
    } finally {
      fs.writeFileSync(switchPath, origSwitch);
    }
  });

  test('reverting title during a conflict saves the person title and keeps the AI untouched body', async ({ page }) => {
    const { id, root } = movedWorkspace();
    const note = (await api(id, 'board')).cards[0];
    await openBoard(page, id, root);
    await stepInto(page, /Reports export to CSV/);

    const card = page.locator('#board-area').getByRole('article', { name: 'Export leaks memory' });
    await showStoryCard(page, card); // AS1: the note is shown with the entry of the story that holds it
    await showStoryCard(page, card); // AS1: the note is shown with the entry that holds it now
    await card.dblclick();
    const dialog = page.getByRole('dialog');
    const title = dialog.getByPlaceholder('Note title...');
    await expect(title).toHaveValue('Export leaks memory');
    await title.fill('Temporary title');

    aiApplies(root, [{ op: 'card.update', id: note.id, title: 'AI renamed title', body: 'AI critical body findings.' }]);

    await dialog.getByRole('button', { name: 'Save changes' }).click();
    const conflict = dialog.getByTestId('note-conflict');
    await expect(conflict).toBeVisible();

    // Person reverts title back to the starting value and saves over theirs — body was never touched
    await title.fill('Export leaks memory');
    await conflict.getByRole('button', { name: 'Save yours over theirs' }).click();
    await expect(dialog).toHaveCount(0);

    const after = (await api(id, 'board')).cards.find((c: any) => c.id === note.id);
    expect(after).toMatchObject({
      title: 'Export leaks memory',
      body: 'AI critical body findings.',
      rev: 3,
      updatedBy: 'user',
    });
  });

  test('reverting area during a conflict sends a request, closes after it, and puts the note in the person area', async ({ page }) => {
    const { id, root } = movedWorkspace();
    const plan = await api(id, 'plan');
    const loadFast = plan.checkpoints.find((c: any) => c.title === 'Report rows load fast');
    const csv = plan.checkpoints.find((c: any) => c.title === 'Reports export to CSV');
    const docs = plan.checkpoints.find((c: any) => c.title === 'Docs');
    const note = (await api(id, 'board')).cards[0];
    // Start with no step so reverting area back to csv matches every starting field
    aiApplies(root, [{ op: 'card.update', id: note.id, step: null }]);

    const saveRequests: any[] = [];
    let saveResponses = 0;
    page.on('request', (req) => {
      if (req.method() === 'POST' && req.url().includes(`/api/workspace/${id}/board/changes`)) {
        try { saveRequests.push(req.postDataJSON()); } catch { /* ignore */ }
      }
    });
    page.on('response', (res) => {
      if (res.request().method() === 'POST' && res.url().includes(`/api/workspace/${id}/board/changes`)) {
        saveResponses += 1;
      }
    });

    await openBoard(page, id, root);
    await stepInto(page, /Reports export to CSV/);

    const card = page.locator('#board-area').getByRole('article', { name: 'Export leaks memory' });
    await showStoryCard(page, card); // AS1: the note is shown with the entry of the story that holds it
    await showStoryCard(page, card); // AS1: the note is shown with the entry that holds it now
    await card.dblclick();
    const dialog = page.getByRole('dialog');
    const areaSelect = dialog.getByLabel('Attach to', { exact: true });
    await expect(areaSelect).toHaveValue(`checkpoint:${csv.key}`);
    await areaSelect.selectOption(`checkpoint:${docs.key}`);

    // AI moves the note to another checkpoint while the dialog is open
    aiApplies(root, [{ op: 'card.update', id: note.id, area: `checkpoint:${loadFast.key}`, step: null }]);

    await dialog.getByRole('button', { name: 'Save changes' }).click();
    const conflict = dialog.getByTestId('note-conflict');
    await expect(conflict).toBeVisible();

    // Person switches area back to the starting area and clicks "Save yours over theirs"
    await areaSelect.selectOption(`checkpoint:${csv.key}`);
    const reqsBefore = saveRequests.length;
    const respsBefore = saveResponses;
    await conflict.getByRole('button', { name: 'Save yours over theirs' }).click();
    await expect(dialog).toHaveCount(0);

    expect(saveRequests.length).toBe(reqsBefore + 1);
    expect(saveResponses).toBe(respsBefore + 1);
    expect(saveRequests.at(-1)?.changes?.[0]).toEqual({
      op: 'update_card',
      id: note.id,
      rev: 3,
      area: `checkpoint:${csv.key}`,
    });
    const after = (await api(id, 'board')).cards.find((c: any) => c.id === note.id);
    expect(after).toMatchObject({
      area: `checkpoint:${csv.key}`,
      rev: 4,
      updatedBy: 'user',
    });
  });

  test('editing two fields and reverting one during a conflict saves both of the person values', async ({ page }) => {
    const { id, root } = movedWorkspace();
    const note = (await api(id, 'board')).cards[0];
    await openBoard(page, id, root);
    await stepInto(page, /Reports export to CSV/);

    const card = page.locator('#board-area').getByRole('article', { name: 'Export leaks memory' });
    await showStoryCard(page, card); // AS1: the note is shown with the entry of the story that holds it
    await showStoryCard(page, card); // AS1: the note is shown with the entry that holds it now
    await card.dblclick();
    const dialog = page.getByRole('dialog');
    const title = dialog.getByPlaceholder('Note title...');
    const body = dialog.getByPlaceholder('Ideas, lists or links…');
    await expect(title).toHaveValue('Export leaks memory');
    await title.fill('Draft title');
    await body.fill('My updated body');

    aiApplies(root, [{ op: 'card.update', id: note.id, title: 'AI renamed title', body: 'AI body text', pinned: true }]);

    await dialog.getByRole('button', { name: 'Save changes' }).click();
    const conflict = dialog.getByTestId('note-conflict');
    await expect(conflict).toBeVisible();

    // Person reverts title back to the starting value, keeps the new body, and saves over theirs
    await title.fill('Export leaks memory');
    await conflict.getByRole('button', { name: 'Save yours over theirs' }).click();
    await expect(dialog).toHaveCount(0);

    const after = (await api(id, 'board')).cards.find((c: any) => c.id === note.id);
    expect(after).toMatchObject({
      title: 'Export leaks memory',
      body: 'My updated body',
      pinned: true,
      rev: 3,
      updatedBy: 'user',
    });
  });

  test('Save yours over theirs when no touched field differs says so in the panel and keeps the dialog open', async ({ page }) => {
    const { id, root } = movedWorkspace();
    const note = (await api(id, 'board')).cards[0];
    const saveRequests: any[] = [];
    page.on('request', (req) => {
      if (req.method() === 'POST' && req.url().includes(`/api/workspace/${id}/board/changes`)) {
        try { saveRequests.push(req.postDataJSON()); } catch { /* ignore */ }
      }
    });

    await openBoard(page, id, root);
    await stepInto(page, /Reports export to CSV/);

    const card = page.locator('#board-area').getByRole('article', { name: 'Export leaks memory' });
    await showStoryCard(page, card); // AS1: the note is shown with the entry of the story that holds it
    await showStoryCard(page, card); // AS1: the note is shown with the entry that holds it now
    await card.dblclick();
    const dialog = page.getByRole('dialog');
    const body = dialog.getByPlaceholder('Ideas, lists or links…');
    await body.fill('Temp draft');

    // AI changes only pinned (leaving body at the starting value)
    aiApplies(root, [{ op: 'card.update', id: note.id, pinned: true }]);

    await dialog.getByRole('button', { name: 'Save changes' }).click();
    const conflict = dialog.getByTestId('note-conflict');
    await expect(conflict).toBeVisible();

    // Person reverts body back to starting value (same as theirs) and clicks Save yours over theirs
    await body.fill('Rows are buffered whole.');
    const reqsBefore = saveRequests.length;
    await conflict.getByRole('button', { name: 'Save yours over theirs' }).click();

    await expect(dialog).toBeVisible();
    await expect(conflict).toContainText('Your version is the same as theirs');
    expect(saveRequests.length).toBe(reqsBefore);
    const after = (await api(id, 'board')).cards.find((c: any) => c.id === note.id);
    expect(after).toMatchObject({ body: 'Rows are buffered whole.', pinned: true, rev: 2 });

    // Editing body afterwards clears the message and lets Save yours over theirs succeed
    await body.fill('Now genuinely different.');
    await expect(conflict).not.toContainText('Your version is the same as theirs');
    await conflict.getByRole('button', { name: 'Save yours over theirs' }).click();
    await expect(dialog).toHaveCount(0);
    const finalCard = (await api(id, 'board')).cards.find((c: any) => c.id === note.id);
    expect(finalCard).toMatchObject({ body: 'Now genuinely different.', pinned: true, rev: 3 });
  });

  test('after a 400 during a conflict, clearing the vanished step sends the person choice or says nothing differs (never silently closes)', async ({ page }) => {
    const { id, root } = movedWorkspace();
    const plan = await api(id, 'plan');
    const cp = plan.checkpoints.find((c: any) => c.title === 'Reports export to CSV');
    const step0 = cp.steps.find((s: any) => s.text === 'Write the CSV writer');
    const step1 = cp.steps.find((s: any) => s.text === 'Background job queue for large exports');
    const step2 = cp.steps.find((s: any) => s.text === 'Download link in the report page');
    const note = (await api(id, 'board')).cards[0];
    // Start with no step so clearing the vanished step back to "" matches the starting value (R6b)
    aiApplies(root, [{ op: 'card.update', id: note.id, step: null }]);

    const saveRequests: any[] = [];
    page.on('request', (req) => {
      if (req.method() === 'POST' && req.url().includes(`/api/workspace/${id}/board/changes`)) {
        try { saveRequests.push(req.postDataJSON()); } catch { /* ignore */ }
      }
    });

    await openBoard(page, id, root);
    await stepInto(page, /Reports export to CSV/);

    // Part 1: AI removes step2 and assigns step1 -> 409 -> Save over -> 400 -> clear step -> Save sends step: null (never silently closes keeping step1)
    const card = page.locator('#board-area').getByRole('article', { name: 'Export leaks memory' });
    await showStoryCard(page, card); // AS1: the note is shown with the entry of the story that holds it
    await showStoryCard(page, card); // AS1: the note is shown with the entry that holds it now
    await card.dblclick();
    const dialog = page.getByRole('dialog');
    const stepSelect = dialog.getByLabel(/^Step/);
    await expect(stepSelect).toHaveValue('');
    await stepSelect.selectOption(step2.key);

    aiApplies(root, [
      { op: 'card.update', id: note.id, step: step1.key },
      { op: 'remove', id: step2.key, rev: 1 },
    ]);

    await dialog.getByRole('button', { name: 'Save changes' }).click();
    const conflict = dialog.getByTestId('note-conflict');
    await expect(conflict).toBeVisible();

    await conflict.getByRole('button', { name: 'Save yours over theirs' }).click();
    await expect(dialog.getByRole('alert').filter({ hasText: /step is no longer on the plan/i })).toBeVisible();

    await stepSelect.selectOption('');
    const reqsBefore = saveRequests.length;
    if (await conflict.isVisible()) {
      await conflict.getByRole('button', { name: 'Save yours over theirs' }).click();
    } else {
      await dialog.getByRole('button', { name: 'Save changes' }).click();
    }
    await expect(dialog).toHaveCount(0);

    expect(saveRequests.length).toBe(reqsBefore + 1);
    expect(saveRequests.at(-1)?.changes?.[0]).toEqual({
      op: 'update_card',
      id: note.id,
      rev: 3,
      step: null,
    });
    const after1 = (await api(id, 'board')).cards.find((c: any) => c.id === note.id);
    expect(after1.step).toBeUndefined();
    expect(after1).toMatchObject({ rev: 4, updatedBy: 'user' });

    // Part 2: AI removes step0 and edits only body (leaving step null) -> 409 -> Save over -> 400 -> clear step -> says nothing differs, stays open (never silently closes)
    await showStoryCard(page, card); // AS1: the note is shown with the entry that holds it now
    await card.dblclick();
    await expect(dialog).toBeVisible();
    await expect(stepSelect).toHaveValue('');
    await stepSelect.selectOption(step0.key);

    aiApplies(root, [
      { op: 'card.update', id: note.id, body: 'AI updated body while removing step0' },
      { op: 'remove', id: step0.key, rev: 1 },
    ]);

    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(conflict).toBeVisible();
    await conflict.getByRole('button', { name: 'Save yours over theirs' }).click();
    await expect(dialog.getByRole('alert').filter({ hasText: /step is no longer on the plan/i })).toBeVisible();

    await stepSelect.selectOption('');
    const reqsBefore2 = saveRequests.length;
    if (await conflict.isVisible()) {
      await conflict.getByRole('button', { name: 'Save yours over theirs' }).click();
    } else {
      await dialog.getByRole('button', { name: 'Save changes' }).click();
    }
    await expect(dialog).toBeVisible();
    await expect(conflict).toContainText('Your version is the same as theirs');
    expect(saveRequests.length).toBe(reqsBefore2);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  });

  test('Ctrl+Enter and form submit cannot create a second note during the close animation', async ({ page }) => {
    const { id, root } = movedWorkspace();
    await openBoard(page, id, root);
    const holdNextSave = await watchBoardSaves(page, id);
    await stepInto(page, /Reports export to CSV/);
    await page.addStyleTag({ content: '[data-slot="dialog-popup"] { transition-duration: 2s !important; }' });

    const creates: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'POST' && request.url().endsWith(`/api/workspace/${id}/board/changes`)) {
        creates.push(request.postDataJSON().changes[0].op);
      }
    });
    await page.locator('#board-area').getByRole('button', { name: 'Add a note' }).locator('visible=true').first().click();
    const popup = page.locator('[data-slot="dialog-popup"]');
    const title = popup.getByPlaceholder('Note title...');
    await title.fill('Create once');

    const save = holdNextSave();
    try {
      await title.press('Control+Enter');
      await save.started;
      await title.press('Escape');
      await expect(popup).toHaveAttribute('data-ending-style', '');
      // Target the still-mounted form even if the dialog has already returned focus.
      await title.dispatchEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true });
      await popup.locator('form').dispatchEvent('submit', { bubbles: true, cancelable: true });
      await save.settle();
      await expect(popup).toHaveCount(0);
      expect(creates).toEqual(['add_card']);
      expect((await api(id, 'board')).cards.filter((card: any) => card.title === 'Create once')).toHaveLength(1);
    } finally {
      save.release();
    }
  });

  test('a slow retry after a rejected conflict save locks the draft fields until it finishes', async ({ page }) => {
    const { id, root } = movedWorkspace();
    const [note] = (await api(id, 'board')).cards;
    const plan = await api(id, 'plan');
    const checkpoint = plan.checkpoints.find((c: any) => c.title === 'Reports export to CSV');
    const removed = checkpoint.steps.find((s: any) => s.text === 'Download link in the report page');
    await openBoard(page, id, root);
    const holdNextSave = await watchBoardSaves(page, id);
    await stepInto(page, /Reports export to CSV/);
    await showStoryCard(page, page.locator('#board-area').getByRole('article', { name: note.title })); // AS1: shown with its entry of the story
    await page.locator('#board-area').getByRole('article', { name: note.title }).dblclick();

    const dialog = page.getByRole('dialog');
    const body = dialog.getByLabel('Body', { exact: true });
    const step = dialog.getByLabel(/^Step/);
    const saveMine = dialog.getByRole('button', { name: 'Save yours over theirs' });
    await body.fill('Draft before retry');
    await step.selectOption(removed.key);
    aiApplies(root, [
      { op: 'card.update', id: note.id, body: 'Their draft' },
      { op: 'remove', id: removed.key, rev: 1 },
    ]);
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await saveMine.click();
    await expect(dialog.getByRole('alert').filter({ hasText: /step is no longer on the plan/i })).toBeVisible();
    await step.selectOption('');

    const retry = holdNextSave();
    try {
      await saveMine.click();
      await retry.started;
      await body.press('End');
      await page.keyboard.insertText('Typing during the retry');
      await expect(body).toHaveValue('Draft before retry');
      await expect(dialog.getByPlaceholder('Note title...')).not.toBeEditable();
      await expect(step).toBeDisabled();
      await retry.settle();
      await expect(dialog).toHaveCount(0);
      expect((await api(id, 'board')).cards[0]).toMatchObject({ body: 'Draft before retry' });
    } finally {
      retry.release();
    }
  });

  test('an older note save reply cannot undo another note’s pin on the Board', async ({ page }) => {
    const { id, root } = movedWorkspace();
    const [note] = (await api(id, 'board')).cards;
    aiApplies(root, [{ op: 'card.add', kind: 'note', title: 'Pin this note', area: note.area }]);
    await openBoard(page, id, root);
    const holdNextSave = await watchBoardSaves(page, id);
    await stepInto(page, /Reports export to CSV/);

    const area = page.locator('#board-area');
    await showStoryCard(page, area.getByRole('article', { name: note.title })); // AS1: shown with its entry of the story
    await area.getByRole('article', { name: note.title }).dblclick();
    const dialog = page.getByRole('dialog');
    await dialog.getByPlaceholder('Note title...').fill('Saved while pinning');
    const save = holdNextSave();
    try {
      await dialog.getByRole('button', { name: 'Save changes' }).click();
      await save.started;
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(dialog).toHaveCount(0);

      const other = area.getByRole('article', { name: 'Pin this note' });
      await showStoryCard(page, other); // AS1: the other note is with what is tied to no step
      await other.getByRole('button', { name: 'Actions for Pin this note' }).click({ force: true });
      await page.getByRole('menuitem', { name: 'Pin note' }).click();
      const pinned = other.getByText('Pinned.', { exact: true });
      await expect(pinned).toBeAttached();
      await save.settle();
      await expect(pinned).toBeAttached();
      await showStoryCard(page, area.getByRole('article', { name: 'Saved while pinning' })); // AS1: the edited note is on its step
      await expect(area.getByRole('article', { name: 'Saved while pinning' })).toBeVisible();
    } finally {
      save.release();
    }
  });

  test('a slow save of one note settling after opening another note does not leak its conflict or close the new dialog', async ({ page }) => {
    const { id, root } = movedWorkspace();
    const plan = await api(id, 'plan');
    const cp = plan.checkpoints.find((c: any) => c.title === 'Reports export to CSV');
    const noteA = (await api(id, 'board')).cards[0];
    aiApplies(root, [{ op: 'card.add', kind: 'note', title: 'Second note', body: 'Note B body.', area: `checkpoint:${cp.key}` }]);
    const noteB = (await api(id, 'board')).cards.find((c: any) => c.title === 'Second note');
    expect(noteB).toBeDefined();

    await openBoard(page, id, root);

    const holdNextSave = await watchBoardSaves(page, id);

    await stepInto(page, /Reports export to CSV/);

    const cardA = page.locator('#board-area').getByRole('article', { name: 'Export leaks memory' });
    const cardB = page.locator('#board-area').getByRole('article', { name: 'Second note' });
    const dialog = page.getByRole('dialog');
    const title = dialog.getByPlaceholder('Note title...');
    const body = dialog.getByPlaceholder('Ideas, lists or links…');
    const conflict = dialog.getByTestId('note-conflict');

    // Part 1: Note A save settles with 409 after user closes A and opens Note B -> B shows nothing of A's conflict
    await showStoryCard(page, cardA); // AS1: the note is shown with the entry that holds it now
    await cardA.dblclick();
    await expect(dialog).toBeVisible();
    await body.fill('In-flight edit on Note A');
    aiApplies(root, [{ op: 'card.update', id: noteA.id, body: 'AI changed Note A before save' }]);

    const gate1 = holdNextSave();
    try {
      await dialog.getByRole('button', { name: 'Save changes' }).click();
      await gate1.started;

      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(dialog).toHaveCount(0);

      await showStoryCard(page, cardB); // AS1: the note is shown with the entry that holds it now
      await cardB.dblclick();
      await expect(dialog).toBeVisible();
      await expect(title).toHaveValue('Second note');
      await body.fill('Typing in Note B');

      await gate1.settle();
    } finally {
      gate1.release();
    }

    await expect(dialog).toBeVisible();
    await expect(title).toHaveValue('Second note');
    await expect(body).toHaveValue('Typing in Note B');
    await expect(conflict).toHaveCount(0);
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Save changes' })).toBeEnabled();

    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(dialog).toHaveCount(0);
    expect((await api(id, 'board')).cards.find((c: any) => c.id === noteB.id)).toMatchObject({ body: 'Typing in Note B' });

    // Part 2: Note A save settles with 200 success after user closes A and opens Note B -> B is not closed
    await showStoryCard(page, cardA); // AS1: the note is shown with the entry that holds it now
    await cardA.dblclick();
    await expect(dialog).toBeVisible();
    await expect(body).toHaveValue('AI changed Note A before save');
    await body.fill('Slow success on Note A');

    const gate2 = holdNextSave();
    try {
      await dialog.getByRole('button', { name: 'Save changes' }).click();
      await gate2.started;

      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(dialog).toHaveCount(0);

      await showStoryCard(page, cardB); // AS1: the note is shown with the entry that holds it now
      await cardB.dblclick();
      await expect(dialog).toBeVisible();
      await expect(title).toHaveValue('Second note');
      await body.fill('Uninterrupted edit in Note B');

      await gate2.settle();
    } finally {
      gate2.release();
    }

    await expect(dialog).toBeVisible();
    await expect(title).toHaveValue('Second note');
    await expect(body).toHaveValue('Uninterrupted edit in Note B');

    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(dialog).toHaveCount(0);
    const finalCards = (await api(id, 'board')).cards;
    expect(finalCards.find((c: any) => c.id === noteA.id)).toMatchObject({ body: 'Slow success on Note A' });
    expect(finalCards.find((c: any) => c.id === noteB.id)).toMatchObject({ body: 'Uninterrupted edit in Note B' });
  });

  test('a second conflict after Load their version sends only fields touched after loading, keeping untouched AI edits', async ({ page }) => {
    const { id, root } = movedWorkspace();
    const note = (await api(id, 'board')).cards[0];

    const saveRequests: any[] = [];
    page.on('request', (req) => {
      if (req.method() === 'POST' && req.url().includes(`/api/workspace/${id}/board/changes`)) {
        try { saveRequests.push(req.postDataJSON()); } catch { /* ignore */ }
      }
    });

    await openBoard(page, id, root);
    await stepInto(page, /Reports export to CSV/);

    const card = page.locator('#board-area').getByRole('article', { name: 'Export leaks memory' });
    await showStoryCard(page, card); // AS1: the note is shown with the entry of the story that holds it
    await showStoryCard(page, card); // AS1: the note is shown with the entry that holds it now
    await card.dblclick();
    const dialog = page.getByRole('dialog');
    const title = dialog.getByPlaceholder('Note title...');
    const body = dialog.getByPlaceholder('Ideas, lists or links…');
    const pin = dialog.getByRole('checkbox');
    const conflict = dialog.getByTestId('note-conflict');

    // Touch title + pinned before first conflict
    await title.fill('User v1 draft title');
    await pin.click();
    aiApplies(root, [{ op: 'card.update', id: note.id, title: 'AI v2 title', body: 'AI v2 body', pinned: false }]);

    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(conflict).toBeVisible();

    // Load their version -> clears prior touched fields (title, pinned)
    await conflict.getByRole('button', { name: 'Load their version' }).click();
    await expect(conflict).toHaveCount(0);
    await expect(title).toBeFocused();
    await expect(title).toHaveValue('AI v2 title');
    await expect(body).toHaveValue('AI v2 body');
    await expect(pin).not.toBeChecked();

    // Touch ONLY body, hit a second conflict where AI changes title, body, and pinned, then revert body
    await body.fill('User v2 draft body');
    aiApplies(root, [{ op: 'card.update', id: note.id, title: 'AI v3 title', body: 'AI v3 body', pinned: true }]);

    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(conflict).toBeVisible();

    await body.fill('AI v2 body');
    await conflict.getByRole('button', { name: 'Save yours over theirs' }).click();
    await expect(dialog).toHaveCount(0);

    expect(saveRequests.at(-1)?.changes?.[0]).toEqual({
      op: 'update_card',
      id: note.id,
      rev: 3,
      body: 'AI v2 body',
    });
    const after = (await api(id, 'board')).cards.find((c: any) => c.id === note.id);
    expect(after).toMatchObject({
      title: 'AI v3 title',
      body: 'AI v2 body',
      pinned: true,
      rev: 4,
      updatedBy: 'user',
    });
  });

  test('a conflict focuses its first button and two clicks in one tick send one save', async ({ page }) => {
    const { id, root } = movedWorkspace();
    const note = (await api(id, 'board')).cards[0];

    const saveRequests: any[] = [];
    page.on('request', (req) => {
      if (req.method() === 'POST' && req.url().includes(`/api/workspace/${id}/board/changes`)) {
        try { saveRequests.push(req.postDataJSON()); } catch { /* ignore */ }
      }
    });

    await openBoard(page, id, root);
    await stepInto(page, /Reports export to CSV/);

    const card = page.locator('#board-area').getByRole('article', { name: 'Export leaks memory' });
    await showStoryCard(page, card); // AS1: the note is shown with the entry of the story that holds it
    await showStoryCard(page, card); // AS1: the note is shown with the entry that holds it now
    await card.dblclick();
    const dialog = page.getByRole('dialog');
    const body = dialog.getByPlaceholder('Ideas, lists or links…');
    const conflict = dialog.getByTestId('note-conflict');

    await body.fill('Draft hitting conflict');
    aiApplies(root, [{ op: 'card.update', id: note.id, body: 'AI concurrent edit' }]);

    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(conflict).toBeVisible();
    await expect(conflict.getByRole('button', { name: 'Copy your text' })).toBeFocused();

    // Two synchronous clicks in the same JS tick must send only one save
    const reqsBefore = saveRequests.length;
    await conflict.getByRole('button', { name: 'Save yours over theirs' }).evaluate((el: HTMLButtonElement) => {
      el.click();
      el.click();
    });
    await expect(dialog).toHaveCount(0);
    expect(saveRequests.length).toBe(reqsBefore + 1);
    const after = (await api(id, 'board')).cards.find((c: any) => c.id === note.id);
    expect(after).toMatchObject({ body: 'Draft hitting conflict', rev: 3, updatedBy: 'user' });
  });
});

test('the roads: an agent leaves the plan, the user puts it back, and from then on is asked first', async ({ page }) => {
  const { id, root } = movedWorkspace();
  const steps = async () => (await api(id, 'plan')).checkpoints.flatMap((cp: any) => cp.steps).map((step: any) => step.text);
  const queue = 'Background job queue for large exports';
  const drop = async (why: string) => {
    const step = (await api(id, 'plan')).checkpoints.flatMap((cp: any) => cp.steps).find((one: any) => one.text === queue);
    return { op: 'remove', id: step.key, rev: step.rev, why };
  };
  aiApplies(root, [await drop('The export is fast enough without it.')]);
  expect(await steps()).not.toContain(queue);

  // The other tests of this file are about the cards, so only this one lets the roads through
  await openBoard(page, id, root);
  await forward(page, id, 'roads');
  await page.reload();
  const roads = page.getByTestId('roads');
  const headline = roads.getByRole('heading', { level: 2 });
  await expect(headline).toContainText('1 surprise');
  await expect(roads).toContainText('The export is fast enough without it.');
  // No bars above them: what is needed now and then is in the corner
  await expect(page.getByTestId('board-now-line')).toHaveCount(0);
  await page.getByTestId('roads-tools').getByRole('button', { name: 'Board history' }).click();
  await expect(page.getByTestId('board-history-popover')).toContainText('Finished lately');
  await page.keyboard.press('Escape');
  await roads.getByRole('switch', { name: 'Ask me before steps are dropped' }).click();
  await expect(roads.getByRole('switch', { name: 'Ask me before steps are dropped' })).toBeChecked();
  // Pressed too soon: the surprise comes back, and the plan was never touched
  await roads.getByRole('button', { name: 'Fine by me' }).click();
  await expect(headline).not.toContainText('1 surprise');
  await roads.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(headline).toContainText('1 surprise');
  expect(await steps()).not.toContain(queue);
  await roads.getByRole('button', { name: 'Put it back' }).click();
  await expect(headline).toHaveText('Nothing new finished');
  expect(await steps()).toContain(queue);

  // The same change again: the app keeps it as a question, and the plan stays as it is
  const again = await drop('Really not needed.');
  expect(() => aiApplies(root, [again])).toThrow(/ask_first/);
  expect(await steps()).toContain(queue);
  await page.reload();
  await expect(headline).toContainText('1 question for you');
  await expect(roads).toContainText('Really not needed.');
  await roads.getByRole('button', { name: 'Yes, drop it' }).click();
  await expect(headline).not.toContainText('question');
  await expect.poll(steps).not.toContain(queue);
  await expect(headline).not.toContainText('1 surprise');
});
