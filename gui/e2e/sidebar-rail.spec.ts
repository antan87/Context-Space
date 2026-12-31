import AxeBuilder from '@axe-core/playwright';
import { mkdir } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { allWork, closeAllWork, openAllWork, openGlobalMenu, openWorkspaceMenu, workspaceMenu, boardAlone, chatAlone, boardIn } from './workspaceMenu';
import { checkpoint, planFile, step } from './planData';
import { THEME_STORAGE_KEY } from '../src/lib/brand';
import { workspaceDraftKeys } from '../src/lib/draftStorage';
import { summarizeConversation } from '../../src/agent/conversation-summary';
import type { ConversationSnapshot } from '../../src/agent/conversation-types';

const workspace = (branchName: string, name: string, archivedAt?: string) => ({
  id: branchName, branchName, name, description: name,
  repos: branchName === 'alpha' ? ['/ws/alpha/desktop-app', '/ws/alpha/session-server'] : [],
  assistants: [], workspacePath: `/ws/${branchName}`, createdAt: '2026-09-24T00:00:00Z', archivedAt,
});
const alpha = workspace('alpha', 'Sessions stop by themselves');
const beta = { ...workspace('beta', 'A calmer first start'), description: 'Choose the copy' };
const old = workspace('old', 'Documents lose text', '2026-10-01T00:00:00Z');

const summariesOn = new WeakMap<Page, Record<string, unknown>>();
/** A chat as the server gives it: its messages to the workspace that is open, a summary to the lists. */
async function chatIn(page: Page, branch: string, snapshot: object) {
  await page.route(`**/api/workspace/${branch}/conversation`, route => route.fulfill({
    contentType: 'text/event-stream', body: `data: ${JSON.stringify(snapshot)}\n\n`,
  }));
  await page.route(`**/api/workspace/${branch}/conversation/summary`, route => route.fulfill({
    json: summarizeConversation(snapshot as ConversationSnapshot),
  }));
  const summaries = summariesOn.get(page) ?? {};
  summaries[branch] = summarizeConversation(snapshot as ConversationSnapshot);
  summariesOn.set(page, summaries);
  await page.route('**/api/conversations/summaries?*', route => route.fulfill({ json: summaries }));
}

test.use({ workspacesData: [[alpha, beta, old], { option: true }], viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ page }) => {
  await page.route('**/api/workspace/alpha/plan', route => route.fulfill({ json: planFile({
    checkpoints: [checkpoint('Keep the draft', { done: true }), checkpoint('Check recovery', { steps: [step('Test recovery')] })],
  }) }));
  await page.route('**/api/workspace/alpha/documents/catalog', route => route.fulfill({ json: {
    items: [{ path: 'draft.md' }, { path: 'restore.png' }, { path: 'check.md' }],
  } }));
  await page.route('**/api/workspace/alpha/repositories', route => route.fulfill({ json: {
    repositories: alpha.repos.map(path => ({
      name: path.split('/').at(-1), path, editable: true, branch: 'keep-draft', baseBranch: 'main', changedFiles: [],
    })),
  } }));
  await chatIn(page, 'alpha', {
    id: 'alpha-chat', agent: 'claude', agentName: 'Claude', status: 'working', commands: null, model: null, memoryTokens: null,
    entries: [
      { kind: 'user', id: 'msg', text: 'Keep the half-written message' },
      { kind: 'question', id: 'question', requestId: 'question', message: 'How long should a draft be kept?', status: 'waiting', fields: [], answerable: false },
    ],
  });
});

