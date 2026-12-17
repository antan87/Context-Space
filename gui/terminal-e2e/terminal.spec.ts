import { closeAllWork, openAllWork, openWorkspaceMenu } from '../e2e/workspaceMenu';
import { test, expect, type Page } from '@playwright/test';

// A real shell is a process: starting, ending or exiting it takes longer than the default 5 s on a loaded runner (Windows ConPTY
// especially), and a slow start says nothing about the code under test.
const SHELL_STATE = { timeout: 20_000 };

async function openTerminal(page: Page) {
  const conversation = page.getByRole('region', { name: 'Conversation', exact: true });
  await conversation.getByRole('button', { name: 'Conversation options' }).click();
  await page.getByRole('menuitem', { name: 'Open terminal', exact: true }).click(SHELL_STATE);
}

test('one real shell survives window changes and reload, then stops explicitly', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  let launches = 0;
  let resizes = 0;
  page.on('websocket', ws => { ws.on('framereceived', frame => { const data = JSON.parse(String(frame.payload)); if (data.type === 'error') console.log('Terminal error:', data.message); }); ws.on('socketerror', error => console.log('Terminal socket:', error)); });
  page.on('request', request => { if (request.url().endsWith('/terminal-test/create')) launches++; });
  // Typing while the shell is handling a resize (SIGWINCH) drops keystrokes on
  // macOS's bash 3.2: a panel toggle resized the PTY and the next command lost
  // its arguments. Commands therefore wait until resizes and the prompt redraw
  // have gone quiet. Tracks every socket, including the one after reload.
  let lastTerminalActivity = Date.now();
  page.on('websocket', ws => {
    ws.on('framesent', frame => {
      try {
        if (JSON.parse(String(frame.payload)).type === 'resize') {
          lastTerminalActivity = Date.now();
          resizes++;
        }
      } catch { /* not a terminal frame */ }
    });
    ws.on('framereceived', frame => { try { if (JSON.parse(String(frame.payload)).type === 'output') lastTerminalActivity = Date.now(); } catch { /* not a terminal frame */ } });
  });
  const settle = () => expect.poll(() => Date.now() - lastTerminalActivity, { timeout: 10_000, intervals: [100] }).toBeGreaterThanOrEqual(400);
  await page.addInitScript(() => {
    if (localStorage.getItem('ctxspace_sidebar_docked_v1') === null) localStorage.setItem('ctxspace_sidebar_docked_v1', 'false');
    if (!localStorage.getItem('contextspace_floating_chat_state_v1')) localStorage.setItem('contextspace_floating_chat_state_v1', JSON.stringify({ openTabs: ['terminal-test'], activeTab: 'terminal-test' }));
  });
  // Wide enough for the Board to open beside the chat in Split rather than in its place.
  await page.setViewportSize({ width: 1450, height: 900 });
  await page.goto('/#/workspaces/terminal-test/chat');
  const chat = page.getByRole('region', { name: 'CLI Chat', exact: true });
  const pane = page.getByTestId('terminal-pane').filter({ visible: true }).first();
  const sessionTabs = chat.getByRole('tablist', { name: 'CLI sessions' }).getByRole('tab');
  await openTerminal(page);
  await pane.getByRole('group', { name: 'CLI tools' }).getByRole('button', { name: 'Start Shell', exact: true }).click();
  await expect(pane.getByTestId('terminal-state')).toHaveText('Running', SHELL_STATE);
  const openPaneOptions = () => pane.getByRole('button', { name: 'Pane options' }).click();
  const review = page.getByRole('region', { name: 'Review', exact: true });
  const code = page.getByRole('region', { name: 'Workspace code' });
  const board = page.getByRole('region', { name: 'Board', exact: true });
  await expect(pane.getByRole('button', { name: 'Reconnect', exact: true })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('terminal-compact.png') });
  // The shell is a session tab of its own; the tab is named after the tool.
  await expect(sessionTabs).toHaveCount(1);
  await expect(sessionTabs.first()).toHaveAccessibleName(/^Shell, /);
  await openPaneOptions();
  await page.getByRole('menuitem', { name: /Screen reader mode/ }).click();
  const run = async (target: typeof pane, command: string) => {
    await settle();
    await target.locator('.xterm-helper-textarea').focus(); await page.keyboard.type(command); await page.keyboard.press('Enter');
  };
  const command = process.platform === 'win32' ? "$env:CS_KEEP='42'; Write-Output ('CS_' + 'STARTED')" : 'export CS_KEEP=42; echo CS_STARTED';
  await run(pane, command);
  await expect(pane.locator('.xterm-accessibility-tree')).toContainText('CS_STARTED');
  // Review opens beside the terminal and can take the full width without stopping the shell.
  await page.getByRole('button', { name: 'Workspace actions', exact: true }).click();
  await page.getByRole('menuitem', { name: /^Review/ }).click();
  await expect(review).toBeVisible();
  await expect(code).toBeVisible();
  await expect(page).toHaveURL(/\/workspaces\/terminal-test\/board$/);
  await expect(pane).toBeVisible();
  const paneBox = (await pane.boundingBox())!;
  await review.getByRole('button', { name: 'Full width', exact: true }).click();
  await expect(pane).toBeHidden();
  const reviewBox = (await review.boundingBox())!;
  expect(reviewBox.x).toBeLessThanOrEqual(paneBox.x + 1);
  expect(reviewBox.y).toBeLessThanOrEqual(paneBox.y + 1);
  expect(reviewBox.x + reviewBox.width).toBeGreaterThanOrEqual(paneBox.x + paneBox.width - 2);
  expect(reviewBox.y + reviewBox.height).toBeGreaterThanOrEqual(paneBox.y + paneBox.height - 2);
  await page.screenshot({ path: testInfo.outputPath('terminal-compact-inspector.png') });
  await review.getByRole('button', { name: /^Back to the (Terminal|Board)$/ }).click();
  await expect(review).toBeHidden();
  await expect(pane).toBeVisible();
  await run(pane, process.platform === 'win32' ? "Write-Output ('CS_' + $env:CS_KEEP + '_CODE')" : 'echo CS_${CS_KEEP}_CODE');
  await expect(pane.locator('.xterm-accessibility-tree')).toContainText('CS_42_CODE');
  // Switching to Board hides the terminal without stopping its shell, and Terminal brings it back.
  await page.getByTestId('view-mode-board').click();
  await expect(page.getByTestId('view-mode-board')).toHaveAttribute('aria-pressed', 'true');
  await expect(board).toBeVisible();
  await expect(pane).toBeHidden();
  await page.getByTestId('view-mode-terminal').click();
  await expect(page.getByTestId('view-mode-terminal')).toHaveAttribute('aria-pressed', 'true');
  await expect(page).toHaveURL(/\/workspaces\/terminal-test\/chat$/);
  await expect(board).toBeHidden();
  await expect(pane).toBeVisible();
  await run(pane, process.platform === 'win32' ? "Write-Output ('CS_' + $env:CS_KEEP + '_BOARD')" : 'echo CS_${CS_KEEP}_BOARD');
  await expect(pane.locator('.xterm-accessibility-tree')).toContainText('CS_42_BOARD');
  // Resizing the terminal beside the Board in Split resizes the PTY; the shell keeps every keystroke after it.
  await page.getByTestId('view-mode-split').click();
  await expect(page.getByTestId('view-mode-split')).toHaveAttribute('aria-pressed', 'true');
  await expect(board).toBeVisible();
  await expect(pane).toBeVisible();
  await settle();
  const boardBox = (await board.boundingBox())!;
  const splitPaneBox = (await pane.boundingBox())!;
  expect(boardBox.x + boardBox.width).toBeLessThanOrEqual(splitPaneBox.x + 1);
  const readCols = async (tag: string) => {
    const pattern = new RegExp(`CS_COLS_${tag}_(\\d+)`);
    const cmd = process.platform === 'win32'
      ? `Write-Output ('CS_COLS_${tag}_' + $Host.UI.RawUI.WindowSize.Width)`
      : `echo CS_COLS_${tag}_$(tput cols)`;
    await run(pane, cmd);
    let cols = 0;
    await expect.poll(async () => {
      const rows = await pane.locator('.xterm-accessibility-tree').getByRole('listitem').allTextContents();
      const match = rows.map(row => row.match(pattern)).find(Boolean);
      cols = match ? Number(match[1]) : 0;
      return cols;
    }).toBeGreaterThan(0);
    return cols;
  };
  const colsBefore = await readCols('BEFORE');
  const separator = page.getByRole('separator', { name: 'Resize the workspace panes' });
  await expect(separator).toHaveAttribute('aria-orientation', 'vertical');
  const share = Number(await separator.getAttribute('aria-valuenow'));
  const resizesBefore = resizes;
  await separator.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(separator).toHaveAttribute('aria-valuenow', String(share + 3));
  await expect.poll(() => resizes).toBeGreaterThan(resizesBefore);
  await expect.poll(async () => (await pane.boundingBox())!.width).toBeGreaterThan(splitPaneBox.width);
  const colsAfter = await readCols('AFTER');
  expect(colsAfter).toBeGreaterThan(colsBefore);
  await run(pane, process.platform === 'win32' ? "Write-Output ('CS_' + $env:CS_KEEP + '_WIDE')" : 'echo CS_${CS_KEEP}_WIDE');
  await expect(pane.locator('.xterm-accessibility-tree')).toContainText('CS_42_WIDE');
  await page.getByTestId('view-mode-terminal').click();
  await expect(board).toBeHidden();
  await expect.poll(() => pane.getByLabel('Interactive CLI terminal').evaluate(host => {
    const screen = host.querySelector('.xterm-screen');
    if (!screen) return Infinity;
    return screen.getBoundingClientRect().bottom - host.getBoundingClientRect().bottom;
  })).toBeLessThanOrEqual(1);
  // Another workspace's chat, then back: the shell and its open panel are as they were.
  await page.getByTestId('view-mode-split').click();
  await expect(board).toBeVisible();
  const allWorkOpener = (await openWorkspaceMenu(page)).getByRole('button', { name: 'All work', exact: true });
  const workspaces = await openAllWork(page);
  await closeAllWork(page);
  await expect(pane).toBeVisible();
  await settle();
  await expect(allWorkOpener).toBeFocused();
  await openAllWork(page);
  await workspaces.locator('[data-sidebar-workspace="terminal-other"]').hover();
  await workspaces.getByRole('button', { name: 'Resume chat for terminal-other' }).click();
  await expect(workspaces).not.toBeAttached();
  await expect(page).toHaveURL(/\/workspaces\/terminal-other\/chat$/);
  await expect(page.getByRole('region', { name: 'Conversation', exact: true })).toBeVisible();
  await openTerminal(page);
  await expect(page.getByTestId('terminal-pane').filter({ visible: true }).first().getByRole('region', { name: 'Start a CLI session' })).toBeVisible();
  await (await openAllWork(page)).locator('[data-sidebar-session="terminal-test"]').click();
  await expect(page).toHaveURL(/\/workspaces\/terminal-test\/board$/);
  await expect(board).toBeVisible();
  await expect(pane.getByTestId('terminal-state')).toHaveText('Running', SHELL_STATE);
  await page.getByTestId('view-mode-terminal').click();
  await expect(page).toHaveURL(/\/workspaces\/terminal-test\/chat$/);
  await page.reload();
  await expect(pane.getByTestId('terminal-state')).toHaveText('Running', SHELL_STATE);
  await expect(pane.locator('.xterm-helper-textarea')).toBeFocused();
  // Taken over after the reload, once: one tab, and no start screen.
  await expect(sessionTabs).toHaveCount(1);
  await expect(pane.getByRole('region', { name: 'Start a CLI session' })).toHaveCount(0);
  await expect.poll(() => pane.locator('.xterm-screen').evaluate(screen => screen.getBoundingClientRect().height)).toBeGreaterThan(100);
  await openPaneOptions();
  await page.getByRole('menuitem', { name: /Screen reader mode/ }).click();
  await run(pane, process.platform === 'win32' ? "Write-Output ('CS_ALIVE_' + $env:CS_KEEP)" : 'echo CS_ALIVE_$CS_KEEP');
  await expect(pane.locator('.xterm-accessibility-tree')).toContainText('CS_ALIVE_42');
  expect(launches).toBe(1);
  page.once('dialog', dialog => dialog.accept());
  await pane.getByRole('button', { name: 'End', exact: true }).click();
  await expect(pane.getByTestId('terminal-state')).toHaveText('Ended', SHELL_STATE);
  await expect(pane.getByRole('button', { name: 'End', exact: true })).toHaveCount(0);
});

