import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';

const workspace = {
  id: 'release', branchName: 'release', name: 'Release notes', description: 'Ship the SDK',
  workspacePath: '/workspaces/release', repos: ['/workspaces/release/ledger-sdk'],
  assistants: [], createdAt: '2026-12-01T00:00:00Z',
};
const repoItem = {
  repo: 'ledger-sdk', repoPath: workspace.repos[0], path: 'docs/MIGRATION.md', title: 'Migration guide',
  kind: 'markdown', editable: false,
};
const fullPath = `${repoItem.repo}/${repoItem.path}`;
const workspaceItem = { path: fullPath, title: 'Workspace migration notes', kind: 'markdown', editable: true };
const group = (page: Page) => page.getByRole('group', { name: 'Artifacts in Release notes' });
async function expectFileRowsToFit(page: Page) {
  const list = page.getByRole('listbox', { name: 'Destinations' });
  expect(await list.evaluate((element) => element.scrollWidth === element.clientWidth)).toBe(true);
  expect(await repoOption(page).evaluate((row) =>
    row.getBoundingClientRect().height >= 24
    && [...row.querySelectorAll('div')].every((label) => parseFloat(getComputedStyle(label).fontSize) >= 12),
  )).toBe(true);
}

const repoOption = (page: Page) => group(page).getByRole('option', { name: /Migration guide/ });

test.use({ workspacesData: [workspace] });

test.beforeEach(async ({ page }) => {
  await page.route('**/api/workspace/release/documents/catalog', (route) => route.fulfill({
    json: { items: [workspaceItem], folders: [], recent: [] },
  }));
  await page.route('**/api/workspace/release/documents/repo-search?*', (route) => {
    const query = new URL(route.request().url()).searchParams.get('q');
    const items = ['migration', 'guide', fullPath, 'Settings'].includes(query ?? '')
      ? [{ ...repoItem, exact: query === fullPath }] : [];
    return route.fulfill({ json: { items } });
  });
  await page.route('**/api/workspace/release/documents/preview?*', (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get('name') === workspaceItem.path && !params.has('repo')) {
      return route.fulfill({ json: { kind: 'markdown', name: workspaceItem.path, content: '# Workspace notes' } });
    }
    if (params.get('name') !== repoItem.path || params.get('repo') !== repoItem.repo) return route.fallback();
    return route.fulfill({ json: {
      kind: 'markdown', name: repoItem.path, content: '# Migrating the SDK\n\nRead the **upgrade steps**.',
      editable: false, readOnlyReason: 'Repository files are read-only here.',
    } });
  });
});

async function jump(page: Page, path = '/#/workspaces/release/board') {
  await page.goto(path);
  const dialog = page.getByRole('dialog', { name: 'Jump to a workspace or page' });
  await expect(page.locator('header').first().getByRole('button', { name: 'Find', exact: true })).toBeVisible();
  await page.keyboard.press('Control+k');
  const input = dialog.getByRole('combobox');
  await expect(input).toBeFocused();
  return { dialog, input };
}

test('opens a repository match with Enter and focuses its rendered reader', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 700 });
  const { dialog, input } = await jump(page, '/#/workspaces/release/documents');
  await input.fill('guide');
  await expect(repoOption(page)).toBeVisible();
  await expect(repoOption(page)).toHaveAttribute('aria-selected', 'true');
  await expectFileRowsToFit(page);
  await input.press('Enter');
  await expect(dialog).toBeHidden();
  const reader = page.locator('[data-board-reader]');
  await expect(reader.getByRole('heading', { name: 'Migrating the SDK', level: 1 })).toBeVisible();
  await expect(reader.locator('strong')).toHaveText('upgrade steps');
  await expect(reader.getByRole('button', { name: /Edit/ })).toHaveCount(0);
  await expect(reader.getByRole('heading', { level: 2 }).first()).toBeFocused();
});

