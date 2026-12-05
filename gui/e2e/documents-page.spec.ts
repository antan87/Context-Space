import AxeBuilder from '@axe-core/playwright';
import { expect, test } from './fixtures';
import type { Locator, Page } from '@playwright/test';
import { serve } from '@hono/node-server';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { frame, PING, PICTURE, STREAM_HEAD, terminal } from './boardHelpers';
import { checkpoint, planFile, step } from './planData';

const readerOf = (docs: Locator) => docs.locator('[data-documents-reader]');
const navRail = (docs: Locator) => docs.locator('[data-documents-nav-rail]');
const navFile = (docs: Locator, path: string) => navRail(docs).locator(`button[data-doc-nav-path="${path}"]`);
const aiFold = (docs: Locator) => docs.locator('section[aria-label="Artifacts list"]').getByRole('button', { name: 'For the AI', exact: true });
/** PLAN.md, AGENTS.md and the other files for the AI sit in the folded "For the AI" group: unfold it, then return the card. */
async function aiCard(docs: Locator, path = 'PLAN.md') {
  const fold = aiFold(docs);
  if (await fold.getAttribute('aria-expanded') === 'false') await fold.click();
  await expect(fold).toHaveAttribute('aria-expanded', 'true');
  return docs.locator(`button[data-doc-path="${path}"]`).last();
}

const OLD = {
  id: 'old',
  branchName: 'old',
  name: 'Archived Canvas',
  description: 'Finished earlier',
  mode: 'in-place',
  repos: ['/dev/api'],
  assistants: [],
  workspacePath: '/ws/old',
  createdAt: '2026-06-01T00:00:00.000Z',
  archivedAt: '2026-09-28T10:00:00.000Z',
  archive: { archivedAt: '2026-09-28T10:00:00.000Z', previousMode: 'in-place', parked: false, repos: [] },
};

const DEMO = {
  id: 'demo',
  branchName: 'demo',
  name: 'New canvas interaction',
  description: 'Folders and previews',
  mode: 'worktree',
  repos: ['/dev/NexusFlow'],
  assistants: [],
  workspacePath: '/ws/demo',
  createdAt: '2026-11-01T00:00:00.000Z',
};

const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

function buildSampleCatalog(overrides: { extraItems?: Array<Record<string, unknown>> } = {}) {
  const items = [
    {
      path: 'PLAN.md',
      name: 'PLAN.md',
      folder: '',
      kind: 'markdown',
      size: 1420,
      modifiedAt: hoursAgo(1),
      title: 'New canvas interaction',
      excerpt: 'One board where people and AIs keep the plan, documents, pictures, and commits together.',
      evidence: false,
    },
    {
      path: 'AGENTS.md',
      name: 'AGENTS.md',
      folder: '',
      kind: 'markdown',
      size: 980,
      modifiedAt: hoursAgo(4),
      title: 'Workspace agent guide',
      excerpt: 'Repos, plan rules, lessons from earlier sessions, and where to look.',
      evidence: false,
    },
    {
      path: 'design/plans/workspace-db.md',
      name: 'workspace-db.md',
      folder: 'design/plans',
      kind: 'markdown',
      size: 2100,
      modifiedAt: hoursAgo(2),
      title: 'Workspace database in SQLite',
      excerpt: 'Board data moves to SQLite so concurrent edits never collide.',
      evidence: false,
    },
    {
      path: 'design/mocks/documents.html',
      name: 'documents.html',
      folder: 'design/mocks',
      kind: 'html',
      size: 3200,
      modifiedAt: hoursAgo(3),
      title: 'Documents by folder mock',
      excerpt: 'Folders first, titles and previews, evidence folded away.',
      evidence: false,
    },
    {
      path: 'board-pictures/root-1440.png',
      name: 'root-1440.png',
      folder: 'board-pictures',
      kind: 'image',
      size: 12_400,
      modifiedAt: hoursAgo(0.5),
      title: 'Root 1440',
      excerpt: '',
      evidence: false,
    },
    {
      path: 'board-pictures/split-1280.png',
      name: 'split-1280.png',
      folder: 'board-pictures',
      kind: 'image',
      size: 11_800,
      modifiedAt: hoursAgo(2.5),
      title: 'Split 1280',
      excerpt: '',
      evidence: false,
    },
    {
      path: 'design/dc1-before.log',
      name: 'dc1-before.log',
      folder: 'design',
      kind: 'text',
      size: 512,
      modifiedAt: hoursAgo(0.2),
      title: 'Dc1 before',
      excerpt: '',
      evidence: true,
    },
    {
      path: 'design/evidence/dc1-run/dc1-report.md',
      name: 'dc1-report.md',
      folder: 'design/evidence/dc1-run',
      kind: 'markdown',
      size: 1800,
      modifiedAt: hoursAgo(0.1),
      title: 'Dc1 report',
      excerpt: '',
      evidence: true,
    },
    ...(overrides.extraItems ?? []),
  ];

  return {
    items,
    folders: [
      {
        path: 'board-pictures',
        name: 'board-pictures',
        parent: '',
        evidence: false,
        summary: 'Pictures of the app, each slice',
        folderCount: 0,
        docCount: 0,
        pictureCount: 2,
        evidenceCount: 0,
      },
      {
        path: 'design',
        name: 'design',
        parent: '',
        evidence: false,
        summary: 'Plans, packets, mocks and the look',
        folderCount: 2,
        docCount: 2,
        pictureCount: 0,
        evidenceCount: 2,
      },
      {
        path: 'design/plans',
        name: 'plans',
        parent: 'design',
        evidence: false,
        summary: 'Reviewed architecture plans',
        folderCount: 0,
        docCount: 1,
        pictureCount: 0,
        evidenceCount: 0,
      },
      {
        path: 'design/mocks',
        name: 'mocks',
        parent: 'design',
        evidence: false,
        summary: '',
        folderCount: 0,
        docCount: 1,
        pictureCount: 0,
        evidenceCount: 0,
      },
      {
        path: 'design/evidence',
        name: 'evidence',
        parent: 'design',
        evidence: true,
        summary: '',
        folderCount: 0,
        docCount: 0,
        pictureCount: 0,
        evidenceCount: 1,
      },
      {
        path: 'design/evidence/dc1-run',
        name: 'dc1-run',
        parent: 'design/evidence',
        evidence: true,
        summary: '',
        folderCount: 0,
        docCount: 0,
        pictureCount: 0,
        evidenceCount: 1,
      },
    ],
    recent: ['PLAN.md', 'design/plans/workspace-db.md', 'design/mocks/documents.html', 'AGENTS.md'],
  };
}

async function mockEmptyRepositoryDocuments(page: Page, wsId: string) {
  await page.route(`**/api/workspace/${wsId}/documents/repo-search?*`, (route) => route.fulfill({ json: { items: [] } }));
  await page.route(`**/api/workspace/${wsId}/documents/repo-recent`, (route) => route.fulfill({ json: { items: [] } }));
}

async function mockCatalogAndPreviews(page: Page, wsId = 'demo', getCatalog = () => buildSampleCatalog()) {
  await page.route(`**/api/workspace/${wsId}/plan`, (route) => route.fulfill({ json: planFile() }));
  await page.route(`**/api/workspace/${wsId}/documents/catalog`, (route) => route.fulfill({ json: getCatalog() }));
  await mockEmptyRepositoryDocuments(page, wsId);
  await page.route(`**/api/workspace/${wsId}/documents/drafts`, (route) => route.fulfill({ json: { drafts: [], retiredRevisions: {} } }));
  await page.route(`**/api/workspace/${wsId}/documents/preview?*`, (route) => {
    const name = new URL(route.request().url()).searchParams.get('name') ?? '';
    if (name.endsWith('.html')) {
      return route.fulfill({
        json: {
          name,
          kind: 'html',
          size: 3200,
          modifiedAt: hoursAgo(3),
          content: '<!doctype html><html><body><h1>Mock Preview</h1><p>Interactive HTML page</p></body></html>',
        },
      });
    }
    return route.fulfill({
      json: {
        name,
        kind: name.endsWith('.md') ? 'markdown' : 'text',
        size: 1420,
        modifiedAt: hoursAgo(1),
        content: `# Live preview for ${name}\n\nDetailed preview body for **${name}**. Read [the SQLite plan](design/plans/workspace-db.md).`,
      },
    });
  });
  await page.route(`**/api/workspace/${wsId}/documents/file?*`, (route) =>
    route.fulfill({ status: 200, contentType: 'image/png', body: PICTURE }),
  );
}

async function expectPlaceholderFits(search: Locator) {
  await expect.poll(() => search.evaluate((el) => {
    const input = el as HTMLInputElement;
    const style = getComputedStyle(input);
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const padLeft = parseFloat(style.paddingLeft) || 0;
    const padRight = parseFloat(style.paddingRight) || 0;
    const available = input.clientWidth - padLeft - padRight;
    if (!ctx) return input.scrollWidth <= input.clientWidth + 1;
    ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const textWidth = ctx.measureText(input.placeholder).width;
    return textWidth <= available + 1 && input.scrollWidth <= input.clientWidth + 1;
  })).toBe(true);
}

async function assertReadableAndPressable(region: Locator) {
  const issues = await region.evaluate((root) => {
    const smallText: string[] = [];
    const smallTargets: string[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const el = node.parentElement;
      if (!el || !node.textContent?.trim()) continue;
      const style = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      if (style.display === 'none' || style.visibility === 'hidden' || !r.width || !r.height || el.closest('.sr-only')) continue;
      let scale = 1;
      for (let ancestor: Element | null = el; ancestor; ancestor = ancestor.parentElement) {
        const transform = getComputedStyle(ancestor).transform;
        if (transform !== 'none') scale *= new DOMMatrixReadOnly(transform).a;
      }
      const px = parseFloat(style.fontSize) * scale;
      if (px < 11.95) smallText.push(`${px.toFixed(1)}px "${node.textContent.trim().slice(0, 24)}"`);
    }
    for (const control of root.querySelectorAll<HTMLElement>('button, a[href], input, [role="button"]')) {
      const style = getComputedStyle(control);
      if (style.display === 'none' || style.visibility === 'hidden' || control.closest('[hidden], [inert]')) continue;
      if (control.tagName === 'A' && style.display === 'inline') continue;
      const r = control.getBoundingClientRect();
      if (!r.width && !r.height) continue;
      if (r.width < 23.95 || r.height < 23.95) {
        const label = control.getAttribute('aria-label') || control.textContent?.trim() || control.tagName;
        smallTargets.push(`${Math.round(r.width)}x${Math.round(r.height)} "${label.slice(0, 30)}"`);
      }
    }
    return { smallText, smallTargets };
  });
  expect(issues.smallText, `text < 12px: ${issues.smallText.join(', ')}`).toEqual([]);
  expect(issues.smallTargets, `target < 24px: ${issues.smallTargets.join(', ')}`).toEqual([]);
}

const docsRegion = (page: Page) => page.getByRole('region', { name: 'Artifacts', exact: true });
const workspaceNav = (page: Page) => page.getByRole('navigation', { name: 'Workspace' });

