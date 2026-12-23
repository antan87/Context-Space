import { test, expect } from './fixtures';
import { checkpoint, planFile, step } from './planData';

const nowIso = '2026-12-06T10:30:00.000Z';
const twoDaysAgoIso = '2026-12-04T10:30:00.000Z';

const fourWorkspaces = [
  {
    id: 'maybe-tide-alerts-by-sms',
    branchName: 'maybe-tide-alerts-by-sms',
    name: 'Maybe tide alerts by SMS',
    description: 'Maybe tide alerts by SMS? Help me think through whether it is worth doing and identify which repositories it might touch.',
    repos: ['/dev/tidepool-api'],
    assistants: ['claude'],
    workspacePath: '/ws/maybe-tide-alerts-by-sms',
    createdAt: '2026-12-04T10:30:00.000Z',
  },
  {
    id: 'feat/invoice-currency',
    branchName: 'feat/invoice-currency',
    description: 'Invoices support a currency (EUR default; EUR/USD/SEK) end to end',
    repos: ['/dev/invoice-api', '/dev/invoice-sdk'],
    assistants: ['claude'],
    workspacePath: '/ws/feat-invoice-currency',
    createdAt: '2026-12-04T09:30:00.000Z',
  },
  {
    id: 'pantry-expires-rule',
    branchName: 'pantry-expires-rule',
    description: 'Add optional expires ISO date rule to pantry-rules and enforce all rules in pantry-api.',
    repos: ['/dev/pantry-rules', '/dev/pantry-api'],
    assistants: ['claude'],
    workspacePath: '/ws/pantry-expires-rule',
    createdAt: '2026-12-04T08:30:00.000Z',
  },
  {
    id: 'tidepool-station-trend',
    branchName: 'tidepool-station-trend',
    description: 'Add station trends to GET /stations and show level arrows in the web client.',
    repos: ['/dev/tidepool-api', '/dev/tidepool-web'],
    assistants: ['claude'],
    workspacePath: '/ws/tidepool-station-trend',
    createdAt: '2026-12-04T07:30:00.000Z',
  },
];

const statusFor = (branchName: string, changedFiles: number) => ({
  id: branchName,
  branchName,
  changedFiles,
  dirtyRepos: changedFiles > 0 ? 1 : 0,
  runningServices: 0,
  syncStatus: 'up-to-date',
  pendingValidation: false,
});

