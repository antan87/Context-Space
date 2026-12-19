import { test, expect, type Page } from './fixtures';
import { boardFile, boardNote, checkpoint, planFile, step, whatsNew } from './planData';
import { openSessionHistory, boardIn } from './workspaceMenu.js';

/**
 * Review beside the conversation: the chat and the code side by side, one button to give the code the whole width and one to bring the
 * chat back, a line saying which repository, branch and worktree the open file is in, a tab per open file (named by its repository), an
 * unchanged file opened to read without losing the diff, and a question from the agent that is never out of reach.
 * Everything is faked and every write is refused: nothing in this file may commit, push, revert or sync.
 */
const workspace = { id: 'demo', branchName: 'demo', name: 'Reports CSV export', description: 'Add CSV export', repos: [], assistants: [], workspacePath: '/tmp/demo', createdAt: '2026-10-01T00:00:00Z' };
test.use({ workspacesData: [[workspace], { option: true }], sidebarDocked: false });

const CHANGED = {
  api: [
    { file: 'src/server/handler.ts', type: 'modified', additions: 12, deletions: 3 },
    { file: 'src/index.ts', type: 'modified', additions: 2, deletions: 1 },
  ],
  web: [{ file: 'src/index.ts', type: 'modified', additions: 4, deletions: 0 }],
};
const UNCHANGED = { file: 'src/server/config.ts', type: 'unchanged' };
const LISTING = [
  { repoName: 'api', repoPath: '/tmp/api', files: CHANGED.api },
  { repoName: 'web', repoPath: '/tmp/web', files: CHANGED.web },
];
const ALL_LISTING = [
  { repoName: 'api', repoPath: '/tmp/api', files: [...CHANGED.api, UNCHANGED] },
  { repoName: 'web', repoPath: '/tmp/web', files: CHANGED.web },
];

/** A long file, so there is somewhere to scroll to; its change is on line 10. */
const LINES = 220;
const original = (name: string) => Array.from({ length: LINES }, (_, i) => `// ${name} line ${i + 1}`).join('\n') + '\n';
const modified = (name: string) => original(name).replace(`// ${name} line 10\n`, `// ${name} line 10 CHANGED\n`);
const patch = (name: string) => [`diff --git a/${name} b/${name}`, `--- a/${name}`, `+++ b/${name}`, '@@ -8,3 +8,3 @@',
  ` // ${name} line 8`, ` // ${name} line 9`, `-// ${name} line 10`, `+// ${name} line 10 CHANGED`, ''].join('\n');

let writes: string[] = [];
let asking = false;

test.beforeEach(async ({ page }) => {
  writes = []; asking = false;
  // These existing cases exercise Review with a terminal the user has chosen.
  await page.addInitScript(() => {
    localStorage.setItem('contextspace_floating_chat_state_v1', JSON.stringify({
      openTabs: ['demo'], activeTab: 'demo', terminalChoices: ['demo'],
    }));
  });
  await page.route('**/api/terminals/bootstrap', (route) => route.fulfill({ json: { token: 'test-token', expiresAt: Date.now() + 300_000 } }));
  await page.route('**/api/terminals/*/status', (route) => {
    const id = route.request().url().split('/api/terminals/')[1]!.split('/')[0]!;
    const terminal = { id: `term-${id}`, workspace: id, target: 'claude', label: 'claude', cwd: `/tmp/${id}`, state: 'running' };
    return route.fulfill({ json: { available: true, sessions: [terminal], targets: [{ id: 'claude', name: 'claude', available: true, reason: null }] } });
  });
  await page.route('**/api/workspace/*/sessions', (route) => route.fulfill({ json: { sessions: [] } }));
  await page.route('**/api/workspace/*/plan', (route) => route.fulfill({
    json: planFile({ title: 'Reports CSV export', checkpoints: [checkpoint('Reports export to CSV', { steps: [step('Write the CSV writer', true), step('Background job queue')] })] }),
  }));
  await page.route('**/api/workspace/*/news', (route) => route.fulfill({ json: whatsNew({ commits: [], empty: true }) }));
  await page.route('**/api/workspace/*/board', (route) => route.fulfill({ json: boardFile({ cards: [boardNote(1, { title: 'A note' })] }) }));
  await page.route('**/api/workspace/*/changes', (route) => route.fulfill({ json: { changes: LISTING } }));
  await page.route('**/api/workspace/*/changes/symbols', (route) => route.fulfill({ json: { symbols: [] } }));
  await page.route('**/api/workspace/*/changes?include=all', (route) => route.fulfill({ json: { changes: ALL_LISTING } }));
  await page.route('**/api/workspace/*/changes/diff?*', (route) => {
    const name = new URL(route.request().url()).searchParams.get('file')!;
    if (name === UNCHANGED.file) return route.fulfill({ json: { diff: '', fileContent: original(name) } });
    return route.fulfill({ json: { diff: patch(name), fileContent: modified(name), originalContent: original(name) } });
  });
  await page.route('**/api/workspace/*/repositories', (route) => route.fulfill({ json: { repositories: [
    { name: 'api', access: 'isolated', editable: true, path: '/tmp/api', sourcePath: '/tmp/api', branch: 'refs/heads/feat/csv', expectedBranch: 'feat/csv', onExpectedBranch: true, baseBranch: 'main', headSha: 'abc1234def', dirty: true, changedFiles: [], ahead: 0, behind: 0, remoteUrl: null },
    { name: 'web', access: 'reference', editable: false, path: '/tmp/web', sourcePath: '/tmp/web', branch: 'main', expectedBranch: null, onExpectedBranch: false, baseBranch: 'main', headSha: 'def5678abc', dirty: true, changedFiles: [], ahead: 0, behind: 0, remoteUrl: null },
  ] } }));
  await page.route('**/api/workspace/*/progression', (route) => route.fulfill({ json: { ready: true, blockers: [], repos: [] } }));
  await page.route('**/api/workspace/*/lifecycle', (route) => route.fulfill({ json: { lifecycle: { steps: [] }, report: null } }));
  await page.route('**/api/workspace/*/finish/last', (route) => route.fulfill({ json: { lastFinish: null } }));
  await page.route('**/api/attention?*', (route) => route.fulfill({ json: { requests: asking ? [{ workspaceId: 'demo', id: 'req-1', timestamp: new Date().toISOString(), harness: 'claude', message: 'Which file first?' }] : [] } }));
  await page.route('**/api/**', (route) => {
    const method = route.request().method();
    if (method === 'GET' || method === 'HEAD') return route.fallback();
    if (new URL(route.request().url()).pathname.startsWith('/api/terminals/')) return route.fallback();
    writes.push(`${method} ${new URL(route.request().url()).pathname}`);
    return route.fulfill({ status: 500, json: { error: 'writes are refused in this spec' } });
  });
  await page.routeWebSocket('**/ws/terminal', (socket) => {
    socket.onMessage((message) => {
      const parsed = JSON.parse(String(message));
      if (parsed.type !== 'attach') return;
      const terminal = { id: parsed.id, workspace: parsed.workspace, target: 'claude', label: 'claude', cwd: `/tmp/${parsed.workspace}`, state: 'running' };
      socket.send(JSON.stringify({ type: 'ready', terminal, truncated: false }));
      socket.send(JSON.stringify({ type: 'output', data: 'edited src/server/handler.ts:12\r\n' }));
      socket.send(JSON.stringify({ type: 'replayed' }));
    });
  });
});
test.afterEach(() => { expect(writes, 'no test here may write').toEqual([]); });

