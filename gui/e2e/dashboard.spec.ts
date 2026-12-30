import { closeAllWork, openAllWork, openPlace, openWorkspaceMenu, placeLink } from './workspaceMenu.js';
import { test, expect } from './fixtures';
import { checkpoint, planFile, step } from './planData';

const feature = {
  id: 'feature-x',
  branchName: 'feature-x',
  description: 'Test feature workspace',
  repos: ['C:/dev/api-gateway'],
  assistants: [],
  workspacePath: 'C:/ws/feature-x',
  createdAt: '2026-06-01T00:00:00.000Z',
};


test.describe('Overview workspace cards', () => {
  const title = 'A workspace for monitoring incoming reconciliation adjustments ' + 'CrossCurrencyReporting'.repeat(7);
  // Keep older rows below the fold even when the sidebar cards have no in-flow actions.
  const items = Array.from({ length: 12 }, (_, i) => ({
    ...feature, id: `work-${i}`, branchName: `work-${i}`, name: i === 1 ? title : `Workspace ${i}`,
    description: i === 0 ? 'Track invoice exports\nThis second line is not the goal.' : 'Prepare a useful overview',
    createdAt: new Date(Date.UTC(2026, 5, i < 8 ? i + 1 : 8 - i)).toISOString(),
  }));
  test.use({ workspacesData: [items, { scope: 'test' }] });

  test('ov1: opens with recent workspaces, fills to six, and links to the remembered place', async ({ page }) => {
    await page.clock.setFixedTime(new Date(2026, 11, 4, 17, 51));
    await page.addInitScript(() => localStorage.setItem('ctxspace_time_format_v1', JSON.stringify({ clock: '24', date: 'iso' })));
    await page.addInitScript(() => localStorage.setItem('ctxspace_workspace_places_v1', JSON.stringify([
      { route: '/workspaces/missing/board', openedAt: Date.now() },
      { route: '/workspaces/work-0/board?area=billing', areaName: 'Billing', openedAt: Date.now() - 3_600_000 },
      { route: '/workspaces/work-1/documents', openedAt: Date.now() - 86_400_000 },
    ])));
    const planRequests: string[] = [];
    await page.route('**/api/workspace/*/plan', async (route) => {
      const id = new URL(route.request().url()).pathname.split('/')[3]!;
      planRequests.push(id);
      const current = step('Check the exported rows');
      const plan = id === 'work-0' ? planFile({
        checkpoints: [checkpoint('Billing', { done: true, steps: [step('Write the exporter', true)] }), checkpoint('Design', { done: true })],
        steps: [step('Publish the export'), current],
        now: { key: current.key, by: 'codex', at: new Date().toISOString() },
      }) : planFile();
      await route.fulfill({ json: plan });
    });
    await page.route('**/api/needs-you?*', (route) => route.fulfill({ json: { workspaces: [{
      workspaceId: 'work-0',
      questions: [{ id: 'Q', title: 'Export refunds?', holdsUp: ['Billing'], at: new Date().toISOString() }],
      proposals: [], failedChecks: [], closedByAi: [],
    }] } }));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#/overview');
    await expect(page.getByRole('heading', { name: 'Good afternoon', exact: true })).toBeVisible();
    await expect(page.getByText('Your workspaces, most recent first.')).toBeVisible();
    const cards = page.getByRole('region', { name: 'Workspaces', exact: true });
    const finished = page.getByRole('region', { name: 'Finished lately', exact: true });
    await expect(page.getByRole('region', { name: 'Changes to review' })).toHaveCount(0);
    // Owner, 18 Dec: Home lists no questions to answer; the card says how many wait.
    await expect(page.getByRole('region', { name: 'Questions for you', exact: true })).toHaveCount(0);
    await expect(cards.getByRole('heading')).toHaveText(['Workspace 0', title, 'Workspace 7', 'Workspace 6', 'Workspace 5', 'Workspace 4']);
    // The full sidebar and Home share plan data. StrictMode can cancel and restart the first read.
    await expect.poll(() => planRequests.includes('work-0')).toBe(true);
    expect(new Set(planRequests).size).toBeLessThan(items.length);
    const first = cards.getByRole('article').first();
    const firstLink = first.getByRole('link').first();
    // Home lists no questions (owner, 19 Dec): a plan question with no AI asking in a chat leaves the card quiet
    await expect.soft(firstLink).toHaveAccessibleName('Workspace 0, 2 of 2 checkpoints done, 1 of 3 steps done');
    const bar = first.getByRole('progressbar');
    await expect.soft(bar.locator('xpath=preceding-sibling::*[1]')).toHaveText('2 of 2 checkpoints done', { useInnerText: true });
    await expect(first.getByText('2 of 2 checkpoints done', { exact: true })).toBeVisible();
    await expect.soft(bar).toHaveAttribute('aria-valuenow', '2');
    await expect(bar).toHaveAttribute('aria-valuemax', '2');
    await expect(first).toContainText('Now: Check the exported rows');
    await expect(first).toContainText('Last opened 16:51');
    await expect(first).toContainText('Track invoice exports');
    await expect(first).not.toContainText('This second line');
    await expect(first).toContainText('Back to: Board · Billing');
    await expect(first).not.toContainText('Waiting for you');
    await expect(first).not.toContainText('question');
    await expect(cards.getByRole('article').nth(1)).toContainText('Last opened yesterday');
    await expect(firstLink).toHaveAttribute('href', '#/workspaces/work-0/board?area=billing');
    // All work, the full list, still counts the plan question that holds up work
    await openAllWork(page);
    const recentRows = page.getByRole('region', { name: 'Workspace list' }).getByRole('link');
    await expect(recentRows.filter({ hasText: 'Workspace 0' })).toContainText('Waiting for you · 1 question');
    await expect(recentRows.filter({ hasText: title })).not.toContainText('question');
    await closeAllWork(page);
    const [cardBox, firstBox, otherBox, finishedBox] = await Promise.all([
      cards.boundingBox(), first.boundingBox(), cards.getByRole('article').nth(1).boundingBox(), finished.boundingBox(),
    ]);
    // Finished lately sits full-width below the grid.
    expect(finishedBox!.y).toBeGreaterThanOrEqual(cardBox!.y + cardBox!.height - 1);
    expect(Math.abs(firstBox!.width - otherBox!.width)).toBeLessThanOrEqual(2);
    await page.getByRole('button', { name: 'New workspace' }).focus();
    // Tab reaches the workspace cards in order.
    let reachedFirstCard = false;
    for (let stepCount = 0; stepCount < 8; stepCount += 1) {
      await page.keyboard.press('Tab');
      if (await firstLink.evaluate((el) => document.activeElement === el)) {
        reachedFirstCard = true;
        break;
      }
    }
    expect(reachedFirstCard).toBe(true);
    await expect(firstLink).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(cards.getByRole('article').nth(1).getByRole('link').first()).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/#\/workspaces\/work-0\/board(?:\?area=billing)?$/);
  });

  test('only reads All work plans when cards first come into view on pages outside Home', async ({ page }) => {
    await page.clock.install();
    const reads: string[] = [];
    await page.route('**/api/workspace/*/plan', route => {
      reads.push(new URL(route.request().url()).pathname.split('/')[3]!);
      return route.fulfill({ json: planFile({ steps: [step('Read once')] }) });
    });
    await page.setViewportSize({ width: 420, height: 600 });
    await page.goto('/#/guide');
    await openAllWork(page);
    const rows = page.getByRole('region', { name: 'Workspace list' }).getByRole('link');
    await expect(rows).toHaveCount(items.length);
    await expect(rows.first().getByText('0 of 1 step', { exact: true })).toBeVisible();
    const last = rows.last();
    const id = await last.getAttribute('data-sidebar-workspace');
    expect(reads).not.toContain(id);
    await last.scrollIntoViewIfNeeded();
    await expect(last.getByText('0 of 1 step', { exact: true })).toBeVisible();
    expect(reads).toContain(id);

    const cadenceProbe = reads.filter(read => read === id).length;
    await page.clock.runFor(31_000);
    expect(reads.filter(read => read === id)).toHaveLength(cadenceProbe);
  });

  test('ov1: a long workspace name truncates with its full title and without horizontal scrolling', async ({ page }) => {
    await page.goto('/#/overview');
    const cards = page.getByRole('region', { name: 'Workspaces', exact: true });
    // Test a regular-width card, away from the latest workspace’s wider card.
    await page.evaluate(() => localStorage.setItem('ctxspace_workspace_places_v1', JSON.stringify([
      { route: '/workspaces/work-0/board', openedAt: Date.now() },
      { route: '/workspaces/work-1/board', openedAt: Date.now() - 1000 },
    ])));
    await page.reload();
    for (const [width, height] of [[1440, 900], [1280, 800], [1100, 700], [390, 844]]) {
      await page.setViewportSize({ width, height });
      const name = cards.getByRole('heading', { name: title, exact: true });
      await expect(name).toBeVisible();
      await expect(name).toHaveAttribute('title', title);
      // The sidebar and the cards take their new width a moment after the window has it
      await expect.poll(() => name.evaluate((el) => ({
        truncated: el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === 'ellipsis',
        pageFits: document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      }))).toEqual({ truncated: true, pageFits: true });
      if (width === 1100) {
        const items = await cards.getByRole('article').all();
        const boxes = await Promise.all(items.map((item) => item.boundingBox()));
        expect(new Set(boxes.map((box) => box!.x)).size).toBeLessThanOrEqual(3);
      }
    }
  });

  test('ov1: plans load and fail per card, and empty questions are quiet', async ({ page }) => {
    let finishPlan!: () => void;
    const pending = new Promise<void>((resolve) => { finishPlan = resolve; });
    await page.route('**/api/workspace/work-7/plan', async (route) => {
      await pending;
      await route.fulfill({ json: planFile({ steps: [step('Confirm the results')] }) });
    });
    await page.route('**/api/workspace/work-6/plan', (route) => route.fulfill({ status: 500, json: { error: 'Could not load' } }));
    try {
      await page.goto('/#/overview');
      const cards = page.getByRole('region', { name: 'Workspaces', exact: true });
      const cardFor = (heading: string) => cards.getByRole('article').filter({ has: page.getByRole('heading', { name: heading, exact: true }) });
      const loading = cardFor('Workspace 7');
      await expect(loading).toContainText('Prepare a useful overview');
      await expect(loading.getByRole('status', { name: 'Loading plan' })).toBeVisible();
      await expect(cardFor('Workspace 5')).toContainText('No plan yet');
      finishPlan();
      await expect(loading).toContainText('0 of 1 step');
      await expect(loading).toContainText('Next up: Confirm the results');
      await expect(cardFor('Workspace 6')).toContainText('Could not read the plan', { timeout: 15_000 });
      await expect(cards.getByText('Could not read the plan')).toHaveCount(1);
    } finally {
      finishPlan();
    }
  });

  for (const [width, height] of [[1440, 900], [390, 844]] as const) test(`ov1: a chat question asked after the Overview opened turns the card to Waiting for you, and All work counts it, at ${width}px`, async ({ page }) => {
    // At phone width the left bar is a closed panel, not on the page: the Overview alone must still read again.
    const phone = width < 768;
    await page.setViewportSize({ width, height });
    await page.addInitScript(() => localStorage.setItem('ctxspace_workspace_places_v1', JSON.stringify([
      { route: '/workspaces/work-0/board', openedAt: Date.now() },
    ])));
    await page.route('**/api/terminals/running', (route) => route.fulfill({ json: { sessions: [{
      id: 'term-work-0', workspace: 'work-0', target: 'codex', state: 'running', attached: true,
      startedAt: new Date().toISOString(), lastOutputAt: new Date().toISOString(),
    }] } }));
    let asked = false;
    const chat = { id: 'chat-1', workspaceId: 'work-0', message: 'Which currencies should we include?', harness: 'codex', timestamp: new Date().toISOString() };
    await page.route('**/api/attention?*', (route) => route.fulfill({ json: { requests: asked ? [chat] : [] } }));
    let needsReads = 0;
    await page.route('**/api/needs-you?*', (route) => {
      needsReads += 1;
      return route.fulfill({ json: { workspaces: [{
        workspaceId: 'work-0',
        questions: [{ id: 'Q', title: 'Export refunds?', holdsUp: ['Billing'], at: new Date().toISOString() }],
        proposals: [], failedChecks: [], closedByAi: [],
        ...(asked ? { chatQuestion: { message: chat.message, timestamp: chat.timestamp, harness: chat.harness } } : {}),
      }] } });
    });

    await page.goto('/#/overview');
    const card = page.getByRole('region', { name: 'Workspaces', exact: true }).getByRole('article').filter({ has: page.getByRole('heading', { name: 'Workspace 0', exact: true }) });
    const cardLink = card.getByRole('link').first();
    const row = page.getByRole('region', { name: 'Workspace list' }).getByRole('link').filter({ hasText: 'Workspace 0' });
    // Only a plan question: the card stays quiet, All work counts it
    await expect(card).toContainText('Workspace 0');
    await expect(card).not.toContainText('Waiting for you');
    await expect(cardLink).not.toHaveAccessibleName(/question/);
    if (!phone) {
      await openAllWork(page);
      await expect(row).toContainText('Waiting for you · 1 question');
      await closeAllWork(page);
    }
    await expect.poll(() => needsReads).toBeGreaterThan(0);

    // The AI asks while the page is open: the card says Waiting for you well before the half-minute read, with no count or words
    asked = true;
    await expect(card).toContainText('Waiting for you', { timeout: 12_000 });
    await expect(card).not.toContainText('question');
    await expect(card).not.toContainText(chat.message);
    await expect(card).toContainText('Answer in the chat');
    await openAllWork(page);
    await expect(row).toContainText('Waiting for you · 2 questions');
  });

  test('ov1: a chat question answered soon after the Overview opened stops being counted at once', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('ctxspace_workspace_places_v1', JSON.stringify([
      { route: '/workspaces/work-0/board', openedAt: Date.now() },
    ])));
    await page.route('**/api/terminals/running', (route) => route.fulfill({ json: { sessions: [{
      id: 'term-work-0', workspace: 'work-0', target: 'codex', state: 'running', attached: true,
      startedAt: new Date().toISOString(), lastOutputAt: new Date().toISOString(),
    }] } }));
    // The server already knows the question when the Overview first reads; the chat reports it a poll later.
    let answered = false;
    let attentionReads = 0;
    const chat = { id: 'chat-1', workspaceId: 'work-0', message: 'Which currencies should we include?', harness: 'codex', timestamp: new Date().toISOString() };
    await page.route('**/api/attention?*', (route) => {
      attentionReads += 1;
      return route.fulfill({ json: { requests: attentionReads > 1 && !answered ? [chat] : [] } });
    });
    let needsReads = 0;
    await page.route('**/api/needs-you?*', (route) => {
      needsReads += 1;
      return route.fulfill({ json: { workspaces: [{
        workspaceId: 'work-0', questions: [], proposals: [], failedChecks: [], closedByAi: [],
        ...(answered ? {} : { chatQuestion: { message: chat.message, timestamp: chat.timestamp, harness: chat.harness } }),
      }] } });
    });

    await page.goto('/#/overview');
    const card = page.getByRole('region', { name: 'Workspaces', exact: true }).getByRole('article').filter({ has: page.getByRole('heading', { name: 'Workspace 0', exact: true }) });
    const cardLink = card.getByRole('link').first();
    await expect(cardLink).toHaveAccessibleName(/, Waiting for you(,|$)/);
    await expect.poll(() => attentionReads, { timeout: 8_000 }).toBeGreaterThan(1);
    await expect.poll(() => needsReads).toBeGreaterThan(1);

    // Answered in the chat: the card lets go well before the half-minute read, not after the earlier answer comes back.
    answered = true;
    await expect(cardLink).not.toHaveAccessibleName(/Waiting for you/, { timeout: 8_000 });
    await expect(card).not.toContainText('Answer in the chat');
  });
});

