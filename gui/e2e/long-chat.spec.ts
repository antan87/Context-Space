import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';

const alpha = {
  id: 'alpha', branchName: 'alpha', name: 'Alpha', description: 'Alpha', repos: [], assistants: [],
  workspacePath: '/ws/alpha', createdAt: '2026-09-24T00:00:00Z',
};
const beta = { ...alpha, id: 'beta', branchName: 'beta', name: 'Beta', workspacePath: '/ws/beta' };
test.use({ workspacesData: [[alpha, beta], { option: true }] });

test('switches between open conversations without flashing another chat or losing the working line', async ({ page }) => {
  await page.addInitScript(() => {
    const opened = new Set<string>();
    const originalFetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const workspace = /^\/api\/workspace\/(alpha|beta)\/conversation$/.exec(new URL(url, location.href).pathname)?.[1];
      if (!workspace || (init?.method ?? 'GET') !== 'GET') return originalFetch(input, init);
      if (opened.has(workspace)) await new Promise((resolve) => setTimeout(resolve, 600));
      opened.add(workspace);
      const chat = {
        id: `room-${workspace}`, agent: 'claude', agentName: 'Claude', status: 'working', turnId: 'turn',
        entries: Array.from({ length: 20 }, (_, n) => ({ kind: 'user', text: `${workspace} question ${n}` })),
      };
      return new Response(new ReadableStream({
        start: (controller) => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(chat)}\n\n`)),
      }), { headers: { 'Content-Type': 'text/event-stream' } });
    };
  });
  const working = (workspace: string) => page.locator(`[data-workspace-pane="${workspace}"] [data-agent-working]`);
  await page.goto('/#/workspaces/alpha/chat');
  await expect(working('alpha')).toBeVisible();
  await page.goto('/#/workspaces/beta/chat');
  await expect(working('beta')).toBeVisible();

  const frames = await page.evaluate(async () => {
    const frames: { header: string | undefined; chat: string | undefined; working: boolean }[] = [];
    for (const workspace of ['alpha', 'beta', 'alpha']) {
      window.dispatchEvent(new KeyboardEvent('keydown', {
        key: workspace === 'alpha' ? '1' : '2', altKey: true, cancelable: true, bubbles: true,
      }));
      // Include frames before and after the heading changes. The dock must match the page that is painted.
      for (let frame = 0; frame < 8; frame++) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
        const header = document.querySelector('main header h1')?.textContent?.toLowerCase();
        const chat = [...document.querySelectorAll<HTMLElement>('[data-workspace-pane]')].find((pane) => pane.getBoundingClientRect().height > 0);
        frames.push({ header, chat: chat?.dataset.workspacePane, working: Boolean(chat?.querySelector('[data-agent-working]')) });
      }
    }
    return frames;
  });
  await expect(page.getByRole('heading', { name: 'Alpha', exact: true })).toBeVisible();
  expect(new Set(frames.map(({ header }) => header))).toEqual(new Set(['alpha', 'beta']));
  expect(frames.filter(({ header, chat, working }) => header !== chat || !working)).toEqual([]);
});

const gamma = { ...alpha, id: 'gamma', branchName: 'gamma', name: 'Gamma', workspacePath: '/ws/gamma' };

test.describe('a chat the dock has let go', () => {
  test.use({ workspacesData: [[alpha, beta, gamma], { option: true }] });

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      const opened = new Set<string>();
      const originalFetch = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const workspace = /^\/api\/workspace\/(\w+)\/conversation$/.exec(new URL(url, location.href).pathname)?.[1];
        if (!workspace || (init?.method ?? 'GET') !== 'GET') return originalFetch(input, init);
        // The second answer is slow, so what is drawn before it arrives can be seen.
        if (opened.has(workspace)) await new Promise((resolve) => setTimeout(resolve, 600));
        opened.add(workspace);
        const chat = {
          id: `room-${workspace}`, agent: 'claude', agentName: 'Claude', status: 'working', turnId: 'turn',
          entries: Array.from({ length: 120 }, (_, n) => ({ kind: 'user', text: `${workspace} question ${n}` })),
        };
        return new Response(new ReadableStream({
          start: (controller) => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(chat)}\n\n`)),
        }), { headers: { 'Content-Type': 'text/event-stream' } });
      };
    });
  });

  const paneOf = (page: Page, name: string) => page.locator(`[data-workspace-pane="${name}"]`);
  const listOf = (page: Page, name: string) => paneOf(page, name).locator('.overflow-y-auto').first();
  /** Alt and a number goes to that workspace without loading the page again. */
  const go = (page: Page, key: '1') => page.keyboard.press(`Alt+${key}`);
  async function visitAll(page: Page, leaveAlpha: () => Promise<void> = async () => {}) {
    await page.goto('/#/workspaces/alpha/chat');
    await expect(paneOf(page, 'alpha').getByText('alpha question 0', { exact: true }).last()).toBeAttached();
    await leaveAlpha();
    await page.goto('/#/workspaces/beta/chat');
    await expect(paneOf(page, 'beta').getByText('beta question 119')).toBeVisible();
    await page.goto('/#/workspaces/gamma/chat');
    await expect(paneOf(page, 'gamma').getByText('gamma question 119')).toBeVisible();
    await expect(paneOf(page, 'alpha')).toHaveCount(0);
  }

  test('comes back with its messages and working line, without an opening notice', async ({ page }) => {
    await visitAll(page);
    const frames = await page.evaluate(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '1', altKey: true, cancelable: true, bubbles: true }));
      const seen: { newest: boolean; working: boolean }[] = [];
      for (let frame = 0; frame < 20; frame++) {
        await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
        const pane = document.querySelector<HTMLElement>('[data-workspace-pane="alpha"]');
        if (!pane?.getBoundingClientRect().height) continue;
        seen.push({ newest: pane.textContent!.includes('alpha question 119'), working: Boolean(pane.querySelector('[data-agent-working]')) });
      }
      return seen;
    });
    expect(frames.length).toBeGreaterThan(0);
    expect(frames.filter(({ newest, working }) => !newest || !working)).toEqual([]);
  });

  test('comes back at the line the person was reading', async ({ page }) => {
    const reading = paneOf(page, 'alpha').getByText('alpha question 40', { exact: true });
    let top = 0;
    await visitAll(page, async () => {
      await reading.evaluate((line) => line.scrollIntoView({ block: 'center' }));
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      top = (await reading.boundingBox())!.y;
    });
    await go(page, '1');
    await expect(listOf(page, 'alpha')).toBeVisible();
    await expect.poll(async () => Math.abs(((await reading.boundingBox())?.y ?? 0) - top)).toBeLessThan(2);
  });
});

