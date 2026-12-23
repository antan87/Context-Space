import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { board, node, routeBoard, stepIntoArea, viewAtRest, workspace } from './boardHelpers';
import { openPlace, placeLink } from './workspaceMenu.js';

const modifiedAt = new Date().toISOString();
const markdown = (path: string, title: string) => ({ path, title, kind: 'markdown', modifiedAt });
const items = [
  markdown('PLAN.md', workspace.branchName),
  markdown('AGENTS.md', workspace.name),
  markdown('CLAUDE.md', workspace.branchName),
  markdown('contextspace-knowledge.md', workspace.branchName),
  markdown('.agents/skills/explain/SKILL.md', 'Explain on the Board'),
  markdown('.claude/skills/explain/SKILL.md', 'Explain on the Board'),
  markdown('notes/rollout.md', 'Rollout notes'),
];
const recent = {
  path: 'docs/MIGRATION.md', name: 'MIGRATION.md', title: 'Migration guide',
  repo: 'ledger-sdk', repoPath: '/tmp/demo/ledger-sdk', kind: 'markdown', modifiedAt,
};

test.use({ workspacesData: [workspace] });

async function routeArtifacts(page: Page, catalog: () => typeof items = () => items) {
  await page.route('**/api/workspace/demo/files', route => route.fulfill({ json: { files: catalog(), errors: [] } }));
  await page.route('**/api/workspace/demo/documents/catalog', route => {
    const list = catalog();
    return route.fulfill({ json: { items: list, recent: list.map(item => item.path) } });
  });
}

test.beforeEach(async ({ page }) => {
  await routeBoard(page);
  await routeArtifacts(page);
  await page.route('**/api/workspace/demo/documents/repo-recent', route => route.fulfill({ json: { items: [recent] } }));
  await page.route('**/api/workspace/demo/documents/repo-search?*', route => route.fulfill({ json: { items: [] } }));
  await page.route('**/api/workspace/demo/documents/preview?*', route => {
    const path = new URL(route.request().url()).searchParams.get('name');
    return route.fulfill({ json: { name: path, kind: 'markdown', content: '# The document body' } });
  });
});

const artifactsList = (page: Page) => page.getByRole('region', { name: 'Artifacts list' });

test('labels the artifact destination and folds AI files behind human titles', async ({ page }) => {
  await page.goto('/#/workspaces/demo/documents');
  await expect(placeLink(page, 'Artifacts')).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { name: 'Artifacts', exact: true })).toBeVisible();
  const fold = page.getByRole('button', { name: /^For the AI/ });
  const plan = artifactsList(page).locator('button[data-doc-path="PLAN.md"]');
  await expect(fold).toHaveAttribute('aria-expanded', 'false');
  await expect(plan).toBeHidden();
  await fold.press('Enter');
  await expect(plan).toBeVisible();
  await expect(page.getByRole('button', { name: /^AI instructions / })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Knowledge / })).toBeVisible();
  await expect(artifactsList(page).locator('button[data-doc-path="CLAUDE.md"]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Explain on the Board/ })).toHaveCount(0);
  await plan.press('Enter');
  const reader = page.locator('[data-documents-reader]');
  await expect(reader.getByRole('heading', { name: 'Plan', exact: true })).toBeVisible();
  await expect(reader.getByText('PLAN.md', { exact: true }).first()).toBeVisible();
});

test('tells apart the files whose heading is the branch name', async ({ page }) => {
  await page.goto('/#/workspaces/demo/documents');
  await artifactsList(page).getByRole('button', { name: /^For the AI/ }).click();
  const titles = await Promise.all(['PLAN.md', 'AGENTS.md', 'contextspace-knowledge.md'].map(async (path) => {
    const card = artifactsList(page).locator(`button[data-doc-path="${path}"]`);
    await expect(card).toHaveCount(1);
    await expect(card).toHaveAttribute('title', new RegExp(path));
    return (await card.locator('span.font-semibold').first().innerText()).trim();
  }));
  expect(titles).toEqual(['Plan', 'AI instructions', 'Knowledge']);
  await expect(artifactsList(page).getByText(workspace.branchName, { exact: true })).toHaveCount(0);
});

