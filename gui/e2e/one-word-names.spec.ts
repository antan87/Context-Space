import { openAllWork } from './workspaceMenu';
import type { Locator } from '@playwright/test';
import { board, node, routeBoard, transformOf, viewAtRest, workspace } from './boardHelpers';
import { expect, test } from './fixtures';
import { planFile, step } from './planData';

test.use({ workspacesData: [workspace], viewport: { width: 1440, height: 900 } });

test('Home is the sidebar and Jump to destination', async ({ page }) => {
  await page.goto('/#/overview');
  await expect.soft(page.getByRole('link', { name: 'ContextSpace Home', exact: true })).toHaveAttribute('href', '#/overview');
  await page.keyboard.press('Control+k');
  const jump = page.getByRole('dialog');
  await expect(jump.getByRole('option', { name: /^Home\b/ })).toBeVisible();
  await expect(page).toHaveTitle(/^Home\b/);
});

test('the rail opens the Workspace overview page', async ({ page }) => {
  await page.goto('/#/workspaces/demo/board');
  await page.getByRole('navigation', { name: 'Workspace', exact: true }).getByRole('link', { name: 'Overview', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Workspace overview', exact: true })).toBeVisible();
  await expect(page).toHaveURL(/#\/workspaces\/demo\/overview$/);
});

test('the title from Home leads in the workspace list, header, Jump to and tab', async ({ page }) => {
  const title = 'Invoice currency';
  await page.addInitScript((name) => {
    localStorage.setItem('ctxspace_worktree_titles', JSON.stringify({ demo: { title: name } }));
  }, title);
  await page.goto('/#/overview');
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
  await openAllWork(page);
  const row = page.locator('[data-sidebar-workspace="demo"]');
  await expect.soft(row.getByText(title, { exact: true })).toBeVisible();
  await row.click();
  await expect.soft(page.getByRole('heading', { name: title, exact: true })).toHaveAttribute('title', title);
  await expect.soft(page).toHaveTitle(/^Invoice currency\b/);
  await page.keyboard.press('Control+k');
  await expect(page.getByRole('option', { name: /^Invoice currency\b/ })).toBeVisible();
});

for (const [id, title] of [
  ['files:workspace', 'Artifacts'],
  ['plan:own', 'Plan'],
] as const) {
  test(`opens ${title} from the card and Back restores the card control`, async ({ page }) => {
    await routeBoard(page);
    if (id === 'plan:own') {
      await page.route('**/api/workspace/demo/plan', (route) => route.fulfill({
        json: planFile({
          now: { key: 'tidy-the-plan', by: 'claude', at: new Date().toISOString() },
          steps: [step('Tidy the plan')],
        }),
      }));
    }
    await page.route('**/api/workspace/demo/files', (route) => route.fulfill({
      json: { files: [{ path: 'PLAN.md', modifiedAt: workspace.createdAt, size: 100 }, { path: 'notes/brief.md', modifiedAt: workspace.createdAt, size: 100 }], truncated: false, errors: [] },
    }));
    await page.goto('/#/workspaces/demo/board');
    await viewAtRest(page);
    const card = node(page, id);
    const control = card.locator('button.board-area');
    await card.click({ position: { x: 5, y: 5 }, timeout: 5000 });
    const back = board(page).getByRole('button', { name: 'Board ›', exact: true });
    await expect(back).toBeVisible();
    await back.click();
    await expect(control).toBeFocused();
    await control.press('Space');
    await expect(back).toBeVisible();
  });
}

for (const colorScheme of ['light', 'dark'] as const) {
  test(`workspace names and navigation fit in ${colorScheme} mode`, async ({ page }) => {
    const title = 'Invoice currency across international subscriptions and recurring payments'.repeat(3);
    await page.emulateMedia({ colorScheme });
    await page.addInitScript((name) => {
      localStorage.setItem('ctxspace_sidebar_docked_v1', 'false');
      localStorage.setItem('ctxspace_worktree_titles', JSON.stringify({ demo: { title: name } }));
    }, title);
    await routeBoard(page);

    for (const [width, height, mode] of [
      [1440, 900, 'board'],
      [1280, 800, 'split'],
      [1100, 700, 'split'],
      [420, 800, 'board'],
    ] as const) {
      await test.step(`${width}×${height} ${mode}`, async () => {
        await page.setViewportSize({ width, height });
        await page.goto('/#/workspaces/demo/board');
        const modeButton = page.getByTestId(`view-mode-${mode}`);
        if (await modeButton.getAttribute('aria-pressed') !== 'true') await modeButton.click({ timeout: 5000 });
        await expect(modeButton).toHaveAttribute('aria-pressed', 'true');
        await expect(page.locator('html')).toHaveCSS('color-scheme', colorScheme);
        const heading = page.getByRole('heading', { name: title, exact: true });
        await expect(heading).toHaveAttribute('title', title);
        expect(await heading.evaluate((el) => el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === 'ellipsis')).toBe(true);
        const rail = page.getByRole('navigation', { name: 'Workspace', exact: true });
        await expect(rail.getByRole('link', { name: 'Overview', exact: true })).toBeVisible();
        const problems = await rail.getByRole('link').evaluateAll((links) => links.flatMap((link) => {
          const bounds = link.getBoundingClientRect();
          const label = link.querySelector('span:not(.sr-only)');
          const textSize = parseFloat(getComputedStyle(label ?? link).fontSize);
          return bounds.width >= 24 && bounds.height >= 24 && textSize >= 12 ? [] : [link.getAttribute('aria-label')];
        }));
        expect(problems).toEqual([]);
        const header = heading.locator('xpath=ancestor::header[1]');
        const smallTopBarTargets = await header.locator('button:visible, a:visible').evaluateAll((controls) =>
          controls.flatMap((control) => {
            const { width, height } = control.getBoundingClientRect();
            return width >= 24 && height >= 24 ? [] : [control.getAttribute('aria-label') ?? control.textContent];
          }));
        expect(smallTopBarTargets).toEqual([]);
        await expect(page.locator('main button button')).toHaveCount(0);
        expect(await page.evaluate(() => {
          const root = document.documentElement;
          return root.scrollWidth - root.clientWidth;
        })).toBe(0);
      });
    }
  });
}

for (const path of ['/', '/dashboard']) {
  test(`Home tab title at ${path}`, async ({ page }) => {
    await page.goto(`/#${path}`);
    await expect(page.getByRole('heading', { name: /Good (morning|afternoon|evening)/ })).toBeVisible();
    await expect(page).toHaveTitle(/^Home · /);
  });
}

test('Jump to file results use the workspace title', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('ctxspace_worktree_titles', JSON.stringify({ demo: { title: 'Invoice currency' } }));
  });
  await page.route('**/api/workspace/demo/documents/catalog', (route) => route.fulfill({
    json: { items: [{ path: 'example.md', kind: 'markdown' }] },
  }));
  await page.goto('/#/workspaces/demo/overview');
  await page.getByRole('button', { name: 'Find', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('combobox').fill('example');
  await expect(dialog.getByRole('option', { name: /example.md/ })).toBeVisible();
  await expect(dialog.getByRole('group', { name: 'Artifacts in Invoice currency' })).toBeVisible();
});

test('the waiting chat alert uses the workspace title', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('ctxspace_worktree_titles', JSON.stringify({ demo: { title: 'Invoice currency' } }));
    localStorage.setItem('contextspace_floating_chat_state_v1', JSON.stringify({
      openTabs: ['demo'], activeTab: 'demo', terminalChoices: ['demo'],
    }));
  });
  await page.route('**/api/terminals/demo/status', (route) => route.fulfill({ json: { sessions: [], targets: [] } }));
  await page.route('**/api/attention?*', (route) => route.fulfill({
    json: { requests: [{ workspaceId: 'demo', id: 'q1', timestamp: new Date().toISOString(), harness: 'claude', message: 'Ready?' }] },
  }));
  await page.goto('/#/overview');
  const alert = page.getByRole('status', { name: 'Chats waiting for you' });
  await expect(alert).toContainText('Ready?');
  await expect(alert).toContainText('Invoice currency is waiting for you');
});