type Chat = { entries: { kind: string; text: string }[] };
declare global {
  interface Window { sayInChat: (edit: (chat: Chat) => void) => void; drawnBefore: Map<Element, unknown> }
}

test('only the message that got new words is formatted again', async ({ page }) => {
  // The chat's stream stays open, so the test can send an update as the server does.
  await page.addInitScript(() => {
    const chat = {
      id: 'room', agent: 'claude', agentName: 'Claude', status: 'working', turnId: 'turn', commands: null, model: null, memoryTokens: null,
      entries: Array.from({ length: 20 }, (_, n) => (n % 2
        ? { kind: 'agent', text: `Reply ${n} with **bold** words and [a file](notes.md).` }
        : { kind: 'user', text: `Question ${n}` })),
    };
    const originalFetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (new URL(url, location.href).pathname !== '/api/workspace/alpha/conversation' || (init?.method ?? 'GET') !== 'GET') return originalFetch(input, init);
      const encoder = new TextEncoder();
      return Promise.resolve(new Response(new ReadableStream({
        start(controller) {
          const send = () => controller.enqueue(encoder.encode(`data: ${JSON.stringify(chat)}\n\n`));
          window.sayInChat = (edit) => { edit(chat); send(); };
          send();
        },
      }), { headers: { 'Content-Type': 'text/event-stream' } }));
    };
  });
  await page.goto('/#/workspaces/alpha/chat');
  const replies = page.getByRole('region', { name: 'Conversation', exact: true }).getByRole('article', { name: 'Claude' });
  await expect(replies).toHaveCount(10);
  await expect(replies.last()).toContainText('Reply 19 with bold words');

  // React hands an element a new props object each time the component around it runs, also when nothing looks different.
  const formattedAgain = (remember: boolean) => replies.locator('.prose').evaluateAll((elements, remember) => {
    const propsOf = (element: Element) => (element as unknown as Record<string, unknown>)[Object.keys(element).find((key) => key.startsWith('__reactProps$'))!];
    if (remember) window.drawnBefore = new Map(elements.map((element) => [element, propsOf(element)]));
    return elements.flatMap((element, index) => (propsOf(element) && window.drawnBefore.get(element) === propsOf(element) ? [] : [index]));
  }, remember);
  // Let the reads that start with the page finish, so that only the update is counted.
  await page.waitForLoadState('networkidle');
  expect(await formattedAgain(true)).toEqual([]);

  await page.evaluate(() => window.sayInChat((chat) => { chat.entries.at(-1)!.text += ' And **more**.'; }));
  await expect(replies.last()).toContainText('And more.');
  await expect(replies.last().locator('strong')).toHaveCount(2);
  expect(await formattedAgain(false)).toEqual([9]);

  await page.evaluate(() => window.sayInChat((chat) => { chat.entries.push({ kind: 'user', text: 'One more thing' }); }));
  await expect(page.getByRole('article', { name: 'You' }).last()).toContainText('One more thing');
  expect(await formattedAgain(false)).toEqual([9]);
});

