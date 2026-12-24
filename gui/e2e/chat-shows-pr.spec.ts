import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { planFile } from './planData';

/**
 * The chat shows the pull request: AI show_in_reader reveals, PR and comment cards under paragraphs in answers,
 * and suggestion chips above the message box.
 */
const workspaces = [
  {
    repos: ['/ws/alpha/NexusFlow'],
    assistants: [],
    mode: 'worktree',
    createdAt: '2026-12-01T00:00:00.000Z',
    id: 'alpha',
    branchName: 'alpha',
    name: 'Alpha work',
    description: 'Chat shows PR test',
    workspacePath: '/ws/alpha',
  },
  {
    repos: ['/ws/restored-work/NexusFlow'],
    assistants: [],
    mode: 'worktree',
    createdAt: '2026-11-01T00:00:00.000Z',
    // Archived once and restored: the old archive record stays, but the work is not archived.
    archive: { archivedAt: '2026-12-05T00:00:00.000Z' },
    id: 'restored-work',
    branchName: 'restored-work',
    name: 'Restored work',
    description: 'Restored work test',
    workspacePath: '/ws/restored-work',
  },
  {
    repos: ['/ws/archived-work/NexusFlow'],
    assistants: [],
    mode: 'worktree',
    createdAt: '2026-11-01T00:00:00.000Z',
    archivedAt: '2026-12-05T00:00:00.000Z',
    id: 'archived-work',
    branchName: 'archived-work',
    name: 'Archived work',
    description: 'Archived work test',
    workspacePath: '/ws/archived-work',
  },
];

test.use({
  workspacesData: [workspaces, { option: true }],
  viewport: { width: 1280, height: 800 },
  sidebarDocked: false,
});

const PR_URL = 'https://github.com/o/r/pull/562';
const COMMENT_1_URL = `${PR_URL}#discussion_r101`;
const COMMENT_2_URL = `${PR_URL}#discussion_r202`;
const REPLY_1_URL = `${PR_URL}#discussion_r102`;
const ISSUE_COMMENT_URL = `${PR_URL}#issuecomment-303`;
const OTHER_PR_URL = 'https://github.com/someone/other-repo/pull/99';

const basePrView = {
  repo: 'NexusFlow',
  hostRepo: 'o/r',
  number: 562,
  title: 'Read an answer as a page',
  url: PR_URL,
  state: 'OPEN' as const,
  draft: false,
  head: 'feat/answer-document',
  base: 'main',
  headSha: 'a'.repeat(40),
  commits: 6,
  additions: 4,
  deletions: 1,
  mergedAt: null,
  mergeable: 'MERGEABLE',
  mergeState: 'CLEAN',
  reviewDecision: null,
  mergeMethod: 'merge' as const,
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
      path: 'docs/readme.md',
      additions: 1,
      deletions: 0,
      change: 'modified',
      diff: {
        path: 'docs/readme.md',
        binary: false,
        more: 0,
        hunks: [{ header: '', lines: [{ kind: '+', text: 'Hello', new: 1 }] }],
      },
    },
  ],
  filesMore: 0,
  threads: [
    {
      path: 'docs/readme.md',
      line: 1,
      side: 'RIGHT' as const,
      resolved: true,
      outdated: false,
      comments: [
        { author: 'coderabbitai', body: 'Say who it is for.', at: '2026-12-19T06:30:00Z', url: COMMENT_1_URL },
        { author: 'antan87', body: 'Fixed in a729701f.', at: '2026-12-19T07:00:00Z', url: REPLY_1_URL },
      ],
    },
    {
      path: 'src/a.ts',
      line: 11,
      side: 'RIGHT' as const,
      resolved: false,
      outdated: false,
      comments: [
        { author: 'coderabbitai', body: '**Preserve line locations.**\n\nA link to a line opens the file, not the line.', at: '2026-12-19T08:00:00Z', url: COMMENT_2_URL },
      ],
    },
  ],
  threadsMore: 0,
  reviews: [
    { author: 'coderabbitai', state: 'commented', body: 'Two findings, both small.', at: '2026-12-19T08:00:00Z', url: `${PR_URL}#pullrequestreview-999` },
  ],
  issueComments: [
    { author: 'coderabbitai', body: 'Walkthrough summary for the whole PR.', at: '2026-12-19T08:05:00Z', url: ISSUE_COMMENT_URL },
  ],
  checks: [
    { group: 'CI', name: 'build (ubuntu)', state: 'success' as const, url: 'https://github.com/o/r/actions/1' },
    { group: 'Security Analysis', name: 'CodeQL', state: 'success' as const },
  ],
  checksMore: 0,
  at: '2026-12-20T08:00:00Z',
};

