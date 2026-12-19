import type { Page, WebSocketRoute } from '@playwright/test';
import { test, expect } from './fixtures';
import { checkpoint, decision, planFile, step } from './planData';

/**
 * The Where Are We strip above the CLI chat: what it shows from checkable facts, the Reopen
 * action, and the rule that a button may type into the chat prompt but never press Enter.
 */
const workspace = { id: 'feature-x', branchName: 'feature-x', description: 'Speed up invoices', repos: ['C:/repo'], assistants: ['codex'], workspacePath: 'C:/ws/feature-x', createdAt: '2026-09-20T00:00:00Z' };
const terminal = { id: '0199a213-81c0-7800-8aa1-bbab2a035a50', workspace: 'feature-x', target: 'shell', label: 'bash', cwd: workspace.workspacePath, state: 'running' };

test.use({ workspacesData: [workspace], viewport: { width: 1450, height: 950 } });

type State = 'done' | 'in_progress' | 'reopened' | 'blocked' | 'upcoming';
const milestone = (id: string, title: string, state: State, extra: Record<string, unknown> = {}) =>
  ({ id, title, state, verified: false, reopenCount: 0, waitingOn: [], ...extra });

function factsBody(options: { reopened?: boolean; question?: boolean } = {}) {
  const milestones = [
    options.reopened
      ? milestone('a', 'Cache invoice lookups', 'reopened', { reopen: { at: '2026-10-02T11:50:00.000Z', reason: 'Misses the expiry case', by: 'user' }, reopenCount: 1 })
      : milestone('a', 'Cache invoice lookups', 'done', { verified: true, completedAt: '2026-10-02T09:00:00.000Z' }),
    milestone('b', 'Add cache tests', 'in_progress'),
    milestone('c', 'Document the cache', 'upcoming', { waitingOn: ['b'] }),
  ];
  const count = (state: State) => milestones.filter((m) => m.state === state).length;
  return { facts: {
    workspaceId: 'feature-x', generatedAt: '2026-10-02T12:00:00.000Z', milestones, currentMilestoneId: 'b',
    counts: { total: 3, done: count('done'), inProgress: count('in_progress'), reopened: count('reopened'), blocked: 0, upcoming: count('upcoming') },
    openQuestions: options.question ? [{ id: 'q1', timestamp: '2026-10-02T11:00:00.000Z', harness: 'claude', message: 'Which cache backend should we use?', options: ['Redis', 'In memory'] }] : [],
    changes: { repos: [{ repoName: 'repo', files: 2, additions: 12, deletions: 3 }], files: 2, additions: 12, deletions: 3 },
    verification: { status: 'pass', freshness: 'fresh', verifiedAt: '2026-10-02T11:00:00.000Z' }, unavailable: [],
  } };
}

/** One SSE frame, in the form the backend streams. The JSON keeps any control character escaped, so a frame is always one line. */
const frame = (type: string, body: Record<string, unknown>, id: string) => `event: ${type}\nid: ${id}\ndata: ${JSON.stringify({ type, ...body })}\n\n`;
const nextFrame = (title: string, extra: Record<string, unknown> = {}) =>
  frame('screen', { event: { id: 'n1', timestamp: '2026-10-02T11:30:00.000Z', harness: 'claude', event: 'next', payload: { title, reason: 'The cache has no tests yet', ...extra } } }, '2026-10-02T11:30:00.000Z');

interface Chat { typed: string[]; messages: unknown[] }

/** Opens the CLI chat on a workspace whose terminal is connected, recording everything the page types into it. */
async function openChat(page: Page, options: { facts?: ReturnType<typeof factsBody> | (() => ReturnType<typeof factsBody>); events?: string; target?: 'shell' | 'claude' | 'codex' } = {}): Promise<Chat> {
  const chat: Chat = { typed: [], messages: [] };
  const session = { ...terminal, target: options.target ?? 'shell', label: { shell: 'bash', claude: 'Claude Code', codex: 'Codex' }[options.target ?? 'shell'] };
  await page.route('**/api/terminals/bootstrap', (route) => route.fulfill({ json: { token: 'test-token', expiresAt: Date.now() + 300_000 } }));
  await page.route('**/api/terminals/feature-x/status', (route) => route.fulfill({ json: { available: true, sessions: [session], targets: [{ id: session.target, name: session.label, available: true, reason: null }] } }));
  await page.route('**/api/workspace/feature-x/progress-facts', (route) => route.fulfill({ json: typeof options.facts === 'function' ? options.facts() : options.facts ?? factsBody() }));
  // The AI's screen events arrive once the chat runs, as they do for real. Delivered first, a "show" can open the code
  // in the chat's place before the chat reports Running, and the check below would race it.
  let releaseEvents = () => {};
  const chatRunning = new Promise<void>((resolve) => { releaseEvents = resolve; });
  if (options.events) {
    await page.route('**/api/workspace/feature-x/screen-events**', async (route) => {
      await chatRunning;
      await route.fulfill({ status: 200, contentType: 'text/event-stream', body: options.events }).catch(() => {});
    });
  }
  await page.routeWebSocket('**/ws/terminal', (socket: WebSocketRoute) => {
    socket.onMessage((message) => {
      const parsed = JSON.parse(String(message));
      chat.messages.push(parsed);
      if (parsed.type === 'input') chat.typed.push(parsed.data);
      if (parsed.type !== 'attach') return;
      socket.send(JSON.stringify({ type: 'ready', terminal: session, truncated: false }));
      socket.send(JSON.stringify({ type: 'replayed' }));
    });
  });
  await page.goto('/#/workspaces/feature-x/sessions');
  await page.getByRole('button', { name: 'Open CLI Chat', exact: true }).click();
  await expect(page.getByRole('region', { name: 'CLI Chat', exact: true }).getByTestId('terminal-state')).toHaveText('Running');
  releaseEvents();
  return chat;
}

const strip = (page: Page) => page.getByRole('region', { name: 'Where are we', exact: true });

