import type { Request, Route } from '@playwright/test';
import { expect, test } from './fixtures';

const workspaces = [['reports', 'Reports export'], ['billing', 'Billing totals']].map(([id, name]) => ({
  id, branchName: id, name, mode: 'worktree', repos: ['/example/shared/app'], assistants: [],
  workspacePath: `/example/workspaces/${id}`, createdAt: '2026-10-01T00:00:00Z',
}));
test.use({
  viewport: { width: 1280, height: 800 },
  sidebarDocked: false,
  workspacesData: [workspaces, { option: true }],
});

// The chat of the workspace you left stays mounted but hidden, so it can be shown again at once. It must not hold on to
// what it was still reading: a browser keeps only six connections to one server, and the workspace now on screen needs them.
test('switching workspace cancels what the hidden chat was still reading, and keeps what the new one reads', async ({ page }) => {
  const reads = ['pull-requests', 'progress-facts', 'conversation/agents'];
  const waiting = new Set<Request>();
  const held: Route[] = [];
  const pending = (workspace: string) => [...waiting]
    .map((request) => new URL(request.url()).pathname.replace(`/api/workspace/${workspace}/`, ''))
    .filter((path) => reads.includes(path)).sort();
  page.on('requestfailed', (request) => waiting.delete(request));
  await page.routeWebSocket('**/ws/terminal', (socket) => socket.close());
  await page.addInitScript(() => {
    localStorage.setItem('contextspace_chat_layout_v1', JSON.stringify({ hidden: false, percent: 45 }));
  });
  await page.route('**/api/workspace/*/conversation', (route) => {
    const id = new URL(route.request().url()).pathname.split('/')[3];
    return route.fulfill({ contentType: 'text/event-stream', body: `data: ${JSON.stringify({
      id: `conversation-${id}`, agent: 'claude', agentName: 'Claude', status: 'ready',
      entries: [], commands: null, model: null, memoryTokens: null,
    })}\n\n` });
  });
  for (const read of reads) {
    await page.route(`**/api/workspace/*/${read}`, (route) => { waiting.add(route.request()); held.push(route); });
  }

  await page.goto('/#/workspaces/reports/board');
  await expect(page.getByRole('heading', { name: 'Reports export', level: 1 })).toBeVisible();
  await expect.poll(() => pending('reports')).toEqual([...reads].sort());

  await page.evaluate(() => { location.hash = '#/workspaces/billing/board'; });
  await expect(page.getByRole('heading', { name: 'Billing totals', level: 1 })).toBeVisible();
  await expect.poll(() => pending('billing')).toEqual([...reads].sort());
  await expect.poll(() => pending('reports')).toEqual([]);
  expect(pending('billing')).toEqual([...reads].sort());

  // Going back reads them again: what was cancelled is not lost.
  await page.evaluate(() => { location.hash = '#/workspaces/reports/board'; });
  await expect(page.getByRole('heading', { name: 'Reports export', level: 1 })).toBeVisible();
  await expect.poll(() => pending('reports')).toEqual([...reads].sort());
  await expect.poll(() => pending('billing')).toEqual([]);

  await page.unrouteAll({ behavior: 'ignoreErrors' });
  for (const route of held) await route.abort().catch(() => {});
});