test('rail badge labels and tooltips name the count', async ({ page }) => {
  const skill = { id: 'example', name: 'Example', tags: [] };
  await page.route('**/api/skills?workspace=demo', (route) => route.fulfill({ json: { skills: [skill] } }));
  await page.route('**/api/skills/workspace/demo', (route) => route.fulfill({ json: { installedSkills: [skill.id] } }));
  await page.goto('/#/workspaces/demo/overview');
  const rail = page.getByRole('navigation', { name: 'Workspace', exact: true });
  const skills = rail.getByRole('link', { name: /^Skills/ });
  await expect.soft(skills).toHaveAccessibleName('Skills, 1 skill');
  await skills.hover();
  await expect(page.locator('[data-slot=tooltip-popup]')).toContainText('Skills, 1 skill');
});

const areaId = 'checkpoint:reports-export-to-csv';
const filesId = 'files:workspace';

for (const [width, height] of [[1440, 900], [420, 800]] as const) {
  test.describe(`from Board card padding at ${width}×${height}`, () => {
    test.use({ viewport: { width, height } });

    test.beforeEach(async ({ page }) => {
      await routeBoard(page);
      await page.addInitScript(() => {
        localStorage.setItem('contextspace_chat_layout_v1', JSON.stringify({ hidden: true, percent: 75 }));
      });
      await page.route('**/api/workspace/demo/files', (route) => route.fulfill({
        json: { files: [{ path: 'PLAN.md', modifiedAt: workspace.createdAt, size: 100 }, { path: 'notes/brief.md', modifiedAt: workspace.createdAt, size: 100 }], truncated: false, errors: [] },
      }));
      await page.goto('/#/workspaces/demo/board');
      await viewAtRest(page);
    });

    for (const id of [areaId, filesId, 'plan:own']) {
      test(`a 120 px drag pans from ${id}`, async ({ page }) => {
        // At desktop width the Plan is a mini card in Board mode and a row in a narrow split.
        if (id === 'plan:own' && width === 1440) {
          await page.getByTestId('view-mode-split').click();
          await viewAtRest(page);
        }
        const card = node(page, id);
        if (id === 'plan:own') await expect(card).toHaveClass(/react-flow__node-areaRow/);
        const start = await paddingPoint(card);
        const viewport = board(page).locator('#board-overview .react-flow__viewport');
        const before = await viewport.evaluate((el) => getComputedStyle(el).transform);
        const dx = start.x < width / 2 ? 120 : -120;
        await page.mouse.move(start.x, start.y);
        await page.mouse.down();
        await page.mouse.move(start.x + dx, start.y, { steps: 8 });
        await page.mouse.up();
        await expect(viewport).toBeVisible();
        await expect(viewport).not.toHaveCSS('transform', before, { timeout: 1500 });
      });
    }

    test('a 60 px drag inside the large Area pans without opening it', async ({ page }) => {
      const start = await paddingPoint(node(page, areaId), 60);
      const before = await transformOf(page);
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      await page.mouse.move(start.x + 60, start.y, { steps: 6 });
      await page.mouse.up();
      await viewAtRest(page);
      await expect(board(page).locator('#board-area')).toHaveCount(0, { timeout: 1500 });
      expect(await transformOf(page)).not.toEqual(before);
    });

    for (const id of [areaId, filesId]) {
      test(`a still click opens ${id}`, async ({ page }) => {
        const start = await paddingPoint(node(page, id));
        await page.mouse.click(start.x, start.y);
        await expect(board(page).getByRole('button', { name: 'Board ›', exact: true })).toBeVisible();
      });
    }
  });
}