test('shows where the work stands above the chat, from facts', async ({ page }) => {
  await openChat(page, { facts: factsBody({ question: true }) });
  const bar = strip(page);
  await expect(bar).toContainText('Needs you');
  await expect(bar).toContainText('1 of 3 checkpoints done');
  await expect(bar).toContainText('1 question');
  await expect(bar).toContainText('2 files changed');
  await expect(bar).toContainText('checks passed');
  // The chat is still right below it.
  await expect(page.getByRole('region', { name: 'CLI Chat', exact: true }).getByTestId('terminal-pane')).toBeVisible();
});

test('opens a panel with the goal, every milestone, what waits on the developer and the touched files', async ({ page }) => {
  await page.route('**/api/workspace/feature-x/changes', (route) => route.fulfill({ json: { changes: [{ repoName: 'repo', repoPath: 'C:/repo', files: [{ file: 'src/cache.ts', type: 'modified', additions: 10, deletions: 2 }, { file: 'src/cache.test.ts', type: 'added', additions: 2, deletions: 1 }] }] } }));
  await openChat(page, { facts: factsBody({ question: true }) });
  const toggle = strip(page).getByRole('button', { expanded: false });
  await toggle.click();
  const detail = page.getByRole('region', { name: 'Progress details' });
  await expect(detail.getByText('Cache invoice lookups', { exact: true })).toBeVisible();
  await expect(detail.getByText('Add cache tests', { exact: true })).toBeVisible();
  await expect(detail.getByText('Waiting on "Add cache tests"')).toBeVisible();
  await expect(detail.getByText('Which cache backend should we use?')).toBeVisible();
  await expect(detail.getByRole('button', { name: /src\/cache\.ts/ })).toBeVisible();
  // Only the finished milestone can be reopened.
  await expect(detail.getByRole('button', { name: /^Reopen "/ })).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(detail).toHaveCount(0);
});

test('closes the panel with Escape from inside it, and gives focus back to the strip', async ({ page }) => {
  await openChat(page);
  const toggle = strip(page).getByRole('button', { expanded: false });
  await toggle.click();
  const detail = page.getByRole('region', { name: 'Progress details' });
  await detail.getByRole('button', { name: /^Reopen "/ }).focus();
  await page.keyboard.press('Escape');
  await expect(detail).toHaveCount(0);
  await expect(toggle).toBeFocused();
});

test('reopens a finished milestone with a reason, as the developer\'s own action', async ({ page }) => {
  let reopened = false;
  let body: unknown;
  await page.route('**/api/workspace/feature-x/lifecycle/reopen', async (route) => {
    body = route.request().postDataJSON();
    reopened = true;
    await route.fulfill({ json: { lifecycle: {} } });
  });
  const chat = await openChat(page, { facts: factsBody() });
  await page.route('**/api/workspace/feature-x/progress-facts', (route) => route.fulfill({ json: factsBody({ reopened }) }));
  await strip(page).getByRole('button', { expanded: false }).click();
  const detail = page.getByRole('region', { name: 'Progress details' });
  await detail.getByRole('button', { name: 'Reopen "Cache invoice lookups"' }).click();
  const submit = detail.getByRole('button', { name: 'Reopen it' });
  await expect(submit).toBeDisabled();
  await detail.getByLabel(/need rework/).fill('Misses the expiry case');
  await submit.click();
  await expect(detail.getByRole('status')).toContainText('is reopened');
  expect(body).toEqual({ stepId: 'a', reason: 'Misses the expiry case' });
  // The strip catches up from fresh facts, and says who reopened it and why.
  await expect(strip(page)).toContainText('Reopened');
  await expect(detail.getByText('Reopened by you')).toBeVisible();
  // Telling the AI only types into the prompt.
  await detail.getByRole('button', { name: 'Tell the AI' }).click();
  await expect.poll(() => chat.typed.at(-1)).toBe('Checkpoint "Cache invoice lookups" was reopened: Misses the expiry case. Please redo it.');
});

test('says why a reopen was refused and keeps what was typed', async ({ page }) => {
  await page.route('**/api/workspace/feature-x/lifecycle/reopen', (route) => route.fulfill({ status: 409, json: { error: 'That milestone is not finished.', code: 'not_completed' } }));
  await openChat(page);
  await strip(page).getByRole('button', { expanded: false }).click();
  const detail = page.getByRole('region', { name: 'Progress details' });
  await detail.getByRole('button', { name: /^Reopen "/ }).click();
  await detail.getByLabel(/need rework/).fill('Because');
  await detail.getByRole('button', { name: 'Reopen it' }).click();
  await expect(detail.getByRole('alert')).toContainText('That checkpoint is not finished.');
  await expect(detail.getByLabel(/need rework/)).toHaveValue('Because');
});

test('types the AI\'s suggestion into the prompt but never presses Enter', async ({ page }) => {
  // The suggestion arrives with a carriage return inside it, as hostile text would.
  const chat = await openChat(page, { events: nextFrame('Cover the cache\rEnter\nrm -rf') });
  const next = strip(page).getByRole('button', { name: /^Next: / });
  await expect(next).toBeVisible();
  await next.click();
  await expect.poll(() => chat.typed.length).toBe(1);
  expect(chat.typed[0]).toBe('Go ahead: Cover the cache Enter rm -rf');
  // Nothing typed may carry Enter, a line break or an escape.
  for (const typed of chat.typed) for (const key of ['\r', '\n', '\u001b']) expect(typed.includes(key)).toBe(false);
  await expect(strip(page)).toContainText('Press Enter to send it.');
});

/** The server's resolver: `repo/<path>` names a file in the repository `repo`. */
const resolveCache = (page: import('@playwright/test').Page) => page.route('**/api/workspace/feature-x/files/reference?*', (route) => {
  const path = new URL(route.request().url()).searchParams.get('path') ?? '';
  const file = path.replace(/^repo\//, '');
  return route.fulfill({ json: { status: 'found', target: { origin: { kind: 'repository', repoName: 'repo', repoPath: 'C:/repo' }, file, viewer: 'code' } } });
});

test('opens the file a suggestion points at', async ({ page }) => {
  const listing = { changes: [{ repoName: 'repo', repoPath: 'C:/repo', files: [{ file: 'src/cache.ts', type: 'modified', additions: 1, deletions: 0 }] }] };
  await page.route('**/api/workspace/feature-x/changes?include=all', (route) => route.fulfill({ json: listing }));
  await page.route('**/api/workspace/feature-x/changes', (route) => route.fulfill({ json: listing }));
  await page.route('**/api/workspace/feature-x/changes/diff?*', (route) => route.fulfill({ json: { diff: '', fileContent: 'export const cache = 1;\n', originalContent: '' } }));
  await resolveCache(page);
  const chat = await openChat(page, { events: nextFrame('Cover the cache', { path: 'src/cache.ts', repo: 'repo', line: 1 }) });
  await strip(page).getByRole('button', { name: /^Next: Cover the cache/ }).click();
  // The file opens in Code beside the chat, not in a second panel inside it.
  await expect(page.getByRole('region', { name: 'Workspace code' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'CLI Chat', exact: true }).getByRole('region', { name: 'Workspace code' })).toHaveCount(0);
  await expect.poll(() => chat.typed).toEqual(['Go ahead: Cover the cache']);
});

test('opens what the AI shows as it arrives, but not what it showed before the chat was opened', async ({ page }) => {
  const listing = { changes: [{ repoName: 'repo', repoPath: 'C:/repo', files: [{ file: 'src/cache.ts', type: 'modified', additions: 1, deletions: 0 }] }] };
  await page.route('**/api/workspace/feature-x/changes?include=all', (route) => route.fulfill({ json: listing }));
  await page.route('**/api/workspace/feature-x/changes', (route) => route.fulfill({ json: listing }));
  const opened: string[] = [];
  await page.route('**/api/workspace/feature-x/changes/diff?*', (route) => {
    opened.push(new URL(route.request().url()).searchParams.get('file') ?? '');
    return route.fulfill({ json: { diff: '', fileContent: 'export const cache = 1;\n', originalContent: '' } });
  });
  await resolveCache(page);
  const show = (id: string, timestamp: string, file: string) =>
    frame('screen', { event: { id, timestamp, harness: 'claude', event: 'show', payload: { view: 'file', path: file, repo: 'repo', line: 1 } } }, timestamp);
  const fresh = new Date(Date.now() + 60_000).toISOString();
  await openChat(page, { events: show('old', '2026-10-02T11:30:00.000Z', 'src/old.ts') + show('new', fresh, 'src/cache.ts') });
  await expect(page.getByRole('region', { name: 'Workspace code' })).toBeVisible();
  await expect.poll(() => opened).toContain('src/cache.ts');
  expect(opened).not.toContain('src/old.ts');
});

test('reads the plan again the moment it changes on disk, without waiting for the next poll', async ({ page }) => {
  let planReads = 0;
  await page.route('**/api/workspace/feature-x/plan', (route) => { planReads += 1; return route.fulfill({ json: planFile() }); });
  const changedAt = new Date(Date.now() + 60_000).toISOString();
  await openChat(page, { events: frame('plan', { timestamp: changedAt }, changedAt) });
  const readsWhenOpen = planReads;
  // The plan polls every 15 s; the change arrives over the live feed, so the read follows within moments.
  await expect.poll(() => planReads, { timeout: 5_000 }).toBeGreaterThan(readsWhenOpen);
});

test('puts the answer to a question into the prompt when its option is chosen', async ({ page }) => {
  const chat = await openChat(page, { facts: factsBody({ question: true }) });
  // The question comes first, ahead of anything the AI suggested.
  await expect(strip(page).getByRole('button', { name: /^Next: Answer the question/ })).toBeVisible();
  await strip(page).getByRole('button', { name: /^Next: Answer the question/ }).click();
  const detail = page.getByRole('region', { name: 'Progress details' });
  await expect(detail).toBeVisible();
  await detail.getByRole('button', { name: 'Redis' }).click();
  await expect.poll(() => chat.typed).toEqual(['Redis']);
});

test('records that the questions were answered, from the panel', async ({ page }) => {
  let acknowledged = false;
  await page.route('**/api/workspace/feature-x/input-requests/acknowledge', async (route) => { acknowledged = true; await route.fulfill({ json: { acknowledged: 1 } }); });
  await openChat(page, { facts: factsBody({ question: true }) });
  await strip(page).getByRole('button', { expanded: false }).click();
  await page.getByRole('region', { name: 'Progress details' }).getByRole('button', { name: 'I answered in the chat' }).click();
  await expect.poll(() => acknowledged).toBe(true);
});

test.describe('when the AI waits for an answer', () => {
  const answerBar = (page: Page) => page.getByRole('group', { name: 'The AI is waiting for your answer' });

  test('shows the question above the chat, with its suggested answers one click away', async ({ page }) => {
    const chat = await openChat(page, { facts: factsBody({ question: true }), target: 'claude' });
    await expect(answerBar(page)).toContainText('Which cache backend should we use?');
    await expect(answerBar(page)).toContainText('Pick one and press Enter, or type your own answer in the chat.');
    await answerBar(page).getByRole('group', { name: 'Suggested answers' }).getByRole('button', { name: 'Redis' }).click();
    // Typed, not sent: the developer presses Enter.
    await expect.poll(() => chat.typed).toEqual(['Redis']);
    await expect(strip(page)).toContainText('Press Enter to send it.');
  });

  test('the line the developer sends to the assistant answers it, and the question goes away', async ({ page }) => {
    let acknowledged = 0;
    await page.route('**/api/workspace/feature-x/input-requests/acknowledge', async (route) => { acknowledged++; await route.fulfill({ json: { acknowledged: 1 } }); });
    const chat = await openChat(page, { facts: () => factsBody({ question: acknowledged === 0 }), target: 'claude' });
    await expect(answerBar(page)).toBeVisible();
    await page.getByRole('region', { name: 'CLI Chat', exact: true }).getByTestId('terminal-pane').click();
    await page.keyboard.type('Redis');
    await page.keyboard.press('Enter');
    await expect.poll(() => acknowledged).toBe(1);
    await expect(answerBar(page)).toHaveCount(0);
    await expect(strip(page)).toContainText('Your reply answered the question.');
    expect(chat.typed.join('')).toBe('Redis\r');
    // Another line with no question open records nothing more.
    await page.keyboard.type('thanks');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(500);
    expect(acknowledged).toBe(1);
  });

  test('a line typed into a plain shell is not taken as the answer', async ({ page }) => {
    let acknowledged = 0;
    await page.route('**/api/workspace/feature-x/input-requests/acknowledge', async (route) => { acknowledged++; await route.fulfill({ json: { acknowledged: 1 } }); });
    await openChat(page, { facts: factsBody({ question: true }), target: 'shell' });
    await expect(answerBar(page)).toBeVisible();
    await page.getByRole('region', { name: 'CLI Chat', exact: true }).getByTestId('terminal-pane').click();
    await page.keyboard.type('ls');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(800);
    expect(acknowledged).toBe(0);
    await expect(answerBar(page)).toBeVisible();
  });

  test('a line sent to another assistant leaves the question for the one that asked', async ({ page }) => {
    let acknowledged = 0;
    await page.route('**/api/workspace/feature-x/input-requests/acknowledge', async (route) => { acknowledged++; await route.fulfill({ json: { acknowledged: 1 } }); });
    await openChat(page, { facts: factsBody({ question: true }), target: 'codex' });
    await expect(answerBar(page)).toBeVisible();
    await page.getByRole('region', { name: 'CLI Chat', exact: true }).getByTestId('terminal-pane').click();
    await page.keyboard.type('status?');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(800);
    expect(acknowledged).toBe(0);
    await expect(answerBar(page)).toBeVisible();
  });

  test('when the answer cannot be recorded, the next line tries again', async ({ page }) => {
    let calls = 0;
    await page.route('**/api/workspace/feature-x/input-requests/acknowledge', async (route) => {
      calls++;
      // The failure comes back slowly, as on a busy machine: a reply sent before it is back is not a retry.
      if (calls === 1) await new Promise((resolve) => setTimeout(resolve, 600));
      await (calls === 1 ? route.fulfill({ status: 500, json: { error: 'disk full' } }) : route.fulfill({ json: { acknowledged: 1 } }));
    });
    await openChat(page, { facts: () => factsBody({ question: calls < 2 }), target: 'claude' });
    await page.getByRole('region', { name: 'CLI Chat', exact: true }).getByTestId('terminal-pane').click();
    await page.keyboard.type('Redis');
    await page.keyboard.press('Enter');
    await expect.poll(() => calls).toBe(1);
    // Says so once the failure is back, and only then is the question open to the next reply.
    await expect(strip(page)).toContainText('Your reply could not be recorded as the answer. Your next reply tries again.');
    await expect(answerBar(page)).toBeVisible();
    await page.keyboard.type('Redis, please');
    await page.keyboard.press('Enter');
    await expect.poll(() => calls).toBe(2);
    await expect(answerBar(page)).toHaveCount(0);
  });

  test('the check marks it answered when the answer was given some other way', async ({ page }) => {
    let acknowledged = 0;
    await page.route('**/api/workspace/feature-x/input-requests/acknowledge', async (route) => { acknowledged++; await route.fulfill({ json: { acknowledged: 1 } }); });
    await openChat(page, { facts: () => factsBody({ question: acknowledged === 0 }) });
    await answerBar(page).getByRole('button', { name: 'I answered in the chat' }).click();
    await expect.poll(() => acknowledged).toBe(1);
    await expect(answerBar(page)).toHaveCount(0);
  });
});

test('says so when the facts cannot be loaded, and offers another try', async ({ page }) => {
  let fail = true;
  await page.route('**/api/terminals/bootstrap', (route) => route.fulfill({ json: { token: 'test-token', expiresAt: Date.now() + 300_000 } }));
  await page.route('**/api/terminals/feature-x/status', (route) => route.fulfill({ json: { available: true, sessions: [terminal], targets: [{ id: 'shell', name: 'Shell', available: true, reason: null }] } }));
  await page.route('**/api/workspace/feature-x/progress-facts', (route) => (fail ? route.fulfill({ status: 500, json: { error: 'backend down' } }) : route.fulfill({ json: factsBody() })));
  await page.routeWebSocket('**/ws/terminal', () => undefined);
  await page.goto('/#/workspaces/feature-x/sessions');
  await page.getByRole('button', { name: 'Open CLI Chat', exact: true }).click();
  await expect(strip(page)).toContainText('Progress is unavailable');
  fail = false;
  await strip(page).getByRole('button', { name: 'Try again' }).click();
  await expect(strip(page)).toContainText('1 of 3 checkpoints done');
});

test.describe('the plan in the chat', () => {
  const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

  /** The plan as the strip reads it, recording each change the chat sends. */
  async function routePlan(page: Page, plan: ReturnType<typeof planFile>) {
    const changes: unknown[] = [];
    await page.route('**/api/workspace/feature-x/plan', (route) => {
      if (route.request().method() === 'POST') {
        changes.push(route.request().postDataJSON());
        return route.fulfill({ json: { message: 'Saved.', plan } });
      }
      return route.fulfill({ json: plan });
    });
    return changes;
  }

  test.describe('the strip beside the Board', () => {
    test.use({ sidebarDocked: false });
    test('keeps "Checkpoints done" whole and clear of a long Next button in Split', async ({ page }) => {
      await page.emulateMedia({ colorScheme: 'light' });
      await page.addInitScript(() => {
        localStorage.setItem('contextspace_chat_layout_v1', JSON.stringify({ hidden: false, percent: 50 }));
      });
      // Every checkpoint is done, but the plan still names a step: the strip says "Checkpoints done" beside "Next up".
      await routePlan(page, planFile({
        checkpoints: [checkpoint('Add cache tests', { done: true, steps: [step('Cover the cache expiry', true)] })],
        steps: [step('Write the cache documentation for the team wiki')],
      }));
      const facts = factsBody();
      facts.facts.milestones = facts.facts.milestones.map((m) => ({ ...m, state: 'done' as const, waitingOn: [] }));
      facts.facts.counts = { total: 3, done: 3, inProgress: 0, reopened: 0, blocked: 0, upcoming: 0 };
      await openChat(page, { facts, target: 'claude', events: nextFrame('Start "A question answered in the CLI is answered everywhere"') });
      const split = page.getByTestId('view-mode-split');
      await split.click();
      await expect(split).toHaveAttribute('aria-pressed', 'true');
      const bar = strip(page);
      await expect(bar.locator('.state-chip')).toHaveText('Checkpoints done');
      // Split halves the window, so these widths walk the strip from roomy (about 580 px) down to where the Next button
      // is hidden (24rem), through the range where a 14rem Next button left too little room for the chip.
      let together = 0;
      for (const width of [1920, 1800, 1720, 1680, 1640, 1600, 1560, 1520, 1440]) {
        await page.setViewportSize({ width, height: 800 });
        // Read together, after layout settles: where both show, the chip is whole inside the strip's toggle and ends
        // before the Next button starts. A narrower strip hides the Next button (or the chip): then nothing can collide.
        await expect.poll(() => bar.evaluate((section) => {
          const box = (selector: string) => section.querySelector<HTMLElement>(selector)?.getBoundingClientRect();
          const chip = box('.state-chip');
          const toggle = box('button[aria-expanded]');
          const next = box('button[aria-label^="Next: "]');
          if (!chip?.width || !toggle || !next?.width) return 'apart';
          return chip.right <= toggle.right + 0.5 && chip.right <= next.left + 0.5 ? 'both, clear' : 'both, colliding';
        }), { message: `at ${width} px` }).not.toBe('both, colliding');
        if (await bar.locator('.state-chip').isVisible() && await bar.getByRole('button', { name: /^Next: / }).isVisible()) together += 1;
        // 1640 px is where the chip ran under the button before the fix: both must show there, side by side.
        if (width === 1640) {
          await expect(bar.locator('.state-chip')).toBeVisible();
          await expect(bar.getByRole('button', { name: /^Next: / })).toBeVisible();
        }
      }
      // The chip and the Next button showed side by side at several of these widths, so the check above was not vacuous.
      expect(together).toBeGreaterThan(2);
    });
  });

  test.describe('long questions beside the Board', () => {
    test.use({ sidebarDocked: false });
    for (const [length, message] of [
      ['2,000 characters', 'Should we keep archived invoice rows immutable after a late correction? '.repeat(30).slice(0, 1986) + ' End question.'],
      ['20 lines', Array.from({ length: 20 }, (_, i) => `Check ${i + 1}: What should happen when a late correction arrives after the invoice was exported?`).join('\n')],
    ] as const) {
      for (const source of ['AI', 'plan'] as const) {
        test(`fd2 fix1: ${source} question of ${length} leaves room for the chat in Split`, async ({ page }) => {
          // Account for the 44 px window bar and 28 px footer to keep the tested content height.
          await page.setViewportSize({ width: 1100, height: 772 });
          await page.emulateMedia({ colorScheme: 'light' });
          await page.addInitScript(() => {
            localStorage.setItem('contextspace_chat_layout_v1', JSON.stringify({ hidden: false, percent: 50 }));
          });
          const options = ['Keep immutable', 'Append adjustment'];
          const facts = factsBody();
          if (source === 'AI') {
            facts.facts.openQuestions = [{ id: 'q-long', timestamp: '2026-10-02T11:00:00.000Z', harness: 'claude', message, options }];
          } else {
            await routePlan(page, planFile({
              checkpoints: [checkpoint('Add cache tests', { decisions: [decision(message, { key: 'q-long', suggested: options })] })],
            }));
          }
          await openChat(page, { facts, target: 'claude' });
          const split = page.getByTestId('view-mode-split');
          await split.click();
          await expect(split).toHaveAttribute('aria-pressed', 'true');
          const bar = page.getByRole('group', { name: source === 'AI'
            ? 'The AI is waiting for your answer'
            : 'A question in the plan waits for your answer' });
          await expect(bar).toBeVisible();
          const terminal = page.getByLabel('Interactive CLI terminal');
          await expect.poll(async () => (await terminal.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(200);
          await expect(terminal).toBeInViewport({ ratio: 0.99 });
          const question = bar.getByRole('region', { name: 'Question text' });
          await expect(question).toHaveText(message);
          await expect(question).toHaveAttribute('tabindex', '0');
          expect(await question.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0);
          await question.focus();
          await expect(question).toBeFocused();
          await page.keyboard.press('End');
          await expect.poll(() => question.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1);
          for (const name of [...options, source === 'AI' ? 'I answered in the chat' : 'Answer']) {
            await expect(bar.getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 });
          }
          if (process.env.FD2_FIX1_PICTURE && source === 'AI' && length === '2,000 characters') {
            await page.screenshot({ path: process.env.FD2_FIX1_PICTURE });
          }
        });
      }
    }
  });

  test('keeps where the work stands in the session toolbar, so the chat has two bars above it', async ({ page }) => {
    await openChat(page);
    const pane = page.getByRole('region', { name: 'CLI Chat', exact: true }).getByTestId('terminal-pane');
    await expect(pane.getByRole('region', { name: 'Where are we', exact: true })).toContainText('No plan yet');
    await expect(pane.getByRole('tablist', { name: 'CLI sessions' })).toBeVisible();
  });

  test('says so in Progress details when closing a plan question there is refused', async ({ page }) => {
    const plan = planFile({
      checkpoints: [checkpoint('Add cache tests', { decisions: [decision('Should the cache expire at midnight?')] })],
    });
    let tries = 0;
    await page.route('**/api/workspace/feature-x/plan', (route) => {
      if (route.request().method() !== 'POST') return route.fulfill({ json: plan });
      tries += 1;
      return route.fulfill({ status: 500, json: { error: 'The plan could not be saved.' } });
    });
    await openChat(page);
    await strip(page).getByRole('button', { expanded: false }).click();
    const details = page.getByRole('region', { name: 'Progress details' });
    await details.getByRole('button', { name: 'Answered in the chat: close it' }).click();
    await expect.poll(() => tries).toBe(1);
    await expect(details.getByRole('alert')).toBeVisible();
    await expect(details).toContainText('Should the cache expire at midnight?');
  });

  test('asks a question from the plan above the chat, with who asked and what it holds up, and records the answer in the plan', async ({ page }) => {
    const changes = await routePlan(page, planFile({
      checkpoints: [checkpoint('Add cache tests', { decisions: [decision('Should the cache expire at midnight?')] })],
      changes: [{ at: minutesAgo(3), by: 'codex', action: 'added', kind: 'decision', key: 'should-the-cache-expire-at-midnight', text: 'Should the cache expire at midnight?' }],
    }));
    await openChat(page);
    const question = page.getByRole('group', { name: 'A question in the plan waits for your answer' });
    await expect(question).toContainText('Codex asked 3 min ago · holds up Add cache tests');
    await expect(question).toContainText('Should the cache expire at midnight?');
    await expect(strip(page)).toContainText('Needs you');
    await question.getByLabel('Your answer to Should the cache expire at midnight?').fill('No, after an hour');
    await question.getByRole('button', { name: 'Answer', exact: true }).click();
    await expect.poll(() => changes).toEqual([{ change: { type: 'answer', key: 'should-the-cache-expire-at-midnight', answer: 'No, after an hour', expected: 'Should the cache expire at midnight?' } }]);
  });

  test('a reply in the chat answers the same question in the plan, so it is not asked again', async ({ page }) => {
    let acknowledged = 0;
    let planReads = 0;
    const plan = (status: 'todo' | 'done') => planFile({
      checkpoints: [checkpoint('Add cache tests', { decisions: [decision('Which cache backend should we use?', { done: status === 'done' })] })],
      changes: [{ at: minutesAgo(3), by: 'claude', action: 'added', kind: 'decision', key: 'which-cache-backend-should-we-use', text: 'Which cache backend should we use?' }],
    });
    // The server answers the plan's copy when it records the reply.
    await page.route('**/api/workspace/feature-x/input-requests/acknowledge', async (route) => { acknowledged++; await route.fulfill({ json: { acknowledged: 1, planAnswered: ['Which cache backend should we use?'] } }); });
    await page.route('**/api/workspace/feature-x/plan', (route) => { planReads++; return route.fulfill({ json: plan(acknowledged ? 'done' : 'todo') }); });
    await openChat(page, { facts: () => factsBody({ question: acknowledged === 0 }), target: 'claude' });
    const answerBar = page.getByRole('group', { name: 'The AI is waiting for your answer' });
    await expect(answerBar).toContainText('Holds up Add cache tests');
    const readsBefore = planReads;

    await page.getByRole('region', { name: 'CLI Chat', exact: true }).getByTestId('terminal-pane').click();
    await page.keyboard.type('Redis');
    await page.keyboard.press('Enter');
    await expect.poll(() => acknowledged).toBe(1);
    await expect.poll(() => planReads).toBeGreaterThan(readsBefore);
    await expect(answerBar).toHaveCount(0);
    await expect(page.getByRole('group', { name: 'A question in the plan waits for your answer' })).toHaveCount(0);
  });

  test('says what the AI closed while you were in the chat, and reopens it from there', async ({ page }) => {
    // Forget what was seen on the first load only: the reload below must keep it.
    await page.addInitScript(() => { if (window !== window.top) return; if (!sessionStorage.getItem('reloaded')) window.localStorage.removeItem('contextspace.strip.seen-closes.feature-x'); });
    const changes = await routePlan(page, planFile({
      checkpoints: [checkpoint('Cache invoice lookups', { done: true })],
      changes: [{ at: minutesAgo(4), by: 'claude', action: 'ticked', kind: 'checkpoint', key: 'cache-invoice-lookups', text: 'Cache invoice lookups' }],
    }));
    await openChat(page);
    const closed = page.getByRole('group', { name: 'What the AI closed' });
    await expect(closed).toContainText('Claude finished “Cache invoice lookups” · 4 min ago');
    await closed.getByRole('button', { name: 'Reopen "Cache invoice lookups"' }).click();
    await closed.getByLabel('Why does “Cache invoice lookups” need rework?').fill('Misses the expiry case');
    await closed.getByRole('button', { name: 'Reopen it' }).click();
    await expect.poll(() => changes).toEqual([{ change: { type: 'reopen', key: 'cache-invoice-lookups', reason: 'Misses the expiry case', expected: 'Cache invoice lookups' } }]);
    // Seen once, it stays out of the way.
    await closed.getByRole('button', { name: 'Got it' }).click();
    await expect(closed).toHaveCount(0);
    await page.evaluate(() => sessionStorage.setItem('reloaded', '1'));
    const planRead = page.waitForResponse('**/api/workspace/feature-x/plan');
    await page.reload();
    await planRead;
    await expect(page.getByRole('region', { name: 'Where are we', exact: true })).toContainText('All done');
    // Two frames after the plan arrived, anything it shows is on screen.
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(page.getByRole('group', { name: 'What the AI closed' })).toHaveCount(0);
  });

  test('fd2: AnswerBar and PlanQuestionBar use calm blue styling and never clip long questions under a long Holds up label', async ({ page }) => {
    await page.setViewportSize({ width: 1100, height: 700 });
    const longCheckpoint = 'Verify cross-platform checkout settlement reconciliation and multi-currency ledger export before beta launch ' + 'LedgerSettlement'.repeat(8);
    const longMessage = 'Should we keep archived invoice rows immutable when a late currency rate correction arrives after month-end close, or append an adjustment ledger entry and recalculate the summary totals across all downstream reports? '.repeat(3).trim();
    await routePlan(page, planFile({
      checkpoints: [checkpoint(longCheckpoint, { decisions: [decision(longMessage)] })],
      changes: [{ at: minutesAgo(3), by: 'codex', action: 'added', kind: 'decision', key: 'long-q', text: longMessage }],
    }));
    const longFacts = factsBody({ question: true });
    longFacts.facts.openQuestions = [{ id: 'q-long', timestamp: '2026-10-02T11:00:00.000Z', harness: 'claude', message: longMessage, options: ['Keep immutable', 'Append adjustment'] }];
    await openChat(page, { facts: longFacts, target: 'claude' });

    const answerBar = page.getByRole('group', { name: 'The AI is waiting for your answer' });
    await expect(answerBar).toBeVisible();
    const context = answerBar.getByText(`Holds up ${longCheckpoint}`, { exact: true });
    await expect(context).toBeVisible();
    expect(await context.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    const barClass = (await answerBar.getAttribute('class')) ?? '';
    expect(barClass).toContain('border-l-info-foreground');
    expect(barClass).not.toContain('state-needs');

    const msgEl = answerBar.locator('p').filter({ hasText: longMessage });
    const msgMetrics = await msgEl.evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth, sh: el.scrollHeight, ch: el.clientHeight }));
    expect(msgMetrics.sw).toBeLessThanOrEqual(msgMetrics.cw + 1);
    expect(msgMetrics.sh).toBeLessThanOrEqual(msgMetrics.ch + 1);

    // Also verify PlanQuestionBar when no chat question is open
    const emptyFacts = factsBody({ question: false });
    await page.route('**/api/workspace/feature-x/progress-facts', (route) => route.fulfill({ json: emptyFacts }));
    await page.reload();
    const planBar = page.getByRole('group', { name: 'A question in the plan waits for your answer' });
    await expect(planBar).toBeVisible();
    await expect(planBar.getByText(`Waits for you · holds up ${longCheckpoint}`, { exact: true })).toBeVisible();
    const planBarClass = (await planBar.getAttribute('class')) ?? '';
    expect(planBarClass).toContain('border-l-info-foreground');
    expect(planBarClass).not.toContain('state-needs');
    const planMsgEl = planBar.locator('p').filter({ hasText: longMessage });
    const planMsgMetrics = await planMsgEl.evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth, sh: el.scrollHeight, ch: el.clientHeight }));
    expect(planMsgMetrics.sw).toBeLessThanOrEqual(planMsgMetrics.cw + 1);
    expect(planMsgMetrics.sh).toBeLessThanOrEqual(planMsgMetrics.ch + 1);
  });

  async function openConversation(page: Page, options: { facts?: ReturnType<typeof factsBody> | (() => ReturnType<typeof factsBody>); agent?: 'claude' | 'codex' } = {}) {
    const sent: unknown[] = [];
    const agent = options.agent ?? 'claude';
    const snapshot = {
      id: 'conv-1',
      agent,
      agentName: agent === 'claude' ? 'Claude' : 'Codex',
      status: 'ready',
      entries: [{ kind: 'user', text: 'Let us check the cache plan.' }],
      commands: null,
      model: { current: 'sonnet', options: [{ value: 'sonnet', label: 'Sonnet' }] },
      memoryTokens: null,
    };
    await page.route('**/api/terminals/bootstrap', (route) => route.fulfill({ json: { token: 'test-token', expiresAt: Date.now() + 300_000 } }));
    await page.route('**/api/workspace/feature-x/progress-facts', (route) => route.fulfill({ json: typeof options.facts === 'function' ? options.facts() : options.facts ?? factsBody() }));
    await page.route('**/api/workspace/feature-x/conversation', (route) => {
      if (route.request().method() === 'POST') {
        sent.push(route.request().postDataJSON());
        return route.fulfill({ json: { ok: true } });
      }
      return route.fallback();
    });
    await page.addInitScript((initial) => {
      const originalFetch = window.fetch.bind(window);
      window.fetch = (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
        if (method === 'GET' && url.includes('/api/workspace/feature-x/conversation')) {
          const stream = new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(initial)}\n\n`));
              init?.signal?.addEventListener('abort', () => {
                try { controller.close(); } catch { /* already closed */ }
              });
            },
          });
          return Promise.resolve(new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }));
        }
        return originalFetch(input, init);
      };
    }, snapshot);
    await page.goto('/#/workspaces/feature-x/chat');
    await expect(page.getByRole('region', { name: 'Conversation', exact: true })).toBeVisible();
    return { sent };
  }

  test('in the conversation, shows the plan strip, asks a plan question above the chat, and records the answer in the plan', async ({ page }) => {
    const changes = await routePlan(page, planFile({
      checkpoints: [checkpoint('Add cache tests', { decisions: [decision('Should the cache expire at midnight?')] })],
      changes: [{ at: minutesAgo(3), by: 'codex', action: 'added', kind: 'decision', key: 'should-the-cache-expire-at-midnight', text: 'Should the cache expire at midnight?' }],
    }));
    await openConversation(page);
    const conversation = page.getByRole('region', { name: 'Conversation', exact: true });
    const question = conversation.getByRole('group', { name: 'A question in the plan waits for your answer' });
    await expect(question).toContainText('Codex asked 3 min ago · holds up Add cache tests');
    await expect(question).toContainText('Should the cache expire at midnight?');
    await expect(conversation.getByRole('region', { name: 'Where are we', exact: true })).toContainText('Needs you');
    await question.getByLabel('Your answer to Should the cache expire at midnight?').fill('No, after an hour');
    await question.getByRole('button', { name: 'Answer', exact: true }).click();
    await expect.poll(() => changes).toEqual([{ change: { type: 'answer', key: 'should-the-cache-expire-at-midnight', answer: 'No, after an hour', expected: 'Should the cache expire at midnight?' } }]);
  });

  test('in the conversation, a reply answers the same question in the plan so it is not asked again', async ({ page }) => {
    let acknowledged = 0;
    let planReads = 0;
    const plan = (status: 'todo' | 'done') => planFile({
      checkpoints: [checkpoint('Add cache tests', { decisions: [decision('Which cache backend should we use?', { done: status === 'done' })] })],
      changes: [{ at: minutesAgo(3), by: 'claude', action: 'added', kind: 'decision', key: 'which-cache-backend-should-we-use', text: 'Which cache backend should we use?' }],
    });
    await page.route('**/api/workspace/feature-x/input-requests/acknowledge', async (route) => {
      acknowledged++;
      await route.fulfill({ json: { acknowledged: 1, planAnswered: ['Which cache backend should we use?'] } });
    });
    await page.route('**/api/workspace/feature-x/plan', (route) => {
      planReads++;
      return route.fulfill({ json: plan(acknowledged ? 'done' : 'todo') });
    });
    const { sent } = await openConversation(page, { facts: () => factsBody({ question: acknowledged === 0 }), agent: 'claude' });
    const conversation = page.getByRole('region', { name: 'Conversation', exact: true });
    const answerBar = conversation.getByRole('group', { name: 'The AI is waiting for your answer' });
    await expect(answerBar).toContainText('Holds up Add cache tests');
    const readsBefore = planReads;

    await answerBar.getByRole('button', { name: 'Redis', exact: true }).click();
    const messageBox = conversation.getByRole('textbox', { name: 'Message', exact: true });
    await expect(messageBox).toHaveValue('Redis');
    await conversation.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => sent).toEqual([{ id: 'conv-1', action: 'send', text: 'Redis' }]);
    await expect.poll(() => acknowledged).toBe(1);
    await expect.poll(() => planReads).toBeGreaterThan(readsBefore);
    await expect(answerBar).toHaveCount(0);
    await expect(conversation.getByRole('group', { name: 'A question in the plan waits for your answer' })).toHaveCount(0);
  });

  test('in the conversation, says what the AI closed and reopens it from there', async ({ page }) => {
    await page.addInitScript(() => { if (window !== window.top) return; if (!sessionStorage.getItem('reloaded')) window.localStorage.removeItem('contextspace.strip.seen-closes.feature-x'); });
    const changes = await routePlan(page, planFile({
      checkpoints: [checkpoint('Cache invoice lookups', { done: true })],
      changes: [{ at: minutesAgo(4), by: 'claude', action: 'ticked', kind: 'checkpoint', key: 'cache-invoice-lookups', text: 'Cache invoice lookups' }],
    }));
    await openConversation(page);
    const conversation = page.getByRole('region', { name: 'Conversation', exact: true });
    const closed = conversation.getByRole('group', { name: 'What the AI closed' });
    await expect(closed).toContainText('Claude finished “Cache invoice lookups” · 4 min ago');
    await closed.getByRole('button', { name: 'Reopen "Cache invoice lookups"' }).click();
    await closed.getByLabel('Why does “Cache invoice lookups” need rework?').fill('Misses the expiry case');
    await closed.getByRole('button', { name: 'Reopen it' }).click();
    await expect.poll(() => changes).toEqual([{ change: { type: 'reopen', key: 'cache-invoice-lookups', reason: 'Misses the expiry case', expected: 'Cache invoice lookups' } }]);
    await closed.getByRole('button', { name: 'Got it' }).click();
    await expect(closed).toHaveCount(0);
    await page.evaluate(() => sessionStorage.setItem('reloaded', '1'));
    const planRead = page.waitForResponse('**/api/workspace/feature-x/plan');
    await page.reload();
    await planRead;
    await expect(conversation.getByRole('region', { name: 'Where are we', exact: true })).toContainText('All done');
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(conversation.getByRole('group', { name: 'What the AI closed' })).toHaveCount(0);
  });

  test('in the conversation, closes the Progress details popover when leaving the chat and sanitizes filled prompts', async ({ page }) => {
    await routePlan(page, planFile({ checkpoints: [checkpoint('Add cache tests')] }));
    const dirtyFacts = factsBody({ question: true });
    dirtyFacts.facts.openQuestions = [{
      id: 'q-dirty',
      timestamp: '2026-10-02T11:00:00.000Z',
      harness: 'claude',
      message: 'Which command should run?',
      options: ['Use\r\nRedis\u202e\x1b[31m'],
    }];
    await openConversation(page, { facts: dirtyFacts, agent: 'claude' });
    const conversation = page.getByRole('region', { name: 'Conversation', exact: true });

    // Suggested answer text is sanitized (no raw CR/LF, control escapes, or bidi overrides) before filling the composer.
    await conversation.getByRole('group', { name: 'Suggested answers' }).getByRole('button').first().click();
    await expect(conversation.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue('Use Redis [31m');

    // Opening Progress details and then navigating away (hiding the kept-mounted ConversationPane) must close the portaled popover,
    // and returning must not reopen it.
    await conversation.getByRole('region', { name: 'Where are we', exact: true }).getByRole('button', { expanded: false }).click();
    await expect(page.getByRole('region', { name: 'Progress details' })).toBeVisible();
    await page.evaluate(() => { location.hash = '#/overview'; });
    await expect(conversation).toBeHidden();
    await expect(page.getByRole('region', { name: 'Progress details' })).toHaveCount(0);
    await page.evaluate(() => { location.hash = '#/workspaces/feature-x/chat'; });
    await expect(conversation).toBeVisible();
    await expect(page.getByRole('region', { name: 'Progress details' })).toHaveCount(0);
  });

  test('in the conversation, picking a suggested answer and pressing Enter sends it and answers the question', async ({ page }) => {
    let acknowledged = 0;
    await page.route('**/api/workspace/feature-x/input-requests/acknowledge', async (route) => {
      acknowledged++;
      await route.fulfill({ json: { acknowledged: 1, planAnswered: [] } });
    });
    const { sent } = await openConversation(page, { facts: () => factsBody({ question: acknowledged === 0 }), agent: 'claude' });
    const conversation = page.getByRole('region', { name: 'Conversation', exact: true });
    const answerBar = conversation.getByRole('group', { name: 'The AI is waiting for your answer' });
    await answerBar.getByRole('button', { name: 'Redis', exact: true }).click();
    const messageBox = conversation.getByRole('textbox', { name: 'Message', exact: true });
    await expect(messageBox).toHaveValue('Redis');
    await expect(messageBox).toBeFocused();
    await page.keyboard.press('Enter');
    await expect.poll(() => sent).toEqual([{ id: 'conv-1', action: 'send', text: 'Redis' }]);
    await expect.poll(() => acknowledged).toBe(1);
    await expect(answerBar).toHaveCount(0);
  });

  test('in the conversation, picking a suggested answer before starting a conversation says to start one first', async ({ page }) => {
    await page.route('**/api/workspace/feature-x/progress-facts', (route) => route.fulfill({ json: factsBody({ question: true }) }));
    await page.goto('/#/workspaces/feature-x/chat');
    const conversation = page.getByRole('region', { name: 'Conversation', exact: true });
    await expect(conversation.getByRole('button', { name: 'Start Claude conversation' })).toBeVisible();
    const answerBar = conversation.getByRole('group', { name: 'The AI is waiting for your answer' });
    await answerBar.getByRole('button', { name: 'Redis', exact: true }).click();
    await expect(conversation.getByRole('region', { name: 'Where are we', exact: true }).getByRole('status')).toHaveText(/start a conversation first/i);
    await expect(conversation.getByRole('region', { name: 'Where are we', exact: true }).getByRole('status')).toHaveText(/nothing was added/i);
  });
});