const listedOpen = {
  pullRequests: [{ repo: 'NexusFlow', number: 562, title: 'Read an answer as a page', state: 'OPEN', url: PR_URL }],
  notes: [],
  pending: false,
};

interface MockState {
  status: 'ready' | 'working';
  entries: Array<Record<string, unknown>>;
  queue: Array<{ id: string; text: string }>;
  prList: object;
  prDetail: object | null;
  detailFails: boolean;
  detailRequests: number;
  /** While set, detail reads wait for it: a slow GitHub. */
  detailHold?: Promise<void>;
  posted: Array<Record<string, unknown>>;
}

function makeState(overrides: Partial<MockState> = {}): MockState {
  return {
    status: 'ready',
    entries: [],
    queue: [],
    prList: listedOpen,
    prDetail: basePrView,
    detailFails: false,
    detailRequests: 0,
    posted: [],
    ...overrides,
  };
}

const sseFrame = (type: string, body: Record<string, unknown>, id: string) =>
  `event: ${type}\nid: ${id}\ndata: ${JSON.stringify({ type, ...body })}\n\n`;

async function mockApp(page: Page, state: MockState, options: { screenEvents?: () => string; workspace?: string } = {}) {
  const ws = options.workspace ?? 'alpha';
  await page.addInitScript(() => {
    localStorage.setItem('contextspace_chat_layout_v1', JSON.stringify({ hidden: false, percent: 50 }));
  });
  await page.routeWebSocket('**/ws/terminal', (socket) => socket.close());
  await page.route(`**/api/workspace/${ws}/plan`, (route) => route.fulfill({ json: planFile() }));
  await page.route(new RegExp(`/api/workspace/${ws}/pull-requests(\\?.*)?$`), (route) =>
    route.fulfill({ json: state.prList }),
  );
  await page.route(`**/api/workspace/${ws}/pull-requests/NexusFlow/562`, async (route) => {
    state.detailRequests += 1;
    if (state.detailHold) await state.detailHold;
    if (state.detailFails || !state.prDetail) {
      return route.fulfill({ status: 502, json: { error: 'GitHub did not answer' } });
    }
    return route.fulfill({ json: state.prDetail });
  });
  // The chat's stream stays open, as a real one does: a stream that ends reads as a dropped connection, and the chat
  // then refuses to send. Each load reads the test's current state through a plain request.
  await page.addInitScript((workspace) => {
    const originalFetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
      if (method === 'GET' && new URL(url, location.href).pathname === `/api/workspace/${workspace}/conversation`) {
        const stream = new ReadableStream({
          async start(controller) {
            const body = await originalFetch(`/api/workspace/${workspace}/conversation-snapshot-for-test`).then((r) => r.text());
            controller.enqueue(new TextEncoder().encode(body));
            init?.signal?.addEventListener('abort', () => {
              try { controller.close(); } catch { /* already closed */ }
            });
          },
        });
        return Promise.resolve(new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }));
      }
      return originalFetch(input, init);
    };
  }, ws);
  await page.route(`**/api/workspace/${ws}/conversation-snapshot-for-test`, (route) => route.fulfill({
    status: 200,
    contentType: 'text/event-stream',
    body: `data: ${JSON.stringify({ id: `conv-${ws}`, agent: 'claude', agentName: 'Claude', status: state.status, entries: state.entries, queue: state.queue, commands: null, model: null, memoryTokens: null })}\n\n`,
  }));
  await page.route(`**/api/workspace/${ws}/conversation`, async (route) => {
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      state.posted.push(body);
      if (body.action === 'send' && typeof body.text === 'string') {
        state.entries = [...state.entries, { kind: 'user', text: body.text }];
      } else if (body.action === 'queue' && typeof body.text === 'string') {
        state.queue = [...state.queue, { id: String(body.queuedId ?? 'q1'), text: body.text }];
      }
      return route.fulfill({ json: { ok: true } });
    }
    const snapshot = {
      id: `conv-${ws}`,
      agent: 'claude',
      agentName: 'Claude',
      status: state.status,
      entries: state.entries,
      queue: state.queue,
      commands: null,
      model: null,
      memoryTokens: null,
    };
    return route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: `data: ${JSON.stringify(snapshot)}\n\n`,
    });
  });
  if (options.screenEvents) {
    await page.route(`**/api/workspace/${ws}/screen-events**`, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: options.screenEvents!(),
      }),
    );
  }
}

const convo = (page: Page) => page.getByRole('region', { name: 'Conversation', exact: true });
const prPanel = (page: Page) => page.getByRole('article', { name: 'Pull request #562' });

