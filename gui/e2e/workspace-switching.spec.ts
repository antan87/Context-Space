import type { Page } from '@playwright/test';
import { test, expect, chooseTerminal } from './fixtures';
import { FLOATING_CHAT_STORAGE_KEY } from '../src/brand.js';
import type { CommitDetail } from '../src/features/board/commitContext';
import { checkpoint, planFile, step } from './planData';

const ALPHA = 'Make invoice exports work across several countries';
const BETA = 'Billing assistant';
const AREA = 'Reliable invoice exports';
const SECOND_AREA = 'Support credit notes';
const STEP = step('Check the exported totals');
const CREDIT_NOTE_SHA = 'a91f2e0c4d5b1234567890123456789012345678';
const CREDIT_NOTE_STEP = step(`Check credit note totals (${CREDIT_NOTE_SHA.slice(0, 7)})`);
const DOCKED_KEY = 'ctxspace_sidebar_docked_v1';
const workspace = (branchName: string, name: string, description: string, day: number) => ({
  id: branchName, branchName, name, description, repos: [], assistants: [], workspacePath: '/tmp/' + branchName,
  createdAt: '2026-11-' + day + 'T12:00:00Z',
});
const workspaces = [
  workspace('alpha', ALPHA, 'Regional invoice formats', 10),
  workspace('beta', BETA, 'Payment summaries', 12),
  workspace('gamma', 'Documentation', 'Write the public docs', 14),
  workspace('delta', 'Release checks', 'Canary validation using telemetry', 16),
  workspace('epsilon', 'Account preferences', 'Default invoice currency', 18),
];

test.use({ workspacesData: [workspaces, { option: true }], sidebarDocked: null, viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ page }) => {
  await page.routeWebSocket('**/ws/terminal', () => undefined);
  await page.route('**/api/workspace/alpha/plan', (route) => route.fulfill({ json: planFile({
    checkpoints: [
      checkpoint(AREA, { steps: [step('Write the exporter'), STEP] }),
      checkpoint(SECOND_AREA, { steps: [CREDIT_NOTE_STEP] }),
    ],
  }) }));
  await page.route('**/api/terminals/*/status', (route) => route.fulfill({ json: {
    available: true, sessions: [], targets: [{ id: 'shell', name: 'Shell', available: true }],
  } }));
});

const dock = (page: Page) => page.locator('aside[data-sidebar="full"]');
const list = (page: Page) => dock(page).locator('[data-sidebar-workspaces]');
const row = (page: Page, branch: string) => list(page).locator('[data-sidebar-workspace="' + branch + '"]');
const recent = (page: Page) => dock(page).getByRole('region', { name: 'Workspace list' });
const area = (page: Page) => page.getByRole('region', { name: AREA, exact: true });
const stepTitle = (page: Page) => area(page).locator('[data-story-step] > header > h2');
const areaCard = (page: Page, title: string) => page.locator('.board-overview-plane button.board-area').filter({ hasText: title });
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Jump to a workspace or page' });

async function openAlphaArea(page: Page) {
  await page.goto('/#/workspaces/alpha/board');
  await page.getByTestId('view-mode-board').click();
  await areaCard(page, AREA).click();
  await expect(area(page)).toBeVisible();
}

async function routeTerminalFileLink(page: Page) {
  const terminal = { id: 'terminal-alpha', workspace: 'alpha', target: 'shell', label: 'bash', cwd: '/tmp/alpha', state: 'running' };
  await page.route('**/api/terminals/alpha/status', (route) => route.fulfill({ json: {
    available: true, sessions: [terminal], targets: [{ id: 'shell', name: 'Shell', available: true }],
  } }));
  await page.routeWebSocket('**/ws/terminal', (socket) => {
    socket.onMessage((message) => {
      if (JSON.parse(String(message)).type !== 'attach') return;
      socket.send(JSON.stringify({ type: 'ready', terminal, truncated: false }));
      socket.send(JSON.stringify({ type: 'output', data: 'src/export.ts:12\r\n' }));
      socket.send(JSON.stringify({ type: 'replayed' }));
    });
  });
  await page.route('**/api/workspace/alpha/files/reference?*', (route) => route.fulfill({ json: {
    status: 'found', target: { origin: { kind: 'repository', repoName: 'billing', repoPath: '/tmp/alpha/billing' }, file: 'src/export.ts', viewer: 'code' },
  } }));
  await page.route('**/api/workspace/alpha/changes/diff?*', (route) => route.fulfill({ json: {
    diff: '', fileContent: 'export const total = 100;', originalContent: '',
  } }));
}

