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