const review = (page: Page) => page.getByRole('region', { name: 'Review', exact: true });
const chat = (page: Page) => page.getByRole('region', { name: 'CLI Chat' });
const toggle = (page: Page) => page.getByTestId('review-chat-toggle');
const repoLine = (page: Page) => review(page).getByTestId('review-repo-line');
const tabs = (page: Page) => review(page).locator('[data-open-tab]');
/** Beside the chat the panel is narrow, so the file tree opens over the code when asked for. */
async function showTree(page: Page) {
  const tree = review(page).getByRole('complementary', { name: 'Files' });
  if (!(await tree.isVisible())) await review(page).getByRole('button', { name: 'Show the file tree' }).click();
  await expect(tree).toBeVisible();
}
const terminalFocused = (page: Page) => page.evaluate(() => Boolean(document.activeElement?.classList.contains('xterm-helper-textarea')));
const box = async (locator: ReturnType<Page['locator']>) => (await locator.boundingBox())!;

async function openReview(page: Page, mode: 'split' | 'board' = 'split') {
  await page.addInitScript(() => { if (window === window.top) localStorage.setItem('contextspace_chat_layout_v1', JSON.stringify({ hidden: false, percent: 50 })); });
  await page.goto('/#/workspaces/demo/board');
  await boardIn(page, mode);
  await page.getByRole('button', { name: 'Review, 3 files changed' }).click();
  await expect(review(page)).toBeVisible();
  await expect(repoLine(page)).toBeVisible();
}

/** The first line number on screen in the open file: where it is scrolled to. */
const firstLine = (page: Page) => page.evaluate(() => {
  const pane = document.querySelector('[data-open-file][data-visible="true"]')!;
  const area = pane.getBoundingClientRect();
  const numbers = [...pane.querySelectorAll('.monaco-diff-editor .modified .line-numbers, [data-testid="code-file-viewer"] .line-numbers')]
    .map((element) => ({ n: Number(element.textContent), box: element.getBoundingClientRect() }))
    .filter(({ n, box }) => n > 0 && box.top >= area.top && box.bottom <= area.bottom);
  return numbers.length ? Math.min(...numbers.map(({ n }) => n)) : 0;
});
async function scrollOpenFile(page: Page) {
  await expect.poll(() => firstLine(page)).toBeGreaterThan(0);
  await page.locator('[data-open-file][data-visible="true"]').hover();
  // The editor may still be starting; keep turning the wheel until it moves
  await expect.poll(async () => { await page.mouse.wheel(0, 800); return firstLine(page); }, { timeout: 15_000 }).toBeGreaterThan(20);
}

