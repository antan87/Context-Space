import AxeBuilder from '@axe-core/playwright';
import { mkdir } from 'node:fs/promises';
import { test, expect } from './fixtures';
import { allWork, closeAllWork, openAllWork, openGlobalMenu, openWorkspaceMenu, workspaceMenu } from './workspaceMenu';
import { checkpoint, planFile, step } from './planData';
import { THEME_STORAGE_KEY } from '../src/brand';
import { workspaceDraftKeys } from '../src/lib/draftStorage';

const workspace = (branchName: string, name: string, archivedAt?: string) => ({
  id: branchName, branchName, name, description: name,
  repos: branchName === 'alpha' ? ['/ws/alpha/desktop-app', '/ws/alpha/session-server'] : [],
  assistants: [], workspacePath: `/ws/${branchName}`, createdAt: '2026-09-24T00:00:00Z', archivedAt,
});
const alpha = workspace('alpha', 'Sessions stop by themselves');
const beta = { ...workspace('beta', 'A calmer first start'), description: 'Choose the copy' };
const old = workspace('old', 'Documents lose text', '2026-10-01T00:00:00Z');

test.use({ workspacesData: [[alpha, beta, old], { option: true }], viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ page }) => {
  await page.route('**/api/workspace/alpha/plan', route => route.fulfill({ json: planFile({
    checkpoints: [checkpoint('Keep the draft', { done: true }), checkpoint('Check recovery', { steps: [step('Test recovery')] })],
  }) }));
  await page.route('**/api/workspace/alpha/documents/catalog', route => route.fulfill({ json: {
    items: [{ path: 'draft.md' }, { path: 'restore.png' }, { path: 'check.md' }],
  } }));
  await page.route('**/api/workspace/alpha/repositories', route => route.fulfill({ json: {
    repositories: alpha.repos.map(path => ({
      name: path.split('/').at(-1), path, editable: true, branch: 'keep-draft', baseBranch: 'main', changedFiles: [],
    })),
  } }));
  await page.route('**/api/workspace/alpha/conversation', route => route.fulfill({
    contentType: 'text/event-stream',
    body: `data: ${JSON.stringify({
      id: 'alpha-chat', agent: 'claude', agentName: 'Claude', status: 'working', commands: null, model: null, memoryTokens: null,
      entries: [
        { kind: 'user', id: 'msg', text: 'Keep the half-written message' },
        { kind: 'question', id: 'question', requestId: 'question', message: 'How long should a draft be kept?', status: 'waiting', fields: [], answerable: false },
      ],
    })}\n\n`,
  }));
});