test('a long chat opens at its newest messages, and the earlier ones follow without moving what you read', async ({ page }) => {
  await page.addInitScript(() => {
    const chat = {
      id: 'room', agent: 'claude', agentName: 'Claude', status: 'ready', commands: null, model: null, memoryTokens: null,
      entries: Array.from({ length: 300 }, (_, n) => (n % 2 ? { kind: 'agent', text: `Reply ${n}` } : { kind: 'user', text: `Question ${n}` })),
    };
    const originalFetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (new URL(url, location.href).pathname !== '/api/workspace/alpha/conversation' || (init?.method ?? 'GET') !== 'GET') return originalFetch(input, init);
      return Promise.resolve(new Response(new ReadableStream({
        start: (controller) => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(chat)}\n\n`)),
      }), { headers: { 'Content-Type': 'text/event-stream' } }));
    };
    // Each step waits a little longer, so the test can look between two of them.
    window.requestIdleCallback = (run) => window.setTimeout(() => run({ didTimeout: true, timeRemaining: () => 0 }), 150);
    window.cancelIdleCallback = (request) => window.clearTimeout(request);
  });
  /** Opens the chat, perhaps goes to the top of what is drawn, and says what is in view then and when all is drawn. */
  const open = (toTop: boolean) => page.evaluate(async (toTop) => {
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const drawn = () => [...document.querySelectorAll<HTMLElement>('[aria-label="Conversation"] article')];
    while (!drawn().length) await frame();
    const list = drawn()[0].closest<HTMLElement>('.overflow-y-auto')!;
    await frame();
    if (toTop) list.scrollTop = 0;
    await frame();
    const first = drawn();
    const inView = first.find((article) => article.getBoundingClientRect().top >= list.getBoundingClientRect().top)!;
    const seen = () => ({ text: inView.textContent, top: inView.getBoundingClientRect().top, listTop: list.getBoundingClientRect().top, toEnd: Math.round(list.scrollHeight - list.clientHeight - list.scrollTop) });
    const atFirst = { ...seen(), count: first.length, newest: first.at(-1)!.textContent };
    while (drawn().length < 300) await frame();
    await frame();
    return { atFirst, later: seen(), oldest: drawn()[0].textContent };
  }, toTop);

  await page.goto('/#/workspaces/alpha/chat');
  const atEnd = await open(false);
  expect(atEnd.atFirst.count).toBeLessThan(300);
  expect(atEnd.atFirst.newest).toContain('Reply 299');
  expect(atEnd.oldest).toContain('Question 0');
  // One step adds thousands of pixels. A few are not a move: the bar above the chat may still get its full height.
  expect(atEnd.atFirst.toEnd).toBeLessThan(10);
  expect(Math.abs(atEnd.later.top - atEnd.atFirst.top)).toBeLessThan(10);
  expect(atEnd.later.toEnd).toBeLessThanOrEqual(1);

  // Also at the top of what is drawn so far, where the browser itself would show what is added
  await page.reload();
  const atTop = await open(true);
  expect(atTop.atFirst.count).toBeLessThan(300);
  expect(Math.abs((atTop.later.top - atTop.later.listTop) - (atTop.atFirst.top - atTop.atFirst.listTop))).toBeLessThan(10);
});

test('a chat you come back to is as you left it: no message is drawn again', async ({ page }) => {
  await page.addInitScript(() => {
    const entries = Array.from({ length: 200 }, (_, n) => (n % 2 ? { kind: 'agent', text: `Reply ${n} with **bold** words and [a file](notes.md).` } : { kind: 'user', text: `Question ${n}` }));
    const originalFetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const workspace = /^\/api\/workspace\/(alpha|beta)\/conversation$/.exec(new URL(url, location.href).pathname)?.[1];
      if (!workspace || (init?.method ?? 'GET') !== 'GET') return originalFetch(input, init);
      const chat = { id: `room-${workspace}`, agent: 'claude', agentName: 'Claude', status: 'ready', commands: null, model: null, memoryTokens: null, entries };
      return Promise.resolve(new Response(new ReadableStream({
        start: (controller) => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(chat)}\n\n`)),
      }), { headers: { 'Content-Type': 'text/event-stream' } }));
    };
  });
  const replies = (workspace: string) => page.locator(`[data-workspace-pane="${workspace}"]`).getByRole('article', { name: 'Claude', includeHidden: true });
  const show = async (workspace: string) => {
    await page.evaluate((id) => { location.hash = `#/workspaces/${id}/chat`; }, workspace);
    await expect(replies(workspace)).toHaveCount(100);
    await expect(replies(workspace).last()).toBeVisible();
  };
  // React hands an element a new props object each time the component around it runs, also when nothing looks different.
  const drawnAgain = (remember: boolean) => replies('alpha').locator('.prose').evaluateAll((elements, remember) => {
    const propsOf = (element: Element) => (element as unknown as Record<string, unknown>)[Object.keys(element).find((key) => key.startsWith('__reactProps$'))!];
    if (remember) window.drawnBefore = new Map(elements.map((element) => [element, propsOf(element)]));
    return elements.filter((element) => window.drawnBefore.get(element) !== propsOf(element)).length;
  }, remember);

  await page.goto('/#/workspaces/alpha/chat');
  await expect(replies('alpha')).toHaveCount(100);
  await page.waitForLoadState('networkidle');
  expect(await drawnAgain(true)).toBe(0);
  await show('beta');
  expect(await drawnAgain(false)).toBe(0);
  await show('alpha');
  await page.waitForLoadState('networkidle');
  expect(await drawnAgain(false)).toBe(0);
  // The links still know which workspace they belong to and where the person is
  await replies('alpha').last().getByText('a file').click();
  await expect(page.getByRole('region', { name: 'Workspace code', exact: true })).toBeVisible();
});

