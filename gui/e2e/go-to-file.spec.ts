import type { Page } from '@playwright/test';
import { test, expect, chooseTerminal } from './fixtures';

/**
 * Go to file (Ctrl+P), as in VS Code, with what ContextSpace knows about each file:
 * fuzzy matching with bold letters, recent + open PR ordering, cached PR badges,
 * viewport-visible debounced facts (<=20/call grouped by repo), :N and name:N,
 * PR Code tab jump & icon button, focus return, error/retry, none in archived work, and 420 px fit.
 */

const WORKSPACE = {
  id: 'alpha',
  branchName: 'alpha',
  name: 'Alpha work',
  description: 'Go to file E2E workspace',
  mode: 'in-place',
  repos: ['/ws/alpha/NexusFlow', '/ws/alpha/DocsRepo'],
  assistants: [],
  createdAt: '2026-12-01T00:00:00.000Z',
  workspacePath: '/ws/alpha',
};

const ARCHIVED_WORKSPACE = {
  ...WORKSPACE,
  id: 'old',
  branchName: 'old',
  name: 'Archived work',
  repos: ['/ws/old/NexusFlow'],
  workspacePath: '/ws/old',
  archivedAt: '2026-12-10T10:00:00.000Z',
  archive: { archivedAt: '2026-12-10T10:00:00.000Z', previousMode: 'in-place', parked: false, repos: [] },
};

test.use({
  workspacesData: [[WORKSPACE, ARCHIVED_WORKSPACE], { option: true }],
  viewport: { width: 1440, height: 900 },
});

const SAMPLE_FILES = [
  { repo: 'NexusFlow', path: 'src/a.ts' },
  { repo: 'NexusFlow', path: 'docs/readme.md' },
  { repo: 'NexusFlow', path: 'gui/src/components/ChatMarkdown.tsx' },
  { repo: 'NexusFlow', path: 'gui/src/features/chat/useChat.ts' },
  { repo: 'NexusFlow', path: 'gui/src/features/board/chat/notes.ts' },
  { repo: 'NexusFlow', path: 'gui/src/features/workspace-shell/very/deep/nested/folder/cacheHelper.ts' },
  { repo: 'NexusFlow', path: 'gui/src/app/QuickSwitch.tsx' },
  { repo: 'DocsRepo', path: 'guides/chat-overview.md' },
];

const PR_LIST = {
  pullRequests: [
    { repo: 'NexusFlow', number: 562, title: 'Read an answer as a page', state: 'OPEN', url: 'https://github.com/o/r/pull/562' },
  ],
  notes: [],
  pending: false,
};

const PR_VIEW = {
  repo: 'NexusFlow',
  hostRepo: 'o/r',
  number: 562,
  title: 'Read an answer as a page',
  url: 'https://github.com/o/r/pull/562',
  state: 'OPEN',
  draft: false,
  head: 'feat/answer-document',
  base: 'main',
  headSha: 'abc',
  commits: 6,
  additions: 124,
  deletions: 5,
  mergedAt: null,
  mergeable: 'MERGEABLE',
  mergeState: 'CLEAN',
  reviewDecision: null,
  mergeMethod: 'merge',
  files: [
    {
      path: 'src/a.ts',
      additions: 3,
      deletions: 1,
      change: 'modified',
      diff: {
        path: 'src/a.ts',
        binary: false,
        more: 0,
        hunks: [
          {
            header: 'function main() {',
            lines: [
              { kind: ' ', text: 'const a = 1;', old: 10, new: 10 },
              { kind: '-', text: 'const b = 2;', old: 11 },
              { kind: '+', text: 'const b = 3;', new: 11 },
              { kind: '+', text: 'const c = 4;', new: 12 },
            ],
          },
        ],
      },
    },
    {
      path: 'gui/src/components/ChatMarkdown.tsx',
      additions: 120,
      deletions: 4,
      change: 'modified',
      diff: {
        path: 'gui/src/components/ChatMarkdown.tsx',
        binary: false,
        more: 0,
        hunks: [
          {
            header: 'export function ChatMarkdown() {',
            lines: [
              { kind: ' ', text: 'const line1 = 1;', old: 39, new: 39 },
              { kind: '+', text: 'const targetLine40 = true;', new: 40 },
              { kind: '+', text: 'return null;', new: 41 },
            ],
          },
        ],
      },
    },
  ],
  filesMore: 0,
  threads: [
    {
      path: 'gui/src/components/ChatMarkdown.tsx',
      line: 40,
      side: 'RIGHT',
      resolved: false,
      outdated: false,
      comments: [{ author: 'coderabbitai', body: 'Check image loading.', at: '2026-12-19T08:00:00Z', url: 'u1' }],
    },
    {
      path: 'gui/src/components/ChatMarkdown.tsx',
      line: 41,
      side: 'RIGHT',
      resolved: true,
      outdated: false,
      comments: [{ author: 'devon', body: 'Looks good.', at: '2026-12-19T09:00:00Z', url: 'u2' }],
    },
    {
      path: 'src/a.ts',
      line: 11,
      side: 'RIGHT',
      resolved: false,
      outdated: false,
      comments: [{ author: 'devon', body: 'Rename b.', at: '2026-12-19T09:30:00Z', url: 'u3' }],
    },
  ],
  threadsMore: 0,
  reviews: [],
  checks: [],
  checksMore: 0,
  at: '2026-12-20T08:00:00Z',
};