test.describe('The chat shows the pull request', () => {
  test('a fresh show event with view pull-request opens the PR view at the comment while a replayed one does not', async ({ page }) => {
    const state = makeState();
    const oldTime = new Date(Date.now() - 120_000).toISOString();
    let sendFresh = false;
    await mockApp(page, state, {
      screenEvents: () => {
        const replay = sseFrame(
          'screen',
          {
            event: {
              id: 'replay-pr',
              timestamp: oldTime,
              harness: 'claude',
              event: 'show',
              payload: { view: 'pull-request', repo: 'NexusFlow', number: 562, tab: 'comments', comment: COMMENT_2_URL },
            },
          },
          oldTime,
        );
        if (!sendFresh) return replay;
        const freshTime = new Date(Date.now() + 5_000).toISOString();
        return (
          replay +
          sseFrame(
            'screen',
            {
              event: {
                id: 'fresh-pr',
                timestamp: freshTime,
                harness: 'claude',
                event: 'show',
                payload: { view: 'pull-request', repo: 'NexusFlow', number: 562, tab: 'comments', comment: COMMENT_2_URL },
              },
            },
            freshTime,
          )
        );
      },
    });

    await page.goto('/#/workspaces/alpha/chat');
    const composer = convo(page).getByRole('textbox', { name: 'Message', exact: true });
    await expect(composer).toBeVisible();
    // Replayed event must NOT steal the panel.
    await expect(page).toHaveURL(/#\/workspaces\/alpha\/chat$/);
    await expect(prPanel(page)).toHaveCount(0);

    // Focus composer and type before fresh event arrives: opening PR view must not steal focus.
    await composer.focus();
    await composer.fill('Still typing');
    sendFresh = true;

    // Trigger screen-events reconnect (EventSource closes on finite mock body and retries).
    await expect(prPanel(page)).toBeVisible({ timeout: 8000 });
    await expect(page).toHaveURL(/#\/workspaces\/alpha\/pulls$/);
    await expect(prPanel(page).getByRole('tab', { name: /Comments/ })).toHaveAttribute('aria-selected', 'true');
    const highlighted = prPanel(page).locator('[data-highlighted="true"]');
    await expect(highlighted).toHaveCount(1);
    await expect(highlighted).toContainText('Preserve line locations.');
    await expect(composer).toBeFocused();
  });

  test('an answer with a PR link shows the card with Show and Merge now, a comment link opens Code at its line, and foreign links stay plain', async ({ page }) => {
    const state = makeState({
      entries: [
        { kind: 'user', text: 'What is the PR status?' },
        {
          kind: 'agent',
          text: [
            `Here is the pull request: [PR #562](${PR_URL}).`,
            `CodeRabbit flagged a line in ${COMMENT_2_URL}.`,
            `See also the resolved comment ${COMMENT_1_URL} and summary ${ISSUE_COMMENT_URL}.`,
            `Unrelated work lives at ${OTHER_PR_URL}.`,
          ].join('\n\n'),
        },
      ],
    });
    await mockApp(page, state);
    await page.goto('/#/workspaces/alpha/chat');

    // PR card under the first paragraph.
    const prCard = convo(page).getByTestId('chat-pr-card');
    await expect(prCard).toBeVisible();
    await expect(prCard).toContainText('#562');
    await expect(prCard).toContainText('Read an answer as a page');
    await expect(prCard.getByRole('img', { name: '2 passed', exact: true })).toBeVisible();
    // The words behind the sign also come by keyboard.
    await prCard.getByRole('group', { name: 'Checks' }).focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    await expect(page.getByText('Checks: 2 passed', { exact: true })).toBeVisible();
    await expect(prCard).toContainText('1 of 2 open');
    // Same Merge now icon with confirm.
    await expect(prCard.getByRole('button', { name: 'Merge #562 into main' })).toBeVisible();

    // Comment cards under the comment paragraphs.
    const commentCards = convo(page).getByTestId('chat-pr-comment-card');
    await expect(commentCards).toHaveCount(3);
    // Review comment with bold first line, author, file and line.
    await expect(commentCards.nth(0)).toContainText('coderabbitai');
    await expect(commentCards.nth(0)).toContainText('a.ts line 11');
    await expect(commentCards.nth(0)).toContainText('Preserve line locations.');
    // Resolved comment includes reply under it.
    await expect(commentCards.nth(1)).toContainText('Say who it is for.');
    await expect(commentCards.nth(1)).toContainText('antan87');
    await expect(commentCards.nth(1)).toContainText('Fixed in a729701f.');
    // Issue comment (not on a line).
    await expect(commentCards.nth(2)).toContainText('Walkthrough summary for the whole PR.');

    // Foreign link stays a plain link (no card for #99).
    await expect(convo(page).getByRole('link', { name: OTHER_PR_URL })).toBeVisible();
    await expect(convo(page).getByTestId('chat-pr-card')).toHaveCount(1);

    // Show on PR card opens PR view.
    await prCard.getByRole('button', { name: 'Show pull request #562' }).click();
    await expect(prPanel(page)).toBeVisible();

    // Show on comment card opens Code tab at its line.
    await commentCards.nth(0).getByRole('button', { name: /Show comment/ }).click();
    await expect(prPanel(page).getByRole('tab', { name: /Code/ })).toHaveAttribute('aria-selected', 'true');
    await expect(prPanel(page).locator('tr[data-new-line="11"]')).toBeVisible();
    await expect(prPanel(page).locator('tr[data-new-line="11"]')).toHaveClass(/outline-primary/);

    // Show on issue comment (not on a line) opens Comments tab.
    await commentCards.nth(2).getByRole('button', { name: /Show comment/ }).click();
    await expect(prPanel(page).getByRole('tab', { name: /Comments/ })).toHaveAttribute('aria-selected', 'true');
    await expect(prPanel(page).locator('[data-highlighted="true"]')).toContainText('Walkthrough summary for the whole PR.');
  });

  test('chips appear only with an open PR, send or queue on click, never come back, and stay hidden in archived work or while waiting', async ({ page }) => {
    const state = makeState();
    await mockApp(page, state);
    await page.goto('/#/workspaces/alpha/chat');

    const chips = convo(page).getByTestId('pr-suggestion-chips');
    await expect(chips).toBeVisible();
    await expect(chips.getByRole('button', { name: 'What did CodeRabbit say?' })).toBeVisible();
    await expect(chips.getByRole('button', { name: 'What changed?' })).toBeVisible();
    await expect(chips.getByRole('button', { name: "What's left before merge?" })).toBeVisible();

    // Clicking a chip sends it and hides it so it does not come back.
    await chips.getByRole('button', { name: 'What changed?' }).click();
    await expect.poll(() => state.posted).toContainEqual(expect.objectContaining({ action: 'send', text: 'What changed?' }));
    await expect(chips.getByRole('button', { name: 'What changed?' })).toHaveCount(0);

    // While the agent is working, clicking a chip queues it like any message.
    state.status = 'working';
    await page.reload();
    await expect(chips.getByRole('button', { name: 'What changed?' })).toHaveCount(0);
    await chips.getByRole('button', { name: 'What did CodeRabbit say?' }).click();
    await expect.poll(() => state.posted).toContainEqual(expect.objectContaining({ action: 'queue', text: 'What did CodeRabbit say?' }));
    await expect(chips.getByRole('button', { name: 'What did CodeRabbit say?' })).toHaveCount(0);

    // While a question card waits, chips are hidden.
    state.entries = [
      ...state.entries,
      { kind: 'question', requestId: 'q1', status: 'waiting', message: 'Pick one', fields: [] },
    ];
    await page.reload();
    await expect(convo(page).getByTestId('pr-suggestion-chips')).toHaveCount(0);
  });

  test('no chips without an open PR and no chips in archived work', async ({ page }) => {
    const state = makeState();
    await mockApp(page, state);
    await page.goto('/#/workspaces/alpha/chat');
    await expect(convo(page).getByTestId('pr-suggestion-chips')).toBeVisible();

    state.prList = { pullRequests: [{ repo: 'NexusFlow', number: 562, title: 'Merged PR', state: 'MERGED', url: PR_URL }], notes: [], pending: false };
    state.prDetail = { ...basePrView, state: 'MERGED', mergedAt: '2026-12-20T07:00:00Z' };
    await page.reload();
    await expect(convo(page).getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
    await expect(convo(page).getByTestId('pr-suggestion-chips')).toHaveCount(0);

    const archivedState = makeState();
    await mockApp(page, archivedState, { workspace: 'archived-work' });
    await page.goto('/#/workspaces/archived-work/chat');
    await expect(convo(page).getByTestId('pr-suggestion-chips')).toHaveCount(0);
  });

  test('the 60 s refetch keeps PR cards, asked chips and the open PR view intact', async ({ page }) => {
    await page.clock.install();
    const state = makeState({
      entries: [
        { kind: 'agent', text: `Opened ${PR_URL} and addressed ${COMMENT_2_URL}.` },
      ],
    });
    await mockApp(page, state);
    await page.goto('/#/workspaces/alpha/chat');

    const chips = convo(page).getByTestId('pr-suggestion-chips');
    await expect(convo(page).getByTestId('chat-pr-card')).toBeVisible();
    await expect(chips.getByRole('button', { name: 'What changed?' })).toBeVisible();

    // Ask one chip and open Checks tab manually.
    await chips.getByRole('button', { name: 'What changed?' }).click();
    await expect(chips.getByRole('button', { name: 'What changed?' })).toHaveCount(0);
    await convo(page).getByTestId('chat-pr-card').getByRole('button', { name: 'Show pull request #562' }).click();
    await expect(prPanel(page)).toBeVisible();
    await prPanel(page).getByRole('tab', { name: /Checks/ }).click();
    await expect(prPanel(page).getByRole('tab', { name: /Checks/ })).toHaveAttribute('aria-selected', 'true');

    const beforeCount = state.detailRequests;
    await page.clock.fastForward(61_000);
    await expect.poll(() => state.detailRequests).toBeGreaterThan(beforeCount);

    // Card did not revert to plain link, asked chip did not return, PR view stayed on Checks tab.
    await expect(convo(page).getByTestId('chat-pr-card')).toBeVisible();
    await expect(chips.getByRole('button', { name: 'What changed?' })).toHaveCount(0);
    await expect(prPanel(page).getByRole('tab', { name: /Checks/ })).toHaveAttribute('aria-selected', 'true');
  });

  test('a comment on GitHub is one quiet line in the chat; Show opens it at its line, and it does not come back', async ({ page }) => {
    await page.clock.install();
    const state = makeState();
    await mockApp(page, state);
    await page.goto('/#/workspaces/alpha/chat');

    // The answered conversation and the general comments from before the first look are not news.
    const news = convo(page).getByTestId('pr-news');
    await expect(news).toHaveText('CodeRabbit commented on #562 · a.ts line 11');
    if (process.env.PR_NEWS_PICTURES) await page.screenshot({ path: `${process.env.PR_NEWS_PICTURES}/news-github.png` });
    await news.getByRole('button', { name: 'Show the comments on #562' }).click();
    await expect(prPanel(page).getByRole('tab', { name: /Code/ })).toHaveAttribute('aria-selected', 'true');
    await expect(prPanel(page).locator('tr[data-new-line="11"]')).toHaveClass(/outline-primary/);
    await expect(news).toHaveCount(0);

    // A later read brings a general comment by someone else; our own answer is not news.
    state.prDetail = { ...basePrView, issueComments: [...basePrView.issueComments,
      { author: 'dana', body: 'Looks good to me.', at: '2026-12-20T09:00:00Z', url: `${PR_URL}#issuecomment-304` },
      { author: 'antan87', body: 'Thanks!', at: '2026-12-20T09:05:00Z', url: `${PR_URL}#issuecomment-305`, mine: true }] };
    await page.clock.fastForward(121_000);
    await expect(news).toHaveText('dana commented on #562');
    await news.getByRole('button', { name: 'Dismiss' }).click();
    await expect(news).toHaveCount(0);

    await page.reload();
    await expect(convo(page).getByTestId('pr-suggestion-chips')).toBeVisible();
    await expect(news).toHaveCount(0);
  });

  test('several comments on Azure DevOps are one line too, and Show opens the list of comments', async ({ page }) => {
    const url = 'https://dev.azure.com/org/My%20Project/_git/repo/pullrequest/562';
    const thread = (id: number, author: string) => ({ path: 'src/a.ts', line: 10 + id, side: 'RIGHT', resolved: false, outdated: false,
      comments: [{ author, body: `Comment ${id}`, at: '2026-12-19T08:00:00Z', url: `${url}?discussionId=${id}#comment-1` }] });
    const state = makeState({
      prList: { pullRequests: [{ host: 'azure', repo: 'NexusFlow', number: 562, title: 'Read an answer as a page', state: 'OPEN', url }], notes: [], pending: false },
      prDetail: { ...basePrView, host: 'azure', hostRepo: 'org/My Project/repo', url, threads: [thread(1, 'Alice'), thread(2, 'Bo')], reviews: [], issueComments: [] },
    });
    await mockApp(page, state);
    await page.goto('/#/workspaces/alpha/chat');

    const news = convo(page).getByTestId('pr-news');
    await expect(news).toHaveText('Alice and Bo left 2 comments on #562 · a.ts');
    if (process.env.PR_NEWS_PICTURES) await page.screenshot({ path: `${process.env.PR_NEWS_PICTURES}/news-azure.png` });
    await news.getByRole('button', { name: 'Show the comments on #562' }).click();
    await expect(prPanel(page).getByRole('tab', { name: /Comments/ })).toHaveAttribute('aria-selected', 'true');
    await expect(prPanel(page)).toContainText('Comment 2');
    await expect(news).toHaveCount(0);
  });

  test('links in a tight list get their cards', async ({ page }) => {
    const state = makeState({ entries: [{ kind: 'agent', text: `Two things:\n\n- The pull request: ${PR_URL}\n- The open comment: ${COMMENT_2_URL}` }] });
    await mockApp(page, state);
    await page.goto('/#/workspaces/alpha/chat');
    await expect(convo(page).getByTestId('chat-pr-card')).toHaveCount(1);
    await expect(convo(page).getByTestId('chat-pr-comment-card')).toHaveCount(1);
    await expect(convo(page).getByTestId('chat-pr-comment-card')).toContainText('Preserve line locations.');
  });

  test('restored work, which keeps its old archive record, offers the chips', async ({ page }) => {
    const restored = makeState();
    await mockApp(page, restored, { workspace: 'restored-work' });
    await page.goto('/#/workspaces/restored-work/chat');
    await expect(convo(page).getByTestId('pr-suggestion-chips').getByRole('button', { name: 'What changed?' })).toBeEnabled();
  });

  for (const late of [false, true]) test(`a comment newer than the PR view's read is found after one fresh read${late ? ', also when the screen shows that read a moment after it is back' : ''}`, async ({ page }) => {
    const NEW_URL = `${PR_URL}#discussion_r909`;
    const withNew = { ...basePrView, threads: [...basePrView.threads, { path: 'src/a.ts', line: 12, side: 'RIGHT' as const, resolved: false, outdated: false, comments: [{ author: 'coderabbitai', body: 'A brand new finding.', at: '2026-12-20T09:00:00Z', url: NEW_URL }] }] };
    const state = makeState();
    let sendFresh = false;
    await mockApp(page, state, {
      screenEvents: () => {
        if (!sendFresh) return '';
        const time = new Date(Date.now() + 5_000).toISOString();
        return sseFrame('screen', { event: { id: 'fresh-new', timestamp: time, harness: 'claude', event: 'show', payload: { view: 'pull-request', repo: 'NexusFlow', number: 562, tab: 'comments', comment: NEW_URL } } }, time);
      },
    });
    await page.goto('/#/workspaces/alpha/pulls');
    await expect(prPanel(page)).toBeVisible();
    // The query library tells the screen about new data with a timer of 0 ms, so a busy browser can run that later.
    if (late) await page.evaluate(() => {
      const timer = window.setTimeout.bind(window);
      window.setTimeout = ((run: TimerHandler, ms = 0, ...rest: unknown[]) => timer(run, ms || 25, ...rest)) as typeof window.setTimeout;
    });
    // GitHub has the new comment now; the view still shows its earlier read.
    state.prDetail = withNew;
    sendFresh = true;
    const highlighted = prPanel(page).locator('[data-highlighted="true"]');
    await expect(highlighted).toContainText('A brand new finding.', { timeout: 10_000 });
  });

  test('a tab you choose while a chat request waits on a fresh read stays chosen', async ({ page }) => {
    const NEW_URL = `${PR_URL}#discussion_r909`;
    const withNew = { ...basePrView, threads: [...basePrView.threads, { path: 'src/a.ts', line: 12, side: 'RIGHT' as const, resolved: false, outdated: false, comments: [{ author: 'coderabbitai', body: 'A brand new finding.', at: '2026-12-20T09:00:00Z', url: NEW_URL }] }] };
    const state = makeState();
    let sendFresh = false;
    await mockApp(page, state, {
      screenEvents: () => {
        if (!sendFresh) return '';
        const time = new Date(Date.now() + 5_000).toISOString();
        return sseFrame('screen', { event: { id: 'fresh-wait', timestamp: time, harness: 'claude', event: 'show', payload: { view: 'pull-request', repo: 'NexusFlow', number: 562, tab: 'comments', comment: NEW_URL } } }, time);
      },
    });
    await page.goto('/#/workspaces/alpha/pulls');
    await expect(prPanel(page)).toBeVisible();
    let release!: () => void;
    state.detailHold = new Promise<void>((resolve) => { release = resolve; });
    state.prDetail = withNew;
    const before = state.detailRequests;
    sendFresh = true;
    await expect.poll(() => state.detailRequests, { timeout: 10_000 }).toBeGreaterThan(before);
    await expect(prPanel(page).getByRole('tab', { name: /Comments/ })).toHaveAttribute('aria-selected', 'true');
    await prPanel(page).getByRole('tab', { name: /Checks/ }).click();
    // Wait for the fresh read to land (the comment count grows), so the checks below follow it.
    const comments = prPanel(page).getByRole('tab', { name: /Comments/ });
    const countBefore = await comments.textContent();
    release();
    state.detailHold = undefined;
    await expect(comments).not.toHaveText(countBefore ?? '', { timeout: 10_000 });
    await expect(prPanel(page).getByRole('tab', { name: /Checks/ })).toHaveAttribute('aria-selected', 'true');
    await expect(prPanel(page).locator('[data-highlighted="true"]')).toHaveCount(0);
  });

  test('choosing another pull request yourself leaves a request for one GitHub did not read behind', async ({ page }) => {
    const other = { ...basePrView, number: 600, title: 'Another change', url: 'https://github.com/o/r/pull/600', threads: [], reviews: [], issueComments: [] };
    const state = makeState({
      prList: { pullRequests: [
        { repo: 'NexusFlow', number: 562, title: 'Read an answer as a page', state: 'OPEN', url: PR_URL },
        { repo: 'NexusFlow', number: 600, title: 'Another change', state: 'OPEN', url: 'https://github.com/o/r/pull/600' },
      ], notes: [], pending: false },
      detailFails: true,
    });
    let sendFresh = false;
    await mockApp(page, state, {
      screenEvents: () => {
        if (!sendFresh) return '';
        const time = new Date(Date.now() + 5_000).toISOString();
        return sseFrame('screen', { event: { id: 'fresh-562', timestamp: time, harness: 'claude', event: 'show', payload: { view: 'pull-request', repo: 'NexusFlow', number: 562, tab: 'comments' } } }, time);
      },
    });
    await page.route('**/api/workspace/alpha/pull-requests/NexusFlow/600', (route) => route.fulfill({ json: other }));
    await page.goto('/#/workspaces/alpha/chat');
    sendFresh = true;
    await expect(page.getByRole('alert').filter({ hasText: 'GitHub did not answer' })).toBeVisible({ timeout: 10_000 });
    await page.getByRole('combobox', { name: 'Pull request' }).selectOption({ label: 'NexusFlow #600 · Another change' });
    await expect(page.getByRole('article', { name: 'Pull request #600' })).toBeVisible();
    // It stays on the one you chose.
    await page.waitForTimeout(1500);
    await expect(page.getByRole('article', { name: 'Pull request #600' })).toBeVisible();
  });

  test('a link keeps no card when the read PR is in another GitHub repository (the remote changed)', async ({ page }) => {
    const state = makeState({
      entries: [{ kind: 'agent', text: `See ${PR_URL}` }],
      prDetail: { ...basePrView, hostRepo: 'someone-else/r', url: 'https://github.com/someone-else/r/pull/562', title: 'Another repo' },
    });
    await mockApp(page, state);
    await page.goto('/#/workspaces/alpha/chat');
    await expect(convo(page).getByRole('link', { name: PR_URL })).toBeVisible();
    await expect.poll(() => state.detailRequests).toBeGreaterThan(0);
    await page.waitForTimeout(500);
    await expect(convo(page).getByTestId('chat-pr-card')).toHaveCount(0);
  });

  test('an Azure DevOps PR link and comment link in a chat answer become cards with Show and Merge now, and Show opens the PR view', async ({ page }) => {
    const AZURE_PR_URL = 'https://dev.azure.com/org/My%20Project/_git/repo/pullrequest/562';
    const AZURE_VS_URL = 'https://org.visualstudio.com/DefaultCollection/My%20Project/_git/repo/pullrequest/562?discussionId=12';
    const AZURE_OTHER_URL = 'https://dev.azure.com/other/My%20Project/_git/repo/pullrequest/99';
    const azureDetail = {
      ...basePrView,
      host: 'azure' as const,
      editable: true,
      azureStrategy: 'noFastForward' as const,
      hostRepo: 'org/My Project/repo',
      url: AZURE_PR_URL,
      threads: [
        {
          path: 'src/a.ts',
          line: 11,
          side: 'RIGHT' as const,
          resolved: false,
          outdated: false,
          comments: [
            { author: 'alice', body: '**Preserve line locations.**\n\nCheck this line.', at: '2026-12-19T08:00:00Z', url: `${AZURE_PR_URL}?discussionId=12#comment-1` },
          ],
        },
      ],
      reviews: [],
      issueComments: [],
      checks: [{ group: 'Policies', name: 'Required review', state: 'success' as const }],
    };
    const state = makeState({
      prList: { pullRequests: [{ host: 'azure', repo: 'NexusFlow', number: 562, title: 'Read an answer as a page', state: 'OPEN', url: AZURE_PR_URL }], notes: [], pending: false },
      prDetail: azureDetail,
      entries: [
        { kind: 'user', text: 'What is the Azure PR status?' },
        {
          kind: 'agent',
          text: [
            `Here is the pull request: [PR #562](${AZURE_PR_URL}).`,
            `Alice left a comment at ${AZURE_VS_URL}.`,
            `Another repo PR lives at ${AZURE_OTHER_URL}.`,
          ].join('\n\n'),
        },
      ],
    });
    await mockApp(page, state);
    await page.goto('/#/workspaces/alpha/chat');

    const prCard = convo(page).getByTestId('chat-pr-card');
    await expect(prCard).toBeVisible();
    await expect(prCard).toContainText('#562');
    await expect(prCard).toContainText('Read an answer as a page');
    await expect(prCard.getByRole('img', { name: '1 passed', exact: true })).toBeVisible();
    await expect(prCard).toContainText('1 of 1 open');
    await expect(prCard.getByRole('button', { name: 'Merge #562 into main by merge commit' })).toBeVisible();

    const commentCard = convo(page).getByTestId('chat-pr-comment-card');
    await expect(commentCard).toHaveCount(1);
    await expect(commentCard).toContainText('alice');
    await expect(commentCard).toContainText('a.ts line 11');
    await expect(commentCard).toContainText('Preserve line locations.');

    // Foreign Azure PR link stays plain.
    await expect(convo(page).getByRole('link', { name: AZURE_OTHER_URL })).toBeVisible();

    if (process.env.AZURE_PR_PICTURES) {
      await page.screenshot({ path: process.env.AZURE_PR_PICTURES + '/azure-chat-card-light.png' });
      await page.evaluate(() => document.documentElement.classList.add('dark'));
      await page.screenshot({ path: process.env.AZURE_PR_PICTURES + '/azure-chat-card-dark.png' });
      await page.evaluate(() => document.documentElement.classList.remove('dark'));
    }

    // Show on the Azure PR card opens the PR view.
    await prCard.getByRole('button', { name: 'Show pull request #562' }).click();
    await expect(prPanel(page)).toBeVisible();
    await expect(prPanel(page)).toContainText('Azure DevOps #562');

    // Show on the Azure comment card opens Code at its line.
    await commentCard.getByRole('button', { name: /Show comment/ }).click();
    await expect(prPanel(page).getByRole('tab', { name: /Code/ })).toHaveAttribute('aria-selected', 'true');
    await expect(prPanel(page).locator('tr[data-new-line="11"]')).toHaveClass(/outline-primary/);
  });

  test('a general (non-file) Azure DevOps thread link renders a comment card and opens Comments', async ({ page }) => {
    const AZURE_PR_URL = 'https://dev.azure.com/org/My%20Project/_git/repo/pullrequest/562';
    const AZURE_GENERAL_URL = `${AZURE_PR_URL}?discussionId=20`;
    const azureDetail = {
      ...basePrView,
      host: 'azure' as const,
      editable: true,
      azureStrategy: 'noFastForward' as const,
      hostRepo: 'org/My Project/repo',
      url: AZURE_PR_URL,
      threads: [
        {
          path: '',
          line: null,
          side: 'RIGHT' as const,
          resolved: false,
          outdated: false,
          comments: [
            { author: 'carol', body: 'Looks good overall, one question on naming.', at: '2026-12-19T08:00:00Z', url: `${AZURE_PR_URL}?discussionId=20#comment-1` },
          ],
        },
      ],
      reviews: [],
      issueComments: [],
      checks: [],
    };
    const state = makeState({
      prList: { pullRequests: [{ host: 'azure', repo: 'NexusFlow', number: 562, title: 'Read an answer as a page', state: 'OPEN', url: AZURE_PR_URL }], notes: [], pending: false },
      prDetail: azureDetail,
      entries: [
        { kind: 'user', text: 'Any general review comments?' },
        { kind: 'agent', text: `Carol asked on the PR thread: ${AZURE_GENERAL_URL}.` },
      ],
    });
    await mockApp(page, state);
    await page.goto('/#/workspaces/alpha/chat');

    const commentCard = convo(page).getByTestId('chat-pr-comment-card');
    await expect(commentCard).toBeVisible();
    await expect(commentCard).toContainText('carol');
    await expect(commentCard).toContainText('#562');
    await expect(commentCard).toContainText('Looks good overall, one question on naming.');

    await commentCard.getByRole('button', { name: 'Show comment by carol' }).click();
    await expect(prPanel(page)).toBeVisible();
    await expect(prPanel(page).getByRole('tab', { name: /Comments/ })).toHaveAttribute('aria-selected', 'true');
    await expect(prPanel(page).locator('[data-highlighted="true"]')).toContainText('Looks good overall, one question on naming.');
  });
});
