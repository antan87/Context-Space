import { allWork, closeAllWork, openAllWork, workspaceMenu } from './workspaceMenu';
import type { Locator, Page } from '@playwright/test';
import { test, expect, rememberTerminalChoices } from './fixtures';
import { planFile } from './planData';

/**
 * Switching between workspaces from the sidebar. The promise: the open sessions keep the order they were opened in
 * whichever one is chosen, the one on screen is always marked, and the keyboard moves between them without taking keys
 * the CLI needs.
 */
const workspace = (name: string) => ({
  id: name, branchName: name, description: `${name} workspace`, repos: [], assistants: [], workspacePath: `/tmp/${name}`, createdAt: '2026-09-24T00:00:00Z',
});
const names = ['alpha', 'beta', 'gamma'];

test.use({ workspacesData: [names.map(workspace), { option: true }], viewport: { width: 1365, height: 900 } });

/** What the browser's terminals sent to their shells, so a test can tell a key the CLI got from one the app took. */
let sentToShell: string[] = [];

test.beforeEach(async ({ page }) => {
  await rememberTerminalChoices(page, [...names, 'long']);
  sentToShell = [];
  await page.route('**/api/terminals/bootstrap', (route) => route.fulfill({ json: { token: 'test-token', expiresAt: Date.now() + 300_000 } }));
  await page.route('**/api/terminals/*/status', (route) => {
    const id = route.request().url().split('/api/terminals/')[1]!.split('/')[0]!;
    const terminal = { id: `term-${id}`, workspace: id, target: 'shell', label: 'bash', cwd: `/tmp/${id}`, state: 'running' };
    return route.fulfill({ json: { available: true, sessions: [terminal], targets: [{ id: 'shell', name: 'Shell', available: true, reason: null }] } });
  });
  await page.route('**/api/workspace/*/sessions', (route) => route.fulfill({ json: { sessions: [] } }));
  await page.route('**/api/workspace/*/plan', (route) => route.fulfill({ json: planFile() }));
  await page.routeWebSocket('**/ws/terminal', (socket) => {
    socket.onMessage((message) => {
      const parsed = JSON.parse(String(message));
      if (parsed.type === 'input') sentToShell.push(String(parsed.data));
      if (parsed.type !== 'attach') return;
      const terminal = { id: parsed.id, workspace: parsed.workspace, target: 'shell', label: 'bash', cwd: `/tmp/${parsed.workspace}`, state: 'running' };
      socket.send(JSON.stringify({ type: 'ready', terminal, truncated: false }));
      socket.send(JSON.stringify({ type: 'replayed' }));
    });
  });
});

const sidebar = (page: Page) => allWork(page);
const sessionLinks = (page: Page) => sidebar(page).locator('[data-sidebar-session]');
const session = (page: Page, name: string): Locator => sidebar(page).locator(`[data-sidebar-session="${name}"]`);
const order = (page: Page) => sessionLinks(page).evaluateAll((links) => links.map((link) => link.getAttribute('data-sidebar-session')));
const chatOf = (page: Page) => page.getByRole('region', { name: 'CLI Chat', exact: true });
/** A terminal takes focus once it has attached, and a key pressed then belongs to it, so wait for the one in front to settle. */
const settled = (page: Page) => expect(chatOf(page).getByTestId('terminal-pane').filter({ visible: true }).getByTestId('terminal-state')).toHaveText('Running', { timeout: 20_000 });

/** Opens the three chats in order, ending on the last, the way a user opens them one after another. */
async function openAll(page: Page) {
  for (const name of names) {
    await page.goto(`/#/workspaces/${name}/chat`);
    await openAllWork(page);
    await expect(session(page, name)).toBeVisible();
  }
  await openAllWork(page);
  await expect.poll(() => order(page)).toEqual(names);
  await closeAllWork(page);
}

