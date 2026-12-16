import { routeWorkspaceDocumentReferences, showStoryCard } from './boardHelpers';
import type { Page } from '@playwright/test';
import { test, expect, rememberTerminalChoices } from './fixtures';
import { boardFile, boardFileCard, checkpoint, planFile, step, whatsNew } from './planData';

/**
 * The reader keeps a trail: following a picture, a plan path or a link from inside it is a step deeper, and Back, Alt+Left and
 * Escape return one step to the place as it was left. Everything is faked, and every write is refused.
 * The trails here start from a page of the Board ("Write the CSV writer", a markdown file card): commits no longer open in the reader,
 * they open in the Code window (see board-commits.spec.ts), so a commit is no longer a place of the trail.
 */
const workspace = { id: 'demo', branchName: 'demo', name: 'Reports CSV export', description: 'Add CSV export', repos: [], assistants: [], workspacePath: '/tmp/demo', createdAt: '2026-10-01T00:00:00Z' };
test.use({ workspacesData: [[workspace], { option: true }], sidebarDocked: false });

const SHA2 = 'b82e3f1d5e6c2345678901234567890123456789';
const SHA = 'a91f2e0c4d5b1234567890123456789012345678';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
/** The place the trails start from: a page of the Board with links to the plan, to two pictures, and a long text that makes it scroll. */
const ORIGIN = 'Write the CSV writer';
const START_TEXT = [
  '# Write the CSV writer',
  '',
  'See [Reports export to CSV](PLAN.md). Pictures: [export.png](board-pictures/export.png) and [Other picture](board-pictures/other.png).',
  '',
  ...Array.from({ length: 200 }, (_, i) => `Line ${i + 1} of a long page that makes the reader scroll.`),
].join('\n');
const DOCS: Record<string, string> = {
  'start-here.md': START_TEXT,
  'second-note.md': '# Second note\n\nThe card after the first one.',
  'PLAN.md': '# The plan\n\nSee [the notes](docs/notes.md) and [the picture](board-pictures/export.png).',
  'docs/notes.md': '# The notes\n\nOpen [the picture](board-pictures/other.png) or go [deeper](deep.md).',
  'docs/deep.md': '# The deep page\n\nLink to [the deep page](deep.md) again.',
};