test.describe('Documents page', () => {
  test.use({
    workspacesData: [[DEMO, OLD], { option: true }],
    viewport: { width: 1440, height: 900 },
  });

  test('navigates via Docs rail, renders Changed lately, folders, doc cards, and folds evidence until Show them', async ({ page }) => {
    await mockCatalogAndPreviews(page);
    await page.goto('/#/workspaces/demo/overview');
    await workspaceNav(page).getByRole('link', { name: 'Artifacts', exact: true }).click();
    await expect(page).toHaveURL(/#\/workspaces\/demo\/documents$/);
    await expect(workspaceNav(page).getByRole('link', { name: 'Artifacts', exact: true })).toHaveAttribute('aria-current', 'page');

    const docs = docsRegion(page);
    await expect(docs).toBeVisible();
    await expect(docs.getByRole('heading', { name: 'Artifacts', exact: true })).toBeVisible();
    await expect(docs.getByRole('heading', { name: /Changed lately/ })).toBeVisible();
    const changedLately = docs.getByRole('heading', { name: /Changed lately/ }).locator('xpath=..');
    await expect(changedLately.locator('button[data-doc-path="design/plans/workspace-db.md"]')).toBeVisible();
    await expect(changedLately.locator('button[data-doc-path="PLAN.md"]')).toHaveCount(0);
    await expect(docs.getByRole('button', { name: /New canvas interaction/ })).toHaveCount(0);
    await (await aiCard(docs)).click();
    await expect(readerOf(docs).getByRole('heading', { name: 'Plan', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');

    // Folder cards with summary and non-zero counts
    const designCard = docs.getByRole('button', { name: /^design\b/ });
    await expect(designCard).toContainText('Plans, packets, mocks and the look');
    await expect(designCard).toContainText('2 folders · 2 documents');

    // Navigate into design/
    await designCard.click();
    const crumbs = docs.getByRole('navigation', { name: 'Breadcrumbs' });
    await expect(crumbs.getByRole('button', { name: 'All folders' })).toBeVisible();
    await expect(crumbs.getByRole('button', { name: 'design' })).toHaveAttribute('aria-current', 'page');

    // design/evidence is folded by default
    await expect(docs.getByRole('button', { name: /^evidence/ })).toHaveCount(0);
    await expect(docs.getByText(/Evidence and logs/)).toBeVisible();
    await expect(docs.getByText(/2 files/)).toBeVisible();

    await docs.getByRole('button', { name: 'Show them', exact: true }).click();
    await expect(docs.getByRole('button', { name: 'Hide', exact: true })).toBeVisible();
    await expect(docs.getByRole('button', { name: /^evidence\b/ })).toBeVisible();
    await expect(docs.getByRole('button', { name: /Dc1 before/ })).toBeVisible();

    await assertReadableAndPressable(docs);
  });

  test('shows full search placeholder at 1440px, clears search on breadcrumb click, and preserves focus through internal reader links', async ({ page }) => {
    let catalog = buildSampleCatalog();
    await mockCatalogAndPreviews(page, 'demo', () => catalog);
    await page.goto('/#/workspaces/demo/documents');
    const docs = docsRegion(page);

    const search = docs.getByPlaceholder('Find an artifact by title, words or path');
    await expect(search).toBeVisible();
    await expectPlaceholderFits(search);

    // Search inside a subfolder, then click a breadcrumb -> exits search and navigates cleanly
    await docs.getByRole('button', { name: /^design\b/ }).click();
    await search.fill('SQLite');
    await expect(docs.getByRole('heading', { name: /Found 1/ })).toBeVisible();
    await assertReadableAndPressable(docs);

    await docs.getByRole('navigation', { name: 'Breadcrumbs' }).getByRole('button', { name: 'All folders' }).click();
    await expect(search).toHaveValue('');
    await expect(docs.getByRole('heading', { name: /Changed lately/ })).toBeVisible();

    // Open PLAN.md in reader, follow internal Markdown link, and Escape returns focus to original opener
    const planCard = (await aiCard(docs));
    await planCard.click();

    const reader = docs.locator('[data-documents-reader]');
    await expect(reader).toBeVisible();
    await assertReadableAndPressable(docs);
    await reader.getByRole('link', { name: 'the SQLite plan' }).click();
    await expect(reader).toContainText('Live preview for design/plans/workspace-db.md');

    // Background refetch updating mtime of the currently open reader document keeps it mounted without flashing
    catalog = {
      ...catalog,
      items: catalog.items.map((item) =>
        item.path === 'design/plans/workspace-db.md' ? { ...item, modifiedAt: new Date().toISOString() } : item,
      ),
    };
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(reader).toContainText('Live preview for design/plans/workspace-db.md');

    await page.keyboard.press('Escape');
    await expect(reader).toHaveCount(0);
    await expect(planCard).toBeFocused();
  });

  for (const expanded of [false, true]) {
    test(`Ask in CLI shows and prefills chat from the ${expanded ? 'expanded editor' : 'inline reader'}`, async ({ page }) => {
      const sent: string[] = [];
      const claudeTerm = { ...terminal, target: 'claude', label: 'claude' };
      await page.addInitScript(() => {
        localStorage.setItem('contextspace_chat_layout_v1', JSON.stringify({ hidden: true, percent: 48 }));
      });
      await page.route('**/api/terminals/bootstrap', (route) => route.fulfill({ json: { token: 'test-token', expiresAt: Date.now() + 300_000 } }));
      await page.route('**/api/terminals/running', (route) => route.fulfill({ json: { terminals: [claudeTerm] } }));
      await page.route('**/api/terminals/demo/status', (route) => route.fulfill({
        json: { available: true, sessions: [claudeTerm], targets: [{ id: 'claude', name: 'Claude', available: true, reason: null }] },
      }));
      await page.routeWebSocket('**/ws/terminal', (socket) => {
        socket.onMessage((msg) => {
          const parsed = JSON.parse(String(msg));
          if (parsed.type === 'attach') {
            socket.send(JSON.stringify({ type: 'ready', terminal: claudeTerm, truncated: false }));
            socket.send(JSON.stringify({ type: 'replayed' }));
          } else if (parsed.type === 'input' && typeof parsed.data === 'string') {
            sent.push(parsed.data);
          }
        });
      });
      if (expanded) await createMutableDocsStore().install(page);
      else await mockCatalogAndPreviews(page);
      await page.goto('/#/workspaces/demo/documents');

      const docs = docsRegion(page);
      const reader = readerOf(docs);
      const overlay = page.getByTestId('document-viewer-expanded');
      const title = expanded ? 'draft-ask.md' : 'PLAN.md';
      const draft = '# In progress beside chat';
      if (expanded) {
        await docs.getByTestId('new-document-button').click();
        const create = page.getByRole('dialog', { name: 'New document' });
        await create.getByLabel('File name').fill(title);
        await create.getByRole('button', { name: 'Create & edit' }).click();
        await reader.getByRole('button', { name: 'Expand document' }).click();
        await overlay.getByTestId('document-editor').locator('textarea').fill(draft);
        await overlay.getByRole('button', { name: 'Ask in CLI' }).click();
      } else {
        await (await aiCard(docs)).click();
        await reader.getByRole('button', { name: 'Ask in CLI' }).click();
      }

      await expect(page).toHaveURL(/#\/workspaces\/demo\/documents$/);
      const chat = page.getByRole('region', { name: 'CLI Chat', exact: true });
      await expect(chat).toBeVisible();
      await expect.poll(() => sent.join('')).toContain(`About ${title}`);
      await expect(overlay).toHaveCount(0);
      await expect(reader).toBeVisible();
      if (expanded) {
        await expect(reader.getByTestId('document-editor').locator('textarea')).toHaveValue(draft);
        await expect(chat.locator('.xterm-helper-textarea')).toBeFocused();
      }
    });
  }

  test('steps into folders, loads 16:9 pictures, and navigates back via breadcrumbs', async ({ page }) => {
    await mockCatalogAndPreviews(page);
    await page.goto('/#/workspaces/demo/documents');
    const docs = docsRegion(page);

    await docs.getByRole('button', { name: /board-pictures/ }).click();
    const crumbs = docs.getByRole('navigation', { name: 'Breadcrumbs' });
    await expect(crumbs.getByRole('button', { name: 'board-pictures' })).toHaveAttribute('aria-current', 'page');

    const picsHeading = docs.getByRole('heading', { name: /Pictures/ });
    await expect(picsHeading).toBeVisible();
    const img = docs.locator('img').first();
    await expect(img).toBeVisible();
    await expect.poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);

    await crumbs.getByRole('button', { name: 'All folders' }).click();
    await expect(docs.getByRole('heading', { name: /Changed lately/ })).toBeVisible();
    await expect(crumbs.getByRole('button', { name: 'All folders' })).toHaveAttribute('aria-current', 'page');
  });

  test('opens documents in one click with full-width cards and persistent navigation', async ({ page }) => {
    await mockCatalogAndPreviews(page);
    await page.goto('/#/workspaces/demo/documents');
    const docs = docsRegion(page);
    const list = docs.locator('section[aria-label="Artifacts list"]');
    const planCard = (await aiCard(docs));
    await expect(planCard).toBeVisible();
    await expect(readerOf(docs)).toHaveCount(0);
    await expect(navRail(docs)).toHaveCount(0);
    const [pageBox, listBox] = await Promise.all([docs.boundingBox(), list.boundingBox()]);
    expect(listBox!.width).toBeGreaterThan(pageBox!.width - 4);

    await planCard.click();
    const reader = readerOf(docs);
    const rail = navRail(docs);
    await expect(reader.getByRole('heading', { name: 'Live preview for PLAN.md', exact: true })).toBeVisible();
    await expect(reader.getByRole('button', { name: 'Ask in CLI' })).toBeVisible();
    await expect(rail).toBeVisible();
    await expect(navFile(docs, 'PLAN.md')).toHaveAttribute('aria-current', 'page');
    await expect(reader.getByRole('button', { name: 'Open in reader' })).toHaveCount(0);
    const [readerBox, railBox, bodyBox] = await Promise.all([
      reader.boundingBox(), rail.boundingBox(), reader.locator('[data-document-scroll]').boundingBox(),
    ]);
    expect(railBox!.width).toBeGreaterThanOrEqual(250);
    expect(bodyBox!.width).toBeGreaterThan(readerBox!.width * 0.7);
    expect(bodyBox!.x).toBeGreaterThanOrEqual(railBox!.x + railBox!.width - 1);

    await navFile(docs, 'AGENTS.md').click();
    await expect(reader.getByRole('heading', { name: 'Live preview for AGENTS.md', exact: true })).toBeVisible();
    await expect(navFile(docs, 'AGENTS.md')).toHaveAttribute('aria-current', 'page');
    await expect(navFile(docs, 'PLAN.md')).not.toHaveAttribute('aria-current', 'page');

    await rail.getByRole('button', { name: 'Hide artifact navigation' }).click();
    await expect(rail).toBeHidden();
    const showRail = reader.getByRole('button', { name: 'Show artifact navigation' });
    await expect(showRail).toBeFocused();
    await showRail.click();
    await expect(rail).toBeVisible();
    await expect(rail.getByRole('button', { name: 'Hide artifact navigation' })).toBeFocused();
    await expect(reader.getByRole('heading', { name: 'Live preview for AGENTS.md', exact: true })).toBeVisible();

    await rail.getByRole('button', { name: 'Close document' }).click();
    await expect(reader).toHaveCount(0);
    await expect(planCard).toBeFocused();
    await assertReadableAndPressable(docs);

    // Search result, Changed lately, and picture cards all use the same direct route.
    const search = docs.getByRole('searchbox');
    await search.fill('SQLite');
    await docs.locator('button[data-doc-path="design/plans/workspace-db.md"]').click();
    await expect(rail).toContainText('Search results');
    await expect(reader.getByRole('heading', { name: 'Live preview for design/plans/workspace-db.md', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(search).toHaveValue('SQLite');
    await docs.getByRole('button', { name: 'Clear search', exact: true }).click();
    await (await aiCard(docs)).click();
    await expect(reader.getByRole('heading', { name: 'Live preview for PLAN.md', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await docs.getByRole('button', { name: /^board-pictures/ }).click();
    const picture = docs.locator('button[data-doc-path="board-pictures/root-1440.png"]');
    await picture.click();
    await expect(reader.getByRole('img', { name: 'board-pictures/root-1440.png' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(picture).toBeFocused();
  });

  test('header Search while reading with the Wide rail collapsed opens the matching grid and keeps focus', async ({ page }) => {
    await mockCatalogAndPreviews(page);
    await page.goto('/#/workspaces/demo/documents');
    const docs = docsRegion(page);
    const reader = readerOf(docs);
    await (await aiCard(docs)).click();
    await expect(reader.getByRole('heading', { name: 'Live preview for PLAN.md' })).toBeVisible();
    const rail = navRail(docs);
    await expect(rail).toBeVisible();
    await rail.getByRole('button', { name: 'Hide artifact navigation' }).click();
    await expect(rail).toHaveCount(0);

    const search = docs.getByRole('searchbox');
    await search.pressSequentially('S');
    await expect(reader).toHaveCount(0);
    await expect(search).toBeFocused();
    await page.keyboard.type('QLite');
    await expect(search).toHaveValue('SQLite');
    const list = docs.getByRole('region', { name: 'Artifacts list' });
    await expect(list.getByRole('heading', { name: 'Found 1', exact: true })).toBeVisible();
    await expect(list.locator('button[data-doc-path="design/plans/workspace-db.md"]')).toBeVisible();
    await expect(search).toBeFocused();
  });

  test('header Search while reading with the Wide rail visible lists only matches and shows when there are none', async ({ page }) => {
    await mockCatalogAndPreviews(page);
    await page.goto('/#/workspaces/demo/documents');
    const docs = docsRegion(page);
    const reader = readerOf(docs);
    await (await aiCard(docs, 'AGENTS.md')).click();
    await expect(reader.getByRole('heading', { name: 'Live preview for AGENTS.md' })).toBeVisible();
    const rail = navRail(docs);
    await expect(rail).toBeVisible();
    await expect(navFile(docs, 'AGENTS.md')).toBeVisible();

    const search = docs.getByRole('searchbox');
    await search.fill('zzzznotfound');
    await expect(rail.getByText('Search results', { exact: true })).toBeVisible();
    await expect(navFile(docs, 'AGENTS.md')).toHaveCount(0);
    await expect(rail.getByText('No matching artifacts', { exact: true })).toBeVisible();
    await expect(reader.getByRole('heading', { name: 'Live preview for AGENTS.md' })).toBeVisible();

    await search.fill('SQLite');
    await expect(rail.locator('[data-doc-nav-path]')).toHaveCount(1);
    await expect(navFile(docs, 'design/plans/workspace-db.md')).toBeVisible();
    await expect(rail.getByText('No matching artifacts', { exact: true })).toHaveCount(0);
  });

  for (const theme of ['light', 'dark'] as const) {
    test(`Documents cards and reader navigation meet Axe checks in ${theme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme });
      await mockCatalogAndPreviews(page);
      await page.goto('/#/workspaces/demo/documents');
      const docs = docsRegion(page);
      const card = (await aiCard(docs));
      await expect(card).toBeVisible();
      const check = () => new AxeBuilder({ page }).include('[data-documents-page]')
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
      expect((await check()).violations).toEqual([]);

      await card.click();
      await expect(navRail(docs)).toBeVisible();
      await expect(readerOf(docs).getByRole('heading', { name: 'Live preview for PLAN.md', exact: true })).toBeVisible();
      expect((await check()).violations).toEqual([]);
    });
  }

  test('ordinary pictures, PDFs and Office formats show no read-only notice and Office files offer Download directly', async ({ page }) => {
    const ordinary = [
      { path: 'example.png', kind: 'image' },
      { path: 'example.pdf', kind: 'pdf' },
      { path: 'example.docx', kind: 'download' },
      { path: 'example.pptx', kind: 'download' },
    ];
    await mockCatalogAndPreviews(page, 'demo', () => buildSampleCatalog({
      extraItems: ordinary.map(item => ({
        ...item,
        name: item.path,
        folder: '',
        title: item.path,
        size: 100,
        modifiedAt: hoursAgo(1),
        editable: false,
        readOnlyReason: 'Only text, markdown, and HTML documents can be edited directly.',
      })),
    }));
    await page.goto('/#/workspaces/demo/documents');
    const docs = docsRegion(page);
    const reader = readerOf(docs);
    for (const item of ordinary) {
      // Without PLAN.md and AGENTS.md, Changed lately now also lists these files: open the folder card.
      await docs.locator(`button[data-doc-path="${item.path}"]`).last().click();
      await expect(reader).toBeVisible();
      if (item.kind === 'image') {
        await expect(reader.getByRole('img', { name: item.path })).toBeVisible();
      } else if (item.kind === 'pdf') {
        await expect(reader.locator('iframe')).toBeVisible();
      } else {
        const download = reader.getByRole('link', { name: 'Download', exact: true });
        await expect(download).toBeVisible();
        await expect(download).toHaveAttribute('download', item.path);
      }
      await expect(reader.getByTestId('reader-readonly-reason')).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(reader).toHaveCount(0);
    }
  });

  test('searches across folders, refreshes via SSE files event without window focus, and skips fetches while hidden', async ({ page }) => {
    let catalog = buildSampleCatalog();
    let catalogRequests = 0;
    let filesRequests = 0;
    let sseRequests = 0;
    let releaseSse: () => void = () => {};
    let sseReleased = false;
    const sseGate = new Promise<void>((resolve) => {
      releaseSse = () => {
        sseReleased = true;
        resolve();
      };
    });

    await mockCatalogAndPreviews(page, 'demo', () => catalog);
    await page.route('**/api/workspace/demo/documents/catalog', (route) => {
      catalogRequests += 1;
      return route.fulfill({ json: catalog });
    });
    await page.route('**/api/workspace/demo/files', (route) => {
      filesRequests += 1;
      return route.fulfill({ json: { files: [], truncated: false, errors: [] } });
    });
    await page.route('**/api/workspace/demo/screen-events**', async (route) => {
      sseRequests += 1;
      if (sseReleased) {
        return route.fulfill({ status: 200, contentType: 'text/event-stream', body: `${STREAM_HEAD}${PING}` }).catch(() => {});
      }
      await sseGate;
      return route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: `${STREAM_HEAD}${frame('files', { timestamp: new Date().toISOString() }, 'f1')}`,
      }).catch(() => {});
    });

    await page.goto('/#/workspaces/demo/documents');
    const docs = docsRegion(page);
    const search = docs.getByPlaceholder('Find an artifact by title, words or path');
    await search.fill('SQLite');
    await expect(docs.getByRole('heading', { name: /Found 1/ })).toBeVisible();
    await expect(docs.locator('button[data-doc-path="design/plans/workspace-db.md"]')).toBeVisible();
    await expect.poll(() => sseRequests).toBeGreaterThanOrEqual(1);

    // Live SSE files event refreshes catalog in full-width mode (Chat hidden) without dispatching window.focus
    catalog = buildSampleCatalog({
      extraItems: [{
        path: 'design/plans/sqlite-backup.md',
        name: 'sqlite-backup.md',
        folder: 'design/plans',
        kind: 'markdown',
        size: 500,
        modifiedAt: hoursAgo(0.05),
        title: 'SQLite backup guide',
        excerpt: 'Atomic snapshot backups.',
        evidence: false,
      }],
    });
    releaseSse();
    await expect(docs.getByRole('heading', { name: /Found 2/ })).toBeVisible();
    await expect(search).toHaveValue('SQLite');

    // Switching to Board hides DocumentsPage: Board focus invalidation must NOT fetch /documents/catalog while hidden
    await workspaceNav(page).getByRole('link', { name: 'Board', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Board', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Board index' })).toBeVisible();
    await expect.poll(() => filesRequests).toBeGreaterThanOrEqual(1);
    await expect(docs).toBeHidden();

    catalog = buildSampleCatalog({
      extraItems: [
        {
          path: 'design/plans/sqlite-backup.md',
          name: 'sqlite-backup.md',
          folder: 'design/plans',
          kind: 'markdown',
          size: 500,
          modifiedAt: hoursAgo(0.05),
          title: 'SQLite backup guide',
          excerpt: 'Atomic snapshot backups.',
          evidence: false,
        },
        {
          path: 'design/plans/sqlite-wal.md',
          name: 'sqlite-wal.md',
          folder: 'design/plans',
          kind: 'markdown',
          size: 420,
          modifiedAt: hoursAgo(0.02),
          title: 'SQLite WAL notes',
          excerpt: 'Write-ahead log behavior.',
          evidence: false,
        },
      ],
    });
    const catalogBeforeBoardFocus = catalogRequests;
    const filesBeforeBoardFocus = filesRequests;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect.poll(() => filesRequests).toBeGreaterThan(filesBeforeBoardFocus);
    await page.waitForTimeout(150);
    expect(catalogRequests).toBe(catalogBeforeBoardFocus);

    // Returning to Docs refreshes the stale catalog automatically
    await workspaceNav(page).getByRole('link', { name: 'Artifacts', exact: true }).click();
    await expect(docs).toBeVisible();
    await expect.poll(() => catalogRequests).toBeGreaterThan(catalogBeforeBoardFocus);
    await expect(docs.getByRole('heading', { name: /Found 3/ })).toBeVisible();

    await docs.getByRole('button', { name: 'Clear search', exact: true }).click();
    await expect(search).toHaveValue('');
    await expect(docs.getByRole('heading', { name: /Changed lately/ })).toBeVisible();
  });

  test('hidden mounted Documents page unmounts reader overlay and ignores / and Escape when switched to Board', async ({ page }) => {
    await mockCatalogAndPreviews(page);
    await page.goto('/#/workspaces/demo/documents');
    const docs = docsRegion(page);
    const search = docs.getByPlaceholder('Find an artifact by title, words or path');
    await expect(search).toBeVisible();

    // Open reader first so Escape would close it if the hidden page still listened
    await (await aiCard(docs)).click();

    await expect(docs.locator('[data-documents-reader]')).toBeVisible();

    await workspaceNav(page).getByRole('link', { name: 'Board', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Board', exact: true })).toBeVisible();
    await expect(docs).toBeHidden();

    const mountedSearch = page.locator('input[placeholder="Find an artifact by title, words or path"]');
    const mountedReader = page.locator('[data-documents-reader]');
    await expect(mountedSearch).toHaveCount(1);
    await expect(mountedReader).toHaveCount(0);

    await page.keyboard.press('/');
    await expect(mountedSearch).not.toBeFocused();
    await page.keyboard.press('Escape');
    await expect(mountedReader).toHaveCount(0);
    await expect(docs).toBeHidden();

    // Switching back remounts reader with preserved path and re-enables Escape and / on the active page
    await workspaceNav(page).getByRole('link', { name: 'Artifacts', exact: true }).click();
    await expect(docs).toBeVisible();
    await expect(docs.locator('[data-documents-reader]')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(docs.locator('[data-documents-reader]')).toHaveCount(0);
    await page.keyboard.press('/');
    await expect(search).toBeFocused();
  });

  test('unmounts expanded DocumentViewer portal, clears scroll lock, and avoids focus theft when leaving Docs via Ctrl+1, Ctrl+2, Ctrl+Backquote, or browser Back', async ({ page }) => {
    await page.route('**/api/terminals/demo/status', (route) =>
      route.fulfill({ json: { available: true, sessions: [], targets: [{ id: 'shell', name: 'Shell', available: true, reason: null }] } }),
    );
    await mockCatalogAndPreviews(page);
    await page.route('**/api/workspace/demo/plan', (route) =>
      route.fulfill({
        json: planFile({
          checkpoints: [checkpoint('Reports export', { steps: [step('Write CSV writer')] })],
        }),
      }),
    );

    await page.goto('/#/workspaces/demo/overview');
    await expect(page.getByRole('region', { name: 'Workspace overview', exact: true })).toBeVisible();

    const docsLink = workspaceNav(page).getByRole('link', { name: 'Artifacts', exact: true });
    await docsLink.click();
    const docs = docsRegion(page);
    await expect(docs).toBeVisible();

    // Expand PLAN.md in reader -> switch to Board via Ctrl+1
    const planCard = (await aiCard(docs));
    await planCard.click();
    const reader = docs.locator('[data-documents-reader]');
    await reader.getByRole('button', { name: 'Expand document' }).click();

    const expanded = page.getByTestId('document-viewer-expanded');
    await expect(expanded).toBeVisible();
    expect(await page.evaluate(() => document.body.style.overflow)).toBe('hidden');

    await page.keyboard.press('Control+1');
    await expect(page.getByRole('region', { name: 'Board', exact: true })).toBeVisible();
    await expect(expanded).toHaveCount(0);
    await expect(page.locator('[data-documents-reader]')).toHaveCount(0);
    expect(await page.evaluate(() => document.body.style.overflow)).not.toBe('hidden');

    // Wait for Board areas to render, then verify Board receives '/' cleanly without the hidden expanded overlay swallowing keys
    await expect(page.getByRole('button', { name: /Reports export/ })).toBeVisible();
    await page.keyboard.press('/');
    await expect(page.getByRole('searchbox', { name: 'Search the board' })).toBeFocused();

    // Returning to Docs must not steal focus from the Docs rail link
    await docsLink.click();
    await expect(docs).toBeVisible();
    await expect(docsLink).toBeFocused();
    await expect(reader).toBeVisible();
    await expect(expanded).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(reader).toHaveCount(0);
    await expect(planCard).toBeFocused();

    // Navigate Overview -> Docs, expand a picture by clicking it inside the reader, then browser Back
    await workspaceNav(page).getByRole('link', { name: 'Overview', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Workspace overview', exact: true })).toBeVisible();
    await docsLink.click();
    await docs.getByRole('button', { name: /^board-pictures\b/ }).click();
    await docs.locator('button[data-doc-path="board-pictures/root-1440.png"]').click();
    await reader.getByRole('button', { name: 'View full screen' }).click();
    await expect(expanded).toBeVisible();
    expect(await page.evaluate(() => document.body.style.overflow)).toBe('hidden');

    await page.goBack();
    await expect(page.getByRole('region', { name: 'Workspace overview', exact: true })).toBeVisible();
    await expect(expanded).toHaveCount(0);
    await expect(page.locator('[data-documents-reader]')).toHaveCount(0);
    expect(await page.evaluate(() => document.body.style.overflow)).not.toBe('hidden');

    await docsLink.click();
    await expect(docs).toBeVisible();
    await expect(docsLink).toBeFocused();

    // Also verify Ctrl+2 and Ctrl+Backquote while expanded unmount portal and clear scroll lock
    await reader.getByRole('button', { name: 'Expand document' }).click();
    await expect(expanded).toBeVisible();
    expect(await page.evaluate(() => document.body.style.overflow)).toBe('hidden');
    await page.keyboard.press('Control+2');
    await expect(page.getByRole('region', { name: 'Board', exact: true })).toBeVisible();
    await expect(expanded).toHaveCount(0);
    await expect(page.locator('[data-documents-reader]')).toHaveCount(0);
    expect(await page.evaluate(() => document.body.style.overflow)).not.toBe('hidden');

    await docsLink.click();
    await expect(docs).toBeVisible();
    await expect(docsLink).toBeFocused();
    await reader.getByRole('button', { name: 'Expand document' }).click();
    await expect(expanded).toBeVisible();
    await page.keyboard.press('Control+Backquote');
    await expect(page.getByRole('region', { name: 'Board', exact: true })).toBeVisible();
    await expect(expanded).toHaveCount(0);
    expect(await page.evaluate(() => document.body.style.overflow)).not.toBe('hidden');

    await docsLink.click();
    await expect(docs).toBeVisible();
    await expect(docsLink).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(reader).toHaveCount(0);
  });

  test('collapses expanded HTML document when Escape is pressed inside the expanded iframe', async ({ page }) => {
    await mockCatalogAndPreviews(page);
    await page.goto('/#/workspaces/demo/documents');
    const docs = docsRegion(page);

    await docs.locator('button[data-doc-path="design/mocks/documents.html"]').last().click();

    const reader = docs.locator('[data-documents-reader]');
    await expect(reader).toBeVisible();

    await reader.getByRole('button', { name: 'Expand document' }).click();
    const expanded = page.getByTestId('document-viewer-expanded');
    await expect(expanded).toBeVisible();

    // Open More document actions menu inside expanded viewer -> Escape closes only the menu
    await expanded.getByRole('button', { name: 'More document actions' }).click();
    await expect(page.locator('[data-slot="menu-popup"]')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-slot="menu-popup"]')).toHaveCount(0);
    await expect(expanded).toBeVisible();

    const expandedFrame = expanded.locator('iframe').contentFrame();
    await expect(expandedFrame.getByRole('heading', { name: 'Mock Preview' })).toBeVisible();
    await expandedFrame.getByRole('heading', { name: 'Mock Preview' }).click();

    await page.keyboard.press('Escape');
    await expect(expanded).toHaveCount(0);
    await expect(reader).toBeVisible();
    await expect(reader.getByRole('button', { name: 'Expand document' })).toBeFocused();

    await page.keyboard.press('Escape');
    await expect(reader).toHaveCount(0);
  });

  test('restores focus to a visible card after wide-to-narrow resize and keeps focus on search from empty-state Clear search', async ({ page }) => {
    await mockCatalogAndPreviews(page);
    await page.goto('/#/workspaces/demo/documents');
    const docs = docsRegion(page);

    await (await aiCard(docs)).click();

    const reader = docs.locator('[data-documents-reader]');
    await expect(reader).toBeVisible();

    // Following an internal link must not overwrite the original opening card path for narrow fallback
    await reader.getByRole('link', { name: 'the SQLite plan' }).click();
    await expect(reader).toContainText('Live preview for design/plans/workspace-db.md');

    await page.setViewportSize({ width: 800, height: 800 });
    await expect(navRail(docs)).toBeHidden();

    await page.keyboard.press('Escape');
    await expect(reader).toHaveCount(0);
    await expect.poll(() =>
      page.evaluate(() => ({
        tag: document.activeElement?.tagName ?? null,
        path: (document.activeElement as HTMLElement | null)?.dataset.docPath ?? null,
      })),
    ).toEqual({ tag: 'BUTTON', path: 'PLAN.md' });

    // Empty-state Clear search must move focus to the search input rather than dropping to BODY
    const search = docs.getByPlaceholder('Find an artifact by title, words or path');
    await search.fill('zzzznonexistent12345');
    await expect(docs.getByText('No matching artifacts')).toBeVisible();
    await docs.locator('section[aria-label="Artifacts list"]').getByRole('button', { name: 'Clear search', exact: true }).click();
    await expect(search).toHaveValue('');
    await expect(search).toBeFocused();
  });

  test('shows inline code without the backticks the prose styles add, and keeps its code styling', async ({ page }) => {
    const content = '# Currency\n\nEvery invoice has a `currency` field.\n';
    await mockCatalogAndPreviews(page);
    await page.route('**/api/workspace/demo/documents/preview?*', route => route.fulfill({
      json: { name: 'PLAN.md', kind: 'markdown', size: content.length, modifiedAt: hoursAgo(1), content },
    }));
    await page.goto('/#/workspaces/demo/documents');
    const docs = docsRegion(page);
    await (await aiCard(docs)).click();
    const code = readerOf(docs).locator('.prose code', { hasText: 'currency' });
    await expect(code).toBeVisible();
    const look = await code.evaluate((el) => ({
      before: getComputedStyle(el, '::before').content,
      after: getComputedStyle(el, '::after').content,
      font: getComputedStyle(el).fontFamily,
    }));
    expect(look.before).not.toContain('`');
    expect(look.after).not.toContain('`');
    expect(look.font.toLowerCase()).toContain('mono');
  });

  test('works read-only on an archived workspace', async ({ page }) => {
    await mockCatalogAndPreviews(page, 'old');
    await page.goto('/#/workspaces/old/documents');

    await expect(page.getByRole('status').filter({ hasText: 'Archived on' })).toBeVisible();
    await expect(workspaceNav(page).getByRole('link')).toHaveText(['Record', 'Board', 'Artifacts']);
    await expect(workspaceNav(page).getByRole('link', { name: 'Artifacts', exact: true })).toHaveAttribute('aria-current', 'page');

    const docs = docsRegion(page);
    await expect(docs).toBeVisible();
    await (await aiCard(docs)).click();
    const previewPane = readerOf(docs);
    await expect(previewPane).toContainText('Live preview for PLAN.md');
    await expect(previewPane.getByRole('button', { name: 'Edit document' })).toHaveCount(0);
    await expect(previewPane.getByRole('button', { name: 'Ask in CLI' })).toHaveCount(0);
  });
});

test.describe('Documents page in 1100x700 Split mode', () => {
  test.use({
    workspacesData: [[DEMO], { option: true }],
    sidebarDocked: false,
    viewport: { width: 1100, height: 700 },
  });

  test('fits single-column with zero horizontal overflow, opens reader without covering chat, and returns focus on Escape', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('contextspace_chat_layout_v1', JSON.stringify({ hidden: false, percent: 48 }));
    });
    await page.route('**/api/terminals/bootstrap', (route) => route.fulfill({ json: { token: 'test-token', expiresAt: Date.now() + 300_000 } }));
    await page.route('**/api/terminals/demo/status', (route) => route.fulfill({
      json: { available: true, sessions: [terminal], targets: [{ id: 'shell', name: 'Shell', available: true, reason: null }] },
    }));
    await page.routeWebSocket('**/ws/terminal', (socket) => {
      socket.onMessage((msg) => {
        if (JSON.parse(String(msg)).type !== 'attach') return;
        socket.send(JSON.stringify({ type: 'ready', terminal, truncated: false }));
        socket.send(JSON.stringify({ type: 'replayed' }));
      });
    });
    await mockCatalogAndPreviews(page);

    await page.goto('/#/workspaces/demo/documents');
    const docs = docsRegion(page);
    const chat = page.getByRole('region', { name: 'CLI Chat', exact: true });
    await expect(docs).toBeVisible();
    await expect(chat).toBeVisible();
    await expect(navRail(docs)).toBeHidden();
    await expectPlaceholderFits(docs.getByRole('searchbox'));

    const overflow = await docs.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
    expect(overflow).toBe(false);

    const card = (await aiCard(docs));
    await card.click();

    const reader = docs.locator('[data-documents-reader]');
    await expect(reader).toBeVisible();
    await reader.getByRole('button', { name: 'Browse artifacts in folder' }).click();
    const navigation = page.getByRole('dialog', { name: 'Artifacts' });
    await expect(navigation).toBeVisible();
    await navigation.getByRole('button', { name: /Workspace agent guide/ }).click();
    await expect(reader.getByRole('heading', { name: 'Live preview for AGENTS.md', exact: true })).toBeVisible();
    const [readerBox, chatBox] = await Promise.all([reader.boundingBox(), chat.boundingBox()]);
    expect(readerBox!.x + readerBox!.width).toBeLessThanOrEqual(chatBox!.x + 1);

    await page.keyboard.press('Escape');
    await expect(reader).toHaveCount(0);
    await expect(card).toBeFocused();

    await assertReadableAndPressable(docs);
  });

  test('goes to the original folder by choosing it in a narrow reader after following a link outside it', async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 800 });
    const store = createMutableDocsStore({
      extraDocs: [{ path: 'design/current.md', kind: 'markdown', content: '# Current file\n\n[Read root](../PLAN.md)',
        revision: 'current-1', modifiedAt: hoursAgo(1), editable: true }],
    });
    await store.install(page);
    await page.goto('/#/workspaces/demo/documents');
    const docs = docsRegion(page);
    await docs.getByRole('button', { name: /^design\b/ }).click();
    await docs.locator('[data-doc-path="design/current.md"]').click();
    const reader = readerOf(docs);
    await reader.getByRole('link', { name: 'Read root' }).click();
    await expect(reader.getByRole('heading', { name: 'New canvas interaction', exact: true })).toBeVisible();
    const navigator = reader.getByRole('button', { name: 'Browse artifacts in folder' });
    await navigator.click();
    const folders = page.getByRole('dialog', { name: 'Artifacts' });
    await expect(folders).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(folders).toHaveCount(0);
    await expect(navigator).toBeFocused();
    await expect(reader).toBeVisible();

    await navigator.press('Enter');
    const design = folders.getByRole('button', { name: 'design', exact: true });
    await design.focus();
    await design.press('Enter');
    await expect(folders).toHaveCount(0);
    await expect(reader).toHaveCount(0);
    await expect(docs.getByRole('navigation', { name: 'Breadcrumbs' }).getByRole('button', { name: 'design' })).toHaveAttribute('aria-current', 'page');
    await expect(docs.locator('section[aria-label="Artifacts list"]').getByRole('button').first()).toBeFocused();
  });

});

for (const size of [{ width: 1100, height: 700 }, { width: 1280, height: 800 }]) {
  test.describe(`Formatted Documents in Split at ${size.width}`, () => {
    test.use({ workspacesData: [[DEMO], { option: true }], sidebarDocked: false, viewport: size });

    test('wraps prose table cells and scrolls wide tables with intact tokens', async ({ page }) => {
      await page.addInitScript(() => {
        localStorage.setItem('contextspace_chat_layout_v1', JSON.stringify({ hidden: false, percent: 48 }));
      });
      const sentence = 'Read the report and compare the results before writing a summary for the next person.';
      const token = '/workspaces/' + 'LongRepositoryName'.repeat(12) + '/guide.md';
      const content = [
        '# Repository guide', '',
        '| Step | Who | How |',
        '| --- | --- | --- |',
        `| Review | The person running the checks | ${sentence} |`,
        '',
        '| Repository | Path |',
        '| --- | --- |',
        `| NexusFlow | \`${token}\` |`,
        '',
        'The paragraph after both tables should stay inside the reading column and wrap at the normal width.',
      ].join('\n');
      await mockCatalogAndPreviews(page);
      await page.route('**/api/workspace/demo/documents/preview?*', route => route.fulfill({
        json: { name: 'PLAN.md', kind: 'markdown', size: content.length, modifiedAt: hoursAgo(1), content },
      }));
      await page.goto('/#/workspaces/demo/documents');
      const docs = docsRegion(page);
      await expect(page.getByRole('region', { name: 'CLI Chat', exact: true })).toBeVisible();
      await (await aiCard(docs)).click();

      const reader = readerOf(docs);
      const prose = reader.locator('[data-markdown-table-scroll]').filter({ hasText: sentence });
      const wide = reader.locator('[data-markdown-table-scroll]').filter({ hasText: token });
      const lineCount = (el: Element) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getClientRects().length;
      };
      await expect(prose).toBeVisible();
      expect(await prose.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      expect(await prose.getByRole('cell', { name: sentence }).evaluate(lineCount)).toBeGreaterThan(1);

      await expect(wide).toBeVisible();
      expect(await wide.evaluate(el => el.scrollWidth - el.clientWidth)).toBeGreaterThan(40);
      expect(await wide.locator('code').evaluate(lineCount)).toBe(1);
      const paragraph = reader.getByText(/^The paragraph after both tables/);
      const [paragraphBox, proseBox] = await Promise.all([paragraph.boundingBox(), prose.boundingBox()]);
      expect(paragraphBox!.width).toBeCloseTo(proseBox!.width, 0);
      expect(await reader.locator('[data-document-scroll]').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    });

    test('keeps comments in source and scrolls the table without widening the document', async ({ page }) => {
      await page.addInitScript(() => {
        localStorage.setItem('contextspace_chat_layout_v1', JSON.stringify({ hidden: false, percent: 48 }));
      });
      const columns = Array.from({ length: 10 }, (_, index) => `Workspace repository ${index + 1}`);
      const content = [
        '# Repository guide', '', '<!-- hidden start', 'still hidden -->',
        '', 'Read the ordinary body before the table. <!-- inline hidden --> The text after it stays visible.',
        '', `| ${columns.join(' | ')} |`, `| ${columns.map(() => '---').join(' | ')} |`,
        `| ${columns.map((_, index) => `/long/workspace/project/repository-${index}`).join(' | ')} |`,
        '', 'Paragraph after the table that should stay inside the reader and wrap normally at this pane width.',
        '', '`<!-- inline code stays -->`', '', '```html', '<!-- fenced code stays -->', '```',
      ].join('\n');
      await mockCatalogAndPreviews(page);
      await page.route('**/api/workspace/demo/documents/preview?*', route => route.fulfill({
        json: { name: 'PLAN.md', kind: 'markdown', size: content.length, modifiedAt: hoursAgo(1), content },
      }));

      await page.goto('/#/workspaces/demo/documents');
      const docs = docsRegion(page);
      await expect(page.getByRole('region', { name: 'CLI Chat', exact: true })).toBeVisible();
      await expectPlaceholderFits(docs.getByRole('searchbox'));
      await (await aiCard(docs)).click();
      const reader = readerOf(docs);
      await expect(reader.getByRole('heading', { name: 'Repository guide' })).toBeVisible();
      await expect(reader.getByText(/hidden start|still hidden|inline hidden/)).toHaveCount(0);
      await expect(reader.getByText('<!-- inline code stays -->', { exact: true })).toBeVisible();
      await expect(reader.getByText('<!-- fenced code stays -->', { exact: true })).toBeVisible();
      const table = reader.getByRole('region', { name: 'Markdown table' });
      await expect(table.getByRole('columnheader', { name: columns[0], exact: true })).toBeVisible();
      expect(await table.evaluate(el => el.scrollWidth > el.clientWidth + 40)).toBe(true);
      await table.focus();
      await page.keyboard.press('ArrowRight');
      await expect.poll(() => table.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
      expect(await reader.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      const para = reader.getByText(/^Paragraph after the table/);
      const [paraBox, readerBox] = await Promise.all([para.boundingBox(), reader.boundingBox()]);
      expect(paraBox!.x + paraBox!.width).toBeLessThanOrEqual(readerBox!.x + readerBox!.width);

      await reader.getByRole('button', { name: 'More document actions' }).click();
      await page.getByRole('menuitem', { name: 'View source' }).click();
      await expect(reader.getByText(/hidden start/)).toBeVisible();
    });
  });
}

test.describe('Documents page Split-mode keyboard coordination with CLI Chat', () => {
  test.use({
    workspacesData: [[DEMO], { option: true }],
    sidebarDocked: false,
    viewport: { width: 1280, height: 800 },
  });

  test('header Search while reading in Split opens the matching grid and keeps focus', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('contextspace_chat_layout_v1', JSON.stringify({ hidden: false, percent: 48 }));
    });
    await mockCatalogAndPreviews(page);
    await page.goto('/#/workspaces/demo/documents');
    const docs = docsRegion(page);
    const reader = readerOf(docs);
    await expect(page.getByRole('region', { name: 'CLI Chat', exact: true })).toBeVisible();
    await (await aiCard(docs)).click();
    await expect(reader.getByRole('heading', { name: 'Live preview for PLAN.md' })).toBeVisible();
    await expect(navRail(docs)).toHaveCount(1);
    await expect(navRail(docs)).toBeHidden();

    const search = docs.getByRole('searchbox');
    await search.pressSequentially('S');
    await expect(reader).toHaveCount(0);
    await expect(search).toBeFocused();
    await page.keyboard.type('QLite');
    await expect(search).toHaveValue('SQLite');
    const list = docs.getByRole('region', { name: 'Artifacts list' });
    await expect(list.getByRole('heading', { name: 'Found 1', exact: true })).toBeVisible();
    await expect(list.locator('button[data-doc-path="design/plans/workspace-db.md"]')).toBeVisible();
    await expect(search).toBeFocused();
  });

  test('header Search in Split preserves the editor and unsaved draft', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('contextspace_chat_layout_v1', JSON.stringify({ hidden: false, percent: 48 }));
    });
    await createMutableDocsStore().install(page);
    await page.goto('/#/workspaces/demo/documents');
    const docs = docsRegion(page);
    const reader = readerOf(docs);
    await expect(page.getByRole('region', { name: 'CLI Chat', exact: true })).toBeVisible();
    await (await aiCard(docs)).click();
    await expect(navRail(docs)).toBeHidden();
    await reader.getByRole('button', { name: 'Edit document' }).click();
    const draft = reader.getByTestId('document-editor').locator('textarea');
    await draft.fill('# Unsaved search regression draft');

    const search = docs.getByRole('searchbox');
    await search.pressSequentially('SQLite');
    await expect(search).toHaveValue('SQLite');
    await expect(search).toBeFocused();
    await expect(reader).toBeVisible();
    await expect(draft).toHaveValue('# Unsaved search regression draft');
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
  });

  for (const entry of ['direct', 'via-overview'] as const) {
    test(`keeps / and Escape isolated between Documents and ResumeSessions (${entry})`, async ({ page }) => {
      await page.addInitScript(() => {
        if (!sessionStorage.getItem('split-chat-seeded')) {
          localStorage.setItem('contextspace_chat_layout_v1', JSON.stringify({ hidden: false, percent: 45 }));
          sessionStorage.setItem('split-chat-seeded', '1');
        }
      });
      await page.route('**/api/terminals/bootstrap', (route) =>
        route.fulfill({ json: { token: 'test-token', expiresAt: Date.now() + 300_000 } }),
      );
      await page.route('**/api/terminals/demo/status', (route) =>
        route.fulfill({
          json: {
            available: true,
            sessions: [],
            targets: [{ id: 'claude', name: 'Claude', available: true, reason: null }],
          },
        }),
      );
      await page.route('**/api/workspace/demo/sessions*', (route) =>
        route.fulfill({
          json: {
            sessions: [
              {
                id: '0199a213-81c0-7800-8aa1-bbab2a035a51',
                assistant: 'claude',
                title: 'Claude architecture chat',
                threadKind: 'main',
                workspacePath: DEMO.workspacePath,
                recordedCwd: DEMO.workspacePath,
                createdAt: hoursAgo(5),
                updatedAt: hoursAgo(1),
                messageCount: 4,
              },
            ],
          },
        }),
      );
      await mockCatalogAndPreviews(page);

      if (entry === 'direct') {
        await page.goto('/#/workspaces/demo/documents');
      } else {
        await page.goto('/#/workspaces/demo/overview');
        await expect(page.getByRole('region', { name: 'Continue a conversation' })).toBeVisible();
        await workspaceNav(page).getByRole('link', { name: 'Artifacts', exact: true }).click();
      }

      const docs = docsRegion(page);
      const docsSearch = docs.getByPlaceholder('Find an artifact by title, words or path');
      const resumeSection = page.getByRole('region', { name: 'Continue a conversation' });
      const resumeSearch = resumeSection.getByPlaceholder('Search conversations or harnesses (/)');
      await expect(docs).toBeVisible();
      await expect(resumeSearch).toBeVisible();

      // 2. Focus a folder in Documents and press '/' -> Documents search gets focus
      await docs.getByRole('button', { name: /^design\b/ }).focus();
      await page.keyboard.press('/');
      await expect(docsSearch).toBeFocused();
      await expect(resumeSearch).not.toBeFocused();

      // 4. Focus a control inside ResumeSessions ([data-slash-owner]) and press '/' -> ResumeSessions search gets focus
      await resumeSection.getByRole('button', { name: 'Refresh saved sessions' }).focus();
      await page.keyboard.press('/');
      await expect(resumeSearch).toBeFocused();
      await expect(docsSearch).not.toBeFocused();

      // 1. Type 'claude' in ResumeSessions search, open PLAN.md in Documents reader, press Escape ->
      // reader closes AND ResumeSessions search keeps 'claude'
      await resumeSearch.fill('claude');
      await (await aiCard(docs)).click();
      const reader = docs.locator('[data-documents-reader]');
      await expect(reader).toBeVisible();
      await expect(reader.getByRole('button', { name: 'Close document' })).toBeFocused();

      // 3. Pressing '/' inside the Document Reader must not focus ResumeSessions search
      await page.keyboard.press('/');
      await expect(resumeSearch).not.toBeFocused();
      await expect(docsSearch).not.toBeFocused();

      const refresh = resumeSection.getByRole('button', { name: 'Refresh saved sessions' });
      await refresh.focus();
      await page.keyboard.press('/');
      await expect(resumeSearch).toBeFocused();
      await expect(resumeSearch).toHaveValue('claude');
      await expect(reader).toBeVisible();

      // Escape clears the chat filter even when the keyboard is on a different chat control.
      await refresh.focus();
      await page.keyboard.press('Escape');
      await expect(resumeSearch).toHaveValue('');
      await expect(refresh).toBeFocused();
      await expect(reader).toBeVisible();

      await resumeSearch.fill('claude');
      await reader.getByRole('button', { name: 'Close document' }).focus();
      await page.keyboard.press('Escape');
      await expect(reader).toHaveCount(0);
      await expect(resumeSearch).toHaveValue('claude');
    });
  }
});

test.describe('Documents page in 420px narrow pane', () => {
  test.use({
    workspacesData: [[DEMO], { option: true }],
    sidebarDocked: false,
    viewport: { width: 420, height: 800 },
  });

  test('fits 420px pane with zero horizontal overflow, readable controls, and working search/reader', async ({ page }) => {
    await mockCatalogAndPreviews(page);
    await page.goto('/#/workspaces/demo/documents');
    const docs = docsRegion(page);
    await expect(docs).toBeVisible();
    await expect(navRail(docs)).toBeHidden();

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
    expect(overflow).toBe(false);
    const docsOverflow = await docs.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
    expect(docsOverflow).toBe(false);

    const search = docs.getByPlaceholder('Find an artifact by title, words or path');
    const searchFits = await search.evaluate((el) => (el as HTMLInputElement).scrollWidth <= (el as HTMLInputElement).clientWidth + 1);
    expect(searchFits).toBe(true);

    await assertReadableAndPressable(docs);

    const card = (await aiCard(docs));
    await card.click();
    const reader = docs.locator('[data-documents-reader]');
    await expect(reader).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(reader).toHaveCount(0);
    await expect(card).toBeFocused();

    async function expectReaderControlsToFit() {
      await expect(reader).toBeVisible();
      const bounds = await reader.boundingBox();
      if (!bounds) throw new Error('Missing reader bounds');
      expect(bounds.width).toBeLessThanOrEqual(420);
      expect.soft(await reader.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      for (const name of ['Share', 'Expand document']) {
        const button = reader.getByRole('button', { name, exact: true });
        await expect(button).toBeVisible();
        const control = await button.boundingBox();
        if (!control) throw new Error(`Missing ${name} bounds`);
        expect.soft(control.x, name).toBeGreaterThanOrEqual(bounds.x - 1);
        expect.soft(control.x + control.width, name).toBeLessThanOrEqual(bounds.x + bounds.width + 1);
      }
    }

    await search.fill('SQLite');
    await docs.locator('button[data-doc-path="design/plans/workspace-db.md"]').click();
    await expect(reader.getByRole('heading', { name: 'Live preview for design/plans/workspace-db.md' })).toBeVisible();
    await expectReaderControlsToFit();
    await page.keyboard.press('Escape');
    await docs.getByRole('button', { name: 'Clear search', exact: true }).click();

    await docs.getByRole('button', { name: /^board-pictures\b/ }).click();
    await docs.locator('button[data-doc-path="board-pictures/root-1440.png"]').click();
    await expect(reader.getByRole('img', { name: 'board-pictures/root-1440.png' })).toBeVisible();
    await expectReaderControlsToFit();
  });
});

interface MutableDocRecord {
  path: string;
  kind: 'markdown' | 'text' | 'html' | 'image';
  content: string;
  revision: string;
  modifiedAt: string;
  editable: boolean;
  readOnlyReason?: string;
  evidence?: boolean;
}

function parseMultipartUpload(contentType: string, raw: Buffer) {
  const match = /boundary=([^\s;]+)/i.exec(contentType);
  if (!match) return { fields: {} as Record<string, string>, fileName: '', content: Buffer.alloc(0) };
  const boundary = match[1].replace(/^"|"$/g, '');
  const rawStr = raw.toString('latin1');
  const parts = rawStr.split(`--${boundary}`);
  const fields: Record<string, string> = {};
  let fileName = '';
  let content = Buffer.alloc(0);

  for (const part of parts) {
    const headerEnd = part.indexOf('\r\n\r\n');
    if (headerEnd < 0) continue;
    const headers = part.slice(0, headerEnd);
    let bodyStr = part.slice(headerEnd + 4);
    if (bodyStr.endsWith('\r\n')) bodyStr = bodyStr.slice(0, -2);
    const nameMatch = /name="([^"]+)"/.exec(headers);
    if (!nameMatch) continue;
    const fieldName = nameMatch[1];
    const fnMatch = /filename="([^"]*)"/.exec(headers);
    if (fnMatch) {
      fileName = fnMatch[1];
      content = Buffer.from(bodyStr, 'latin1');
    } else {
      fields[fieldName] = Buffer.from(bodyStr, 'latin1').toString('utf8');
    }
  }
  return { fields, fileName, content };
}

type MockDraft = {
  name: string;
  draft: string;
  baseContent: string;
  baseRevision?: string;
  baseModifiedAt?: string;
  draftRevision: number;
  updatedAt: string;
};

function createMutableDocsStore(options: { sqlitePlan?: boolean; extraDocs?: MutableDocRecord[]; beforeSave?: () => Promise<void> } = {}) {
  let revCounter = 1;
  const nextRev = () => `rev-${++revCounter}`;
  const folders = new Set<string>(['design', 'design/plans', 'design/mocks', 'board-pictures']);
  const docs = new Map<string, MutableDocRecord>([
    [
      'PLAN.md',
      {
        path: 'PLAN.md',
        kind: 'markdown',
        content: '# New canvas interaction\n\nInitial plan text.',
        revision: 'rev-plan-1',
        modifiedAt: hoursAgo(1),
        editable: !options.sqlitePlan,
        ...(options.sqlitePlan ? { readOnlyReason: 'Managed on the Board database — edit steps on the Board.' } : {}),
      },
    ],
    [
      'AGENTS.md',
      {
        path: 'AGENTS.md',
        kind: 'markdown',
        content: '# Auto-generated\n\nAgent instructions.',
        revision: 'rev-agents-1',
        modifiedAt: hoursAgo(2),
        editable: false,
        readOnlyReason: 'Generated by ContextSpace — refreshed automatically.',
      },
    ],
    [
      'design/plans/workspace-db.md',
      {
        path: 'design/plans/workspace-db.md',
        kind: 'markdown',
        content: '# SQLite architecture\n\nDetails here.',
        revision: 'rev-db-1',
        modifiedAt: hoursAgo(3),
        editable: true,
      },
    ],
    [
      'design/mocks/documents.html',
      {
        path: 'design/mocks/documents.html',
        kind: 'html',
        content: '<!doctype html><html><body><h1>Mock Page</h1></body></html>',
        revision: 'rev-html-1',
        modifiedAt: hoursAgo(4),
        editable: true,
      },
    ],
    [
      'board-pictures/root-1440.png',
      {
        path: 'board-pictures/root-1440.png',
        kind: 'image',
        content: '',
        revision: 'rev-img-1',
        modifiedAt: hoursAgo(0.5),
        editable: false,
      },
    ],
    ...(options.extraDocs ?? []).map((doc) => [doc.path, doc] as const),
  ]);

  const toTitle = (docPath: string, content: string) => {
    const heading = /^#\s+(.+)$/m.exec(content)?.[1]?.trim();
    if (heading) return heading;
    const base = docPath.split('/').pop() ?? docPath;
    return base.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ');
  };

  const buildCatalog = () => {
    const folderSet = new Set<string>(folders);
    for (const doc of docs.values()) {
      const parts = doc.path.split('/').slice(0, -1);
      let acc = '';
      for (const p of parts) {
        acc = acc ? `${acc}/${p}` : p;
        folderSet.add(acc);
      }
    }

    const items = Array.from(docs.values()).map((doc) => {
      const slash = doc.path.lastIndexOf('/');
      return {
        path: doc.path,
        name: slash < 0 ? doc.path : doc.path.slice(slash + 1),
        folder: slash < 0 ? '' : doc.path.slice(0, slash),
        kind: doc.kind,
        size: doc.kind === 'image' ? PICTURE.length : Buffer.byteLength(doc.content, 'utf8'),
        modifiedAt: doc.modifiedAt,
        title: toTitle(doc.path, doc.content),
        excerpt: doc.kind === 'image' ? '' : doc.content.replace(/^#+\s*/gm, '').trim().slice(0, 120),
        evidence: doc.evidence ?? false,
        editable: doc.editable,
        ...(doc.readOnlyReason ? { readOnlyReason: doc.readOnlyReason } : {}),
      };
    });

    const folderEntries = Array.from(folderSet)
      .sort()
      .map((folderPath) => {
        const slash = folderPath.lastIndexOf('/');
        const directSubfolders = Array.from(folderSet).filter((f) => {
          const s = f.lastIndexOf('/');
          return (s < 0 ? '' : f.slice(0, s)) === folderPath;
        });
        const prefix = `${folderPath}/`;
        let docCount = 0;
        let pictureCount = 0;
        for (const doc of docs.values()) {
          if (doc.path.startsWith(prefix)) {
            if (doc.kind === 'image') pictureCount += 1;
            else docCount += 1;
          }
        }
        return {
          path: folderPath,
          name: slash < 0 ? folderPath : folderPath.slice(slash + 1),
          parent: slash < 0 ? '' : folderPath.slice(0, slash),
          evidence: false,
          summary: '',
          folderCount: directSubfolders.length,
          docCount,
          pictureCount,
          evidenceCount: 0,
        };
      });

    const recent = items
      .filter((i) => i.kind !== 'image')
      .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt))
      .slice(0, 4)
      .map((i) => i.path);

    return { items, folders: folderEntries, recent };
  };

  const drafts = new Map<string, MockDraft>();
  const retired = new Map<string, number>();
  const lastWrites = new Map<string, string>();
  const draftStorage = { unavailable: false };
  return {
    docs,
    drafts,
    draftStorage,
    folders,
    buildCatalog,
    bumpExternal(docPath: string, content: string) {
      const existing = docs.get(docPath);
      const rev = nextRev();
      const modifiedAt = new Date(Date.now() + 5000).toISOString();
      if (existing) {
        existing.content = content;
        existing.revision = rev;
        existing.modifiedAt = modifiedAt;
      }
      return rev;
    },
    async install(page: Page, wsId = 'demo') {
      await page.route(`**/api/workspace/${wsId}/plan`, (route) => route.fulfill({ json: planFile() }));
      await page.route(`**/api/workspace/${wsId}/documents/catalog`, (route) =>
        route.fulfill({ json: buildCatalog() }),
      );
      await mockEmptyRepositoryDocuments(page, wsId);
      await page.route(`**/api/workspace/${wsId}/documents/drafts**`, (route) => {
        const request = route.request();
        if (request.method() === 'GET') return route.fulfill({
          json: { drafts: [...drafts.values()], retiredRevisions: Object.fromEntries(retired) },
        });
        if (draftStorage.unavailable) return route.fulfill({ status: 503, json: { error: 'Local storage unavailable.' } });
        const query = new URL(request.url()).searchParams;
        const input = request.method() === 'PUT'
          ? request.postDataJSON() as Omit<MockDraft, 'draftRevision' | 'updatedAt'> & {
              expectedDraftRevision?: number; writeId?: string; pendingWriteId?: string;
            }
          : null;
        const name = input?.name ?? query.get('name') ?? '';
        const expected = input?.expectedDraftRevision ?? Number(query.get('expectedDraftRevision') ?? '0');
        const writeId = input?.writeId ?? query.get('writeId');
        const pending = input?.pendingWriteId ?? query.get('pendingWriteId');
        const currentDraftRevision = drafts.get(name)?.draftRevision ?? retired.get(name) ?? 0;
        if (currentDraftRevision !== expected && !(currentDraftRevision === expected + 1 && pending && pending === lastWrites.get(name))) {
          return route.fulfill({ status: 409, json: { currentDraftRevision, retired: retired.has(name) } });
        }
        if (writeId) lastWrites.set(name, writeId);
        else lastWrites.delete(name);
        if (!input) {
          const deleted = drafts.delete(name);
          const revision = deleted || pending ? currentDraftRevision + 1 : currentDraftRevision;
          if (deleted || pending) retired.set(name, revision);
          return route.fulfill({ json: { deleted, currentDraftRevision: revision } });
        }
        const draftRevision = currentDraftRevision + 1;
        const updatedAt = new Date().toISOString();
        retired.delete(name);
        drafts.set(name, {
          name, draft: input.draft, baseContent: input.baseContent, baseRevision: input.baseRevision,
          baseModifiedAt: input.baseModifiedAt, draftRevision, updatedAt,
        });
        return route.fulfill({ json: { draftRevision, updatedAt } });
      });
      await page.route(`**/api/workspace/${wsId}/documents/preview?*`, (route) => {
        const name = new URL(route.request().url()).searchParams.get('name') ?? '';
        const doc = docs.get(name);
        if (!doc) return route.fulfill({ status: 404, json: { error: `Not found: ${name}` } });
        return route.fulfill({
          json: {
            name: doc.path,
            kind: doc.kind,
            size: Buffer.byteLength(doc.content, 'utf8'),
            modifiedAt: doc.modifiedAt,
            revision: doc.revision,
            editable: doc.editable,
            ...(doc.readOnlyReason ? { readOnlyReason: doc.readOnlyReason } : {}),
            content: doc.content,
          },
        });
      });
      await page.route(`**/api/workspace/${wsId}/documents/file?*`, (route) => {
        const name = new URL(route.request().url()).searchParams.get('name') ?? '';
        const doc = docs.get(name);
        if (doc?.kind === 'html') {
          return route.fulfill({ status: 200, contentType: 'text/html', body: doc.content });
        }
        return route.fulfill({ status: 200, contentType: 'image/png', body: PICTURE });
      });
      await page.route(`**/api/workspace/${wsId}/documents`, async (route) => {
        if (route.request().method() !== 'PUT') return route.continue();
        await options.beforeSave?.();
        const body = route.request().postDataJSON() as {
          name?: string;
          content?: string;
          expectedRevision?: string;
          createOnly?: boolean;
        };
        const name = (body.name ?? '').trim().replace(/^\/+|\/+$/g, '');
        const existing = docs.get(name);
        if (existing && !existing.editable) {
          return route.fulfill({ status: 400, json: { error: existing.readOnlyReason ?? 'Read-only file' } });
        }
        if (body.createOnly && existing) {
          return route.fulfill({
            status: 409,
            json: {
              error: `Document "${name}" already exists.`,
              code: 'ALREADY_EXISTS',
              currentRevision: existing.revision,
              currentModifiedAt: existing.modifiedAt,
            },
          });
        }
        if (body.expectedRevision) {
          if (!existing) {
            return route.fulfill({
              status: 409,
              json: {
                error: `Document "${name}" no longer exists on disk.`,
                code: 'CONFLICT',
                currentRevision: null,
                currentModifiedAt: null,
              },
            });
          }
          if (existing.revision !== body.expectedRevision) {
            return route.fulfill({
              status: 409,
              json: {
                error: 'This document changed on disk since you started editing.',
                code: 'CONFLICT',
                currentRevision: existing.revision,
                currentContent: existing.content,
                currentModifiedAt: existing.modifiedAt,
              },
            });
          }
        }
        const content = body.content ?? '';
        const revision = nextRev();
        const modifiedAt = new Date().toISOString();
        const kind: MutableDocRecord['kind'] = name.endsWith('.html') || name.endsWith('.htm')
          ? 'html'
          : name.endsWith('.md') || name.endsWith('.mdx')
            ? 'markdown'
            : 'text';
        docs.set(name, {
          path: name,
          kind,
          content,
          revision,
          modifiedAt,
          editable: true,
        });
        return route.fulfill({
          json: {
            name,
            kind,
            mime: kind === 'html' ? 'text/html' : 'text/markdown',
            size: Buffer.byteLength(content, 'utf8'),
            modifiedAt,
            revision,
            content,
          },
        });
      });
      await page.route(`**/api/workspace/${wsId}/documents/folders`, async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        const body = route.request().postDataJSON() as { folder?: string };
        const clean = (body.folder ?? '').trim().replace(/^\/+|\/+$/g, '');
        if (!clean || clean.includes('..')) {
          return route.fulfill({ status: 400, json: { error: 'Invalid folder name.' } });
        }
        const parts = clean.split('/');
        let acc = '';
        for (const p of parts) {
          acc = acc ? `${acc}/${p}` : p;
          folders.add(acc);
        }
        return route.fulfill({ json: { folder: clean } });
      });
      await page.route(`**/api/workspace/${wsId}/documents/move`, async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        const body = route.request().postDataJSON() as { from: string; to: string };
        const existing = docs.get(body.from);
        if (!existing) return route.fulfill({ status: 404, json: { error: 'Not found' } });
        if (docs.has(body.to)) return route.fulfill({ status: 409, json: { error: 'Destination exists', code: 'ALREADY_EXISTS' } });
        docs.delete(body.from);
        docs.set(body.to, { ...existing, path: body.to, modifiedAt: new Date().toISOString() });
        return route.fulfill({ json: { from: body.from, to: body.to } });
      });
      await page.route(`**/api/workspace/${wsId}/documents/upload`, async (route) => {
        const headers = route.request().headers();
        const buf = route.request().postDataBuffer() ?? Buffer.alloc(0);
        const parsed = parseMultipartUpload(headers['content-type'] ?? '', buf);
        const folderPrefix = parsed.fields.folder ? `${parsed.fields.folder.replace(/^\/+|\/+$/g, '')}/` : '';
        const chosenName = (parsed.fields.name || parsed.fileName).trim();
        const target = `${folderPrefix}${chosenName}`;
        if (target.endsWith('.exe')) {
          return route.fulfill({ status: 400, json: { error: `${chosenName}: unsupported file format.` } });
        }
        const createOnly = parsed.fields.createOnly !== '0';
        const existing = docs.get(target);
        if (createOnly && existing) {
          return route.fulfill({
            status: 409,
            json: {
              error: `Document "${target}" already exists.`,
              code: 'ALREADY_EXISTS',
              currentRevision: existing.revision,
              currentModifiedAt: existing.modifiedAt,
            },
          });
        }
        const isImg = /\.(png|jpe?g|gif|webp|svg)$/i.test(target);
        const kind: MutableDocRecord['kind'] = isImg ? 'image' : target.endsWith('.md') ? 'markdown' : 'text';
        const revision = isImg ? undefined : nextRev();
        const modifiedAt = new Date().toISOString();
        const textContent = isImg ? '' : parsed.content.toString('utf8');
        docs.set(target, {
          path: target,
          kind,
          content: textContent,
          revision: revision ?? 'img-rev',
          modifiedAt,
          editable: !isImg,
        });
        return route.fulfill({
          json: {
            name: target,
            kind,
            mime: isImg ? 'image/png' : 'text/markdown',
            size: parsed.content.length,
            modifiedAt,
            ...(revision ? { revision } : {}),
          },
        });
      });
    },
  };
}