test('two real shells work in one workspace at once, side by side, and both come back after a reload', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  let launches = 0;
  page.on('request', request => { if (request.url().endsWith('/terminal-test/create')) launches++; });
  let lastTerminalActivity = Date.now();
  page.on('websocket', ws => {
    ws.on('framesent', frame => { try { if (JSON.parse(String(frame.payload)).type === 'resize') lastTerminalActivity = Date.now(); } catch { /* not a terminal frame */ } });
    ws.on('framereceived', frame => { try { if (JSON.parse(String(frame.payload)).type === 'output') lastTerminalActivity = Date.now(); } catch { /* not a terminal frame */ } });
  });
  const settle = () => expect.poll(() => Date.now() - lastTerminalActivity, { timeout: 10_000, intervals: [100] }).toBeGreaterThanOrEqual(400);
  await page.addInitScript(() => {
    if (!localStorage.getItem('contextspace_floating_chat_state_v1')) localStorage.setItem('contextspace_floating_chat_state_v1', JSON.stringify({ openTabs: ['terminal-test'], activeTab: 'terminal-test' }));
  });
  await page.goto('/#/workspaces/terminal-test/chat');
  const chat = page.getByRole('region', { name: 'CLI Chat', exact: true });
  const panes = page.getByTestId('terminal-pane').filter({ visible: true });
  const sessionTabs = chat.getByRole('tablist', { name: 'CLI sessions' }).getByRole('tab');
  const run = async (index: number, command: string) => {
    await settle();
    await panes.nth(index).locator('.xterm-helper-textarea').focus(); await page.keyboard.type(command); await page.keyboard.press('Enter');
  };
  const screenOf = (index: number) => panes.nth(index).locator('.xterm-accessibility-tree');
  const readable = async (index: number) => { await panes.nth(index).getByRole('button', { name: 'Pane options' }).click(); await page.getByRole('menuitem', { name: /Screen reader mode/ }).click(); };

  await openTerminal(page);
  await panes.first().getByRole('group', { name: 'CLI tools' }).getByRole('button', { name: 'Start Shell', exact: true }).click();
  await expect(panes.first().getByTestId('terminal-state')).toHaveText('Running', SHELL_STATE);
  await readable(0);
  await run(0, process.platform === 'win32' ? "$env:CS_SIDE='left'; Write-Output 'CS_LEFT_READY'" : 'export CS_SIDE=left; echo CS_LEFT_READY');
  await expect(screenOf(0)).toContainText('CS_LEFT_READY');

  // A second CLI in the same workspace, from the + beside the tabs.
  await chat.getByRole('button', { name: 'Start another CLI' }).click();
  await page.getByRole('menuitem', { name: 'Start Shell' }).click();
  await expect(sessionTabs).toHaveCount(2);
  await expect(sessionTabs.nth(1)).toHaveAccessibleName(/^Shell 2, /);
  await expect(sessionTabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(panes.first().getByTestId('terminal-state')).toHaveText('Running', SHELL_STATE);
  await readable(0);
  // Its own shell: the first one's variable is not set here.
  await run(0, process.platform === 'win32' ? "Write-Output ('CS_SIDE=' + $env:CS_SIDE + '.')" : 'echo CS_SIDE=${CS_SIDE}.');
  await expect(screenOf(0)).toContainText('CS_SIDE=.');

  // Side by side: both at once, in tab order, each still its own.
  await chat.getByRole('button', { name: 'Show two sessions side by side' }).click();
  await expect(panes).toHaveCount(2);
  const [left, right] = [await panes.nth(0).boundingBox(), await panes.nth(1).boundingBox()];
  expect(left!.x).toBeLessThan(right!.x);
  await run(0, process.platform === 'win32' ? "Write-Output ('CS_STILL_' + $env:CS_SIDE)" : 'echo CS_STILL_$CS_SIDE');
  await expect(screenOf(0)).toContainText('CS_STILL_left');
  await run(1, process.platform === 'win32' ? "Write-Output ('CS_RIGHT_' + $env:CS_SIDE + '.')" : 'echo CS_RIGHT_${CS_SIDE}.');
  await expect(screenOf(1)).toContainText('CS_RIGHT_.');
  await page.screenshot({ path: testInfo.outputPath('terminal-two-sessions.png') });
  expect(launches).toBe(2);

  // A reload brings both back, each in one tab, without starting anything.
  await page.reload();
  await expect(sessionTabs).toHaveCount(2);
  await expect(panes.first().getByTestId('terminal-state')).toHaveText('Running', SHELL_STATE);
  await sessionTabs.nth(1).click();
  await expect(panes.first().getByTestId('terminal-state')).toHaveText('Running', SHELL_STATE);
  expect(launches).toBe(2);

  // Closing a tab whose shell runs asks first, then ends that shell only.
  page.once('dialog', dialog => dialog.accept());
  await sessionTabs.nth(1).focus();
  await page.keyboard.press('Delete');
  await expect(sessionTabs).toHaveCount(1);
  await expect(panes.first().getByTestId('terminal-state')).toHaveText('Running', SHELL_STATE);
  await readable(0);
  await run(0, process.platform === 'win32' ? "Write-Output ('CS_LAST_' + $env:CS_SIDE)" : 'echo CS_LAST_$CS_SIDE');
  await expect(screenOf(0)).toContainText('CS_LAST_left');
});

test('a shell that quits on its own is labeled exited', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('contextspace_floating_chat_state_v1', JSON.stringify({ openTabs: ['terminal-test'], activeTab: 'terminal-test' }));
  });
  await page.goto('/#/workspaces/terminal-test/chat');
  const pane = page.getByTestId('terminal-pane').filter({ visible: true }).first();
  await openTerminal(page);
  await pane.getByRole('group', { name: 'CLI tools' }).getByRole('button', { name: 'Start Shell', exact: true }).click();
  await expect(pane.getByTestId('terminal-state')).toHaveText('Running', SHELL_STATE);
  await pane.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type('exit 3');
  await page.keyboard.press('Enter');
  await expect(pane.getByTestId('terminal-state')).toContainText('Exited', SHELL_STATE);
  await expect(pane.getByRole('button', { name: 'End', exact: true })).toHaveCount(0);
});

test('cross-origin terminal creation and websocket attachment are rejected', async ({ request }) => {
  const headers = { Origin: 'https://untrusted.example', 'x-contextspace-terminal': 'bootstrap' };
  expect((await request.post('/api/terminals/bootstrap', { headers })).status()).toBe(403);
  expect((await request.get('/ws/terminal', { headers })).status()).toBe(403);
});
