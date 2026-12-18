import type { Page } from '@playwright/test';
import type { CommitDetail } from '../src/features/board/commitContext';
import { test, expect } from './fixtures';
import { board, node, openStoryFold, PICTURE, showStoryEntry, stepIntoArea } from './boardHelpers';
import { boardFile, boardLink, checkpoint, decision, planFile, step as planStep, whatsNew } from './planData';

/**
 * AS1: an Area of the plan reads as a story. On the left its steps as a list (why it exists, what waits, open steps, just finished,
 * done earlier, what is tied to no step); on the right one step large, with its words, pictures, documents and commits, so
 * nothing has to be pressed to understand it. On a narrow Board the list and the step take turns.
 *
 * Real-looking data: long step titles with a short code, quotes in the lines under a step, seven pictures on one step, commits that
 * name their step, a waiting decision, and a step ticked a moment ago.
 */

const workspace = {
  id: 'demo', branchName: 'demo', name: 'New canvas interaction', description: 'A board', repos: [], assistants: [],
  workspacePath: '/tmp/demo', createdAt: '2026-10-01T00:00:00Z',
};
test.use({ workspacesData: [[workspace], { option: true }] });

const AREA = 'The board\'s data lives in a database the AIs understand';
const SECOND_AREA = 'Cards look the same everywhere';
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const S = { db1: 's1db10', db2: 's2db20', db3: 's3db30', db4a: 's4db4a', db4b: 's5db4b', db4c: 's6db4c', db5: 's7db50', db6: 's8db60', fine: 's9fine' };
const DB4B = 'DB4b: a picture or document linked to its step by id (card.add with path and step) sits on that step in its Area, a file card needs no title, and AGENTS.md tells the AIs to link files instead of writing paths on the step line';
const DB4B_TITLE = 'A picture or document linked to its step by id (card.add with path and step) sits on that step in its Area, a file card needs no title, and AGENTS.md tells the AIs to link files instead of writing paths on the step line';
// AS1 fix 1 (C1): the large heading is the title up to its first break; the whole words are in "In the plan" under it
const DB4B_HEADING = 'A picture or document linked to its step by id';
const QUOTE = 'i always dont understand where pictures and html pages or other resources belongs to what';
const PLAN_PICTURE = 'board-pictures/plan-example.png';
const SHA = 'c0ffee12345678901234567890123456789abcde';
const OTHER = 'beef0011223344556677889900aabbccddeeff00';

test('fd2 fix1: the Board index and opened Area header omit repeated Plan and Next up badges', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route('**/api/workspace/demo/plan', (route) => route.fulfill({ json: planFile({
    checkpoints: [checkpoint('Export reports', { steps: [planStep('Write the exporter')] })],
    steps: [planStep('Remove the old script')],
  }) }));
  await page.goto('/#/workspaces/demo/board');
  await board(page).getByRole('button', { name: /^Plan, / }).click();
  const header = board(page).locator('header').filter({ has: page.getByRole('button', { name: 'Board ›', exact: true }) });
  await expect(header.getByRole('heading', { name: 'Plan', exact: true })).toBeVisible();
  await expect.soft(header.locator('[data-slot="badge"]').filter({ hasText: /^Plan$/ })).toHaveCount(0);
  await header.getByRole('button', { name: 'Board ›', exact: true }).click();
  await page.getByRole('button', { name: /^Board index/ }).click();
  const index = page.getByRole('navigation', { name: 'Board index' });
  const planEntry = index.locator('[data-nav-item="area:plan:own"]');
  await expect(planEntry).toBeVisible();
  await expect.soft(planEntry.locator('[data-slot="badge"]')).toHaveCount(0);
  const focusEntry = index.locator('[data-nav-item="area:checkpoint:export-reports"]');
  await expect(focusEntry).toBeVisible();
  await expect(focusEntry.getByText('Next up', { exact: true })).toHaveCount(0);
});

const plan = () => ({
  ...planFile({
    title: 'New canvas interaction',
    checkpoints: [{
      ...checkpoint(AREA, {
        detail: 'From you, 26 Nov: "important the ai can work with the board like now when we have failed to update the plan"',
        outcome: 'Every AI reads and writes the board through the database',
        steps: [
          { key: S.db1, text: 'DB1: the SQLite store keeps every change, with a backup before each migration (9f1e2d3, pushed)', done: true },
          { key: S.db2, text: 'DB2: the plan reads from the database and PLAN.md is an export', done: true },
          { key: S.db3, text: 'DB3: the CLI and MCP write through the database, never PLAN.md by hand', done: true },
          { key: S.db4a, text: 'DB4a: a commit names its step with a Plan-Step trailer, and the Board puts it on that step', done: true },
          { key: S.db4b, text: DB4B, done: true, detail: `From you, 26 Nov: "${QUOTE}"\n\n- A file card names its step by id\n- The step shows it, large` },
          { key: S.db4c, text: 'DB4c: the AIs see on the board what they changed, without extra tokens', done: false, detail: 'Packet: `design/packets/db4c.md`' },
          { key: S.db5, text: 'DB5: a new workspace starts on the database', done: false },
          { key: S.db6, text: 'DB6: restore from a backup in the app, with a preview of what comes back', done: false },
          { key: S.fine, text: 'Fine tuning of the board data, collected from the reviews of DB1 to DB4', done: false },
        ],
        decisions: [decision('Which step does a file belong to when it is named on two steps?', { suggested: ['The newest step', 'Both steps', 'Ask me'], detail: 'Holds up how pictures are named.' })],
      }),
      key: 'cdbarea',
    }, {
      ...checkpoint(SECOND_AREA, {
        steps: [
          { key: 's2nd01', text: 'Clip the cards to the frame', done: true },
          { key: 's2nd02', text: 'Keep the title on one line', done: true },
          { key: 's2nd03', text: 'Show the source of a card', done: false },
        ],
      }),
      key: 'csecond',
    }],
    changes: [
      { at: ago(30), by: 'claude', action: 'ticked', kind: 'step', key: S.db4b, text: DB4B },
      { at: ago(3000), by: 'claude', action: 'ticked', kind: 'step', key: S.db4a, text: 'DB4a' },
    ],
  }),
  store: 'database' as const, revision: 12, dbId: 'a1b2c3d4e5f60718',
});
type StoryPlan = ReturnType<typeof plan>;

const pictures = Array.from({ length: 7 }, (_, i) => ({
  id: `00000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`, kind: 'file', title: `db4b-area-${i + 1}.png`, path: `board-pictures/db4b-area-${i + 1}-1440-board-dark.png`,
  description: '', pinned: false, archived: false, by: 'claude', at: ago(60 + i), updatedBy: 'claude', updatedAt: ago(60 + i), area: 'checkpoint:cdbarea', step: S.db4b,
}));
const loose = { id: '00000000-0000-4000-8000-000000000201', kind: 'note', title: 'Idea for later', body: 'A note tied to no step.', pinned: false, archived: false, by: 'user', at: ago(600), updatedBy: 'user', updatedAt: ago(600), area: 'checkpoint:cdbarea' };
const secondNote = { ...loose, id: '00000000-0000-4000-8000-000000000202', title: 'Frame colours', body: 'A note in the second Area.', area: 'checkpoint:csecond' };
const loosePicture = { ...pictures[0]!, id: '00000000-0000-4000-8000-000000000203', title: 'Loose Area picture', path: 'board-pictures/loose-area.png', area: 'checkpoint:csecond', step: undefined };