const PR_LIST_RE = /\/api\/workspace\/alpha\/pull-requests(\?.*)?$/;

async function mockCommonCodeRoutes(page: Page, workspaceId = 'alpha') {
  const repos = workspaceId === 'old'
    ? [{ name: 'NexusFlow', path: '/ws/old/NexusFlow', access: 'worktree', editable: false, isWorktree: true, isDirty: false, changeCount: 0, changedFiles: [], branch: 'old' }]
    : [
        { name: 'NexusFlow', path: '/ws/alpha/NexusFlow', access: 'worktree', editable: true, isWorktree: true, isDirty: false, changeCount: 0, changedFiles: [], branch: 'alpha' },
        { name: 'DocsRepo', path: '/ws/alpha/DocsRepo', access: 'worktree', editable: true, isWorktree: true, isDirty: false, changeCount: 0, changedFiles: [], branch: 'alpha' },
      ];
  await page.route(`**/api/workspace/${workspaceId}/repositories`, (route) => route.fulfill({ json: { repositories: repos } }));
  await page.route(`**/api/workspace/${workspaceId}/changes/diff*`, (route) => {
    const url = new URL(route.request().url());
    const file = url.searchParams.get('file') ?? 'unknown';
    const lines = Array.from({ length: 60 }, (_, idx) => `// ${file} line ${idx + 1}`).join('\n');
    return route.fulfill({ json: { diff: '', fileContent: lines } });
  });
}

async function mockPullRequests(page: Page) {
  await page.route(PR_LIST_RE, (route) => route.fulfill({ json: PR_LIST }));
  await page.route('**/api/workspace/alpha/pull-requests/NexusFlow/562', (route) => route.fulfill({ json: PR_VIEW }));
}

async function mockGoToFile(
  page: Page,
  options: {
    workspaceId?: string;
    files?: Array<{ repo: string; path: string }>;
    truncated?: boolean;
    problems?: Array<{ repo: string; problem: string }>;
    onList?: () => void;
    onFacts?: (repo: string, paths: string[]) => Array<{ path: string; commit?: { sha: string; at: string; subject: string }; lines?: number }> | Promise<Array<{ path: string; commit?: { sha: string; at: string; subject: string }; lines?: number }>>;
  } = {},
) {
  const workspaceId = options.workspaceId ?? 'alpha';
  const files = options.files ?? SAMPLE_FILES;
  await page.route(new RegExp(`/api/workspace/${workspaceId}/go-to-file$`), (route) => {
    options.onList?.();
    return route.fulfill({
      json: {
        files,
        truncated: options.truncated ?? false,
        problems: options.problems ?? [],
      },
    });
  });
  await page.route(new RegExp(`/api/workspace/${workspaceId}/go-to-file/facts\\?`), async (route) => {
    const url = new URL(route.request().url());
    const repo = url.searchParams.get('repo') ?? '';
    const paths = url.searchParams.getAll('path');
    const custom = options.onFacts ? await options.onFacts(repo, paths) : null;
    const facts = custom ?? paths.map((p, idx) => ({
      path: p,
      commit: {
        sha: `a1b2c3d${idx % 10}`,
        at: new Date(Date.now() - 2 * 3600_000).toISOString(),
        subject: `Update ${p.split('/').pop()}`,
      },
      lines: 100 + idx,
    }));
    await route.fulfill({ json: { facts } });
  });
}

