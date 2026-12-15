import { test, expect, rememberTerminalChoices } from './fixtures';
import { planFile } from './planData';

/**
 * The sidebar keeps the list of workspaces on every page, a workspace page included, so moving
 * between workspaces never means going back first. A workspace's repositories and branches are
 * one disclosure away on its own row instead of replacing the list.
 */
const workspace = (name: string) => ({
  id: name, branchName: name, description: `${name} workspace`, repos: ['C:/repo'], assistants: [], workspacePath: `/tmp/${name}`, createdAt: '2026-09-24T00:00:00Z',
});

test.use({
  workspacesData: [['alpha', 'beta', 'gamma'].map(workspace), { option: true }],
  reposData: [{ data: [{ name: 'repo', path: 'C:/repo', defaultBranch: 'main' }] }, { option: true }],
  viewport: { width: 1365, height: 900 },
});

test.beforeEach(async ({ page }) => {
  await page.route('**/api/terminals/bootstrap', (route) => route.fulfill({ json: { token: 'test-token', expiresAt: Date.now() + 300_000 } }));
  await page.route('**/api/terminals/*/status', (route) => route.fulfill({ json: { available: true, sessions: [], targets: [] } }));
  await page.route('**/api/workspace/*/sessions', (route) => route.fulfill({ json: { sessions: [] } }));
  await page.route('**/api/workspace/*/plan', (route) => route.fulfill({ json: planFile() }));
});

const sidebar = (page: import('@playwright/test').Page) => page.locator('aside.context-sidebar');
const row = (page: import('@playwright/test').Page, name: string) => sidebar(page).locator('[data-sidebar-workspaces]').getByRole('link', { name: new RegExp(`^${name}\\b`) });

test('the workspace list stays on a workspace page, with the active one marked', async ({ page }) => {
  await page.goto('/#/workspaces/alpha');
  for (const name of ['alpha', 'beta', 'gamma']) await expect(row(page, name)).toBeVisible();
  await expect(row(page, 'alpha')).toHaveAttribute('aria-current', 'page');
  await expect(row(page, 'beta')).not.toHaveAttribute('aria-current', 'page');
  // There is nothing to go back out of.
  await expect(sidebar(page).getByRole('button', { name: 'All workspaces' })).toHaveCount(0);
  await expect(sidebar(page).getByRole('list', { name: 'Repositories' })).toHaveCount(0);
});