test.describe('Documents page authoring and editing (DC2)', () => {
  test.use({
    workspacesData: [[DEMO, OLD], { option: true }],
    viewport: { width: 1440, height: 900 },
  });

  test('creates a document with auto-.md, previews live, saves with Ctrl+S, and persists across reload', async ({ page }) => {
    const store = createMutableDocsStore();
    await store.install(page);
    await page.goto('/#/workspaces/demo/documents');

    const docs = docsRegion(page);
    await docs.getByTestId('new-document-button').click();

    const dialog = page.getByRole('dialog', { name: 'New document' });
    await expect(dialog).toBeVisible();
    await assertReadableAndPressable(dialog);

    const fileInput = dialog.getByLabel('File name');
    await fileInput.fill('notes');
    await expect(dialog).toContainText('notes.md');
    await dialog.getByRole('button', { name: 'Create & edit', exact: true }).click();
    await expect(dialog).toHaveCount(0);

    // Immediately opens in edit mode with focus inside editor textarea
    const editor = readerOf(docs).getByTestId('document-editor');
    await expect(editor).toBeVisible();
    const textarea = editor.locator('textarea');
    await expect(textarea).toBeFocused();
    await assertReadableAndPressable(docs);

    await textarea.fill('# Release Checklist\n\nShip **DC2** cleanly.');
    await expect(editor.getByTestId('unsaved-changes-badge')).toBeVisible();

    await editor.getByRole('tab', { name: 'Preview', exact: true }).click();
    await expect(editor.getByRole('heading', { name: 'Release Checklist' })).toBeVisible();

    await editor.getByRole('tab', { name: 'Write', exact: true }).click();
    await textarea.focus();
    await page.keyboard.press('Control+s');
    await expect(readerOf(docs).getByTestId('document-editor')).toHaveCount(0);
    await expect(readerOf(docs).getByRole('heading', { name: 'Release Checklist', level: 1 })).toBeVisible();

    // Reload preserves created + saved document from store
    await page.reload();
    const docsAfter = docsRegion(page);
    await expect(docsAfter.locator('button[data-doc-path="notes.md"]').first()).toBeVisible();
    await docsAfter.locator('button[data-doc-path="notes.md"]').last().click();
    await expect(readerOf(docsAfter)).toContainText('Release Checklist');
  });

  test('creates a new folder (visible while empty), creates a doc inside it, edits & moves in Reader', async ({ page }) => {
    const store = createMutableDocsStore();
    await store.install(page);
    await page.goto('/#/workspaces/demo/documents');

    const docs = docsRegion(page);
    await docs.getByTestId('new-folder-button').click();
    const folderDialog = page.getByRole('dialog', { name: 'New folder' });
    await expect(folderDialog).toBeVisible();
    await folderDialog.getByLabel('Folder name').fill('specs');
    await folderDialog.getByRole('button', { name: 'Create folder', exact: true }).click();
    await expect(folderDialog).toHaveCount(0);

    const folderCard = docs.getByRole('button', { name: /^specs\b/ });
    await expect(folderCard).toBeVisible();
    await expect(folderCard).toContainText('Empty');
    await folderCard.click();

    await expect(docs.getByText('No artifacts here')).toBeVisible();
    await docs.locator('section[aria-label="Artifacts list"]').getByRole('button', { name: 'New document' }).click();
    const docDialog = page.getByRole('dialog', { name: 'New document' });
    await expect(docDialog.getByLabel('Folder')).toHaveValue('specs');
    await docDialog.getByLabel('File name').fill('brief');
    await docDialog.getByRole('button', { name: 'Create & edit', exact: true }).click();

    const reader = readerOf(docs);
    await expect(reader).toBeVisible();
    await expect(navRail(docs)).toBeVisible();
    const readerTextarea = reader.getByTestId('document-editor').locator('textarea');
    await expect(readerTextarea).toBeFocused();
    await readerTextarea.fill('# Draft Brief\n\nInitial draft.');
    await readerTextarea.fill('# Final Brief\n\nSaved from Reader.');
    await reader.getByRole('button', { name: 'Save document', exact: true }).click();
    await expect(reader.getByTestId('document-editor')).toHaveCount(0);
    await expect(reader.getByRole('heading', { name: 'Final Brief', level: 1 })).toBeVisible();
    await assertReadableAndPressable(docs);

    // Move or rename from Reader menu
    await reader.getByRole('button', { name: 'More document actions' }).click();
    await page.getByRole('menuitem', { name: 'Move or rename' }).click();
    const moveDialog = page.getByRole('dialog', { name: 'Move or rename document' });
    await moveDialog.locator('input').fill('specs/final-brief.md');
    await moveDialog.getByRole('button', { name: 'Move', exact: true }).click();
    await expect(reader).toContainText('specs/final-brief.md');
    await page.keyboard.press('Escape');
    await expect(docs.locator('button[data-doc-path="specs/final-brief.md"]').first()).toBeVisible();
  });

  for (const action of ['creating', 'renaming'] as const) {
    test(`restores focus inside the AI fold after ${action} a document`, async ({ page }) => {
      const store = createMutableDocsStore({
        extraDocs: [{ path: 'brief.md', kind: 'markdown', content: '# Brief', revision: 'brief-1', modifiedAt: hoursAgo(0.2), editable: true }],
      });
      await store.install(page);
      await page.goto('/#/workspaces/demo/documents');
      const docs = docsRegion(page);
      const list = docs.getByRole('region', { name: 'Artifacts list' });
      const fold = list.getByRole('button', { name: 'For the AI', exact: true });
      const reader = readerOf(docs);
      await expect(fold).toHaveAttribute('aria-expanded', 'false');

      if (action === 'creating') {
        await docs.getByTestId('new-document-button').click();
        const dialog = page.getByRole('dialog', { name: 'New document' });
        await dialog.getByLabel('File name').fill('GEMINI');
        await dialog.getByRole('button', { name: 'Create & edit' }).click();
        await reader.getByTestId('document-editor').locator('textarea').fill('# Gemini instructions');
        await reader.getByRole('button', { name: 'Save document', exact: true }).click();
      } else {
        await list.locator('button[data-doc-path="brief.md"]').first().click();
        await reader.getByRole('button', { name: 'More document actions' }).click();
        await page.getByRole('menuitem', { name: 'Move or rename' }).click();
        const dialog = page.getByRole('dialog', { name: 'Move or rename document' });
        await dialog.locator('input').fill('GEMINI.md');
        await dialog.getByRole('button', { name: 'Move', exact: true }).click();
      }

      await expect(reader.locator('[data-documents-nav-rail]')).toBeVisible();
      await expect(reader).toContainText('GEMINI.md');
      await expect(reader.getByTestId('document-editor')).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(reader).toHaveCount(0);
      await expect(list.locator('button[data-doc-path="GEMINI.md"]')).toBeFocused();
      await expect(fold).toHaveAttribute('aria-expanded', 'true');
    });
  }

  test('guards dirty edits against Escape, sibling and folder switch, Close document, and preserves draft across tab switches', async ({ page }) => {
    const store = createMutableDocsStore();
    await store.install(page);
    await page.goto('/#/workspaces/demo/documents');

    const docs = docsRegion(page);
    const search = docs.getByPlaceholder('Find an artifact by title, words or path');
    await search.fill('PLAN');
    await (await aiCard(docs)).click();
    await readerOf(docs).getByRole('button', { name: 'Edit document' }).click();
    const textarea = readerOf(docs).getByTestId('document-editor').locator('textarea');
    await textarea.fill('# Unsaved edits');

    // Clearing the search filter while editing must NOT prompt to discard edits or lose typed text
    await docs.getByRole('button', { name: 'Clear search', exact: true }).click();
    await expect(search).toHaveValue('');
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(textarea).toHaveValue('# Unsaved edits');

    // Escape in the dirty editor opens confirmation AlertDialog; Keep editing preserves edits and restores focus
    await textarea.press('Escape');
    const alert = page.getByRole('alertdialog');
    await expect(alert).toContainText('Unsaved changes');
    await alert.getByRole('button', { name: 'Keep editing' }).click();
    await expect(textarea).toHaveValue('# Unsaved edits');
    await expect(textarea).toBeFocused();

    // Clicking another doc opens confirmation AlertDialog; Discard changes switches cleanly
    await navFile(docs, 'AGENTS.md').click();
    await expect(page.getByRole('alertdialog')).toContainText('Unsaved changes');
    await page.getByRole('alertdialog').getByRole('button', { name: 'Discard changes' }).click();
    await expect(readerOf(docs)).toContainText('AGENTS.md');

    // The guard also protects subfolder and creation actions.
    await navFile(docs, 'PLAN.md').click();

    const reader = docs.locator('[data-documents-reader]');
    await reader.getByRole('button', { name: 'Edit document' }).click();
    const readerTextarea = reader.getByTestId('document-editor').locator('textarea');
    await readerTextarea.fill('# Unsaved reader draft');
    for (const action of [
      navRail(docs).getByRole('button', { name: 'design', exact: true }),
      docs.getByTestId('new-document-button'),
      docs.getByTestId('new-folder-button'),
    ]) {
      await action.click();
      await expect(page.getByRole('alertdialog')).toContainText('Unsaved changes');
      await page.getByRole('alertdialog').getByRole('button', { name: 'Keep editing' }).click();
      await expect(readerTextarea).toHaveValue('# Unsaved reader draft');
      await expect(readerTextarea).toBeFocused();
    }

    // Switch to Board tab and return -> draft & editing mode are preserved!
    await workspaceNav(page).getByRole('link', { name: 'Board', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Board', exact: true })).toBeVisible();
    await workspaceNav(page).getByRole('link', { name: 'Artifacts', exact: true }).click();
    await expect(reader.getByTestId('document-editor').locator('textarea')).toHaveValue('# Unsaved reader draft');

    // Close document button prompts AlertDialog when dirty; Keep editing keeps typed draft
    await reader.getByRole('button', { name: 'Close document' }).click();
    await expect(page.getByRole('alertdialog')).toContainText('Unsaved changes');
    await page.getByRole('alertdialog').getByRole('button', { name: 'Keep editing' }).click();
    await expect(reader.getByTestId('document-editor').locator('textarea')).toHaveValue('# Unsaved reader draft');

    // Escape inside Reader when dirty prompts AlertDialog too -> Discard returns to Reader preview, second Escape closes Reader
    await page.keyboard.press('Escape');
    await expect(page.getByRole('alertdialog')).toContainText('Unsaved changes');
    await page.getByRole('alertdialog').getByRole('button', { name: 'Discard changes' }).click();
    await expect(reader.getByTestId('document-editor')).toHaveCount(0);
    await expect(reader).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(reader).toHaveCount(0);
  });

  test('detects external SSE edits and resolves 409 CONFLICT via Save as copy, Overwrite with mine, and Load latest', async ({ page }) => {
    const store = createMutableDocsStore();
    let releaseSse!: () => void;
    let sseReleased = false;
    const sseGate = new Promise<void>((resolve) => {
      releaseSse = () => {
        sseReleased = true;
        resolve();
      };
    });
    await page.route('**/api/workspace/demo/screen-events**', async (route) => {
      if (sseReleased) {
        return route.fulfill({ status: 200, contentType: 'text/event-stream', body: `${STREAM_HEAD}${PING}` }).catch(() => {});
      }
      await sseGate;
      await route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: `${STREAM_HEAD}${frame('files', { timestamp: new Date().toISOString() }, 'ext-1')}`,
      }).catch(() => {});
    });
    await store.install(page);
    await page.goto('/#/workspaces/demo/documents');

    const docs = docsRegion(page);
    await (await aiCard(docs)).click();
    await readerOf(docs).getByRole('button', { name: 'Edit document' }).click();
    const editor = readerOf(docs).getByTestId('document-editor');
    const textarea = editor.locator('textarea');
    await textarea.fill('# My Local Edits');

    // External modification triggers SSE files invalidation -> calm notice without wiping draft
    store.bumpExternal('PLAN.md', '# External V2 on disk');
    releaseSse();
    await expect(editor.getByTestId('document-external-change-notice')).toBeVisible();
    await expect(textarea).toHaveValue('# My Local Edits');

    // Clicking Save gets 409 CONFLICT -> preserves typed draft and offers recovery buttons in an inline row
    await readerOf(docs).getByRole('button', { name: 'Save document', exact: true }).click();
    const conflictBar = editor.getByTestId('document-conflict-bar');
    await expect(conflictBar).toBeVisible();
    await expect(textarea).toHaveValue('# My Local Edits');
    await assertReadableAndPressable(docs);

    const overwriteBtn = conflictBar.getByRole('button', { name: 'Overwrite with mine' });
    const copyBtn = conflictBar.getByRole('button', { name: 'Save as copy' });
    const [overwriteBox, copyBox, barBox] = await Promise.all([
      overwriteBtn.boundingBox(),
      copyBtn.boundingBox(),
      conflictBar.boundingBox(),
    ]);
    expect(overwriteBox!.x - barBox!.x).toBeLessThan(40);
    expect(copyBox!.x).toBeGreaterThan(overwriteBox!.x);

    // If a third external edit lands while the conflict bar is open, Overwrite with mine checks currentRevision instead of blindly clobbering
    store.bumpExternal('PLAN.md', '# External V2.5 on disk');
    await overwriteBtn.click();
    await expect(conflictBar).toBeVisible();
    await expect(textarea).toHaveValue('# My Local Edits');
    expect(store.docs.get('PLAN.md')?.content).toBe('# External V2.5 on disk');

    // Save as copy writes PLAN-copy.md with typed draft intact
    await copyBtn.click();
    await expect(readerOf(docs)).toContainText('PLAN-copy.md');
    await expect(readerOf(docs)).toContainText('My Local Edits');
    expect(store.docs.get('PLAN-copy.md')?.content).toBe('# My Local Edits');
    expect(store.docs.get('PLAN.md')?.content).toBe('# External V2.5 on disk');

    // Switch back to the original for Load latest and Overwrite with mine.
    await navFile(docs, 'PLAN.md').click();

    const reader = docs.locator('[data-documents-reader]');
    await reader.getByRole('button', { name: 'Edit document' }).click();
    const readerTextarea = reader.getByTestId('document-editor').locator('textarea');
    await readerTextarea.fill('# Overwrite candidate');
    store.bumpExternal('PLAN.md', '# External V3');
    await reader.getByRole('button', { name: 'Save document', exact: true }).click();
    const readerConflict = reader.getByTestId('document-conflict-bar');
    await expect(readerConflict).toBeVisible();
    await readerConflict.getByRole('button', { name: 'Overwrite with mine' }).click();
    await expect(reader.getByTestId('document-editor')).toHaveCount(0);
    expect(store.docs.get('PLAN.md')?.content).toBe('# Overwrite candidate');

    // Load latest replaces conflict draft cleanly
    await reader.getByRole('button', { name: 'Edit document' }).click();
    await reader.getByTestId('document-editor').locator('textarea').fill('# Stale candidate');
    store.bumpExternal('PLAN.md', '# Fresh disk V4');
    await reader.getByRole('button', { name: 'Save document', exact: true }).click();
    await reader.getByTestId('document-conflict-bar').getByRole('button', { name: 'Load latest' }).click();
    await expect(reader.getByTestId('document-editor').locator('textarea')).toHaveValue('# Fresh disk V4');
  });

  test('uploads Markdown & PNG, drops duplicate with Keep both / Skip, and rejects .exe inline', async ({ page }) => {
    const store = createMutableDocsStore();
    await store.install(page);
    await page.goto('/#/workspaces/demo/documents');

    const docs = docsRegion(page);
    const fileInput = docs.locator('input[type="file"]');

    // Batch upload: valid markdown, valid PNG, and rejected .exe
    await fileInput.setInputFiles([
      { name: 'uploaded-note.md', mimeType: 'text/markdown', buffer: Buffer.from('# Uploaded Note\n\nVia upload.') },
      { name: 'diagram.png', mimeType: 'image/png', buffer: PICTURE },
      { name: 'bad.exe', mimeType: 'application/octet-stream', buffer: Buffer.from('MZ') },
    ]);

    const errorBanner = docs.getByTestId('upload-error-banner');
    await expect(errorBanner).toContainText('bad.exe');
    const [errBannerBox, dismissBox] = await Promise.all([
      errorBanner.boundingBox(),
      errorBanner.getByRole('button', { name: 'Dismiss' }).boundingBox(),
    ]);
    expect(errBannerBox!.width).toBeGreaterThan(250);
    expect(dismissBox!.x).toBeGreaterThan(errBannerBox!.x + 120);
    expect(dismissBox!.x + dismissBox!.width).toBeLessThanOrEqual(errBannerBox!.x + errBannerBox!.width + 1);
    await expect(docs.locator('button[data-doc-path="uploaded-note.md"]').first()).toBeVisible();
    await expect(docs.locator('button[data-doc-path="diagram.png"]').first()).toBeVisible();
    await errorBanner.getByRole('button', { name: 'Dismiss' }).click();
    await expect(errorBanner).toHaveCount(0);

    // Drag-and-drop duplicate PLAN.md -> conflict prompt with Keep both / Skip
    const dropSurface = docs.locator('section[aria-label="Artifacts list"]');
    const dataTransfer = await page.evaluateHandle(() => {
      const dt = new DataTransfer();
      dt.items.add(new File(['# Copy of PLAN'], 'PLAN.md', { type: 'text/markdown' }));
      return dt;
    });
    await dropSurface.dispatchEvent('dragenter', { dataTransfer });
    await expect(docs.getByTestId('documents-drop-zone')).toBeVisible();
    await dropSurface.dispatchEvent('drop', { dataTransfer });

    const conflictBanner = docs.getByTestId('upload-conflict-banner');
    await expect(conflictBanner).toContainText('PLAN.md already exists');
    const [confBannerBox, keepBothBox] = await Promise.all([
      conflictBanner.boundingBox(),
      conflictBanner.getByRole('button', { name: 'Keep both' }).boundingBox(),
    ]);
    expect(confBannerBox!.width).toBeGreaterThan(250);
    expect(keepBothBox!.x).toBeGreaterThan(confBannerBox!.x + 120);
    await conflictBanner.getByRole('button', { name: 'Keep both' }).click();
    await expect(conflictBanner).toHaveCount(0);
    await expect(docs.locator('button[data-doc-path="PLAN-2.md"]').first()).toBeVisible();
    expect(store.docs.get('PLAN-2.md')?.content).toBe('# Copy of PLAN');
  });

  test('typing in the editor during an upload keeps the text', async ({ page }) => {
    const store = createMutableDocsStore();
    await store.install(page);
    await page.route('**/documents/upload', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await route.fallback();
    });
    await page.goto('/#/workspaces/demo/documents');

    const docs = docsRegion(page);
    await (await aiCard(docs)).click();
    await readerOf(docs).getByRole('button', { name: 'Edit document' }).click();
    const textarea = readerOf(docs).getByTestId('document-editor').locator('textarea');
    await expect(textarea).toBeVisible();

    await docs.locator('input[type="file"]').setInputFiles([
      { name: 'during-edit.md', mimeType: 'text/markdown', buffer: Buffer.from('# During edit') },
    ]);
    await textarea.fill('# TYPED WHILE UPLOADING');

    await expect(docs.getByTestId('upload-document-button')).toBeEnabled();
    expect(store.docs.has('during-edit.md')).toBe(true);
    await expect(navFile(docs, 'during-edit.md')).toBeVisible();
    await expect(textarea).toBeVisible();
    await expect(textarea).toHaveValue('# TYPED WHILE UPLOADING');
  });

  test('starting an edit during an upload keeps the editor on screen', async ({ page }) => {
    const store = createMutableDocsStore();
    await store.install(page);
    await page.route('**/documents/upload', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await route.fallback();
    });
    await page.goto('/#/workspaces/demo/documents');

    const docs = docsRegion(page);
    await (await aiCard(docs)).click();
    await docs.locator('input[type="file"]').setInputFiles([
      { name: 'during-edit-b.md', mimeType: 'text/markdown', buffer: Buffer.from('# During edit b') },
    ]);
    await readerOf(docs).getByRole('button', { name: 'Edit document' }).click();
    const textarea = readerOf(docs).getByTestId('document-editor').locator('textarea');
    await textarea.fill('# STARTED WHILE UPLOADING');

    await expect(docs.getByTestId('upload-document-button')).toBeEnabled();
    expect(store.docs.has('during-edit-b.md')).toBe(true);
    await expect(navFile(docs, 'during-edit-b.md')).toBeVisible();
    await expect(textarea).toBeVisible();
    await expect(textarea).toHaveValue('# STARTED WHILE UPLOADING');
  });

  test('disables editing with quiet reasons on AGENTS.md and SQLite PLAN.md, and hides write controls when archived', async ({ page }) => {
    const store = createMutableDocsStore({ sqlitePlan: true });
    await store.install(page, 'demo');
    await page.goto('/#/workspaces/demo/documents');

    const docs = docsRegion(page);
    await (await aiCard(docs, 'AGENTS.md')).click();
    await expect(readerOf(docs).getByRole('button', { name: 'Edit document' })).toHaveCount(0);
    await expect(readerOf(docs).getByTestId('reader-readonly-reason')).toContainText('Generated by ContextSpace — refreshed automatically.');

    await navFile(docs, 'PLAN.md').click();

    const reader = docs.locator('[data-documents-reader]');
    await expect(reader.getByRole('button', { name: 'Edit document' })).toHaveCount(0);
    await expect(reader.getByTestId('reader-readonly-reason')).toContainText('Managed on the Board database — edit steps on the Board.');

    // Archived workspace hides all creation/upload/edit controls
    await store.install(page, 'old');
    await page.goto('/#/workspaces/old/documents');
    const oldDocs = docsRegion(page);
    await expect(oldDocs.getByTestId('new-document-button')).toHaveCount(0);
    await expect(oldDocs.getByTestId('upload-document-button')).toHaveCount(0);
    await expect(oldDocs.getByTestId('new-folder-button')).toHaveCount(0);
    await oldDocs.locator('button[data-doc-path="design/plans/workspace-db.md"]').last().click();
    await expect(readerOf(oldDocs).getByRole('button', { name: 'Edit document' })).toHaveCount(0);
  });
});