function paddingPoint(card: Locator, endOffset = 0) {
  return card.evaluate((node, offset) => {
    const rect = node.getBoundingClientRect();
    for (let y = Math.ceil(rect.top + 2); y < rect.bottom - 2; y += 3) {
      for (let x = Math.ceil(rect.left + 2); x < rect.right - 2; x += 3) {
        const hitsPadding = (px: number) => {
          const hit = document.elementFromPoint(px, y);
          return hit && node.contains(hit) && !hit.closest('button, a') &&
            (!hit.closest('.nopan') || hit.closest('.nopan') === hit.closest('.pointer-events-auto.cursor-pointer'));
        };
        if (hitsPadding(x) && hitsPadding(x + offset)) return { x, y };
      }
    }
    throw new Error(`No visible padding on ${node.getAttribute('data-id')}`);
  }, endOffset);
}

for (const ring of ['reader-open', 'thread-selected', 'reading', 'keyboard focus'] as const) {
  test(`hover retains the Board ${ring} ring`, async ({ page }) => {
    await page.goto('/#/overview');
    // Isolate each ring in the real CSS cascade, outside the Board's selection observer.
    await page.evaluate((ring) => {
      const flow = document.createElement('div');
      flow.className = 'board-flow';
      const node = document.createElement('div');
      node.className = 'react-flow__node';
      node.style.cssText = 'position: fixed; top: 100px; left: 100px; z-index: 20; pointer-events: auto';
      const card = document.createElement('article');
      card.setAttribute('data-testid', 'ring-card');
      const button = document.createElement('button');
      button.textContent = 'Ring target';
      card.append(button);
      node.append(card);
      flow.append(node);
      document.body.append(flow);
      if (ring === 'reader-open') node.dataset.readerOpen = 'true';
      if (ring === 'thread-selected') {
        flow.dataset.threadActive = 'true';
        node.dataset.thread = 'active';
        node.dataset.threadSelected = 'true';
      }
      if (ring === 'reading') card.className = 'ring-2 ring-primary';
      if (ring === 'keyboard focus') card.className = 'has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring';
    }, ring);
    const card = page.getByTestId('ring-card');
    if (ring === 'keyboard focus') {
      await page.keyboard.press('Tab');
      await card.getByRole('button').focus();
      await expect(card.locator('button:focus-visible')).toHaveCount(1);
    }
    const shadow = await card.evaluate((el) => getComputedStyle(el).boxShadow);
    expect(shadow).not.toBe('none');
    await card.hover();
    await expect(card.and(page.locator('article:hover'))).toHaveCSS('box-shadow', shadow);
  });
}