test('moving to another workspace is one click, and the list is still there afterwards', async ({ page }) => {
  await page.goto('/#/workspaces/alpha/plan');
  await row(page, 'beta').click();
  await expect(page).toHaveURL(/#\/workspaces\/beta\/plan$/);
  await expect(row(page, 'beta')).toHaveAttribute('aria-current', 'page');
  await row(page, 'gamma').click();
  await expect(page).toHaveURL(/#\/workspaces\/gamma\/plan$/);
  for (const name of ['alpha', 'beta', 'gamma']) await expect(row(page, name)).toBeVisible();
});

test('repositories and branches are folded away until asked for, and only on the active workspace', async ({ page }) => {
  await page.goto('/#/workspaces/alpha');
  await expect(sidebar(page).getByRole('list', { name: 'Repositories' })).toHaveCount(0);
  // Only the workspace you are in has the disclosure.
  await expect(sidebar(page).getByRole('button', { name: 'Show repos', exact: true })).toHaveCount(1);

  const toggle = row(page, 'alpha').locator('..').getByRole('button', { name: 'Show repos', exact: true });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.hover();
  await expect(page.locator('[data-slot="tooltip-popup"]').filter({ hasText: 'Show repos' })).toBeVisible();
  await toggle.click();
  await expect(sidebar(page).getByRole('button', { name: 'Hide repos', exact: true })).toHaveAttribute('aria-expanded', 'true');
  await expect(sidebar(page).getByRole('list', { name: 'Repositories' })).toBeVisible();
  // The list is still all there while they are open.
  await expect(row(page, 'beta')).toBeVisible();

  await sidebar(page).getByRole('button', { name: 'Hide repos', exact: true }).click();
  await expect(sidebar(page).getByRole('list', { name: 'Repositories' })).toHaveCount(0);
});

test('the workspace list is the same on pages outside a workspace', async ({ page }) => {
  await page.goto('/#/overview');
  for (const name of ['alpha', 'beta', 'gamma']) await expect(row(page, name)).toBeVisible();
  await expect(row(page, 'alpha')).not.toHaveAttribute('aria-current', 'page');
});

test('Resume chat and Unpin are reachable by keyboard on the workspace card', async ({ page }) => {
  await page.goto('/#/workspaces/alpha/plan');
  await row(page, 'beta').focus();
  await page.keyboard.press('Tab');
  const resume = sidebar(page).getByRole('button', { name: 'Resume chat for beta' });
  await expect(resume).toBeFocused();
  // Labelled, not bare icons: the words show, at 12 px or more, on a 24 px target.
  await expect(resume).toHaveText('Resume chat');
  await expect(resume).toHaveCSS('font-size', '12px');
  expect((await resume.boundingBox())!.height).toBeGreaterThanOrEqual(24);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#\/workspaces\/beta\/chat$/);
  await expect(page.getByRole('region', { name: 'Conversation', exact: true })).toBeVisible();

  const unpin = sidebar(page).getByRole('button', { name: 'Unpin beta' });
  await unpin.focus();
  await expect(unpin).toHaveText('Unpin');
  await page.keyboard.press('Enter');
  await expect(unpin).toHaveCount(0);
  await expect(row(page, 'beta')).toHaveCount(1);
});

test('hovering a workspace keeps the next card in place and exposes Resume chat to the mouse', async ({ page }) => {
  await page.goto('/#/workspaces/alpha/plan');
  const beta = row(page, 'beta');
  const gamma = row(page, 'gamma');
  await expect(gamma).toBeVisible();
  const before = (await gamma.boundingBox())!.y;
  await beta.hover();
  const resume = sidebar(page).getByRole('button', { name: 'Resume chat for beta' });
  await expect(resume).toHaveText('Resume chat');
  expect((await gamma.boundingBox())!.y).toBe(before);
  await resume.click();
  await expect(page).toHaveURL(/#\/workspaces\/beta\/chat$/);
  await expect(page.getByRole('region', { name: 'Conversation', exact: true })).toBeVisible();
});

test('a non-current workspace card fits its content without reserving an action row', async ({ page }) => {
  await page.goto('/#/workspaces/alpha/board');
  const beta = row(page, 'beta');
  await expect(beta).toBeVisible();
  const extraHeight = await beta.evaluate(link => {
    const card = link.parentElement!;
    const style = getComputedStyle(card);
    const edges = [style.paddingTop, style.paddingBottom, style.borderTopWidth, style.borderBottomWidth];
    return card.getBoundingClientRect().height - link.getBoundingClientRect().height
      - edges.reduce((total, edge) => total + parseFloat(edge), 0);
  });
  expect(extraHeight).toBe(0);
});

test.describe('four workspaces at 1440 × 900', () => {
  const names = ['alpha', 'beta', 'gamma', 'delta'];
  test.use({
    viewport: { width: 1440, height: 900 },
    workspacesData: [names.map(workspace), { option: true }],
    workspacesStatusData: [Object.fromEntries(names.map(name => [name, { changedFiles: 3 }])), { option: true }],
  });

  test('Appearance fits completely inside the sidebar without scrolling', async ({ page }) => {
    await page.goto('/#/workspaces/alpha/board');
    await expect(sidebar(page).locator('[data-sidebar-workspace]')).toHaveCount(4);
    await expect(sidebar(page).getByText('3 files to review', { exact: true })).toHaveCount(4);
    const appearance = sidebar(page).getByRole('button', { name: 'Appearance' });
    const { scrollTop, topClearance, bottomClearance } = await appearance.evaluate(button => {
      const scroller = button.closest('.overflow-y-auto')!;
      const bounds = scroller.getBoundingClientRect();
      const visibleTop = bounds.top + scroller.clientTop;
      const control = button.getBoundingClientRect();
      return {
        scrollTop: scroller.scrollTop,
        topClearance: control.top - visibleTop,
        bottomClearance: visibleTop + scroller.clientHeight - control.bottom,
      };
    });
    expect(scrollTop).toBe(0);
    expect(topClearance).toBeGreaterThanOrEqual(0);
    expect(bottomClearance).toBeGreaterThanOrEqual(0);
  });
});

test('lists each workspace once and keeps the total from Home when filtering or switching', async ({ page }) => {
  await page.goto('/#/overview');
  const list = sidebar(page).getByRole('region', { name: 'Workspace list' });
  const home = page.getByRole('region', { name: 'Workspaces', exact: true });
  const total = await home.getAttribute('data-workspace-count');
  expect(total).toBe('3');
  await expect(list.getByRole('button', { name: new RegExp(`^Workspaces ${total} ·`) })).toBeVisible();
  await row(page, 'alpha').click();
  for (const name of ['alpha', 'beta', 'gamma']) await expect(row(page, name)).toHaveCount(1);
  await expect(row(page, 'alpha')).toHaveAttribute('aria-current', 'page');
  await list.getByPlaceholder('Filter...').fill('beta');
  await expect(list.locator('[data-sidebar-workspace]')).toHaveCount(1);
  await expect(list.getByRole('button', { name: new RegExp(`^Workspaces ${total} ·`) })).toBeVisible();
});

test('Administration stays reachable by keyboard when the browser keeps no storage', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('blocked', 'SecurityError'); } });
  });
  await page.goto('/#/overview');
  await expect(sidebar(page)).toHaveAttribute('data-sidebar', 'full');
  const skills = sidebar(page).getByRole('link', { name: 'Skills & agents' });
  await expect(skills).toBeVisible();
  await expect(skills).toHaveAttribute('href', '#/skills');
  await skills.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#\/skills$/);
  await expect(page.getByRole('heading', { name: 'Skill Library', exact: true })).toBeVisible();
});

