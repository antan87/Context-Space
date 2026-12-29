import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect, type Page } from '@playwright/test';

// What must hold while an answer is on its way: a lost connection, a restart, another workspace, another agent. The
// pretend agent counts, and every word is different, so a lost, doubled or misplaced piece shows.
const counted = (name: string, to: number) => Array.from({ length: to }, (_, n) => `${name}${n + 1}`).join(' ');
const chat = (page: Page) => page.getByRole('region', { name: 'Conversation', exact: true });
const message = (page: Page) => chat(page).getByRole('textbox', { name: 'Message', exact: true });
const working = (page: Page, agent = 'Claude') => chat(page).getByRole('status').filter({ hasText: `${agent} is working` });
const reconnecting = (page: Page) => chat(page).getByText('Conversation disconnected. Reconnecting…');
const answer = (page: Page, text: string) => chat(page).getByText(text, { exact: true });

async function openChat(page: Page, workspace: string, base = '') {
  await page.goto(`${base}/#/workspaces/${workspace}/chat`);
  const start = chat(page).getByRole('button', { name: 'Start Claude conversation' });
  const again = chat(page).getByRole('button', { name: 'New conversation', exact: true });
  await expect(start.or(again).or(message(page))).toBeVisible();
  // A second try finds the chat of the first one.
  if (await again.isVisible()) await again.click();
  else if (!await start.isVisible()) {
    const stop = chat(page).getByRole('button', { name: 'Stop', exact: true });
    if (await stop.isVisible()) await stop.click();
    await expect(stop).toHaveCount(0);
    await chat(page).getByRole('button', { name: 'Conversation options' }).click();
    await page.getByRole('menuitem', { name: 'New conversation' }).click();
  }
  await start.click();
  await expect(message(page)).toBeVisible();
}

async function send(page: Page, text: string) {
  await message(page).fill(text);
  await chat(page).getByRole('button', { name: 'Send', exact: true }).click();
}

const serverPort = Number(process.env.PLAYWRIGHT_PORT ?? 3470);

/** The way from the page to the server, which a test can cut. The browser's own offline switch leaves open streams alone. */
async function wireTo(port: number) {
  const open = new Set<Socket>();
  let whole = true;
  const wire = createServer((near) => {
    if (!whole) return void near.destroy();
    const far = connect(port, '127.0.0.1');
    for (const [from, to] of [[near, far], [far, near]] as const) {
      open.add(from);
      from.pipe(to);
      from.on('error', () => {});
      from.on('close', () => { open.delete(from); to.destroy(); });
    }
  });
  wire.listen(0, '127.0.0.1');
  await once(wire, 'listening');
  const cut = () => { whole = false; for (const socket of open) socket.destroy(); };
  return {
    base: `http://127.0.0.1:${(wire.address() as AddressInfo).port}`,
    cut,
    mend: () => { whole = true; },
    close: () => { cut(); wire.close(); },
  };
}

test.use({ actionTimeout: 5_000 });

test.beforeEach(async ({ page }) => {
  await page.routeWebSocket('**/ws/terminal', () => {});
});

test('an answer that went on while the connection was away is complete, with nothing twice', async ({ page }) => {
  const wire = await wireTo(serverPort);
  try {
    await openChat(page, 'wire', wire.base);
    await send(page, 'Count word to 150');
    await expect(chat(page).getByText(/word10 word11/)).toBeVisible();
    wire.cut();
    await expect(reconnecting(page)).toBeVisible();
    // The reply so far stays readable, and nobody claims to know that the agent is still working.
    await expect(chat(page).getByText(/word10 word11/)).toBeVisible();
    await expect(working(page)).toHaveCount(0);
    wire.mend();
    await expect(reconnecting(page)).toHaveCount(0);
    await expect(answer(page, counted('word', 150))).toHaveCount(1);
    await expect(working(page)).toHaveCount(0);
    await page.reload();
    await expect(answer(page, counted('word', 150))).toHaveCount(1);
  } finally {
    wire.close();
  }
});

test('a permission asked for while the connection was away waits for its answer, and counts once', async ({ page }) => {
  const wire = await wireTo(serverPort);
  try {
    await openChat(page, 'wire-ask', wire.base);
    const asks = chat(page).getByRole('article', { name: /^Claude asks to run/ });
    await send(page, 'Please run the tests');
    await expect(asks).toBeVisible();
    wire.cut();
    await expect(reconnecting(page)).toBeVisible();
    wire.mend();
    await expect(reconnecting(page)).toHaveCount(0);
    await expect(asks).toHaveCount(1);
    await asks.getByRole('button', { name: 'Allow once' }).click();
    await expect(answer(page, 'It ran.')).toHaveCount(1);
    await expect(asks).toHaveCount(0);
  } finally {
    wire.close();
  }
});

