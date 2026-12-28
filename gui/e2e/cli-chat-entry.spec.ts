import { allWork, closeAllWork, openAllWork } from './workspaceMenu';
import type { Page } from '@playwright/test';
import { test, expect, chooseTerminal } from './fixtures';
import { planFile } from './planData';

const alpha = { id: 'alpha', branchName: 'alpha', description: 'Alpha workspace', repos: [], assistants: [], workspacePath: '/tmp/alpha', createdAt: '2026-09-24T00:00:00Z' };
const beta = { id: 'beta', branchName: 'beta', description: 'Beta workspace', repos: [], assistants: [], workspacePath: '/tmp/beta', createdAt: '2026-09-24T00:00:00Z' };

test.use({ workspacesData: [[alpha, beta], { option: true }], viewport: { width: 1365, height: 900 } });

/** An open chat is a session in the sidebar; the one on screen is the current page. */
const session = (page: Page, branch: string) => allWork(page).locator(`[data-sidebar-session="${branch}"]`);

test.beforeEach(async ({ page }) => {
  await page.routeWebSocket('**/ws/**', () => {});
  await page.route('**/api/terminals/bootstrap', route => route.fulfill({ json: { token: 'test-token', expiresAt: Date.now() + 300_000 } }));
  await page.route('**/api/terminals/*/status', route => route.fulfill({ json: { available: true, sessions: [], targets: [] } }));
  await page.route('**/api/workspace/*/sessions', route => route.fulfill({ json: { sessions: [] } }));
  await page.route('**/api/workspace/*/plan', route => route.fulfill({ json: planFile() }));
});

test('workspace actions and Resume chat open the conversation without starting a terminal', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('contextspace_floating_chat_state_v1', JSON.stringify({ modes: { alpha: 'chat' } }));
    localStorage.setItem('ctxspace_workspace_places_v1', JSON.stringify([{ route: '/workspaces/alpha/chat', openedAt: Date.now() }]));
  });
  const launches: string[] = [];
  page.on('request', request => {
    if (/\/api\/terminals\/[^/]+\/create$/.test(request.url())) launches.push(request.url());
  });

  await page.goto('/#/overview');
  await page.getByRole('region', { name: 'Workspaces', exact: true })
    .getByRole('link', { name: /^alpha,/ }).click();

  const chat = page.getByRole('region', { name: 'Conversation', exact: true });
  await expect(chat).toBeVisible();
  await openAllWork(page);
  await expect(session(page, 'alpha')).toHaveAttribute('aria-current', 'page');
  await closeAllWork(page);
  await expect(chat.getByRole('button', { name: 'Chat', exact: true })).toHaveCount(0);

  // Leaving the chat hides it. Its sessions keep running, and the sidebar brings it back.
  await page.goto('/#/overview');
  await expect(chat).toBeHidden();

  await openAllWork(page);
  await allWork(page).getByRole('button', { name: 'Resume chat for beta' }).press('Enter');
  await openAllWork(page);
  await expect(session(page, 'beta')).toHaveAttribute('aria-current', 'page');
  await closeAllWork(page);
  await expect(chat.getByRole('button', { name: 'Chat', exact: true })).toHaveCount(0);
  await expect(chat).toBeVisible();
  await expect(page.locator('.xterm')).toHaveCount(0);
  await chooseTerminal(page);
  await expect(launches).toEqual([]);
});

async function keepChatOpen(page: Page) {
  // A chat stream that stays open until the test closes it; after that the app cannot connect until it may again.
  await page.addInitScript(() => {
    const real = window.fetch.bind(window);
    const chat = { away: false, close: () => {} };
    Object.assign(window, { testChat: chat });
    window.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      if ((init?.method ?? 'GET') !== 'GET' || url.pathname !== '/api/workspace/alpha/conversation') return real(input, init);
      if (chat.away) throw new TypeError('Failed to fetch');
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: null\n\n'));
          chat.close = () => { chat.away = true; controller.close(); };
        },
      }), { headers: { 'content-type': 'text/event-stream' } });
    };
  });
}

