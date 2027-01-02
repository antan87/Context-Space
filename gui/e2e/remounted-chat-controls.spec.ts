import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';

const alpha = {
  id: 'alpha', branchName: 'alpha', name: 'Alpha', description: 'Alpha', repos: [], assistants: [],
  workspacePath: '/ws/alpha', createdAt: '2026-09-24T00:00:00Z',
};
const beta = { ...alpha, id: 'beta', branchName: 'beta', name: 'Beta', workspacePath: '/ws/beta' };
const gamma = { ...alpha, id: 'gamma', branchName: 'gamma', name: 'Gamma', workspacePath: '/ws/gamma' };

test.use({ workspacesData: [[alpha, beta, gamma], { option: true }] });

type ChatStatus = 'ready' | 'working' | 'ended';

declare global {
  interface Window { __chatPosts?: string[] }
}

const model = {
  current: 'sonnet',
  options: [
    { value: 'sonnet', label: 'Sonnet' },
    { value: 'opus', label: 'Opus' },
  ],
};
const effort = {
  current: 'high',
  options: [
    { value: 'high', label: 'High' },
    { value: 'low', label: 'Low' },
  ],
};
const mode = {
  current: 'default',
  options: [
    { value: 'default', label: 'Asks first' },
    { value: 'acceptEdits', label: 'Can edit' },
  ],
};

function makeChat(workspace: string, status: ChatStatus) {
  const ended = status === 'ended';
  const working = status === 'working';
  const entries = ended
    ? [{ kind: 'user', text: `${workspace} hello` }]
    : [
        { kind: 'user', text: `${workspace} question` },
        { kind: 'agent', text: `${workspace} answer` },
      ];
  return {
    id: `room-${workspace}`,
    agent: 'claude',
    agentName: 'Claude',
    status,
    ...(working ? { turnId: 'turn-1' } : {}),
    entries,
    commands: null,
    model: ended ? null : model,
    effort: ended ? null : effort,
    mode: ended ? null : mode,
    modeName: null,
    memoryTokens: null,
    room: {
      participants: [{
        id: 'p1',
        alias: 'Claude',
        agent: 'claude',
        agentName: 'Claude',
        status,
        role: 'ordinary',
        contextScope: 'all',
        model: ended ? null : model,
        effort: ended ? null : effort,
        mode: ended ? null : mode,
        modeName: null,
        ...(working ? { turnId: 'turn-1' } : {}),
        memoryTokens: null,
        commands: null,
      }],
      leftParticipants: [],
      focusedParticipantId: 'p1',
      agentTalkMode: 'auto',
      turnMode: 'turns',
      activeExchange: null,
      pendingHops: [],
      entryMeta: entries.map((entry, index) => ({
        entryId: `e-${index}`,
        authorLabel: entry.kind === 'user' ? 'You' : 'Claude',
        createdAt: index + 1,
      })),
    },
  };
}

async function mockConversations(page: Page, alphaStatus: ChatStatus, { closeStream = false } = {}) {
  await page.addInitScript(({ alphaChat, betaChat, gammaChat, closeStream }) => {
    window.__chatPosts = [];
    const opened = new Set<string>();
    const chats: Record<string, unknown> = { alpha: alphaChat, beta: betaChat, gamma: gammaChat };
    const originalFetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const path = new URL(url, location.href).pathname;
      const method = (init?.method ?? 'GET').toUpperCase();
      const match = /^\/api\/workspace\/(alpha|beta|gamma)\/conversation(\/agents)?$/.exec(path);
      if (!match) return originalFetch(input, init);
      if (method === 'POST') {
        window.__chatPosts!.push(path);
        return Response.json({ ok: true });
      }
      if (method !== 'GET') return originalFetch(input, init);
      if (match[2] === '/agents') return Response.json([{ id: 'claude', name: 'Claude', installed: true }]);
      const workspace = match[1]!;
      // Delay the second open of alpha so the connecting state after remount is observable.
      if (workspace === 'alpha' && opened.has(path)) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
      opened.add(path);
      const payload = `data: ${JSON.stringify(chats[workspace])}\n\n`;
      return new Response(new ReadableStream({
        start: (controller) => {
          controller.enqueue(new TextEncoder().encode(payload));
          if (closeStream && workspace === 'alpha') controller.close();
        },
      }), { headers: { 'Content-Type': 'text/event-stream' } });
    };
  }, {
    alphaChat: makeChat('alpha', alphaStatus),
    betaChat: makeChat('beta', 'ready'),
    gammaChat: makeChat('gamma', 'ready'),
    closeStream,
  });
}

const paneOf = (page: Page, workspace: string) => page.locator(`[data-workspace-pane="${workspace}"]`);

async function visitAndDropAlpha(page: Page, afterAlphaReady?: () => Promise<void>) {
  await page.goto('/#/workspaces/alpha/chat');
  await expect(paneOf(page, 'alpha')).toBeVisible();
  if (afterAlphaReady) await afterAlphaReady();
  await page.goto('/#/workspaces/beta/chat');
  await expect(paneOf(page, 'beta').getByRole('button', { name: 'Add an agent' })).toBeVisible();
  await page.goto('/#/workspaces/gamma/chat');
  await expect(paneOf(page, 'gamma').getByRole('button', { name: 'Add an agent' })).toBeVisible();
  await expect(paneOf(page, 'alpha')).toHaveCount(0);
}

