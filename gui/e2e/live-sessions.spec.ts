import { allWork, closeAllWork, openAllWork } from './workspaceMenu';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';

/**
 * Where each CLI is running, without opening any workspace: a sort can group those workspaces first and the sidebar marks
 * each with what runs there and what it is doing, and a question from any of them shows where you already look.
 */
const workspace = (id: string, name: string, createdAt: string) => ({
  id, branchName: id, name, description: `${id} workspace`, repos: [], assistants: [], workspacePath: `/tmp/${id}`, createdAt,
});

test.use({
  workspacesData: [[
    // With no visits, creation date decides the default order: epsilon, delta, gamma, beta, alpha.
    workspace('alpha', 'Faster search', '2026-09-20T00:00:00Z'),
    workspace('beta', 'Importer', '2026-09-21T00:00:00Z'),
    workspace('gamma', 'Release notes', '2026-09-22T00:00:00Z'),
    workspace('delta', 'Login bug', '2026-09-23T00:00:00Z'),
    workspace('epsilon', 'Docs', '2026-09-24T00:00:00Z'),
  ], { option: true }],
  viewport: { width: 1440, height: 900 },
});

const CHAT_KEY = 'contextspace_floating_chat_state_v1';

type Running = { workspace: string; target: string; attached: boolean; outputAgoMs?: number; stopsInMs?: number };
/** alpha works in front, beta sits at its prompt, gamma's chat was closed and it is about to stop. */
const RUNNING: Running[] = [
  { workspace: 'alpha', target: 'claude', attached: true, outputAgoMs: 1000 },
  { workspace: 'beta', target: 'codex', attached: true, outputAgoMs: 60_000 },
  { workspace: 'gamma', target: 'shell', attached: false, stopsInMs: 4 * 60_000 - 5000 },
];

async function mockRunning(page: Page, { running = RUNNING, questions = [] as { workspaceId: string; message: string }[], fail = false } = {}) {
  await page.route('**/api/terminals/running', (route) => {
    if (fail) return route.fulfill({ status: 500, json: { error: 'down' } });
    const now = Date.now();
    return route.fulfill({ json: { sessions: running.map((entry, index) => ({
      id: `t${index}`, workspace: entry.workspace, target: entry.target, label: entry.target, cwd: `/tmp/${entry.workspace}`, state: 'running',
      startedAt: new Date(now - 600_000).toISOString(), attached: entry.attached,
      lastOutputAt: entry.outputAgoMs === undefined ? undefined : new Date(now - entry.outputAgoMs).toISOString(),
      stopsAt: entry.stopsInMs === undefined ? undefined : new Date(now + entry.stopsInMs).toISOString(),
    })) } });
  });
  await page.route('**/api/attention?*', (route) => {
    const wanted = new URL(route.request().url()).searchParams.get('workspaces')?.split(',') ?? [];
    return route.fulfill({ json: { requests: questions.filter((question) => wanted.includes(question.workspaceId)).map((question, index) => ({
      id: `q${index}`, timestamp: '2026-10-04T10:00:00.000Z', harness: 'codex', ...question,
    })) } });
  });
}

test.beforeEach(async ({ page }) => {
  await page.routeWebSocket('**/ws/terminal', () => undefined);
  await page.addInitScript((key) => {
    try {
      if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ openTabs: ['alpha', 'beta'], activeTab: 'alpha', modes: {} }));
    } catch { /* Storage can be unavailable. */ }
  }, CHAT_KEY);
  await page.route('**/api/terminals/*/status', (route) => route.fulfill({ json: { available: true, sessions: [], targets: [{ id: 'shell', name: 'Shell', available: true, reason: null }] } }));
  await page.route('**/api/workspace/*/sessions', (route) => route.fulfill({ json: { sessions: [] } }));
});