test.describe('Home lists each workspace once', () => {
  test.use({
    workspacesData: [fourWorkspaces, { scope: 'test' }],
    workspacesStatusData: {
      'maybe-tide-alerts-by-sms': statusFor('maybe-tide-alerts-by-sms', 3),
      'feat/invoice-currency': statusFor('feat/invoice-currency', 6),
      'pantry-expires-rule': statusFor('pantry-expires-rule', 4),
      'tidepool-station-trend': statusFor('tidepool-station-trend', 0),
    },
  });

  test('renders 4 equal-width cards in a 2x2 grid with no duplicate Changes to review section, no raw slug, and direct non-nested Review links', async ({ page }) => {
    await page.clock.setFixedTime(new Date(nowIso));
    await page.route('**/api/workspace/*/plan', async (route) => {
      const id = decodeURIComponent(new URL(route.request().url()).pathname.split('/')[3]!);
      if (id === 'maybe-tide-alerts-by-sms') return route.fulfill({ json: planFile() });
      if (id === 'feat/invoice-currency') {
        return route.fulfill({
          json: planFile({
            checkpoints: [
              checkpoint('Currency in API', { done: true, steps: [step('Validate currency', true), step('Return currency', true)] }),
              checkpoint('Currency in SDK', { done: true, steps: [step('Pass currency', true), step('Test SDK', true)] }),
            ],
          }),
        });
      }
      if (id === 'pantry-expires-rule') {
        return route.fulfill({
          json: planFile({
            checkpoints: [
              checkpoint('Rules engine', { done: true, steps: [step('Parse ISO dates', true)] }),
              checkpoint('API enforcement', { done: false, steps: [step('Validate request', true), step('Reject past dates')] }),
            ],
          }),
        });
      }
      return route.fulfill({
        json: planFile({
          checkpoints: [
            checkpoint('Station trends', { done: true, steps: [step('Add API field', true), step('Show arrows', true)] }),
          ],
        }),
      });
    });
    await page.route('**/api/needs-you?*', (route) => route.fulfill({
      json: {
        workspaces: [{
          workspaceId: 'tidepool-station-trend',
          questions: [],
          proposals: [],
          failedChecks: [],
          closedByAi: [{ id: 'M1', title: 'Station trends in API and web client', action: 'done', by: 'claude', at: twoDaysAgoIso }],
        }],
      },
    }));

    for (const [width, height] of [[1440, 900], [1100, 700]] as const) {
      await page.setViewportSize({ width, height });
      await page.goto('/#/overview');

      const region = page.getByRole('region', { name: 'Workspaces', exact: true });
      const cards = region.getByRole('article');
      await expect(cards).toHaveCount(4);

      // Balanced 2x2 grid: all 4 cards have the exact same width, 2 columns, 2 rows.
      const boxes = await Promise.all([0, 1, 2, 3].map((i) => cards.nth(i).boundingBox()));
      for (const box of boxes) expect(box).not.toBeNull();
      const widths = boxes.map((b) => Math.round(b!.width));
      expect(Math.max(...widths) - Math.min(...widths), `equal card widths at ${width}x${height}`).toBeLessThanOrEqual(2);
      const uniqueXs = new Set(boxes.map((b) => Math.round(b!.x)));
      const uniqueYs = new Set(boxes.map((b) => Math.round(b!.y)));
      expect(uniqueXs.size, `2 columns at ${width}x${height}`).toBe(2);
      expect(uniqueYs.size, `2 rows at ${width}x${height}`).toBe(2);

      // No duplicate standalone Changes to review section.
      await expect(page.getByRole('region', { name: 'Changes to review' })).toHaveCount(0);
      await expect(page.getByRole('main').getByText('Review diffs')).toHaveCount(0);

      // No Questions block: Finished lately sits right below the Workspaces grid.
      await expect(page.getByRole('region', { name: 'Questions for you', exact: true })).toHaveCount(0);
      const finished = page.getByRole('region', { name: 'Finished lately', exact: true });
      const [gridBox, fBox] = await Promise.all([region.boundingBox(), finished.boundingBox()]);
      expect(fBox!.y).toBeGreaterThanOrEqual(gridBox!.y + gridBox!.height - 1);
    }

    // Check card content and honest progress semantics.
    const region = page.getByRole('region', { name: 'Workspaces', exact: true });
    const cards = region.getByRole('article');

    // Card 1: human title hides raw monospace slug, shows repo count + recency, No plan yet + 3 files to review.
    const smsCard = cards.nth(0);
    await expect(smsCard.getByRole('heading', { name: 'Maybe tide alerts by SMS', exact: true })).toBeVisible();
    await expect(smsCard).not.toContainText('maybe-tide-alerts-by-sms');
    await expect(smsCard).toContainText('1 repo');
    await expect(smsCard).toContainText('2 days ago');
    await expect(smsCard).toContainText('No plan yet');
    await expect(smsCard.getByRole('link', { name: /3 files to review/ })).toBeVisible();

    // Card 2: dirty completed plan -> Plan done + blue bar (never All done / green), drops redundant "4 of 4 steps".
    const invoiceCard = cards.nth(1);
    await expect(invoiceCard).toContainText('2 of 2 checkpoints done');
    await expect(invoiceCard).toContainText('Plan done');
    await expect(invoiceCard).not.toContainText('All done');
    await expect(invoiceCard).not.toContainText('4 of 4 steps');
    await expect(invoiceCard.getByRole('progressbar').locator('span')).toHaveClass(/bg-primary/);
    await expect(invoiceCard.getByRole('progressbar').locator('span')).not.toHaveClass(/bg-success/);
    await expect(invoiceCard.getByRole('link', { name: /6 files to review/ })).toBeVisible();

    // Card 3: in-progress -> shows secondary "2 of 3 steps done" + "Next up" + blue bar + 4 files to review.
    const pantryCard = cards.nth(2);
    await expect(pantryCard).toContainText('1 of 2 checkpoints done');
    await expect(pantryCard).toContainText('2 of 3 steps done');
    await expect(pantryCard).toContainText('Next up: Reject past dates');
    await expect(pantryCard.getByRole('progressbar').locator('span')).toHaveClass(/bg-primary/);
    await expect(pantryCard.getByRole('link', { name: /4 files to review/ })).toBeVisible();

    // Card 4: clean completed plan -> All done + green bar + Nothing to commit, drops redundant "2 of 2 steps".
    const trendCard = cards.nth(3);
    await expect(trendCard).toContainText('1 of 1 checkpoint done');
    await expect(trendCard).toContainText('All done');
    await expect(trendCard).not.toContainText('Plan done');
    await expect(trendCard).not.toContainText('2 of 2 steps');
    await expect(trendCard).toContainText('Nothing to commit');
    await expect(trendCard.getByRole('progressbar').locator('span')).toHaveClass(/bg-success/);

    // Zero nested links or buttons anywhere inside main.
    await expect(page.locator('main a a, main a button, main button a, main button button')).toHaveCount(0);

    // Clicking "6 files to review" opens Review directly for feat/invoice-currency.
    await invoiceCard.getByRole('link', { name: /6 files to review/ }).click();
    await expect(page.getByRole('region', { name: 'Review', exact: true })).toBeVisible();
    await expect(page).toHaveURL(/#\/workspaces\/feat%2Finvoice-currency\/board/);
  });

  test('lists no questions on Home: a card says only Waiting for you while an AI waits in the chat, and waiting looks different from working', async ({ page }) => {
    await page.clock.setFixedTime(new Date(nowIso));
    await page.addInitScript(() => localStorage.setItem('ctxspace_workspace_places_v1', JSON.stringify([
      { route: '/workspaces/feat%2Finvoice-currency/board', openedAt: Date.parse('2026-12-06T10:14:00.000Z') },
      { route: '/workspaces/pantry-expires-rule/board', openedAt: Date.parse('2026-12-06T09:50:00.000Z') },
    ])));
    await page.route('**/api/workspace/*/plan', (route) => {
      const id = decodeURIComponent(new URL(route.request().url()).pathname.split('/')[3]!);
      if (id === 'feat/invoice-currency') {
        return route.fulfill({
          json: planFile({
            checkpoints: [
              checkpoint('Currency in API', { done: true, steps: [step('Validate currency', true), step('Return currency', true)] }),
              checkpoint('Invoices can be voided', { done: false, steps: [step('Reject paid invoices'), step('Add void test')] }),
            ],
          }),
        });
      }
      if (id === 'pantry-expires-rule') {
        const current = step('Enforce ISO date format in pantry-api');
        return route.fulfill({
          json: planFile({
            checkpoints: [
              checkpoint('Rules engine', { done: true, steps: [step('Parse ISO dates', true), step('Validate min/max', true)] }),
              checkpoint('API enforcement', { done: false, steps: [current] }),
            ],
            now: { key: current.key, by: 'claude', at: nowIso },
          }),
        });
      }
      return route.fulfill({ json: planFile() });
    });
    await page.route('**/api/terminals/running', (route) => route.fulfill({
      json: {
        sessions: [{
          id: 'term-pantry',
          workspace: 'pantry-expires-rule',
          target: 'claude',
          state: 'running',
          attached: true,
          startedAt: '2026-12-06T10:00:00.000Z',
          lastOutputAt: nowIso,
        }],
      },
    }));
    await page.route('**/api/needs-you?*', (route) => route.fulfill({
      json: {
        workspaces: [{
          workspaceId: 'feat/invoice-currency',
          questions: [{
            id: 'Q1',
            title: 'Should voiding a paid invoice be allowed, or only open ones?',
            holdsUp: ['Invoices can be voided'],
            detail: 'Suggested answers: Only open invoices · Allow paid invoices too',
            askedBy: 'claude',
            at: '2026-12-06T10:24:00.000Z',
          }],
          chatQuestion: { message: 'Which currencies should we include?', timestamp: '2026-12-06T10:25:00.000Z', harness: 'claude' },
          proposals: [],
          failedChecks: [],
          closedByAi: [],
        }],
      },
    }));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#/overview');

    const grid = page.getByRole('region', { name: 'Workspaces', exact: true });
    // Owner, 18 Dec: no answer forms on Home; the question is answered in its workspace.
    await expect(page.getByRole('region', { name: 'Questions for you', exact: true })).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: /^Your answer to/ })).toHaveCount(0);

    // Waiting status (--state-needs) is visually distinct from Working status (--primary).
    // Owner, 19 Dec: no count and no question words either, only that an AI waits
    const waitingText = grid.getByText('Waiting for you', { exact: true });
    await expect(grid).not.toContainText('question');
    await expect(grid).not.toContainText('Which currencies');
    await expect(grid).not.toContainText('voiding a paid invoice');
    const workingText = grid.getByText('Claude working', { exact: true });
    await expect(waitingText).toBeVisible();
    await expect(workingText).toBeVisible();
    const [waitingColor, workingColor] = await Promise.all([
      waitingText.evaluate((el) => getComputedStyle(el).color),
      workingText.evaluate((el) => getComputedStyle(el).color),
    ]);
    expect(waitingColor).not.toBe(workingColor);

    // Working visited card shows "Open" (not "Continue").
    const pantryCard = grid.getByRole('article').filter({ hasText: 'pantry-expires-rule' });
    await expect(pantryCard).toContainText('Open');
    await expect(pantryCard).not.toContainText('Continue');
  });

  test('never shows All done or a green bar while status is still loading or errored', async ({ page }) => {
    await page.route('**/api/workspace/*/plan', (route) => route.fulfill({
      json: planFile({
        checkpoints: [checkpoint('Done', { done: true, steps: [step('Ship', true)] })],
      }),
    }));
    let releaseStatus!: () => void;
    const held = new Promise<void>((resolve) => { releaseStatus = resolve; });
    let failStatus = false;
    await page.route('**/api/workspaces/status?*', async (route) => {
      if (failStatus) return route.fulfill({ status: 500, json: { error: 'boom' } });
      await held;
      await route.fallback();
    });

    try {
      await page.goto('/#/overview');
      const card = page.getByRole('region', { name: 'Workspaces', exact: true }).getByRole('article').nth(3);
      await expect(card).toContainText('Checking files…');
      await expect(card).toContainText('Plan done');
      await expect(card).not.toContainText('All done');
      await expect(card.getByRole('progressbar').locator('span')).toHaveClass(/bg-primary/);
      await expect(card.getByRole('progressbar').locator('span')).not.toHaveClass(/bg-success/);

      releaseStatus();
      await expect(card).toContainText('Nothing to commit');
      await expect(card).toContainText('All done');
      await expect(card.getByRole('progressbar').locator('span')).toHaveClass(/bg-success/);
    } finally {
      releaseStatus();
    }

    failStatus = true;
    await page.reload();
    await expect(page.getByRole('alert')).toContainText('Could not check the workspaces for changes.', { timeout: 15_000 });
    const cardAfterError = page.getByRole('region', { name: 'Workspaces', exact: true }).getByRole('article').nth(3);
    await expect(cardAfterError).toContainText('Plan done');
    await expect(cardAfterError).not.toContainText('All done');
    await expect(cardAfterError.getByRole('progressbar').locator('span')).not.toHaveClass(/bg-success/);
  });

  test('never invents clean/All done when a workspace is missing from status or a background status refresh fails', async ({ page }) => {
    await page.clock.install();
    await page.route('**/api/workspace/*/plan', (route) => route.fulfill({
      json: planFile({
        checkpoints: [checkpoint('Done', { done: true, steps: [step('Ship', true)] })],
      }),
    }));
    let mode: 'missing' | 'clean' | 'fail' = 'missing';
    await page.route('**/api/workspaces/status?*', (route) => {
      if (mode === 'fail') return route.fulfill({ status: 500, json: { error: 'status refresh failed' } });
      const statuses = mode === 'missing'
        ? {
          'maybe-tide-alerts-by-sms': statusFor('maybe-tide-alerts-by-sms', 3),
          'feat/invoice-currency': statusFor('feat/invoice-currency', 6),
          'pantry-expires-rule': statusFor('pantry-expires-rule', 4),
          // tidepool-station-trend intentionally omitted from completed snapshot
        }
        : {
          'maybe-tide-alerts-by-sms': statusFor('maybe-tide-alerts-by-sms', 3),
          'feat/invoice-currency': statusFor('feat/invoice-currency', 6),
          'pantry-expires-rule': statusFor('pantry-expires-rule', 4),
          'tidepool-station-trend': statusFor('tidepool-station-trend', 0),
        };
      return route.fulfill({ json: { statuses, total: fourWorkspaces.length, nextOffset: null, snapshot: `s-${mode}` } });
    });

    await page.goto('/#/overview');
    const card = page.getByRole('region', { name: 'Workspaces', exact: true }).getByRole('article').nth(3);
    // Missing from completed snapshot: must NOT show Nothing to commit or green All done.
    await expect(card).toContainText('Plan done');
    await expect(card).not.toContainText('All done');
    await expect(card).not.toContainText('Nothing to commit');
    await expect(card.getByRole('progressbar').locator('span')).toHaveClass(/bg-primary/);
    await expect(card.getByRole('progressbar').locator('span')).not.toHaveClass(/bg-success/);

    // Next poll succeeds with explicit 0 changed files -> now green All done + Nothing to commit.
    mode = 'clean';
    await page.clock.fastForward(16_000);
    await expect(card).toContainText('Nothing to commit');
    await expect(card).toContainText('All done');
    await expect(card.getByRole('progressbar').locator('span')).toHaveClass(/bg-success/);

    // Subsequent background refresh fails (TanStack Query retains cached zero) -> must drop green All done & Nothing to commit.
    mode = 'fail';
    await page.clock.fastForward(16_000);
    await expect(page.getByRole('alert')).toContainText('Could not check the workspaces for changes.', { timeout: 15_000 });
    await expect(card).toContainText('Plan done');
    await expect(card).not.toContainText('All done');
    await expect(card).not.toContainText('Nothing to commit');
    await expect(card.getByRole('progressbar').locator('span')).toHaveClass(/bg-primary/);
    await expect(card.getByRole('progressbar').locator('span')).not.toHaveClass(/bg-success/);
  });

  test('withholds green All done while /api/needs-you is pending or errored', async ({ page }) => {
    await page.route('**/api/workspace/*/plan', (route) => route.fulfill({
      json: planFile({
        checkpoints: [checkpoint('Done', { done: true, steps: [step('Ship', true)] })],
      }),
    }));
    let releaseNeeds!: () => void;
    const held = new Promise<void>((resolve) => { releaseNeeds = resolve; });
    let failNeeds = false;
    await page.route('**/api/needs-you?*', async (route) => {
      if (failNeeds) return route.fulfill({ status: 500, json: { error: 'needs failed' } });
      await held;
      await route.fulfill({ json: { workspaces: [] } });
    });

    try {
      await page.goto('/#/overview');
      const card = page.getByRole('region', { name: 'Workspaces', exact: true }).getByRole('article').nth(3);
      await expect(card).toContainText('Nothing to commit');
      await expect(card).toContainText('Plan done');
      await expect(card).not.toContainText('All done');
      await expect(card.getByRole('progressbar').locator('span')).toHaveClass(/bg-primary/);
      await expect(card.getByRole('progressbar').locator('span')).not.toHaveClass(/bg-success/);

      releaseNeeds();
      await expect(card).toContainText('All done');
      await expect(card.getByRole('progressbar').locator('span')).toHaveClass(/bg-success/);
    } finally {
      releaseNeeds();
    }

    failNeeds = true;
    const failed = page.waitForResponse((response) => response.url().includes('/api/needs-you') && response.status() === 500);
    await page.reload();
    await failed;
    const cardAfterError = page.getByRole('region', { name: 'Workspaces', exact: true }).getByRole('article').nth(3);
    await expect(cardAfterError).toContainText('Nothing to commit');
    await expect(cardAfterError).toContainText('Plan done');
    await expect(cardAfterError).not.toContainText('All done');
    await expect(cardAfterError.getByRole('progressbar').locator('span')).toHaveClass(/bg-primary/);
    await expect(cardAfterError.getByRole('progressbar').locator('span')).not.toHaveClass(/bg-success/);
  });

  test('drops green All done when a background /api/needs-you refresh fails with cached empty data', async ({ page }) => {
    await page.clock.install();
    await page.route('**/api/workspace/*/plan', (route) => route.fulfill({
      json: planFile({
        checkpoints: [checkpoint('Done', { done: true, steps: [step('Ship', true)] })],
      }),
    }));
    let failNeeds = false;
    await page.route('**/api/needs-you?*', (route) => {
      if (failNeeds) return route.fulfill({ status: 500, json: { error: 'refresh failed' } });
      return route.fulfill({ json: { workspaces: [] } });
    });

    await page.goto('/#/overview');
    const card = page.getByRole('region', { name: 'Workspaces', exact: true }).getByRole('article').nth(3);
    await expect(card).toContainText('All done');
    await expect(card.getByRole('progressbar').locator('span')).toHaveClass(/bg-success/);

    failNeeds = true;
    const failed = page.waitForResponse((response) => response.url().includes('/api/needs-you') && response.status() === 500);
    await page.clock.fastForward(31_000);
    await failed;
    // The query tries three more times (1 s, 2 s, 4 s) before it counts as failed.
    for (let i = 0; i < 3; i += 1) {
      const retried = page.waitForResponse((response) => response.url().includes('/api/needs-you') && response.status() === 500);
      await page.clock.fastForward(5_000);
      await retried;
    }
    await expect(card).toContainText('Plan done');
    await expect(card).not.toContainText('All done');
    await expect(card.getByRole('progressbar').locator('span')).toHaveClass(/bg-primary/);
    await expect(card.getByRole('progressbar').locator('span')).not.toHaveClass(/bg-success/);
  });

  test('reaches a dirty card link and its files-to-review link purely by keyboard Tab', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#/overview');
    const grid = page.getByRole('region', { name: 'Workspaces', exact: true });
    const firstCard = grid.getByRole('article').first();
    const firstCardLink = firstCard.getByRole('link').first();
    const firstReviewLink = firstCard.getByRole('link', { name: /3 files to review/ });

    await page.getByRole('button', { name: 'New workspace' }).focus();
    await page.keyboard.press('Tab');
    await expect(firstCardLink).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(firstReviewLink).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('region', { name: 'Review', exact: true })).toBeVisible();
    await expect(page).toHaveURL(/#\/workspaces\/maybe-tide-alerts-by-sms\/board/);
  });
});

