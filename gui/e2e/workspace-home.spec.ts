import type { Page } from '@playwright/test';
import { test, expect, chooseTerminal } from './fixtures';
import { checkpoint, planFile, step } from './planData';

import { boardAlone, closeDestination } from './workspaceMenu';
/**
 * A workspace opens on its plan, with the sessions one click away: start a tool on a ready item from its row, see what
 * runs now as tabs, and continue a saved conversation in the chat, which is the one place sessions start.
 * Old links to the chat and the sessions still open them.
 */
const workspace = { id: 'feature-x', branchName: 'feature-x', name: 'Reports CSV export', description: 'Add CSV export to reports', repos: [], assistants: [], workspacePath: '/tmp/feature-x', createdAt: '2026-09-20T00:00:00Z' };
test.use({ workspacesData: [[workspace], { option: true }], viewport: { width: 1440, height: 950 } });

const SHOTS = process.env.HOME_SHOTS_DIR;
const SAVED = '123e4567-e89b-42d3-a456-426614174000';
type Terminal = { id: string; workspace: string; target: string; label: string; cwd: string; state: 'running' | 'exited'; startedAt: string; lastOutputAt?: string };
const terminal = (id: string, target: string): Terminal => ({ id, workspace: 'feature-x', target, label: target, cwd: '/tmp/feature-x', state: 'running', startedAt: '2026-10-10T10:00:00.000Z' });
const TARGETS = ['claude', 'codex', 'antigravity', 'pi', 'copilot', 'shell'].map((id) => ({ id, name: id, available: true, reason: null }));


async function mockServer(page: Page, { running = [] as Terminal[], saved = false, startedBy = undefined as string | undefined } = {}) {
  const server = { terminals: [...running], created: [] as Array<Record<string, unknown>>, attached: [] as string[] };
  await page.route('**/api/workspace/feature-x/plan', (route) => route.fulfill({ json: planFile({ checkpoints: [
    checkpoint('Database query for report rows', { done: true }),
    checkpoint('CSV export endpoint', { steps: [step('Write the CSV writer', Boolean(startedBy))] }),
    checkpoint('Export button in the UI'),
  ] }) }));
  await page.route('**/api/terminals/feature-x/status', (route) => route.fulfill({ json: { available: true, sessions: server.terminals, targets: TARGETS } }));
  await page.route('**/api/terminals/running', (route) => route.fulfill({ json: { sessions: server.terminals.map((entry) => ({ ...entry, attached: false, lastOutputAt: new Date().toISOString() })) } }));
  await page.route('**/api/terminals/feature-x/create', async (route) => {
    const body = route.request().postDataJSON() as { target: string };
    server.created.push(body);
    const created = terminal(`t-${body.target}-${server.created.length}`, body.target);
    server.terminals.push(created);
    await route.fulfill({ json: { terminal: created } });
  });
  await page.route('**/api/workspace/feature-x/sessions*', (route) => route.fulfill({ json: { sessions: saved && route.request().url().includes('claude') ? [{
    id: SAVED, assistant: 'claude', title: 'Plan the CSV export', createdAt: '2026-10-06T10:00:00.000Z', updatedAt: '2026-10-06T11:00:00.000Z',
    messageCount: 12, workspacePath: '/tmp/feature-x', recordedCwd: '/tmp/feature-x',
  }] : [] } }));
  await page.routeWebSocket('**/ws/terminal', (socket) => {
    socket.onMessage((message) => {
      const parsed = JSON.parse(String(message));
      if (parsed.type !== 'attach') return;
      server.attached.push(parsed.id);
      socket.send(JSON.stringify({ type: 'ready', terminal: server.terminals.find((entry) => entry.id === parsed.id), truncated: false }));
      socket.send(JSON.stringify({ type: 'replayed' }));
    });
  });
  return server;
}


test('opens on the Board, with sessions started from the terminal', async ({ page }) => {
  await mockServer(page, { saved: true });
  await page.goto('/#/workspaces/feature-x');
  await expect(page.getByRole('region', { name: 'Board', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Start a session' })).toHaveCount(0);
  await expect(closeDestination(page)).toBeVisible();
  await expect(page.getByRole('region', { name: 'Board', exact: true }).getByRole('button', { name: /New session/ })).toHaveCount(0);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/home-no-session.png` });
});

test('shows the running sessions beside the plan, named after their tool, and brings one on screen', async ({ page }) => {
  const server = await mockServer(page, { running: [terminal('t-claude', 'claude')], startedBy: 'claude' });
  await page.goto('/#/workspaces/feature-x');
  // The chat is one press away: the Board's Close
  const session = closeDestination(page);
  await expect(session).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/home-running.png` });
  await session.click();
  await expect(page).toHaveURL(/#\/workspaces\/feature-x\/chat$/);
  await chooseTerminal(page);
  await expect(page.getByRole('tab', { name: /^Claude Code, / })).toBeVisible();
  await expect.poll(() => server.attached).toContain('t-claude');
  expect(server.created).toEqual([]);
});

test('continues a saved conversation from the chat, where sessions start', async ({ page }) => {
  const server = await mockServer(page, { saved: true });
  await page.goto('/#/workspaces/feature-x/chat');
  await chooseTerminal(page);
  const chat = page.getByRole('region', { name: 'CLI Chat', exact: true });
  const saved = chat.getByRole('region', { name: 'Continue a conversation' }).getByTestId('resume-session-row').filter({ hasText: 'Plan the CSV export' });
  await saved.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect.poll(() => server.created).toEqual([expect.objectContaining({ target: 'claude', sessionId: SAVED })]);
  expect(server.created[0]).not.toHaveProperty('prompt');
});

test('Board is reached from the view mode control, and old chat and session links still open', async ({ page }) => {
  await mockServer(page, { running: [terminal('t-claude', 'claude')] });
  await page.goto('/#/workspaces/feature-x/chat');
  await expect(page.getByRole('region', { name: 'Conversation', exact: true })).toBeVisible();
  await boardAlone(page);
  await expect(page).toHaveURL(/#\/workspaces\/feature-x\/board$/);
  await expect(page.getByRole('region', { name: 'Board', exact: true })).toBeVisible();
  await page.goto('/#/workspaces/feature-x/sessions');
  await expect(page.getByRole('heading', { name: 'AI Sessions & History' })).toBeVisible();
});