async function setup(page: Page, size: { width: number; height: number }, split = false, readPlan = plan, extraRoutes?: () => Promise<void>) {
  await page.setViewportSize(size);
  await page.addInitScript((splitMode) => {
    try {
      localStorage.setItem('contextspace_board_nav_open_v1', 'closed');
      localStorage.setItem('contextspace_board_reader_layout_v1', 'side');
      if (splitMode) localStorage.setItem('contextspace_chat_layout_v1', JSON.stringify({ hidden: false, percent: 50 }));
    } catch { /* no storage */ }
  }, split);
  const commits = [{ repo: 'NexusFlow', more: 0, commits: [
    { sha: SHA, author: 'Claude', subject: 'feat(board): a file card names its step (DB4b)', at: ago(40), steps: [S.db4b] },
    { sha: OTHER, author: 'Anna', subject: 'chore: tidy the board styles', at: ago(90) },
  ] }];
  await page.route('**/api/workspace/demo/plan', (route) => route.fulfill({ json: readPlan() }));
  await page.route('**/api/workspace/demo/work', (route) => route.fulfill({ json: { guidance: { version: 1, revision: 1, workType: 'feature', size: 'standard', assignment: { stage: 'implement', objective: '', expectedOutput: '', stopCondition: '' }, documents: [] }, lifecycle: null, assignment: '', sharedDocuments: [] } }));
  await page.route('**/api/workspace/demo/news', (route) => route.fulfill({ json: whatsNew({ commits }) }));
  await page.route('**/api/workspace/demo/recent-commits', (route) => route.fulfill({ json: { at: new Date().toISOString(), from: ago(3 * 1440), commits } }));
  await page.route('**/api/workspace/demo/board', (route) => route.fulfill({ json: boardFile({ cards: [...pictures, loose, secondNote, loosePicture] }) }));
  await page.route('**/api/workspace/demo/changes**', (route) => route.fulfill({ json: { changes: [] } }));
  await page.route('**/api/workspace/*/documents/file**', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: PICTURE }));
  await page.route('**/api/workspace/*/documents/preview?*', (route) => {
    const name = new URL(route.request().url()).searchParams.get('name') ?? '';
    return route.fulfill({ json: { name, kind: 'image', size: PICTURE.length, modifiedAt: new Date().toISOString() } });
  });
  await page.route('**/api/terminals/bootstrap', (route) => route.fulfill({ json: { token: 'test-token', expiresAt: Date.now() + 300_000 } }));
  await page.route('**/api/terminals/*/status', (route) => route.fulfill({ json: { available: true, sessions: [], targets: [{ id: 'claude', name: 'claude', available: true, reason: null }] } }));
  await page.route('**/api/workspace/*/sessions', (route) => route.fulfill({ json: { sessions: [] } }));
  await page.routeWebSocket('**/ws/terminal', (socket) => { socket.onMessage(() => undefined); });
  await page.route('**/api/**', (route) => {
    const method = route.request().method();
    if (method === 'GET' || method === 'HEAD' || new URL(route.request().url()).pathname.startsWith('/api/terminals/')) return route.fallback();
    return route.fulfill({ status: 500, json: { error: 'writes are refused in this spec' } });
  });
  await extraRoutes?.();
  await page.goto('/#/workspaces/demo/board');
  const mode = page.getByTestId(split ? 'view-mode-split' : 'view-mode-board');
  if (split && await mode.isDisabled()) await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await mode.click();
  await stepIntoArea(page, /lives in a database/);
}

const story = (page: Page) => board(page).locator('[data-area-story]');
const list = (page: Page) => story(page).getByRole('navigation', { name: 'Steps' });
const entry = (page: Page, id: string) => story(page).locator(`[data-story-entry="${id}"]`);
const shownHeading = (page: Page) => story(page).locator('[data-story-step] > header > h2');
const step = (key: string) => `row:step:${key}`;

const SIZES = [
  { name: '1440x900 Board', width: 1440, height: 900, split: false, columns: 2 },
  { name: '1280x800 Split', width: 1280, height: 800, split: true, columns: 1 },
  { name: '1100x800 Board', width: 1100, height: 800, split: false, columns: 1 },
] as const;