test.describe('Documents page DC2 typing isolation in Split mode', () => {
  test.use({
    workspacesData: [[DEMO], { option: true }],
    sidebarDocked: false,
    viewport: { width: 1280, height: 800 },
  });

  test('typing / and Escape inside DocumentEditor never hijacks ResumeSessions in Split mode', async ({ page }) => {
    await page.addInitScript(() => {
      if (!sessionStorage.getItem('split-chat-dc2-seeded')) {
        localStorage.setItem('contextspace_chat_layout_v1', JSON.stringify({ hidden: false, percent: 45 }));
        sessionStorage.setItem('split-chat-dc2-seeded', '1');
      }
    });
    await page.route('**/api/terminals/bootstrap', (route) =>
      route.fulfill({ json: { token: 'test-token', expiresAt: Date.now() + 300_000 } }),
    );
    await page.route('**/api/terminals/demo/status', (route) =>
      route.fulfill({
        json: {
          available: true,
          sessions: [],
          targets: [{ id: 'claude', name: 'Claude', available: true, reason: null }],
        },
      }),
    );
    await page.route('**/api/workspace/demo/sessions*', (route) =>
      route.fulfill({
        json: {
          sessions: [
            {
              id: '0199a213-81c0-7800-8aa1-bbab2a035a51',
              assistant: 'claude',
              title: 'Claude architecture chat',
              threadKind: 'main',
              workspacePath: DEMO.workspacePath,
              recordedCwd: DEMO.workspacePath,
              createdAt: hoursAgo(5),
              updatedAt: hoursAgo(1),
              messageCount: 4,
            },
          ],
        },
      }),
    );
    const store = createMutableDocsStore();
    await store.install(page);
    await page.goto('/#/workspaces/demo/documents');

    const docs = docsRegion(page);
    const resumeSection = page.getByRole('region', { name: 'Continue a conversation' });
    const resumeSearch = resumeSection.getByPlaceholder('Search conversations or harnesses (/)');
    await resumeSearch.fill('claude');

    await (await aiCard(docs)).click();
    const reader = docs.locator('[data-documents-reader]');
    await expect(reader).toBeVisible();
    await reader.getByRole('button', { name: 'Edit document' }).click();
    const textarea = reader.getByTestId('document-editor').locator('textarea');
    await textarea.focus();
    await textarea.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(el.value.length, el.value.length));
    await page.keyboard.type(' /notes');
    await expect(resumeSearch).not.toBeFocused();
    await expect(resumeSearch).toHaveValue('claude');
    await expect(textarea).toHaveValue('# New canvas interaction\n\nInitial plan text. /notes');

    // Escape in dirty DocumentEditor triggers Unsaved changes dialog and leaves ResumeSessions untouched
    await page.keyboard.press('Escape');
    await expect(page.getByRole('alertdialog')).toContainText('Unsaved changes');
    await page.getByRole('alertdialog').getByRole('button', { name: 'Keep editing' }).click();
    await expect(textarea).toHaveValue('# New canvas interaction\n\nInitial plan text. /notes');
    await expect(resumeSearch).toHaveValue('claude');

    // Close dirty edit, then create a new doc in Split mode -> Save -> switch to Board & back stays in Preview mode (no stale edit mode)
    await reader.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Discard changes' }).click();
    await page.keyboard.press('Escape');
    await expect(reader).toHaveCount(0);

    await docs.getByTestId('new-document-button').click();
    const newDialog = page.getByRole('dialog', { name: 'New document' });
    await newDialog.getByLabel('File name').fill('split-note');
    await newDialog.getByRole('button', { name: 'Create & edit', exact: true }).click();
    const newTextarea = reader.getByTestId('document-editor').locator('textarea');
    await expect(newTextarea).toBeFocused();
    await newTextarea.fill('# Split Created\n\nSaved cleanly.');
    await reader.getByRole('button', { name: 'Save document', exact: true }).click();
    await expect(reader.getByTestId('document-editor')).toHaveCount(0);
    await expect(reader.getByRole('heading', { name: 'Split Created', level: 1 })).toBeVisible();

    await workspaceNav(page).getByRole('link', { name: 'Board', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Board', exact: true })).toBeVisible();
    await workspaceNav(page).getByRole('link', { name: 'Artifacts', exact: true }).click();
    await expect(reader).toBeVisible();
    await expect(reader.getByTestId('document-editor')).toHaveCount(0);
    await expect(reader.getByRole('heading', { name: 'Split Created', level: 1 })).toBeVisible();
  });
});

test.describe('Documents page DC2 fix1 regressions', () => {
  const BETA = {
    id: 'beta',
    branchName: 'beta',
    name: 'Second Workspace',
    description: 'Workspace isolation target',
    mode: 'worktree',
    repos: ['/dev/NexusFlow'],
    assistants: [],
    workspacePath: '/ws/beta',
    createdAt: '2026-11-02T00:00:00.000Z',
  };

  test.use({
    workspacesData: [[DEMO, BETA], { option: true }],
    viewport: { width: 1440, height: 900 },
  });

  test('fix1-1: preserves unsaved reader drafts across X close-panel, Ctrl+3 Terminal, and active Docs rail toggle, scoped per workspace', async ({ page }) => {
    await page.addInitScript(() => {
      if (!sessionStorage.getItem('dc2-fix1-1-seeded')) {
        localStorage.setItem('contextspace_chat_layout_v1', JSON.stringify({ hidden: true, percent: 48 }));
        sessionStorage.setItem('dc2-fix1-1-seeded', '1');
      }
    });
    await page.route('**/api/terminals/bootstrap', (route) =>
      route.fulfill({ json: { token: 'test-token', expiresAt: Date.now() + 300_000 } }),
    );
    await page.route('**/api/terminals/*/status', (route) =>
      route.fulfill({ json: { available: true, sessions: [], targets: [{ id: 'shell', name: 'Shell', available: true, reason: null }] } }),
    );
    await page.route('**/api/workspace/*/sessions*', (route) =>
      route.fulfill({ json: { sessions: [] } }),
    );

    const demoStore = createMutableDocsStore();
    const betaStore = createMutableDocsStore();
    await demoStore.install(page, 'demo');
    await betaStore.install(page, 'beta');

    await page.goto('/#/workspaces/demo/documents');
    const docs = docsRegion(page);

    // Edit PLAN.md, close panel with X, return via Docs rail -> draft intact
    await (await aiCard(docs)).click();
    await readerOf(docs).getByRole('button', { name: 'Edit document' }).click();
    const textarea = readerOf(docs).getByTestId('document-editor').locator('textarea');
    await textarea.fill('# CRITICAL UNSAVED WORK 999');

    await docs.getByRole('button', { name: 'Close this panel and give the chat the whole screen' }).click();
    await expect(page).toHaveURL(/#\/workspaces\/demo\/chat$/);
    await expect(docs).toHaveCount(0);

    // Clicking Docs in another workspace must NOT leak demo's draft into beta
    await page.goto('/#/workspaces/beta/documents');
    const betaDocs = docsRegion(page);
    await expect(readerOf(betaDocs).getByTestId('document-editor')).toHaveCount(0);

    // Returning to demo Docs restores the exact draft
    await page.goto('/#/workspaces/demo/documents');
    await expect(readerOf(docs).getByTestId('document-editor').locator('textarea')).toHaveValue('# CRITICAL UNSAVED WORK 999');

    // Start a fresh edit before testing Ctrl+3
    await readerOf(docs).getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Discard changes' }).click();
    await expect(readerOf(docs).getByTestId('document-editor')).toHaveCount(0);

    // Edit PLAN.md and press Ctrl+3 (Terminal), return via Docs rail -> draft intact

    const reader = docs.locator('[data-documents-reader]');
    await reader.getByRole('button', { name: 'Edit document' }).click();
    const readerTextarea = reader.getByTestId('document-editor').locator('textarea');
    await readerTextarea.fill('# CRITICAL READER DRAFT 888');

    await page.keyboard.press('Control+3');
    await expect(page).toHaveURL(/#\/workspaces\/demo\/chat$/);
    await expect(docs).toHaveCount(0);

    await workspaceNav(page).getByRole('link', { name: 'Artifacts', exact: true }).click();
    await expect(page).toHaveURL(/#\/workspaces\/demo\/documents$/);
    await expect(reader.getByTestId('document-editor').locator('textarea')).toHaveValue('# CRITICAL READER DRAFT 888');
  });

  test('returning after Terminal restores a draft and its nested evidence search and opener', async ({ page }) => {
    const path = 'design/evidence/archive/rare-report.md';
    const store = createMutableDocsStore({
      extraDocs: [{ path, kind: 'markdown', content: '# Rare report', revision: 'rare-1',
        modifiedAt: hoursAgo(1), editable: true, evidence: true }],
    });
    await store.install(page);
    await page.goto('/#/workspaces/demo/documents');
    const docs = docsRegion(page);
    await docs.getByRole('button', { name: /^design\b/ }).click();
    const search = docs.getByRole('searchbox');
    await search.fill('rare report');
    await expect(docs.getByText('No matching artifacts')).toBeVisible();
    await docs.getByRole('button', { name: 'Include evidence' }).click();
    const card = docs.locator(`[data-doc-path="${path}"]`);
    await card.click();
    const reader = readerOf(docs);
    await reader.getByRole('button', { name: 'Edit document' }).click();
    const draft = reader.getByTestId('document-editor').locator('textarea');
    await draft.fill('# Draft kept through Terminal');

    await page.keyboard.press('Control+3');
    await expect(page).toHaveURL(/#\/workspaces\/demo\/chat$/);
    await expect(docs).toHaveCount(0);
    await workspaceNav(page).getByRole('link', { name: 'Artifacts', exact: true }).click();
    await expect(draft).toHaveValue('# Draft kept through Terminal');
    await expect(search).toHaveValue('rare report');
    await expect(navRail(docs)).toContainText('Search results');

    await reader.getByRole('button', { name: 'Close document' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Discard changes' }).click();
    await expect(reader).toHaveCount(0);
    await expect(search).toHaveValue('rare report');
    await expect(docs.getByRole('button', { name: 'Hide evidence' })).toBeVisible();
    await expect(docs.getByRole('navigation', { name: 'Breadcrumbs' }).getByRole('button', { name: 'design' })).toBeVisible();
    await expect(card).toBeFocused();
  });

  for (const section of ['Changed lately', 'Documents & pages'] as const) {
    test(`Back after a Documents unmount focuses the card opened in ${section}`, async ({ page }) => {
      // PLAN.md now lives only in "For the AI"; a root document for people shows in both sections.
      await createMutableDocsStore({ extraDocs: [{ path: 'brief.md', kind: 'markdown', content: '# Brief', revision: 'brief-1', modifiedAt: hoursAgo(0.2), editable: true }] }).install(page);
      await page.goto('/#/workspaces/demo/documents');
      const docs = docsRegion(page);
      const cards = docs.locator('button[data-doc-path="brief.md"]');
      await expect(cards).toHaveCount(2);
      const opener = docs.getByRole('heading', { name: section }).locator('xpath=..').locator('button[data-doc-path="brief.md"]');

      await opener.click();
      const reader = readerOf(docs);
      await reader.getByRole('button', { name: 'Edit document' }).click();
      const draft = reader.getByTestId('document-editor').locator('textarea');
      await draft.fill('# Draft from a duplicate card');
      await page.keyboard.press('Control+3');
      await expect(docs).toHaveCount(0);
      await workspaceNav(page).getByRole('link', { name: 'Artifacts', exact: true }).click();
      await expect(draft).toHaveValue('# Draft from a duplicate card');

      await reader.getByRole('button', { name: 'Close document' }).click();
      await page.getByRole('alertdialog').getByRole('button', { name: 'Discard changes' }).click();
      await expect(reader).toHaveCount(0);
      await expect(opener).toBeFocused();
      await expect(opener).toBeInViewport({ ratio: 0.9 });
    });
  }

  test('Back after a Documents unmount brings a below-fold card into view before focusing it', async ({ page }) => {
    const path = 'design/plans/below-fold.md';
    const store = createMutableDocsStore({
      extraDocs: [
        ...Array.from({ length: 60 }, (_, index): MutableDocRecord => ({
          path: `design/plans/note-${index}.md`, kind: 'markdown', content: `# Note ${index}`, revision: `note-${index}`,
          modifiedAt: hoursAgo(1), editable: true,
        })),
        { path, kind: 'markdown', content: '# Below the fold', revision: 'below-1', modifiedAt: hoursAgo(24), editable: true },
      ],
    });
    await store.install(page);
    await page.goto('/#/workspaces/demo/documents');
    const docs = docsRegion(page);
    await docs.getByRole('button', { name: /^design\b/ }).click();
    await docs.getByRole('button', { name: /^plans\b/ }).click();
    const opener = docs.locator(`button[data-doc-path="${path}"]`);
    await expect(opener).toBeAttached();
    await expect(opener).not.toBeInViewport();
    await opener.click();

    const reader = readerOf(docs);
    await reader.getByRole('button', { name: 'Edit document' }).click();
    const draft = reader.getByTestId('document-editor').locator('textarea');
    await draft.fill('# Draft from a below-fold card');
    await page.keyboard.press('Control+3');
    await expect(docs).toHaveCount(0);
    await workspaceNav(page).getByRole('link', { name: 'Artifacts', exact: true }).click();
    await expect(draft).toHaveValue('# Draft from a below-fold card');

    await reader.getByRole('button', { name: 'Close document' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Discard changes' }).click();
    await expect(reader).toHaveCount(0);
    await expect(opener).toBeInViewport({ ratio: 0.9 });
    await expect(opener).toBeFocused();
  });

  test('fix1-2: keeps the same draft and editor when entering or leaving Split', async ({ page }) => {
    await page.addInitScript(() => {
      if (!sessionStorage.getItem('dc2-fix1-2-seeded')) {
        localStorage.setItem('contextspace_chat_layout_v1', JSON.stringify({ hidden: true, percent: 50 }));
        sessionStorage.setItem('dc2-fix1-2-seeded', '1');
      }
    });
    await page.route('**/api/terminals/bootstrap', (route) =>
      route.fulfill({ json: { token: 'test-token', expiresAt: Date.now() + 300_000 } }),
    );
    await page.route('**/api/terminals/demo/status', (route) =>
      route.fulfill({ json: { available: true, sessions: [], targets: [{ id: 'shell', name: 'Shell', available: true, reason: null }] } }),
    );
    await page.route('**/api/workspace/demo/sessions*', (route) =>
      route.fulfill({ json: { sessions: [] } }),
    );

    const store = createMutableDocsStore();
    await store.install(page, 'demo');
    await page.goto('/#/workspaces/demo/documents');

    const docs = docsRegion(page);
    await (await aiCard(docs)).click();
    await readerOf(docs).getByRole('button', { name: 'Edit document' }).click();
    const textarea = readerOf(docs).getByTestId('document-editor').locator('textarea');
    await textarea.fill('# SIDE DRAFT BEFORE SPLIT 777');

    const textbox = (await textarea.elementHandle())!;
    await expect(navRail(docs)).toBeVisible();
    // Toggle chat beside Docs, changing the width without moving the editor.
    await docs.getByRole('button', { name: 'Show the chat beside this' }).click();
    const chat = page.getByRole('region', { name: 'CLI Chat', exact: true });
    await expect(chat).toBeVisible();
    await expect(navRail(docs)).toBeHidden();

    const reader = docs.locator('[data-documents-reader]');
    await expect(reader).toBeVisible();
    await expect(reader.getByTestId('document-editor').locator('textarea')).toHaveValue('# SIDE DRAFT BEFORE SPLIT 777');

    // Reader must never overlap CLI Chat in Split mode
    const [readerBox, chatBox] = await Promise.all([reader.boundingBox(), chat.boundingBox()]);
    expect(readerBox!.x + readerBox!.width).toBeLessThanOrEqual(chatBox!.x + 1);
    expect(await textarea.evaluate((el, before) => el === before, textbox)).toBe(true);
    await docs.getByRole('button', { name: 'Hide the chat and give this the whole width' }).click();
    await expect(navRail(docs)).toBeVisible();
    await expect(textarea).toHaveValue('# SIDE DRAFT BEFORE SPLIT 777');
    expect(await textarea.evaluate((el, before) => el === before, textbox)).toBe(true);
  });

  test('fix1-3: guards relative Markdown link clicks in Reader Preview tab while dirty without orphaning drafts', async ({ page }) => {
    const store = createMutableDocsStore({
      extraDocs: [
        {
          path: 'other.md',
          kind: 'markdown',
          content: '# Other Document\n\nDestination content.',
          revision: 'rev-other-1',
          modifiedAt: hoursAgo(1.5),
          editable: true,
        },
      ],
    });
    await store.install(page, 'demo');
    await page.goto('/#/workspaces/demo/documents');

    const docs = docsRegion(page);
    await (await aiCard(docs)).click();


    const reader = docs.locator('[data-documents-reader]');
    await reader.getByRole('button', { name: 'Edit document' }).click();
    const editor = reader.getByTestId('document-editor');
    await editor.locator('textarea').fill('# Draft with link\n\nSee [other doc](other.md)');
    await editor.getByRole('tab', { name: 'Preview', exact: true }).click();
    await editor.getByRole('link', { name: 'other doc' }).click();

    // Unsaved changes AlertDialog must block immediate navigation
    const alert = page.getByRole('alertdialog');
    await expect(alert).toBeVisible();
    await expect(alert).toContainText('Unsaved changes');

    // Keep editing stays on PLAN.md with draft intact
    await alert.getByRole('button', { name: 'Keep editing' }).click();
    await expect(alert).toHaveCount(0);
    await expect(reader).toContainText('PLAN.md');
    await editor.getByRole('tab', { name: 'Write', exact: true }).click();
    await expect(editor.locator('textarea')).toHaveValue('# Draft with link\n\nSee [other doc](other.md)');

    // Click link again and Discard changes -> opens other.md and leaves NO orphaned draft on PLAN.md
    await editor.getByRole('tab', { name: 'Preview', exact: true }).click();
    await editor.getByRole('link', { name: 'other doc' }).click();
    await expect(alert).toBeVisible();
    await alert.getByRole('button', { name: 'Discard changes' }).click();
    await expect(reader).toContainText('other.md');
    await expect(reader.getByRole('heading', { name: 'Other Document', level: 1 })).toBeVisible();
    await expect(reader.getByTestId('document-editor')).toHaveCount(0);

    // Returning to PLAN.md must show disk content in preview, NOT orphaned dirty Edit mode
    await page.keyboard.press('Escape');
    await expect(reader).toHaveCount(0);
    await (await aiCard(docs)).click();

    await expect(reader.getByTestId('document-editor')).toHaveCount(0);
    await expect(reader.getByRole('heading', { name: 'New canvas interaction' })).toBeVisible();
  });

  test('fix1-4: restores focus to a visible control (never document.body) when exiting inline and expanded editors', async ({ page }) => {
    const store = createMutableDocsStore();
    await store.install(page, 'demo');
    await page.goto('/#/workspaces/demo/documents');

    const docs = docsRegion(page);
    const assertFocusedInsideDocs = async (contextLabel: string) => {
      await page.waitForTimeout(350);
      const info = await page.evaluate(() => {
        const active = document.activeElement as HTMLElement | null;
        const docsEl = document.querySelector('[data-documents-page]');
        return {
          tag: active?.tagName ?? null,
          inDocs: Boolean(active && docsEl?.contains(active)),
          visible: Boolean(active && !active.closest('[inert], [hidden]') && active.getClientRects().length > 0),
        };
      });
      expect(info.tag, `${contextLabel}: focus dropped to BODY`).not.toBe('BODY');
      expect(info.inDocs, `${contextLabel}: focus left DocumentsPage`).toBe(true);
      expect(info.visible, `${contextLabel}: focused hidden element`).toBe(true);
    };

    await (await aiCard(docs)).click();
    const reader = docs.locator('[data-documents-reader]');
    await reader.getByRole('button', { name: 'Edit document' }).click();
    const readerTextarea = reader.getByTestId('document-editor').locator('textarea');
    await expect(readerTextarea).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(reader.getByTestId('document-editor')).toHaveCount(0);
    await assertFocusedInsideDocs('reader clean Escape');

    // 2b. Reader Save
    await reader.getByRole('button', { name: 'Edit document' }).click();
    await readerTextarea.fill('# Reader Saved Focus Check');
    await reader.getByRole('button', { name: 'Save document', exact: true }).click();
    await expect(reader.getByTestId('document-editor')).toHaveCount(0);
    await assertFocusedInsideDocs('reader Save');

    // 2c. Reader dirty Escape -> Discard changes
    await reader.getByRole('button', { name: 'Edit document' }).click();
    await readerTextarea.fill('# Reader Dirty Discard Focus Check');
    await page.keyboard.press('Escape');
    await page.getByRole('alertdialog').getByRole('button', { name: 'Discard changes' }).click();
    await expect(reader.getByTestId('document-editor')).toHaveCount(0);
    await assertFocusedInsideDocs('reader dirty Escape -> Discard');

    // 3. Expanded Reader dirty Escape -> Discard changes
    await reader.getByRole('button', { name: 'Expand document' }).click();
    const expanded = page.getByTestId('document-viewer-expanded');
    await expect(expanded).toBeVisible();
    await expanded.getByRole('button', { name: 'Edit document' }).click();
    const expandedTextarea = expanded.getByTestId('document-editor').locator('textarea');
    await expect(expandedTextarea).toBeFocused();
    await expandedTextarea.fill('# Expanded Dirty Discard Focus Check');
    await page.keyboard.press('Escape');
    await page.getByRole('alertdialog').getByRole('button', { name: 'Discard changes' }).click();
    await expect(reader.getByTestId('document-editor')).toHaveCount(0);
    await assertFocusedInsideDocs('expanded reader dirty Escape -> Discard');
  });

  test('fix1-extra: covers active Docs rail toggle, Save & continue on a Preview link and expanded Escape focus', async ({ page }) => {
    await page.route('**/api/terminals/bootstrap', (route) =>
      route.fulfill({ json: { token: 'test-token', expiresAt: Date.now() + 300_000 } }),
    );
    await page.route('**/api/terminals/*/status', (route) =>
      route.fulfill({ json: { available: true, sessions: [], targets: [{ id: 'shell', name: 'Shell', available: true, reason: null }] } }),
    );
    await page.route('**/api/workspace/*/sessions*', (route) =>
      route.fulfill({ json: { sessions: [] } }),
    );

    const store = createMutableDocsStore({
      extraDocs: [
        {
          path: 'other.md',
          kind: 'markdown',
          content: '# Other Document\n\nDestination content.',
          revision: 'rev-other-1',
          modifiedAt: hoursAgo(1.5),
          editable: true,
        },
      ],
    });
    await store.install(page, 'demo');
    await page.goto('/#/workspaces/demo/documents');

    const docs = docsRegion(page);
    // Active Docs rail click toggles to chat and back without losing the draft
    await (await aiCard(docs)).click();
    await readerOf(docs).getByRole('button', { name: 'Edit document' }).click();
    await readerOf(docs).getByTestId('document-editor').locator('textarea').fill('# RAIL TOGGLE DRAFT');
    await workspaceNav(page).getByRole('link', { name: 'Artifacts', exact: true }).click();
    await expect(page).toHaveURL(/#\/workspaces\/demo\/chat$/);
    await expect(docs).toHaveCount(0);
    await workspaceNav(page).getByRole('link', { name: 'Artifacts', exact: true }).click();
    await expect(page).toHaveURL(/#\/workspaces\/demo\/documents$/);
    await expect(readerOf(docs).getByTestId('document-editor').locator('textarea')).toHaveValue('# RAIL TOGGLE DRAFT');

    // Save & continue on Preview link persists changes and navigates to other.md cleanly

    const reader = docs.locator('[data-documents-reader]');
    const editor = reader.getByTestId('document-editor');
    await editor.locator('textarea').fill('# Saved via Link\n\nSee [other doc](other.md)');
    await editor.getByRole('tab', { name: 'Preview', exact: true }).click();
    await editor.getByRole('link', { name: 'other doc' }).click();

    const alert = page.getByRole('alertdialog');
    await expect(alert).toBeVisible();
    await alert.getByRole('button', { name: 'Save & continue' }).click();
    await expect(reader).toContainText('other.md');
    expect(store.docs.get('PLAN.md')?.content).toBe('# Saved via Link\n\nSee [other doc](other.md)');

    // Expanded clean Escape & Save keep focus on a visible control (not BODY)
    await reader.getByRole('button', { name: 'Expand document' }).click();
    const expanded = page.getByTestId('document-viewer-expanded');
    await expanded.getByRole('button', { name: 'Edit document' }).click();
    await page.keyboard.press('Escape');
    await expect(expanded.getByTestId('document-editor')).toHaveCount(0);
    await page.waitForTimeout(100);
    expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('BODY');
  });
});

test.describe('DC2 adversarial probes', () => {
  test.use({
    workspacesData: [[DEMO], { option: true }],
    viewport: { width: 1440, height: 900 },
  });

  test('probe-A: Docs -> Board / Overview / Skills -> Docs keeps the reader editor active on return', async ({ page }) => {
    const store = createMutableDocsStore();
    await store.install(page, 'demo');
    await page.goto('/#/workspaces/demo/documents');

    const docs = docsRegion(page);
    await (await aiCard(docs)).click();
    await readerOf(docs).getByRole('button', { name: 'Edit document' }).click();
    const textarea = readerOf(docs).getByTestId('document-editor').locator('textarea');
    await textarea.fill('# SIDE DRAFT ACROSS BOARD');

    for (const [label, urlPattern] of [
      ['Board', /#\/workspaces\/demo\/board$/],
      ['Overview', /#\/workspaces\/demo\/overview$/],
      ['Skills', /#\/workspaces\/demo\/skills$/],
    ] as const) {
      await workspaceNav(page).getByRole('link', { name: label, exact: true }).click();
      await expect(page).toHaveURL(urlPattern);
      await expect(workspaceNav(page).getByRole('link', { name: label, exact: true })).toHaveAttribute('aria-current', 'page');
      await workspaceNav(page).getByRole('link', { name: 'Artifacts', exact: true }).click();
      await expect(page).toHaveURL(/#\/workspaces\/demo\/documents$/);
      await expect(workspaceNav(page).getByRole('link', { name: 'Artifacts', exact: true })).toHaveAttribute('aria-current', 'page');
      await expect(docs.locator('[data-documents-reader]')).toBeVisible();
      await expect(readerOf(docs).getByTestId('document-editor').locator('textarea')).toHaveValue('# SIDE DRAFT ACROSS BOARD');
    }
  });

  test('probe-B: Keep editing followed immediately (<50ms) by Escape must re-open discard dialog', async ({ page }) => {
    const store = createMutableDocsStore();
    await store.install(page, 'demo');
    await page.goto('/#/workspaces/demo/documents');

    const docs = docsRegion(page);
    await (await aiCard(docs)).click();
    await readerOf(docs).getByRole('button', { name: 'Edit document' }).click();
    const textarea = readerOf(docs).getByTestId('document-editor').locator('textarea');
    await textarea.fill('# SIDE DIRTY FAST ESCAPE');

    await page.keyboard.press('Escape');
    const alert = page.getByRole('alertdialog');
    await expect(alert).toBeVisible();
    await alert.getByRole('button', { name: 'Keep editing' }).click();
    // Immediate Escape right after Keep editing (within Base UI 200ms animation window)
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    await expect(alert).toBeVisible();
    await expect(alert).not.toHaveAttribute('data-ending-style', '');
  });

  test('probe-C: pressing Escape on Reader discardPrompt AlertDialog must preserve focus inside Reader (never BODY)', async ({ page }) => {
    const store = createMutableDocsStore();
    await store.install(page, 'demo');
    await page.goto('/#/workspaces/demo/documents');

    const docs = docsRegion(page);
    await (await aiCard(docs)).click();

    const reader = docs.locator('[data-documents-reader]');
    await reader.getByRole('button', { name: 'Edit document' }).click();
    await reader.getByTestId('document-editor').locator('textarea').fill('# READER ESCAPE ALERT');

    await page.keyboard.press('Escape');
    const alert = page.getByRole('alertdialog');
    await expect(alert).toBeVisible();
    // Dismiss AlertDialog with Escape (not Keep editing button)
    await page.keyboard.press('Escape');
    await expect(alert).toHaveCount(0);
    await page.waitForTimeout(250);
    const activeTag = await page.evaluate(() => document.activeElement?.tagName ?? null);
    const inReader = await page.evaluate(() => Boolean(document.querySelector('[data-documents-reader]')?.contains(document.activeElement)));
    expect(activeTag).not.toBe('BODY');
    expect(inReader).toBe(true);
  });

  test('probe-D: Discard changes and Save & continue -> select uncached editable doc with delayed preview must NOT focus disabled Edit button (BODY)', async ({ page }) => {
    const store = createMutableDocsStore({
      extraDocs: [
        {
          path: 'other.md',
          kind: 'markdown',
          content: '# Other Doc',
          revision: 'rev-other-1',
          modifiedAt: hoursAgo(2),
          editable: true,
        },
        {
          path: 'slow2.md',
          kind: 'markdown',
          content: '# Slow Doc 2',
          revision: 'rev-slow2-1',
          modifiedAt: hoursAgo(2.5),
          editable: true,
        },
      ],
    });
    await store.install(page, 'demo');
    await page.route('**/api/workspace/demo/documents/preview?*', async (route) => {
      const name = new URL(route.request().url()).searchParams.get('name') ?? '';
      if (name === 'other.md' || name === 'slow2.md') {
        await new Promise((r) => setTimeout(r, 350));
      }
      const doc = store.docs.get(name);
      if (!doc) return route.fulfill({ status: 404, json: { error: `Not found: ${name}` } });
      return route.fulfill({
        json: {
          name: doc.path,
          kind: doc.kind,
          size: Buffer.byteLength(doc.content, 'utf8'),
          modifiedAt: doc.modifiedAt,
          revision: doc.revision,
          editable: doc.editable,
          content: doc.content,
        },
      });
    });

    await page.goto('/#/workspaces/demo/documents');
    const docs = docsRegion(page);

    // 1. Discard changes -> uncached slow doc
    await (await aiCard(docs)).click();
    await readerOf(docs).getByRole('button', { name: 'Edit document' }).click();
    await readerOf(docs).getByTestId('document-editor').locator('textarea').fill('# DIRTY BEFORE DISCARD SELECT');

    await navFile(docs, 'other.md').click();
    const alert = page.getByRole('alertdialog');
    await expect(alert).toBeVisible();
    await alert.getByRole('button', { name: 'Discard changes' }).click();

    await page.waitForTimeout(100);
    const discardInfo = await page.evaluate(() => ({
      tag: document.activeElement?.tagName ?? null,
      disabled: (document.activeElement as HTMLButtonElement | null)?.disabled ?? false,
      inDocs: Boolean(document.querySelector('[data-documents-page]')?.contains(document.activeElement)),
    }));
    expect(discardInfo.tag).not.toBe('BODY');
    expect(discardInfo.disabled).toBe(false);
    expect(discardInfo.inDocs).toBe(true);

    // 2. Save & continue -> another uncached slow doc
    await navFile(docs, 'PLAN.md').click();
    await readerOf(docs).getByRole('button', { name: 'Edit document' }).click();
    await readerOf(docs).getByTestId('document-editor').locator('textarea').fill('# SAVED BEFORE SLOW2');

    await navFile(docs, 'slow2.md').click();
    await expect(alert).toBeVisible();
    await alert.getByRole('button', { name: 'Save & continue' }).click();

    await page.waitForTimeout(100);
    const saveInfo = await page.evaluate(() => ({
      tag: document.activeElement?.tagName ?? null,
      disabled: (document.activeElement as HTMLButtonElement | null)?.disabled ?? false,
      inDocs: Boolean(document.querySelector('[data-documents-page]')?.contains(document.activeElement)),
    }));
    expect(saveInfo.tag).not.toBe('BODY');
    expect(saveInfo.disabled).toBe(false);
    expect(saveInfo.inDocs).toBe(true);
    expect(store.docs.get('PLAN.md')?.content).toBe('# SAVED BEFORE SLOW2');
  });

  test('probe-E: Reader discardPrompt Save & continue / Save & close hitting 409 CONFLICT across all 3 actions must restore focus inside Reader (never BODY)', async ({ page }) => {
    const store = createMutableDocsStore({
      extraDocs: [
        {
          path: 'other.md',
          kind: 'markdown',
          content: '# Other Doc',
          revision: 'rev-other-1',
          modifiedAt: hoursAgo(2),
          editable: true,
        },
      ],
    });
    await store.install(page, 'demo');
    await page.goto('/#/workspaces/demo/documents');

    const docs = docsRegion(page);
    await (await aiCard(docs)).click();

    const reader = docs.locator('[data-documents-reader]');
    const alert = page.getByRole('alertdialog');

    const assertConflictFocus = async (label: string) => {
      await expect(reader.getByTestId('document-conflict-bar')).toBeVisible();
      await page.waitForTimeout(100);
      const info = await page.evaluate(() => ({
        tag: document.activeElement?.tagName ?? null,
        inReader: Boolean(document.querySelector('[data-documents-reader]')?.contains(document.activeElement)),
        inConflictBar: Boolean(document.querySelector('[data-testid="document-conflict-bar"]')?.contains(document.activeElement)),
      }));
      expect(info.tag, `${label}: dropped to BODY`).not.toBe('BODY');
      expect(info.inReader, `${label}: left Reader`).toBe(true);
      expect(info.inConflictBar, `${label}: did not focus conflict bar`).toBe(true);
    };

    // 1. open-link -> Save & continue -> 409
    await reader.getByRole('button', { name: 'Edit document' }).click();
    const editor = reader.getByTestId('document-editor');
    await editor.locator('textarea').fill('# Link draft\n\nSee [other](other.md)');
    await editor.getByRole('tab', { name: 'Preview', exact: true }).click();
    await editor.getByRole('link', { name: 'other' }).click();
    await expect(alert).toBeVisible();
    store.bumpExternal('PLAN.md', '# External edit 1');
    await alert.getByRole('button', { name: 'Save & continue' }).click();
    await assertConflictFocus('open-link 409');

    // Reset conflict via Load latest
    await reader.getByTestId('document-conflict-bar').getByRole('button', { name: 'Load latest' }).click();
    await editor.getByRole('tab', { name: 'Write', exact: true }).click();

    // 2. cancel-edit -> Save & continue -> 409
    await editor.locator('textarea').fill('# Cancel draft 409');
    await reader.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(alert).toBeVisible();
    store.bumpExternal('PLAN.md', '# External edit 2');
    await alert.getByRole('button', { name: 'Save & continue' }).click();
    await assertConflictFocus('cancel-edit 409');

    // Reset conflict via Load latest
    await reader.getByTestId('document-conflict-bar').getByRole('button', { name: 'Load latest' }).click();

    // 3. close-reader -> Save & close -> 409
    await editor.locator('textarea').fill('# Close draft 409');
    await reader.getByRole('button', { name: 'Close document', exact: true }).click();
    await expect(alert).toBeVisible();
    store.bumpExternal('PLAN.md', '# External edit 3');
    await alert.getByRole('button', { name: 'Save & close' }).click();
    await assertConflictFocus('close-reader 409');
  });

  test.describe('narrow Ask in CLI with slim sidebar (1040x800)', () => {
    test.use({
      sidebarDocked: false,
      viewport: { width: 1040, height: 800 },
    });

    test('probe-F: narrow Ask in CLI preserves the unsaved draft across chat unmount/remount', async ({ page }) => {
      await page.route('**/api/terminals/bootstrap', (route) =>
        route.fulfill({ json: { token: 'test-token', expiresAt: Date.now() + 300_000 } }),
      );
      await page.route('**/api/terminals/*/status', (route) =>
        route.fulfill({ json: { available: true, sessions: [], targets: [{ id: 'shell', name: 'Shell', available: true, reason: null }] } }),
      );
      await page.route('**/api/workspace/*/sessions*', (route) =>
        route.fulfill({ json: { sessions: [] } }),
      );
      const store = createMutableDocsStore();
      await store.install(page, 'demo');
      await page.goto('/#/workspaces/demo/documents');

      const docs = docsRegion(page);
      await (await aiCard(docs)).click();
      await readerOf(docs).getByRole('button', { name: 'Edit document' }).click();
      await readerOf(docs).getByTestId('document-editor').locator('textarea').fill('# NARROW ASK IN CLI DRAFT');
      await readerOf(docs).getByRole('button', { name: 'Ask in CLI' }).click();

      await expect(page).toHaveURL(/#\/workspaces\/demo\/chat$/);
      await expect(docs).toHaveCount(0);
      await workspaceNav(page).getByRole('link', { name: 'Artifacts', exact: true }).click();
      await expect(readerOf(docs).getByTestId('document-editor').locator('textarea')).toHaveValue('# NARROW ASK IN CLI DRAFT');
    });
  });

  test('probe-G: clicking relative & self Markdown links in DocumentEditor Preview tab guards unsaved draft cleanly', async ({ page }) => {
    const store = createMutableDocsStore({
      extraDocs: [
        {
          path: 'other.md',
          kind: 'markdown',
          content: '# Other Doc',
          revision: 'rev-other-1',
          modifiedAt: hoursAgo(2),
          editable: true,
        },
      ],
    });
    await store.install(page, 'demo');
    await page.goto('/#/workspaces/demo/documents');

    const docs = docsRegion(page);
    await (await aiCard(docs)).click();
    await readerOf(docs).getByRole('button', { name: 'Edit document' }).click();
    const editor = readerOf(docs).getByTestId('document-editor');
    await editor.locator('textarea').fill('# Side dirty link\n\nSee [other](other.md) and [self](PLAN.md) or [same file line](./PLAN.md#L20)');
    await editor.getByRole('tab', { name: 'Preview', exact: true }).click();

    // 1. Self-link inside the editor Preview must be a clean no-op
    await editor.getByRole('link', { name: 'self' }).click();
    await editor.getByRole('link', { name: 'same file line' }).click();
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(editor).toBeVisible();

    // 2. Link to other.md while dirty must open discard dialog; Keep editing preserves draft & focus
    await editor.getByRole('link', { name: 'other' }).click();
    const alert = page.getByRole('alertdialog');
    await expect(alert).toBeVisible();
    await alert.getByRole('button', { name: 'Keep editing' }).click();
    await expect(alert).toHaveCount(0);
    await page.waitForTimeout(100);
    const keepFocusTag = await page.evaluate(() => ({
      tag: document.activeElement?.tagName ?? null,
      inReader: Boolean(document.querySelector('[data-documents-reader]')?.contains(document.activeElement)),
    }));
    expect(keepFocusTag.tag).not.toBe('BODY');
    expect(keepFocusTag.inReader).toBe(true);

    // 3. Discard changes clears the edit and opens other.md in Reader
    await editor.getByRole('link', { name: 'other' }).click();
    await expect(alert).toBeVisible();
    await alert.getByRole('button', { name: 'Discard changes' }).click();
    const reader = docs.locator('[data-documents-reader]');
    await expect(reader).toBeVisible();
    await expect(reader).toContainText('other.md');
    await expect(readerOf(docs).getByTestId('document-editor')).toHaveCount(0);

    // Close Reader and verify Save & continue from a Preview link persists PLAN.md and opens other.md
    await page.keyboard.press('Escape');
    await expect(reader).toHaveCount(0);
    await (await aiCard(docs)).click();
    await readerOf(docs).getByRole('button', { name: 'Edit document' }).click();
    await editor.locator('textarea').fill('# Saved from side link\n\nSee [other](other.md)');
    await editor.getByRole('tab', { name: 'Preview', exact: true }).click();
    await editor.getByRole('link', { name: 'other' }).click();
    await expect(alert).toBeVisible();
    await alert.getByRole('button', { name: 'Save & continue' }).click();
    await expect(reader).toBeVisible();
    await expect(reader).toContainText('other.md');
    expect(store.docs.get('PLAN.md')?.content).toBe('# Saved from side link\n\nSee [other](other.md)');
    await expect(readerOf(docs).getByTestId('document-editor')).toHaveCount(0);
  });

  test('probe-H (#4c): clicking current breadcrumb while editing is a no-op; clearing search via current breadcrumb restores focus to breadcrumb', async ({ page }) => {
    const store = createMutableDocsStore();
    await store.install(page, 'demo');
    await page.goto('/#/workspaces/demo/documents');

    const docs = docsRegion(page);
    const crumbs = docs.getByRole('navigation', { name: 'Breadcrumbs' });

    await (await aiCard(docs)).click();
    await readerOf(docs).getByRole('button', { name: 'Edit document' }).click();
    const textarea = readerOf(docs).getByTestId('document-editor').locator('textarea');
    await textarea.fill('# DIRTY ROOT CRUMB CHECK');

    // Clicking current root breadcrumb ("All folders") without active search must be a clean no-op
    await crumbs.getByRole('button', { name: 'All folders' }).click();
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(textarea).toHaveValue('# DIRTY ROOT CRUMB CHECK');

    // Now search while dirty at root, click "All folders" breadcrumb -> Discard changes -> clears search and focuses breadcrumb (never BODY)
    await docs.getByPlaceholder('Find an artifact by title, words or path').fill('PLAN');
    await crumbs.getByRole('button', { name: 'All folders' }).click();
    const alert = page.getByRole('alertdialog');
    await expect(alert).toBeVisible();
    await alert.getByRole('button', { name: 'Discard changes' }).click();
    await expect(docs.getByPlaceholder('Find an artifact by title, words or path')).toHaveValue('');
    await page.waitForTimeout(100);
    const focusInfo = await page.evaluate(() => ({
      tag: document.activeElement?.tagName ?? null,
      text: document.activeElement?.textContent?.trim() ?? '',
    }));
    expect(focusInfo.tag).not.toBe('BODY');
    expect(focusInfo.text).toBe('All folders');
  });

  test('probe-I (#4d): 409 CONFLICT -> Load latest while on Preview tab in the reader never drops focus to BODY', async ({ page }) => {
    const store = createMutableDocsStore();
    await store.install(page, 'demo');
    await page.goto('/#/workspaces/demo/documents');

    const docs = docsRegion(page);
    await (await aiCard(docs)).click();
    const reader = docs.locator('[data-documents-reader]');
    await reader.getByRole('button', { name: 'Edit document' }).click();
    const readerEditor = reader.getByTestId('document-editor');
    await readerEditor.locator('textarea').fill('# Reader preview 409');
    await readerEditor.getByRole('tab', { name: 'Preview', exact: true }).click();
    store.bumpExternal('PLAN.md', '# Reader latest V3');
    await reader.getByRole('button', { name: 'Save document', exact: true }).click();
    await expect(readerEditor.getByTestId('document-conflict-bar')).toBeVisible();
    await readerEditor.getByTestId('document-conflict-bar').getByRole('button', { name: 'Load latest' }).click();
    await page.waitForTimeout(100);
    const readerFocus = await page.evaluate(() => ({
      tag: document.activeElement?.tagName ?? null,
      inReader: Boolean(document.querySelector('[data-documents-reader]')?.contains(document.activeElement)),
    }));
    expect(readerFocus.tag).not.toBe('BODY');
    expect(readerFocus.inReader).toBe(true);
  });

  test('pressing Save on a conflict in the reader moves focus to the conflict choices', async ({ page }) => {
    const store = createMutableDocsStore();
    await store.install(page, 'demo');
    await page.goto('/#/workspaces/demo/documents');

    const docs = docsRegion(page);
    await (await aiCard(docs)).click();

    const reader = docs.locator('[data-documents-reader]');
    await reader.getByRole('button', { name: 'Edit document' }).click();
    const readerEditor = reader.getByTestId('document-editor');
    await readerEditor.locator('textarea').fill('# Reader save conflict');
    store.bumpExternal('PLAN.md', '# Reader external');
    await reader.getByRole('button', { name: 'Save document', exact: true }).click();
    await expect(readerEditor.getByTestId('document-conflict-bar')).toBeVisible();
    await expect(readerEditor.getByTestId('document-conflict-bar').getByRole('button', { name: 'Overwrite with mine' })).toBeFocused();
    await expect(readerEditor.locator('textarea')).toHaveValue('# Reader save conflict');
  });

  test('Ctrl+S on a conflict keeps focus in the text', async ({ page }) => {
    const store = createMutableDocsStore();
    await store.install(page, 'demo');
    await page.goto('/#/workspaces/demo/documents');

    const docs = docsRegion(page);
    await (await aiCard(docs)).click();
    await readerOf(docs).getByRole('button', { name: 'Edit document' }).click();
    const editor = readerOf(docs).getByTestId('document-editor');
    const textarea = editor.locator('textarea');
    await textarea.fill('# Ctrl+S conflict');
    store.bumpExternal('PLAN.md', '# Ctrl+S external');
    await textarea.press('Control+s');
    await expect(editor.getByTestId('document-conflict-bar')).toBeVisible();
    await page.waitForTimeout(200);
    await expect(textarea).toBeFocused();
  });

  test('probe-J (#4e): Reader Inline Edit -> Expand -> Collapse -> 409 -> Load latest on Write tab focuses active textarea cleanly', async ({ page }) => {
    const store = createMutableDocsStore();
    await store.install(page, 'demo');
    await page.goto('/#/workspaces/demo/documents');

    const docs = docsRegion(page);
    await (await aiCard(docs)).click();

    const reader = docs.locator('[data-documents-reader]');
    await reader.getByRole('button', { name: 'Edit document' }).click();

    await reader.getByRole('button', { name: 'Expand document' }).click();
    const expanded = page.getByTestId('document-viewer-expanded');
    await expect(expanded).toBeVisible();
    await expect(page.getByTestId('document-editor')).toHaveCount(1);
    const expandedTextarea = expanded.getByTestId('document-editor').locator('textarea');
    await expandedTextarea.fill('# Edited while expanded');

    await expanded.getByRole('button', { name: 'Expand document' }).click();
    await expect(expanded).toHaveCount(0);

    const inlineTextarea = reader.getByTestId('document-editor').locator('textarea');
    await expect(inlineTextarea).toHaveValue('# Edited while expanded');

    // Trigger 409 -> Load latest and verify inline textarea receives focus (never BODY)
    store.bumpExternal('PLAN.md', '# Fresh server content after collapse');
    await reader.getByRole('button', { name: 'Save document', exact: true }).click();
    await expect(reader.getByTestId('document-conflict-bar')).toBeVisible();
    await reader.getByTestId('document-conflict-bar').getByRole('button', { name: 'Load latest' }).click();
    await expect(inlineTextarea).toHaveValue('# Fresh server content after collapse');
    await expect(inlineTextarea).toBeFocused();

    // Dirty Escape -> Keep editing after Expand -> Collapse must also return focus to inline textarea
    await inlineTextarea.fill('# Dirty after collapse');
    await page.keyboard.press('Escape');
    const alert = page.getByRole('alertdialog');
    await expect(alert).toBeVisible();
    await alert.getByRole('button', { name: 'Keep editing' }).click();
    await expect(inlineTextarea).toBeFocused();
  });

  test('PX1: Markdown picture opens in reader without nested buttons and returns focus on Escape', async ({ page }) => {
    await mockCatalogAndPreviews(page);
    await page.route('**/api/workspace/demo/documents/preview?*', (route) => {
      const name = new URL(route.request().url()).searchParams.get('name') ?? '';
      if (name === 'PLAN.md') {
        return route.fulfill({
          json: {
            name,
            kind: 'markdown',
            size: 180,
            modifiedAt: hoursAgo(1),
            content: [
              '# Plan with images',
              '',
              '![Mock screenshot](board-pictures/mock-shot.png)',
              '',
              '[![Linked pic](board-pictures/linked.png)](design/plans/workspace-db.md)',
              '',
              '![Remote pic](https://example.com/remote.png)',
            ].join('\n'),
          },
        });
      }
      if (name.endsWith('.png')) {
        return route.fulfill({ json: { name, kind: 'image', size: 250, modifiedAt: hoursAgo(1) } });
      }
      return route.fulfill({
        json: { name, kind: 'markdown', size: 140, modifiedAt: hoursAgo(1), content: `# Preview of ${name}` },
      });
    });

    await page.goto('/#/workspaces/demo/documents');
    const docs = docsRegion(page);
    const planCard = await aiCard(docs);
    await planCard.click();

    const reader = readerOf(docs);
    const readerPicBtn = reader.getByRole('button', { name: 'Mock screenshot', exact: true });
    await expect(readerPicBtn.locator('img')).toBeVisible();
    await expect(reader.getByRole('link').filter({ has: page.locator('button') })).toHaveCount(0);
    await expect(reader.locator('img[src="https://example.com/remote.png"]')).toBeVisible();
    await assertReadableAndPressable(docs);

    await readerPicBtn.focus();
    await readerPicBtn.press('Enter');
    await expect(reader.getByRole('img', { name: 'board-pictures/mock-shot.png' })).toBeVisible();
    await expect(reader.getByRole('button', { name: 'Close document', exact: true })).toBeFocused();
    await reader.getByRole('button', { name: 'View full screen' }).click();
    await expect(page.getByTestId('document-viewer-expanded')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('document-viewer-expanded')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(reader).toHaveCount(0);
    await expect(planCard).toBeFocused();

    await planCard.click();
    await readerPicBtn.click();
    await expect(reader.getByRole('img', { name: 'board-pictures/mock-shot.png' })).toBeVisible();
  });
});

const shareMarkdown = [
  '# Release handoff',
  '',
  'Send the **release notes** to the team.',
  '',
  '<!-- internal draft comment -->',
  '',
  '![Local screenshot](board-pictures/root-1440.png)',
  '',
  '| Check | Result |',
  '| --- | --- |',
  '| Tests | Passed |',
  '',
  '- [x] Reviewed',
].join('\n');

type ShareBrowser = Window & {
  shareClipboard: Record<string, string>;
  sharePrints: Array<{ sandbox: string | null; html: string | undefined; imagesReady: boolean }>;
};

async function stubShareClipboardAndPrint(page: Page) {
  await page.addInitScript(() => {
    if (window !== window.top) return;
    const browser = window as unknown as ShareBrowser;
    browser.shareClipboard = {};
    browser.sharePrints = [];
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text: string) => { browser.shareClipboard = { 'text/plain': text }; },
        write: async ([item]: ClipboardItem[]) => {
          browser.shareClipboard = Object.fromEntries(await Promise.all(
            item.types.filter(type => type !== 'image/png')
              .map(async type => [type, await (await item.getType(type)).text()]),
          ));
          if (item.types.includes('image/png')) {
            browser.shareClipboard['image/png'] = String((await item.getType('image/png')).size);
          }
        },
      },
    });

    const contentWindow = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow')!;
    Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', {
      ...contentWindow,
      get(this: HTMLIFrameElement) {
        const child = contentWindow.get!.call(this) as Window | null;
        if (child && this.title === 'Print document') {
          child.print = () => {
            const doc = this.contentDocument;
            browser.sharePrints.push({
              sandbox: this.getAttribute('sandbox'),
              html: doc?.documentElement.outerHTML,
              imagesReady: Array.from(doc?.images ?? []).every(img => img.complete && img.naturalWidth > 0),
            });
            queueMicrotask(() => child.dispatchEvent(new Event('afterprint')));
          };
        }
        return child;
      },
    });
  });
}

async function shareAction(page: Page, reader: Locator, action: string) {
  await reader.getByRole('button', { name: 'Share', exact: true }).click();
  await page.getByRole('menuitem', { name: action, exact: true }).click();
}

const readShareClipboard = (page: Page) => page.evaluate(() => (window as unknown as ShareBrowser).shareClipboard);
const readPrints = (page: Page) => page.evaluate(() => (window as unknown as ShareBrowser).sharePrints);

async function expectShareExport(page: Page, reader: Locator) {
  const downloaded = page.waitForEvent('download');
  await shareAction(page, reader, 'Export standalone HTML');
  const download = await downloaded;
  expect(download.suggestedFilename()).toBe('PLAN.html');
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  const html = Buffer.concat(chunks).toString('utf8');
  expect(html).toMatch(/^<!doctype html>/);
  expect(html).toContain('<h1>Release handoff</h1>');
  expect(html).toContain('<table>');
  expect(html).toContain('data:image/png;base64,');
  expect(html).not.toMatch(/<script\b|<link\b|internal draft comment/i);
  await expect(reader.getByRole('status')).toHaveText('Exported HTML');
}

async function mockSharablePlan(page: Page, workspaceId = 'demo') {
  await mockCatalogAndPreviews(page, workspaceId);
  await page.route(`**/api/workspace/${workspaceId}/documents/preview?name=PLAN.md`, (route) =>
    route.fulfill({ json: { name: 'PLAN.md', kind: 'markdown', content: shareMarkdown } }));
  await page.route(`**/api/workspace/${workspaceId}/documents/file?*`, (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get('name') === 'PLAN.md' && params.get('download') === '1') {
      return route.fulfill({
        contentType: 'text/markdown',
        headers: { 'content-disposition': 'attachment; filename="PLAN.md"' },
        body: shareMarkdown,
      });
    }
    return route.fulfill({ contentType: 'image/png', body: PICTURE });
  });
}

test.describe('DC3 document sharing', () => {
  test.use({ workspacesData: [[DEMO, OLD], { option: true }], viewport: { width: 1440, height: 900 } });

  test('shares Markdown from the wide reader with rich and raw copy, HTML export, original download and print', async ({ page }) => {
    await stubShareClipboardAndPrint(page);
    await mockSharablePlan(page);
    await page.goto('/#/workspaces/demo/documents');
    const docs = docsRegion(page);
    const reader = readerOf(docs);
    await (await aiCard(docs)).click();
    await expect(navRail(docs)).toBeVisible();
    await expect(reader.getByRole('heading', { name: 'Release handoff' })).toBeVisible();
    const share = reader.getByRole('button', { name: 'Share', exact: true });
    await expect(share).toHaveCSS('font-size', '12px');
    expect((await share.boundingBox())?.height).toBeGreaterThanOrEqual(24);

    await share.focus();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('menuitem', { name: 'Copy formatted' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(reader.getByRole('status')).toHaveText('Copied formatted');
    await expect(share).toBeFocused();
    const copied = await readShareClipboard(page);
    expect(copied['text/html']).toMatch(/<h1[^>]*>Release handoff<\/h1>/);
    expect(copied['text/html']).toContain('<strong>release notes</strong>');
    expect(copied['text/html']).not.toContain('internal draft comment');
    expect(copied['text/plain']).toContain('Send the release notes to the team.');
    expect(copied['text/plain']).not.toContain('**release notes**');

    await shareAction(page, reader, 'Copy Markdown');
    await expect(reader.getByRole('status')).toHaveText('Copied Markdown');
    expect((await readShareClipboard(page))['text/plain']).toBe(shareMarkdown);
    await expect(share).toBeFocused();

    await expectShareExport(page, reader);

    const original = page.waitForEvent('download');
    await shareAction(page, reader, 'Download original');
    const download = await original;
    expect(download.suggestedFilename()).toBe('PLAN.md');
    expect(new URL(download.url()).searchParams.get('download')).toBe('1');
    expect(await download.failure()).toBeNull();

    await shareAction(page, reader, 'Print / Save as PDF');
    await expect.poll(() => readPrints(page)).toEqual([expect.objectContaining({
      sandbox: 'allow-modals allow-same-origin',
      html: expect.stringContaining('<h1>Release handoff</h1>'),
      imagesReady: true,
    })]);
    const [print] = await readPrints(page);
    expect(print.html).toContain('@media print');
    expect(print.html).not.toMatch(/<script\b|internal draft comment/i);
    await expect(page.locator('iframe[title="Print document"]')).toHaveCount(0);
    await expect(reader).toBeVisible();
  });

  test('keeps expansion and the document open on Escape, and keeps the Split menu within the reader', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.addInitScript(() => {
      localStorage.setItem('ctxspace_sidebar_docked_v1', 'false');
      localStorage.setItem('contextspace_chat_layout_v1', JSON.stringify({ hidden: false, percent: 48 }));
    });
    await stubShareClipboardAndPrint(page);
    await mockSharablePlan(page);
    await page.goto('/#/workspaces/demo/documents');
    const docs = docsRegion(page);
    const reader = readerOf(docs);
    const chat = page.getByRole('region', { name: 'CLI Chat', exact: true });
    const menu = page.getByRole('menu');
    const share = reader.getByRole('button', { name: 'Share', exact: true });
    await expect(chat).toBeVisible();
    await (await aiCard(docs)).click();
    await expect(reader.getByRole('heading', { name: 'Release handoff' })).toBeVisible();
    await expect(navRail(docs)).toBeHidden();

    await share.click();
    await expect(menu).toBeVisible();
    const menuBox = (await menu.boundingBox())!;
    const chatBox = (await chat.boundingBox())!;
    expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(chatBox.x);
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(reader).toBeVisible();
    await expect(share).toBeFocused();
    await shareAction(page, reader, 'Copy formatted');
    await expect(reader.getByRole('status')).toHaveText('Copied formatted');
    await expectShareExport(page, reader);
    await expect(chat).toBeVisible();

    await reader.getByRole('button', { name: 'Expand document' }).click();
    const expanded = page.getByRole('dialog', { name: 'Expanded PLAN.md' });
    const expandedShare = expanded.getByRole('button', { name: 'Share', exact: true });
    await expandedShare.click();
    await expect(menu).toBeVisible();
    await expect(menu.locator('..')).toHaveCSS('z-index', '110');
    await expect(page.getByRole('menuitem', { name: 'Copy formatted' })).toBeInViewport();
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(expanded).toBeVisible();
    await expect(expandedShare).toBeFocused();
    await shareAction(page, expanded, 'Copy formatted');
    await expect(expanded.getByRole('status')).toHaveText('Copied formatted');
    await expectShareExport(page, expanded);
    await page.keyboard.press('Escape');
    await expect(expanded).toHaveCount(0);
    await expect(reader).toBeVisible();
  });

  test('copies a picture and keeps direct Download for Office files', async ({ page }) => {
    await stubShareClipboardAndPrint(page);
    await mockCatalogAndPreviews(page, 'demo', () => buildSampleCatalog({
      extraItems: [{
        name: 'brief.docx', path: 'brief.docx', folder: '', kind: 'download', title: 'Brief',
        size: 44, modifiedAt: hoursAgo(1), editable: false, evidence: false,
      }],
    }));
    await page.goto('/#/workspaces/demo/documents');
    const docs = docsRegion(page);
    const reader = readerOf(docs);
    const share = reader.getByRole('button', { name: 'Share', exact: true });
    await docs.getByRole('button', { name: /^board-pictures\b/ }).click();
    await docs.locator('button[data-doc-path="board-pictures/root-1440.png"]').click();
    await expect(reader.getByRole('img', { name: 'board-pictures/root-1440.png' })).toBeVisible();
    await expect(share).toBeVisible();
    await expect.soft(reader.getByRole('status')).toHaveCount(1, { timeout: 1000 });
    await expect.soft(reader.getByRole('button', { name: 'Copy picture', exact: true })).toHaveCount(0, { timeout: 1000 });
    await share.click();
    const menu = page.getByRole('menu');
    await expect(menu.getByRole('menuitem')).toHaveText(['Copy picture', 'Download original']);
    await menu.getByRole('menuitem', { name: 'Copy picture' }).click();
    await expect.poll(async () => Number((await readShareClipboard(page))['image/png'])).toBeGreaterThan(0);
    await expect(reader.getByRole('status').filter({ hasText: 'Copied picture' })).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(reader).toHaveCount(0);
    await docs.getByRole('navigation', { name: 'Breadcrumbs' }).getByRole('button', { name: 'All folders' }).click();
    // Without PLAN.md and AGENTS.md, Changed lately also lists brief.docx: open its folder card.
    await docs.locator('button[data-doc-path="brief.docx"]').last().click();
    await expect(reader.getByRole('link', { name: 'Download', exact: true })).toHaveAttribute('download', 'brief.docx');
    await share.click();
    await expect(menu.getByRole('menuitem')).toHaveText(['Download original']);
    await expect(menu.getByRole('menuitem')).toHaveAttribute('download', 'brief.docx');
  });

  test('shares in archived workspaces with the write controls hidden', async ({ page }) => {
    await stubShareClipboardAndPrint(page);
    await mockSharablePlan(page, 'old');
    await page.goto('/#/workspaces/old/documents');
    const docs = docsRegion(page);
    const reader = readerOf(docs);
    await expect(docs.getByTestId('new-document-button')).toHaveCount(0);
    await expect(docs.getByTestId('upload-document-button')).toHaveCount(0);
    await (await aiCard(docs)).click();
    await expect(reader.getByRole('heading', { name: 'Release handoff' })).toBeVisible();
    await expect(reader.getByRole('button', { name: 'Edit document' })).toHaveCount(0);
    await shareAction(page, reader, 'Copy Markdown');
    await expect(reader.getByRole('status')).toHaveText('Copied Markdown');
    expect((await readShareClipboard(page))['text/plain']).toBe(shareMarkdown);
  });

  test('keeps unsaved draft text safe in the inline and expanded editor', async ({ page }) => {
    await createMutableDocsStore().install(page);
    await page.goto('/#/workspaces/demo/documents');
    const docs = docsRegion(page);
    const reader = readerOf(docs);
    await (await aiCard(docs)).click();
    await expect(reader.getByRole('button', { name: 'Share', exact: true })).toBeVisible();
    await reader.getByRole('button', { name: 'Edit document' }).click();
    const draft = '# Unsaved sharing regression draft';
    await reader.getByTestId('document-editor').locator('textarea').fill(draft);
    await expect(reader.getByRole('button', { name: 'Share', exact: true })).toHaveCount(0);
    await reader.getByRole('button', { name: 'Expand document' }).click();
    const expanded = page.getByRole('dialog', { name: 'Expanded PLAN.md' });
    await expect(expanded.getByRole('button', { name: 'Share', exact: true })).toHaveCount(0);
    await expect(expanded.getByTestId('document-editor').locator('textarea')).toHaveValue(draft);
    await expanded.getByRole('button', { name: 'Expand document' }).click();
    await expect(reader.getByTestId('document-editor').locator('textarea')).toHaveValue(draft);
    await expect(reader.getByTestId('unsaved-changes-badge')).toBeVisible();
  });

  test('copies and prints static HTML after stripping active elements, handlers and unsafe links', async ({ page }) => {
    await stubShareClipboardAndPrint(page);
    await mockCatalogAndPreviews(page);
    const source = `<!doctype html><html><head><link rel="stylesheet" href="https://example.com/remote.css"></head><body>
      <h1>Safe HTML heading</h1><p onclick="void 0">Description</p>
      <script>window.printShareScriptRan = true</script>
      <a href="javascript:void(0)">Link text</a><img src="bad" alt="Example image" onerror="void 0">
      <iframe src="about:blank"></iframe><object data="bad"></object><embed src="bad"><form><input></form>
    </body></html>`;
    await page.route('**/api/workspace/demo/documents/preview?name=design%2Fmocks%2Fdocuments.html', (route) =>
      route.fulfill({ json: { name: 'design/mocks/documents.html', kind: 'html', content: source } }));
    await page.goto('/#/workspaces/demo/documents');
    const docs = docsRegion(page);
    const reader = readerOf(docs);
    await docs.getByRole('searchbox').fill('documents.html');
    await docs.locator('button[data-doc-path="design/mocks/documents.html"]').last().click();
    const htmlHeading = reader.frameLocator('iframe').getByRole('heading', { name: 'Safe HTML heading' });
    await expect(htmlHeading).toBeVisible();
    await shareAction(page, reader, 'Copy formatted');
    await expect(reader.getByRole('status')).toHaveText('Copied formatted');
    const copied = await readShareClipboard(page);
    const unsafe = /<(?:script|iframe|object|embed|form|link)\b|\bon(?:click|error)=|javascript:/i;
    expect(copied['text/html']).toContain('Safe HTML heading</h1>');
    expect(copied['text/html']).not.toMatch(unsafe);
    expect(copied['text/plain']).toContain('Description');
    await shareAction(page, reader, 'Copy HTML source');
    await expect(reader.getByRole('status')).toHaveText('Copied HTML source');
    expect((await readShareClipboard(page))['text/plain']).toBe(source);
    await shareAction(page, reader, 'Print / Save as PDF');
    await expect.poll(() => readPrints(page)).toHaveLength(1);
    const [print] = await readPrints(page);
    expect(print.sandbox).toBe('allow-modals allow-same-origin');
    expect(print.html).toContain('<h1>Safe HTML heading</h1>');
    expect(print.html).not.toMatch(unsafe);
    await expect(page.locator('iframe[title="Print document"]')).toHaveCount(0);
  });

  for (const theme of ['light', 'dark'] as const) {
    test(`meets Axe checks with the Share menu open in ${theme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme });
      await mockCatalogAndPreviews(page);
      await page.goto('/#/workspaces/demo/documents');
      const docs = docsRegion(page);
      await (await aiCard(docs)).click();
      await readerOf(docs).getByRole('button', { name: 'Share', exact: true }).click();
      const menu = page.getByRole('menu');
      await expect(menu).toBeVisible();
      await assertReadableAndPressable(menu);
      for (const item of await menu.getByRole('menuitem').all()) {
        expect((await item.boundingBox())?.height).toBeGreaterThanOrEqual(24);
      }
      const result = await new AxeBuilder({ page })
        .include('[data-documents-page]').include('[data-slot="menu-popup"]')
        // Base UI inserts focus sentinels without user-facing content around portaled menus.
        .exclude('[data-base-ui-focus-guard]')
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
      expect(result.violations).toEqual([]);
    });
  }
});

test.describe('repository documents', () => {
  const fullPath = 'ledger-sdk/docs/MIGRATION.md';
  const address = '/#/workspaces/demo/documents';
  const item = {
    repo: 'ledger-sdk', path: 'docs/MIGRATION.md', name: 'MIGRATION.md', folder: 'docs',
    kind: 'markdown', size: 128, modifiedAt: hoursAgo(1.1),
    title: 'Migration guide', excerpt: '', evidence: false,
  };

  test.use({ workspacesData: [[{ ...DEMO, repos: ['/dev/ledger-sdk'] }], { option: true }], viewport: { width: 1440, height: 900 } });

  async function setup(page: Page, options: { collision?: boolean; beforeSearch?: () => Promise<void>; incomplete?: boolean } = {}) {
    const workspaceItem = { ...item, path: fullPath, folder: 'ledger-sdk/docs', title: 'Workspace migration notes' };
    await mockCatalogAndPreviews(page, 'demo', () => buildSampleCatalog({
      extraItems: options.collision ? [workspaceItem] : [],
    }));
    await page.route('**/documents/repo-search?*', async (route) => {
      await options.beforeSearch?.();
      const query = new URL(route.request().url()).searchParams.get('q') ?? '';
      const items = ['MIGRATION', 'guide', 'MIGRATION.md', fullPath].includes(query)
        ? [{ ...item, exact: query === fullPath }] : [];
      await route.fulfill({ json: { items, truncated: false, incomplete: options.incomplete } });
    });
    await page.route('**/documents/repo-recent', (route) => route.fulfill({ json: { items: [item], incomplete: options.incomplete } }));
    await page.route('**/documents/preview?*', (route) => {
      const params = new URL(route.request().url()).searchParams;
      if (params.get('repo') !== item.repo) return route.fallback();
      expect(params.get('name')).toBe(item.path);
      return route.fulfill({ json: { ...item, name: item.path, content: '# Migrating the SDK\n\nRead the **upgrade steps**.' } });
    });
    await page.goto(address);
    return docsRegion(page);
  }

  test('finds a repository document by word, title, filename, and exact path', async ({ page }) => {
    const docs = await setup(page);
    const search = docs.getByRole('searchbox');
    for (const query of ['MIGRATION', 'guide', 'MIGRATION.md', fullPath]) {
      await search.fill(query);
      await expect(docs.getByRole('heading', { name: 'In your repositories' })).toBeVisible();
      const row = docs.getByRole('button', { name: /Migration guide.*ledger-sdk · docs\/MIGRATION.md/ });
      await expect(row).toBeVisible();
      if (query === fullPath) await expect(row).toContainText('Exact match');
    }
  });

  test('renders repository markdown read-only and restores focus on close', async ({ page }) => {
    const docs = await setup(page);
    const draftWrites: string[] = [];
    page.on('request', request => {
      if (request.url().includes('/documents/drafts') && request.method() !== 'GET') draftWrites.push(request.url());
    });
    await docs.getByRole('searchbox').fill('MIGRATION');
    const row = docs.getByRole('button', { name: /Migration guide.*ledger-sdk/ });
    await row.getByText('Migration guide', { exact: true }).click();
    const reader = readerOf(docs);
    await expect(reader.getByRole('heading', { name: 'Migrating the SDK' })).toBeVisible();
    await expect(reader.locator('strong')).toHaveText('upgrade steps');
    await expect(reader.getByText('in ledger-sdk · read-only', { exact: true })).toBeVisible();
    await expect(reader.getByRole('button', { name: 'Edit document' })).toHaveCount(0);
    const title = reader.locator('[data-reader-title]');
    await expect(title).toBeFocused();
    await expect(title).toHaveCSS('outline-style', 'none');
    await expect(title).toHaveCSS('box-shadow', 'none');
    expect(new URL(page.url()).hash).toBe(address.slice(1));
    await reader.getByRole('button', { name: 'Close document' }).filter({ visible: true }).click();
    await expect(row).toBeFocused();
    await row.press('Enter');
    await expect(title).toBeFocused();
    await expect(title).toHaveCSS('outline-style', 'none');
    await expect(title).toHaveCSS('text-decoration-line', 'underline');
    expect(draftWrites).toEqual([]);
  });

  test('keeps a workspace path and a same-named repository file apart', async ({ page }) => {
    const docs = await setup(page, { collision: true });
    const search = docs.getByRole('searchbox');
    await search.fill(fullPath);
    const workspace = docs.getByRole('button', { name: /Workspace migration notes/ });
    const repository = docs.getByRole('button', { name: /Migration guide.*ledger-sdk/ });
    await expect(repository).toBeVisible();
    expect(await workspace.evaluate((row, other) => Boolean(row.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING), await repository.elementHandle())).toBe(true);
    await workspace.click();
    const reader = readerOf(docs);
    await expect(reader.getByRole('heading', { name: `Live preview for ${fullPath}` })).toBeVisible();
    await expect(reader.getByRole('button', { name: 'Edit document' })).toBeVisible();
    await reader.getByRole('button', { name: 'Close document' }).filter({ visible: true }).click();
    await repository.click();
    await expect(reader.getByRole('heading', { name: 'Migrating the SDK' })).toBeVisible();
    await expect(reader.getByRole('button', { name: 'Edit document' })).toHaveCount(0);
  });

  test('opens an untracked repository document from Changed lately', async ({ page }) => {
    const docs = await setup(page);
    const recent = docs.getByRole('heading', { name: /Changed lately/ }).locator('..');
    await recent.getByRole('button', { name: /Migration guide.*ledger-sdk/ }).click();
    await expect(readerOf(docs).getByRole('heading', { name: 'Migrating the SDK' })).toBeVisible();
  });

  test('shows the same relative time on repository and workspace recent cards', async ({ page }) => {
    const docs = await setup(page);
    const recent = docs.getByRole('heading', { name: /Changed lately/ }).locator('..');
    // PLAN.md (1 h) is for the AI now, so the workspace card is the 2 h old SQLite document.
    for (const [title, ago] of [[/Workspace database in SQLite/, '· 2 h ago'], [/Migration guide.*ledger-sdk/, '· 1 h ago']] as const) {
      await expect(recent.getByRole('button', { name: title }).getByText(ago, { exact: true })).toBeVisible();
    }
  });

  test('reports incomplete repository listings alongside available documents', async ({ page }) => {
    const docs = await setup(page, { incomplete: true });
    await expect(docs.getByRole('status').filter({ hasText: 'Recent repository changes are incomplete.' })).toBeVisible();
    await expect(docs.getByRole('button', { name: /Migration guide.*ledger-sdk/ })).toBeVisible();
    await docs.getByRole('searchbox').fill('MIGRATION');
    await expect(docs.getByRole('status').filter({ hasText: 'Repository search is incomplete.' })).toBeVisible();
    await expect(docs.getByRole('button', { name: /Migration guide.*ledger-sdk/ })).toBeVisible();
  });

  for (const query of ['missing from everywhere', 'MIGRATION']) {
    test(`keeps the answer for "${query}" visible during a focus refetch`, async ({ page }) => {
      let release!: () => void;
      const pending = new Promise<void>(resolve => { release = resolve; });
      let holdSearch = false;
      const docs = await setup(page, { beforeSearch: () => holdSearch ? pending : Promise.resolve() });
      await docs.getByRole('searchbox').fill(query);
      const answer = query === 'MIGRATION'
        ? docs.getByRole('button', { name: /Migration guide.*ledger-sdk/ })
        : docs.getByText('No matching artifacts', { exact: true });
      await expect(answer).toBeVisible();
      holdSearch = true;
      const refetch = page.waitForRequest('**/documents/repo-search?*', { timeout: 5_000 });
      try {
        await page.evaluate(() => {
          for (const state of ['hidden', 'visible']) {
            Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
            document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
          }
        });
        await refetch;
        await expect(docs.getByRole('status').filter({ hasText: 'Searching repositories' })).toHaveCount(0, { timeout: 1_000 });
        await expect(answer).toBeVisible();
      } finally {
        release();
      }
    });
  }

  test('waits for repository search before showing the empty state', async ({ page }) => {
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const docs = await setup(page, { beforeSearch: () => pending });
    const search = docs.getByRole('searchbox');
    try {
      await search.fill('MIGRATION');
      await expect(docs.getByRole('status').filter({ hasText: 'Searching repositories' })).toBeVisible();
      await expect(docs.getByText('No matching artifacts', { exact: true })).toHaveCount(0);
    } finally {
      release();
    }
    await expect(docs.getByRole('button', { name: /Migration guide.*ledger-sdk/ })).toBeVisible();
    await search.fill('missing from everywhere');
    await expect(docs.getByText('No matching artifacts', { exact: true })).toBeVisible();
    await expect(docs.getByText(/workspace and its repositories/)).toBeVisible();
  });

  test('preserves search and an open repository document across a catalog refetch', async ({ page }) => {
    const docs = await setup(page);
    const search = docs.getByRole('searchbox');
    await search.fill('MIGRATION');
    await docs.getByRole('button', { name: /Migration guide.*ledger-sdk/ }).click();
    const reader = readerOf(docs);
    await expect(reader.getByRole('heading', { name: 'Migrating the SDK' })).toBeVisible();
    const refreshed = page.waitForResponse('**/documents/catalog');
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await refreshed;
    await expect(search).toHaveValue('MIGRATION');
    await expect(reader.getByRole('heading', { name: 'Migrating the SDK' })).toBeVisible();
  });
});

test.describe('DC4 local document recovery', () => {
  const other = { ...DEMO, id: 'other', branchName: 'other', name: 'Another workspace', workspacePath: '/ws/other' };
  const docPath = 'PLAN.md';
  const address = '/#/workspaces/demo/documents';
  /** PLAN.md is in the folded "For the AI" group: unfold it and return its card there. */
  const fileCard = (page: Page) => aiCard(docsRegion(page));
  const editor = (page: Page) => readerOf(docsRegion(page)).locator('textarea');

  test.use({ workspacesData: [[DEMO, other], { option: true }], viewport: { width: 1440, height: 900 } });

  async function editPlan(page: Page) {
    await (await fileCard(page)).click();
    await readerOf(docsRegion(page)).getByRole('button', { name: 'Edit document' }).click();
  }

  test('recovers focused typing on reload and retires the draft on Save or confirmed Discard', async ({ page }) => {
    const store = createMutableDocsStore();
    await store.install(page);
    await page.goto(address);
    await editPlan(page);
    await editor(page).fill('Typed with focus still in the textarea');
    await expect.poll(() => store.drafts.get(docPath)?.draft).toBe('Typed with focus still in the textarea');
    await expect(editor(page)).toBeFocused();
    await page.reload();
    // With "For the AI" folded, the recovered draft still shows at the root.
    await expect(aiFold(docsRegion(page))).toHaveAttribute('aria-expanded', 'false');
    await expect(docsRegion(page).locator('button[data-doc-path="PLAN.md"][data-doc-card-section="drafts"]')).toContainText('Unsaved draft');
    await expect((await fileCard(page))).toContainText('Unsaved draft');
    await (await fileCard(page)).click();
    await expect(editor(page)).toHaveValue('Typed with focus still in the textarea');
    await expect(readerOf(docsRegion(page)).getByText('Unsaved changes')).toBeVisible();
    await page.getByRole('button', { name: 'Save document' }).click();
    await expect.poll(() => store.drafts.has(docPath)).toBe(false);
    expect(store.docs.get(docPath)?.content).toBe('Typed with focus still in the textarea');

    await readerOf(docsRegion(page)).getByRole('button', { name: 'Edit document' }).click();
    await editor(page).fill('A draft to discard');
    await expect.poll(() => store.drafts.get(docPath)?.draft).toBe('A draft to discard');
    await page.reload();
    await (await fileCard(page)).click();
    await expect(editor(page)).toHaveValue('A draft to discard');
    await readerOf(docsRegion(page)).getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Discard changes' }).click();
    await expect.poll(() => store.drafts.has(docPath)).toBe(false);
    expect(store.docs.get(docPath)?.content).toBe('Typed with focus still in the textarea');
  });

  test('rebases newer typing when an earlier Save finishes', async ({ page }) => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    const store = createMutableDocsStore({ beforeSave: () => pending });
    await store.install(page);
    await page.goto(address);
    await editPlan(page);
    await editor(page).fill('# First edit');
    await expect.poll(() => store.drafts.get(docPath)?.draft).toBe('# First edit');
    try {
      await page.getByRole('button', { name: 'Save document' }).click();
      await expect(page.getByRole('button', { name: 'Save document' })).toBeDisabled();
      await editor(page).fill('# First edit and newer characters');
    } finally {
      finish();
    }
    await expect(editor(page)).toHaveValue('# First edit and newer characters');
    await expect(readerOf(docsRegion(page)).getByText('Unsaved changes')).toBeVisible();
    await expect.poll(() => store.drafts.get(docPath)).toMatchObject({
      draft: '# First edit and newer characters',
      baseContent: '# First edit',
      baseRevision: expect.stringMatching(/^rev-/),
    });
    expect(store.drafts.get(docPath)?.baseRevision).toBe(store.docs.get(docPath)?.revision);
    await page.reload();
    await (await fileCard(page)).click();
    await expect(editor(page)).toHaveValue('# First edit and newer characters');
  });

  test('keeps the original base revision when a file changes while closed', async ({ page }) => {
    const store = createMutableDocsStore();
    await store.install(page);
    await page.goto(address);
    await editPlan(page);
    await editor(page).fill('My recovered edits');
    await expect.poll(() => store.drafts.get(docPath)?.draft).toBe('My recovered edits');
    await page.goto('about:blank');
    store.bumpExternal(docPath, 'New text from disk');
    await page.goto(address);
    await (await fileCard(page)).click();
    await expect(editor(page)).toHaveValue('My recovered edits');
    await page.getByRole('button', { name: 'Save document' }).click();
    const conflict = page.getByTestId('document-conflict-bar');
    await expect(conflict.getByRole('button', { name: 'Overwrite with mine' })).toBeVisible();
    await expect(conflict.getByRole('button', { name: 'Save as copy' })).toBeVisible();
    await conflict.getByRole('button', { name: 'Load latest' }).click();
    await expect(editor(page)).toHaveValue('New text from disk');
    await expect.poll(() => store.drafts.has(docPath)).toBe(false);
  });

  test('opens a draft from a missing file and can recreate it after the save conflict', async ({ page }) => {
    const store = createMutableDocsStore();
    await store.install(page);
    await page.goto(address);
    await editPlan(page);
    await editor(page).fill('Text for the file that moved');
    await expect.poll(() => store.drafts.get(docPath)?.draft).toBe('Text for the file that moved');
    await page.goto('about:blank');
    store.docs.delete(docPath);
    await page.goto(address);
    await docsRegion(page).locator('button[data-doc-card-section="drafts"]').click();
    await expect(editor(page)).toHaveValue('Text for the file that moved');
    await page.getByRole('button', { name: 'Save document' }).click();
    const conflict = page.getByTestId('document-conflict-bar');
    await expect(conflict).toContainText('removed or moved on disk');
    await expect(conflict.getByRole('button', { name: 'Save as copy' })).toBeVisible();
    await conflict.getByRole('button', { name: 'Overwrite with mine' }).click();
    await expect.poll(() => store.docs.get(docPath)?.content).toBe('Text for the file that moved');
    await expect.poll(() => store.drafts.has(docPath)).toBe(false);
  });

  test('a stale window cannot clear the newer draft when it discards', async ({ page }) => {
    const store = createMutableDocsStore();
    await store.install(page);
    await page.goto(address);
    await editPlan(page);
    await editor(page).fill('Older window text');
    await expect.poll(() => store.drafts.get(docPath)?.draft).toBe('Older window text');
    const before = store.drafts.get(docPath)!;
    store.drafts.set(docPath, { ...before, draft: 'Newer window text', draftRevision: before.draftRevision + 1 });
    await readerOf(docsRegion(page)).getByRole('button', { name: 'Cancel', exact: true }).click();
    const stale = page.waitForResponse((response) =>
      response.request().method() === 'DELETE' && response.url().includes('/documents/drafts?'),
    );
    await page.getByRole('alertdialog').getByRole('button', { name: 'Discard changes' }).click();
    expect((await stale).status()).toBe(409);
    expect(store.drafts.get(docPath)?.draft).toBe('Newer window text');
  });

  test('warns when storage is unavailable and keeps all text until a retry succeeds', async ({ page }) => {
    const store = createMutableDocsStore();
    store.draftStorage.unavailable = true;
    await store.install(page);
    await page.goto(address);
    await editPlan(page);
    const text = 'Every character stays right here.';
    await editor(page).fill(text);
    const warning = page.getByRole('alert').filter({ hasText: 'Your draft could not be saved locally.' });
    await expect(warning).toContainText('Save the document or copy your text before leaving.');
    await expect(editor(page)).toHaveValue(text);
    store.draftStorage.unavailable = false;
    await editor(page).press('End');
    await editor(page).press('!');
    await expect(warning).toHaveCount(0);
    await expect.poll(() => store.drafts.get(docPath)?.draft).toBe(text + '!');
  });

  test('clears a local storage warning when Save succeeds and Edit is reopened', async ({ page }) => {
    const store = createMutableDocsStore();
    store.draftStorage.unavailable = true;
    await store.install(page);
    await page.goto(address);
    await editPlan(page);
    await editor(page).fill('Saved directly to the document');
    const warning = page.getByRole('alert').filter({ hasText: 'Your draft could not be saved locally.' });
    await expect(warning).toBeVisible();
    await page.getByRole('button', { name: 'Save document' }).click();
    await readerOf(docsRegion(page)).getByRole('button', { name: 'Edit document' }).click();
    await expect(editor(page)).toHaveValue('Saved directly to the document');
    await expect(warning).toHaveCount(0);
  });

  test('an idle window can persist a draft after another window saves', async ({ page, context, configData }) => {
    const store = createMutableDocsStore();
    await store.install(page);
    const loaded = page.waitForResponse('**/api/workspace/demo/documents/drafts');
    await page.goto(address);
    expect(await (await loaded).json()).toEqual({ drafts: [], retiredRevisions: {} });

    const otherWindow = await context.newPage();
    try {
      await otherWindow.route('**/api/config', (route) => route.fulfill({ json: configData }));
      await otherWindow.route('**/api/workspaces', (route) => route.fulfill({ json: [DEMO] }));
      await store.install(otherWindow);
      await otherWindow.goto(address);
      await editPlan(otherWindow);
      await editor(otherWindow).fill('Saved in the other window');
      await expect.poll(() => store.drafts.get(docPath)?.draft).toBe('Saved in the other window');
      const retired = otherWindow.waitForResponse((response) =>
        response.request().method() === 'DELETE' && response.url().includes('/documents/drafts?'),
      );
      await otherWindow.getByRole('button', { name: 'Save document' }).click();
      expect(await (await retired).json()).toMatchObject({ deleted: true, currentDraftRevision: 2 });
    } finally {
      await otherWindow.close();
    }

    await editPlan(page);
    await expect(editor(page)).toHaveValue('Saved in the other window');
    await editor(page).fill('A new draft from the idle window');
    await expect.poll(() => store.drafts.get(docPath)?.draft).toBe('A new draft from the idle window');
    await expect(page.getByText('Another window changed the local draft.')).toHaveCount(0);
  });

  test('discarding a stale edit releases its warning and protects drafts from another window', async ({ page }) => {
    const store = createMutableDocsStore();
    await store.install(page);
    await page.goto(address);
    await editPlan(page);
    await editor(page).fill('First local edit');
    await expect.poll(() => store.drafts.get(docPath)?.draft).toBe('First local edit');
    const before = store.drafts.get(docPath)!;
    store.drafts.set(docPath, { ...before, draft: 'Other window edit', draftRevision: before.draftRevision + 1 });
    await editor(page).fill('Conflicting local edit');
    const warning = page.getByText('Another window changed the local draft.');
    await expect(warning).toBeVisible();

    const draftDeletes: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'DELETE' && request.url().includes('/documents/drafts?')) draftDeletes.push(request.url());
    });
    await readerOf(docsRegion(page)).getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Discard changes' }).click();
    await readerOf(docsRegion(page)).getByRole('button', { name: 'Edit document' }).click();
    await expect(warning).toHaveCount(0);
    await editor(page).fill('A new edit while the other draft is active');
    await expect(warning).toBeVisible();
    expect(draftDeletes).toEqual([]);
    expect(store.drafts.get(docPath)?.draft).toBe('Other window edit');
  });

  test('shows a nested recovered draft at the Documents root', async ({ page }) => {
    const store = createMutableDocsStore();
    const name = 'design/plans/workspace-db.md';
    const file = store.docs.get(name)!;
    store.drafts.set(name, {
      name, draft: '# Recovered nested draft', baseContent: file.content, baseRevision: file.revision,
      draftRevision: 1, updatedAt: new Date().toISOString(),
    });
    await store.install(page);
    await page.goto(address);
    await expect(docsRegion(page).getByText('Recovered drafts', { exact: true })).toBeVisible();
    const card = docsRegion(page).locator(`button[data-doc-card-section="drafts"][data-doc-path="${name}"]`);
    await expect(card).toBeVisible();
    await card.click();
    await expect(editor(page)).toHaveValue('# Recovered nested draft');
  });

  test('keeps drafts for the same document path in separate workspaces', async ({ page }) => {
    const first = createMutableDocsStore();
    const second = createMutableDocsStore();
    await first.install(page);
    await second.install(page, 'other');
    await page.goto(address);
    await editPlan(page);
    await editor(page).fill('Draft for demo only');
    await expect.poll(() => first.drafts.has(docPath)).toBe(true);
    await page.goto('/#/workspaces/other/documents');
    await expect((await fileCard(page))).not.toContainText('Unsaved draft');
    await editPlan(page);
    await expect(editor(page)).not.toHaveValue('Draft for demo only');
    await editor(page).fill('Separate workspace draft');
    await expect.poll(() => second.drafts.get(docPath)?.draft).toBe('Separate workspace draft');
    expect(first.drafts.get(docPath)?.draft).toBe('Draft for demo only');
  });

  test('recovers with the real local draft store after a backend restart on another port', async ({ page }, testInfo) => {
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'dc4-backend-'));
    const root = path.join(temp, 'workspaces', 'demo');
    const profile = path.join(temp, 'profile');
    const previousHome = process.env.CONTEXTSPACE_HOME;
    process.env.CONTEXTSPACE_HOME = profile;
    const backendModule = new URL('../../dist/server.js', import.meta.url);
    const devOrigin = testInfo.project.use.baseURL!;
    let server: ReturnType<typeof serve> | undefined;
    let backendOrigin = '';
    let generation = 0;
    let acknowledgeFirstWrite!: () => void;
    const holdFirstWrite = new Promise<void>((resolve) => { acknowledgeFirstWrite = resolve; });
    let firstWriteReached!: () => void;
    const firstWrite = new Promise<void>((resolve) => { firstWriteReached = resolve; });

    async function stop() {
      const current = server;
      server = undefined;
      if (current) await new Promise<void>((resolve, reject) => {
        current.close((error) => error ? reject(error) : resolve());
        if ('closeAllConnections' in current) current.closeAllConnections();
      });
    }

    async function start(hostname: string, port: number) {
      backendModule.searchParams.set('dc4-test-restart', String(++generation));
      const { app } = await import(backendModule.href);
      const address = await new Promise<{ port: number }>((resolve, reject) => {
        server = serve({
          hostname, port,
          fetch: async (request) => {
            const { pathname, search } = new URL(request.url);
            if (pathname.startsWith('/api/')) {
              const hold = pathname.endsWith('/documents/drafts') && request.method === 'PUT'
                && (await request.clone().json()).draft === 'The first local write';
              const response: Response = await app.fetch(request);
              if (hold) {
                expect(response.status).toBe(200);
                firstWriteReached();
                await holdFirstWrite;
              }
              return response;
            }
            // Serve Vite's modules from the actual backend origin so the browser
            // sends real same-origin draft requests, including during unload.
            const asset = await fetch(new URL(`${pathname}${search}`, devOrigin));
            if (pathname !== '/src/lib/apiBase.ts') return asset;
            const source = (await asset.text()).replace('http://localhost:3000', '');
            return new Response(source, { headers: { 'Content-Type': 'text/javascript' } });
          },
        }, resolve);
        server.once('error', reject);
      });
      const host = hostname.includes(':') ? `[${hostname}]` : hostname;
      backendOrigin = `http://${host}:${address.port}`;
      return address.port;
    }

    try {
      await fs.mkdir(root, { recursive: true });
      await fs.mkdir(profile);
      await fs.writeFile(path.join(profile, 'config.json'), JSON.stringify({ workspacesDir: path.dirname(root) }));
      await fs.writeFile(path.join(root, 'contextspace.json'), JSON.stringify({ ...DEMO, workspacePath: root, repos: [] }));
      await fs.writeFile(path.join(root, docPath), '# Original text on disk');
      const usePacketPorts = new URL(devOrigin).port === '3271';
      const firstPort = await start('127.0.0.1', usePacketPorts ? 3272 : 0);
      await page.goto(backendOrigin + address);
      await editPlan(page);
      await editor(page).fill('Reload before the debounce');
      await expect(editor(page)).toBeFocused();
      await page.reload();
      await (await fileCard(page)).click();
      await expect(editor(page)).toHaveValue('Reload before the debounce');

      await editor(page).fill('The first local write');
      await firstWrite;
      await editor(page).fill('Uncommitted text on the real backend');
      await expect(editor(page)).toBeFocused();
      await page.reload();
      acknowledgeFirstWrite();
      await expect((await fileCard(page))).toContainText('Unsaved draft');
      await (await fileCard(page)).click();
      await expect(editor(page)).toHaveValue('Uncommitted text on the real backend');
      await page.goto('about:blank');

      await stop();
      // The Playwright dev server uses IPv4 only, so the restarted backend can use the other packet port on IPv6.
      const secondPort = await start(usePacketPorts ? '::1' : '127.0.0.1', usePacketPorts ? 3271 : 0);
      expect(secondPort).not.toBe(firstPort);
      await page.goto(backendOrigin + address);
      await expect((await fileCard(page))).toContainText('Unsaved draft');
      await (await fileCard(page)).click();
      await expect(editor(page)).toHaveValue('Uncommitted text on the real backend');
      const workspaceFiles = await fs.readdir(root, { withFileTypes: true, recursive: true });
      for (const file of workspaceFiles.filter((entry) => entry.isFile())) {
        expect(await fs.readFile(path.join(file.parentPath, file.name), 'utf8')).not.toContain('Uncommitted text on the real backend');
      }
    } finally {
      acknowledgeFirstWrite();
      await stop();
      if (previousHome === undefined) delete process.env.CONTEXTSPACE_HOME;
      else process.env.CONTEXTSPACE_HOME = previousHome;
      await fs.rm(temp, { recursive: true, force: true });
    }
  });
});