test.describe('Older unshown workspaces with changes (> 6 workspaces)', () => {
  const workspaces = Array.from({ length: 33 }, (_, index) => ({
    id: `feature-${index}`,
    branchName: `feature-${index}`,
    description: `Workspace ${index}`,
    repos: ['/dev/api'],
    assistants: [],
    workspacePath: `/ws/feature-${index}`,
    createdAt: new Date(Date.UTC(2026, 5, 33 - index)).toISOString(),
  }));

  test.use({
    workspacesData: [workspaces, { scope: 'test' }],
    workspacesStatusData: Object.fromEntries(workspaces.map((ws, index) => [
      ws.branchName,
      statusFor(ws.branchName, index === 0 ? 4 : index === 32 ? 7 : 0),
    ])),
  });

  test('lists only unshown older dirty workspaces below the grid without duplicating shown dirty cards', async ({ page }) => {
    let releaseSecondPage = () => {};
    const secondPageHeld = new Promise<void>((resolve) => { releaseSecondPage = resolve; });
    await page.route('**/api/workspaces/status?*', async (route) => {
      if (new URL(route.request().url()).searchParams.get('offset') === '24') await secondPageHeld;
      await route.fallback();
    });

    await page.goto('/#/overview');
    const grid = page.getByRole('region', { name: 'Workspaces', exact: true });
    await expect(grid.getByRole('article')).toHaveCount(6);
    await expect(grid.getByRole('article').first().getByRole('link', { name: /4 files to review/ })).toBeVisible();
    // The cards have a status of their own while their plan loads
    await expect(page.getByRole('status').filter({ hasText: 'Checking 24 of 33 workspaces' })).toBeVisible();

    releaseSecondPage();
    const older = page.getByRole('region', { name: /Older workspace.*with files to review/i });
    await expect(older).toBeVisible();
    await expect(older).toContainText('feature-32');
    await expect(older).toContainText('7 files to review');
    // Shown card feature-0 must NOT be duplicated in the older strip.
    await expect(older).not.toContainText('feature-0');

    await older.getByRole('link', { name: /feature-32/ }).click();
    await expect(page.getByRole('region', { name: 'Review', exact: true })).toBeVisible();
    await expect(page).toHaveURL(/#\/workspaces\/feature-32\/board/);
  });
});

test.describe('Home with more workspaces than cards', () => {
  const eight = Array.from({ length: 8 }, (_, index) => ({
    id: `ws-${index + 1}`,
    branchName: `ws-${index + 1}`,
    description: `Workspace number ${index + 1}`,
    repos: ['/dev/app'],
    assistants: ['claude'],
    workspacePath: `/ws/ws-${index + 1}`,
    createdAt: `2026-12-0${9 - index}T09:00:00.000Z`,
  }));
  test.use({
    workspacesData: [eight, { scope: 'test' }],
    workspacesStatusData: Object.fromEntries(eight.map(({ branchName }) => [branchName, statusFor(branchName, branchName === 'ws-8' ? 3 : branchName === 'ws-7' ? 1 : 0)])),
  });

  test('lists no questions for a workspace too old for a card; one with files to review is still listed', async ({ page }) => {
    const question = (id: string) => ({ id, title: `Question ${id}?`, holdsUp: ['Ship it'], at: '2026-12-06T10:24:00.000Z' });
    await page.route('**/api/needs-you?*', (route) => route.fulfill({
      json: { workspaces: [{ workspaceId: 'ws-8', questions: [question('Q1'), question('Q2')], proposals: [], failedChecks: [], closedByAi: [] }] },
    }));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#/overview');
    await expect(page.getByRole('region', { name: 'Workspaces', exact: true }).getByRole('article')).toHaveCount(6);
    const files = page.getByRole('region', { name: '2 older workspaces with files to review', exact: true });
    await expect(files.getByRole('link')).toHaveCount(2);
    await expect(files.getByRole('link').filter({ hasText: 'ws-8' })).toHaveText('ws-8·3 files to review');
    await expect(files.getByRole('link').filter({ hasText: 'ws-7' })).toHaveText('ws-7·1 file to review');
    await expect(page.getByRole('main')).not.toContainText('question');
    if (process.env.LOOK_DIR) await page.screenshot({ path: `${process.env.LOOK_DIR}/home-older-files.png`, fullPage: true });
  });
});