test.describe('1100x700, side by side', () => {
  test.use({ viewport: { width: 1100, height: 700 } });

  test('the chat and the code sit side by side, and each keeps the keyboard it was given', async ({ page }) => {
    await openReview(page);
    await expect(chat(page)).toBeVisible();
    const [r, c] = [await box(review(page)), await box(chat(page))];
    expect(r.x, 'Review lies right of the chat').toBeGreaterThanOrEqual(c.x + c.width - 1);
    expect(r.width).toBeGreaterThan(300);
    expect(c.width).toBeGreaterThan(300);
    await expect(toggle(page)).toHaveText('Full width');

    // A click in the chat gives it the keyboard; Alt+Down there is the shell's, not a step to the next file
    const before = await repoLine(page).innerText();
    await chat(page).locator('.xterm').click();
    await expect.poll(() => terminalFocused(page)).toBe(true);
    await page.keyboard.press('Alt+ArrowDown');
    await expect(repoLine(page)).toHaveText(before);
    // A click in Review moves it there
    await showTree(page);
    await review(page).getByRole('treeitem', { name: /handler\.ts/ }).click();
    await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('[data-code-window]')))).toBe(true);
    expect(await terminalFocused(page)).toBe(false);
  });

  test('the line above the file names its repository, branch to target and worktree, and the tabs name their repositories', async ({ page }) => {
    await openReview(page);
    await expect(repoLine(page)).toHaveText('handler.ts · api · feat/csv → main · worktree');
    await expect(repoLine(page)).not.toContainText('refs/heads');
    // Two files of one name in different repositories are told apart by the repository over the name
    await showTree(page);
    await review(page).getByRole('treeitem', { name: /index\.ts/ }).first().click();
    await showTree(page);
    await review(page).getByRole('tree', { name: 'web changed files' }).getByRole('treeitem', { name: /index\.ts/ }).click();
    await expect(repoLine(page)).toHaveText('index.ts · web · main · read-only');
    await expect(tabs(page)).toHaveCount(3);
    const names = await tabs(page).evaluateAll((els) => els.map((el) => [...el.querySelectorAll('button')[0]!.querySelectorAll('span')].map((span) => span.textContent)));
    expect(names).toEqual([['api', 'handler.ts'], ['api', 'index.ts'], ['web', 'index.ts']]);
    // "2 repos" opens the list, each with its branch, target and worktree
    const count = review(page).getByTestId('review-repo-count');
    await expect(count).toHaveText('2 repos');
    await count.click();
    const list = review(page).getByRole('list', { name: 'Repositories shown' });
    await expect(list.getByRole('listitem')).toHaveText(['api · feat/csv → main · worktree', 'web · main · read-only']);
  });

  test('an unchanged file opens to read, marked, without moving the count; going back finds the diff where it was left', async ({ page }) => {
    test.setTimeout(90_000);
    await openReview(page);
    await showTree(page);
    await expect(review(page).getByTestId('search-match-count')).toHaveText('3 changed files');
    await review(page).getByRole('button', { name: 'Hide the file tree' }).click();
    await expect(review(page).getByTestId('review-not-changed')).toHaveCount(0);
    await scrollOpenFile(page);
    const left = await firstLine(page);
    const lineBefore = await repoLine(page).innerText();

    await review(page).getByRole('button', { name: 'Repo files' }).click();
    await showTree(page);
    await review(page).getByRole('searchbox', { name: 'Filter files' }).fill('config');
    await review(page).getByRole('treeitem', { name: /config\.ts/ }).click();
    await expect(repoLine(page)).toHaveText('config.ts · api · feat/csv → main · worktree');
    await expect(review(page).getByTestId('review-not-changed')).toHaveText('Not changed');
    await expect(review(page).locator('[data-open-file="src/server/config.ts"][data-visible="true"] [data-testid="code-file-viewer"]')).toBeVisible();
    await scrollOpenFile(page);

    // Back (the toolbar's) closes the unchanged file and returns to the diff it was opened from: the same place, the keyboard in the diff,
    // and the number of changed files is what it was. It does not close Review.
    // The button says where it goes: to the change, not to the Board
    await review(page).getByRole('button', { name: 'Back to the change' }).click();
    await expect(review(page)).toBeVisible();
    await expect(review(page).getByRole('button', { name: 'Back to the Board' })).toBeVisible();
    await expect(tabs(page)).toHaveCount(1);
    await expect(repoLine(page)).toHaveText(lineBefore);
    await expect(review(page).getByTestId('review-not-changed')).toHaveCount(0);
    await expect.poll(() => firstLine(page)).toBe(left);
    await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('[data-open-file][data-visible="true"]')))).toBe(true);

    await review(page).getByRole('button', { name: /^Not committed/ }).click();
    await showTree(page);
    await review(page).getByRole('button', { name: 'Clear the filter' }).click();
    await expect(review(page).getByTestId('search-match-count')).toHaveText('3 changed files');
    await review(page).getByRole('button', { name: 'Hide the file tree' }).click();

    await review(page).getByRole('button', { name: 'Repo files' }).click();
    await showTree(page);
    await review(page).getByRole('searchbox', { name: 'Filter files' }).fill('config');
    await review(page).getByRole('treeitem', { name: /config\.ts/ }).click();
    const configPane = review(page).locator('[data-open-file="src/server/config.ts"][data-visible="true"]');
    await expect(configPane).toBeVisible();
    await review(page).getByRole('button', { name: 'Back to the change' }).focus();
    await page.keyboard.press('Escape'); // The file filter gets the first Escape.
    await expect(configPane).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(review(page).locator('[data-open-file="src/server/handler.ts"][data-visible="true"]')).toBeVisible();
    await expect.poll(() => firstLine(page)).toBe(left);
  });

  test('after review 1: closing an unchanged file with its x returns to the diff it came from, not to the next tab', async ({ page }) => {
    test.setTimeout(90_000);
    await openReview(page);
    // Two changed files open, back on the first, then an unchanged one
    await showTree(page);
    await review(page).getByRole('treeitem', { name: /index\.ts/ }).first().click();
    await expect(repoLine(page)).toContainText('index.ts');
    await review(page).locator('[data-open-tab="src/server/handler.ts"] button').first().click();
    await expect(repoLine(page)).toContainText('handler.ts');
    await scrollOpenFile(page);
    const left = await firstLine(page);
    await review(page).getByRole('button', { name: 'Repo files' }).click();
    await showTree(page);
    await review(page).getByRole('searchbox', { name: 'Filter files' }).fill('config');
    await review(page).getByRole('treeitem', { name: /config\.ts/ }).click();
    await expect(review(page).getByTestId('review-not-changed')).toBeVisible();
    await review(page).getByRole('button', { name: 'Close config.ts from api' }).click();
    await expect(repoLine(page)).toContainText('handler.ts');
    await expect.poll(() => firstLine(page)).toBe(left);
    await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('[data-open-file][data-visible="true"]')))).toBe(true);
  });

  test('Full width gives the code the whole width and Show chat brings the chat back, keeping the file, the place and the repositories', async ({ page }) => {
    await openReview(page);
    await review(page).getByTestId('review-repo-count').click();
    await scrollOpenFile(page);
    const left = await firstLine(page);
    const line = await repoLine(page).innerText();
    const narrow = (await box(review(page))).width;

    await toggle(page).click();
    await expect(toggle(page)).toHaveText('Show chat');
    await expect(toggle(page)).toBeFocused();
    await expect(chat(page)).toBeHidden();
    expect((await box(review(page))).width).toBeGreaterThan(narrow * 1.5);
    await expect(repoLine(page)).toHaveText(line);
    await expect.poll(() => firstLine(page)).toBe(left);

    await toggle(page).click();
    await expect(chat(page)).toBeVisible();
    await expect.poll(() => terminalFocused(page)).toBe(true);
    await expect(toggle(page)).toHaveText('Full width');
    await expect(repoLine(page)).toHaveText(line);
    await expect(review(page).getByRole('list', { name: 'Repositories shown' })).toBeVisible();
    await expect.poll(() => firstLine(page)).toBe(left);
  });

  test('a question that comes while the chat is hidden shows one quiet line with Show chat; it is not shown while the chat is beside', async ({ page }) => {
    asking = true;
    await openReview(page);
    await expect(chat(page)).toBeVisible();
    await expect(page.getByTestId('review-waiting')).toHaveCount(0);
    await toggle(page).click();
    const line = page.getByTestId('review-waiting');
    await expect(line).toContainText('Claude Code is waiting for your answer');
    await line.getByRole('button', { name: 'Show chat' }).click();
    await expect(chat(page)).toBeVisible();
    await expect(line).toHaveCount(0);
    await expect.poll(() => terminalFocused(page)).toBe(true);
  });
});