const goToDialog = (page: Page) => page.getByRole('dialog', { name: 'Go to file' });

test.describe('Go to file (Ctrl+P)', () => {
  // A render loop is only logged by React, so it is caught here: no test may cause one.
  let loops: string[] = [];
  test.beforeEach(({ page }) => {
    loops = [];
    page.on('console', (message) => { if (message.type() === 'error' && message.text().includes('Maximum update depth exceeded')) loops.push(message.text()); });
  });
  test.afterEach(() => { expect(loops, 'a component re-rendered in a loop').toEqual([]); });

  test('opens on Ctrl+P without fetching on page load, toggles closed on Ctrl+P, and restores focus on Esc/veil', async ({ page }) => {
    let listCalls = 0;
    let prCalls = 0;
    page.on('request', (req) => {
      if (req.url().includes('/pull-requests')) prCalls += 1;
    });
    await mockCommonCodeRoutes(page);
    await mockGoToFile(page, { onList: () => { listCalls += 1; } });

    await page.goto('/#/workspaces/alpha/board');
    await expect(page.getByRole('heading', { name: 'Alpha work' })).toBeVisible();
    const triggerBtn = page.getByTestId('workspace-menu-toggle');
    await expect(triggerBtn).toBeVisible();
    expect(listCalls).toBe(0);

    await triggerBtn.focus();
    await expect(triggerBtn).toBeFocused();

    await page.keyboard.press('Control+p');
    const dialog = goToDialog(page);
    await expect(dialog).toBeVisible();
    const input = dialog.getByRole('combobox', { name: 'Go to file' });
    await expect(input).toBeFocused();
    await expect(input).toHaveAttribute('placeholder', 'File name, or : and a line number');
    await expect(dialog).toContainText('↑↓ to choose · Enter to open · : a line in the open file · Esc to close');
    await expect(dialog.getByRole('listbox')).toBeVisible();
    await expect(dialog.getByRole('option').first()).toBeVisible();
    expect(listCalls).toBe(1);
    // Opening reads the work's pull requests too, for the rows' +/- (none before it was opened).
    await expect.poll(() => prCalls).toBeGreaterThan(0);

    // Pressing Ctrl+P while open closes it and returns focus to opener
    await page.keyboard.press('Control+p');
    await expect(dialog).toHaveCount(0);
    await expect(triggerBtn).toBeFocused();

    // Esc also closes and returns focus to opener
    await page.keyboard.press('Control+p');
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(triggerBtn).toBeFocused();

    // Clicking the veil also closes and returns focus to opener
    await page.keyboard.press('Control+p');
    await expect(dialog).toBeVisible();
    await page.mouse.click(5, 5);
    await expect(dialog).toHaveCount(0);
    await expect(triggerBtn).toBeFocused();
  });

  test('stands down in xterm terminal and when Ctrl+K dialog is open', async ({ page }) => {
    await mockCommonCodeRoutes(page);
    await mockGoToFile(page);
    await page.route('**/api/terminals/bootstrap', (route) => route.fulfill({ json: { token: 'test-token', expiresAt: Date.now() + 300_000 } }));
    await page.route('**/api/terminals/alpha/status', (route) => route.fulfill({
      json: {
        available: true,
        sessions: [{ id: 'term-alpha', workspace: 'alpha', target: 'shell', label: 'bash', cwd: '/tmp/alpha', state: 'running' }],
        targets: [{ id: 'shell', name: 'Shell', available: true, reason: null }],
      },
    }));
    await page.routeWebSocket('**/ws/terminal', (socket) => {
      socket.onMessage((message) => {
        const parsed = JSON.parse(String(message));
        if (parsed.type !== 'attach') return;
        const terminal = { id: parsed.id, workspace: parsed.workspace, target: 'shell', label: 'bash', cwd: '/tmp/alpha', state: 'running' };
        socket.send(JSON.stringify({ type: 'ready', terminal, truncated: false }));
        socket.send(JSON.stringify({ type: 'replayed' }));
      });
    });

    await page.goto('/#/workspaces/alpha/chat');
    await chooseTerminal(page);
    const xtermInput = page.locator('.xterm-helper-textarea').first();
    await expect(xtermInput).toBeAttached();
    await xtermInput.focus();
    await page.keyboard.press('Control+p');
    await expect(goToDialog(page)).toHaveCount(0);

    // Also stands down when Ctrl+K (Find) dialog is open
    await page.goto('/#/workspaces/alpha/board');
    await expect(page.getByTestId('workspace-menu-toggle')).toBeVisible();
    // Until the terminal has left the screen it takes every key
    await expect(xtermInput).not.toBeFocused();
    await page.keyboard.press('Control+k');
    const findDialog = page.getByRole('dialog', { name: 'Jump to a workspace or page' });
    await expect(findDialog).toBeVisible();
    await page.keyboard.press('Control+p');
    await expect(goToDialog(page)).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(findDialog).toBeHidden();

    // Once outside terminal and other dialogs, Ctrl+P opens Go to file (also from a regular text box)
    await page.keyboard.press('Control+p');
    await expect(goToDialog(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(goToDialog(page)).toHaveCount(0);
  });

  test('fuzzy ranking order, bold matched letters, slash path query, and max 50 rows', async ({ page }) => {
    const manyFiles = [
      ...SAMPLE_FILES,
      ...Array.from({ length: 65 }, (_, i) => ({
        repo: 'NexusFlow',
        path: `src/generated/file-${String(i).padStart(2, '0')}.ts`,
      })),
    ];
    await mockCommonCodeRoutes(page);
    await mockGoToFile(page, { files: manyFiles });

    await page.goto('/#/workspaces/alpha/board');
    await expect(page.getByRole('heading', { name: 'Alpha work' })).toBeVisible();
    await page.keyboard.press('Control+p');
    const dialog = goToDialog(page);
    const input = dialog.getByRole('combobox', { name: 'Go to file' });
    const options = dialog.getByRole('option');

    // Empty query with no recent/PR shows at most 50 rows
    await expect(options).toHaveCount(50);

    // "chat" -> name starts with (shorter path chat-overview.md before ChatMarkdown.tsx) > name contains (useChat.ts) > path contains (notes.ts)
    await input.fill('chat');
    await expect(options.first()).toContainText('chat-overview.md');
    const texts = await options.allInnerTexts();
    const idxShortStart = texts.findIndex((t) => t.includes('chat-overview.md'));
    const idxLongStart = texts.findIndex((t) => t.includes('ChatMarkdown.tsx'));
    const idxNameContains = texts.findIndex((t) => t.includes('useChat.ts'));
    const idxPathContains = texts.findIndex((t) => t.includes('notes.ts'));
    expect(idxShortStart).toBe(0);
    expect(idxLongStart).toBeGreaterThan(idxShortStart);
    expect(idxNameContains).toBeGreaterThan(idxLongStart);
    expect(idxPathContains).toBeGreaterThan(idxNameContains);

    // Matched letters are bold
    const boldLetters = await options.first().locator('strong').allInnerTexts();
    expect(boldLetters.join('').toLowerCase()).toBe('chat');

    // Fuzzy subsequence ("cmk" -> ChatMarkdown.tsx)
    await input.fill('cmk');
    await expect(options.first()).toContainText('ChatMarkdown.tsx');
    const fuzzyBold = await options.first().locator('strong').allInnerTexts();
    expect(fuzzyBold.join('').toLowerCase()).toBe('cmk');

    // Query with "/" matches the path
    await input.fill('board/chat');
    await expect(options).toHaveCount(1);
    await expect(options.first()).toContainText('notes.ts');
    await expect(options.first()).toHaveAttribute('title', 'NexusFlow/gui/src/features/board/chat/notes.ts');
  });

  test('empty query shows recent files (newest first) then open PR files, with cached PR badges and visible-only facts <=20/call', async ({ page }) => {
    const extraFiles = [
      ...SAMPLE_FILES,
      ...Array.from({ length: 45 }, (_, i) => ({
        repo: i % 2 === 0 ? 'NexusFlow' : 'DocsRepo',
        path: `src/bulk/item-${String(i).padStart(2, '0')}.ts`,
      })),
    ];
    const factRequests: Array<{ repo: string; paths: string[] }> = [];
    const factsDeferred = Promise.withResolvers<void>();
    await mockCommonCodeRoutes(page);
    await mockPullRequests(page);
    await mockGoToFile(page, {
      files: extraFiles,
      onFacts: async (repo, paths) => {
        factRequests.push({ repo, paths });
        await factsDeferred.promise;
        return paths.map((p) => ({
          path: p,
          commit: { sha: 'fe5116de', at: new Date(Date.now() - 3600_000).toISOString(), subject: `Touched ${p.split('/').pop()}` },
          lines: 344,
        }));
      },
    });

    // Visit Pull requests first so PR cache is populated (Go to file reads cache only)
    await page.goto('/#/workspaces/alpha/pulls');
    await expect(page.getByRole('article', { name: 'Pull request #562' })).toBeVisible();

    // Seed 2 recent files in localStorage (newest first) via actual selection first: open QuickSwitch.tsx via Ctrl+P
    await page.keyboard.press('Control+p');
    let dialog = goToDialog(page);
    let input = dialog.getByRole('combobox', { name: 'Go to file' });

    // Before facts resolve: NO per-row "loading" text
    const options = dialog.getByRole('option');
    await expect(options.first()).toContainText('src/a.ts'.split('/').pop()!);
    await expect(dialog).not.toContainText(/loading/i);

    // PR badges appear immediately from cached PR data: #562 +120 −4 and 2 comments
    const chatRow = options.filter({ hasText: 'ChatMarkdown.tsx' });
    await expect(chatRow).toContainText('#562');
    await expect(chatRow).toContainText('+120');
    await expect(chatRow).toContainText('−4');
    await expect(chatRow).toContainText('2 comments');

    // Release facts and verify facts line appears
    factsDeferred.resolve();
    await expect(chatRow).toContainText('fe5116de');
    await expect(chatRow).toContainText('1 h ago');
    await expect(chatRow).toContainText('Touched ChatMarkdown.tsx');
    await expect(chatRow).toContainText('344 lines');

    // Verify every facts call asked for <= 20 paths and did not ask for off-screen rows
    expect(factRequests.length).toBeGreaterThan(0);
    for (const req of factRequests) {
      expect(req.paths.length).toBeGreaterThan(0);
      expect(req.paths.length).toBeLessThanOrEqual(20);
    }

    // Pick a non-PR file (QuickSwitch.tsx) to record it as recent and open Code window
    await input.fill('QuickSwitch');
    await expect(options.first()).toContainText('QuickSwitch.tsx');
    await input.press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Review', exact: true })).toBeVisible();
    await expect(page.getByTestId('review-repo-line')).toContainText('QuickSwitch.tsx');

    // Reopen Ctrl+P with empty query -> QuickSwitch.tsx (recent) appears BEFORE open PR files
    await page.keyboard.press('Control+p');
    dialog = goToDialog(page);
    await expect(dialog.getByRole('option').first()).toContainText('QuickSwitch.tsx');
    await expect(dialog.getByRole('option').nth(1)).toContainText('a.ts');
    await expect(dialog.getByRole('option').nth(2)).toContainText('ChatMarkdown.tsx');

    // Now test scrolling on a 50-row query: facts calls stay <= 20 per repo and scrolling back doesn't re-fetch
    const callsBeforeSearch = factRequests.length;
    input = dialog.getByRole('combobox', { name: 'Go to file' });
    await input.fill('item-');
    await expect(dialog.getByRole('option')).toHaveCount(45);
    await expect(dialog.getByRole('option').first()).toContainText('344 lines');

    const totalRequestedPaths = factRequests.slice(callsBeforeSearch).reduce((sum, r) => sum + r.paths.length, 0);
    expect(totalRequestedPaths).toBeLessThan(45);
    for (const req of factRequests.slice(callsBeforeSearch)) {
      expect(req.paths.length).toBeLessThanOrEqual(20);
    }

    // Scroll down to bottom, wait for bottom row's facts, then scroll back to top and confirm top rows aren't re-fetched
    const listbox = dialog.getByRole('listbox');
    await listbox.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await expect(dialog.getByRole('option').last()).toContainText('344 lines');

    const countAtBottom = factRequests.length;
    const requestedBeforeScrollBack = new Set(factRequests.flatMap((r) => r.paths.map((p) => `${r.repo}/${p}`)));
    await listbox.evaluate((el) => { el.scrollTop = 0; });
    await expect(dialog.getByRole('option').first()).toContainText('344 lines');
    // Cached facts show at once, so wait out the visibility update and the facts debounce before looking at requests.
    await page.waitForTimeout(450); // three times the 150 ms facts debounce
    // Ensure no already-cached path is requested a second time
    const laterRequests = factRequests.slice(countAtBottom);
    for (const req of laterRequests) {
      for (const p of req.paths) {
        expect(requestedBeforeScrollBack.has(`${req.repo}/${p}`)).toBe(false);
      }
    }
  });

  test('PR view Code tab icon opens Go to file, choosing a PR file switches to Code tab & scrolls, and :N works in PR view and Code window', async ({ page }) => {
    await mockCommonCodeRoutes(page);
    await mockPullRequests(page);
    await mockGoToFile(page);

    await page.goto('/#/workspaces/alpha/pulls');
    const prArticle = page.getByRole('article', { name: 'Pull request #562' });
    await expect(prArticle).toBeVisible();

    // Code tab search icon button above the file list (tooltip + aria-label, no text label)
    const searchIcon = prArticle.getByRole('button', { name: 'Go to file (Ctrl+P)' });
    await expect(searchIcon).toBeVisible();
    expect((await searchIcon.innerText()).trim()).toBe('');

    // Switch to Comments tab, then open Go to file with Ctrl+P and choose ChatMarkdown.tsx (in PR)
    await prArticle.getByRole('tab', { name: /Comments/ }).click();
    await expect(prArticle.getByRole('tab', { name: /Comments/ })).toHaveAttribute('aria-selected', 'true');

    await page.keyboard.press('Control+p');
    let dialog = goToDialog(page);
    await dialog.getByRole('combobox', { name: 'Go to file' }).fill('ChatMarkdown');
    await expect(dialog.getByRole('option').first()).toContainText('ChatMarkdown.tsx');
    await dialog.getByRole('combobox', { name: 'Go to file' }).press('Enter');
    await expect(dialog).toHaveCount(0);

    // Switched to Code tab and showing ChatMarkdown.tsx (not Code window!)
    await expect(prArticle.getByRole('tab', { name: /Code/ })).toHaveAttribute('aria-selected', 'true');
    await expect(prArticle.getByRole('region', { name: 'gui/src/components/ChatMarkdown.tsx' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Review', exact: true })).toHaveCount(0);

    // Click the Code tab search icon button and type :40 to jump to line 40 in PR view's open file
    await searchIcon.click();
    dialog = goToDialog(page);
    const input = dialog.getByRole('combobox', { name: 'Go to file' });
    await input.fill(':40');
    await expect(dialog.getByRole('option').first()).toContainText('Go to line 40');
    await input.press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect(prArticle.locator('tr[data-new-line="40"]')).toHaveClass(/outline-primary/);

    // Now type name:25 for a non-PR file -> opens Code window at line 25
    await page.keyboard.press('Control+p');
    dialog = goToDialog(page);
    await dialog.getByRole('combobox', { name: 'Go to file' }).fill('useChat:25');
    await expect(dialog.getByRole('option').first()).toContainText('useChat.ts');
    await dialog.getByRole('combobox', { name: 'Go to file' }).press('Enter');
    await expect(dialog).toHaveCount(0);

    const review = page.getByRole('region', { name: 'Review', exact: true });
    await expect(review).toBeVisible();
    await expect(review).toContainText('useChat.ts:25');

    // Inside Code window, :12 jumps to line 12 in the open file
    await page.keyboard.press('Control+p');
    dialog = goToDialog(page);
    await dialog.getByRole('combobox', { name: 'Go to file' }).fill(':12');
    await expect(dialog.getByRole('option').first()).toContainText('Go to line 12');
    await expect(dialog.getByRole('option').first()).toContainText('useChat.ts');
    await dialog.getByRole('combobox', { name: 'Go to file' }).press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect(review).toContainText('useChat.ts:12');
  });

  test('rows show the pull request’s +/- in green and red without visiting the Pull requests view first', async ({ page }) => {
    await mockCommonCodeRoutes(page);
    await mockPullRequests(page);
    await mockGoToFile(page, {});
    await page.goto('/#/workspaces/alpha/board');
    await expect(page.getByRole('heading', { name: 'Alpha work' })).toBeVisible();
    await page.keyboard.press('Control+p');
    const row = goToDialog(page).getByRole('option', { name: /a\.ts/ }).first();
    await expect(row).toContainText('#562');
    const colour = (text: string) => row.getByText(text, { exact: true }).evaluate((el) => getComputedStyle(el).color);
    const [plus, minus, plain] = await Promise.all([colour('+3'), colour('−1'), row.getByText('#562').evaluate((el) => getComputedStyle(el).color)]);
    expect(plus).not.toBe(plain);
    expect(minus).not.toBe(plain);
    expect(plus).not.toBe(minus);
  });

  test('shows the badges of every repository’s open pull request, not only the first', async ({ page }) => {
    await mockCommonCodeRoutes(page);
    const docsItem = { ...PR_LIST.pullRequests[0], repo: 'DocsRepo', hostRepo: 'o/docs', number: 90, url: 'https://github.com/o/docs/pull/90' };
    const docsView = {
      ...PR_VIEW, repo: 'DocsRepo', hostRepo: 'o/docs', number: 90, url: 'https://github.com/o/docs/pull/90', threads: [],
      files: [{ path: 'guides/chat-overview.md', additions: 7, deletions: 2, change: 'modified', diff: { path: 'guides/chat-overview.md', binary: false, more: 0, hunks: [] } }],
    };
    await page.route(PR_LIST_RE, (route) => route.fulfill({ json: { ...PR_LIST, pullRequests: [...PR_LIST.pullRequests, docsItem] } }));
    await page.route('**/api/workspace/alpha/pull-requests/NexusFlow/562', (route) => route.fulfill({ json: PR_VIEW }));
    await page.route('**/api/workspace/alpha/pull-requests/DocsRepo/90', (route) => route.fulfill({ json: docsView }));
    await mockGoToFile(page, {});
    await page.goto('/#/workspaces/alpha/board');
    await expect(page.getByRole('heading', { name: 'Alpha work' })).toBeVisible();
    await page.keyboard.press('Control+p');
    const dialog = goToDialog(page);
    await expect(dialog.getByRole('option', { name: /a\.ts/ }).first()).toContainText('#562');
    await expect(dialog.getByRole('option', { name: /chat-overview\.md/ })).toContainText('#90');
  });

  test('Tab and Shift+Tab stay inside the dialog', async ({ page }) => {
    await mockCommonCodeRoutes(page);
    await mockPullRequests(page);
    await mockGoToFile(page, {});
    await page.goto('/#/workspaces/alpha/board');
    await expect(page.getByRole('heading', { name: 'Alpha work' })).toBeVisible();
    await page.keyboard.press('Control+p');
    const dialog = goToDialog(page);
    const search = dialog.getByRole('combobox', { name: 'Go to file' });
    const close = dialog.getByRole('button', { name: 'Close' });
    await expect(search).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(close).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(search).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(close).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(search).toBeFocused();
  });

  test(':N says "Open a file first." when nothing is open', async ({ page }) => {
    await mockCommonCodeRoutes(page);
    await mockGoToFile(page);
    await page.goto('/#/workspaces/alpha/board');
    await expect(page.getByRole('heading', { name: 'Alpha work' })).toBeVisible();

    await page.keyboard.press('Control+p');
    const dialog = goToDialog(page);
    const input = dialog.getByRole('combobox', { name: 'Go to file' });
    await input.fill(':40');
    await expect(dialog.getByRole('option').first()).toContainText('Open a file first.');
    await input.press('Enter');
    // Dialog stays open because there is nothing to jump to
    await expect(dialog).toBeVisible();
  });

  test('error with retry icon, truncated notice, and repository problems', async ({ page }) => {
    let fail = true;
    await mockCommonCodeRoutes(page);
    await page.route(/\/api\/workspace\/alpha\/go-to-file$/, (route) => {
      if (fail) return route.fulfill({ status: 500, json: { error: 'Git could not list files.' } });
      return route.fulfill({
        json: {
          files: SAMPLE_FILES.slice(0, 2),
          truncated: true,
          problems: [{ repo: 'BrokenRepo', problem: 'Not a git repository.' }],
        },
      });
    });
    await page.route(/\/api\/workspace\/alpha\/go-to-file\/facts\?/, (route) => route.fulfill({ json: { facts: [] } }));

    await page.goto('/#/workspaces/alpha/board');
    await expect(page.getByRole('heading', { name: 'Alpha work' })).toBeVisible();
    await page.keyboard.press('Control+p');
    const dialog = goToDialog(page);
    await expect(dialog.getByRole('alert')).toContainText('Git could not list files.');

    fail = false;
    await dialog.getByRole('button', { name: 'Retry' }).click();
    await expect(dialog.getByRole('option')).toHaveCount(2);
    await expect(dialog).toContainText('Only the first 50,000 files are listed.');
    await expect(dialog).toContainText('BrokenRepo');
    await expect(dialog).toContainText('Not a git repository.');
  });

  test('fits cleanly at 420 px with >= 12 px text, >= 32 px rows, and no horizontal scroll', async ({ page }) => {
    await page.setViewportSize({ width: 420, height: 780 });
    await mockCommonCodeRoutes(page);
    await mockGoToFile(page);
    await page.goto('/#/workspaces/alpha/board');
    await expect(page.getByRole('heading', { name: 'Alpha work' })).toBeVisible();

    await page.keyboard.press('Control+p');
    const dialog = goToDialog(page);
    await expect(dialog).toBeVisible();
    const row = dialog.getByRole('option').filter({ hasText: 'cacheHelper.ts' });
    await expect(row).toBeVisible();
    await expect(row).toHaveAttribute('title', 'NexusFlow/gui/src/features/workspace-shell/very/deep/nested/folder/cacheHelper.ts');

    const metrics = await dialog.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const listbox = el.querySelector('[role="listbox"]');
      const rows = Array.from(el.querySelectorAll<HTMLElement>('[role="option"]'));
      const minRowHeight = rows.reduce((min, r) => Math.min(min, r.getBoundingClientRect().height), Infinity);
      const textEls = Array.from(el.querySelectorAll<HTMLElement>('*')).filter((n) => {
        if (n.classList.contains('sr-only')) return false;
        return Array.from(n.childNodes).some((c) => c.nodeType === Node.TEXT_NODE && c.textContent?.trim());
      });
      const minFontSize = textEls.reduce((min, n) => Math.min(min, parseFloat(getComputedStyle(n).fontSize)), Infinity);
      return {
        fitsViewport: box.left >= 0 && box.right <= window.innerWidth + 1,
        dialogOverflow: el.scrollWidth > el.clientWidth + 1,
        listOverflow: listbox ? listbox.scrollWidth > listbox.clientWidth + 1 : false,
        pageOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        minRowHeight,
        minFontSize,
      };
    });

    expect(metrics.fitsViewport).toBe(true);
    expect(metrics.dialogOverflow).toBe(false);
    expect(metrics.listOverflow).toBe(false);
    expect(metrics.pageOverflow).toBe(false);
    expect(metrics.minRowHeight).toBeGreaterThanOrEqual(32);
    expect(metrics.minFontSize).toBeGreaterThanOrEqual(12);
  });

  test('archived work, whose worktrees were returned, offers no Go to file', async ({ page }) => {
    let asked = false;
    await mockCommonCodeRoutes(page, 'old');
    await page.route('**/api/workspace/old/go-to-file**', (route) => { asked = true; return route.fulfill({ json: { files: [], truncated: false, problems: [] } }); });

    await page.goto('/#/workspaces/old');
    await expect(page.getByRole('status').filter({ hasText: 'Archived on' })).toBeVisible();
    await page.keyboard.press('Control+p');
    await expect(goToDialog(page)).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Review', exact: true })).toHaveCount(0);
    expect(asked).toBe(false);
  });
});