test('switches from a Board step to chat and back to the same Area and step', async ({ page }) => {
  await page.goto('/#/workspaces/beta/board');
  await expect(recent(page).getByRole('link', { name: /Billing assistant/ })).toHaveAttribute('href', '#/workspaces/beta/board');
  await openAlphaArea(page);
  await area(page).locator('[data-story-entry="row:step:' + STEP.key + '"]').click();
  await expect(area(page).locator('[data-story-step] > header > h2')).toHaveText(STEP.text);

  // The explicit chat action opens Chat even when Beta's remembered place is its Board.
  await dock(page).getByRole('button', { name: 'Resume chat for Billing assistant' }).press('Enter');
  await expect(page).toHaveURL(/#\/workspaces\/beta\/chat$/);
  await expect(page.getByRole('region', { name: 'Conversation', exact: true })).toBeVisible();

  await row(page, 'alpha').click();
  await expect(page).toHaveURL(/#\/workspaces\/alpha\/board$/);
  await expect(stepTitle(page)).toHaveText(STEP.text);

  // A workspace that has never been opened uses the current section, without Alpha's Area.
  await row(page, 'gamma').click();
  await expect(page).toHaveURL(/#\/workspaces\/gamma\/board$/);
  await expect(area(page)).toHaveCount(0);
});

test('remembers the Board Area and open step after visiting Docs and returning to Board', async ({ page }) => {
  await openAlphaArea(page);
  await area(page).locator('[data-story-entry="row:step:' + STEP.key + '"]').click();
  await expect(stepTitle(page)).toHaveText(STEP.text);
  const nav = page.getByRole('navigation', { name: 'Workspace', exact: true });
  await nav.getByRole('link', { name: 'Artifacts', exact: true }).click();
  await expect(nav.getByRole('link', { name: 'Artifacts', exact: true })).toHaveAttribute('aria-current', 'page');
  await nav.getByRole('link', { name: 'Board', exact: true }).click();
  await expect(stepTitle(page)).toHaveText(STEP.text);

  await row(page, 'beta').click();
  await expect(page).toHaveURL(/#\/workspaces\/beta\/board$/);
  await expect(area(page)).toBeHidden();
  await row(page, 'alpha').click();
  await expect(stepTitle(page)).toHaveText(STEP.text);

  await page.keyboard.press('Control+k');
  await expect(dialog(page).getByRole('option', { name: new RegExp(ALPHA) })).toContainText('Back to: Board · ' + AREA);
});

for (const chatView of ['full-screen Chat', 'Chat beside Docs'] as const) {
  test(`remembers the Area and step opened from Review in ${chatView}`, async ({ page }) => {
    await page.context().route('**/api/**', (route) => route.request().method() === 'GET' ? route.fallback() : route.abort());
    const commit: CommitDetail = {
      repo: 'billing', sha: CREDIT_NOTE_SHA, shortSha: CREDIT_NOTE_SHA.slice(0, 7),
      subject: 'Handle credit notes in exports', author: 'Anna', at: new Date().toISOString(),
      body: '', parents: [], files: [], moreFiles: 0, additions: 0, deletions: 0,
      pushed: false, forge: null, webUrl: null,
    };
    const { repo, sha, subject, author, at } = commit;
    await page.route('**/api/workspace/alpha/recent-commits', (route) => route.fulfill({ json: {
      at, from: at, commits: [{ repo, more: 0, commits: [{ sha, subject, author, at }] }],
    } }));
    await page.route(`**/api/workspace/alpha/commits/${repo}/${sha}`, (route) => route.fulfill({ json: commit }));

    if (chatView === 'Chat beside Docs') await routeTerminalFileLink(page);
    await openAlphaArea(page);
    if (chatView === 'full-screen Chat') {
      await page.getByTestId('view-mode-terminal').click();
      await expect(page).toHaveURL(/#\/workspaces\/alpha\/chat$/);
      await expect(area(page)).toBeHidden();
      await page.getByRole('button', { name: /^Workspace actions/ }).click();
      await page.getByRole('menuitem', { name: /^Review/ }).click();
    } else {
      await page.getByTestId('view-mode-split').click();
      await chooseTerminal(page);
      const nav = page.getByRole('navigation', { name: 'Workspace', exact: true });
      await nav.getByRole('link', { name: 'Artifacts', exact: true }).click();
      await expect(page).toHaveURL(/#\/workspaces\/alpha\/documents$/);
      await expect(page.getByRole('region', { name: AREA, exact: true, includeHidden: true })).toBeAttached();
      await expect(area(page)).toBeHidden();
      const terminal = page.getByRole('region', { name: 'CLI Chat', exact: true }).getByTestId('terminal-pane');
      const line = terminal.locator('.xterm-rows').getByText('src/export.ts:12', { exact: true });
      await expect(line).toBeVisible();
      const { x, y, height } = (await line.boundingBox())!;
      await page.mouse.move(x + 35, y + height / 2);
      await expect(terminal.locator('.xterm-cursor-pointer')).toHaveCount(1);
      await page.mouse.click(x + 35, y + height / 2);
      await expect(page).toHaveURL(/#\/workspaces\/alpha\/documents$/);
    }
    const review = page.getByRole('region', { name: 'Review', exact: true });
    await review.getByRole('button', { name: /^Commits(?: \d+)?$/ }).click();
    await expect(review.getByTestId('commit-subject')).toHaveText(subject);
    // Beside the chat Review is narrow and the list opens over the commit: choose the commit in it, as a person would
    if (chatView === 'Chat beside Docs') await review.getByRole('region', { name: 'Commits' }).getByTestId('commit-tree-item').filter({ hasText: CREDIT_NOTE_SHA.slice(0, 7) }).click();
    await review.getByTestId('commit-steps').getByRole('button', { name: /Check credit note totals/ }).click();

    const creditNoteArea = page.getByRole('region', { name: SECOND_AREA, exact: true });
    const creditNoteStep = creditNoteArea.locator(`[data-story-step="row:step:${CREDIT_NOTE_STEP.key}"] > header > h2`);
    await expect(review).toBeHidden();
    await expect(creditNoteStep).toBeVisible();
    await row(page, 'beta').click();
    await expect(page).toHaveURL(/#\/workspaces\/beta\/board$/);
    await expect(creditNoteArea).toBeHidden();
    await recent(page).getByRole('link', { name: new RegExp(ALPHA) }).click();
    await expect(page).toHaveURL(/#\/workspaces\/alpha\/board$/);
    await expect.soft(creditNoteStep).toBeVisible();

    await dock(page).getByRole('button', { name: 'Search and jump to a workspace' }).focus();
    await page.keyboard.press('Control+k');
    await expect(dialog(page).getByRole('option', { name: new RegExp(ALPHA) })).toContainText('Back to: Board · ' + SECOND_AREA);
  });
}

for (const returnBy of ['reload', 'browser Back'] as const) {
  test('a consumed Board switch address keeps the newer Area on ' + returnBy, async ({ page }) => {
    await openAlphaArea(page);
    await area(page).locator('[data-story-entry="row:step:' + STEP.key + '"]').click();
    await expect(stepTitle(page)).toHaveText(STEP.text);
    await row(page, 'beta').click();
    await expect(page).toHaveURL(/#\/workspaces\/beta\/board$/);
    await expect(area(page)).toBeHidden();
    await row(page, 'alpha').click();
    await expect(stepTitle(page)).toHaveText(STEP.text);

    await area(page).getByRole('button', { name: 'Board ›' }).click();
    await areaCard(page, SECOND_AREA).click();
    const secondArea = page.getByRole('region', { name: SECOND_AREA, exact: true });
    await expect(secondArea).toBeVisible();
    const recentAlpha = recent(page).getByRole('link', { name: new RegExp(ALPHA) });
    const newerPlace = await recentAlpha.getAttribute('href');
    expect(newerPlace).toMatch(/#\/workspaces\/alpha\/board\?area=/);
    expect(newerPlace).not.toContain('step=');

    if (returnBy === 'reload') {
      await page.reload();
    } else {
      await row(page, 'beta').click();
      await expect(page).toHaveURL(/#\/workspaces\/beta\/board$/);
      await expect(secondArea).toBeHidden();
      await page.goBack();
    }

    await expect(page).toHaveURL(/#\/workspaces\/alpha\/board$/);
    await expect(recentAlpha).toHaveAttribute('href', newerPlace!);
    await expect(area(page)).toHaveCount(0);
    await page.keyboard.press('Control+k');
    await expect(dialog(page).getByRole('option', { name: new RegExp(ALPHA) })).toContainText('Back to: Board · ' + SECOND_AREA);
  });
}

test('quick switch lists Recent first, returns there on Enter, and searches all workspace descriptions', async ({ page }) => {
  await openAlphaArea(page);
  await dock(page).getByRole('button', { name: 'Resume chat for Billing assistant' }).press('Enter');
  await expect(page).toHaveURL(/#\/workspaces\/beta\/chat$/);
  await expect(page.getByRole('region', { name: 'Conversation', exact: true })).toBeVisible();
  await expect(row(page, 'beta')).toHaveAttribute('href', '#/workspaces/beta/chat');
  await page.goto('/#/guide');

  await page.keyboard.press('Control+k');
  const results = dialog(page).getByRole('listbox');
  const group = results.getByRole('group', { name: 'Recent' });
  const first = group.getByRole('option').nth(0);
  const second = group.getByRole('option').nth(1);
  await expect(results.getByRole('option').first()).toHaveAccessibleName(new RegExp(BETA));
  await expect(first).toContainText('Back to: Chat');
  await expect(first).toContainText(/Opened \d{2}:\d{2}/);
  await expect(first).toHaveAttribute('aria-selected', 'true');
  await expect(second).toContainText(ALPHA);
  await expect(second).toContainText('Back to: Board · ' + AREA);
  await page.keyboard.press('ArrowDown');
  await expect(second).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await expect(dialog(page)).toBeHidden();
  await expect(area(page)).toBeVisible();

  await page.keyboard.press('Control+k');
  const input = dialog(page).getByRole('combobox');
  await expect(input).toBeFocused();
  await input.fill('telemetry canary');
  await expect(group).toHaveCount(0);
  await expect(results.getByRole('option')).toHaveCount(1);
  await expect(results.getByRole('option')).toContainText('Release checks');
  await input.press('Enter');
  await expect(page).toHaveURL(/#\/workspaces\/delta\/board$/);
});

test('the full sidebar shows one status per workspace and sorts the remaining cards by visits', async ({ page }) => {
  await page.route('**/api/terminals/running', (route) => route.fulfill({ json: {
    sessions: ['alpha', 'beta'].map((workspace) => ({
      id: 'term-' + workspace, workspace, target: 'codex', state: 'running', attached: true,
      startedAt: new Date().toISOString(), lastOutputAt: new Date().toISOString(),
    })),
  } }));
  await page.route('**/api/attention?*', (route) => route.fulfill({ json: { requests: [
    { id: 'question-1', workspaceId: 'alpha', message: 'Which currencies should we include?', harness: 'codex', timestamp: new Date().toISOString() },
  ] } }));
  for (const branch of ['gamma', 'alpha', 'beta']) {
    await page.goto('/#/workspaces/' + branch + '/board');
    await expect(row(page, branch)).toHaveAttribute('href', '#/workspaces/' + branch + (branch === 'alpha' ? '/chat' : '/board'));
  }

  await expect(row(page, 'beta')).toContainText('Codex working');
  await expect(row(page, 'alpha')).toContainText('Waiting for you: Which currencies should we include?');
  await expect(row(page, 'gamma')).toContainText('No plan yet');
  const title = recent(page).getByText(ALPHA, { exact: true });
  const order = () => list(page).locator('[data-sidebar-workspace]').evaluateAll((links) => links.map((link) => link.getAttribute('data-sidebar-workspace')));
  await expect.poll(order).toEqual(['beta', 'alpha', 'gamma', 'epsilon', 'delta']);

  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.reload();
    for (const [width, height] of [[1440, 900], [1280, 800], [1100, 700]] as const) {
      await page.setViewportSize({ width, height });
      const fit = await title.evaluate((el) => {
        const { lineHeight, fontSize } = getComputedStyle(el);
        return {
          noClipping: el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1,
          lines: Math.round(el.clientHeight / parseFloat(lineHeight)),
          fontSize: parseFloat(fontSize),
          hitHeight: el.closest('a')!.getBoundingClientRect().height,
          noHorizontalScroll: document.documentElement.scrollWidth <= window.innerWidth,
        };
      });
      expect(fit.noClipping).toBe(true);
      expect(fit.lines).toBe(2);
      expect(fit.fontSize).toBeGreaterThanOrEqual(12);
      expect(fit.hitHeight).toBeGreaterThanOrEqual(24);
      expect(fit.noHorizontalScroll).toBe(true);
    }
  }

  await dock(page).getByRole('button', { name: 'Sort workspaces' }).click();
  await page.getByRole('menuitem', { name: 'Oldest', exact: true }).click();
  await dock(page).getByRole('button', { name: 'Sort workspaces' }).click();
  await page.getByRole('menuitem', { name: 'Recently opened', exact: true }).click();
  await expect.poll(order).toEqual(['beta', 'alpha', 'gamma', 'epsilon', 'delta']);
});

test('starts docked with no saved choice, keeps a saved rail, and labels a tile on hover and focus', async ({ page }) => {
  await page.addInitScript((key) => {
    if (!localStorage.getItem(key)) {
      localStorage.setItem(key, JSON.stringify({ openTabs: ['alpha'], activeTab: 'alpha' }));
    }
  }, FLOATING_CHAT_STORAGE_KEY);
  await page.goto('/#/workspaces/alpha/board');
  await page.getByTestId('view-mode-board').click();
  await expect(dock(page)).toBeVisible();
  expect(await page.evaluate((key) => localStorage.getItem(key), DOCKED_KEY)).toBeNull();

  await dock(page).getByRole('button', { name: 'Collapse (z)' }).click();
  await page.reload();
  const rail = page.locator('aside[data-sidebar="rail"]');
  await expect(rail).toBeVisible();
  expect(await page.evaluate((key) => localStorage.getItem(key), DOCKED_KEY)).toBe('false');
  const tile = rail.locator('[data-sidebar-session="alpha"]');
  const tooltip = page.locator('[data-slot="tooltip-popup"]').filter({ hasText: ALPHA });

  await tile.hover();
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toContainText(/Opened \d{2}:\d{2}/);
  const railBox = (await rail.boundingBox())!;
  const labelBox = (await tooltip.boundingBox())!;
  expect(labelBox.x).toBeGreaterThanOrEqual(railBox.x + railBox.width);
  await page.mouse.move(700, 500);
  await expect(tooltip).toBeHidden();

  // Tab to the tile from the create link so it gets keyboard focus.
  await rail.getByRole('link', { name: 'Start new work' }).focus();
  await page.keyboard.press('Tab');
  await expect(tile).toBeFocused();
  await expect(tooltip).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tooltip).toBeHidden();
  await expect(tile).toBeFocused();

  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(tooltip).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(tooltip).toBeHidden();
});