test('Review fits beside chat at 960 px with the workspace menu folded', async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 700 });
  await openReview(page, 'board');
  await expect(page.getByRole('button', { name: 'Menu', exact: true })).toHaveAttribute('aria-expanded', 'false');
  await expect(chat(page)).toBeHidden();
  await toggle(page).click();
  await expect(chat(page)).toBeVisible();
  await expect(review(page)).toBeVisible();
  const [r, c] = [await box(review(page)), await box(chat(page))];
  expect(r.x, 'Review lies right of the chat').toBeGreaterThanOrEqual(c.x + c.width - 1);
});

test.describe('900x700, one pane at a time', () => {
  test.use({ viewport: { width: 900, height: 700 } });

  test('Show chat switches to the chat, Show Review comes back to the same file and place', async ({ page }) => {
    await openReview(page, 'board');
    await expect(chat(page)).toBeHidden();
    await expect(toggle(page)).toHaveText('Show chat');
    await expect(repoLine(page)).toHaveText('handler.ts · api · feat/csv → main · worktree');
    await scrollOpenFile(page);
    const left = await firstLine(page);

    await toggle(page).click();
    await expect(review(page)).toBeHidden();
    await expect(chat(page)).toBeVisible();
    await expect.poll(() => terminalFocused(page)).toBe(true);
    await page.getByTestId('review-parked').getByRole('button', { name: 'Show Review' }).click();
    await expect(review(page)).toBeVisible();
    await expect(repoLine(page)).toHaveText('handler.ts · api · feat/csv → main · worktree');
    await expect.poll(() => firstLine(page)).toBe(left);
  });

  test('a question that comes while the chat is off screen shows one line with Show chat', async ({ page }) => {
    asking = true;
    await page.addInitScript(() => localStorage.setItem('contextspace_floating_chat_state_v1', JSON.stringify({ openTabs: ['demo'], activeTab: 'demo', terminalChoices: ['demo'] })));
    await openReview(page, 'board');
    const line = page.getByTestId('review-waiting');
    await expect(line).toContainText('Claude Code is waiting for your answer');
    // One Show chat, not two: the line has it, and the toolbar steps aside
    await expect(review(page).getByRole('button', { name: 'Show chat' })).toHaveCount(1);
    await line.getByRole('button', { name: 'Show chat' }).click();
    await expect(chat(page)).toBeVisible();
    await expect(review(page)).toBeHidden();
    await expect.poll(() => terminalFocused(page)).toBe(true);
  });
});