let writes: string[] = [];
test.beforeEach(async ({ page }) => {
  await rememberTerminalChoices(page, ['demo']);
  writes = [];
  await routeWorkspaceDocumentReferences(page, () => [...Object.keys(DOCS), 'board-pictures/export.png', 'board-pictures/other.png', 'docs/board-pictures/other.png'], workspace.workspacePath);
  await page.route('**/api/terminals/bootstrap', (route) => route.fulfill({ json: { token: 't', expiresAt: Date.now() + 300_000 } }));
  await page.route('**/api/terminals/*/status', (route) => route.fulfill({ json: { available: true, sessions: [], targets: [] } }));
  await page.route('**/api/workspace/*/sessions', (route) => route.fulfill({ json: { sessions: [] } }));
  await page.route('**/api/workspace/demo/plan', (route) => route.fulfill({
    json: planFile({
      title: 'Reports CSV export',
      checkpoints: [checkpoint('Reports export to CSV', { steps: [
        step(`Write the CSV writer (${SHA.slice(0, 12)}). Pictures: \`board-pictures/export.png\`, \`board-pictures/other.png\``, true),
        step(`Background job queue for large exports (${SHA2.slice(0, 12)})`),
      ] })],
    }),
  }));
  await page.route('**/api/workspace/demo/work', (route) => route.fulfill({ json: { guidance: { version: 1, revision: 1, workType: 'feature', size: 'standard', assignment: { stage: 'implement', objective: '', expectedOutput: '', stopCondition: '' }, documents: [] }, lifecycle: null, assignment: '', sharedDocuments: [] } }));
  await page.route('**/api/workspace/demo/news', (route) => route.fulfill({
    json: whatsNew({
      commits: [{
        repo: 'billing',
        more: 0,
        commits: [
          { sha: SHA, author: 'Anna', subject: 'A commit of the Area', at: new Date(Date.now() - 30 * 60_000).toISOString() },
          { sha: SHA2, author: 'Anna', subject: 'Another commit of the Area', at: new Date(Date.now() - 30 * 60_000).toISOString() },
        ],
      }],
    }),
  }));
  await page.route('**/api/workspace/demo/board', (route) => route.fulfill({
    json: boardFile({ cards: [
      boardFileCard(2, 'board-pictures/other.png', { title: 'Other picture', at: new Date(Date.now() - 30 * 60_000).toISOString() }),
      boardFileCard(1, 'start-here.md', { title: ORIGIN, at: new Date(Date.now() - 20 * 60_000).toISOString() }),
      boardFileCard(3, 'second-note.md', { title: 'Second note', at: new Date(Date.now() - 10 * 60_000).toISOString() }),
    ] }),
  }));
  await page.route('**/api/workspace/demo/documents/preview?*', (route) => {
    const name = new URL(route.request().url()).searchParams.get('name') ?? '';
    if (name.endsWith('.png')) return route.fulfill({ json: { name, kind: 'image', size: PNG.length, modifiedAt: new Date().toISOString() } });
    const content = DOCS[name];
    return content ? route.fulfill({ json: { name, kind: 'markdown', content, size: content.length, modifiedAt: new Date().toISOString() } }) : route.fulfill({ status: 404, json: { error: 'Not found' } });
  });
  await page.route('**/api/workspace/demo/documents/file?*', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: PNG }));
  await page.route('**/api/**', (route) => {
    const method = route.request().method();
    if (method === 'GET' || method === 'HEAD' || new URL(route.request().url()).pathname.startsWith('/api/terminals/')) return route.fallback();
    writes.push(`${method} ${new URL(route.request().url()).pathname}`);
    return route.fulfill({ status: 500, json: { error: 'writes are refused in this spec' } });
  });
  await page.routeWebSocket('**/ws/terminal', () => undefined);
});
test.afterEach(() => { expect(writes, 'no test here may write').toEqual([]); });

const board = (page: Page) => page.getByRole('region', { name: 'Board', exact: true });
const reader = (page: Page) => board(page).getByRole('region', { name: 'Reader', exact: true });
const title = (page: Page, name: string) => reader(page).getByRole('heading', { name, level: 2, exact: true });
const backButton = (page: Page, label: string) => reader(page).getByRole('button', { name: `Back to ${label}`, exact: true });
const anyBack = (page: Page) => reader(page).getByRole('button', { name: /^Back to /, });
const originCard = (page: Page) => board(page).locator('#board-area').getByRole('article', { name: ORIGIN, exact: true });
const originButton = (page: Page) => originCard(page).getByRole('button', { name: `Open ${ORIGIN}`, exact: true });
const scroller = (page: Page) => reader(page).locator('div.overflow-auto, div.overflow-y-auto').first();

const surroundingScroll = (page: Page) => page.evaluate(() => ({
  window: window.scrollY,
  board: Array.from(document.querySelectorAll('#board-area [data-area-story] nav, #board-area [data-story-view]'), el => el.scrollTop),
  chat: Array.from(document.querySelectorAll('[aria-label="CLI Chat"], [aria-label="CLI Chat"] [data-slash-owner]'), el => el.scrollTop),
}));

async function open(page: Page, mode: 'board' | 'split', layout: 'large' | 'side' | 'default') {
  await page.addInitScript((value) => {
    localStorage.setItem('contextspace_board_nav_open_v1', 'closed');
    localStorage.setItem('contextspace_chat_layout_v1', JSON.stringify({ hidden: false, percent: 50 }));
    if (value !== 'default') localStorage.setItem('contextspace_board_reader_layout_v1', value);
  }, layout);
  await page.goto('/#/workspaces/demo/board');
  await page.getByTestId(`view-mode-${mode}`).click();
  await expect(page.getByTestId(`view-mode-${mode}`)).toHaveAttribute('aria-pressed', 'true');
  await page.locator('.board-overview-plane button.board-area').first().click();
  await expect(page.getByRole('button', { name: 'Board ›', exact: true })).toBeVisible();
  await showStoryCard(page, originButton(page)); // AS1: the card is shown with the entry of the Area's story that holds it
  await expect(originButton(page)).toBeVisible();
}
const openCommitAndPicture = async (page: Page) => {
  await originButton(page).click();
  await expect(title(page, 'Write the CSV writer')).toBeVisible();
  await expect(anyBack(page)).toHaveCount(0);
  await reader(page).getByRole('link', { name: 'export.png', exact: true }).click();
  await expect(title(page, 'export.png')).toBeVisible();
};

