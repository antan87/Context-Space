import { expect, test } from './fixtures';
import { planFile } from './planData';

import { boardAlone } from './workspaceMenu';
const workspace = {
  id: 'invoice',
  branchName: 'invoice',
  name: 'Invoice currency',
  repos: ['ledger-sdk'],
  assistants: [],
  workspacePath: '/lab/invoice',
  createdAt: '2026-12-01T12:00:00Z',
};

const rolloutPath = 'notes/currency-rollout.md';
const checklistPath = 'notes/release-checklist.md';
const legacyPath = 'notes/legacy-notes.md';
const migrationPath = 'docs/MIGRATION.md';

const makeRow = (
  path: string,
  title: string,
  extra: { author?: string; updatedBy?: string; modifiedAt?: string; excerpt?: string } = {},
) => ({
  path,
  title,
  name: path.split('/').at(-1),
  folder: path.split('/').slice(0, -1).join('/'),
  kind: 'markdown',
  modifiedAt: extra.modifiedAt ?? '2026-12-04T10:00:00Z',
  excerpt: extra.excerpt ?? 'A preview of the work',
  size: 180,
  ...(extra.author ? { author: extra.author } : {}),
  ...(extra.updatedBy ? { updatedBy: extra.updatedBy } : {}),
});

const migrationRow = {
  ...makeRow(migrationPath, 'Migrating to ledger-sdk 0.11', {
    author: 'codex',
    excerpt: 'Invoices take an optional currency (EUR, USD or SEK).',
  }),
  repo: 'ledger-sdk',
  repoPath: '/lab/ledger-sdk',
};

test.use({ workspacesData: [[workspace], { option: true }], viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ page }) => {
  await page.routeWebSocket('**/ws/**', () => {});
  await page.route('**/api/workspace/invoice/plan', (route) => route.fulfill({ json: planFile() }));
  await page.route('**/api/workspace/invoice/documents/catalog', (route) => route.fulfill({
    json: {
      items: [
        makeRow(rolloutPath, 'Currency rollout notes', {
          author: 'claude',
          excerpt: 'Service accepts EUR (default), USD, SEK.',
        }),
        makeRow(checklistPath, 'Currency release checklist', {
          author: 'user',
          modifiedAt: '2026-12-06T11:50:00Z',
          excerpt: 'Confirm finance export handles SEK before tagging 0.11.0.',
        }),
        makeRow(legacyPath, 'Legacy invoice notes', {
          excerpt: 'Older notes imported without a recorded author.',
        }),
        makeRow('AGENTS.md', 'Invoice currency', { author: 'contextspace' }),
        makeRow('CLAUDE.md', 'Claude', { author: 'contextspace' }),
        makeRow('contextspace-knowledge.md', 'Workspace Knowledge — feat/invoice-currency'),
        { ...makeRow('PLAN.md', 'Plan'), excerpt: 'Ship currency support end to end.' },
      ],
      folders: [{ path: 'notes', name: 'notes', parent: '' }],
      recent: [checklistPath, rolloutPath],
    },
  }));
  await page.route('**/api/workspace/invoice/documents/repo-recent', (route) => route.fulfill({
    json: { items: [migrationRow] },
  }));
  await page.route('**/api/workspace/invoice/documents/repo-search?*', (route) => {
    const q = (new URL(route.request().url()).searchParams.get('q') ?? '').toLowerCase();
    const matched = ['currency', 'codex', 'migration', 'ledger'].some((k) => q.includes(k));
    return route.fulfill({ json: { items: matched ? [migrationRow] : [] } });
  });
  await page.route('**/api/workspace/invoice/documents/preview?*', (route) => {
    const url = new URL(route.request().url());
    const name = url.searchParams.get('name');
    const repo = url.searchParams.get('repo');
    if (repo === 'ledger-sdk' && name === migrationPath) {
      return route.fulfill({
        json: {
          name,
          title: 'Migrating to ledger-sdk 0.11',
          kind: 'markdown',
          author: 'codex',
          modifiedAt: '2026-12-04T10:00:00Z',
          content: '# Migrating to ledger-sdk 0.11\n\nPass optional currency.',
        },
      });
    }
    if (name === rolloutPath) {
      return route.fulfill({
        json: {
          name,
          title: 'Currency rollout notes',
          kind: 'markdown',
          author: 'claude',
          modifiedAt: '2026-12-04T10:00:00Z',
          content: '# Currency rollout notes\n\nService accepts EUR (default), USD, SEK.',
        },
      });
    }
    if (name === checklistPath) {
      return route.fulfill({
        json: {
          name,
          title: 'Currency release checklist',
          kind: 'markdown',
          author: 'user',
          modifiedAt: '2026-12-06T11:50:00Z',
          content: '# Currency release checklist\n\nConfirm finance export handles SEK.',
        },
      });
    }
    if (name === legacyPath) {
      return route.fulfill({
        json: {
          name,
          title: 'Legacy invoice notes',
          kind: 'markdown',
          modifiedAt: '2026-12-04T10:00:00Z',
          content: '# Legacy invoice notes\n\nOlder notes.',
        },
      });
    }
    return route.fulfill({
      json: { name, kind: 'markdown', author: 'contextspace', content: '# Instructions' },
    });
  });
});

