import { openAllWork, boardIn, boardWithChat, HIDE_CHAT, SHOW_CHAT } from './workspaceMenu';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { routeBoard, routeCards, routeFacts, terminal, workspace } from './boardHelpers';
import { boardFile, boardNote, checkpoint, planFile, step } from './planData';

const forbidden = /\b(?:areas?|milestones?)\b/i;
const plan = planFile({
  checkpoints: [
    checkpoint('Load reports', { done: true, steps: [step('Read the rows', true)] }),
    checkpoint('Export reports', { detail: 'Customers can export their reports.', steps: [step('Write the CSV')] }),
  ],
});

test.use({ workspacesData: [workspace], viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ page }) => {
  await routeBoard(page);
  await page.route('**/api/workspace/demo/plan', route => route.fulfill({ json: plan }));
  await routeFacts(page);
});

test('uses Board card wording and explains what a note can attach to', async ({ page }) => {
  await page.route('**/api/workspace/demo/plan', route => route.fulfill({ json: { ...plan, steps: [step('Check the plan')] } }));
  await page.goto('/#/workspaces/demo/board');
  const focus = page.getByTestId('board-now-line');
  await expect(focus.getByTestId('board-now-main')).toHaveAccessibleName('Next up: Write the CSV');
  await expect.soft(focus.getByTestId('board-now-main')).toContainText('Next up:');
  await expect(focus.getByText('Now', { exact: true })).toHaveCount(0);
  await focus.getByTestId('board-now-main').click();
  const card = page.locator('#board-area');
  await expect(card).toBeVisible();
  await expect.soft(card.getByRole('navigation', { name: 'Steps', exact: true })).toContainText('About this card');
  await expect.soft(page.getByRole('region', { name: 'Board', exact: true })).not.toContainText(forbidden, { useInnerText: true });
  await card.locator('header').getByRole('button', { name: /note/i }).click();
  const dialog = page.getByRole('dialog');
  const attachment = dialog.getByLabel('Attach to', { exact: true });
  await expect.soft(attachment).toHaveValue('checkpoint:export-reports');
  expect((await attachment.getByRole('option').allTextContents()).sort()).toEqual(['Export reports', 'Load reports', 'Plan']);
  await expect.soft(dialog).toHaveAccessibleDescription('A note on the Board: ideas, links or anything to remember.');
  await expect.soft(dialog.getByText('Lists, links and bold work', { exact: true })).toBeVisible();
  await expect.soft(dialog.locator('strong').filter({ hasText: /^bold$/ })).toBeVisible();
  await expect.soft(dialog.getByPlaceholder('Ideas, lists or links…', { exact: true })).toBeVisible();
  await expect.soft(dialog.getByText('Font', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Sans', exact: true })).toBeVisible();
  await expect(dialog).not.toContainText(forbidden, { useInnerText: true });
  await expect(dialog.getByRole('combobox', { name: forbidden })).toHaveCount(0);
});

async function openCliChat(page: Page) {
  await page.route('**/api/terminals/bootstrap', route => route.fulfill({ json: { token: 'test-token', expiresAt: Date.now() + 300_000 } }));
  await page.route('**/api/terminals/demo/status', route => route.fulfill({ json: {
    available: true, sessions: [terminal], targets: [{ id: 'shell', name: 'Shell', available: true }],
  } }));
  await page.routeWebSocket('**/ws/terminal', socket => {
    socket.onMessage(message => {
      if (JSON.parse(String(message)).type !== 'attach') return;
      socket.send(JSON.stringify({ type: 'ready', terminal, truncated: false }));
      socket.send(JSON.stringify({ type: 'replayed' }));
    });
  });
  await page.goto('/#/workspaces/demo/sessions');
  await page.getByRole('button', { name: 'Open CLI Chat', exact: true }).click();
}

const awaitingTick = [
  checkpoint('Load reports', { steps: [step('Read rows', true)] }),
  checkpoint('Export reports', { steps: [step('Write the CSV'), step('Send the file')] }),
];
const emptyFirst = [
  checkpoint('Done one', { done: true, steps: [step('Old', true)] }),
  checkpoint('Plan the import'),
  checkpoint('Export reports', { steps: [step('Write the CSV')] }),
];

for (const { state, checkpoints, message, title } of [
  { state: 'awaitingTick', checkpoints: awaitingTick, message: 'Next up: finish Load reports · its steps are done', title: 'Load reports' },
  { state: 'emptyFirst', checkpoints: emptyFirst, message: 'Next up: Plan the import · no steps yet', title: 'Plan the import' },
  { state: 'noPlan', checkpoints: [], message: 'No plan yet', title: null },
]) {
  test(`agrees on what is waiting in ${state} across Home, Board and chat`, async ({ page }) => {
    await page.route('**/api/workspace/demo/plan', route => route.fulfill({ json: planFile({ checkpoints, now: null }) }));
    if (state === 'awaitingTick') {
      await routeCards(page, boardFile({ cards: [boardNote(1, { area: 'checkpoint:load-reports', step: null, title: 'Check the source data' })] }));
    }
    await page.goto('/#/overview');
    const home = page.getByRole('region', { name: 'Workspaces', exact: true });
    await expect.soft(home.getByText(message, { exact: true })).toBeVisible();

    await openCliChat(page);
    const strip = page.getByRole('region', { name: 'Where are we', exact: true });
    await expect.soft(strip.getByText(message, { exact: true })).toBeVisible();

    await page.goto('/#/workspaces/demo/board');
    const focus = page.getByTestId('board-now-line');
    const next = focus.getByTestId('board-now-main');
    await expect(focus.getByText('No open steps', { exact: true })).toHaveCount(0);
    await expect(focus.getByText('No step started yet', { exact: true })).toHaveCount(0);
    if (title) {
      const hero = page.locator('#board-overview .react-flow__node-area');
      if (state === 'awaitingTick') await expect.soft(hero.getByText(/^1 note\b/)).toBeVisible();
      await expect.soft(hero.getByRole('button', { name: new RegExp(`^${title},`) })).toBeVisible();
      await expect.soft(next).toHaveAccessibleName(message);
      await expect.soft(next).toContainText(message);
      await next.click();
      await expect(page.locator('#board-area').getByRole('heading', { name: title, exact: true })).toBeVisible();
    } else {
      await expect(focus.getByText(message, { exact: true })).toBeVisible();
      await expect(next).toHaveCount(0);
    }
  });
}

test('spells out singular and plural step counts on small checkpoint cards', async ({ page }) => {
  await page.route('**/api/workspace/demo/plan', route => route.fulfill({ json: planFile({
    checkpoints: [...awaitingTick, checkpoint('Publish reports', { steps: [step('Upload'), step('Verify')] })],
    now: { key: 'upload', by: 'claude', at: new Date().toISOString() },
  }) }));
  await page.goto('/#/workspaces/demo/board');
  const overview = page.locator('#board-overview');
  for (const [title, count] of [['Load reports', '1 of 1 step'], ['Export reports', '0 of 2 steps']]) {
    const card = overview.locator('.react-flow__node').filter({ has: page.getByRole('button', { name: new RegExp(`^${title},`) }) });
    await expect.soft(card.getByText(count, { exact: true })).toBeVisible();
  }
});

test('uses Checkpoints in the status popover', async ({ page }) => {
  await openCliChat(page);
  const strip = page.getByRole('region', { name: 'Where are we', exact: true });
  const toggle = strip.getByRole('button', { expanded: false });
  await expect.soft(toggle).toHaveAttribute('title', /1 of 2 checkpoints done/);
  await expect(toggle.locator('.state-chip')).toHaveCSS('font-size', '12px');
  await toggle.click();
  const details = page.getByRole('region', { name: 'Progress details' });
  await expect(details.getByRole('heading', { name: 'Checkpoints', exact: true })).toBeVisible();
  await expect(details).not.toContainText(forbidden, { useInnerText: true });
});

test('shows one checkpoint progress phrase on Home and the sidebar', async ({ page }) => {
  await page.route('**/api/workspace/demo/plan', route => route.fulfill({ json: { ...plan, steps: [step('Check the plan', true)] } }));
  await page.goto('/#/overview');
  const card = page.getByRole('region', { name: 'Workspaces', exact: true }).getByRole('article');
  await expect(card.getByText('1 of 2 checkpoints done', { exact: true })).toHaveCount(1);
  await expect(card.getByText('2 of 3 steps done', { exact: true })).toBeVisible();
  const bar = card.getByRole('progressbar');
  await expect.soft(bar).toHaveAccessibleName('Checkpoint progress');
  await expect.soft(bar).toHaveAttribute('aria-valuenow', '1');
  await expect.soft(bar).toHaveAttribute('aria-valuemax', '2');
  expect.soft(await bar.locator('span').evaluate(fill => fill.style.width)).toBe('50%');
  await expect(card.getByRole('progressbar', { name: 'Step progress' })).toHaveCount(0);
  await expect(card).not.toContainText(/1 checkpoint done/);
  await openAllWork(page);
  const recent = page.getByRole('region', { name: 'Workspace list' }).getByRole('link').filter({ hasText: workspace.name });
  await expect(recent).toContainText('1 of 2 checkpoints done');
});

for (const [state, headline] of [
  ['idle', 'Chat open'], ['working', 'Claude working'], ['closing', 'Session closing'],
]) {
  test(`puts the checkpoint count beside the Home bar while a CLI session is ${state}`, async ({ page }) => {
    const now = new Date();
    await page.clock.setFixedTime(now);
    const startedAt = new Date(now.getTime() - 60_000).toISOString();
    await page.route('**/api/terminals/running', route => route.fulfill({ json: { sessions: [
      { ...terminal, target: 'claude', label: 'Claude', attached: state !== 'closing', startedAt,
        lastOutputAt: state === 'working' ? now.toISOString() : startedAt },
    ] } }));
    await page.route('**/api/workspace/demo/plan', route => route.fulfill({ json: { ...plan, steps: [step('Check the plan', true)] } }));
    await page.goto('/#/overview');
    const card = page.getByRole('region', { name: 'Workspaces', exact: true }).getByRole('article');
    await expect.soft(card.getByText(headline, { exact: true })).toBeVisible();
    const bar = card.getByRole('progressbar', { name: 'Checkpoint progress' });
    await expect.soft(bar.locator('xpath=preceding-sibling::*[1]')).toHaveText('1 of 2 checkpoints done', { useInnerText: true });
    await expect.soft(card.getByText('1 of 2 checkpoints done', { exact: true })).toBeVisible();
    await expect(bar).toHaveAttribute('aria-valuenow', '1');
    await expect(bar).toHaveAttribute('aria-valuemax', '2');
    await expect(card.getByText('2 of 3 steps done', { exact: true })).toBeVisible();
  });
}

test('counts loose steps in the Home headline, bar and workspace header', async ({ page }) => {
  await page.route('**/api/workspace/demo/plan', route => route.fulfill({ json: planFile({
    steps: [step('Read rows', true), step('Write the CSV', true), step('Send the file', true)],
  }) }));
  await page.goto('/#/overview');
  const card = page.getByRole('region', { name: 'Workspaces', exact: true }).getByRole('article');
  await expect(card.getByText('3 of 3 steps', { exact: true })).toHaveCount(1);
  const bar = card.getByRole('progressbar', { name: 'Step progress' });
  await expect(bar).toHaveAttribute('aria-valuenow', '3');
  await expect(bar).toHaveAttribute('aria-valuemax', '3');

  await page.goto('/#/workspaces/demo/documents');
  await expect(page.getByRole('group', { name: 'Task status' })).toHaveText('3 of 3 steps');
});

const planRoute = '**/api/workspace/demo/plan';
const boardPath = '/#/workspaces/demo/board';
const nextExport = planFile({ checkpoints: [
  checkpoint('Load reports', { done: true, steps: [step('Read the rows', true)] }),
  checkpoint('Export reports', { steps: [step('Write the CSV', true), step('Send the file to the bucket')] }),
], now: null });

async function openSplitBoard(page: Page) {
  await openCliChat(page);
  await expect(page.getByRole('region', { name: 'CLI Chat', exact: true }).getByTestId('terminal-state')).toHaveText('Running');
  await page.goto(boardPath);
  await boardWithChat(page);
}

test('separates the checkpoint name from the step in the Board line', async ({ page }) => {
  await page.route(planRoute, route => route.fulfill({ json: nextExport }));
  await page.goto(boardPath);
  const main = page.getByTestId('board-now-main');
  await expect(main).toHaveAccessibleName('Next up: Send the file to the bucket');
  await expect(main).toHaveText('Next up: Send the file to the bucket · Export reports', { useInnerText: true });
});

test('never flashes No plan yet while a healthy plan is still loading', async ({ page }) => {
  await page.addInitScript(() => {
    const observer = new MutationObserver(() => {
      const surfaces = document.querySelectorAll('[data-testid="board-now-line"], [aria-label="Where are we"]');
      if ([...surfaces].some(surface => surface.textContent?.includes('No plan yet'))) {
        document.documentElement.dataset.emptyPlanFlash = 'true';
        observer.disconnect();
      }
    });
    observer.observe(document, { childList: true, characterData: true, subtree: true });
  });
  let releasePlan = () => {};
  const planReady = new Promise<void>(resolve => { releasePlan = resolve; });
  await page.route(planRoute, async route => {
    await planReady;
    await route.fulfill({ json: nextExport });
  });
  const line = page.getByTestId('board-now-line');
  const strip = page.getByRole('region', { name: 'Where are we', exact: true });
  try {
    // The plan is held back, so the Board stays settling with its corner buttons hidden: the chat comes back with Ctrl+`
    await openCliChat(page);
    await page.goto(boardPath);
    await expect(page.getByRole('region', { name: 'Board', exact: true })).toBeVisible();
    // The chat beside the Board needs the menu's room on this window
    const menu = page.getByRole('button', { name: 'Menu', exact: true });
    if (await menu.getAttribute('aria-expanded') === 'true') await menu.click();
    // The chat's corner button comes once the Board has settled its layout: decide only when one of the two is there
    const showChat = page.getByRole('button', { name: SHOW_CHAT, exact: true });
    await expect(showChat.or(page.getByRole('button', { name: HIDE_CHAT, exact: true }))).toBeVisible();
    if (await showChat.count()) await page.keyboard.press('Control+Backquote');
    await expect(page.getByRole('button', { name: HIDE_CHAT, exact: true })).toHaveCount(1);
    await expect(line).toBeVisible();
    await expect.soft(line).toContainText('Loading the plan…', { useInnerText: true });
    await expect.soft(strip).toContainText('Loading the plan…', { useInnerText: true });
    await expect.soft(line).not.toContainText('No plan yet');
    await expect.soft(strip).not.toContainText('No plan yet');
  } finally {
    releasePlan();
  }
  for (const surface of [line, strip]) await expect.soft(surface).toContainText('Next up: Send the file to the bucket');
  await expect(page.locator('html')).not.toHaveAttribute('data-empty-plan-flash', 'true');
});

test('keeps the plan error on the Board and chat through retries and the 30-second refetch', async ({ page }) => {
  test.setTimeout(75_000);
  let holdRefetch = false;
  let refetchStarted = false;
  let releaseRefetch = () => {};
  const refetchReady = new Promise<void>(resolve => { releaseRefetch = resolve; });
  const error = 'Could not read the plan';
  await page.route(planRoute, async route => {
    if (holdRefetch) {
      refetchStarted = true;
      await refetchReady;
    }
    await route.fulfill({ status: 500, json: { error: 'Could not load plan' } });
  });
  await page.route('**/api/workspace/demo/progress-facts', route => route.fulfill({ json: { facts: {
    workspaceId: 'demo', generatedAt: new Date().toISOString(),
    milestones: [{ id: 'a', title: 'Export reports', state: 'done', verified: true, reopenCount: 0, waitingOn: [] }],
    counts: { total: 1, done: 1, inProgress: 0, reopened: 0, blocked: 0, upcoming: 0 }, openQuestions: [],
    changes: { repos: [], files: 0, additions: 0, deletions: 0 }, verification: { status: 'never', freshness: 'unknown' }, unavailable: [],
  } } }));
  await openSplitBoard(page);
  const line = page.getByTestId('board-now-line');
  const strip = page.getByRole('region', { name: 'Where are we', exact: true });
  const toggle = strip.getByRole('button', { expanded: false });
  await expect(toggle).toHaveAttribute('title', /1 of 1 checkpoint done/);
  await expect.soft(line.getByText(error, { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect.soft(toggle.getByText(error, { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect.soft(toggle).not.toContainText(/Now ·|Next up:|All done/);

  // Let the first retry cycle finish, then hold the next request open to sample pending-after-error.
  await page.waitForTimeout(8_000);
  holdRefetch = true;
  try {
    await expect.poll(() => refetchStarted, { timeout: 34_000 }).toBe(true);
    await expect.soft(line.getByText(error, { exact: true })).toBeVisible({ timeout: 1_000 });
    await expect.soft(toggle.getByText(error, { exact: true })).toBeVisible({ timeout: 1_000 });
    await expect.soft(line).not.toContainText('No plan yet');
    await expect.soft(toggle).not.toContainText(/No plan yet|All done/);
  } finally {
    holdRefetch = false;
    releaseRefetch();
  }
  await expect(line.getByText(error, { exact: true })).toBeVisible();
  await expect(toggle.getByText(error, { exact: true })).toBeVisible();
});

test('explains Assignment and distinguishes Add spec from Save spec', async ({ page }) => {
  await page.goto('/#/workspaces/demo/board');
  const card = page.getByTestId('assignment-card');
  await expect.soft(card.getByTestId('assignment-card-main')).toHaveAttribute('title', /What the AI is asked to do/);
  await card.getByRole('button', { name: 'Add spec', exact: true }).click();
  const form = page.getByRole('form', { name: 'Add spec' });
  await expect(form.getByRole('button', { name: 'Save spec', exact: true })).toBeVisible();
  await expect(form.getByRole('button', { name: 'Add spec', exact: true })).toHaveCount(0);
});

test('names the Plan and points to the Board for editing', async ({ page }) => {
  const readOnlyReason = 'Managed on the Board database — edit steps on the Board.';
  await page.route('**/api/workspace/demo/documents/catalog', route => route.fulfill({ json: {
    items: [{ path: 'PLAN.md', kind: 'markdown', editable: false, readOnlyReason }], recent: ['PLAN.md'],
  } }));
  await page.route('**/api/workspace/demo/documents/preview?*', route => route.fulfill({ json: {
    name: 'PLAN.md', kind: 'markdown', content: '# Export reports', editable: false, readOnlyReason,
  } }));
  await page.goto('/#/workspaces/demo/documents');
  await page.getByRole('button', { name: /^For the AI/ }).click();
  await page.locator('button[data-doc-path="PLAN.md"]').click();
  const reader = page.locator('[data-documents-reader]');
  await expect(reader.getByRole('heading', { name: 'Plan', exact: true })).toBeVisible();
  await expect(reader.getByTestId('reader-readonly-reason')).toHaveText('Edit the plan on the Board');
});

const allDoneLoose = planFile({
  checkpoints: [
    checkpoint('Load reports', { done: true, steps: [step('Read rows', true)] }),
    checkpoint('Export', { done: true, steps: [step('CSV', true)] }),
  ],
  steps: [step('Tidy', true)],
  now: null,
});

test('names completed checkpoints in the header and the folded Board group in allDoneLoose at 1440', async ({ page }) => {
  await page.route('**/api/workspace/demo/plan', route => route.fulfill({ json: allDoneLoose }));
  await page.goto('/#/workspaces/demo/documents');
  const status = page.getByRole('group', { name: 'Task status' });
  await expect(status).toHaveText('2 of 2 checkpoints done');
  await status.getByRole('link', { name: '2 of 2 checkpoints done', exact: true }).click();
  const fold = page.getByRole('button', { name: '2 checkpoints done · plan done', exact: true });
  await expect(fold).toBeVisible();
  await fold.click();
  const overview = page.locator('#board-overview');
  await expect(overview.getByRole('button', { name: /^Load reports,/ })).toBeVisible();
  await expect(overview.getByRole('button', { name: /^Export,/ })).toBeVisible();
  await expect(overview.getByRole('button', { name: /^Plan,/ })).toBeVisible();
});

test('counts completed cards in the folded Board group in allDoneLoose at 420', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.route('**/api/workspace/demo/plan', route => route.fulfill({ json: allDoneLoose }));
  await page.goto('/#/workspaces/demo/board');
  await expect(page.getByTestId('board-now-line').getByText('All done', { exact: true })).toBeVisible();
  const fold = page.getByRole('button', { name: '2 checkpoints done · plan done', exact: true });
  await expect(fold).toBeVisible();
  await fold.click();
  const overview = page.locator('#board-overview');
  await expect(overview.getByRole('button', { name: /^Load reports,/ })).toBeVisible();
  await expect(overview.getByRole('button', { name: /^Export,/ })).toBeVisible();
  await expect(overview.getByRole('button', { name: /^Plan,/ })).toBeVisible();
});

test('keeps the checkpoint fold readable and the Board within the viewport in light and dark', async ({ page }) => {
  test.setTimeout(60_000);
  await page.route('**/api/workspace/demo/plan', route => route.fulfill({ json: planFile({
    checkpoints: [
      checkpoint('Load reports', { done: true }),
      checkpoint('Export reports', { done: true }),
    ],
  }) }));
  await page.goto('/#/workspaces/demo/board');
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    for (const [width, height, split] of [[1440, 900, false], [1280, 800, true], [1100, 700, true], [420, 700, false]] as const) {
      await page.setViewportSize({ width, height });
      await page.evaluate(split => {
        localStorage.setItem('contextspace_chat_layout_v1', JSON.stringify({ hidden: !split, percent: 50 }));
      }, split);
      await page.reload();
      await boardIn(page, split ? 'split' : 'board');
      if (colorScheme === 'dark') await expect(page.locator('html')).toHaveClass(/\bdark\b/);
      else await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);
      const fold = page.getByRole('button', { name: '2 checkpoints done', exact: true });
      await expect(fold).toBeVisible();
      const bounds = await fold.evaluate(el => {
        const rect = el.getBoundingClientRect();
        const text = el.querySelector('span')!;
        return {
          left: rect.left, right: rect.right, width: rect.width, height: rect.height,
          px: parseFloat(getComputedStyle(text).fontSize) * rect.width / (el as HTMLElement).offsetWidth,
          viewport: document.documentElement.clientWidth, pageWidth: document.documentElement.scrollWidth,
          textWidth: text.clientWidth, textScrollWidth: text.scrollWidth,
        };
      });
      const size = `${width} × ${height} ${colorScheme}`;
      expect(bounds.px, size).toBeGreaterThanOrEqual(11.95);
      expect(Math.min(bounds.width, bounds.height), size).toBeGreaterThanOrEqual(24);
      expect(bounds.left, size).toBeGreaterThanOrEqual(-1);
      expect(bounds.right, size).toBeLessThanOrEqual(bounds.viewport + 1);
      expect(bounds.pageWidth, size).toBeLessThanOrEqual(bounds.viewport + 1);
      expect(bounds.textScrollWidth, size).toBeLessThanOrEqual(bounds.textWidth + 1);
    }
  }
});