test.describe('after review 1', () => {
  test.use({ viewport: { width: 1100, height: 700 } });
  const stored = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('contextspace_chat_layout_v1') ?? '{}').hidden);

  test('Full width is for this Review only: closing Review gives the chat back and nothing is saved', async ({ page }) => {
    await openReview(page);
    await toggle(page).click();
    await expect(chat(page)).toBeHidden();
    expect(await stored(page), 'the saved choice is not written').toBe(false);
    await review(page).getByRole('button', { name: 'Back to the Board' }).click();
    await expect(review(page)).toBeHidden();
    await expect(chat(page)).toBeVisible();
    // The next Review starts beside the chat again
    await page.getByRole('button', { name: 'Review, 3 files changed' }).click();
    await expect(toggle(page)).toHaveText('Full width');
    await expect(chat(page)).toBeVisible();
  });

  test('a chat the person hid themselves stays hidden when Review closes', async ({ page }) => {
    await openReview(page, 'board');
    await expect(chat(page)).toBeHidden();
    await expect(toggle(page)).toHaveText('Show chat');
    await review(page).getByRole('button', { name: 'Back to the Board' }).click();
    await expect(review(page)).toBeHidden();
    await expect(chat(page)).toBeHidden();
    expect(await stored(page)).toBe(true);
  });

  test('Full width and Show chat keep the reading place near the end of a long wrapped diff', async ({ page }) => {
    test.setTimeout(120_000);
    const long = (name: string, changed: boolean) => Array.from({ length: 100 }, (_, i) => `// ${name} line ${i + 1}${changed && i === 9 ? ' CHANGED' : ''} ${'wrapped words that run on '.repeat(16)}`).join('\n') + '\n';
    await page.route('**/api/workspace/*/changes/diff?*', (route) => {
      const name = new URL(route.request().url()).searchParams.get('file')!;
      return route.fulfill({ json: { diff: patch(name), fileContent: long(name, true), originalContent: long(name, false) } });
    });
    await openReview(page);
    await expect.poll(() => firstLine(page)).toBeGreaterThan(0);
    await page.locator('[data-open-file][data-visible="true"]').hover();
    // Turn the wheel until the end of the file is reached
    let last = -1;
    await expect.poll(async () => {
      for (let i = 0; i < 6; i += 1) { await page.mouse.wheel(0, 8000); await page.waitForTimeout(40); }
      await page.waitForTimeout(250);
      const now = await firstLine(page);
      const settled = now === last && now > 40;
      last = now;
      return settled;
    }, { timeout: 60_000, intervals: [100] }).toBe(true);
    const end = await firstLine(page);
    for (let round = 0; round < 2; round += 1) {
      await toggle(page).click();
      await expect(chat(page)).toBeHidden();
      await toggle(page).click();
      await expect(chat(page)).toBeVisible();
    }
    // No pauses between the presses: the place is where the person left it, once the page has settled
    await expect.poll(async () => Math.abs((await firstLine(page)) - end), { message: `first line against ${end}` }).toBeLessThanOrEqual(1);
  });

  test('a Find box left open in one tab does not take the keys of the tab on screen', async ({ page }) => {
    await openReview(page);
    await showTree(page);
    await review(page).getByRole('treeitem', { name: /index\.ts/ }).first().click();
    await expect(repoLine(page)).toContainText('index.ts');
    await review(page).locator('[data-open-tab="src/server/handler.ts"] button').first().click();
    await expect(repoLine(page)).toContainText('handler.ts');
    // Monaco keeps its Find box showing in an editor that is no longer on screen; the same marks are put on a box in file A
    await review(page).locator('[data-open-file="src/server/handler.ts"]').evaluate((pane) => {
      const widget = document.createElement('div');
      widget.className = 'find-widget visible';
      pane.append(widget);
    });
    await expect(review(page).locator('.find-widget.visible')).toHaveCount(1);
    await review(page).locator('[data-open-tab="src/index.ts"] button').first().click();
    await expect(repoLine(page)).toContainText('index.ts');
    // The tab button has the keyboard now; ] steps to the next file, as it does with no Find box open anywhere
    await page.keyboard.press(']');
    await expect(repoLine(page)).toHaveText('index.ts · web · main · read-only');
  });

  test('Show chat leaves the keyboard where the person has put it', async ({ page }) => {
    await openReview(page);
    await toggle(page).click();
    await expect(chat(page)).toBeHidden();
    await review(page).getByRole('button', { name: 'Review & commit' }).click();
    const message = review(page).getByRole('textbox', { name: 'Commit message' });
    await expect(message).toBeVisible();
    // The person puts the keyboard in the message at the moment the chat comes back
    await toggle(page).click();
    await page.evaluate(() => document.getElementById('commit-review-message')?.focus());
    await expect(chat(page)).toBeVisible();
    await page.waitForTimeout(800);
    await expect(message).toBeFocused();
  });

  for (const [width, height] of [[1100, 700], [1280, 800], [1440, 900]] as const) {
    test(`the toolbar is one row beside the chat at ${width}x${height}, and the repo line keeps the file, the repository and worktree`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.route('**/api/workspace/*/repositories', (route) => route.fulfill({ json: { repositories: [
        { name: 'api', access: 'isolated', editable: true, path: '/tmp/api', sourcePath: '/tmp/api', branch: 'refs/heads/feat/csv-export-with-a-very-long-branch-name-for-the-reports', expectedBranch: 'feat/csv', onExpectedBranch: true, baseBranch: 'main', headSha: 'abc1234def', dirty: true, changedFiles: [], ahead: 0, behind: 0, remoteUrl: null },
        { name: 'web', access: 'reference', editable: false, path: '/tmp/web', sourcePath: '/tmp/web', branch: 'main', expectedBranch: null, onExpectedBranch: false, baseBranch: 'main', headSha: 'def5678abc', dirty: true, changedFiles: [], ahead: 0, behind: 0, remoteUrl: null },
      ] } }));
      await openReview(page);
      await expect(toggle(page)).toHaveAttribute('aria-label', 'Full width');
      const toolbar = await review(page).getByRole('toolbar', { name: 'Review' }).evaluate((element) => {
        const items = [...element.querySelectorAll('button')].filter((button) => button.getBoundingClientRect().width > 0);
        return { height: element.getBoundingClientRect().height, overflow: element.scrollWidth - element.clientWidth,
          smallest: Math.min(...items.map((button) => Math.min(button.getBoundingClientRect().height, button.getBoundingClientRect().width))), smallText: items.filter((button) => parseFloat(getComputedStyle(button).fontSize) < 12).length };
      });
      expect(toolbar.height, 'one row').toBeLessThanOrEqual(48);
      expect(toolbar.overflow).toBeLessThanOrEqual(0);
      expect(toolbar.smallest).toBeGreaterThanOrEqual(24);
      expect(toolbar.smallText).toBe(0);
      const parts = await repoLine(page).evaluate((element) => [...element.children].map((child) => ({ text: child.textContent, cut: (child as HTMLElement).scrollWidth > (child as HTMLElement).clientWidth + 1, title: child.getAttribute('title') })));
      const text = parts.map((part) => part.text).join('');
      expect(text).toBe('handler.ts · api · feat/csv-export-with-a-very-long-branch-name-for-the-reports → main · worktree');
      expect(parts[0]!.cut, 'the file name is whole').toBe(false);
      expect(parts.at(-1)!.cut, '"worktree" is whole').toBe(false);
      const branch = parts.find((part) => part.title);
      expect(branch?.title).toBe('feat/csv-export-with-a-very-long-branch-name-for-the-reports');
      if (width === 1100) expect(branch!.cut, 'the branch name is the part that gives way').toBe(true);
    });
  }
});