test('shows consistent authors across Artifacts cards, Reader, Board card, Board Reader, and Jump to, and omits unknown authors', async ({ page }) => {
  await page.goto('/#/workspaces/invoice/documents');
  const docs = page.getByRole('region', { name: 'Artifacts', exact: true });
  await expect(docs).toBeVisible();

  // Artifacts cards show By Claude, By you, By Codex, labeled edited times, and omit author on legacy note
  const rolloutCard = docs.locator(`[data-doc-path="${rolloutPath}"]`);
  await expect(rolloutCard).toContainText('By Claude');
  await expect(rolloutCard).toContainText(/edited /);

  const checklistCard = docs.locator(`[data-doc-path="${checklistPath}"]`);
  await expect(checklistCard).toContainText('By you');

  const legacyCard = docs.locator(`[data-doc-path="${legacyPath}"]`);
  await expect(legacyCard).toBeVisible();
  await expect(legacyCard.locator('[data-artifact-author]')).toHaveCount(0);

  const repoCard = docs.locator(`[data-doc-path="${migrationPath}"]`);
  await expect(repoCard).toContainText('By Codex');

  // Searching by author filters accurately
  const search = docs.getByPlaceholder('Search by title, author or path');
  await search.fill('claude');
  await expect(docs.locator('[data-doc-card-section="search"] [data-artifact-title]')).toHaveText(['Currency rollout notes']);
  await search.fill('codex');
  await expect(docs.locator('[data-doc-card-section="repository"] [data-artifact-title]')).toHaveText(['Migrating to ledger-sdk 0.11']);
  await search.fill('');

  // Artifacts Reader shows author, edited date with calendar date, and file path
  await rolloutCard.click();
  const reader = docs.getByRole('region', { name: 'Document reader' });
  await expect(reader.locator('[data-reader-meta]')).toContainText('By Claude');
  await expect(reader.locator('[data-reader-meta]')).toContainText(/edited .*\(Dec 4(, \d{4})?\)/);
  await expect(reader.locator('[data-reader-meta]')).toContainText(rolloutPath);

  // Unattributed artifact omits author honestly in Reader
  await reader.getByRole('button', { name: 'Legacy invoice notes' }).click();
  await expect(reader.locator('[data-reader-meta] [data-artifact-author]')).toHaveCount(0);
  await expect(reader.locator('[data-reader-meta]')).toContainText(/Edited .*\(Dec 4(, \d{4})?\)/);

  // Board Artifacts card + Board Reader click-through
  await page.goto('/#/workspaces/invoice/board');
  await boardAlone(page);
  const boardCard = page.locator('[data-board-artifacts]');
  await expect(boardCard).toContainText(/Artifacts\s*4/);
  await expect(boardCard).toContainText('All artifacts');
  await expect(boardCard).toContainText('+ 3 for the AI (Plan, Knowledge, AI instructions)');
  await expect(boardCard.locator(`[data-path="${rolloutPath}"]`)).toContainText('By Claude');
  await expect(boardCard.locator(`[data-path="${checklistPath}"]`)).toContainText('By you');

  await boardCard.locator(`[data-path="${rolloutPath}"]`).click();
  const boardReader = page.locator('[data-board-reader]');
  await expect(boardReader.locator('[data-reader-meta]')).toContainText('By Claude');
  await expect(boardReader.locator('[data-reader-meta]')).toContainText(/edited .*\(Dec 4(, \d{4})?\)/);
  await expect(boardReader.locator('[data-reader-meta]')).toContainText(rolloutPath);
  await page.keyboard.press('Escape');

  // Jump to shows consistent authors, omits unknown on Plan/Knowledge, and unconditionally checks merged AI instructions
  await page.keyboard.press('Control+k');
  const jump = page.getByRole('dialog', { name: 'Jump to a workspace or page' });
  await jump.getByRole('combobox').fill('currency');
  await expect(jump.getByRole('option', { name: /Currency rollout notes/ })).toContainText('By Claude');
  await expect(jump.getByRole('option', { name: /Currency release checklist/ })).toContainText('By you');
  await expect(jump.getByRole('option', { name: /Migrating to ledger-sdk 0\.11/ })).toContainText('By Codex');

  await jump.getByRole('combobox').fill('CLAUDE.md');
  const aiInstructionsOpt = jump.getByRole('option', { name: /AI instructions/ });
  await expect(aiInstructionsOpt).toBeVisible();
  await expect(aiInstructionsOpt).toContainText('By ContextSpace');
});