test('switching between two workspaces while both answer keeps each answer whole and in its own chat', async ({ page }) => {
  await openChat(page, 'right');
  await openChat(page, 'left');
  const visit = async (workspace: string) => {
    await page.evaluate((to) => { location.hash = `#/workspaces/${to}/chat`; }, workspace);
  };
  await send(page, 'Count left to 200');
  await expect(chat(page).getByText(/left1 left2/)).toBeVisible();
  await visit('right');
  await expect(chat(page).getByText(/left1 left2/)).toHaveCount(0);
  await send(page, 'Count right to 200');
  await expect(chat(page).getByText(/right1 right2/)).toBeVisible();
  // Faster than a chat can load, ending on each of them once.
  for (const [last, other] of [['left', 'right'], ['right', 'left']]) {
    for (let n = 0; n < 6; n++) await visit(n % 2 ? last : other);
    await expect(answer(page, counted(last, 200))).toHaveCount(1, { timeout: 15_000 });
    await expect(chat(page).getByText(new RegExp(`${other}\\d`))).toHaveCount(0);
  }
});

test('two agents that answer at the same time each fill their own message', async ({ page }) => {
  test.setTimeout(60_000);
  await openChat(page, 'pair');
  await chat(page).getByRole('button', { name: 'Add an agent' }).click();
  await page.getByRole('list', { name: 'Agents to add' }).getByText('Codex', { exact: true }).click();
  await page.getByRole('button', { name: 'Bring into chat' }).click();
  await expect(chat(page).locator('[data-agent-pill="Codex"]')).toBeVisible();
  // The first answer is long enough to still be going when the second begins, on a slow computer too.
  const answers = [['Claude', 'left', 700], ['Codex', 'right', 200]] as const;
  for (const [agent, name, to] of answers) {
    const box = chat(page).getByRole('textbox', { name: 'Message', exact: true });
    // Pressing the only chosen agent opens its card instead.
    if (await box.getAttribute('placeholder') !== `Write to ${agent}`) await chat(page).locator(`[data-agent-pill="${agent}"]`).click();
    await expect(box).toHaveAttribute('placeholder', `Write to ${agent}`);
    await send(page, `Count ${name} to ${to}`);
    await expect(chat(page).getByText(new RegExp(`${name}1 ${name}2`))).toBeVisible();
  }
  // Both are at it: the second one began before the first one was done.
  await expect(chat(page).getByText(/left700/)).toHaveCount(0);
  for (let look = 0; look < 2; look++) {
    for (const [, name, to] of answers) await expect(answer(page, counted(name, to))).toHaveCount(1, { timeout: 20_000 });
    await page.reload();
  }
});

/** A server of its own, on a folder that outlives it. */
async function startServer(root: string, port: number): Promise<ChildProcess> {
  const server = spawn(process.execPath, ['conversation-e2e/server.mjs'], {
    env: { ...process.env, CONVERSATION_TEST_ROOT: root, PLAYWRIGHT_PORT: String(port) }, stdio: ['ignore', 'pipe', 'inherit'],
  });
  for await (const line of server.stdout!) if (String(line).includes(`Conversation test app on ${port}`)) break;
  return server;
}

async function freePort() {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address() as AddressInfo;
  probe.close();
  await once(probe, 'close');
  return port;
}

// The desktop app ends its server by force when it is closed, so there every close is a crash.
for (const [how, signal] of [['closes', 'SIGTERM'], ['crashes', 'SIGKILL']] as const) {
  test(`when the app ${how} in the middle of an answer, the chat comes back by itself and goes on`, async ({ page }) => {
    // Two servers and an answer of several seconds: more than a busy machine does in the usual time.
    test.slow();
    const root = await mkdtemp(join(process.env.CONVERSATION_TEST_SCRATCH ?? tmpdir(), 'conversation-restart-'));
    const port = await freePort();
    let server = await startServer(root, port);
    try {
      await openChat(page, 'demo', `http://127.0.0.1:${port}`);
      await send(page, 'Count word to 2000');
      const question = chat(page).getByRole('article', { name: 'You' }).filter({ hasText: 'Count word to 2000' });
      await expect(question).toBeVisible();
      // Long enough for the answer to be saved once on its way.
      await expect(chat(page).getByText(/word400 word401/)).toBeVisible({ timeout: 15_000 });
      server.kill(signal);
      await once(server, 'exit');
      await expect(reconnecting(page)).toBeVisible();

      server = await startServer(root, port);
      await expect(reconnecting(page)).toHaveCount(0, { timeout: 10_000 });
      await expect(question).toHaveCount(1);
      await expect(chat(page).getByText(/word100 word101/)).toHaveCount(1);
      await expect(working(page)).toHaveCount(0);
      await chat(page).getByRole('button', { name: 'Continue with Claude', exact: true }).click();
      await expect(message(page)).toBeVisible();
      await send(page, 'Count again to 5');
      await expect(answer(page, counted('again', 5))).toHaveCount(1);
      await expect(question).toHaveCount(1);
    } finally {
      server.kill();
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  });
}