test('ov1: Overview offers creation when there are no workspaces', async ({ page }) => {
  await page.goto('/#/overview');
  await expect(page.getByRole('heading', { name: /^Good (morning|afternoon|evening)$/ })).toBeVisible();
  await expect(page.getByRole('main').getByText('No workspaces yet', { exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Workspaces', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await expect(page).toHaveURL(/#\/new$/);
});

test.describe('Redesigned ContextSpace shell', () => {
  test.use({
    configData: {
      exists: true,
      config: { version: '0.2.19', devDir: 'C:/dev', workspacesDir: 'C:/ws', defaultAssistant: 'claude', scanDepth: 2 },
    },
    workspacesData: [feature],
    workspacesStatusData: {
      'feature-x': { id: 'feature-x', branchName: 'feature-x', changedFiles: 3, dirtyRepos: 1, runningServices: 0, syncStatus: 'up-to-date', pendingValidation: false },
    },
  });

  test('ov1: keeps workspace attribution, Waiting for you, finished work and changes to review', async ({ page }) => {
    const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    const asked: string[] = [];
    const answered: unknown[] = [];
    await page.route('**/api/workspace/feature-x/plan', (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      answered.push(route.request().postDataJSON());
      return route.fulfill({ json: { message: 'Answered', plan: planFile() } });
    });
    await page.route('**/api/needs-you?*', (route) => {
      asked.push(new URL(route.request().url()).searchParams.get('workspaces') ?? '');
      return route.fulfill({ json: { workspaces: [{
        workspaceId: 'feature-x',
        chatQuestion: { message: 'Which branch should I target?', timestamp: minutesAgo(2), harness: 'claude' },
        questions: answered.length ? [] : [
          { id: 'Q1', title: 'Should **archived** reports be exported?', holdsUp: ['CSV export endpoint'], detail: 'Archived reports are a third of the rows.\n\nSuggested answers: Yes, all of them · Only the last year', askedBy: 'codex', at: minutesAgo(30) },
          { id: 'Q2', title: 'Keep the old PDF export?', holdsUp: [], askedBy: 'claude', at: minutesAgo(600) },
        ],
        proposals: [],
        failedChecks: [{ id: 'M2', title: 'CSV export endpoint' }],
        closedByAi: [{ id: 'M1', title: 'Database query for report rows', action: 'done', by: 'claude', at: minutesAgo(90), note: 'Tests pass' }],
      }] } });
    });
    await page.goto('/');

    await expect(page.getByRole('heading', { name: /^Good (morning|afternoon|evening)$/ })).toBeVisible();
    await expect.poll(() => asked).toContain('feature-x');
    await expect(page.getByRole('region', { name: 'Questions for you' })).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Finished lately' })).toContainText('Claude finished “Database query for report rows”: Tests pass');

    await expect(page.getByRole('region', { name: 'Changes to review' })).toHaveCount(0);
    // The card says Waiting for you without counting or quoting the questions,
    // merges the review link into the card footer, and opens the chat where the AI waits.
    const workspaceCard = page.getByRole('region', { name: 'Workspaces', exact: true }).getByRole('article');
    await expect(workspaceCard).toHaveCount(1);
    const primaryLink = workspaceCard.getByRole('link', { name: /^feature-x,/ });
    const reviewLink = workspaceCard.getByRole('link', { name: /3 files to review/ });
    await expect(primaryLink).toHaveAccessibleName(/^feature-x, Waiting for you(,|$)/);
    await expect(workspaceCard).not.toContainText('question');
    await expect(primaryLink).toHaveAttribute('href', '#/workspaces/feature-x/chat');
    await expect(workspaceCard).toContainText('Answer in the chat');
    await expect(reviewLink).toBeVisible();
    // Not the sidebar again: no totals, no card per workspace with Open workspace, no second place to start a session.
    await expect(page.getByRole('region', { name: 'Overview totals' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Open workspace/ })).toHaveCount(0);
    await expect(page.getByText('Assistant launchers')).toHaveCount(0);

    await reviewLink.click();
    await expect(page.getByRole('region', { name: 'Review', exact: true })).toBeVisible();
    await expect(page).toHaveURL(/#\/workspaces\/feature-x\/board/);
  });

  test('navigates to the workspaces master-detail and opens a workspace via deep link', async ({ page }) => {
    // Sidebar navigation updates the route.
    await page.goto('/');
    await page.getByRole('link', { name: /feature-x/ }).first().click();
    await expect(page).toHaveURL(/#\/workspaces\/feature-x/);
    await expect(page.getByRole('heading', { name: 'feature-x' })).toBeVisible();

    // Deep link selects a workspace and shows the detail tabs.
    await page.goto('/#/workspaces/feature-x/overview');
    await expect(page.getByRole('heading', { name: 'feature-x' })).toBeVisible();
    await openAllWork(page);
    await expect(page.locator('[data-sidebar-workspace="feature-x"]')).toHaveAttribute('aria-current', 'page');
    await closeAllWork(page);
    // The overview keeps its address; the rail beside it opens the other parts.
    await openPlace(page, 'Plan');
    await expect(placeLink(page, 'Plan')).toHaveAttribute('aria-current', 'page');
  });
});

test.describe('Overview diffs', () => {
  test.use({
    workspacesData: [[feature, {
      ...feature,
      id: 'feature-clean', branchName: 'feature-clean', description: 'Clean workspace',
      repos: ['C:/dev/website'], workspacePath: 'C:/ws/feature-clean',
    }], { scope: 'test' }],
    workspacesStatusData: {
      'feature-x': { id: 'feature-x', branchName: 'feature-x', changedFiles: 3, dirtyRepos: 1, runningServices: 0, syncStatus: 'up-to-date', pendingValidation: false },
      'feature-clean': { id: 'feature-clean', branchName: 'feature-clean', changedFiles: 0, dirtyRepos: 0, runningServices: 0, syncStatus: 'up-to-date', pendingValidation: false },
    },
  });

  test('lists changes to review directly on dirty cards, not clean ones, and opens their changes', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('region', { name: 'Changes to review' })).toHaveCount(0);
    const cards = page.getByRole('region', { name: 'Workspaces', exact: true }).getByRole('article');
    await expect(cards).toHaveCount(2);
    const dirty = cards.filter({ has: page.getByRole('heading', { name: 'feature-x', exact: true }) });
    const clean = cards.filter({ has: page.getByRole('heading', { name: 'feature-clean', exact: true }) });
    await expect(clean).toContainText('Nothing to commit');
    await expect(clean.getByRole('link', { name: /files? to review/ })).toHaveCount(0);
    await dirty.getByRole('link', { name: /3 files to review/ }).click();
    await expect(page.getByRole('region', { name: 'Review', exact: true })).toBeVisible();
    await expect(page).toHaveURL(/#\/workspaces\/feature-x\/board/);
  });
});

test.describe('Many workspaces', () => {
  const workspaces = Array.from({ length: 33 }, (_, index) => ({
    ...feature,
    id: `feature-${index}`,
    branchName: `feature-${index}`,
    description: `Workspace ${index}`,
    workspacePath: `C:/ws/feature-${index}`,
    createdAt: new Date(Date.UTC(2026, 5, 33 - index)).toISOString(),
  }));
  test.use({
    workspacesData: [workspaces, { scope: 'test' }],
    workspacesStatusData: Object.fromEntries(workspaces.map((ws, index) => [ws.branchName, {
      id: ws.id, branchName: ws.branchName, changedFiles: index === 32 ? 7 : 0,
      dirtyRepos: index === 32 ? 1 : 0, runningServices: 0,
      syncStatus: 'up-to-date', pendingValidation: false,
    }])),
  });

  test('loads status in pages, lists the few recent workspaces, and leaves the rest to the sidebar', async ({ page }) => {
    const offsets: number[] = [];
    let releaseSecondPage = () => {};
    const secondPageHeld = new Promise<void>((resolve) => { releaseSecondPage = resolve; });
    await page.route('**/api/workspaces/status?*', async (route) => {
      if (new URL(route.request().url()).searchParams.get('offset') === '24') await secondPageHeld;
      await route.fallback();
    });
    page.on('request', (request) => {
      if (request.url().includes('/api/workspaces/status?')) {
        offsets.push(Number(new URL(request.url()).searchParams.get('offset')));
      }
    });
    await page.goto('/');
    await expect(page.getByRole('region', { name: 'Workspaces', exact: true }).getByRole('article')).toHaveCount(6);
    await expect(page.getByRole('status').filter({ hasText: 'Checking 24 of 33 workspaces' })).toBeVisible();
    releaseSecondPage();
    const older = page.getByRole('region', { name: /Older workspace.*with files to review/i });
    await expect(older).toContainText('feature-32');
    await expect(older).toContainText('7 files to review');
    expect(offsets).toContain(0);
    expect(offsets).toContain(24);
  });
});

test.describe('Narrow-screen navigation', () => {
  test.use({ viewport: { width: 390, height: 844 }, workspacesData: [feature] });

  test('opens, restores keyboard focus, and closes after selecting a workspace', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: /^Good (morning|afternoon|evening)$/ })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    const trigger = page.getByRole('button', { name: 'All work', exact: true });
    await trigger.click();
    const navigation = page.getByRole('main', { name: 'All work', exact: true });
    await expect(navigation).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(navigation).not.toBeVisible();
    await expect(trigger).toBeFocused();
    await trigger.click();
    await navigation.getByRole('link', { name: /feature-x/ }).click();
    await expect(page).toHaveURL(/#\/workspaces\/feature-x/);
    await expect(navigation).not.toBeVisible();
    await expect(page.getByRole('heading', { name: 'feature-x' })).toBeVisible();
    const main = await page.getByRole('main').boundingBox();
    expect(main?.width).toBe(390);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    // Every destination and section stays reachable by keyboard from the folded menu without growing the page.
    await openWorkspaceMenu(page);
    await placeLink(page, 'Skills').focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/skills$/);
    await expect(page.getByRole('region', { name: 'Skills', exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
});