test('opens the current destinations and renders plan, artifact and connection counts', async ({ page }) => {
  await page.goto('/#/workspaces/alpha/overview');
  const menu = await openWorkspaceMenu(page);
  // One conversation needs no list: its button says what it waits for, and names it in the tooltip.
  const conversation = menu.getByRole('button', { name: 'Conversation', exact: true });
  await expect(conversation).toContainText('Question');
  await expect(conversation).toHaveAttribute('title', /^Keep the half-written message\n/);
  await expect(menu.getByRole('list', { name: 'Conversations' })).toHaveCount(0);
  await menu.getByRole('link', { name: 'Plan 1 of 2' }).hover();
  await expect(page.locator('[data-slot="tooltip-popup"]')).toHaveText('Plan 1 of 2');
  await expect(menu.getByRole('link', { name: 'Plan 1 of 2' })).toBeVisible();
  await expect(menu.getByRole('link', { name: 'Artifacts 3' })).toBeVisible();
  await expect(menu.getByRole('link', { name: 'Skills', exact: true })).toBeVisible();
  const connections = menu.getByRole('button', { name: 'Connections 2' });
  await connections.click();
  await expect(page.getByRole('dialog', { name: 'Connections' })).toContainText('Connected');
  await page.keyboard.press('Escape');
  await expect(connections).toBeFocused();
  await menu.getByRole('link', { name: /^Plan/ }).click();
  await expect(page).toHaveURL(/\/alpha\/board$/);
  await menu.getByRole('button', { name: 'Review', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Review', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await menu.getByRole('link', { name: /^Artifacts/ }).click();
  await expect(page).toHaveURL(/\/alpha\/documents$/);
  await menu.getByRole('button', { name: 'Conversation', exact: true }).click();
  await expect(page).toHaveURL(/\/alpha\/chat$/);
});

// Holds a source module by its dev-server path.
test('Review opens when the workspace menu is ready before the workspace page', { tag: '@dev-server' }, async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(/\/src\/pages\/WorkspacesPage\.tsx(?:\?|$)/, async route => {
    await held;
    await route.continue();
  });
  await page.goto('/#/workspaces/alpha/board', { waitUntil: 'domcontentloaded' });
  const review = page.getByRole('region', { name: 'Review', exact: true });
  const button = (await openWorkspaceMenu(page)).getByRole('button', { name: 'Review', exact: true });
  try {
    await expect(page.getByRole('region', { name: 'Board', exact: true })).toHaveCount(0);
    await button.click();
  } finally {
    release();
  }
  await expect(review).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(review).toBeHidden();
  await expect(button).toBeFocused();
});

// Holds a source module by its dev-server path.
test('an abandoned Review request while loading does not reopen on Back', { tag: '@dev-server' }, async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(/\/src\/pages\/WorkspacesPage\.tsx(?:\?|$)/, async route => {
    await held;
    await route.continue();
  });
  await page.goto('/#/workspaces/alpha/board', { waitUntil: 'domcontentloaded' });
  const menu = await openWorkspaceMenu(page);
  try {
    await expect(page.getByRole('region', { name: 'Board', exact: true })).toHaveCount(0);
    await menu.getByRole('button', { name: 'Review', exact: true }).click();
    await page.getByRole('link', { name: /Home/ }).click();
    await expect(page).toHaveURL(/#\/overview$/);
  } finally {
    release();
  }
  // The person sees Home before going Back.
  await expect(page.getByRole('heading', { name: 'Home', level: 1 })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('region', { name: 'Board', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Review', exact: true })).toHaveCount(0);
  await expect(page).toHaveURL(/\/alpha\/board$/);
  await page.goForward();
  await expect(page).toHaveURL(/#\/overview$/);
});

test('Connections offers an agent for a new conversation, also while one is working', async ({ page }) => {
  await page.goto('/#/workspaces/alpha/overview');
  await (await openWorkspaceMenu(page)).getByRole('button', { name: 'Connections 2' }).click();
  await page.getByRole('dialog', { name: 'Connections' }).getByRole('button', { name: 'Choose an agent', exact: true }).click();
  await expect(page).toHaveURL(/\/alpha\/chat$/);
  await expect(page.getByRole('button', { name: 'Start Claude conversation' })).toBeVisible();
});

test('the menu lists the newest conversations and any older one that waits, and says when one cannot be shown', async ({ page }) => {
  await page.route('**/api/workspace/alpha/conversation/list', route => route.fulfill({ json: [
    ...Array.from({ length: 6 }, (_, index) => ({ id: `c${index}`, title: `Topic ${index}`, agent: 'Codex', status: 'ended' })),
    { id: 'waits', title: 'An older one', agent: 'Codex', status: 'working', waitingFor: 'permission' },
  ] }));
  await page.goto('/#/workspaces/alpha/overview');
  const menu = await openWorkspaceMenu(page);
  const rows = menu.getByRole('list', { name: 'Conversations' }).getByRole('button');
  // The one shown is live and comes first while the list does not have it.
  await expect(rows).toHaveText([/^ClaudeKeep the half-written messageQuestion/, /^CodexTopic 0$/, /^CodexTopic 1$/, /^CodexTopic 2$/, /^CodexTopic 3$/, /^CodexAn older oneCommand request/]);
  await expect(rows.first()).toHaveAttribute('aria-current', 'true');
  await menu.getByRole('button', { name: 'Show all 8' }).click();
  await expect(rows).toHaveCount(8);

  const asked: unknown[] = [];
  let answer!: () => void;
  const answered = new Promise<void>(resolve => { answer = resolve; });
  await page.route('**/api/workspace/alpha/conversation', async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    asked.push(route.request().postDataJSON());
    if (asked.length === 2) await answered;
    return route.fulfill({ status: 409, json: { error: 'This conversation is no longer in this workspace.' } });
  });
  await rows.filter({ hasText: 'Topic 5' }).click();
  const problem = page.getByRole('region', { name: 'Conversation', exact: true }).getByRole('alert');
  await expect(problem).toHaveText('This conversation is no longer in this workspace.');
  expect(asked).toEqual([{ id: 'c5', action: 'show' }]);
  await expect(page).toHaveURL(/\/alpha\/chat$/);

  // Another one is chosen, and before it is there the one that shows: that one is asked for last.
  await rows.filter({ hasText: 'Topic 4' }).click();
  await expect(problem).toHaveCount(0);
  await expect.poll(() => asked).toHaveLength(2);
  await rows.filter({ hasText: 'Topic 3' }).click();
  await rows.filter({ hasText: 'Keep the half-written message' }).click();
  answer();
  // The one between is passed over, unless the last choice had not reached the chat yet.
  await expect.poll(() => asked.at(-1)).toEqual({ id: 'alpha-chat', action: 'show' });
});

test('All work supports search, restoring an archived workspace, Start and Settings', async ({ page }) => {
  let restored = false;
  await page.route('**/api/workspaces', route => route.fulfill({ json: restored ? [alpha, beta, { ...old, archivedAt: undefined }] : [alpha, beta, old] }));
  await page.route('**/api/workspace/old/unarchive', route => {
    expect(route.request().method()).toBe('POST');
    restored = true;
    return route.fulfill({ json: { success: true } });
  });
  await page.goto('/#/workspaces/alpha');
  const work = await openAllWork(page);
  const search = work.getByRole('searchbox', { name: 'Search workspaces' });
  await expect(work.getByRole('heading', { name: 'What do you want to get done?' })).toBeFocused();
  await search.fill('lose text');
  await expect(work.getByRole('link', { name: 'Documents lose text' })).toBeVisible();
  await expect(work.getByRole('link', { name: beta.name })).toHaveCount(0);
  await search.clear();
  await work.getByRole('button', { name: 'Archived (1)', exact: true }).click();
  await work.getByRole('button', { name: 'Restore Documents lose text' }).click();
  await expect(work.getByRole('button', { name: 'Archived (0)', exact: true })).toBeVisible();
  await work.getByRole('button', { name: 'Active (3)', exact: true }).click();
  await expect(work.getByRole('link', { name: old.name })).toBeVisible();

  await work.getByRole('textbox', { name: 'New workspace goal' }).fill('Keep the draft after reconnecting');
  await work.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page).toHaveURL(/#\/new$/);
  await expect(page.getByLabel('What do you want to do?')).toHaveValue('Keep the draft after reconnecting');
  await (await openGlobalMenu(page)).getByRole('menuitem', { name: 'Settings', exact: true }).click();
  await expect(page).toHaveURL(/#\/settings$/);
});

test('All work is addressable and shows one row per workspace with conversation, plan and waiting details', async ({ page }) => {
  const running = workspace('running', 'Check the Linux build');
  const draft = workspace('draft', 'Draft the release notes');
  await page.route('**/api/workspaces', route => route.fulfill({ json: [alpha, beta, running, draft, old] }));
  for (const [branch, entries] of [
    ['beta', [{ kind: 'permission', id: 'perm', requestId: 'perm', status: 'waiting' }]],
    ['running', []],
  ] as const) {
    await chatIn(page, branch, { id: branch, agent: 'claude', agentName: 'Claude', status: 'working', entries });
  }
  await page.route('**/api/workspace/draft/plan', route => route.fulfill({ json: planFile({ steps: [step('Write the first draft')] }) }));
  await page.addInitScript(key => {
    sessionStorage.setItem(`contextspace:conversation-drafts:${key}`, JSON.stringify({ unassigned: { text: 'Keep this draft' } }));
    localStorage.setItem('ctxspace_workspace_places_v1', JSON.stringify([
      { route: '/workspaces/alpha/board?area=check-recovery&step=test-recovery', openedAt: Date.now() - 60_000 },
    ]));
  }, workspaceDraftKeys(draft).current);
  await page.goto('/#/all-work');
  const work = allWork(page);
  await expect(work.getByRole('heading', { name: 'What do you want to get done?' })).toBeFocused();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(workspaceMenu(page)).toHaveCount(0);
  await expect(work.getByRole('listitem')).toHaveCount(4);
  const alphaRow = work.getByRole('listitem').filter({ hasText: alpha.name });
  await expect(alphaRow.getByText('Keep the half-written message', { exact: true })).toBeVisible();
  await expect(alphaRow.getByText('Question', { exact: true })).toBeVisible();
  await expect(alphaRow).toContainText('desktop-app, session-server');
  await expect(alphaRow.locator('time')).toBeVisible();
  await expect(alphaRow.locator('svg.context-ring')).toBeVisible();
  const betaRow = work.getByRole('listitem').filter({ hasText: beta.name });
  await expect(betaRow.getByText('Command request', { exact: true })).toBeVisible();
  await expect(betaRow.locator('svg.lucide-message-square')).toBeVisible();
  await expect(work.getByRole('listitem').filter({ hasText: running.name }).getByRole('img', { name: 'Running', exact: true })).toBeVisible();
  await work.getByRole('link', { name: running.name }).hover();
  await expect(page.locator('[data-slot="tooltip-popup"]')).toContainText('· Running');
  const draftRow = work.getByRole('listitem').filter({ hasText: draft.name });
  await expect(draftRow.getByText('Unsent', { exact: true })).toBeVisible();
  await expect(draftRow.getByText('Write the first draft', { exact: true })).toBeVisible();

  await work.getByRole('button', { name: 'Sort workspaces' }).click();
  await page.getByRole('menuitem', { name: 'A–Z' }).click();
  await expect(work.getByRole('listitem').getByRole('link')).toHaveText([
    /A calmer first start/, /Check the Linux build/, /Draft the release notes/, /Sessions stop by themselves/,
  ]);
  await alphaRow.getByRole('link', { name: alpha.name }).click();
  await expect(page).toHaveURL(/#\/workspaces\/alpha\/board\?area=/);
});

test('the menu groups workspaces by real AI work, folds older work away, and never promotes visits', async ({ page }) => {
  const now = Date.now();
  const todayStart = new Date(now);
  todayStart.setHours(0, 0, 0, 0);
  const todayAt = Math.max(todayStart.getTime() + 1000, now - 5 * 60_000);
  const weekAt = todayStart.getTime() - 2 * 86_400_000;
  const olderAt = todayStart.getTime() - 10 * 86_400_000;
  const names = ['Waits', 'Works', 'Week ago', 'Older', 'Never started', 'Asked long ago'];
  await page.route('**/api/workspaces', route => route.fulfill({ json: [alpha, ...names.map((name, index) => workspace(`w${index}`, name))] }));
  const chat = { id: 'c', title: 'c', agent: 'Claude' };
  await page.route('**/api/conversations/summaries?*', route => route.fulfill({ json: {
    w0: { ...chat, status: 'working', waitingFor: 'question', lastAt: todayAt },
    w1: { ...chat, status: 'working', lastAt: now },
    w2: { ...chat, status: 'ended', lastAt: weekAt },
    w3: { ...chat, status: 'ended', lastAt: olderAt },
    w5: { ...chat, status: 'ready', waitingFor: 'reply', asks: 'Which one?', lastAt: olderAt },
  } }));
  await page.goto('/#/workspaces/alpha/overview');
  const list = (await openWorkspaceMenu(page)).getByRole('region', { name: 'Workspaces' });
  await expect(list).toContainText('Worked on today');
  // Folded away it still shows what waits there: Asked long ago, and the open workspace, whose plan question has no date.
  await expect(list.getByRole('button', { name: 'Other workspaces, 4, 2 waiting for you' })).toBeVisible();
  await expect(list).toContainText('Previous 6 days');
  const fold = list.getByRole('button', { name: /Other workspaces/ });
  await expect(fold).toHaveAttribute('aria-expanded', 'false');
  await expect(list.getByRole('link', { name: 'Waits' })).toContainText(/Waiting for you/);
  await expect(list.getByRole('link', { name: 'Works' })).toHaveText(/Running$/);
  await expect(list.getByRole('link', { name: 'Week ago' })).toHaveText(/Stopped/);
  await expect(list.getByRole('link', { name: 'Older' })).toHaveCount(0);
  await expect(list.getByRole('link', { name: 'Never started' })).toHaveCount(0);

  // Unfolding shows older and never-started workspaces quietly, and visiting one never promotes it to today.
  await fold.click();
  await expect(fold).toHaveAttribute('aria-expanded', 'true');
  await expect(list.getByRole('link', { name: 'Older' })).toHaveText('Older');
  await expect(list.getByRole('link', { name: alpha.name })).toHaveAttribute('aria-current', 'page');
  await list.getByRole('link', { name: 'Never started' }).click();
  await expect(page).toHaveURL(/#\/workspaces\/w4(\/|$)/);
  const visitedList = (await openWorkspaceMenu(page)).getByRole('region', { name: 'Workspaces' });
  const visitedTodayText = await visitedList.evaluate(node => {
    const html = node.textContent ?? '';
    const start = html.indexOf('Worked on today');
    const end = html.indexOf('Previous 6 days');
    return html.slice(start, end);
  });
  expect(visitedTodayText).not.toContain('Never started');
  await expect(visitedList.getByRole('link', { name: 'Never started' })).toHaveAttribute('aria-current', 'page');
});

test('a workspace that is only opened shows an eye and the way back to where the person last wrote', async ({ page }) => {
  const said = (at: number, agentAt = at) => ({ agent: 'claude', agentName: 'Claude', status: 'ready',
    entries: [{ kind: 'user', text: 'Go' }, { kind: 'agent', text: 'Done.' }], room: { entryMeta: [{ createdAt: at }, { createdAt: agentAt }] } });
  // The agent of the open workspace said the newest words, and the person wrote to the other one last.
  await chatIn(page, 'alpha', { id: 'alpha-chat', ...said(Date.now() - 3 * 3_600_000, Date.now()) });
  await chatIn(page, 'beta', { id: 'beta-chat', ...said(Date.now() - 3_600_000) });
  await page.goto('/#/workspaces/alpha/overview');
  const menu = await openWorkspaceMenu(page);
  const list = menu.getByRole('region', { name: 'Workspaces' });
  await expect(list.getByRole('link', { name: alpha.name }).getByRole('img', { name: 'Only looking' })).toBeVisible();
  await expect(page.getByRole('main').getByRole('img', { name: 'Only looking' })).toBeVisible();
  await menu.getByRole('link', { name: `Back to ${beta.name}` }).click();
  await expect(page).toHaveURL(/#\/workspaces\/beta(\/|$)/);
  await expect(list.getByRole('link', { name: beta.name })).toHaveAttribute('aria-current', 'page');
  await expect(menu.getByRole('link', { name: /^Back to/ })).toHaveCount(0);
  await expect(page.getByRole('img', { name: 'Only looking' })).toHaveCount(0);
});

test('a goal that is reached shows a check, and only the person archives or takes it back', async ({ page }) => {
  const said = Date.now() - 3_600_000;
  const done = { agent: 'claude', agentName: 'Claude', status: 'ready', commands: null, model: null, memoryTokens: null,
    entries: [{ kind: 'user', text: 'Go' }, { kind: 'agent', text: 'Done.' }], room: { entryMeta: [{ createdAt: said }, { createdAt: said + 60_000 }] } };
  await chatIn(page, 'alpha', { id: 'alpha-chat', ...done });
  await chatIn(page, 'beta', { id: 'beta-chat', ...done });
  const goal = { summary: 'The export works and is merged.', caveats: 'Not tried on Windows.', by: 'claude', at: new Date(said + 60_000).toISOString() };
  const nothing = { questions: [], proposals: [], closedByAi: [], failedChecks: [] };
  let takenBack = false;
  await page.route('**/api/needs-you?*', route => route.fulfill({ json: { workspaces: [
    { workspaceId: 'alpha', ...nothing, ...(takenBack ? {} : { goal }) }, { workspaceId: 'beta', ...nothing, goal },
  ].filter(({ workspaceId }) => decodeURIComponent(route.request().url()).includes(workspaceId)) } }));
  await page.route('**/api/workspace/alpha/goal-reached', route => {
    expect(route.request().method()).toBe('DELETE');
    takenBack = true;
    return route.fulfill({ json: { ok: true } });
  });
  const archived: unknown[] = [];
  await page.route('**/api/workspace/*/archive', route => {
    archived.push(route.request().postDataJSON().dryRun);
    return route.fulfill({ json: { workspaceId: 'beta', alreadyArchived: false, archived: false, ready: true, repos: [], blockers: [], kept: [], notes: [], errors: [], branches: [] } });
  });
  await page.goto('/#/workspaces/alpha/chat');
  const list = (await openWorkspaceMenu(page)).getByRole('region', { name: 'Workspaces' });
  const row = list.getByRole('link', { name: beta.name });
  await expect(row).toContainText('Goal reached');
  await expect(row).toHaveAttribute('title', /\nThe export works and is merged\.\n/);

  // The row offers Archive when it is pointed at. It asks first, and nothing is archived before the answer.
  const archive = list.getByRole('button', { name: `Archive ${beta.name}` });
  await expect(archive).toHaveCSS('opacity', '0');
  await row.hover();
  await expect(archive).toHaveCSS('opacity', '1');
  await archive.click();
  const dialog = page.getByRole('dialog', { name: 'Archive workspace' });
  await expect(dialog).toContainText('beta');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(archived.every(dryRun => dryRun === true)).toBe(true);

  const card = page.getByRole('region', { name: 'Goal reached' });
  await expect(card).toContainText('The export works and is merged.');
  await expect(card).toContainText('Not tried on Windows.');
  await card.getByRole('button', { name: 'Archive' }).click();
  await expect(dialog).toContainText('alpha');
  await page.keyboard.press('Escape');
  await card.getByRole('button', { name: 'Not done yet' }).click();
  await expect(card).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeFocused();
  await expect(list.getByRole('link', { name: alpha.name })).toContainText('Stopped');
});

test("a question in an agent's last answer waits for you in the menu and at the top, here and elsewhere", async ({ page }, testInfo) => {
  await chatIn(page, 'beta', { id: 'beta-chat', agent: 'claude', agentName: 'Claude', status: 'ready',
    entries: [{ kind: 'user', text: 'Release' }, { kind: 'agent', text: 'All checks pass. Should I merge pull request #688?' }],
    room: { entryMeta: [{ createdAt: Date.now() - 6 * 60_000 }, { createdAt: Date.now() - 5 * 60_000 }] } });
  await chatIn(page, 'alpha', { id: 'alpha-chat', agent: 'claude', agentName: 'Claude', status: 'ready',
    entries: [{ kind: 'user', text: 'Draw the export' }, { kind: 'agent', text: 'It is drawn.\n\n**Should I build it?**' }] });
  await page.goto('/#/workspaces/alpha/overview');
  const menu = await openWorkspaceMenu(page);
  await expect(menu.getByRole('button', { name: 'Conversation', exact: true })).toContainText('Question');
  await expect(menu.getByRole('link', { name: beta.name, exact: true })).toHaveText(/5 minAsks to push, merge or release, 5 minutes ago$/);
  await expect(menu.getByRole('link', { name: beta.name, exact: true })).toHaveAttribute('title', /\nShould I merge pull request #688\?\n/);
  await expect(page.getByRole('banner').getByRole('button', { name: /Waiting for you.*2 workspaces/ })).toBeVisible();

  await page.getByRole('banner').getByRole('button', { name: /^Waiting for you/ }).click();
  const waiting = page.getByRole('dialog', { name: 'Waiting for you' });
  await expect(waiting.getByRole('article')).toHaveCount(2);
  await expect(waiting.getByText('Should I build it?')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('waiting.png') });
  await waiting.getByRole('article').filter({ hasText: 'Should I merge pull request #688?' }).getByRole('button', { name: 'Open conversation' }).click();
  await expect(page).toHaveURL(/#\/workspaces\/beta\/chat$/);
});

test('the menu and All work say what other chats are about without loading their messages', async ({ page }) => {
  await chatIn(page, 'beta', {
    id: 'beta-chat', agent: 'codex', agentName: 'Codex', status: 'working', entries: [{ kind: 'user', text: 'Rename the first step' }],
  });
  const loaded: string[] = [];
  page.on('request', request => {
    const chat = /\/api\/workspace\/([^/]+)\/conversation$/.exec(new URL(request.url()).pathname);
    if (chat) loaded.push(chat[1]!);
  });
  await page.goto('/#/workspaces/alpha/overview');
  await expect((await openWorkspaceMenu(page)).getByRole('link', { name: beta.name })).toContainText('Running');
  await page.goto('/#/all-work');
  await expect(allWork(page).getByRole('listitem').filter({ hasText: beta.name }).getByText('Rename the first step', { exact: true })).toBeVisible();
  expect(new Set(loaded)).toEqual(new Set(['alpha']));
});

test('the footer shows the repo identities when they fit and folds to a disclosure at narrow widths', async ({ page }) => {
  await page.route('**/api/workspace/alpha/repositories', route => route.fulfill({ json: {
    repositories: [
      { name: 'desktop-app', path: alpha.repos[0], editable: true, branch: 'keep-draft', baseBranch: 'main', changedFiles: [] },
      { name: 'session-server', path: alpha.repos[1], editable: false, branch: 'stable', baseBranch: 'main', changedFiles: [] },
    ],
  } }));
  await page.goto('/#/workspaces/alpha/board');
  const repos = page.getByRole('button', { name: 'Show repos', exact: true });
  const identities = repos.getByTestId('footer-repo-identities');
  await expect(identities).toContainText('desktop-app · keep-draft → main · worktree');
  await expect(identities).toContainText('session-server · stable → main · read-only');
  await page.setViewportSize({ width: 420, height: 820 });
  await expect(repos).toHaveText('2 repos');
  await repos.click();
  const list = page.getByRole('list', { name: 'Repositories' });
  await expect(list.getByRole('listitem')).toHaveCount(2);
  await expect(list).toContainText('desktop-app · keep-draft → main · worktree');
  await expect(list).toContainText('session-server · stable → main · read-only');
  await page.keyboard.press('Escape');
  await expect(repos).toBeFocused();
  await page.setViewportSize({ width: 1100, height: 900 });
  await expect(identities).toBeVisible();
});

test('Alt J returns to the previous work and its last address', async ({ page }) => {
  await page.goto('/#/workspaces/alpha/overview');
  const menu = await openWorkspaceMenu(page);
  await menu.getByRole('button', { name: /Other workspaces/ }).click();
  await menu.getByRole('link', { name: beta.name, exact: true }).click();
  await expect(page).toHaveURL(/\/beta$/);
  const skills = (await openWorkspaceMenu(page)).getByRole('link', { name: 'Skills', exact: true })
    .and(page.locator('[href="#/workspaces/beta/skills"]'));
  await skills.click();
  await expect(page).toHaveURL(/\/beta\/skills$/);
  await expect(workspaceMenu(page).getByRole('link', { name: 'Skills', exact: true })).toHaveAttribute('aria-current', 'page');
  await page.keyboard.press('Alt+j');
  await expect(page).toHaveURL(/\/alpha\/overview$/);
  await expect(page.getByRole('main').getByRole('heading', { name: 'Workspace overview', exact: true })).toBeVisible();
  await page.keyboard.press('Alt+j');
  await expect(page).toHaveURL(/\/beta\/skills$/);
  // The address changes before the page does, and only a page that was shown counts as the last one
  await expect(workspaceMenu(page).getByRole('link', { name: 'Skills', exact: true })).toHaveAttribute('aria-current', 'page');
  await openAllWork(page);
  await page.keyboard.press('Alt+j');
  await expect(page).toHaveURL(/\/beta\/skills$/);
  await expect(allWork(page)).toHaveCount(0);
});

test('the narrow layout leaves the repository footer usable on the Board and in chat, with no bar over it', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto('/#/workspaces/alpha/board');
  const footer = page.getByRole('contentinfo');
  const repos = footer.getByRole('button', { name: 'Show repos' });
  for (const mode of ['board', 'terminal']) {
    await (mode === 'board' ? boardAlone(page) : chatAlone(page));
    const region = page.getByRole('region', { name: mode === 'board' ? 'Board' : 'Conversation', exact: true });
    await expect(region).toBeVisible();
    // The old bottom bar is gone: the places are in the Menu, and the content reaches the footer.
    await expect(page.getByRole('navigation', { name: 'Workspace', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Menu', exact: true })).toBeVisible();
    await expect(repos).toBeVisible();
    const box = (await region.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual((await footer.boundingBox())!.y + 1);
    await repos.click();
    await expect(page.getByRole('list', { name: 'Repositories' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(repos).toBeFocused();
  }
});

for (const width of [420, 960]) {
  test(`Escape leaves All work while the menu finishes closing at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/#/workspaces/alpha/board');
    const menu = await openWorkspaceMenu(page);
    // Keep the closing animation in progress until after the key press.
    await page.addStyleTag({ content: '[data-slot="sheet-popup"][data-closed] { transition-duration: 2s !important; }' });
    await menu.getByRole('button', { name: 'All work', exact: true }).click();
    await expect(allWork(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page).toHaveURL(/\/alpha\/board$/);
    await expect(page.getByRole('button', { name: 'Menu', exact: true })).toBeFocused();
  });
}

test('returns focus from All work and Find on desktop', async ({ page }) => {
  await page.goto('/#/workspaces/alpha');
  const menu = await openWorkspaceMenu(page);
  const opener = menu.getByRole('button', { name: 'All work', exact: true });
  await openAllWork(page);
  await page.goBack();
  await expect(opener).toBeFocused();
  await page.goForward();
  await expect(allWork(page).getByRole('heading', { name: 'What do you want to get done?' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(opener).toBeFocused();
  const find = page.getByRole('button', { name: /^Find/ });
  await expect(find).toHaveCount(1);
  await expect(page.getByRole('banner').getByRole('button', { name: 'Find', exact: true })).toBeVisible();
  await find.click();
  await expect(page.getByRole('dialog', { name: 'Jump to a workspace or page' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(find).toBeFocused();
});

test('Back from another workspace does not move focus to All work', async ({ page }) => {
  await page.goto('/#/workspaces/alpha');
  const menu = await openWorkspaceMenu(page);
  const opener = menu.getByRole('button', { name: 'All work', exact: true });
  await openAllWork(page);
  await page.goBack();
  await expect(opener).toBeFocused();
  await menu.getByRole('button', { name: /Other workspaces/ }).click();
  await menu.getByRole('link', { name: beta.name, exact: true }).click();
  await expect(page).toHaveURL(/\/workspaces\/beta(\/|$)/);
  // The workspace page may take focus a moment later, so record every focus move after Back, not only the last.
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { __focusSeen: string[] }).__focusSeen = seen;
    document.addEventListener('focusin', event => seen.push((event.target as HTMLElement).textContent?.trim() ?? ''), true);
  });
  await page.goBack();
  await expect(page).toHaveURL(/\/workspaces\/alpha(\/|$)/);
  await expect(page.getByRole('region', { name: 'Board', exact: true })).toBeVisible();
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => (window as unknown as { __focusSeen: string[] }).__focusSeen)).not.toContain('All work');
  await expect(opener).not.toBeFocused();
});

for (const width of [420, 960]) {
  test(`Browser Forward to All work focuses its heading when the menu sheet is open at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/#/workspaces/alpha/board');
    await openAllWork(page);
    await page.goBack();
    await expect(page).toHaveURL(/\/alpha\/board$/);
    await page.getByRole('button', { name: 'Menu', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Workspace menu' })).toBeVisible();
    await page.goForward();
    const work = allWork(page);
    await expect(work).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Workspace menu' })).toHaveCount(0);
    await expect(work.getByRole('heading', { name: 'What do you want to get done?' })).toBeFocused();
  });
}

for (const path of ['/#/all-work', '/#/all-work/', '/#/ALL-WORK']) {
  test(`All work renders at ${path}`, async ({ page }) => {
    await page.goto(path);
    const work = allWork(page);
    await expect(work).toBeVisible();
    await expect(work.getByRole('heading', { name: 'What do you want to get done?' })).toBeVisible();
    await expect(work.getByRole('listitem')).toHaveCount(2);
  });
}

test('has no serious accessibility violations in All work', async ({ page }) => {
  await page.goto('/#/workspaces/alpha/board');
  await openAllWork(page);
  const result = await new AxeBuilder({ page }).include('main[aria-label="All work"]')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag22aa']).analyze();
  expect(result.violations.filter(({ impact }) => impact === 'serious' || impact === 'critical')).toEqual([]);
});

async function expectBoardClearsToolbar(page: import('@playwright/test').Page) {
  const corner = page.getByTestId('board-code-button');
  const card = page.locator('.react-flow__node').filter({ has: page.getByRole('button', { name: /^Check recovery, next up/ }) });
  await expect(corner).toBeVisible();
  await expect(card).toBeVisible();
  await expect.poll(async () => {
    const cardBox = await card.boundingBox();
    const buttonBox = await corner.boundingBox();
    return Boolean(cardBox && buttonBox && cardBox.y >= buttonBox.y + buttonBox.height);
  }).toBe(true);
}

test('the 960 px Board positions the focus card below the Review and Note controls', async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 900 });
  await page.goto('/#/overview');
  await (await openAllWork(page)).getByRole('link', { name: beta.name, exact: true }).click();
  await expect(page.getByRole('heading', { name: beta.name, exact: true })).toBeVisible();
  await (await openAllWork(page)).getByRole('link', { name: alpha.name, exact: true }).click();
  await boardAlone(page);
  await expectBoardClearsToolbar(page);
});

const pictures = process.env.WORKSPACE_MENU_PICTURES;
for (const [width, height, dark] of [[1440, 900, false], [1100, 900, false], [960, 900, true], [420, 820, true]] as const) {
  test(`captures the workspace menu and All work at ${width}px`, async ({ page }) => {
    test.skip(!pictures, 'Visual evidence only');
    await mkdir(pictures!, { recursive: true });
    await page.setViewportSize({ width, height });
    await page.addInitScript(([key, mode]) => localStorage.setItem(key, mode), [THEME_STORAGE_KEY, dark ? 'dark' : 'light']);
    await page.goto('/#/overview');
    await (await openAllWork(page)).getByRole('link', { name: beta.name, exact: true }).click();
    await expect(page.getByRole('heading', { name: beta.name, exact: true })).toBeVisible();
    await (await openAllWork(page)).getByRole('link', { name: alpha.name, exact: true }).click();
    await boardIn(page, width === 1100 ? 'split' : 'board');
    const shot = (state: string) => page.screenshot({ path: `${pictures}/app-${width}-${state}.png`, animations: 'disabled' });
    if (width <= 960) {
      await expect(page.getByRole('button', { name: /Waiting for you.*1 workspace/ })).toBeVisible();
      if (width === 960) await expectBoardClearsToolbar(page);
      await shot('folded');
    }
    const menu = await openWorkspaceMenu(page);
    await expect(menu.getByText('Question', { exact: true })).toBeVisible();
    await shot('menu');
    await openAllWork(page);
    await shot('all-work');
    await closeAllWork(page);
  });
}

test('Waiting for you counts workspaces, keeps the draft and scroll position, and saves the observed decision', async ({ page }) => {
  const others = Array.from({ length: 24 }, (_, i) => workspace('team-' + i, 'Team project ' + i));
  await page.route('**/api/workspaces', route => route.fulfill({ json: [alpha, ...others, beta, old] }));
  let answered = false;
  const question = { id: 'format', title: 'Which **export** format?', detail: 'Suggested answers: CSV · Excel',
    rev: 8, dbId: '0123456789abcdef', at: '2026-01-01T10:00:00Z', holdsUp: ['Release reports'] };
  await page.route('**/api/needs-you?*', route => route.fulfill({ json: { workspaces: [
    { workspaceId: 'beta', questions: answered ? [] : [question], proposals: [], closedByAi: [], failedChecks: [] },
  ] } }));
  await page.route('**/api/conversations/waiting?*', route => route.fulfill({ json: [
    { workspaceId: 'beta', conversationId: 'room', requestId: 'test', text: 'Run the suite?', by: 'Codex',
      kind: 'permission', at: Date.parse('2026-01-02T09:00:00Z') },
  ] }));
  await page.route('**/api/workspace/beta/plan/decisions/format/answer', async route => {
    expect(route.request().postDataJSON()).toEqual({ answer: 'CSV', expected: question.title, rev: 8, dbId: question.dbId });
    answered = true;
    await route.fulfill({ json: { plan: planFile(), message: 'Saved' } });
  });
  await page.goto('/#/workspaces/alpha/chat');
  const draft = page.getByRole('textbox', { name: 'Message', exact: true });
  await draft.fill('Keep this draft');
  const menu = workspaceMenu(page);
  const list = menu.getByRole('region', { name: 'Workspaces' });
  await list.getByRole('button', { name: /Other workspaces/ }).click();
  await expect(list.getByRole('link')).toHaveCount(26);
  expect(await list.evaluate(node => (node.scrollTop = 150, node.scrollTop))).toBe(150);
  await expect(menu.getByRole('button', { name: 'Review', exact: true })).toBeInViewport();
  await expect(menu.getByRole('link', { name: 'Pull requests' })).toBeInViewport();
  const waiting = page.getByRole('button', { name: /Waiting for you.*2 workspaces/ });
  if (pictures) await page.screenshot({ path: pictures + '/menu.png' });
  await waiting.click();
  const panel = page.getByRole('dialog', { name: 'Waiting for you' });
  await expect(panel.getByRole('heading', { level: 3 }).first()).toHaveText(beta.name);
  await expect(panel.getByText('Which export format?')).toBeVisible();
  await panel.getByRole('button', { name: 'Review & reply' }).first().click();
  await panel.getByRole('button', { name: 'CSV' }).click();
  if (pictures) await page.screenshot({ path: pictures + '/reply.png' });
  await panel.getByRole('button', { name: 'Answer', exact: true }).click();
  await expect(panel.getByText('Which export format?')).toHaveCount(0);
  expect(answered).toBe(true);
  await expect(panel.getByText('Run the suite?')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(waiting).toBeFocused();
  await expect(draft).toHaveValue('Keep this draft');
  expect(await list.evaluate(node => node.scrollTop)).toBe(150);
  await expect(page).toHaveURL(/alpha\/chat$/);
});

test('the waiting control keeps its name and count when the header gets narrow', async ({ page }) => {
  const question = { id: 'format', title: 'Choose a format', holdsUp: ['Release reports'] };
  await page.route('**/api/needs-you?*', route => route.fulfill({ json: { workspaces: [
    { workspaceId: 'beta', questions: [question], proposals: [], closedByAi: [], failedChecks: [] },
  ] } }));
  await page.goto('/#/overview');
  const waiting = page.getByRole('banner').getByRole('button', { name: /Waiting for you.*1 workspace/ });
  const label = waiting.getByText('Waiting for you', { exact: true });
  await expect(label).toHaveCSS('position', 'static');

  await page.setViewportSize({ width: 420, height: 800 });
  await expect(label).toHaveCSS('position', 'absolute');
  await expect(waiting.getByText('1 workspace', { exact: true })).toBeVisible();
  await waiting.focus();
  await expect(page.locator('[data-slot="tooltip-popup"]')).toHaveText('Waiting for you · 1 workspace');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Waiting for you' })).toContainText('Choose a format');
});

test('Settings separates app defaults from the active workspace and opens its brief', async ({ page }) => {
  await page.route('**/api/editor-detect', route => route.fulfill({ json: [{ name: 'VS Code', command: 'code', detected: true }] }));
  await page.route('**/api/workspace/alpha/sessions', route => route.fulfill({ json: { sessions: [] } }));
  await page.goto('/#/workspaces/alpha/overview');
  const settings = page.getByRole('banner').getByRole('button', { name: 'Settings', exact: true });
  await settings.click();
  const panel = page.getByRole('dialog', { name: 'Settings', exact: true });
  await expect(panel.getByText('All workspaces')).toBeVisible();
  await expect(panel.getByText(alpha.name)).toBeVisible();
  await panel.getByRole('combobox', { name: 'Preferred Editor' }).click();
  await page.getByRole('option', { name: /VS Code/ }).click();
  let readAgain = false;
  await page.route('**/api/config', route => {
    if (route.request().method() !== 'POST') { readAgain = true; return route.fallback(); }
    const config = route.request().postDataJSON();
    // Only what the menu shows is sent: a folder or storage change made elsewhere is not undone.
    expect(Object.keys(config).filter(key => !['defaultAssistant', 'defaultEditor'].includes(key))).toEqual([]);
    expect(config.defaultEditor).toBe('code');
    return route.fulfill({ json: { success: true, config } });
  });
  await panel.getByRole('button', { name: 'Save defaults' }).click();
  await expect(panel.getByText('App settings saved')).toBeVisible();
  await expect.poll(() => readAgain).toBe(true);
  await page.keyboard.press('Escape');
  await expect(settings).toBeFocused();
  for (const width of [1100, 420, 340]) {
    await page.setViewportSize({ width, height: 700 });
    if (width < 900) {
      const shortcuts = page.getByRole('navigation', { name: 'Workspace shortcuts' });
      await expect(shortcuts.getByRole('button', { name: 'Review' })).toBeInViewport();
      await expect(shortcuts.getByRole('link', { name: 'Pull requests' })).toBeInViewport();
    }
    await settings.click();
    await expect(panel.getByRole('link', { name: 'Skills' })).toHaveAttribute('href', '#/workspaces/alpha/skills');
    if (pictures) await page.screenshot({ path: pictures + '/settings-' + width + '.png', animations: 'disabled' });
    expect(await page.getByRole('banner').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.keyboard.press('Escape');
    await expect(settings).toBeFocused();
  }
  await settings.click();
  await panel.getByRole('link', { name: 'Task brief and rules' }).click();
  await expect(page.getByRole('button', { name: 'Edit brief' })).toBeInViewport();
});

test('nothing about phones shows, and nothing is asked about them, until config.json turns them on', async ({ page }) => {
  const asked: string[] = [];
  page.on('request', request => { if (request.url().includes('/api/phones')) asked.push(request.url()); });
  await page.goto('/');
  await page.getByRole('banner').getByRole('button', { name: 'Settings', exact: true }).click();
  const menu = page.getByRole('dialog', { name: 'Settings' });
  await expect(menu.getByRole('link', { name: 'Phones' })).toHaveCount(0);
  await menu.getByRole('link', { name: /all app settings/ }).click();
  await expect(page.getByRole('heading', { name: 'Global Settings' })).toBeVisible();
  await page.mouse.move(200, 200);
  await page.keyboard.press('Shift');
  await expect(page.locator('#phones')).toHaveCount(0);
  await expect(page.getByText('Let phones connect')).toHaveCount(0);
  expect(asked).toEqual([]);
});

test('the Settings menu leads straight to the phones, also a second time', async ({ page, configData }) => {
  await page.route('**/api/config', route => route.fulfill({ json: { ...configData, config: { ...configData.config, phonePreview: { on: true } } } }));
  await page.setViewportSize({ width: 1100, height: 500 });
  await page.goto('/');
  const phones = page.locator('#phones');
  for (let time = 0; time < 2; time++) {
    await page.getByRole('banner').getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('dialog', { name: 'Settings' }).getByRole('link', { name: 'Phones' }).click();
    await expect(page).toHaveURL(/#\/settings#phones$/);
    await expect(phones.getByRole('switch', { name: 'Let phones connect' })).toBeInViewport();
    await page.getByRole('heading', { name: 'Global Settings' }).scrollIntoViewIfNeeded();
  }
});

test('an app settings edit made while the menu saves is kept', async ({ page }) => {
  await page.route('**/api/editor-detect', route => route.fulfill({ json: [{ name: 'VS Code', command: 'code', detected: true }] }));
  await page.goto('/#/workspaces/alpha/overview');
  await page.getByRole('banner').getByRole('button', { name: 'Settings', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Settings', exact: true });
  await panel.getByRole('combobox', { name: 'Preferred Editor' }).click();
  await page.getByRole('option', { name: /VS Code/ }).click();
  let finish = () => {};
  const held = new Promise<void>(resolve => { finish = resolve; });
  await page.route('**/api/config', async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    const config = route.request().postDataJSON();
    await held;
    return route.fulfill({ json: { success: true, config } });
  });
  await panel.getByRole('button', { name: 'Save defaults' }).click();
  await panel.getByRole('link', { name: /all app settings/ }).click();
  const assistant = page.getByRole('combobox', { name: 'Default Assistant' });
  await assistant.click();
  await page.getByRole('option', { name: 'Cursor' }).click();
  finish();
  await expect(page.getByRole('combobox', { name: 'Preferred Editor' })).toContainText('VS Code');
  await expect(assistant).toContainText('Cursor');
});

test('reply to a live agent in another workspace without switching conversations', async ({ page }) => {
  const prompt = { workspaceId: 'beta', conversationId: 'beta-chat', requestId: 'storage', text: 'Where should reports go?',
    kind: 'question', by: 'Codex', answerable: true, at: Date.parse('2026-01-02T09:00:00Z') };
  let answered = false;
  await page.route('**/api/conversations/waiting?*', route => route.fulfill({ json: answered ? [] : [prompt] }));
  // Keep the stream open until the user finishes answering, like the app server.
  await page.addInitScript(prompt => {
    const originalFetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      // By its id, so the answer stays when that workspace shows another conversation meanwhile.
      if (input === '/api/workspace/beta/conversation?conversation=beta-chat' && !init?.method) {
        const snapshot = { id: prompt.conversationId, agent: 'codex', agentName: prompt.by, status: 'working',
          entries: [{ kind: 'question', requestId: prompt.requestId, message: prompt.text, status: 'waiting', answerable: true,
            fields: [{ key: 'location', kind: 'choice', required: true, choices: [{ value: 'local', label: 'On this device' }] }] }] };
        return Promise.resolve(new Response(new ReadableStream({
          start(controller) { controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(snapshot) + '\n\n')); },
        })));
      }
      return originalFetch(input, init);
    };
  }, prompt);
  await page.route('**/api/workspace/beta/conversation', route => {
    expect(route.request().postDataJSON()).toEqual({ action: 'answer', id: 'beta-chat', requestId: 'storage',
      decision: 'accept', content: { location: 'local' } });
    answered = true;
    return route.fulfill({ json: { success: true } });
  });
  await page.goto('/#/workspaces/alpha/chat');
  await page.getByRole('button', { name: /Waiting for you.*2 workspaces/ }).click();
  const panel = page.getByRole('dialog', { name: 'Waiting for you' });
  await panel.getByRole('button', { name: 'Review & reply' }).click();
  await panel.getByRole('button', { name: 'On this device' }).click();
  await expect(panel.getByText('1 workspace · Oldest first')).toBeVisible();
  expect(answered).toBe(true);
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/alpha\/chat$/);
});

test('the phone menu keeps waiting requests and settings in reach while browsing workspaces', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 760 });
  await page.goto('/#/workspaces/alpha/overview');
  await openWorkspaceMenu(page);
  const sheet = page.getByRole('dialog', { name: 'Workspace menu' });
  await sheet.getByRole('button', { name: /Waiting for you.*1 workspace/ }).click();
  const waiting = page.getByRole('dialog', { name: 'Waiting for you' });
  await expect(waiting.getByText('How long should a draft be kept?')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(waiting).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('dialog', { name: 'Settings', exact: true }).getByRole('link', { name: 'Skills' }).click();
  await expect(page).toHaveURL(/alpha\/skills$/);
  await expect(sheet).toHaveCount(0);
});