test('puts an exact repository path first even with a matching workspace path', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const delayed = Promise.withResolvers<void>();
  await page.route('**/documents/repo-search?*', async (route) => {
    await delayed.promise;
    await route.fallback();
  });
  const { input } = await jump(page);
  const workspaceOption = group(page).getByRole('option', { name: /Workspace migration notes/ });
  await input.fill(fullPath);
  try {
    await expect(workspaceOption).toHaveAttribute('aria-selected', 'true');
  } finally {
    delayed.resolve();
  }
  await expect(group(page).getByRole('option').first()).toContainText('Migration guide');
  await expect(group(page).getByRole('option').nth(1)).toContainText('Workspace migration notes');
  await expect(workspaceOption).toHaveAttribute('aria-selected', 'true');
  await expect(repoOption(page).locator('[title]').filter({ hasText: /ledger-sdk/ })).toHaveAttribute('title', fullPath);
  await expectFileRowsToFit(page);
  await workspaceOption.click();
  const reader = page.locator('[data-board-reader]');
  await expect(reader.getByRole('heading', { name: 'Workspace notes', level: 1 })).toBeVisible();
  await expect(reader.getByRole('heading', { level: 2 }).first()).toBeFocused();
});

test('only searches for files while inside a workspace', async ({ page }) => {
  const { input, dialog } = await jump(page);
  await input.fill('migration');
  await expect(repoOption(page)).toBeVisible();
  await input.press('Escape');
  await expect(dialog).toBeHidden();
  const requests: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/documents/repo-search')) requests.push(request.url());
  });
  const global = await jump(page, '/#/overview');
  await global.input.fill('migration');
  await expect(global.dialog.getByText('No results.', { exact: false })).toBeVisible();
  await expect(group(page)).toHaveCount(0);
  expect(requests).toEqual([]);
});

test('ignores a delayed response for an older search', async ({ page }) => {
  const old = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<void>();
  await page.route('**/documents/repo-search?q=old', async (route) => {
    await old.promise;
    await route.fulfill({ json: { items: [{ ...repoItem, title: 'Old result' }] } }).catch(() => undefined);
    finished.resolve();
  });
  const { input, dialog } = await jump(page);
  const requested = page.waitForRequest('**/documents/repo-search?q=old', { timeout: 5000 });
  await input.fill('old');
  try {
    await requested;
    await input.fill('migration');
    await expect(repoOption(page)).toBeVisible();
  } finally {
    old.resolve();
  }
  await finished.promise;
  await expect(dialog.getByRole('option', { name: /Old result/ })).toHaveCount(0);
  await expect(repoOption(page)).toBeVisible();
});

test('keeps the active page when files arrive and reaches file rows with arrows', async ({ page }) => {
  const delayed = Promise.withResolvers<void>();
  await page.route('**/documents/repo-search?q=Settings', async (route) => {
    await delayed.promise;
    await route.fallback();
  });
  const { input, dialog } = await jump(page);
  await input.fill('Settings');
  const settings = dialog.getByRole('option', { name: /Settings/ });
  try {
    await expect(settings).toHaveAttribute('aria-selected', 'true');
  } finally {
    delayed.resolve();
  }
  await expect(repoOption(page)).toBeVisible();
  await expect(input).toHaveValue('Settings');
  await expect(settings).toHaveAttribute('aria-selected', 'true');
  await input.press('ArrowDown');
  await expect(repoOption(page)).toHaveAttribute('aria-selected', 'true');
  await input.press('ArrowUp');
  await expect(settings).toHaveAttribute('aria-selected', 'true');
});

test('highlights a higher repo word match when it arrives after an AI artifact', async ({ page }) => {
  await page.route('**/api/workspace/release/documents/catalog', (route) => route.fulfill({
    json: { items: [{ path: 'contextspace-knowledge.md', title: 'Ledger decisions', kind: 'markdown', editable: true }], folders: [], recent: [] },
  }));
  const delayed = Promise.withResolvers<void>();
  await page.route('**/documents/repo-search?q=ledger', async (route) => {
    await delayed.promise;
    await route.fulfill({ json: { items: [repoItem] } });
  });
  const { input, dialog } = await jump(page);
  const options = dialog.getByRole('option');
  await input.fill('ledger');
  try {
    await expect(options.first()).toContainText('Knowledge');
    await expect(options.first()).toHaveAttribute('aria-selected', 'true');
  } finally {
    delayed.resolve();
  }
  await expect(options.first()).toContainText('Migration guide');
  await expect(options.first()).toHaveAttribute('aria-selected', 'true');
  await input.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(page.locator('[data-board-reader]').getByRole('heading', { name: 'Migrating the SDK', level: 1 })).toBeVisible();
});