for (const size of SIZES) {
  test.describe(`an Area as a story, ${size.name}`, () => {
    test.beforeEach(async ({ page }) => { await setup(page, size, size.split); });

    test('lists the steps by group with counts, whole titles and one quiet line each, and arrives on the next open step', async ({ page }) => {
      await expect(story(page)).toHaveAttribute('data-columns', String(size.columns));
      const heads = await list(page).locator('[role="group"] > div:first-child').allInnerTexts();
      expect(heads.map((text) => text.replace(/\s+/g, ' ').trim())).toEqual(['About this card 1', 'Waits for you 1', 'Open steps 4', 'Just finished 1']);
      await expect(list(page).getByRole('button', { name: 'Done earlier' })).toHaveAttribute('aria-expanded', 'false');
      // The whole title, never cut, wrapping to at most 3 lines; its short code beside it
      const finished = entry(page, step(S.db4b));
      await expect(finished).toContainText('DB4b');
      await expect(finished).toContainText(DB4B_TITLE);
      await expect(finished).toContainText(/7 things shown · 7 pictures · 1 commit · done \d+ \w{3}/);
      await expect(finished.locator('img')).toHaveCount(4);
      const lines = await finished.locator('.line-clamp-3').evaluate((el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)));
      expect(lines).toBeLessThanOrEqual(3);
      // The arrival entry is kept, and shown large on a wide Board; on a narrow one the list shows first
      await expect(entry(page, step(S.db4c))).toHaveAttribute('aria-selected', 'true');
      if (size.columns === 2) await expect(shownHeading(page)).toHaveAttribute('data-id', step(S.db4c));
      else await expect(story(page).locator('[data-story-step]')).toHaveCount(0);
      // No text in the story under 12 px
      const small = await story(page).evaluate((root) => Array.from(root.querySelectorAll<HTMLElement>('*')).filter((el) => el.childNodes.length && Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent!.trim()) && el.getClientRects().length && parseFloat(getComputedStyle(el).fontSize) < 12).map((el) => el.textContent));
      expect(small).toEqual([]);
    });

    test('shows a step large: its words in full, its pictures as tiles, its commit, and a picture opens the reader with its step', async ({ page }) => {
      await entry(page, step(S.db4b)).click();
      const view = story(page).locator('[data-story-step]');
      await expect(shownHeading(page)).toContainText(DB4B_HEADING);
      await expect(view.getByText('Done', { exact: true })).toBeVisible();
      const askBtn = view.getByRole('button', { name: `Ask in chat about "${DB4B_HEADING}"`, exact: true });
      await expect(askBtn).toBeVisible();
      await expect(askBtn).toHaveAttribute('title', `Ask in chat about "${DB4B_HEADING}"`);
      await expect(askBtn).toHaveText('Ask');
      const askBox = await askBtn.boundingBox();
      expect(askBox!.width).toBeGreaterThanOrEqual(24);
      expect(askBox!.height).toBeGreaterThanOrEqual(24);
      // The lines under the step, as the reader shows Markdown: the quote whole, the list as a list
      await expect(view.getByRole('region', { name: 'In the plan' })).toContainText(QUOTE);
      await expect(view.getByRole('region', { name: 'In the plan' }).locator('li')).toHaveCount(2);
      // Seven pictures as large tiles: about 3 across at 1440
      const tiles = view.getByRole('region', { name: 'What it looks like' }).locator('[data-board-node]');
      await expect(tiles).toHaveCount(7);
      const boxes = await tiles.evaluateAll((els) => els.map((el) => el.getBoundingClientRect()).map((r) => ({ top: Math.round(r.top), width: r.width })));
      const firstRow = boxes.filter((box) => box.top === boxes[0]!.top).length;
      if (size.name.startsWith('1440')) expect(firstRow).toBe(3);
      expect(Math.min(...boxes.map((box) => box.width))).toBeGreaterThanOrEqual(200);
      await expect(view.getByRole('region', { name: 'Made in this step' })).toContainText('c0ffee1');
      // A picture opens in the reader, with the pictures of its step
      await tiles.first().getByRole('button', { name: /^Open / }).click();
      const reader = board(page).locator('[data-board-reader]');
      await expect(reader).toBeVisible();
      await expect(reader).toContainText('1 / 7');
      await page.keyboard.press('Escape');
      await expect(reader).toHaveCount(0);
      await expect(board(page).getByRole('button', { name: 'Board ›' })).toBeVisible();
    });

    test('peeks at an entry under the pointer and comes back to the kept one, keeps it with a press, and walks the list with the arrow keys', async ({ page }) => {
      if (size.columns === 1) {
        // Narrow: a press shows the step alone, with "← All steps" above it; Escape goes back to the list first, then the Board
        await entry(page, step(S.db4c)).click();
        await expect(shownHeading(page)).toContainText(/the AIs see on the board what they changed/i);
        await expect(list(page)).toHaveCount(0);
        const back = story(page).getByRole('button', { name: 'All steps' });
        await expect(back).toBeVisible();
        await expect(page.locator(':focus')).toHaveAttribute('data-id', step(S.db4c));
        await page.keyboard.press('Escape');
        await expect(list(page)).toBeVisible();
        await expect(entry(page, step(S.db4c))).toBeFocused();
        await entry(page, step(S.db4c)).click();
        await back.click();
        await expect(list(page)).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(board(page).locator('#board-area')).toHaveCount(0);
        return;
      }
      await entry(page, step(S.db4b)).click();
      await entry(page, step(S.db4c)).hover();
      await expect(shownHeading(page)).toContainText(/the AIs see on the board what they changed/i);
      await expect(story(page).getByText(/Showing while the pointer rests/)).toBeVisible();
      await page.mouse.move(size.width - 20, size.height - 20);
      await expect(shownHeading(page)).toContainText(DB4B_HEADING);
      await entry(page, step(S.db5)).click();
      await expect(shownHeading(page)).toContainText(/a new workspace starts on the database/i);
      await expect(entry(page, step(S.db5))).toHaveAttribute('aria-selected', 'true');
      await page.mouse.move(size.width - 20, size.height - 20);
      await expect(shownHeading(page)).toContainText(/a new workspace starts on the database/i);
      // ↑/↓ walk the list and show what they reach; Enter keeps it
      await entry(page, step(S.db5)).focus();
      await page.keyboard.press('ArrowDown');
      await expect(entry(page, step(S.db6))).toBeFocused();
      await expect(shownHeading(page)).toContainText(/restore from a backup/i);
      await page.keyboard.press('ArrowUp');
      await page.keyboard.press('ArrowUp');
      await expect(entry(page, step(S.db4c))).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(entry(page, step(S.db4c))).toHaveAttribute('aria-selected', 'true');
      await expect(shownHeading(page)).toContainText(/the AIs see on the board what they changed/i);
    });

    test('shows the waiting decision with its answers, why the Area exists, what is tied to no step, and opens the steps done earlier in place', async ({ page }) => {
      const open = async (id: string) => {
        if (size.columns === 1 && (await list(page).count()) === 0) await story(page).getByRole('button', { name: 'All steps' }).click();
        await entry(page, id).click();
      };
      await open('decision:which-step-does-a-file-belong-to-when-it-is-named-on-two-steps');
      const view = story(page).locator('[data-story-step]');
      await expect(shownHeading(page)).toContainText('Which step does a file belong to');
      await expect(view.getByText('Holds up how pictures are named.')).toBeVisible();
      await expect(node(page, 'checkpoint:cdbarea').getByRole('button', { name: 'The newest step' })).toBeVisible();
      await open('row:why');
      await expect(view.getByRole('region', { name: 'In the plan' })).toContainText('important the ai can work with the board');
      await expect(view.getByRole('region', { name: 'Outcome' })).toContainText('Every AI reads and writes the board');
      await showStoryEntry(page, 'lane:board');
      await expect(view).toContainText('Idea for later');
      await expect(view).toContainText('beef001');
      if (size.columns === 1) await story(page).getByRole('button', { name: 'All steps' }).click();
      await list(page).getByRole('button', { name: 'Done earlier' }).click();
      await expect(entry(page, step(S.db1))).toBeVisible();
      await expect(entry(page, step(S.db1))).toContainText('The SQLite store keeps every change, with a backup before each migration');
      await expect(entry(page, step(S.db1))).not.toContainText('9f1e2d3');
    });
  });
}

test('the Now line keeps the step it names, shown large with the keyboard on it, and Board › goes back', async ({ page }) => {
  const current: StoryPlan = { ...plan(), now: { key: S.db6, by: 'claude', at: ago(1) } };
  await setup(page, { width: 1440, height: 900 }, false, () => current);
  await showStoryEntry(page, step(S.db5));
  await expect(entry(page, step(S.db5))).toHaveAttribute('aria-selected', 'true');
  await board(page).getByTestId('board-now-main').click();
  await expect(entry(page, step(S.db6))).toHaveAttribute('aria-selected', 'true');
  await expect(shownHeading(page)).toContainText('Restore from a backup');
  await expect(page.locator(':focus')).toHaveAttribute('data-id', step(S.db6));
  await board(page).getByRole('button', { name: 'Board ›' }).click();
  await expect(board(page).locator('#board-area')).toHaveCount(0);
});