test.describe('the open sessions in the sidebar', () => {
  test('keep the order they were opened in, whichever one is chosen', async ({ page }) => {
    await openAll(page);
    for (const name of ['gamma', 'alpha', 'beta', 'alpha', 'gamma']) {
      await openAllWork(page);
      await session(page, name).click();
      await expect(page).toHaveURL(new RegExp(`#/workspaces/${name}/chat$`));
      await openAllWork(page);
      await expect.poll(() => order(page)).toEqual(names);
    }
  });

  test('always mark the one on screen, and only that one', async ({ page }) => {
    await openAll(page);
    for (const name of ['beta', 'alpha', 'gamma']) {
      await openAllWork(page);
      await session(page, name).click();
      await openAllWork(page);
      await expect(sessionLinks(page).and(page.locator('[aria-current="page"]'))).toHaveCount(1);
      await openAllWork(page);
      await expect(session(page, name)).toHaveAttribute('aria-current', 'page');
    }
  });

  test('Back retraces All work and the session before it', async ({ page }) => {
    await openAll(page);
    await expect(page).toHaveURL(/#\/workspaces\/gamma\/chat$/);
    await openAllWork(page);
    await session(page, 'alpha').click();
    await expect(page).toHaveURL(/#\/workspaces\/alpha\/chat$/);
    await page.goBack();
    await expect(allWork(page)).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/#\/workspaces\/gamma\/chat$/);
  });

  test('return to the section last read in the chosen workspace', async ({ page }) => {
    await openAll(page);
    await page.goto('/#/workspaces/alpha/board');
    await openAllWork(page);
    await session(page, 'beta').click();
    await expect(page).toHaveURL(/#\/workspaces\/beta\/chat$/);
  });

  test('are the same after a reload', async ({ page }) => {
    await openAll(page);
    await openAllWork(page);
    await session(page, 'beta').click();
    await page.reload();
    await openAllWork(page);
    await expect.poll(() => order(page)).toEqual(names);
    await openAllWork(page);
    await expect(session(page, 'beta')).toHaveAttribute('aria-current', 'page');
  });

  test('show the session shortcuts in tooltips', async ({ page }) => {
    await openAll(page);
    for (const [index, name] of names.entries()) {
      await openAllWork(page);
      const row = session(page, name);
      const shortcut = new RegExp(`(Alt|Option)\\+${index + 1}`);
      await expect(row).not.toContainText(shortcut);
      await row.hover();
      await expect(page.locator('[data-slot="tooltip-popup"]').filter({ hasText: shortcut })).toBeVisible();
    }
  });

  test('unpin with Delete, and focus goes to the session above', async ({ page }) => {
    await openAll(page);
    await settled(page);
    await openAllWork(page);
    await session(page, 'beta').focus();
    await page.keyboard.press('Delete');
    await openAllWork(page);
    await expect.poll(() => order(page)).toEqual(['alpha', 'gamma']);
    await openAllWork(page);
    await expect(session(page, 'alpha')).toBeFocused();
  });

  test('can be unpinned with a keyboard', async ({ page }) => {
    await openAll(page);
    await settled(page);
    await openAllWork(page);
    const row = sidebar(page).locator('[data-sidebar-session="alpha"]').locator('..');
    const unpin = row.getByRole('button', { name: /^Unpin/ });
    await unpin.focus();
    await expect(unpin).toBeVisible();
    await expect(unpin.locator('..')).toHaveCSS('opacity', '1');
    await unpin.press('Enter');
    await openAllWork(page);
    await expect.poll(() => order(page)).toEqual(['beta', 'gamma']);
  });

  test('unpinning keeps the workspace available and skips it when cycling with Alt+Down', async ({ page }) => {
    await openAll(page);
    await settled(page);
    await openAllWork(page);
    const workspaceLinks = sidebar(page).locator('[data-sidebar-workspace]');
    const beta = sidebar(page).locator('[data-sidebar-workspace="beta"]');
    const card = beta.locator('..');
    const hint = 'Kept at the top while you work in it. Alt+↑/↓ moves between these.';
    const pin = card.getByRole('img', { name: hint });
    const unpin = card.getByRole('button', { name: 'Unpin beta' });
    await expect(pin).toBeVisible();
    await expect(pin).toHaveAttribute('title', hint);
    await card.hover();
    await expect(unpin).toHaveText('Unpin');
    await expect(unpin).toHaveAttribute('title', 'Stop keeping it at the top. Nothing is closed or stopped.');
    await unpin.click();
    await openAllWork(page);
    await expect.poll(() => order(page)).toEqual(['alpha', 'gamma']);
    await expect(beta).toBeVisible();
    await expect(workspaceLinks.nth(2)).toHaveAttribute('data-sidebar-workspace', 'beta');
    await expect(pin).toHaveCount(0);
    await expect(unpin).toHaveCount(0);
    await session(page, 'alpha').click();
    await expect(page).toHaveURL(/#\/workspaces\/alpha\/chat$/);
    await closeAllWork(page);
    await settled(page);
    await page.keyboard.press('Alt+ArrowDown');
    await expect(page).toHaveURL(/#\/workspaces\/gamma\/chat$/);
  });

  test('pinned work remains reachable from a folded menu', async ({ page }) => {
    await openAll(page);
    await closeAllWork(page);
    await page.setViewportSize({ width: 960, height: 850 });
    // The menu folds a frame after the resize: wait for it, or the opener below finds the menu still open and loses it.
    await expect(workspaceMenu(page)).toBeHidden();
    await openAllWork(page);
    await expect(sessionLinks(page)).toHaveCount(3);
    await allWork(page).getByRole('button', { name: 'Unpin beta' }).focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => order(page)).toEqual(['alpha', 'gamma']);
  });
});

test.describe('the keyboard', () => {
  test('jumps to a session with Alt and its number, and cycles with Alt and the up and down arrows', async ({ page }) => {
    await openAll(page);
    await page.goto('/#/workspaces/gamma/board');
    await openAllWork(page);
    await expect(session(page, 'gamma')).toHaveAttribute('aria-current', 'page');
    await closeAllWork(page);
    await page.keyboard.press('Alt+2');
    await expect(page).toHaveURL(/#\/workspaces\/beta\/chat$/);
    await page.keyboard.press('Alt+ArrowDown');
    await expect(page).toHaveURL(/#\/workspaces\/gamma\/board$/);
    // Down from the last wraps to the first; up from the first wraps to the last.
    await page.keyboard.press('Alt+ArrowDown');
    await expect(page).toHaveURL(/#\/workspaces\/alpha\/chat$/);
    await page.keyboard.press('Alt+ArrowUp');
    await expect(page).toHaveURL(/#\/workspaces\/gamma\/board$/);
    await openAllWork(page);
    await expect(session(page, 'gamma')).toHaveAttribute('aria-current', 'page');
    await openAllWork(page);
    await expect.poll(() => order(page)).toEqual(names);
  });

  /** Puts focus in the terminal on screen, the way typing into a CLI does. */
  const focusTerminal = async (page: Page) => {
    await settled(page);
    await chatOf(page).getByTestId('terminal-pane').filter({ visible: true }).locator('.xterm-helper-textarea').focus();
  };

  test('leaves the keys the CLI uses to the CLI, and the keys that would do nothing', async ({ page }) => {
    await openAll(page);
    await closeAllWork(page);
    await focusTerminal(page);
    // Alt and the left and right arrows move by word in a shell, Alt and [ starts an escape sequence, Alt and a letter
    // is a shell binding, and there is no fourth session for Alt and 4: the app takes none of them.
    // On a Mac the terminal does not treat Option as Meta, so Option and a bracket, a digit or a letter types a special
    // character that never reaches the shell as a key. Only the arrows are checked there; the app takes none of them
    // either way, which the address below shows.
    const keys = ['Alt+ArrowLeft', 'Alt+ArrowRight', ...(process.platform === 'darwin' ? [] : ['Alt+BracketLeft', 'Alt+BracketRight', 'Alt+4', 'Alt+KeyB'])];
    for (const key of keys) {
      const before = sentToShell.length;
      await page.keyboard.press(key);
      await expect.poll(() => sentToShell.length, { message: `${key} should reach the shell` }).toBeGreaterThan(before);
    }
    // Pressed on every platform: wherever they go, the app does not take them.
    for (const key of ['Alt+BracketLeft', 'Alt+BracketRight', 'Alt+4', 'Alt+KeyB']) await page.keyboard.press(key);
    await expect(page).toHaveURL(/#\/workspaces\/gamma\/chat$/);
  });

  test('takes Alt and the arrows for the app, not the shell, while there is another session to go to', async ({ page }) => {
    await openAll(page);
    await closeAllWork(page);
    await focusTerminal(page);
    const before = sentToShell.length;
    await page.keyboard.press('Alt+ArrowUp');
    await expect(page).toHaveURL(/#\/workspaces\/beta\/chat$/);
    expect(sentToShell.length).toBe(before);
  });

  test('gives Alt and the arrows to the shell when there is no other session to go to', async ({ page }) => {
    await page.goto('/#/workspaces/alpha/chat');
    await openAllWork(page);
    await expect(session(page, 'alpha')).toBeVisible();
    await closeAllWork(page);
    await focusTerminal(page);
    const before = sentToShell.length;
    await page.keyboard.press('Alt+ArrowDown');
    await expect.poll(() => sentToShell.length).toBeGreaterThan(before);
    await expect(page).toHaveURL(/#\/workspaces\/alpha\/chat$/);
  });
});

test.describe('a session with a long name', () => {
  const longName = 'Better create workspace experience';
  test.use({ workspacesData: [[{ ...workspace('long'), name: longName }], { option: true }] });

  test('is read in full, wrapping onto a second line instead of being cut off', async ({ page }) => {
    await page.goto('/#/workspaces/long/chat');
    await openAllWork(page);
    await expect(session(page, 'long')).toBeVisible();
    const title = session(page, 'long').getByText(longName, { exact: true });
    await expect(title).toBeVisible();
    const clipped = () => title.evaluate((el) => el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1);
    expect(await clipped()).toBe(false);
    // The row's buttons float over its corner, so reaching for one never takes the name's room.
    await openAllWork(page);
    await session(page, 'long').hover();
    expect(await clipped()).toBe(false);
  });
});

test('opens the workspace conversation when no terminal was chosen', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('contextspace_floating_chat_state_v1', '{}'));
  await page.goto('/#/workspaces/alpha/chat');
  await expect(page.getByRole('region', { name: 'Conversation', exact: true })).toBeVisible();
  await expect(page.locator('.xterm')).toHaveCount(0);
});