test('keeps arrow keys working into and out of the folded group, and keeps it open across a refresh', async ({ page }) => {
  let refreshed = false;
  await routeArtifacts(page, () => refreshed ? [...items, markdown('.claude/agents/review.md', 'Reviewer')] : items);
  await page.goto('/#/workspaces/demo/documents');
  const list = artifactsList(page);
  const fold = list.getByRole('button', { name: /^For the AI/ });
  // The repositories' files arrive on their own, and take a row between the others
  await expect(list.getByRole('button', { name: /Migration guide/ })).toBeVisible();
  await fold.focus();
  await page.keyboard.press('ArrowUp');
  await expect(fold).not.toBeFocused();
  await expect(list.locator('button[data-doc-path]:focus')).toHaveCount(1);
  await page.keyboard.press('ArrowDown');
  await expect(fold).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(fold).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('ArrowDown');
  await expect(list.locator('button[data-doc-path="PLAN.md"]')).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(fold).toBeFocused();

  refreshed = true;
  const refetch = page.waitForResponse('**/api/workspace/demo/documents/catalog');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await refetch;
  await expect(list.locator('button[data-doc-path=".claude/agents/review.md"]')).toBeVisible();
  await expect(fold).toHaveAttribute('aria-expanded', 'true');
  await expect(list.locator('button[data-doc-path="PLAN.md"]')).toBeVisible();
});

test('opens the AI group when an artifact search matches a skill', async ({ page }) => {
  await page.goto('/#/workspaces/demo/documents');
  const list = artifactsList(page);
  const search = page.getByRole('searchbox');
  const fold = list.getByRole('button', { name: /^For the AI/ });
  const result = list.getByRole('button', { name: /Explain on the Board.*Skill/ });
  await expect(fold).toHaveText(/For the AI 3/);
  for (const term of ['Explain on the Board', 'SKILL.md', '.claude/skills/explain/SKILL.md']) {
    await search.fill(term);
    await expect(fold).toHaveAttribute('aria-expanded', 'true');
    await expect(fold).toHaveText(/For the AI 0/);
    await expect(result).toHaveCount(1);
    await expect(result).toBeVisible();
    await expect(list.getByText('Found 0', { exact: true })).toBeVisible();
  }
  await result.click();
  await expect(page.locator('[data-documents-reader]').getByRole('heading', { name: 'Explain on the Board' })).toBeVisible();
});

test('Jump to finds one Skill under For the AI and opens it in the reader', async ({ page }) => {
  await page.goto('/#/workspaces/demo/documents');
  await expect(page.locator('header').first().getByRole('button', { name: 'Find', exact: true })).toBeVisible();
  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog', { name: 'Jump to a workspace or page' });
  const result = dialog.getByRole('group', { name: 'For the AI' }).getByRole('option', { name: /Explain on the Board.*Skill/ });
  for (const term of ['Explain on the Board', 'SKILL.md', '.claude/skills/explain/SKILL.md']) {
    await dialog.getByRole('combobox').fill(term);
    await expect(dialog.getByRole('option')).toHaveCount(1);
    await expect(result).toBeVisible();
  }
  await result.click();
  const reader = page.getByRole('region', { name: 'Reader', exact: true });
  await expect(reader.getByRole('heading', { name: 'Explain on the Board' })).toBeVisible();
  await expect(reader.getByText('.claude/skills/explain/SKILL.md', { exact: true })).toBeVisible();
  await expect(reader.getByRole('heading', { name: 'The document body' })).toBeVisible();
});

for (const action of ['follow a link to', 'search for'] as const) {
  test(`reveals an AI file in the closed reader fold when you ${action} it`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.route('**/api/workspace/demo/documents/preview?*', route => {
      const path = new URL(route.request().url()).searchParams.get('name');
      const content = path === 'notes/rollout.md'
        ? '# Rollout notes\n\n[Read Claude instructions](../CLAUDE.md)'
        : path === 'CLAUDE.md' ? '@AGENTS.md\n\nRead the migration notes.' : '# Workspace instructions';
      return route.fulfill({ json: { name: path, kind: 'markdown', content } });
    });
    await page.goto('/#/workspaces/demo/documents');
    await artifactsList(page).locator('button[data-doc-path="notes/rollout.md"]').first().click();
    const rail = page.getByRole('navigation', { name: 'Artifact navigation' });
    const fold = rail.getByRole('button', { name: /^For the AI/ });
    await fold.click();
    await fold.click();
    await expect(fold).toHaveAttribute('aria-expanded', 'false');

    const row = rail.locator('button[data-doc-nav-path="AGENTS.md"]');
    if (action === 'follow a link to') {
      const reader = page.locator('[data-documents-reader]');
      await reader.getByRole('link', { name: 'Read Claude instructions' }).click();
      await expect(reader.getByRole('heading', { name: 'Also for Claude Code', exact: true })).toBeVisible();
      await expect(row).toHaveAttribute('aria-current', 'page');
    } else {
      await page.getByRole('searchbox').fill('CLAUDE.md');
      await expect(row).toBeVisible();
    }
  });
}