test('opens the current destinations and renders plan, artifact and connection counts', async ({ page }) => {
  await page.goto('/#/workspaces/alpha/overview');
  const menu = await openWorkspaceMenu(page);
  await expect(menu.getByText('Keep the half-written message', { exact: true })).toBeVisible();
  await expect(menu.getByText('Question', { exact: true })).toBeVisible();
  await expect(menu.getByRole('link', { name: 'Plan 1 of 2' })).toBeVisible();
  await expect(menu.getByRole('link', { name: 'Artifacts 3' })).toBeVisible();
  await expect(menu.getByRole('link', { name: 'Skills', exact: true })).toBeVisible();
  const connections = menu.getByRole('button', { name: 'Connections 2' });
  await connections.click();
  await expect(page.getByRole('dialog', { name: 'Connections' })).toContainText('Connected');
  await page.keyboard.press('Escape');
  await expect(connections).toBeFocused();
  await menu.getByRole('link', { name: /^Plan/ }).click();
  await expect(page).toHaveURL(/\/alpha\/board$/);
  await menu.getByRole('button', { name: 'Review', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Review', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await menu.getByRole('link', { name: /^Artifacts/ }).click();
  await expect(page).toHaveURL(/\/alpha\/documents$/);
  await menu.getByRole('button', { name: 'Conversation', exact: true }).click();
  await expect(page).toHaveURL(/\/alpha\/chat$/);
});

test('Review opens when the workspace menu is ready before the workspace page', async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(/\/src\/pages\/WorkspacesPage\.tsx(?:\?|$)/, async route => {
    await held;
    await route.continue();
  });
  await page.goto('/#/workspaces/alpha/board', { waitUntil: 'domcontentloaded' });
  const review = page.getByRole('region', { name: 'Review', exact: true });
  const button = (await openWorkspaceMenu(page)).getByRole('button', { name: 'Review', exact: true });
  try {
    await expect(page.getByRole('region', { name: 'Board', exact: true })).toHaveCount(0);
    await button.click();
  } finally {
    release();
  }
  await expect(review).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(review).toBeHidden();
  await expect(button).toBeFocused();
});

test('an abandoned Review request while loading does not reopen on Back', async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(/\/src\/pages\/WorkspacesPage\.tsx(?:\?|$)/, async route => {
    await held;
    await route.continue();
  });
  await page.goto('/#/workspaces/alpha/board', { waitUntil: 'domcontentloaded' });
  const menu = await openWorkspaceMenu(page);
  try {
    await expect(page.getByRole('region', { name: 'Board', exact: true })).toHaveCount(0);
    await menu.getByRole('button', { name: 'Review', exact: true }).click();
    await page.getByRole('link', { name: /Home/ }).click();
    await expect(page).toHaveURL(/#\/overview$/);
  } finally {
    release();
  }
  // The person sees Home before going Back.
  await expect(page.getByRole('heading', { name: 'Home', level: 1 })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('region', { name: 'Board', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Review', exact: true })).toHaveCount(0);
  await expect(page).toHaveURL(/\/alpha\/board$/);
  await page.goForward();
  await expect(page).toHaveURL(/#\/overview$/);
});

test('Connections disables Choose an agent and explains why while the conversation is working', async ({ page }) => {
  await page.goto('/#/workspaces/alpha/overview');
  const menu = await openWorkspaceMenu(page);
  await menu.getByRole('button', { name: 'Connections 2' }).click();
  const dialog = page.getByRole('dialog', { name: 'Connections' });
  const choose = dialog.getByRole('button', { name: 'Choose an agent', exact: true });
  await expect(choose).toBeDisabled();
  await expect(dialog).toContainText(/Finish or stop/i);
  await page.keyboard.press('Escape');

  await page.route('**/api/workspace/beta/conversation', route => route.fulfill({
    contentType: 'text/event-stream',
    body: `data: ${JSON.stringify({
      id: 'beta-chat', agent: 'claude', agentName: 'Claude', status: 'ready', commands: null, model: null, memoryTokens: null, entries: [],
    })}\n\n`,
  }));
  await page.goto('/#/workspaces/beta/overview');
  await (await openWorkspaceMenu(page)).getByRole('button', { name: 'Connections 2' }).click();
  const readyChoose = page.getByRole('dialog', { name: 'Connections' }).getByRole('button', { name: 'Choose an agent', exact: true });
  await expect(readyChoose).toBeEnabled();
  await readyChoose.click();
  await expect(page).toHaveURL(/\/beta\/chat$/);
  await expect(page.getByRole('button', { name: 'Start Claude conversation' })).toBeVisible();
});

test('All work supports search, restoring an archived workspace, Start and Settings', async ({ page }) => {
  let restored = false;
  await page.route('**/api/workspaces', route => route.fulfill({ json: restored ? [alpha, beta, { ...old, archivedAt: undefined }] : [alpha, beta, old] }));
  await page.route('**/api/workspace/old/unarchive', route => {
    expect(route.request().method()).toBe('POST');
    restored = true;
    return route.fulfill({ json: { success: true } });
  });
  await page.goto('/#/workspaces/alpha');
  const work = await openAllWork(page);
  const search = work.getByRole('searchbox', { name: 'Search workspaces' });
  await expect(work.getByRole('heading', { name: 'What do you want to get done?' })).toBeFocused();
  await search.fill('lose text');
  await expect(work.getByRole('link', { name: 'Documents lose text' })).toBeVisible();
  await expect(work.getByRole('link', { name: beta.name })).toHaveCount(0);
  await search.clear();
  await work.getByRole('button', { name: 'Archived (1)', exact: true }).click();
  await work.getByRole('button', { name: 'Restore Documents lose text' }).click();
  await expect(work.getByRole('button', { name: 'Archived (0)', exact: true })).toBeVisible();
  await work.getByRole('button', { name: 'Active (3)', exact: true }).click();
  await expect(work.getByRole('link', { name: old.name })).toBeVisible();

  await work.getByRole('textbox', { name: 'New workspace goal' }).fill('Keep the draft after reconnecting');
  await work.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page).toHaveURL(/#\/new$/);
  await expect(page.getByLabel('What do you want to do?')).toHaveValue('Keep the draft after reconnecting');
  await (await openGlobalMenu(page)).getByRole('menuitem', { name: 'Settings', exact: true }).click();
  await expect(page).toHaveURL(/#\/settings$/);
});

test('All work is addressable and shows one row per workspace with conversation, plan and waiting details', async ({ page }) => {
  const running = workspace('running', 'Check the Linux build');
  const draft = workspace('draft', 'Draft the release notes');
  await page.route('**/api/workspaces', route => route.fulfill({ json: [alpha, beta, running, draft, old] }));
  for (const [branch, entries] of [
    ['beta', [{ kind: 'permission', id: 'perm', requestId: 'perm', status: 'waiting' }]],
    ['running', []],
  ] as const) {
    await page.route(`**/api/workspace/${branch}/conversation`, route => route.fulfill({
      contentType: 'text/event-stream',
      body: `data: ${JSON.stringify({ id: branch, agent: 'claude', agentName: 'Claude', status: 'working', entries })}\n\n`,
    }));
  }
  await page.route('**/api/workspace/draft/plan', route => route.fulfill({ json: planFile({ steps: [step('Write the first draft')] }) }));
  await page.addInitScript(key => {
    sessionStorage.setItem(`contextspace:conversation-drafts:${key}`, JSON.stringify({ unassigned: { text: 'Keep this draft' } }));
    localStorage.setItem('ctxspace_workspace_places_v1', JSON.stringify([
      { route: '/workspaces/alpha/board?area=check-recovery&step=test-recovery', openedAt: Date.now() - 60_000 },
    ]));
  }, workspaceDraftKeys(draft).current);
  await page.goto('/#/all-work');
  const work = allWork(page);
  await expect(work.getByRole('heading', { name: 'What do you want to get done?' })).toBeFocused();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(workspaceMenu(page)).toHaveCount(0);
  await expect(work.getByRole('listitem')).toHaveCount(4);
  const alphaRow = work.getByRole('listitem').filter({ hasText: alpha.name });
  await expect(alphaRow.getByText('Keep the half-written message', { exact: true })).toBeVisible();
  await expect(alphaRow.getByText('Question', { exact: true })).toBeVisible();
  await expect(alphaRow).toContainText('desktop-app, session-server');
  await expect(alphaRow.locator('time')).toBeVisible();
  await expect(alphaRow.locator('svg.context-ring')).toBeVisible();
  const betaRow = work.getByRole('listitem').filter({ hasText: beta.name });
  await expect(betaRow.getByText('Command request', { exact: true })).toBeVisible();
  await expect(betaRow.locator('svg.lucide-message-square')).toBeVisible();
  await expect(work.getByRole('listitem').filter({ hasText: running.name }).getByText('Running', { exact: true })).toBeVisible();
  const draftRow = work.getByRole('listitem').filter({ hasText: draft.name });
  await expect(draftRow.getByText('Unsent', { exact: true })).toBeVisible();
  await expect(draftRow.getByText('Write the first draft', { exact: true })).toBeVisible();

  await work.getByRole('button', { name: 'Sort workspaces' }).click();
  await page.getByRole('menuitem', { name: 'A–Z' }).click();
  await expect(work.getByRole('listitem').getByRole('link')).toHaveText([
    /A calmer first start/, /Check the Linux build/, /Draft the release notes/, /Sessions stop by themselves/,
  ]);
  await alphaRow.getByRole('link', { name: alpha.name }).click();
  await expect(page).toHaveURL(/#\/workspaces\/alpha\/board\?area=/);
});

test('the footer shows the repo identities when they fit and folds to a disclosure at narrow widths', async ({ page }) => {
  await page.route('**/api/workspace/alpha/repositories', route => route.fulfill({ json: {
    repositories: [
      { name: 'desktop-app', path: alpha.repos[0], editable: true, branch: 'keep-draft', baseBranch: 'main', changedFiles: [] },
      { name: 'session-server', path: alpha.repos[1], editable: false, branch: 'stable', baseBranch: 'main', changedFiles: [] },
    ],
  } }));
  await page.goto('/#/workspaces/alpha/board');
  const repos = page.getByRole('button', { name: 'Show repos', exact: true });
  const identities = repos.getByTestId('footer-repo-identities');
  await expect(identities).toContainText('desktop-app · keep-draft → main · worktree');
  await expect(identities).toContainText('session-server · stable → main · read-only');
  await page.setViewportSize({ width: 420, height: 820 });
  await expect(repos).toHaveText('2 repos');
  await repos.click();
  const list = page.getByRole('list', { name: 'Repositories' });
  await expect(list.getByRole('listitem')).toHaveCount(2);
  await expect(list).toContainText('desktop-app · keep-draft → main · worktree');
  await expect(list).toContainText('session-server · stable → main · read-only');
  await page.keyboard.press('Escape');
  await expect(repos).toBeFocused();
  await page.setViewportSize({ width: 1100, height: 900 });
  await expect(identities).toBeVisible();
});

test('Alt J returns to the previous work and its last address', async ({ page }) => {
  await page.goto('/#/workspaces/alpha/overview');
  await (await openWorkspaceMenu(page)).getByRole('link', { name: beta.name, exact: true }).click();
  await expect(page).toHaveURL(/\/beta$/);
  const skills = (await openWorkspaceMenu(page)).getByRole('link', { name: 'Skills', exact: true })
    .and(page.locator('[href="#/workspaces/beta/skills"]'));
  await skills.click();
  await expect(page).toHaveURL(/\/beta\/skills$/);
  await expect(workspaceMenu(page).getByRole('link', { name: 'Skills', exact: true })).toHaveAttribute('aria-current', 'page');
  await page.keyboard.press('Alt+j');
  await expect(page).toHaveURL(/\/alpha\/overview$/);
  await expect(page.getByRole('main').getByRole('heading', { name: 'Workspace overview', exact: true })).toBeVisible();
  await page.keyboard.press('Alt+j');
  await expect(page).toHaveURL(/\/beta\/skills$/);
  await openAllWork(page);
  await page.keyboard.press('Alt+j');
  await expect(page).toHaveURL(/\/beta\/skills$/);
  await expect(allWork(page)).toHaveCount(0);
});

test('folds at 1040 px, offers waiting work and restores focus from the narrow menu', async ({ page }) => {
  await page.setViewportSize({ width: 1040, height: 900 });
  await page.goto('/#/workspaces/alpha/board');
  await expect(workspaceMenu(page)).toBeVisible();
  await page.setViewportSize({ width: 1039, height: 900 });
  await expect(workspaceMenu(page)).toBeHidden();
  await expect(page.getByRole('button', { name: /Switch back/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Question', exact: true })).toBeVisible();
  await page.setViewportSize({ width: 420, height: 820 });
  const trigger = page.getByRole('button', { name: 'Menu', exact: true });
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('button', { name: 'Find', exact: true })).toBeVisible();
  await expect(page.getByRole('main')).toBeVisible();
  await trigger.click();
  await expect(page.getByRole('dialog', { name: 'Workspace menu' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Find/ })).toHaveCount(1);
  await expect(page.getByRole('main')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();

  await openAllWork(page);
  await expect(page.getByRole('main')).toHaveCount(1);
  await expect(workspaceMenu(page)).toHaveCount(0);
  const sort = allWork(page).getByRole('button', { name: 'Sort workspaces' });
  await sort.click();
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-slot="menu-popup"]')).not.toBeAttached();
  await expect(sort).toBeFocused();
  await expect(allWork(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await expect(page.getByRole('main')).toBeVisible();
});

test('the mobile workspace navigation leaves the repository footer usable on the Board and in chat', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto('/#/workspaces/alpha/board');
  const rail = page.getByRole('navigation', { name: 'Workspace', exact: true });
  const footer = page.getByRole('contentinfo');
  const repos = footer.getByRole('button', { name: 'Show repos' });
  for (const mode of ['board', 'terminal']) {
    await page.getByTestId(`view-mode-${mode}`).click();
    await expect(page.getByRole('region', { name: mode === 'board' ? 'Board' : 'Conversation', exact: true })).toBeVisible();
    await expect(rail).toBeVisible();
    await expect(repos).toBeVisible();
    const box = (await rail.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual((await footer.boundingBox())!.y);
    await repos.click();
    await expect(page.getByRole('list', { name: 'Repositories' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(repos).toBeFocused();
  }
});

for (const width of [420, 960]) {
  test(`Escape leaves All work while the menu finishes closing at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/#/workspaces/alpha/board');
    const menu = await openWorkspaceMenu(page);
    // Keep the closing animation in progress until after the key press.
    await page.addStyleTag({ content: '[data-slot="sheet-popup"][data-closed] { transition-duration: 2s !important; }' });
    await menu.getByRole('button', { name: 'All work', exact: true }).click();
    await expect(allWork(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page).toHaveURL(/\/alpha\/board$/);
    await expect(page.getByRole('button', { name: 'Menu', exact: true })).toBeFocused();
  });
}

test('returns focus from All work and Find on desktop', async ({ page }) => {
  await page.goto('/#/workspaces/alpha');
  const menu = await openWorkspaceMenu(page);
  const opener = menu.getByRole('button', { name: 'All work', exact: true });
  await openAllWork(page);
  await page.goBack();
  await expect(opener).toBeFocused();
  await page.goForward();
  await expect(allWork(page).getByRole('heading', { name: 'What do you want to get done?' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(opener).toBeFocused();
  const find = page.getByRole('button', { name: /^Find/ });
  await expect(find).toHaveCount(1);
  await expect(page.getByRole('banner').getByRole('button', { name: 'Find', exact: true })).toBeVisible();
  await find.click();
  await expect(page.getByRole('dialog', { name: 'Jump to a workspace or page' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(find).toBeFocused();
});

test('Back from another workspace does not move focus to All work', async ({ page }) => {
  await page.goto('/#/workspaces/alpha');
  const menu = await openWorkspaceMenu(page);
  const opener = menu.getByRole('button', { name: 'All work', exact: true });
  await openAllWork(page);
  await page.goBack();
  await expect(opener).toBeFocused();
  await menu.getByRole('link', { name: beta.name, exact: true }).click();
  await expect(page).toHaveURL(/\/workspaces\/beta(\/|$)/);
  // The workspace page may take focus a moment later, so record every focus move after Back, not only the last.
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { __focusSeen: string[] }).__focusSeen = seen;
    document.addEventListener('focusin', event => seen.push((event.target as HTMLElement).textContent?.trim() ?? ''), true);
  });
  await page.goBack();
  await expect(page).toHaveURL(/\/workspaces\/alpha(\/|$)/);
  await expect(page.getByRole('region', { name: 'Board', exact: true })).toBeVisible();
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => (window as unknown as { __focusSeen: string[] }).__focusSeen)).not.toContain('All work');
  await expect(opener).not.toBeFocused();
});

for (const width of [420, 960]) {
  test(`Browser Forward to All work focuses its heading when the menu sheet is open at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/#/workspaces/alpha/board');
    await openAllWork(page);
    await page.goBack();
    await expect(page).toHaveURL(/\/alpha\/board$/);
    await page.getByRole('button', { name: 'Menu', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Workspace menu' })).toBeVisible();
    await page.goForward();
    const work = allWork(page);
    await expect(work).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Workspace menu' })).toHaveCount(0);
    await expect(work.getByRole('heading', { name: 'What do you want to get done?' })).toBeFocused();
  });
}

for (const path of ['/#/all-work', '/#/all-work/', '/#/ALL-WORK']) {
  test(`All work renders at ${path}`, async ({ page }) => {
    await page.goto(path);
    const work = allWork(page);
    await expect(work).toBeVisible();
    await expect(work.getByRole('heading', { name: 'What do you want to get done?' })).toBeVisible();
    await expect(work.getByRole('listitem')).toHaveCount(2);
  });
}

test('has no serious accessibility violations in All work', async ({ page }) => {
  await page.goto('/#/workspaces/alpha/board');
  await openAllWork(page);
  const result = await new AxeBuilder({ page }).include('main[aria-label="All work"]')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag22aa']).analyze();
  expect(result.violations.filter(({ impact }) => impact === 'serious' || impact === 'critical')).toEqual([]);
});

async function expectBoardClearsToolbar(page: import('@playwright/test').Page) {
  const corner = page.getByTestId('board-code-button');
  const card = page.locator('.react-flow__node').filter({ has: page.getByRole('button', { name: /^Check recovery, next up/ }) });
  await expect(corner).toBeVisible();
  await expect(card).toBeVisible();
  await expect.poll(async () => {
    const cardBox = await card.boundingBox();
    const buttonBox = await corner.boundingBox();
    return Boolean(cardBox && buttonBox && cardBox.y >= buttonBox.y + buttonBox.height);
  }).toBe(true);
}

test('the 960 px Board positions the focus card below the Review and Note controls', async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 900 });
  await page.goto('/#/overview');
  await (await openAllWork(page)).getByRole('link', { name: beta.name, exact: true }).click();
  await expect(page.getByRole('heading', { name: beta.name, exact: true })).toBeVisible();
  await (await openAllWork(page)).getByRole('link', { name: alpha.name, exact: true }).click();
  await page.getByTestId('view-mode-board').click();
  await expectBoardClearsToolbar(page);
});

const pictures = process.env.WORKSPACE_MENU_PICTURES;
for (const [width, height, dark] of [[1440, 900, false], [1100, 900, false], [960, 900, true], [420, 820, true]] as const) {
  test(`captures the workspace menu and All work at ${width}px`, async ({ page }) => {
    test.skip(!pictures, 'Visual evidence only');
    await mkdir(pictures!, { recursive: true });
    await page.setViewportSize({ width, height });
    await page.addInitScript(([key, mode]) => localStorage.setItem(key, mode), [THEME_STORAGE_KEY, dark ? 'dark' : 'light']);
    await page.goto('/#/overview');
    await (await openAllWork(page)).getByRole('link', { name: beta.name, exact: true }).click();
    await expect(page.getByRole('heading', { name: beta.name, exact: true })).toBeVisible();
    await (await openAllWork(page)).getByRole('link', { name: alpha.name, exact: true }).click();
    await page.getByTestId(width === 1100 ? 'view-mode-split' : 'view-mode-board').click();
    const shot = (state: string) => page.screenshot({ path: `${pictures}/app-${width}-${state}.png`, animations: 'disabled' });
    if (width <= 960) {
      await expect(page.getByRole('button', { name: 'Question', exact: true })).toBeVisible();
      if (width === 960) await expectBoardClearsToolbar(page);
      await shot('folded');
    }
    const menu = await openWorkspaceMenu(page);
    await expect(menu.getByText('Question', { exact: true })).toBeVisible();
    await shot('menu');
    await openAllWork(page);
    await shot('all-work');
    await closeAllWork(page);
  });
}