test('a new chat puts the remembered agent and its saved choices first', async ({ page }, testInfo) => {
  await keepChatOpen(page);
  await page.route('**/api/workspace/alpha/conversation/agents', route => route.fulfill({ json: [
    { id: 'claude', name: 'Claude', installed: true },
    {
      id: 'codex', name: 'Codex', installed: true, suggested: 'last',
      preferred: { model: 'fast', effort: 'high' },
      model: { current: 'base', options: [{ value: 'fast', label: 'Swift' }] },
      effort: { current: 'low', options: [{ value: 'high', label: 'High' }] },
    },
  ] }));
  await page.goto('/#/workspaces/alpha/chat');
  const agents = page.getByRole('group', { name: 'Agent', exact: true });
  const first = agents.getByRole('button').first();
  await expect(first).toHaveAccessibleName('Start Codex conversation');
  await expect(first).toContainText('Last used · Swift · High');
  await expect(agents.getByRole('button', { name: 'Start Claude conversation' })).toBeEnabled();
  await page.screenshot({ path: testInfo.outputPath('remembered-agent.png') });
});

test('creation from chat opens the new workspace conversation', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('contextspace_floating_chat_state_v1', JSON.stringify({ modes: { beta: 'chat' } }));
  });
  await page.route('**/api/workspace/create-stream/create-beta', route => route.fulfill({
    status: 200,
    contentType: 'text/event-stream',
    body: `event: progress\ndata: ${JSON.stringify({ status: 'completed', steps: [], workspacePath: beta.workspacePath, feature: beta })}\n\n`,
  }));

  // With every session closed the chat offers the workspaces to choose from.
  await page.goto('/#/workspaces/alpha/chat');
  const picker = page.getByRole('region', { name: 'Workspace chat' });
  await openAllWork(page);
  await session(page, 'alpha').focus();
  await page.keyboard.press('Delete');
  await closeAllWork(page);
  await expect(picker.getByRole('heading', { name: 'Choose a workspace for chat' })).toBeVisible();
  await picker.getByRole('button', { name: 'Create workspace for chat' }).click();
  await expect(page).toHaveURL(/#\/new\?from=chat$/);

  await page.goto('/#/new?from=chat&job=create-beta');
  // The new workspace opens on its chat.
  await expect(page).toHaveURL(/#\/workspaces\/beta(\/chat)?$/);
  const chat = page.getByRole('region', { name: 'Conversation', exact: true });
  await expect(chat).toBeVisible();
  await openAllWork(page);
  await expect(session(page, 'beta')).toHaveAttribute('aria-current', 'page');
  await closeAllWork(page);
  // It waits on the start screen: nothing is started for the developer.
  await expect(chat.getByRole('button', { name: 'Start Claude conversation' })).toBeVisible();
  await expect(chat.getByTestId('terminal-state')).toHaveCount(0);
});

test('a short loss of the connection leaves the keyboard on the agent about to be started', async ({ page }) => {
  await keepChatOpen(page);
  const starts: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/conversation')) starts.push(request.url());
  });
  const testChat = (step: 'close' | 'back') => page.evaluate((next) => {
    const { testChat: chat } = window as unknown as { testChat: { away: boolean; close: () => void } };
    if (next === 'close') chat.close(); else chat.away = false;
  }, step);

  await page.goto('/#/workspaces/alpha/chat');
  const start = page.getByRole('button', { name: 'Start Claude conversation' });
  await expect(start).toBeEnabled();
  await start.focus();
  await testChat('close');
  await expect(start).toBeDisabled();
  await expect(start).toBeFocused();
  // Nothing starts while the app is away
  await page.keyboard.press('Enter');
  expect(starts).toEqual([]);

  await testChat('back');
  await expect(start).toBeEnabled({ timeout: 15_000 });
  await expect(start).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(() => starts.length).toBe(1);
});
