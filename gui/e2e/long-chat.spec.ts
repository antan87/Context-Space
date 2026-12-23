import { test, expect } from './fixtures';

const alpha = {
  id: 'alpha', branchName: 'alpha', name: 'Alpha', description: 'Alpha', repos: [], assistants: [],
  workspacePath: '/ws/alpha', createdAt: '2026-09-24T00:00:00Z',
};
test.use({ workspacesData: [[alpha], { option: true }] });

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
    const timer = window.setTimeout.bind(window);
    window.setTimeout = ((run: TimerHandler, ms = 0, ...rest: unknown[]) => timer(run, ms || 150, ...rest)) as typeof window.setTimeout;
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