test('keeps ready remounted chat controls at full opacity while disabled during reconnect', async ({ page }) => {
  await mockConversations(page, 'ready');
  const alphaPane = paneOf(page, 'alpha');
  await visitAndDropAlpha(page, async () => {
    await expect(alphaPane.getByRole('combobox', { name: 'Model', exact: true })).toBeVisible();
    await expect(alphaPane.getByRole('button', { name: 'Add an agent' })).toBeVisible();
    await alphaPane.getByRole('textbox', { name: 'Message' }).fill('Follow-up');
    await expect(alphaPane.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
  });

  await page.evaluate(() => { location.hash = '#/workspaces/alpha/chat'; });

  const controls = [
    alphaPane.getByRole('button', { name: 'Attach files' }),
    alphaPane.getByRole('button', { name: 'Add an agent' }),
    alphaPane.getByRole('combobox', { name: 'Model', exact: true }),
    alphaPane.getByRole('combobox', { name: 'Effort for Claude' }),
    alphaPane.getByRole('combobox', { name: 'What Claude may do without asking' }),
    alphaPane.getByRole('button', { name: 'Send', exact: true }),
  ];

  // Still inside the connecting window, before the second stream answers.
  await expect(controls[0]!).toBeVisible();
  for (const control of controls) {
    await expect(control).toBeDisabled();
    await expect(control).toHaveCSS('pointer-events', 'none');
    await expect(control).toHaveCSS('opacity', '1');
  }
  expect(await page.evaluate(() => window.__chatPosts ?? [])).toEqual([]);

  for (const control of controls) {
    await expect(control).toBeEnabled();
  }
});

test('keeps only actionable working chat controls at full opacity during reconnect', async ({ page }) => {
  await mockConversations(page, 'working');
  const alphaPane = paneOf(page, 'alpha');
  await visitAndDropAlpha(page, async () => {
    await expect(alphaPane.getByRole('button', { name: 'Stop', exact: true })).toBeEnabled();
    await expect(alphaPane.getByRole('combobox', { name: 'What Claude may do without asking' })).toBeEnabled();
  });

  await page.evaluate(() => { location.hash = '#/workspaces/alpha/chat'; });

  const stop = alphaPane.getByRole('button', { name: 'Stop', exact: true });
  const modeSelect = alphaPane.getByRole('combobox', { name: 'What Claude may do without asking' });
  const modelSelect = alphaPane.getByRole('combobox', { name: 'Model', exact: true });
  const effortSelect = alphaPane.getByRole('combobox', { name: 'Effort for Claude' });
  const queue = alphaPane.getByRole('button', { name: 'Queue', exact: true });

  await expect(stop).toBeVisible();
  await expect(stop).toBeDisabled();
  await expect(stop).toHaveCSS('opacity', '1');
  await expect(modeSelect).toBeDisabled();
  await expect(modeSelect).toHaveCSS('opacity', '1');
  await expect(modelSelect).toBeDisabled();
  await expect(modelSelect).toHaveCSS('opacity', '0.64');
  await expect(effortSelect).toBeDisabled();
  await expect(effortSelect).toHaveCSS('opacity', '0.64');
  await expect(queue).toBeDisabled();
  await expect(queue).toHaveCSS('opacity', '0.4');

  await expect(stop).toBeEnabled();
  await expect(modeSelect).toBeEnabled();
  await expect(modelSelect).toBeDisabled();
  await expect(modelSelect).toHaveCSS('opacity', '0.64');
  await expect(effortSelect).toBeDisabled();
  await expect(effortSelect).toHaveCSS('opacity', '0.64');
  await expect(queue).toBeDisabled();
  await expect(queue).toHaveCSS('opacity', '0.4');
});

test('keeps ended chat action buttons at full opacity while disabled during reconnect', async ({ page }) => {
  await mockConversations(page, 'ended');
  const alphaPane = paneOf(page, 'alpha');
  await visitAndDropAlpha(page, async () => {
    await expect(alphaPane.getByRole('button', { name: 'Continue with Claude' })).toBeEnabled();
    await expect(alphaPane.getByRole('button', { name: 'New conversation' })).toBeEnabled();
  });

  await page.evaluate(() => { location.hash = '#/workspaces/alpha/chat'; });

  const continueBtn = alphaPane.getByRole('button', { name: 'Continue with Claude' });
  const newBtn = alphaPane.getByRole('button', { name: 'New conversation' });

  await expect(continueBtn).toBeVisible();
  for (const button of [continueBtn, newBtn]) {
    await expect(button).toBeDisabled();
    await expect(button).toHaveCSS('pointer-events', 'none');
    await expect(button).toHaveCSS('opacity', '1');
  }

  await expect(continueBtn).toBeEnabled();
  await expect(newBtn).toBeEnabled();
});

test('keeps controls dimmed when the conversation is offline', async ({ page }) => {
  await mockConversations(page, 'ready', { closeStream: true });
  const alphaPane = paneOf(page, 'alpha');
  await page.goto('/#/workspaces/alpha/chat');
  await expect(alphaPane.getByText('Conversation disconnected. Reconnecting…')).toBeVisible();
  await expect(alphaPane.getByRole('button', { name: 'Attach files' })).toHaveCSS('opacity', '0.4');
  await expect(alphaPane.getByRole('button', { name: 'Add an agent' })).toHaveCSS('opacity', '0.4');
  await expect(alphaPane.getByRole('combobox', { name: 'Model', exact: true })).toHaveCSS('opacity', '0.64');
});