for (const size of [{ width: 1280, height: 800, mode: 'split' as const }, { width: 1100, height: 700, mode: 'split' as const }, { width: 1440, height: 900, mode: 'board' as const }]) {
  test.describe(`first document open at ${size.width} in ${size.mode}`, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    test('opens large in the Board, scrolls where the pointer was left, and keeps the trail and focus', async ({ page }) => {
      const firstText = [
        START_TEXT,
        '',
        '<!-- hide this comment across',
        'more than one line -->',
        '',
        '`<!-- a code literal -->`',
        '',
        '| Workspace | First repository | Second repository | Third repository | Verification |',
        '| --- | --- | --- | --- | --- |',
        '| /long/workspace/first | /long/workspace/second | /long/workspace/third | /long/workspace/fourth | npm run verify |',
      ].join('\n');
      await page.route('**/api/workspace/demo/documents/preview?*', route => {
        const name = new URL(route.request().url()).searchParams.get('name');
        return name === 'start-here.md'
          ? route.fulfill({ json: { name, kind: 'markdown', content: firstText } })
          : route.fallback();
      });
      await open(page, size.mode, 'default');
      await originButton(page).click();
      const opened = reader(page);
      const area = opened.locator('xpath=..');
      const scroll = opened.locator('[data-document-scroll]');
      await expect(opened.getByRole('heading', { level: 1, name: ORIGIN })).toBeVisible();
      await expect(title(page, ORIGIN)).toBeFocused();
      const [boardBox, areaBox, openedBox] = await Promise.all([board(page).boundingBox(), area.boundingBox(), opened.boundingBox()]);
      expect(openedBox!.width).toBeGreaterThan(areaBox!.width * 0.95);
      expect(openedBox!.height).toBeGreaterThan(areaBox!.height * 0.93);
      expect(openedBox!.x + openedBox!.width).toBeLessThanOrEqual(boardBox!.x + boardBox!.width + 1);
      if (size.mode === 'split') {
        const chat = page.getByRole('region', { name: 'CLI Chat', exact: true });
        await expect(chat).toBeVisible();
        expect(openedBox!.x + openedBox!.width).toBeLessThanOrEqual((await chat.boundingBox())!.x + 1);
      }
      const surroundings = await surroundingScroll(page);
      await page.mouse.wheel(0, 340);
      await expect.poll(() => scroll.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
      expect(await surroundingScroll(page)).toEqual(surroundings);
      const afterOpen = await scroll.evaluate(el => el.scrollTop);

      // The title/header is also a possible destination of the unmoved pointer.
      const header = (await opened.locator('header').boundingBox())!;
      await page.mouse.move(header.x + header.width / 2, header.y + 2);
      await page.mouse.wheel(0, 340);
      await expect.poll(() => scroll.evaluate(el => el.scrollTop)).toBeGreaterThan(afterOpen);
      expect(await surroundingScroll(page)).toEqual(surroundings);

      const table = opened.getByRole('region', { name: 'Markdown table' });
      if (size.mode === 'split') {
        expect(await table.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
        await table.hover();
        const topAtTable = await scroll.evaluate(el => el.scrollTop);
        await page.mouse.wheel(280, 0);
        await expect.poll(() => table.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
        expect(await scroll.evaluate(el => el.scrollTop)).toBe(topAtTable);
        expect(await surroundingScroll(page)).toEqual(surroundings);
      }
      const beforeLink = await scroll.evaluate(el => el.scrollTop);
      await expect(opened.getByText(/hide this comment|more than one line/)).toHaveCount(0);
      await expect(opened.getByText('<!-- a code literal -->')).toHaveCount(1);

      await opened.getByRole('link', { name: 'Reports export to CSV', exact: true }).evaluate((el: HTMLElement) => el.click());
      await expect(title(page, 'PLAN.md')).toBeVisible();
      await backButton(page, ORIGIN).click();
      await expect.poll(() => scroll.evaluate(el => el.scrollTop)).toBe(beforeLink);
      await page.keyboard.press('Escape');
      await expect(opened).toHaveCount(0);
      await expect(originButton(page)).toBeFocused();
    });
  });

  for (const layout of ['large', 'side'] as const) {
    test.describe(`${size.width}x${size.height} in ${size.mode}, reader ${layout === 'large' ? 'as a window' : 'docked'}`, () => {
      test.use({ viewport: { width: size.width, height: size.height } });
      test.beforeEach(async ({ page }) => open(page, size.mode, layout));

      test('Back and Escape return to the page as it was left, scroll included; a second Escape closes and the card has the keyboard', async ({ page }) => {
        await originButton(page).click();
        await expect(title(page, ORIGIN)).toBeVisible();
        // The header arrives before the preview; wait for a scrollable page before setting its place.
        await expect.poll(() => scroller(page).evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThanOrEqual(160);
        await scroller(page).evaluate((el) => { el.scrollTop = 160; el.dispatchEvent(new Event('scroll')); });
        await expect.poll(() => scroller(page).evaluate((el) => el.scrollTop)).toBeGreaterThan(100);
        const left = await scroller(page).evaluate((el) => el.scrollTop);

        // A real click would scroll the link into view first, and then that is the place to come back to, so press it where it is
        await reader(page).getByRole('link', { name: 'export.png', exact: true }).evaluate((el: HTMLElement) => el.click());
        await expect(title(page, 'export.png')).toBeVisible();
        const back = backButton(page, ORIGIN);
        await expect(back).toBeVisible();
        await expect(back).toHaveAttribute('title', new RegExp(`Back to ${ORIGIN}`));
        expect((await back.boundingBox())!.height).toBeGreaterThanOrEqual(24);
        expect(await back.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(12);
        await expect(back).toContainText(ORIGIN);
        // the page's card stays lit, not the picture followed
        await expect(originCard(page)).toHaveAttribute('aria-current', 'true');

        const restored = async () => {
          await expect(title(page, ORIGIN)).toBeVisible();
          await expect.poll(() => scroller(page).evaluate((el) => el.scrollTop)).toBeGreaterThanOrEqual(left - 2);
          await expect(anyBack(page)).toHaveCount(0);
        };
        await back.click();
        await restored();

        // Escape does the same step, and the second one closes
        await reader(page).getByRole('link', { name: 'export.png', exact: true }).evaluate((el: HTMLElement) => el.click());
        await expect(title(page, 'export.png')).toBeVisible();
        await page.keyboard.press('Escape');
        await restored();
        await page.keyboard.press('Escape');
        await expect(reader(page)).toHaveCount(0);
        await expect(originButton(page)).toBeFocused();
      });

      test('the close button and a press on the board from the picture close everything', async ({ page }) => {
        await openCommitAndPicture(page);
        await reader(page).getByRole('button', { name: 'Close', exact: true }).click();
        await expect(reader(page)).toHaveCount(0);
        await expect(originCard(page)).toBeVisible();
        await expect(originButton(page)).toBeFocused();
        // reopening starts clean: no trail
        await originButton(page).click();
        await expect(title(page, 'Write the CSV writer')).toBeVisible();
        await expect(anyBack(page)).toHaveCount(0);

        await reader(page).getByRole('link', { name: 'export.png', exact: true }).click();
        await expect(title(page, 'export.png')).toBeVisible();
        // a press on the board (the empty corner of the Area, or the dimmed board round the window) closes it all
        // (where the reader covers the Area, the strip left of it is the board too)
        const area = (await page.locator('#board-area').boundingBox())!;
        const shown = (await reader(page).boundingBox())!;
        const inside = (x: number, y: number) => x >= shown.x && x <= shown.x + shown.width && y >= shown.y && y <= shown.y + shown.height;
        const pane = (await board(page).boundingBox())!;
        const candidates: Array<[number, number]> = [
          [area.x + 6, area.y + area.height - 6],
          [shown.x - 5, shown.y + shown.height / 2],
          [shown.x + shown.width / 2, shown.y + shown.height + 5],
        ];
        const [x, y] = candidates.find(([cx, cy]) => !inside(cx, cy) && cx > pane.x && cx < pane.x + pane.width && cy > pane.y && cy < pane.y + pane.height)!;
        await page.mouse.click(x, y);
        await expect(reader(page)).toHaveCount(0);
        // the press also does its own thing (a press on the Area header steps out of the Area): step in again if it did
        const areaButton = page.locator('.board-overview-plane button.board-area').first();
        const stepOut = page.getByRole('button', { name: 'Board ›', exact: true });
        await expect.poll(async () => (await originButton(page).isVisible()) || !(await stepOut.isVisible())).toBe(true);
        if (!(await originButton(page).isVisible())) {
          if (!(await stepOut.isVisible())) await areaButton.click();
          await showStoryCard(page, originButton(page)); // AS1: shown with the entry of the story that holds it (the press may have kept another entry)
          await expect(originButton(page)).toBeVisible();
        }
        await originButton(page).click();
        await expect(title(page, 'Write the CSV writer')).toBeVisible();
        await expect(anyBack(page)).toHaveCount(0);
      });

      test('three deep through links in documents and back twice, by the button and by Alt+Left', async ({ page }) => {
        await originButton(page).click();
        await reader(page).getByRole('link', { name: /Reports export to CSV/ }).click();
        await expect(title(page, 'PLAN.md')).toBeVisible();
        await expect(backButton(page, ORIGIN)).toBeVisible();
        await reader(page).getByRole('link', { name: 'the notes', exact: true }).click();
        await expect(title(page, 'notes.md')).toBeVisible();
        await expect(backButton(page, 'PLAN.md')).toBeVisible();
        await reader(page).getByRole('link', { name: 'deeper', exact: true }).click();
        await expect(title(page, 'deep.md')).toBeVisible();
        await expect(backButton(page, 'notes.md')).toBeVisible();
        const address = page.url();
        await backButton(page, 'notes.md').click();
        await expect(title(page, 'notes.md')).toBeVisible();
        await page.keyboard.press('Alt+ArrowLeft');
        await expect(title(page, 'PLAN.md')).toBeVisible();
        await expect(backButton(page, ORIGIN)).toBeVisible();
        await expect(page).toHaveURL(address);
        await page.keyboard.press('Alt+ArrowLeft');
        await expect(title(page, 'Write the CSV writer')).toBeVisible();
        await expect(anyBack(page)).toHaveCount(0);
        // with no trail Alt+Left is no Back
        await page.keyboard.press('Alt+ArrowLeft');
        await expect(reader(page)).toBeVisible();
      });

      test('a link to the place already shown adds nothing to the trail', async ({ page }) => {
        await originButton(page).click();
        await reader(page).getByRole('link', { name: /Reports export to CSV/ }).click();
        await expect(title(page, 'PLAN.md')).toBeVisible();
        await reader(page).getByRole('link', { name: 'the notes', exact: true }).click();
        await expect(title(page, 'notes.md')).toBeVisible();
        await reader(page).getByRole('link', { name: 'deeper', exact: true }).click();
        await expect(title(page, 'deep.md')).toBeVisible();
        await expect(backButton(page, 'notes.md')).toBeVisible();
        // Follow a link to the place already shown (deep.md itself)
        await reader(page).getByRole('link', { name: 'the deep page', exact: true }).click();
        await expect(title(page, 'deep.md')).toBeVisible();
        // Nothing added to trail: Back still says notes.md, and one Escape goes to notes.md
        await expect(backButton(page, 'notes.md')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(title(page, 'notes.md')).toBeVisible();
      });

      test('] from a followed picture (not a card) goes to the card after the origin and starts a new trail', async ({ page }) => {
        await openCommitAndPicture(page);
        await expect(anyBack(page)).toBeVisible();
        // The followed picture is not a card: the counter stays on the origin card ("2 / 3") and Next points to the card after it ("Second note")
        const navigation = reader(page).getByRole('group', { name: 'Item navigation' });
        await expect(navigation.getByText('2 / 3')).toBeVisible();
        const next = navigation.getByRole('button', { name: 'Next: Second note (] or Alt+→)', exact: true });
        await expect(next).toBeEnabled();
        await page.keyboard.press(']');
        await expect(title(page, 'Second note')).toBeVisible();
        await expect(anyBack(page)).toHaveCount(0);
        await expect(navigation.getByText('3 / 3')).toBeVisible();
        // one Escape closes the reader now
        await page.keyboard.press('Escape');
        await expect(reader(page)).toHaveCount(0);
      });

      test('following a file that is a registered card keeps counter, origin lit, and next on origin card', async ({ page }) => {
        await originButton(page).click();
        await expect(title(page, 'Write the CSV writer')).toBeVisible();
        // Follow link to Other picture, which IS a registered card in this area (card 1)
        await reader(page).getByRole('link', { name: 'Other picture', exact: true }).click();
        await expect(title(page, 'Other picture')).toBeVisible();
        await expect(backButton(page, ORIGIN)).toBeVisible();
        // Position and next/previous stay on origin card ("2 / 3"), origin card stays lit
        const navigation = reader(page).getByRole('group', { name: 'Item navigation' });
        await expect(navigation.getByText('2 / 3')).toBeVisible();
        await expect(originCard(page)).toHaveAttribute('aria-current', 'true');
        const next = navigation.getByRole('button', { name: 'Next: Second note (] or Alt+→)', exact: true });
        await expect(next).toBeEnabled();
        // Pressing ] moves to the card after origin (Second note) and starts a clean trail
        await page.keyboard.press(']');
        await expect(title(page, 'Second note')).toBeVisible();
        await expect(anyBack(page)).toHaveCount(0);
        await expect(navigation.getByText('3 / 3')).toBeVisible();
      });

      test('Back from a page scrolled to the top restores 0 and wins over mount scrollIntoView', async ({ page }) => {
        await originButton(page).click();
        await expect(title(page, ORIGIN)).toBeVisible();

        // Scroll the page down, then back to the top
        await scroller(page).evaluate((el) => {
          el.scrollTop = 160;
          el.dispatchEvent(new Event('scroll'));
          el.scrollTop = 0;
          el.dispatchEvent(new Event('scroll'));
        });
        await expect.poll(() => scroller(page).evaluate((el) => el.scrollTop)).toBe(0);

        // Follow link to picture
        // A real click would scroll the link into view first, and then that is the place to come back to, so press it where it is
        await reader(page).getByRole('link', { name: 'export.png', exact: true }).evaluate((el: HTMLElement) => el.click());
        await expect(title(page, 'export.png')).toBeVisible();

        // Step back to the page
        await backButton(page, ORIGIN).click();
        await expect(title(page, ORIGIN)).toBeVisible();
        // A saved 0 must restore 0 and win over the mount scrollIntoView
        await expect.poll(() => scroller(page).evaluate((el) => el.scrollTop)).toBe(0);
      });

      test('with a reader open on active Board, Alt+Left with no trail and no previous card stays in the app and prevents default', async ({ page }) => {
        // Open Other picture, which is card 1 of 3 (it has no previous card)
        const otherCard = board(page).locator('#board-area').getByRole('article', { name: 'Other picture' });
        await otherCard.getByRole('button', { name: 'Open Other picture', exact: true }).click();
        await expect(title(page, 'Other picture')).toBeVisible();
        await expect(anyBack(page)).toHaveCount(0);
        // Track whether default was prevented
        await page.evaluate(() => {
          (window as unknown as { lastAltLeftPrevented?: boolean }).lastAltLeftPrevented = false;
          window.addEventListener('keydown', (e) => {
            if (e.altKey && e.key === 'ArrowLeft') {
              (window as unknown as { lastAltLeftPrevented?: boolean }).lastAltLeftPrevented = e.defaultPrevented;
            }
          });
        });
        await page.keyboard.press('Alt+ArrowLeft');
        // Alt+Left always stays in the app: preventDefault is called and does nothing
        const prevented = await page.evaluate(() => (window as unknown as { lastAltLeftPrevented?: boolean }).lastAltLeftPrevented);
        expect(prevented).toBe(true);
        await expect(title(page, 'Other picture')).toBeVisible();
        await expect(page).toHaveURL(/#\/workspaces\/demo\/board$/);
      });

      test('hidden reader does not take Alt+Left, [ or ] when Board section is inactive', async ({ page }) => {
        await openCommitAndPicture(page);
        await expect(backButton(page, ORIGIN)).toBeVisible();

        // Navigate away to another section
        const nav = page.getByRole('navigation', { name: 'Workspace' });
        await nav.getByRole('link', { name: 'Overview' }).click();
        await expect(board(page)).toBeHidden();

        // While hidden, press Alt+Left, [, ]
        await page.keyboard.press('Alt+ArrowLeft');
        await page.keyboard.press('[');
        await page.keyboard.press(']');

        // Navigate back to Board
        await nav.getByRole('link', { name: 'Board' }).click();
        await expect(board(page)).toBeVisible();

        // The reader is still on the picture with the trail intact
        await expect(title(page, 'export.png')).toBeVisible();
        await expect(backButton(page, ORIGIN)).toBeVisible();
      });

      test('reopening the same page from the index starts a clean trail with no old scroll', async ({ page }) => {
        // Open the index
        await page.getByRole('button', { name: /^Board index/ }).first().click();
        const readInReader = page.getByRole('button', { name: `Read ${ORIGIN} in reader`, exact: true });
        await expect(readInReader).toBeVisible();

        // Open the page from the index and scroll down
        await readInReader.click();
        await expect(title(page, ORIGIN)).toBeVisible();
        await scroller(page).evaluate((el) => {
          el.scrollTop = 150;
          el.dispatchEvent(new Event('scroll'));
        });
        await expect.poll(() => scroller(page).evaluate((el) => el.scrollTop)).toBeGreaterThan(100);

        // Close the reader
        await reader(page).getByRole('button', { name: 'Close', exact: true }).click();
        await expect(reader(page)).toHaveCount(0);

        // Reopen the SAME page from the index (which reuses the memoized target)
        const indexBtn = page.getByRole('button', { name: /^Board index/ }).first();
        if (!(await readInReader.isVisible())) {
          await indexBtn.click();
        }
        await expect(readInReader).toBeVisible();
        await readInReader.click();
        await expect(title(page, ORIGIN)).toBeVisible();

        // Newly opened trail starts clean: scroll is 0, no Back button
        await expect.poll(() => scroller(page).evaluate((el) => el.scrollTop)).toBe(0);
        await expect(anyBack(page)).toHaveCount(0);
      });

      test('full screen on the picture: Escape leaves full screen, then steps back, then closes', async ({ page }) => {
        await openCommitAndPicture(page);
        await reader(page).getByRole('button', { name: 'Full screen', exact: true }).click();
        const full = page.locator('[data-board-reader-fullscreen]');
        await expect(full).toBeVisible();
        await expect(full.getByRole('button', { name: `Back to ${ORIGIN}`, exact: true })).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(full).toHaveCount(0);
        await expect(title(page, 'export.png')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(title(page, 'Write the CSV writer')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(reader(page)).toHaveCount(0);
      });

      test('the Code window open keeps Escape and Alt+Left away from the reader', async ({ page }) => {
        await openCommitAndPicture(page);
        await page.evaluate(() => {
          const backdrop = document.createElement('div');
          backdrop.setAttribute('data-code-window-backdrop', '');
          backdrop.id = 'fake-code-window';
          const inner = document.createElement('div');
          inner.setAttribute('data-code-window', '');
          backdrop.append(inner);
          document.body.append(backdrop);
        });
        await page.keyboard.press('Escape');
        await page.keyboard.press('Alt+ArrowLeft');
        await expect(title(page, 'export.png')).toBeVisible();
        await page.evaluate(() => document.getElementById('fake-code-window')?.remove());
        await page.keyboard.press('Alt+ArrowLeft');
        await expect(title(page, 'Write the CSV writer')).toBeVisible();
      });
    });
  }
}


test.describe('reader layout readiness', () => {
  test.use({ viewport: { width: 1100, height: 700 } });

  test('Back restores a page whose content becomes tall after more than 30 frames', async ({ page }) => {
    await open(page, 'split', 'side');
    await originButton(page).click();
    await expect.poll(() => scroller(page).evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThanOrEqual(160);
    await scroller(page).evaluate((el) => { el.scrollTop = 160; el.dispatchEvent(new Event('scroll')); });
    await expect.poll(() => scroller(page).evaluate((el) => el.scrollTop)).toBe(160);
    await reader(page).getByRole('link', { name: 'export.png', exact: true }).evaluate((el: HTMLElement) => el.click());
    await expect(title(page, 'export.png')).toBeVisible();
    // Model late preview/layout without a wall-clock sleep. The saved page cannot scroll until its content is drawn.
    const delayed = await page.addStyleTag({ content: '[data-reader-doc="file::start-here.md"] :is(.overflow-auto, .overflow-y-auto) > * { display: none !important; }' });
    await backButton(page, ORIGIN).click();
    await expect(title(page, ORIGIN)).toBeVisible();
    await expect.poll(() => scroller(page).evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);
    await page.evaluate(() => new Promise<void>((resolve) => {
      let frames = 0;
      const next = () => { if (++frames > 40) resolve(); else requestAnimationFrame(next); };
      requestAnimationFrame(next);
    }));
    await delayed.evaluate((el) => el.remove());
    await expect.poll(() => scroller(page).evaluate((el) => el.scrollTop)).toBeGreaterThanOrEqual(158);
  });

  for (const intent of ['wheel', 'pointerdown', 'keydown', 'click']) {
    test(`a pending scroll restore yields to ${intent} before late content arrives`, async ({ page }) => {
      await open(page, 'split', 'side');
      await originButton(page).click();
      await expect.poll(() => scroller(page).evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThanOrEqual(160);
      await scroller(page).evaluate((el) => { el.scrollTop = 160; el.dispatchEvent(new Event('scroll')); });
      await reader(page).getByRole('link', { name: 'export.png', exact: true }).evaluate((el: HTMLElement) => el.click());
      await expect(title(page, 'export.png')).toBeVisible();
      const delayed = await page.addStyleTag({ content: '[data-reader-doc="file::start-here.md"] :is(.overflow-auto, .overflow-y-auto) > * { display: none !important; }' });
      await backButton(page, ORIGIN).click();
      await expect(title(page, ORIGIN)).toBeVisible();
      await expect.poll(() => scroller(page).evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);
      await scroller(page).dispatchEvent(intent);
      await delayed.evaluate((el) => el.remove());
      await expect.poll(() => scroller(page).evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThanOrEqual(160);
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      expect(await scroller(page).evaluate((el) => el.scrollTop)).toBe(0);
      // After cancellation it records and respects the person's new place, too.
      await scroller(page).evaluate((el) => { el.scrollTop = 80; el.dispatchEvent(new Event('scroll')); });
      await expect.poll(() => scroller(page).evaluate((el) => el.scrollTop)).toBe(80);
    });
  }

  test('a narrow reader keeps its title and all header controls visible', async ({ page }) => {
    await open(page, 'split', 'side');
    await originButton(page).click();
    await expect(title(page, ORIGIN)).toBeVisible();
    await reader(page).evaluate((el: HTMLElement) => { el.style.width = '260px'; });
    await expect(title(page, ORIGIN)).toBeVisible();
    expect((await title(page, ORIGIN).boundingBox())!.width).toBeGreaterThanOrEqual(100);
    for (const name of ['More actions', 'Full screen', 'Close']) await expect(reader(page).getByRole('button', { name, exact: true })).toBeVisible();
    await expect(reader(page).getByRole('group', { name: 'Item navigation' })).toBeVisible();
    expect(await reader(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  });
});

test('opens the workspace conversation when no terminal was chosen', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('contextspace_floating_chat_state_v1', '{}'));
  await page.goto('/#/workspaces/demo/chat');
  await expect(page.getByRole('region', { name: 'Conversation', exact: true })).toBeVisible();
  await expect(page.locator('.xterm')).toHaveCount(0);
});