for (const { title, done, total } of [
  { title: 'all-done checkpoint', done: 9, total: 9 },
  { title: 'Plan', done: 82, total: 166 },
]) {
  test(`fd3 fix1: the ${title} shows total progress without step boxes`, async ({ page }) => {
    const current = plan();
    if (title === 'Plan') {
      current.steps = Array.from({ length: total }, (_, index) =>
        planStep(`Plan step ${index + 1}`, index < done));
    } else {
      current.checkpoints[0]!.steps.forEach((item) => { item.done = true; });
    }
    await setup(page, { width: 1440, height: 900 }, false, () => current);
    if (title === 'Plan') {
      await board(page).getByRole('button', { name: 'Board ›' }).click();
      await board(page).getByRole('button', { name: /^Plan, / }).click();
    }
    await expect(story(page).getByTestId('story-done-earlier')).toHaveAttribute('aria-expanded', 'false');
    await expect(story(page).getByText(`${done} of ${total} steps done`, { exact: true })).toBeVisible();
    await expect.soft(story(page).getByRole('navigation', { name: 'Area step rail' })).toHaveCount(0);
    await expect.soft(story(page).locator('[data-story-rail-entry]')).toHaveCount(0);
    const progress = story(page).getByRole('progressbar', { name: 'Step progress' });
    await expect(progress).toBeVisible();
    await expect(progress).toHaveAttribute('aria-valuenow', String(done));
    await expect(progress).toHaveAttribute('aria-valuemax', String(total));
    // Measured together: the Area may still be opening, so the track can widen between two separate reads.
    await expect.poll(() => progress.evaluate((track) =>
      (track.firstElementChild as HTMLElement).getBoundingClientRect().width / track.getBoundingClientRect().width)).toBeCloseTo(done / total);
    await expect(progress.getByRole('button')).toHaveCount(0);
  });
}