const sidebar = allWork;
/** An open chat is a session in the sidebar, above the list of workspaces, in the order it was opened. */
const session = (page: Page, branch: string) => sidebar(page).locator(`[data-sidebar-session="${branch}"]`);
/** The list of workspaces on its own: open chats are listed above it, so a test of its order opens none. */
const noOpenChats = (page: Page) => page.addInitScript((key) => localStorage.setItem(key, JSON.stringify({ openTabs: [], activeTab: null, modes: {} })), CHAT_KEY);
const rowLink = (page: Page, name: string) => sidebar(page).locator('[data-sidebar-workspaces]').getByRole('link', { name: new RegExp(`^${name}`) });
/** The row around a workspace link, where its marker sits. */
const rowOf = (page: Page, name: string) => rowLink(page, name).locator('xpath=..');
const order = (page: Page) => sidebar(page).locator('[data-sidebar-workspace]').evaluateAll((links) => links.map((link) => link.getAttribute('data-sidebar-workspace')));
async function sortNewest(page: Page) {
  await sidebar(page).getByRole('button', { name: 'Sort workspaces' }).click();
  await page.getByRole('menuitem', { name: 'Newest', exact: true }).click();
}

test.describe('the sidebar says where each CLI runs', () => {
  test('keeps the chosen order and marks running sessions', async ({ page }) => {
    await noOpenChats(page);
    await mockRunning(page);
    await page.goto('/#/guide');
    await openAllWork(page);
    await expect(rowOf(page, 'Faster search').locator('.live-dot')).toHaveAttribute('data-state', 'working');
    await openAllWork(page);
    await expect.poll(() => order(page)).toEqual(['epsilon', 'delta', 'gamma', 'beta', 'alpha']);
    await sortNewest(page);
    await openAllWork(page);
    await expect.poll(() => order(page)).toEqual(['epsilon', 'delta', 'gamma', 'beta', 'alpha']);
    await openAllWork(page);
    await expect(rowLink(page, 'Faster search')).toContainText('Claude working');
    await openAllWork(page);
    await expect(rowLink(page, 'Importer')).toContainText('Chat open');
    await openAllWork(page);
    await expect(rowOf(page, 'Login bug').locator('.live-dot')).toHaveCount(0);
  });

  test('keeps the list as it was when nothing runs', async ({ page }) => {
    await noOpenChats(page);
    await mockRunning(page, { running: RUNNING.filter(entry => entry.target === 'shell') });
    await page.goto('/#/guide');
    await openAllWork(page);
    await expect.poll(() => order(page)).toEqual(['epsilon', 'delta', 'gamma', 'beta', 'alpha']);
    await expect(sidebar(page).locator('.live-dot')).toHaveCount(0);
  });

  test('keeps working, with no markers, when the running CLIs cannot be read', async ({ page }) => {
    await noOpenChats(page);
    await mockRunning(page, { fail: true });
    await page.goto('/#/guide');
    await openAllWork(page);
    await expect.poll(() => order(page)).toEqual(['epsilon', 'delta', 'gamma', 'beta', 'alpha']);
    await expect(sidebar(page).locator('.live-dot')).toHaveCount(0);
    await expect(sidebar(page).getByText('Running now', { exact: true })).toHaveCount(0);
  });

  test('marks an open chat on its own row, and does not list it again below', async ({ page }) => {
    await mockRunning(page);
    await page.goto('/#/workspaces/alpha/chat');
    await openAllWork(page);
    await expect(session(page, 'alpha').locator('.live-dot')).toHaveAttribute('data-state', 'working');
    await openAllWork(page);
    await expect(session(page, 'beta').locator('.live-dot')).toHaveAttribute('data-state', 'idle');
    // The open chats keep the order they were opened in; the list below holds the rest, running ones first.
    await expect.poll(() => sidebar(page).locator('[data-sidebar-session]').evaluateAll((links) => links.map((link) => link.getAttribute('data-sidebar-session')))).toEqual(['alpha', 'beta']);
    await expect(sidebar(page).locator('[data-sidebar-workspace="alpha"], [data-sidebar-workspace="beta"]')).toHaveCount(2);
    await expect(sidebar(page).locator('[data-sidebar-workspace="gamma"]')).toHaveCount(1);
    await sortNewest(page);
    await openAllWork(page);
    await expect.poll(() => order(page)).toEqual(['alpha', 'beta', 'epsilon', 'delta', 'gamma']);
  });
});