test.describe('a repository that has to be prepared before it can be edited', () => {
  const repository = (name: string, reference: boolean) => ({
    name, path: `C:/${name}`, access: reference ? 'reference' : 'worktree', editable: !reference, branch: 'main', expectedBranch: reference ? null : 'main',
    head: 'abc1234', changedFiles: [],
  });

  test('is marked with a dot, and offers its preparation once the repositories are opened', async ({ page }) => {
    await page.route('**/api/workspace/alpha/repositories', (route) => route.fulfill({ json: { repositories: [repository('repo', true)] } }));
    await page.goto('/#/workspaces/alpha');
    const toggle = sidebar(page).getByRole('button', { name: 'Show repos', exact: true });
    // Nothing opens by itself: the list stays a list of workspaces.
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle).toHaveAccessibleDescription(/needs preparing/);
    await expect(sidebar(page).getByRole('button', { name: 'Prepare repo for editing', exact: true })).toHaveCount(0);

    await toggle.click();
    await expect(sidebar(page).getByRole('button', { name: 'Prepare repo for editing', exact: true })).toBeVisible();
    await expect(sidebar(page).getByRole('list', { name: 'Repositories' })).toContainText('read-only');
    await expect(row(page, 'beta')).toBeVisible();
  });

  test('shows a plain line per repository, with no tree, filter or cards', async ({ page }) => {
    await page.route('**/api/workspace/alpha/repositories', (route) => route.fulfill({ json: { repositories: [repository('repo', false)] } }));
    await page.goto('/#/workspaces/alpha');
    await sidebar(page).getByRole('button', { name: 'Show repos', exact: true }).click();
    const list = sidebar(page).getByRole('list', { name: 'Repositories' });
    await expect(list.getByRole('listitem')).toHaveCount(1);
    await expect(list).toContainText('repo');
    await expect(list).toContainText('main');
    await expect(sidebar(page).getByPlaceholder('Filter worktrees...')).toHaveCount(0);
    await expect(sidebar(page).getByText('HOST: RO')).toHaveCount(0);
  });

  test('has no dot, and no preparation to offer, when every repository is already editable', async ({ page }) => {
    await page.route('**/api/workspace/alpha/repositories', (route) => route.fulfill({ json: { repositories: [repository('repo', false)] } }));
    await page.goto('/#/workspaces/alpha');
    const toggle = sidebar(page).getByRole('button', { name: 'Show repos', exact: true });
    await expect(toggle).not.toHaveAccessibleDescription(/needs preparing/);
    await toggle.click();
    await expect(sidebar(page).getByRole('button', { name: /Prepare .* for editing/ })).toHaveCount(0);
  });
});