test.describe('jumps into the story, 1440x900 Board', () => {
  test.beforeEach(async ({ page }) => { await setup(page, { width: 1440, height: 900 }); });

  test('a picture count on the overview keeps the step that holds the picture, and the picture is there', async ({ page }) => {
    await board(page).getByRole('button', { name: 'Board ›' }).click();
    await expect(board(page).locator('#board-area')).toHaveCount(0);
    await board(page).locator('#board-overview button[data-count-kind="pictures"]').first().click();
    await expect(entry(page, step(S.db4b))).toHaveAttribute('aria-selected', 'true');
    await expect(node(page, pictures[0]!.id)).toBeVisible();
  });

  test('Escape closes the reader first, with the keyboard back on the picture, then the Area', async ({ page }) => {
    await showStoryEntry(page, step(S.db4b));
    const open = node(page, pictures[2]!.id).getByRole('button', { name: /^Open / });
    await open.click();
    await expect(board(page).locator('[data-board-reader]')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(board(page).locator('[data-board-reader]')).toHaveCount(0);
    await expect(open).toBeFocused();
    await expect(shownHeading(page)).toContainText(DB4B_HEADING);
    await page.keyboard.press('Escape');
    await expect(board(page).locator('#board-area')).toHaveCount(0);
  });
});

test.describe('AS1 fix 1', () => {
  // B1: a key press only ever acts on the step whose controls the person focused
  test('with the keyboard on the kept step\'s tick box, resting the pointer on another entry does not move the box to that step', async ({ page }) => {
    await setup(page, { width: 1440, height: 900 });
    const writes: string[] = [];
    page.on('request', (request) => { if (request.method() !== 'GET' && request.url().includes('/api/workspace/demo/plan')) writes.push(new URL(request.url()).pathname); });
    await entry(page, step(S.db5)).click();
    await expect(shownHeading(page)).toContainText(/a new workspace starts on the database/i);
    const box = story(page).getByTestId(`step-checkbox-${S.db5}`);
    await box.focus();
    await entry(page, step(S.db6)).hover();
    await page.waitForTimeout(500);
    // The view still shows the kept step, and the keyboard is still on its box
    await expect(shownHeading(page)).toContainText(/a new workspace starts on the database/i);
    await expect(page.locator(':focus')).toHaveAttribute('data-testid', `step-checkbox-${S.db5}`);
    await page.keyboard.press('Space');
    await expect.poll(() => writes.length).toBeGreaterThan(0);
    expect(writes.filter((path) => path.includes(S.db6)), 'nothing is sent for the step under the pointer').toEqual([]);
    expect(writes.every((path) => path.includes(S.db5)), `only the kept step is ticked: ${writes.join(', ')}`).toBe(true);
  });

  // B2: after a jump into a story, one Escape does the next thing a person can see
  test('after the question jump from the Board, one Escape goes back to the Board', async ({ page }) => {
    await setup(page, { width: 1440, height: 900 });
    await board(page).getByRole('button', { name: 'Board ›' }).click();
    await expect(board(page).locator('#board-area')).toHaveCount(0);
    await board(page).getByTestId('board-now-question').click();
    await expect(entry(page, 'decision:which-step-does-a-file-belong-to-when-it-is-named-on-two-steps')).toHaveAttribute('aria-selected', 'true');
    await page.waitForTimeout(300);
    await page.keyboard.press('Escape');
    await expect(board(page).locator('#board-area')).toHaveCount(0);
  });

  test('after an index jump on a narrow Board, one Escape goes back to the list, and the next to the Board', async ({ page }) => {
    await setup(page, { width: 1100, height: 800 });
    const nav = page.getByRole('navigation', { name: 'Board index' });
    if (!(await nav.isVisible().catch(() => false))) await page.getByRole('button', { name: /^Board index/ }).click();
    await nav.locator('li').filter({ hasText: 'Idea for later' }).locator('button').first().click();
    await expect(board(page).locator('[data-board-node][data-highlighted="true"]')).toContainText('Idea for later');
    await expect(list(page)).toHaveCount(0);
    await page.waitForTimeout(300);
    await page.keyboard.press('Escape');
    await expect(list(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(board(page).locator('#board-area')).toHaveCount(0);
  });

  // C1: a short heading; the step's whole words right under its meta line, before its pictures
  test('the large heading is short, and the step\'s whole words come right under it, before the pictures', async ({ page }) => {
    await setup(page, { width: 1440, height: 900 });
    await showStoryEntry(page, step(S.db4b));
    await expect(shownHeading(page)).toHaveText(/^DB4b\s+A picture or document linked to its step by id$/);
    const view = story(page).locator('[data-story-step]');
    const words = view.getByRole('region', { name: 'In the plan' });
    await expect(words).toContainText('a file card needs no title, and AGENTS.md tells the AIs to link files');
    await expect(words).toContainText(QUOTE);
    const [wordsBox, picturesBox] = await Promise.all([words.boundingBox(), view.getByRole('region', { name: 'What it looks like' }).boundingBox()]);
    expect(wordsBox!.y + wordsBox!.height).toBeLessThanOrEqual(picturesBox!.y);
    // The list keeps the whole title
    await expect(entry(page, step(S.db4b))).toContainText(DB4B_TITLE);
  });

  // C2: what one Area's story had open does not carry into the next
  test('the steps done earlier opened in one Area are folded in the next Area the index jumps to', async ({ page }) => {
    await setup(page, { width: 1440, height: 900 });
    await list(page).getByRole('button', { name: 'Done earlier' }).click();
    await expect(list(page).getByRole('button', { name: 'Done earlier' })).toHaveAttribute('aria-expanded', 'true');
    const nav = page.getByRole('navigation', { name: 'Board index' });
    if (!(await nav.isVisible().catch(() => false))) await page.getByRole('button', { name: /^Board index/ }).click();
    await nav.locator('li').filter({ hasText: 'Frame colours' }).locator('button').first().click();
    await expect(board(page).locator('#board-area')).toContainText(SECOND_AREA);
    await expect(board(page).locator('[data-board-node][data-highlighted="true"]')).toContainText('Frame colours');
    // With the index docked the story is narrow: the jump shows the note's entry alone, and "All steps" shows the list
    if (!(await list(page).isVisible())) await story(page).getByRole('button', { name: 'All steps' }).click();
    await expect(list(page).getByRole('button', { name: 'Done earlier' })).toHaveAttribute('aria-expanded', 'false');
  });
});

test.describe('AS1 fix 2', () => {
  const wide = { width: 1440, height: 900 };

  async function holdPlanEvent(page: Page) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await page.route('**/api/workspace/demo/screen-events**', async (route) => {
      await gate;
      const event = { type: 'plan', timestamp: new Date().toISOString() };
      return route.fulfill({ status: 200, contentType: 'text/event-stream', body: `retry: 60000\n\nevent: plan\nid: p1\ndata: ${JSON.stringify(event)}\n\n` });
    });
    return release;
  }

  const nowOn = (key: string) => ({ key, by: 'claude', at: ago(1) });

  test('the loose fold shows its item count, keeps focus and skips hidden entries', async ({ page }) => {
    await setup(page, wide);
    const fold = list(page).getByTestId('story-not-tied');
    const looseEntry = entry(page, 'lane:board');
    await expect(fold).toHaveAttribute('aria-expanded', 'false');
    await expect(fold.locator('..')).toHaveText('Not tied to a step2');
    expect((await fold.boundingBox())!.height).toBeGreaterThanOrEqual(24);
    await expect(looseEntry).toHaveCount(0);
    await entry(page, step(S.db4b)).focus();
    await page.keyboard.press('End');
    await expect(entry(page, step(S.db4b))).toBeFocused();
    await fold.click();
    await expect(fold).toBeFocused();
    await expect(fold).toHaveAttribute('aria-expanded', 'true');
    await expect(looseEntry).toBeVisible();
    await fold.click();
    await expect(fold).toBeFocused();
    await expect(looseEntry).toHaveCount(0);
  });

  test('a Board index jump to a loose picture opens its fold', async ({ page }) => {
    await setup(page, wide);
    await page.getByRole('button', { name: /^Board index/ }).click();
    const nav = page.getByRole('navigation', { name: 'Board index' });
    await nav.locator('li').filter({ hasText: 'Loose Area picture' }).getByRole('button', { name: /^Loose Area picture Picture/ }).click();
    await expect(node(page, loosePicture.id)).toBeVisible();
    if (!(await list(page).isVisible())) await story(page).getByRole('button', { name: 'All steps' }).click();
    await expect(list(page).getByTestId('story-not-tied')).toHaveAttribute('aria-expanded', 'true');
    await expect(entry(page, 'lane:board')).toHaveAttribute('aria-selected', 'true');
  });

  test('the loose fold and kept step survive a plan refetch', async ({ page }) => {
    const release = await holdPlanEvent(page);
    let current = plan();
    await setup(page, wide, false, () => current);
    const fold = list(page).getByTestId('story-not-tied');
    await entry(page, step(S.db5)).click();
    // Each press lands before the next: on a busy machine the fold press could otherwise beat the step's selection.
    await expect(shownHeading(page)).toHaveAttribute('data-id', step(S.db5));
    await fold.click();
    await expect(fold).toHaveAttribute('aria-expanded', 'true');
    current = { ...current, now: nowOn(S.db6), revision: current.revision + 1 };
    release();
    await expect(entry(page, step(S.db6))).toHaveAccessibleName(/^Now:/);
    await expect(fold).toHaveAttribute('aria-expanded', 'true');
    await expect(entry(page, 'lane:board')).toBeVisible();
    await expect(entry(page, step(S.db5))).toHaveAttribute('aria-selected', 'true');
    await expect(shownHeading(page)).toHaveAttribute('data-id', step(S.db5));
  });

  test('a step that moves to Now live keeps the keyboard on its list entry, and the arrows go on from there', async ({ page }) => {
    const release = await holdPlanEvent(page);
    let current: StoryPlan = plan();
    await setup(page, wide, false, () => current);
    const option = entry(page, step(S.db5));
    await option.click();
    await option.focus();
    await expect(option).toBeFocused();
    // Another client marks the same step as Now: it moves from the open steps to the Now group.
    current = { ...current, now: nowOn(S.db5), revision: current.revision + 1 };
    release();
    await expect(option).toHaveAccessibleName(/^Now:/);
    await expect(option).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(page.locator(':focus')).toHaveAttribute('data-story-entry', /.+/);
    await expect(option).not.toBeFocused();
  });

  test('a step far down a long list that moves to Now live keeps the keyboard, and the list shows it', async ({ page }) => {
    const release = await holdPlanEvent(page);
    let current: StoryPlan = plan();
    current.checkpoints[0]!.steps.push(...Array.from({ length: 24 }, (_, index) => ({
      key: `slong${index}`, text: `AS${index + 30}: A later step numbered ${index + 30}`, done: false,
    })));
    await setup(page, wide, false, () => current);
    const option = entry(page, step('slong23'));
    await option.scrollIntoViewIfNeeded();
    await option.click();
    await option.focus();
    await expect(option).toBeFocused();
    expect(await list(page).evaluate((nav) => nav.scrollTop)).toBeGreaterThan(0);
    current = { ...current, now: nowOn('slong23'), revision: current.revision + 1 };
    release();
    await expect(option).toHaveAccessibleName(/^Now:/);
    await expect(option).toBeFocused();
    await expect(option).toBeInViewport({ ratio: 1 });
  });

  test('moving Now live keeps the arrival step and Space ticks only that step', async ({ page }) => {
    const release = await holdPlanEvent(page);
    let current: StoryPlan = { ...plan(), now: nowOn(S.db5) };
    await setup(page, wide, false, () => current);
    await page.route('**/api/workspace/demo/plan/steps/*/tick', (route) => {
      const key = new URL(route.request().url()).pathname.split('/').at(-2);
      const { done } = route.request().postDataJSON();
      current = { ...current, checkpoints: current.checkpoints.map((cp) => ({ ...cp, steps: cp.steps.map((item) => item.key === key ? { ...item, done } : item) })) };
      return route.fulfill({ json: { message: 'Ticked the step', plan: current } });
    });
    await expect(shownHeading(page)).toHaveAttribute('data-id', step(S.db5));
    const box = story(page).getByTestId(`step-checkbox-${S.db5}`);
    await box.focus();
    await expect(box).toBeFocused();
    current = { ...current, now: nowOn(S.db6) };
    release();
    await expect(entry(page, step(S.db6))).toHaveAccessibleName(/^Now:/);
    const tick = page.waitForRequest('**/api/workspace/demo/plan/steps/*/tick');
    await page.keyboard.press('Space');
    const request = await tick;
    expect(new URL(request.url()).pathname).toBe(`/api/workspace/demo/plan/steps/${S.db5}/tick`);
    expect(request.postDataJSON()).toMatchObject({ done: true });
    await expect(shownHeading(page)).toHaveAttribute('data-id', step(S.db5));
    await expect(box).toBeChecked();
    await expect(entry(page, step(S.db6))).toHaveAccessibleName(/^Now:/);
  });

  test('deleting the focused kept step moves focus to the replacement heading and Space ticks nothing', async ({ page }) => {
    const release = await holdPlanEvent(page);
    let current: StoryPlan = { ...plan(), now: nowOn(S.db6) };
    await setup(page, wide, false, () => current);
    await entry(page, step(S.db5)).click();
    const box = story(page).getByTestId(`step-checkbox-${S.db5}`);
    await box.focus();
    await expect(box).toBeFocused();
    current = { ...current, checkpoints: current.checkpoints.map((cp) => ({ ...cp, steps: cp.steps.filter((item) => item.key !== S.db5) })) };
    release();
    await expect(entry(page, step(S.db5))).toHaveCount(0);
    await expect(shownHeading(page)).toHaveAttribute('data-id', step(S.db6));
    const focusAfterDeletion = await page.evaluate(() => document.activeElement?.getAttribute('data-id'));
    const writes: string[] = [];
    page.on('request', (request) => { if (request.method() === 'POST' && request.url().includes('/api/workspace/demo/plan/')) writes.push(request.url()); });
    await page.keyboard.press('Space');
    expect(writes).toEqual([]);
    expect(focusAfterDeletion).toBe(step(S.db6));
    await expect(shownHeading(page)).toBeFocused();
  });

  test('the second waiting question in the index opens its own text and answer buttons', async ({ page }) => {
    const current = plan();
    const second = decision('What scope should the export cover?', { suggested: ['All reports', 'Current report'] });
    current.checkpoints[0]!.decisions.push(second);
    current.waiting.push(second.key);
    await setup(page, wide, false, () => current);
    await entry(page, 'decision:which-step-does-a-file-belong-to-when-it-is-named-on-two-steps').click();
    await page.getByRole('button', { name: /^Board index/ }).click();
    const nav = page.getByRole('navigation', { name: 'Board index' });
    await nav.getByRole('button', { name: second.question }).click();
    await expect(shownHeading(page)).toHaveText(second.question);
    const view = story(page).locator('[data-story-step]');
    await expect(view.getByRole('button', { name: 'All reports', exact: true })).toBeVisible();
    await expect(view.getByRole('button', { name: 'Current report', exact: true })).toBeVisible();
  });

  test('loaded pictures from Board cards and plan paths have 16:10 picture tiles', async ({ page }) => {
    const current = plan();
    const withPictures = current.checkpoints[0]!.steps.find((item) => item.key === S.db4b)!;
    withPictures.text += `. Pictures: \`${PLAN_PICTURE}\``;
    await page.route('**/api/workspace/demo/files', (route) => route.fulfill({ json: {
      files: [{ path: PLAN_PICTURE, modifiedAt: ago(60), size: PICTURE.length }], truncated: false, errors: [],
    } }));
    await setup(page, wide, false, () => current);
    await showStoryEntry(page, step(S.db4b));
    const tiles = story(page).locator('[data-story-step]').getByRole('region', { name: 'What it looks like' }).locator('[data-board-node]');
    await expect(tiles).toHaveCount(8);
    const cards = tiles.filter({ has: page.getByRole('button', { name: /^Open Area \d/ }) });
    const planPath = tiles.filter({ has: page.getByRole('button', { name: 'Open Plan example' }) });
    await expect(cards).toHaveCount(7);
    await expect(planPath).toHaveCount(1);
    for (const tile of await tiles.all()) {
      await tile.scrollIntoViewIfNeeded();
      const img = tile.locator('img');
      await expect(img).toBeVisible();
      await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
    }
    const ratios = await cards.locator('img').evaluateAll((imgs) => imgs.map((img) => {
      const rect = img.parentElement!.getBoundingClientRect();
      return rect.width / rect.height;
    }));
    for (const ratio of ratios) expect(ratio).toBeCloseTo(1.6, 1);
    const outer = (await planPath.locator('button[data-card-main]').boundingBox())!;
    expect(outer.width / outer.height).toBeCloseTo(1.6, 1);
  });
});

// AS2 uses a separate fixture so the AS1 coverage keeps its original inputs.
for (const size of [SIZES[0], SIZES[1], { ...SIZES[2], name: '1100x800 Split', split: true }]) {
  test(`AS2 groups variants and opens each artifact at ${size.name}`, async ({ page }) => {
    const packet = 'design/packets/db4b-link-files.md';
    const evidence = 'design/evidence/db4b-link-files-2026-11-28';
    const fine = 'design/plans/fine-tuning.md';
    const names = [
      'db4b-editing-1440-board-dark.png', 'db4b-editing-1280-split-light.png', 'db4b-editing-pane-420-dark.png',
      'db4b-docs-header-1440-board-dark.png', 'db4b-docs-header-420-pane-light.png',
      'db4b-conflict-1100-split-dark.png', 'db4b-conflict-1440-board-light.png',
      'db4b-preview-1100-split-light.png', 'db4b-preview-1440-board-dark.png',
      'db4b-upload-1440-board-dark.png', 'hand_drawn_notes.png',
    ];
    const momentCards = names.map((name, i) => ({ ...pictures[0]!,
      id: `00000000-0000-4000-8000-0000000003${String(i).padStart(2, '0')}`,
      path: `board-pictures/${name}`, title: i === 2 ? 'Editing in place' : name,
      pinned: i === 0, at: ago(i === 2 ? 0.1 : 60 + i), updatedAt: ago(i === 2 ? 0.1 : 60 + i),
    }));
    const files = [packet, `${evidence}/README.md`, `${evidence}/review1.md`, `${evidence}/review2.md`, `${evidence}/review3.md`, fine];
    const filesModifiedAt = ago(60);
    let fineReads = 0;
    const current = plan();
    current.checkpoints[0]!.steps.find((part) => part.key === S.db4b)!.text +=
      ` (\`${SHA.slice(0, 7)}\`, pushed, 28 Nov) [details](${evidence}/README.md). Packet: \`${packet}\`. Pictures: \`${momentCards[0]!.path}\`.`;
    await page.clock.install();
    let planReads = 0;
    await setup(page, size, size.split, () => ({ ...current, revision: current.revision + ++planReads }), async () => {
      await page.route('**/api/workspace/demo/board', (route) => route.fulfill({ json: boardFile({ cards: momentCards }) }));
      // The commit is already seen, but the latest variant is still fresh.
      await page.route('**/api/workspace/demo/news', (route) => route.fulfill({ json: whatsNew() }));
      await page.route('**/api/workspace/demo/files', (route) => route.fulfill({ json: { files: [...files, momentCards[0]!.path].map((path) => ({ path, modifiedAt: filesModifiedAt, size: 200 })) } }));
      await page.route('**/api/workspace/demo/documents/preview?*', (route) => {
        const name = new URL(route.request().url()).searchParams.get('name') ?? '';
        if (!files.includes(name)) return route.fallback();
        if (name === fine) fineReads += 1;
        return route.fulfill({ json: { name, kind: 'markdown', content: name === fine
          ? '# Fine tuning\n\n## DB4b leftovers (28 Nov)\n\nTidy the file chooser soon.' : `# Reading ${name}` } });
      });
      await page.route(`**/api/workspace/demo/commits/NexusFlow/${SHA}`, (route) => route.fulfill({ json: {
        repo: 'NexusFlow', sha: SHA, shortSha: SHA.slice(0, 7), author: 'Claude',
        subject: 'feat(board): a file card names its step (DB4b)', body: 'Keep the file at the step that made it.',
        at: ago(40), parents: [], files: [], moreFiles: 0, additions: 0, deletions: 0, pushed: true, forge: null, webUrl: null,
      } satisfies CommitDetail }));
    });
    const finish = entry(page, step(S.db4b));
    await expect(finish).toContainText('6 things shown · 11 pictures');
    await expect(finish).toContainText('1 new since you last looked');
    await finish.click();
    const view = story(page).locator('[data-story-step]');
    const words = view.getByRole('region', { name: 'In the plan' });
    for (const original of ['Packet:', 'Pictures:', 'details', SHA.slice(0, 7)]) await expect(words).toContainText(original);
    const moments = view.getByRole('region', { name: 'What it looks like' });
    await expect(moments.getByRole('heading', { level: 3 })).toHaveText(/What it looks like.*6 things shown · 11 pictures/);
    await expect(moments.getByRole('heading', { level: 4 })).toHaveText(['Editing in place', 'Docs header', 'Conflict', 'Preview', 'Upload', 'Hand drawn notes']);
    const editing = moments.locator('article').filter({ has: page.getByRole('heading', { name: 'Editing in place' }) });
    await expect(editing.getByText('New since you looked', { exact: true })).toHaveCount(1);
    const main = editing.getByRole('button', { name: 'Open Editing in place', exact: true });
    const chip = editing.getByRole('button', { name: '1280 Split · light' });
    await chip.click();
    await expect(chip).toHaveAttribute('aria-pressed', 'true');
    await expect(main).toHaveAccessibleDescription(names[1]!);
    await expect(main.locator('img')).toHaveAttribute('src', new RegExp(names[1]!));
    const previousReads = planReads;
    await page.clock.fastForward(31_000);
    await expect.poll(() => planReads, { timeout: 12_000 }).toBeGreaterThan(previousReads);
    await expect(chip).toHaveAttribute('aria-pressed', 'true');
    await main.focus();
    await page.keyboard.press('Enter');
    const reader = board(page).locator('[data-board-reader]');
    await expect(reader).toContainText(names[1]!);
    await expect(reader).toContainText('3 / 11');
    await page.keyboard.press(']');
    await expect(reader).toContainText('4 / 11');
    await page.keyboard.press('Escape');
    await expect(reader).toHaveCount(0);
    await expect(moments.getByRole('button', { name: 'Open Docs header' })).toBeFocused();
    const made = view.getByRole('region', { name: 'Made in this step' });
    await expect(made.locator('article')).toHaveCount(5);
    await expect(view.getByRole('region', { name: 'Documents', exact: true })).toHaveCount(0);
    await expect(view.getByRole('region', { name: 'Notes, files and commits' })).toHaveCount(0);
    const reviewRow = made.locator('article').filter({ hasText: 'Reviews' });
    await expect(reviewRow.getByRole('button', { name: /^Open review \d$/ })).toHaveText(['1', '2', '3']);
    const reviews = reviewRow.getByRole('group', { name: 'Reviews', exact: true });
    await expect(reviews).toHaveText('1 · 2 · 3');
    await expect(made.getByText('3 reviews', { exact: true })).toHaveCount(0);
    expect(fineReads).toBe(1);
    for (const [name, path] of [
      ['db4b-link-files.md', packet], ['README.md', files[1]!], ['Reviews', files[2]!], ['Open review 1', files[2]!],
      ['Open review 2', files[3]!], ['Open review 3', files[4]!], ['DB4b leftovers', fine],
    ]) {
      const opener = made.getByRole('button', { name: name.startsWith('Open ') ? name : `Open ${name}`, exact: true });
      await opener.click();
      await expect(reader).toContainText(path);
      if (path === fine) await expect(reader.getByRole('heading', { name: 'DB4b leftovers (28 Nov)' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(reader).toHaveCount(0);
      await expect(opener).toBeFocused();
    }
    await made.getByRole('button', { name: /Open feat\(board\)/ }).click();
    await expect(page.getByRole('region', { name: 'Review', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    const fineReadsBeforeStepSwitch = fineReads;
    if (size.columns === 1) await story(page).getByRole('button', { name: 'All steps' }).click();
    await entry(page, step(S.db4c)).click();
    await expect(shownHeading(page)).toContainText('DB4c');
    if (size.columns === 1) await story(page).getByRole('button', { name: 'All steps' }).click();
    await entry(page, step(S.db4b)).click();
    await expect(editing.getByRole('button', { name: '1440 Board · dark' })).toHaveAttribute('aria-pressed', 'true');
    expect(fineReads).toBe(fineReadsBeforeStepSwitch);
    if (size.columns === 2) {
      await page.getByRole('button', { name: /^Board index/ }).click();
      const index = page.getByRole('navigation', { name: 'Board index' });
      await index.getByRole('button', { name: 'Read Editing in place in reader', exact: true }).click();
      await expect(reader).toContainText(names[2]!);
      // Index opens the Area's Reader sequence. Tile presses are step-scoped above.
      await expect(reader).toContainText('/ 13');
      await expect(editing.locator('..')).toHaveAttribute('data-highlighted', 'true');
      await page.keyboard.press('Escape');
      await expect(main).toBeFocused();
      await expect(editing.getByRole('button', { name: '420 pane · dark' })).toHaveAttribute('aria-pressed', 'true');
    }
  });
}

for (const readerOpen of [false, true]) {
  test(`Fix round 1: ${readerOpen ? 'an open leftovers Reader polls the document' : 'the leftovers row refreshes once when the file changes'}`, async ({ page }) => {
    const fine = 'design/plans/fine-tuning.md';
    const heading = 'DB4b leftovers';
    let modifiedAt = '2026-11-28T10:00:00Z';
    let content = readerOpen ? `## ${heading}\n\nBefore the edit.` : '# Fine tuning';
    let reads = 0;
    await page.clock.install();
    await setup(page, SIZES[0], false, plan, async () => {
      await page.route('**/api/workspace/demo/files', (route) => route.fulfill({ json: { files: [{ path: fine, modifiedAt }] } }));
      await page.route('**/api/workspace/demo/documents/preview?*', (route) => {
        if (new URL(route.request().url()).searchParams.get('name') !== fine) return route.fallback();
        reads++;
        return route.fulfill({ json: { name: fine, kind: 'markdown', content } });
      });
    });
    await showStoryEntry(page, step(S.db4b));
    const row = story(page).getByRole('button', { name: `Open ${heading}`, exact: true });
    await expect.poll(() => reads).toBe(1);
    if (readerOpen) {
      await row.click();
      const reader = page.locator('[data-board-reader]');
      await expect(reader.getByText('Before the edit.')).toBeVisible();
      const initialReads = reads;
      content = `## ${heading}\n\nAfter the edit.`;
      await page.clock.fastForward(6_000);
      await expect(reader.getByText('After the edit.')).toBeVisible();
      expect(reads).toBeGreaterThan(initialReads);
    } else {
      await expect(row).toHaveCount(0);
      modifiedAt = '2026-11-28T10:01:00Z';
      content = `## ${heading}\n\nAdded while the Board was open.`;
      const refreshFiles = () => Promise.all([
        page.waitForResponse((response) => response.url().endsWith('/api/workspace/demo/files')),
        page.evaluate(() => window.dispatchEvent(new Event('focus'))),
      ]);
      await refreshFiles();
      await expect(row).toBeVisible();
      await refreshFiles();
      expect(reads).toBe(2);
    }
  });
}

test('Fix round 1: a failed commit picture does not display a broken image', async ({ page }) => {
  const path = 'board-pictures/missing-commit.png';
  const attached = { ...pictures[0]!, path, title: 'Missing commit picture', step: undefined, area: 'checkpoint:csecond' };
  await setup(page, SIZES[0], false, plan, async () => {
    await page.route('**/api/workspace/demo/board', (route) => route.fulfill({ json: boardFile({
      cards: [attached], links: [boardLink(1, `commit:NexusFlow:${SHA}`, attached.id)],
    }) }));
    await page.route('**/api/workspace/demo/documents/file?*', (route) => {
      if (new URL(route.request().url()).searchParams.get('name') !== path) return route.fallback();
      return route.fulfill({ status: 404, body: 'No picture' });
    });
  });
  await showStoryEntry(page, step(S.db4b));
  const thumbnail = story(page).getByRole('region', { name: 'Made in this step' }).getByRole('button', { name: 'View picture: Missing commit picture' });
  await thumbnail.scrollIntoViewIfNeeded();
  const image = thumbnail.locator('img');
  await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth === 0)).toBe(true);
  await expect(image).toBeHidden();
});

test('a kept step stays kept while the list previews another, and contributors open their own sources', async ({ page }) => {
  const summary = 'design/evidence/db4b/README.md';
  const review = 'design/evidence/db4b/review2.md';
  const fix = 'design/evidence/db4b/fix1.md';
  const current = plan();
  current.checkpoints[0]!.steps.find((part) => part.key === S.db4b)!.text += ` [details](${summary})`;
  await setup(page, SIZES[0], false, () => current, async () => {
    await page.route('**/api/workspace/demo/files', (route) => route.fulfill({
      json: { files: [summary, review, fix].map((path) => ({ path, modifiedAt: ago(60), size: 200 })) },
    }));
    await page.route('**/api/workspace/demo/documents/preview?*', (route) => {
      const name = new URL(route.request().url()).searchParams.get('name') ?? '';
      if (![summary, review, fix].includes(name)) return route.fallback();
      const content = name === summary ? [
        '## Build, review and fix history',
        '1. **Build:** GPT-6.2 Sol.',
        '2. **Review round 1:** Gemini 4 Neon. CHANGES REQUESTED, 1 finding.',
        '3. **Fix 1:** Sol. See [fix1.md](fix1.md).',
        '4. **Review round 2 (final):** Claude Opus. ACCEPTED.',
      ].join('\n') : `# Reading ${name}`;
      return route.fulfill({ json: { name, kind: 'markdown', content } });
    });
  });
  const finish = entry(page, step(S.db4b));
  const next = entry(page, step(S.db5));
  await expect(story(page).getByText('5 of 9 steps done', { exact: true })).toBeVisible();
  await openStoryFold(page, 'story-done-earlier');
  await finish.click();
  const contributors = story(page).getByRole('region', { name: 'Who did it' });
  const reader = board(page).locator('[data-board-reader]');
  // Opening the finished step's contributor can dock the Reader and narrow the story.
  const builder = contributors.getByRole('button', { name: 'Build · GPT-6.2 Sol', exact: true });
  await builder.click();
  await expect(reader).toContainText(summary);
  await page.keyboard.press('Escape');
  await expect(reader).toHaveCount(0);
  await expect(builder).toBeFocused();
  await next.click();
  await expect(shownHeading(page)).toContainText('DB5');
  await expect(next).toHaveAttribute('aria-selected', 'true');
  await entry(page, step(S.db4b)).hover();
  await expect(shownHeading(page)).toContainText(DB4B_HEADING);
  await expect(next).toHaveAttribute('aria-selected', 'true');
  await finish.click();
  await expect(finish).toHaveAttribute('aria-selected', 'true');

  await expect(contributors.getByRole('button', { name: `Commit · Claude · ${SHA.slice(0, 7)}` })).toBeVisible();
  for (const [name, path] of [
    ['Build · GPT-6.2 Sol', summary], ['Review 1 · Gemini 4 Neon · Changes requested · 1 finding', summary],
    ['Fix 1 · Sol', fix], ['Review 2 · Claude Opus · Accepted', review],
  ]) {
    const opener = contributors.getByRole('button', { name, exact: true });
    await opener.focus();
    await page.keyboard.press('Enter');
    await expect(reader).toContainText(path);
    await page.keyboard.press('Escape');
    await expect(reader).toHaveCount(0);
    await expect(opener).toBeFocused();
  }
  await next.click();
  await expect(contributors).toHaveCount(0);
});

test('a focused contributor stays in place while its evidence README refreshes', async ({ page }) => {
  const summary = 'design/evidence/db4b/README.md';
  const current = plan();
  current.checkpoints[0]!.steps.find((part) => part.key === S.db4b)!.text += ` [details](${summary})`;
  let modifiedAt = '2026-11-28T10:00:00Z';
  let actor = 'GPT-6.2 Sol';
  let refreshStarted = false;
  let finishRefresh = () => {};
  const refreshing = new Promise<void>((resolve) => { finishRefresh = resolve; });

  await setup(page, SIZES[0], false, () => current, async () => {
    await page.route('**/api/workspace/demo/files', (route) => route.fulfill({ json: { files: [{ path: summary, modifiedAt }] } }));
    await page.route('**/api/workspace/demo/documents/preview?*', async (route) => {
      if (new URL(route.request().url()).searchParams.get('name') !== summary) return route.fallback();
      if (actor !== 'GPT-6.2 Sol') {
        refreshStarted = true;
        await refreshing;
      }
      return route.fulfill({ json: { name: summary, kind: 'markdown', content: `# DB4b\n- **Built by:** ${actor}.\n` } });
    });
  });
  const contributors = story(page).getByRole('region', { name: 'Who did it' });
  await showStoryEntry(page, step(S.db4b));
  const builder = contributors.getByRole('button', { name: 'Build · GPT-6.2 Sol', exact: true });
  await builder.focus();
  modifiedAt = '2026-11-28T10:01:00Z';
  actor = 'Gemini 4 Hydrogen';
  try {
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect.poll(() => refreshStarted).toBe(true);
    await expect(builder).toBeFocused();
  } finally {
    finishRefresh();
  }
  await expect(contributors.getByRole('button', { name: 'Build · Gemini 4 Hydrogen', exact: true })).toBeFocused();
});