test('omits merged AI instructions byline when AGENTS.md and CLAUDE.md disagree on authorship', async ({ page }) => {
  await page.route('**/api/workspace/invoice/documents/catalog', (route) => route.fulfill({
    json: {
      items: [
        makeRow('AGENTS.md', 'Invoice currency', { author: 'claude' }),
        makeRow('CLAUDE.md', 'Claude', { author: 'user' }),
      ],
      folders: [],
      recent: [],
    },
  }));
  await page.route('**/api/workspace/invoice/documents/repo-recent', (route) => route.fulfill({ json: { items: [] } }));
  await page.route('**/api/workspace/invoice/documents/preview?*', (route) => {
    const name = new URL(route.request().url()).searchParams.get('name');
    return route.fulfill({
      json: {
        name,
        kind: 'markdown',
        author: name === 'CLAUDE.md' ? 'user' : 'claude',
        modifiedAt: '2026-12-04T10:00:00Z',
        content: name === 'CLAUDE.md' ? 'Extra Claude rules.' : '# Invoice currency\n\nBase rules.',
      },
    });
  });

  await page.goto('/#/workspaces/invoice/documents');
  const docs = page.getByRole('region', { name: 'Artifacts', exact: true });
  await docs.getByRole('button', { name: /For the AI/ }).click();
  const card = docs.locator('[data-doc-path="AGENTS.md"]');
  await expect(card).toBeVisible();
  await expect(card.locator('[data-artifact-author]')).toHaveCount(0);

  await card.click();
  const reader = docs.getByRole('region', { name: 'Document reader' });
  await expect(reader).toContainText('Extra Claude rules.');
  await expect(reader.locator('[data-reader-meta] [data-artifact-author]')).toHaveCount(0);

  // Jump to must also omit the byline when AGENTS.md and CLAUDE.md disagree
  await page.keyboard.press('Control+k');
  const jump = page.getByRole('dialog', { name: 'Jump to a workspace or page' });
  await jump.getByRole('combobox').fill('CLAUDE.md');
  const aiInstructionsOpt = jump.getByRole('option', { name: /AI instructions/ });
  await expect(aiInstructionsOpt).toBeVisible();
  await expect(aiInstructionsOpt.locator('[data-artifact-author]')).toHaveCount(0);
});

test('keeps author, edit date, and search prompt legible at 420px mobile width without horizontal overflow', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 844 });
  await page.goto('/#/workspaces/invoice/documents');
  const docs = page.getByRole('region', { name: 'Artifacts', exact: true });
  await expect(docs.locator(`[data-doc-path="${rolloutPath}"]`)).toContainText('By Claude');
  await expect(docs.locator(`[data-doc-path="${checklistPath}"]`)).toContainText('By you');

  const listOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(listOverflow).toBe(false);

  await docs.locator(`[data-doc-path="${rolloutPath}"]`).click();
  const meta = docs.locator('[data-reader-meta]');
  await expect(meta).toBeVisible();
  await expect(meta).toContainText('By Claude');
  await expect(meta).toContainText(/edited .*\(Dec 4(, \d{4})?\)/);
  const box = await meta.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeGreaterThan(260);
  const readerOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(readerOverflow).toBe(false);
});

test('shows distinct editor alongside original author on card, Reader, and Board without overwriting who wrote it', async ({ page }) => {
  await page.route('**/api/workspace/invoice/documents/catalog', (route) => route.fulfill({
    json: {
      items: [
        makeRow(rolloutPath, 'Currency rollout notes', {
          author: 'claude',
          updatedBy: 'user',
          modifiedAt: '2026-12-06T11:50:00Z',
          excerpt: 'Service accepts EUR (default), USD, SEK.',
        }),
      ],
      folders: [{ path: 'notes', name: 'notes', parent: '' }],
      recent: [rolloutPath],
    },
  }));
  await page.route('**/api/workspace/invoice/documents/repo-recent', (route) => route.fulfill({ json: { items: [] } }));
  await page.route('**/api/workspace/invoice/documents/preview?*', (route) => route.fulfill({
    json: {
      name: rolloutPath,
      title: 'Currency rollout notes',
      kind: 'markdown',
      author: 'claude',
      updatedBy: 'user',
      modifiedAt: '2026-12-06T11:50:00Z',
      content: '# Currency rollout notes\n\nEdited by human.',
    },
  }));

  await page.goto('/#/workspaces/invoice/documents');
  const docs = page.getByRole('region', { name: 'Artifacts', exact: true });
  const card = docs.locator(`[data-doc-path="${rolloutPath}"]`);
  await expect(card).toContainText('By Claude');
  await expect(card).toContainText(/edited by you /);

  await card.click();
  const meta = docs.locator('[data-reader-meta]');
  await expect(meta).toContainText('By Claude');
  await expect(meta).toContainText(/edited by you .*\(Dec 6(, \d{4})?\)/);

  await page.goto('/#/workspaces/invoice/board');
  await boardAlone(page);
  const boardCard = page.locator('[data-board-artifacts]');
  await expect(boardCard.locator(`[data-path="${rolloutPath}"]`)).toContainText('By Claude');
  await expect(boardCard.locator(`[data-path="${rolloutPath}"]`)).toContainText(/edited by you /);
});
