import { closeAllWork, openAllWork } from './workspaceMenu';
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
    const questions = page.getByRole('region', { name: 'Questions for you', exact: true });
    const finished = page.getByRole('region', { name: 'Finished lately', exact: true });
    await expect(page.getByRole('region', { name: 'Changes to review' })).toHaveCount(0);
    await expect(cards.getByRole('heading')).toHaveText(['Workspace 0', title, 'Workspace 7', 'Workspace 6', 'Workspace 5', 'Workspace 4']);
    // The full sidebar and Home share plan data. StrictMode can cancel and restart the first read.
    await expect.poll(() => planRequests.includes('work-0')).toBe(true);
    expect(new Set(planRequests).size).toBeLessThan(items.length);
    const first = cards.getByRole('article').first();
    const firstLink = first.getByRole('link').first();
    await expect.soft(firstLink).toHaveAccessibleName('Workspace 0, Waiting for you · 1 question, 2 of 2 checkpoints done, 1 of 3 steps done, 1 question for you');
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
    const waitingLabel = first.getByText('Waiting for you · 1 question', { exact: true });
    expect(await waitingLabel.evaluate((el) => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--state-needs)';
      el.appendChild(probe);
      const same = getComputedStyle(el).color === getComputedStyle(probe).color;
      probe.remove();
      return same;
    })).toBe(true);
    await expect(cards.getByRole('article').nth(1)).toContainText('Last opened yesterday');
    await expect(firstLink).toHaveAttribute('href', '#/workspaces/work-0/board?area=billing');
    await expect(questions.getByRole('group', { name: 'Export refunds?' })).toContainText('Workspace 0');
    // The left bar says the same as the card: a plan question that holds up work, with no AI asking in a chat.
    await expect(first).toContainText('Waiting for you · 1 question');
    await openAllWork(page);
    const recentRows = page.getByRole('region', { name: 'Workspace list' }).getByRole('link');
    await expect(recentRows.filter({ hasText: 'Workspace 0' })).toContainText('Waiting for you · 1 question');
    await expect(recentRows.filter({ hasText: title })).not.toContainText('question');
    await closeAllWork(page);
    const [cardBox, firstBox, otherBox, questionsBox, finishedBox] = await Promise.all([
      cards.boundingBox(), first.boundingBox(), cards.getByRole('article').nth(1).boundingBox(), questions.boundingBox(), finished.boundingBox(),
    ]);
    // Urgent Questions promote above the Workspaces grid; Finished lately sits full-width below the grid.
    expect(questionsBox!.y + questionsBox!.height).toBeLessThanOrEqual(cardBox!.y + 1);
    expect(finishedBox!.y).toBeGreaterThanOrEqual(cardBox!.y + cardBox!.height - 1);
    expect(Math.abs(finishedBox!.width - questionsBox!.width)).toBeLessThanOrEqual(4);
    expect(Math.abs(firstBox!.width - otherBox!.width)).toBeLessThanOrEqual(2);
    await page.getByRole('button', { name: 'New workspace' }).focus();
    // Tab steps through the promoted Questions panel first, then reaches the workspace cards in order.
    await page.keyboard.press('Tab');
    await expect(questions.getByRole('link', { name: 'Workspace 0', exact: true })).toBeFocused();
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
      const bounds = await name.evaluate((el) => ({
        truncated: el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === 'ellipsis',
        pageFits: document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      }));
      expect(bounds.truncated).toBe(true);
      expect(bounds.pageFits).toBe(true);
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
      await expect(page.getByRole('region', { name: 'Questions for you' })).toContainText('No questions waiting right now.');
      finishPlan();
      await expect(loading).toContainText('0 of 1 step');
      await expect(loading).toContainText('Next up: Confirm the results');
      await expect(cardFor('Workspace 6')).toContainText('Could not read the plan', { timeout: 15_000 });
      await expect(cards.getByText('Could not read the plan')).toHaveCount(1);
    } finally {
      finishPlan();
    }
  });

  for (const [width, height] of [[1440, 900], [390, 844]] as const) test(`ov1: a chat question asked after the Overview opened is counted on the card and in the left bar together at ${width}px`, async ({ page }) => {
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
    await expect(cardLink).toHaveAccessibleName(/, 1 question for you$/);
    await expect(card).toContainText('Waiting for you · 1 question');
    if (!phone) {
      await openAllWork(page);
      await expect(row).toContainText('Waiting for you · 1 question');
      await closeAllWork(page);
    }
    await expect.poll(() => needsReads).toBeGreaterThan(0);

    // The AI asks while the page is open: both say two well before the half-minute read, never one each.
    asked = true;
    await expect(cardLink).toHaveAccessibleName(/, 2 questions for you$/, { timeout: 12_000 });
    await expect(card).toContainText('Waiting for you · 2 questions');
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
    await expect(cardLink).toHaveAccessibleName(/, 1 question for you$/);
    await expect.poll(() => attentionReads, { timeout: 8_000 }).toBeGreaterThan(1);
    await expect.poll(() => needsReads).toBeGreaterThan(1);

    // Answered in the chat: the card lets go well before the half-minute read, not after the earlier answer comes back.
    answered = true;
    await expect(cardLink).not.toHaveAccessibleName(/question/, { timeout: 8_000 });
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

  test('ov1: keeps workspace attribution, question actions, finished work and changes to review', async ({ page }) => {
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
    const needs = page.getByRole('region', { name: 'Questions for you' });
    await expect(needs.getByRole('heading', { level: 2 })).toHaveText('Questions for you');
    await expect(needs.getByRole('link', { name: 'feature-x', exact: true })).toHaveAttribute('href', '#/workspaces/feature-x/board');
    const chat = needs.getByRole('link', { name: /Which branch should I target\?/ });
    await expect(chat).toContainText('Claude asked in the chat 2 min ago');
    // The AI waits in the chat, so its question opens the chat, not the Board.
    await expect(chat).toHaveAttribute('href', '#/workspaces/feature-x/chat');
    // A question that holds up work is answered where it is shown, its text formatted, with the answers the AI suggests.
    const question = needs.getByRole('group', { name: 'Should archived reports be exported?' });
    await expect(question).toContainText('Codex asked 30 min ago');
    await expect(question).toContainText('Holds up CSV export endpoint');
    await expect(question.locator('strong')).toHaveText('archived');
    await expect(question).toContainText('Archived reports are a third of the rows.');
    await expect(question).not.toContainText('Suggested answers:');
    await expect(question).toContainText('feature-x');
    await expect(question.getByRole('link', { name: 'Open on the board' })).toHaveAttribute('href', '#/workspaces/feature-x/board');
    // A question nothing waits for is folded away and not counted.
    const aside = needs.getByText('1 question nothing waits for');
    await expect(aside).toBeVisible();
    await expect(needs.getByRole('group', { name: 'Keep the old PDF export?' })).toBeHidden();
    await aside.click();
    await expect(needs.getByRole('group', { name: 'Keep the old PDF export?' })).toContainText('feature-x · Claude asked');
    await expect(needs.getByRole('link', { name: /CSV export endpoint.*Its check failed/ })).toHaveAttribute('href', '#/workspaces/feature-x/board');
    await expect(page.getByRole('region', { name: 'Finished lately' })).toContainText('Claude finished “Database query for report rows”: Tests pass');

    await expect(page.getByRole('region', { name: 'Changes to review' })).toHaveCount(0);
    // The card counts what waits (the chat question and the question that holds up work, not the folded one),
    // merges the review link into the card footer, and opens the chat where the AI waits.
    const workspaceCard = page.getByRole('region', { name: 'Workspaces', exact: true }).getByRole('article');
    await expect(workspaceCard).toHaveCount(1);
    const primaryLink = workspaceCard.getByRole('link', { name: /^feature-x,/ });
    const reviewLink = workspaceCard.getByRole('link', { name: /3 files to review/ });
    await expect(primaryLink).toHaveAccessibleName(/, 2 questions for you$/);
    await expect(primaryLink).toHaveAttribute('href', '#/workspaces/feature-x/chat');
    await expect(workspaceCard).toContainText('Answer in the chat');
    await expect(reviewLink).toBeVisible();
    // Not the sidebar again: no totals, no card per workspace with Open workspace, no second place to start a session.
    await expect(page.getByRole('region', { name: 'Overview totals' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Open workspace/ })).toHaveCount(0);
    await expect(page.getByText('Assistant launchers')).toHaveCount(0);

    await question.getByRole('button', { name: 'Yes, all of them' }).click();
    const box = question.getByRole('textbox', { name: 'Your answer to Should archived reports be exported?' });
    await expect(box).toHaveValue('Yes, all of them');
    await expect(box).toBeFocused();
    await question.getByRole('button', { name: 'Answer' }).click();
    await expect.poll(() => answered).toEqual([{ change: { type: 'answer', key: 'Q1', answer: 'Yes, all of them', expected: 'Should **archived** reports be exported?' } }]);
    await expect(question).toHaveCount(0);
    await expect(chat).toBeVisible();
    await expect(needs.getByRole('link', { name: /CSV export endpoint.*Its check failed/ })).toBeVisible();
    await reviewLink.click();
    await expect(page.getByRole('region', { name: 'Review', exact: true })).toBeVisible();
    await expect(page).toHaveURL(/#\/workspaces\/feature-x\/board/);
  });

  test('ov1: shows empty questions and offers another try when they cannot be read', async ({ page }) => {
    let fail = true;
    await page.route('**/api/needs-you?*', (route) => fail ? route.fulfill({ status: 500, json: { error: 'boom' } }) : route.fulfill({ json: { workspaces: [] } }));
    await page.goto('/');
    const needs = page.getByRole('region', { name: 'Questions for you' });
    await expect(needs.getByRole('alert')).toContainText('Could not read the questions.', { timeout: 15_000 });
    fail = false;
    await needs.getByRole('button', { name: 'Try again' }).click();
    await expect(needs).toContainText('No questions waiting right now.');
  });

  test('ov1: calm question card with a long Holds up label never clips the question and keeps half-typed answers across polls', async ({ page }) => {
    await page.clock.install();
    const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    const longHoldsUp = 'Verify cross-platform checkout settlement reconciliation and multi-currency ledger export before external beta launch ' + 'LedgerSettlement'.repeat(20);
    const longQuestion = 'Should archived invoice settlement rows remain immutable when a downstream currency rate adjustment arrives after month-end close, or should we generate a compensating entry?';
    const longOption = 'Export every archived report, keep the original identifiers, and publish the corrected results in a separate reconciliation file';
    let holder = longHoldsUp;
    await page.route('**/api/needs-you?*', (route) => {
      return route.fulfill({ json: { workspaces: [{
        workspaceId: 'feature-x',
        questions: [{
          id: 'Q-LONG',
          title: longQuestion,
          holdsUp: [holder],
          detail: `Suggested answers: Keep immutable · ${longOption}`,
          askedBy: 'codex',
          at: minutesAgo(12),
        }],
        proposals: [],
        failedChecks: [],
        closedByAi: [],
      }] } });
    });

    for (const [width, height] of [[1100, 700], [1280, 800], [1440, 900]] as const) {
      await page.setViewportSize({ width, height });
      await page.goto('/');
      const needs = page.getByRole('region', { name: 'Questions for you' });
      const card = needs.getByRole('group', { name: longQuestion });
      await expect(card).toBeVisible();
      const holdsUp = card.getByText(`Holds up ${longHoldsUp}`);
      await expect(holdsUp).toBeVisible();
      // Neither the Holds up chip nor the question text is clipped horizontally or vertically
      const chipMetrics = await holdsUp.evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth, sh: el.scrollHeight, ch: el.clientHeight }));
      expect(chipMetrics.sw, `chip width at ${width}x${height}`).toBeLessThanOrEqual(chipMetrics.cw + 1);
      expect(chipMetrics.sh, `chip height at ${width}x${height}`).toBeLessThanOrEqual(chipMetrics.ch + 1);

      const questionEl = card.locator('p').filter({ hasText: longQuestion });
      const qMetrics = await questionEl.evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth, sh: el.scrollHeight, ch: el.clientHeight }));
      expect(qMetrics.sw, `question width at ${width}x${height}`).toBeLessThanOrEqual(qMetrics.cw + 1);
      expect(qMetrics.sh, `question height at ${width}x${height}`).toBeLessThanOrEqual(qMetrics.ch + 1);
      const [chipBox, cardBox] = await Promise.all([holdsUp.boundingBox(), card.boundingBox()]);
      expect(chipBox!.x + chipBox!.width, `chip stays inside the card at ${width}x${height}`).toBeLessThanOrEqual(cardBox!.x + cardBox!.width);
      // A sentence-long suggested answer wraps inside the card instead of running into the next column.
      const optionBox = await card.getByRole('button', { name: longOption }).boundingBox();
      expect(optionBox!.x + optionBox!.width, `suggested answer stays inside the card at ${width}x${height}`).toBeLessThanOrEqual(cardBox!.x + cardBox!.width);
      await expect(card).toHaveClass(/border-l-info-foreground/);
      await expect(holdsUp).toHaveClass(/text-info-foreground/);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    }

    // Half-typed answer survives a poll/refetch of /api/needs-you
    const card = page.getByRole('region', { name: 'Questions for you' }).getByRole('group', { name: longQuestion });
    const box = card.getByRole('textbox', { name: `Your answer to ${longQuestion}` });
    await box.fill('Half-typed answer still in progress');
    await expect(box).toBeFocused();
    holder = 'Revised checkpoint';
    await page.clock.fastForward(31_000);
    await expect(card.getByText('Holds up Revised checkpoint')).toBeVisible();
    await expect(box).toHaveValue('Half-typed answer still in progress');
    await expect(box).toBeFocused();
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
    await page.getByRole('navigation', { name: 'Workspace' }).getByRole('link', { name: 'Board' }).click();
    await expect(page.getByRole('navigation', { name: 'Workspace' }).getByRole('link', { name: 'Board' })).toHaveAttribute('aria-current', 'page');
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
    await expect(page.getByRole('heading', { name: 'Questions for you' })).toBeVisible();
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
    // Every destination and section stays reachable by keyboard without growing the page.
    const services = page.getByRole('navigation', { name: 'Workspace' }).getByRole('link', { name: /^Skills/ });
    await services.focus();
    await page.keyboard.press('Enter');
    await expect(services).toHaveAttribute('aria-current', 'page');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
});