test.describe('when an AI waits for an answer', () => {
  test('its sidebar row says so with the question, until it is answered', async ({ page }) => {
    const questions = [{ workspaceId: 'beta', message: 'Which file format?\nCSV or JSON' }];
    await mockRunning(page, { questions });
    await page.goto('/#/guide');
    await openAllWork(page);
    const importer = rowLink(page, 'Importer');
    await expect(importer.getByText('Waiting for you: Which file format?', { exact: true }))
      .toHaveAttribute('title', 'Waiting for you: Which file format?\nCSV or JSON');
    await expect(importer).not.toContainText('CSV or JSON');
    await openAllWork(page);
    await expect(rowOf(page, 'Importer').locator('.live-dot')).toHaveAttribute('data-state', 'waiting');
    // Answered: the server lists it no more.
    questions.length = 0;
    await expect(importer).not.toContainText('Waiting for you', { timeout: 12_000 });
    await openAllWork(page);
    await expect(rowOf(page, 'Importer').locator('.live-dot')).toHaveAttribute('data-state', 'idle');
  });

  test('a question from a CLI whose chat is closed still reaches the sidebar, and one click opens that chat', async ({ page }) => {
    await mockRunning(page, { questions: [{ workspaceId: 'gamma', message: 'Publish the notes now?' }] });
    await page.goto('/#/guide');
    await openAllWork(page);
    await expect(rowLink(page, 'Release notes')).toContainText('Waiting for you: Publish the notes now?');
    await closeAllWork(page);
    await page.getByRole('article', { name: /Alert: Release notes is waiting for you/ }).getByRole('button', { name: 'Open chat' }).click();
    await expect(page).toHaveURL(/#\/workspaces\/gamma\/chat$/);
    await openAllWork(page);
    await expect(session(page, 'gamma')).toHaveAttribute('aria-current', 'page');
  });

  test('a workspace row naming a question still opens the remembered Board', async ({ page }) => {
    await noOpenChats(page);
    await mockRunning(page, { questions: [{ workspaceId: 'gamma', message: 'Publish the notes now?' }] });
    await page.goto('/#/workspaces/gamma/board');
    await openAllWork(page);
    const releaseNotes = rowLink(page, 'Release notes');
    await expect(releaseNotes).toContainText('Waiting for you: Publish the notes now?');
    await page.goto('/#/guide');
    await openAllWork(page);
    await expect(releaseNotes).toContainText('Waiting for you');
    await releaseNotes.click();
    await expect(page).toHaveURL(/#\/workspaces\/gamma\/board$/);
  });

  test('Resume chat on a waiting workspace opens Chat instead of the remembered Board', async ({ page }) => {
    await noOpenChats(page);
    await mockRunning(page, { questions: [{ workspaceId: 'gamma', message: 'Publish the notes now?' }] });
    await page.goto('/#/workspaces/gamma/board');
    await openAllWork(page);
    const releaseNotes = sidebar(page).getByRole('region', { name: 'Workspace list' }).getByRole('link', { name: /Release notes/ });
    await expect(releaseNotes).toContainText('Waiting for you: Publish the notes now?');
    await page.goto('/#/guide');
    await openAllWork(page);
    await expect(releaseNotes).toContainText('Waiting for you: Publish the notes now?');
    await sidebar(page).getByRole('button', { name: 'Resume chat for Release notes' }).press('Enter');
    await expect(page).toHaveURL(/#\/workspaces\/gamma\/chat$/);
    await openAllWork(page);
    await expect(session(page, 'gamma')).toHaveAttribute('aria-current', 'page');
  });

  test('a question from a workspace with no open chat and nothing running is not shown', async ({ page }) => {
    let asked = '';
    await mockRunning(page, { questions: [{ workspaceId: 'delta', message: 'Old question?' }] });
    page.on('request', (request) => { if (request.url().includes('/api/attention')) asked = decodeURIComponent(request.url()); });
    await page.goto('/#/guide');
    await expect.poll(() => asked).toContain('gamma');
    expect(asked).not.toContain('delta');
    await openAllWork(page);
    await expect(rowLink(page, 'Login bug')).not.toContainText('Old question?');
  });
});