test.describe('after review 2', () => {
  test.use({ viewport: { width: 1100, height: 700 } });
  const historyIndex = (page: Page) => page.evaluate(() => (window.history.state as { idx?: number } | null)?.idx ?? -1);
  const historyLength = (page: Page) => page.evaluate(() => window.history.length);
  const historyBack = (page: Page) => page.evaluate(() => window.history.back());
  const historyForward = (page: Page) => page.evaluate(() => window.history.forward());

  /** Review opened from a path printed in the Terminal view (the page is /chat), with the chat beside it or, when narrow, alone. */
  async function openReviewFromTerminal(page: Page) {
    await page.addInitScript(() => localStorage.setItem('contextspace_floating_chat_state_v1', JSON.stringify({ openTabs: ['demo'], activeTab: 'demo', terminalChoices: ['demo'] })));
    await page.route('**/api/workspace/*/files/reference?*', (route) => route.fulfill({ json: { status: 'found', target: { origin: { kind: 'repository', repoName: 'api', repoPath: '/tmp/api' }, file: 'src/server/handler.ts', viewer: 'code' } } }));
    await page.routeWebSocket('**/ws/terminal', (socket) => {
      socket.onMessage((message) => {
        const parsed = JSON.parse(String(message));
        if (parsed.type !== 'attach') return;
        socket.send(JSON.stringify({ type: 'ready', terminal: { id: parsed.id, workspace: parsed.workspace, target: 'claude', label: 'claude', cwd: '/tmp/demo', state: 'running' }, truncated: false }));
        socket.send(JSON.stringify({ type: 'output', data: 'src/server/handler.ts:12\r\n' }));
        socket.send(JSON.stringify({ type: 'replayed' }));
      });
    });
    await page.addInitScript(() => { if (window === window.top) localStorage.setItem('contextspace_chat_layout_v1', JSON.stringify({ hidden: false, percent: 50 })); });
    await page.goto('/#/workspaces/demo/chat');
    const screen = chat(page).locator('.xterm-screen');
    await expect(screen).toBeVisible();
    const cell = await screen.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      const first = element.querySelector('.xterm-rows')?.firstElementChild?.getBoundingClientRect();
      return { x: bounds.x + 35, y: (first?.y ?? bounds.y) + (first?.height ?? 17) * 0.5 };
    });
    await page.mouse.move(cell.x, cell.y);
    await expect(chat(page).locator('.xterm-cursor-pointer')).toHaveCount(1);
    await page.mouse.click(cell.x, cell.y);
    await expect(review(page)).toBeVisible();
  }

  test('at 900px, Show chat then Show Review keeps one history entry for the Review, and closing it leaves none to reopen', async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 700 });
    await openReview(page, 'board');
    const opened = await historyIndex(page);
    await toggle(page).click();
    await expect(chat(page)).toBeVisible();
    await expect(review(page)).toBeHidden();
    const length = await historyLength(page);
    await page.getByTestId('review-parked').getByRole('button', { name: 'Show Review' }).click();
    await expect(review(page)).toBeVisible();
    // The Review's own entry is used again: no second one is added behind or over the chat's
    expect(await historyIndex(page)).toBe(opened);
    expect(await historyLength(page)).toBe(length);
    await review(page).getByRole('button', { name: 'Back to the Board' }).click();
    await expect(review(page)).toBeHidden();
    expect(await historyIndex(page)).toBe(opened - 1);
    // Nothing is left behind it to reopen: Back from here is the page before Review was opened, and the chat's entry is not a second Review
    await expect(chat(page)).toBeHidden();
  });

  test('at 900px, Show chat, Back, Forward, Back lands on the Review again, not on the Board', async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 700 });
    await openReview(page, 'board');
    const opened = await historyIndex(page);
    await toggle(page).click();
    await expect(chat(page)).toBeVisible();
    await historyBack(page);
    await expect(review(page)).toBeVisible();
    expect(await historyIndex(page)).toBe(opened);
    await historyForward(page);
    await expect(review(page)).toBeHidden();
    await expect(chat(page)).toBeVisible();
    await historyBack(page);
    await expect(review(page)).toBeVisible();
    expect(await historyIndex(page)).toBe(opened);
    await expect(repoLine(page)).toBeVisible();
  });

  /** The first and last line numbers on screen in the open file. */
  const visibleLines = (target: Page) => target.evaluate(() => {
    const pane = document.querySelector('[data-open-file][data-visible="true"]')!;
    const area = pane.getBoundingClientRect();
    const numbers = [...pane.querySelectorAll('.monaco-diff-editor .modified .line-numbers')]
      .map((element) => ({ n: Number(element.textContent), box: element.getBoundingClientRect() }))
      .filter(({ n, box }) => n > 0 && box.top >= area.top && box.bottom <= area.bottom).map(({ n }) => n);
    return numbers.length ? [Math.min(...numbers), Math.max(...numbers)] : [0, 0];
  });

  /** A diff with three changes far apart (lines 10, 100 and 200) on lines that wrap. */
  async function farApartChanges(page: Page) {
    const at = [10, 100, 200];
    const text = (name: string, changed: boolean) => Array.from({ length: 220 }, (_, i) => `// ${name} line ${i + 1}${changed && at.includes(i + 1) ? ' CHANGED' : ''} ${'wrapped words that run on '.repeat(6)}`).join('\n') + '\n';
    const hunks = at.flatMap((line) => [`@@ -${line - 2},3 +${line - 2},3 @@`, ` // x line ${line - 2}`, ` // x line ${line - 1}`, `-// x line ${line}`, `+// x line ${line} CHANGED`]);
    await page.route('**/api/workspace/*/changes/diff?*', (route) => {
      const name = new URL(route.request().url()).searchParams.get('file')!;
      return route.fulfill({ json: { diff: [`diff --git a/${name} b/${name}`, `--- a/${name}`, `+++ b/${name}`, ...hunks, ''].join('\n'), fileContent: text(name, true), originalContent: text(name, false) } });
    });
  }

  test('a jump made right after Full width is the place Show chat keeps, near the start and near the end of a long wrapped diff', async ({ page }) => {
    test.setTimeout(120_000);
    await farApartChanges(page);
    await openReview(page);
    await expect.poll(() => firstLine(page)).toBeGreaterThan(0);
    const next = review(page).getByRole('button', { name: 'Next change', exact: true });
    for (const target of [100, 200]) {
      await toggle(page).click();
      await expect(chat(page)).toBeHidden();
      // At once, with no pause: the jump and the width change are in the same moment
      await next.click();
      await toggle(page).click();
      await expect(chat(page)).toBeVisible();
      await expect.poll(async () => { const [first, last] = await visibleLines(page); return first <= target && target <= last; }, { message: `line ${target} is on screen` }).toBe(true);
    }
    await expect.poll(async () => { const line = await firstLine(page); return line >= 190 && line <= 205; }).toBe(true);
    // Narrowing and widening again from the end stays on the change that was jumped to
    for (let round = 0; round < 2; round += 1) {
      await toggle(page).click();
      await expect(chat(page)).toBeHidden();
      await toggle(page).click();
      await expect(chat(page)).toBeVisible();
      await expect.poll(async () => { const [first, last] = await visibleLines(page); return first <= 200 && 200 <= last; }).toBe(true);
    }
  });

  test('closing Review and at once clicking the terminal leaves the keyboard in the terminal', async ({ page }) => {
    await openReview(page);
    await toggle(page).click();
    await expect(chat(page)).toBeHidden();
    await review(page).getByRole('button', { name: 'Back to the Board' }).click();
    // The person does not wait for the chat to come back before clicking it
    await chat(page).locator('.xterm').click();
    await page.keyboard.type('a');
    await expect.poll(() => terminalFocused(page)).toBe(true);
    // Nothing takes it back afterwards: a fixed look a little later than any short delay would have
    await page.waitForTimeout(500);
    expect(await terminalFocused(page)).toBe(true);
  });

  test('a Find box left open in another source file does not stop Alt+N in the one on screen', async ({ page }) => {
    await page.route('**/api/workspace/*/changes?include=all', (route) => route.fulfill({ json: { changes: [
      { repoName: 'api', repoPath: '/tmp/api', files: [...CHANGED.api, UNCHANGED, { file: 'src/server/other.ts', type: 'unchanged' }] }, { repoName: 'web', repoPath: '/tmp/web', files: CHANGED.web }] } }));
    await page.route('**/api/workspace/*/changes/diff?*', (route) => {
      const name = new URL(route.request().url()).searchParams.get('file')!;
      if (name === UNCHANGED.file || name === 'src/server/other.ts') return route.fulfill({ json: { diff: '', fileContent: original(name) } });
      return route.fulfill({ json: { diff: patch(name), fileContent: modified(name), originalContent: original(name) } });
    });
    await page.route('**/api/workspace/*/line-notes*', (route) => route.fulfill({ json: { notes: [] } }));
    await openReview(page);
    await review(page).getByRole('button', { name: 'Repo files' }).click();
    for (const name of ['other', 'config']) {
      await showTree(page);
      await review(page).getByRole('searchbox', { name: 'Filter files' }).fill(name);
      await review(page).getByRole('treeitem', { name: new RegExp(`${name}\\.ts`) }).click();
      await expect(review(page).locator(`[data-open-file="src/server/${name}.ts"][data-visible="true"] [data-testid="code-file-viewer"]`)).toBeVisible();
    }
    // other.ts is behind config.ts now; its Find box is still showing (marked the way Monaco marks it)
    await review(page).locator('[data-open-file="src/server/other.ts"]').evaluate((pane) => {
      const widget = document.createElement('div');
      widget.className = 'find-widget visible';
      pane.append(widget);
    });
    await review(page).locator('[data-open-file="src/server/config.ts"][data-visible="true"] .monaco-editor textarea').first().focus();
    await page.keyboard.press('Alt+n');
    await expect(review(page).locator('[data-open-file="src/server/config.ts"]').getByRole('list', { name: 'File notes' })).toBeVisible();
  });

  test('Full width over the Terminal view covers the terminal: it cannot be tabbed into, and the waiting line shows', async ({ page }) => {
    asking = true;
    await openReviewFromTerminal(page);
    await expect(chat(page)).toBeVisible();
    await expect(toggle(page)).toHaveAttribute('aria-label', 'Full width');

    await toggle(page).click();
    // The terminal is not on screen: not reachable by keyboard, and a question is not counted as read
    await expect(chat(page)).toBeHidden();
    await expect(page.getByTestId('review-waiting')).toBeVisible();
    await page.locator('body').click({ position: { x: 1, y: 1 } });
    const visited = new Set<string>();
    for (let i = 0; i < 25; i += 1) {
      await page.keyboard.press('Tab');
      visited.add(await page.evaluate(() => (document.activeElement?.classList.contains('xterm-helper-textarea') ? 'terminal' : 'other')));
    }
    expect(visited.has('terminal'), 'Tab never reaches the covered terminal').toBe(false);
  });
  test('at 900px, Show chat from a Review opened in the Terminal view still leaves one entry for Browser Back to return to', async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 700 });
    await openReviewFromTerminal(page);
    await expect(review(page)).toBeVisible();
    const opened = await historyIndex(page);
    await review(page).getByRole('button', { name: 'Show chat' }).click();
    await expect(review(page)).toBeHidden();
    await expect(chat(page)).toBeVisible();
    // The chat is a page of its own, one step after the Review's
    expect(await historyIndex(page)).toBe(opened + 1);
    await historyBack(page);
    await expect(review(page)).toBeVisible();
    expect(await historyIndex(page)).toBe(opened);
  });

  test('at 900px, Ctrl+` from a Review opened in the Terminal view is its Show chat: Browser Back returns to the Review', async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 700 });
    await openReviewFromTerminal(page);
    await expect(review(page)).toBeVisible();
    const opened = await historyIndex(page);
    await page.keyboard.press('Control+Backquote');
    await expect(review(page)).toBeHidden();
    await expect(chat(page)).toBeVisible();
    expect(await historyIndex(page)).toBe(opened + 1);
    await historyBack(page);
    await expect(review(page)).toBeVisible();
    expect(await historyIndex(page)).toBe(opened);
  });

  test('at 900px, Show Review after the history has moved on opens the Review, it does not go back to another page', async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 700 });
    await openReview(page, 'board');
    await toggle(page).click();
    await expect(chat(page)).toBeVisible();
    await historyBack(page);
    await expect(review(page)).toBeVisible();
    await historyBack(page);
    await expect(review(page)).toBeHidden();
    // Another page (Sessions), then the Terminal view: it sits at the index the old chat entry had
    await openSessionHistory(page);
    await expect(page).toHaveURL(/#\/workspaces\/demo\/sessions/);
    await page.getByRole('button', { name: 'Open CLI Chat', exact: true }).click();
    await expect(page).toHaveURL(/#\/workspaces\/demo\/chat$/);
    await page.getByTestId('review-parked').getByRole('button', { name: 'Show Review' }).click();
    await expect(review(page)).toBeVisible();
    await expect(page).toHaveURL(/#\/workspaces\/demo\/chat$/);
  });

  test('Ctrl+` with Review open beside the chat on the chat route hides and shows the chat, and keeps Review', async ({ page }) => {
    await page.addInitScript(() => { if (window === window.top) localStorage.setItem('contextspace_chat_layout_v1', JSON.stringify({ hidden: false, percent: 50 })); });
    await page.route('**/api/workspace/demo/files/reference?*', (route) => route.fulfill({
      json: { status: 'found', target: { origin: { kind: 'repository', repoName: 'api', repoPath: '/tmp/api' }, file: 'src/server/handler.ts', viewer: 'code' } },
    }));
    await page.goto('/#/workspaces/demo/chat');
    const pane = chat(page).getByTestId('terminal-pane');
    await expect(pane.getByTestId('terminal-state')).toHaveText('Running');
    const line = pane.locator('.xterm-rows').getByText('src/server/handler.ts:12');
    await expect(line).toBeVisible();
    const { x, y, height } = (await line.boundingBox())!;
    await page.mouse.move(x + 80, y + height / 2);
    await expect(pane.locator('.xterm-cursor-pointer')).toHaveCount(1);
    await page.mouse.click(x + 80, y + height / 2);
    await expect(review(page)).toBeVisible();
    await expect(chat(page)).toBeVisible();

    // Review is what is open beside the chat here: the key gives it the whole width, and brings the chat back, as on any destination
    await page.keyboard.press('Control+Backquote');
    await expect(page).toHaveURL(/#\/workspaces\/demo\/chat$/);
    await expect(review(page)).toBeVisible();
    await expect(chat(page)).toBeHidden();
    await page.keyboard.press('Control+Backquote');
    await expect(review(page)).toBeVisible();
    await expect(chat(page)).toBeVisible();
    await expect(page.getByRole('region', { name: 'Board', exact: true })).toHaveCount(0);
  });

  test('clicking Chat closes Review opened beside Chat on the chat route', async ({ page }) => {
    await page.addInitScript(() => { if (window === window.top) localStorage.setItem('contextspace_chat_layout_v1', JSON.stringify({ hidden: false, percent: 50 })); });
    await page.route('**/api/workspace/demo/files/reference?*', (route) => route.fulfill({
      json: { status: 'found', target: { origin: { kind: 'repository', repoName: 'api', repoPath: '/tmp/api' }, file: 'src/server/handler.ts', viewer: 'code' } },
    }));
    await page.goto('/#/workspaces/demo/chat');
    const pane = chat(page).getByTestId('terminal-pane');
    await expect(pane.getByTestId('terminal-state')).toHaveText('Running');
    const line = pane.locator('.xterm-rows').getByText('src/server/handler.ts:12');
    await expect(line).toBeVisible();
    const { x, y, height } = (await line.boundingBox())!;
    await page.mouse.move(x + 80, y + height / 2);
    await expect(pane.locator('.xterm-cursor-pointer')).toHaveCount(1);
    await page.mouse.click(x + 80, y + height / 2);

    await expect(page).toHaveURL(/#\/workspaces\/demo\/chat$/);
    await expect(review(page)).toBeVisible();
    await expect(chat(page)).toBeVisible();

    // Review's own way out (its Back, which closes it here) leaves the chat alone
    await review(page).locator('button[title$="(Esc)"]').first().click();
    await expect(review(page)).toBeHidden();
    await expect(chat(page)).toBeVisible();
  });

  test('narrowing Review at once puts the reading place at the top of a line that has become shorter, and widening brings the row back', async ({ page }) => {
    test.setTimeout(120_000);
    const long = (name: string, changed: boolean) => Array.from({ length: 100 }, (_, i) => `// ${name}${changed && i === 9 ? ' CHANGED' : ''} ${Array.from({ length: 120 }, (_, k) => `L${i + 1}w${k}`).join(' ')}`).join('\n') + '\n';
    await page.route('**/api/workspace/*/changes/diff?*', (route) => {
      const name = new URL(route.request().url()).searchParams.get('file')!;
      return route.fulfill({ json: { diff: patch(name), fileContent: long(name, true), originalContent: long(name, false) } });
    });
    await openReview(page);
    await expect.poll(() => firstLine(page)).toBeGreaterThan(0);
    // The line that holds the top edge of the page, and how far into it the page starts (in px)
    // Wrapped rows are separate rows on screen, and every word names its line and place (L10w5): the row on the top edge says which line
    // is being read and how far into it
    const atTop = (target: Page) => target.evaluate(() => {
      const area = document.querySelector('.monaco-diff-editor')!.getBoundingClientRect();
      const rows = [...document.querySelectorAll('.monaco-diff-editor .modified .view-line')]
        .map((element) => ({ top: element.getBoundingClientRect().top, mark: /L(\d+)w(\d+)/.exec(element.textContent ?? '') }))
        .filter((r) => r.mark && r.top <= area.top + 1).sort((a, b) => a.top - b.top);
      const last = rows[rows.length - 1];
      return last?.mark ? { line: Number(last.mark[1]), word: Number(last.mark[2]) } : null;
    });
    // Full width shows the diff side by side, so every line is taller than when the chat is beside it
    await toggle(page).click();
    await expect(chat(page)).toBeHidden();
    await page.locator('.monaco-diff-editor .modified').first().hover();
    // Small turns of the wheel until the page starts several wrapped rows (past word 108 of 120, deeper than the same line is tall with the chat beside it) into a line
    let held = null as Awaited<ReturnType<typeof atTop>>;
    await expect.poll(async () => { await page.mouse.wheel(0, 19); await page.waitForTimeout(80); held = await atTop(page); return (held?.word ?? 0) >= 108 && (held?.line ?? 0) > 5; }, { timeout: 60_000, intervals: [50] }).toBe(true);
    const wide = held!;
    await toggle(page).click();
    await expect(chat(page)).toBeVisible();
    // Right after narrowing, and for as long as it takes: the line is the one that was being read, never past it
    await expect.poll(async () => (await atTop(page))?.line, { message: 'the line at the top after narrowing' }).toBe(wide.line);
    await page.waitForTimeout(800);
    expect((await atTop(page))?.line, 'still the same line after it settles').toBe(wide.line);
    await toggle(page).click();
    await expect(chat(page)).toBeHidden();
    await expect.poll(async () => { const now = await atTop(page); return now ? [now.line, now.word >= 90] : null; }).toEqual([wide.line, true]);
  });
});