test('removes a deleted repo artifact after the Board regains window focus', async ({ page }) => {
  let exists = true;
  let requests = 0;
  await page.route('**/api/workspace/demo/documents/repo-recent', route => {
    requests += 1;
    return route.fulfill({ json: { items: exists ? [recent] : [] } });
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#/workspaces/demo/board');
  await stepIntoArea(page, /^Artifacts/);
  const area = board(page).locator('#board-area');
  const card = area.getByText('Migration guide', { exact: true });
  await expect(card).toBeVisible();
  const before = requests;
  exists = false;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(card).toHaveCount(0);
  expect(requests).toBe(before + 1);
  await expect(area.getByText('Rollout notes', { exact: true })).toBeVisible();
});

test('names the Jump to group Artifacts and shows the Plan description with its filename on hover', async ({ page }) => {
  await page.goto('/#/workspaces/demo/board');
  await expect(page.locator('header').first().getByRole('button', { name: 'Find', exact: true })).toBeVisible();
  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog', { name: 'Jump to a workspace or page' });
  await dialog.getByRole('combobox').fill('PLAN');
  const group = dialog.getByRole('group', { name: `Artifacts in ${workspace.name}` });
  const option = group.getByRole('option', { name: /Plan/ });
  await expect(option).toBeVisible();
  await expect(option).toContainText('The checkpoints and steps of this work. You also see it on the Board.');
  await expect(option.locator('[title="PLAN.md"]')).toBeVisible();
  await expect(group.getByRole('option', { name: new RegExp(`^${workspace.branchName}\\b`) })).toHaveCount(0);
});

test('shows recent repository artifacts and excludes AI files on the Board', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#/workspaces/demo/board');
  await viewAtRest(page);
  await expect(node(page, 'files:workspace').getByRole('button', { name: /^Artifacts 2/ })).toBeVisible();
  await stepIntoArea(page, /^Artifacts/);
  const area = board(page).locator('#board-area');
  await expect(area.getByText('Migration guide', { exact: true })).toBeVisible();
  await expect(area.getByText(/MIGRATION\.md/).first()).toBeVisible();
  await expect(area.getByText('Rollout notes', { exact: true })).toBeVisible();
  await expect(area.getByText(/PLAN\.md|contextspace-knowledge\.md|AGENTS\.md|SKILL\.md/)).toHaveCount(0);
  await area.getByText('Migration guide', { exact: true }).click();
  await expect(page.locator('[data-board-reader]').getByRole('heading', { name: 'The document body' })).toBeVisible();
});

const many = Array.from({ length: 14 }, (_, index) => markdown(`notes/note-${String(index + 1).padStart(2, '0')}.md`, `Note ${index + 1}`));

test('focuses the Artifacts list when opening Board overflow with Enter and no reader', async ({ page }) => {
  await routeArtifacts(page, () => [...items, ...many]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#/workspaces/demo/board');
  await stepIntoArea(page, /^Artifacts/);
  const more = page.getByRole('button', { name: /^Open Artifacts to see \d+ more$/ }).first();
  await expect(more).toBeVisible();
  await more.press('Enter');

  const list = artifactsList(page);
  await expect(list).toBeVisible();
  await expect(list.and(page.locator(':focus')).or(list.locator(':focus'))).toBeVisible();
});

test('opens the Artifacts list from the Board overflow with a reader already open', async ({ page }) => {
  await routeArtifacts(page, () => [...items, ...many]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#/workspaces/demo/documents');
  const rollout = artifactsList(page).locator('button[data-doc-path="notes/rollout.md"]').first();
  await rollout.click();
  const reader = page.locator('[data-documents-reader]');
  await expect(reader).toBeVisible();
  await openPlace(page, 'Plan');
  await stepIntoArea(page, /^Artifacts/);
  const more = page.getByRole('button', { name: /^Open Artifacts to see \d+ more$/ }).first();
  await expect(more).toBeVisible();
  await more.click();
  await expect(page).toHaveURL(/#\/workspaces\/demo\/documents$/);
  await expect(reader).toHaveCount(0);
  await expect(artifactsList(page)).toBeVisible();
  await expect(rollout).toBeVisible();
  await expect(rollout).toBeFocused();
});