test('the Sessions rail badge counts running sessions in the current workspace only', async ({ page }) => {
  await page.route('**/api/terminals/running', route => route.fulfill({ json: {
    sessions: [
      { id: 'one', workspace: 'alpha', state: 'running', target: 'claude', attached: true },
      { id: 'two', workspace: 'alpha', state: 'running', target: 'codex', attached: true },
      { id: 'three', workspace: 'beta', state: 'running', target: 'claude', attached: true },
    ],
  } }));
  await page.goto('/#/workspaces/alpha/board');
  const rail = page.getByRole('navigation', { name: 'Workspace', exact: true });
  await expect(rail.getByRole('link', { name: 'Sessions, 2 running sessions' })).toBeVisible();
  await row(page, 'gamma').click();
  await expect(rail.getByRole('link', { name: 'Sessions', exact: true })).toBeVisible();
});

test('workspace titles use the same type as Home, including branch names', async ({ page }) => {
  await page.goto('/#/overview');
  const title = page.getByRole('region', { name: 'Workspaces', exact: true }).getByRole('heading', { name: 'alpha' });
  const type = await title.evaluate(element => {
    const { fontFamily, fontWeight } = getComputedStyle(element);
    return { fontFamily, fontWeight };
  });
  const sidebarTitle = row(page, 'alpha').getByText('alpha', { exact: true });
  await expect(sidebarTitle).toHaveCSS('font-family', type.fontFamily);
  await expect(sidebarTitle).toHaveCSS('font-weight', type.fontWeight);
});

test('the current card follows the same open tab state at 1100 and 1440', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 900 });
  await page.goto('/#/workspaces/alpha/documents');
  const card = row(page, 'alpha').locator('..');
  const resume = card.getByRole('button', { name: 'Resume chat for alpha' });
  const unpin = card.getByRole('button', { name: 'Unpin alpha' });

  await expect(resume).toBeInViewport();
  await expect(unpin).toHaveCount(0);
  await resume.click();
  await expect(unpin).toBeInViewport();
  const artifacts = page.getByRole('navigation', { name: 'Workspace', exact: true }).getByRole('link', { name: 'Artifacts', exact: true });
  for (const width of [1100, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    if (width === 1440) {
      await page.getByTestId('view-mode-split').click();
      await expect(page.getByTestId('view-mode-split')).toHaveAttribute('aria-pressed', 'true');
    }
    await artifacts.click();
    await expect(resume).toBeInViewport();
    await expect(unpin).toBeInViewport();
    await expect(unpin).toHaveText('Unpin');
    await expect(unpin).toHaveAccessibleName('Unpin alpha');
  }
  await unpin.click();
  for (const width of [1440, 1100]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(resume).toBeInViewport();
    await expect(unpin).toHaveCount(0);
  }
});

test('Resume chat opens the conversation even when a terminal choice was remembered', async ({ page }) => {
  await rememberTerminalChoices(page, ['beta']);
  await page.goto('/#/workspaces/alpha/plan');
  const resume = sidebar(page).getByRole('button', { name: 'Resume chat for beta' });
  await resume.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#\/workspaces\/beta\/chat$/);
  await expect(page.getByRole('region', { name: 'Conversation', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'CLI Chat', exact: true })).toHaveCount(0);
});