test.describe('a workspace with no chat yet, after the dock has let it go', () => {
  test.use({ workspacesData: [[alpha, beta, gamma], { option: true }] });

  test('shows the choice of agent at once, not dimmed and with no opening message', async ({ page }) => {
    await page.addInitScript(() => {
      const opened = new Set<string>();
      const originalFetch = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const path = new URL(url, location.href).pathname;
        if ((init?.method ?? 'GET') !== 'GET' || !/\/conversation(\/agents)?$/.test(path)) return originalFetch(input, init);
        if (path.endsWith('/agents')) return Response.json([{ id: 'claude', name: 'Claude', installed: true }]);
        // The second answer is slow, so what is drawn before it arrives can be seen.
        if (opened.has(path)) await new Promise((resolve) => setTimeout(resolve, 2000));
        opened.add(path);
        return new Response(new ReadableStream({
          start: (controller) => controller.enqueue(new TextEncoder().encode('data: null\n\n')),
        }), { headers: { 'Content-Type': 'text/event-stream' } });
      };
    });
    const pane = (workspace: string) => page.locator(`[data-workspace-pane="${workspace}"]`);
    const start = (workspace: string) => pane(workspace).getByRole('button', { name: 'Start Claude conversation' });
    await page.goto('/#/workspaces/alpha/chat');
    await expect(start('alpha')).toBeVisible();
    for (const workspace of ['beta', 'gamma']) {
      await page.goto(`/#/workspaces/${workspace}/chat`);
      await expect(start(workspace)).toBeVisible();
    }
    await expect(pane('alpha')).toHaveCount(0);

    await page.goto('/#/workspaces/alpha/chat');
    // Before the server has answered.
    await expect(start('alpha')).toBeVisible();
    await expect(start('alpha')).toHaveCSS('opacity', '1');
    await expect(start('alpha')).toHaveAttribute('aria-disabled', 'true');
    await expect(pane('alpha').getByText('Opening conversation…')).toHaveCount(0);
    await expect(start('alpha')).not.toHaveAttribute('aria-disabled');
  });
});
