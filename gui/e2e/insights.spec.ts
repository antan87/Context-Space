import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Page, TestInfo } from '@playwright/test';
import { Hono } from 'hono';
import { test, expect } from './fixtures.js';
import { openPlace } from './workspaceMenu.js';

const workspaces = [
  {
    repos: [],
    assistants: [],
    mode: 'in-place',
    createdAt: '2026-12-01T00:00:00.000Z',
    id: 'alpha',
    branchName: 'alpha',
    name: 'Alpha work',
    description: 'Monitoring',
    workspacePath: '/ws/alpha',
  },
];
test.use({ workspacesData: [workspaces, { option: true }], viewport: { width: 1440, height: 900 } });

// Use the built HTTP handlers and real file-backed dashboard. Only the outside service is simulated.
async function openInsights(page: Page, info: TestInfo) {
  const { Dashboards } = await import('../../dist/core/dashboard/index.js');
  const { registerDashboardRoutes } = await import('../../dist/http/dashboard-routes.js');
  const workspace = info.outputPath('workspace');
  await mkdir(workspace, { recursive: true });
  await writeFile(path.join(workspace, 'contextspace.json'), JSON.stringify({ ...workspaces[0], workspacePath: workspace }));
  const calls: string[] = [];
  const dashboards = new Dashboards({
    home: info.outputPath('profile'),
    send: async (request) => {
      calls.push(request.path);
      return {
        status: request.path === '/wrong' ? 404 : 200,
        headers: { 'content-type': 'application/json' },
        text: JSON.stringify({ samples: [{ count: 5 }, { count: 12 }, { count: 7 }, { count: 21 }] }),
      };
    },
  });
  const app = new Hono();
  registerDashboardRoutes(app, async (id) => (id === 'alpha' ? workspace : null), dashboards);
  await page.route(/\/api\/(workspace\/alpha\/)?dashboard(\/|$)/, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const response = await app.request(url.pathname + url.search, {
      method: req.method(),
      headers: { 'content-type': 'application/json' },
      body: req.postData() ?? undefined,
    });
    await route.fulfill({ status: response.status, contentType: 'application/json', body: await response.text() });
  });
  await page.goto('/#/workspaces/alpha/chat');
  await openPlace(page, 'Insights');
  const panel = page.getByRole('region', { name: 'Insights' });
  const click = (name: string) => panel.getByRole('button', { name, exact: true }).click();
  return { panel, click, calls, dashboards };
}

test('a custom source becomes a reusable widget only after query approval', async ({ page }, info) => {
  const { panel, click, calls, dashboards } = await openInsights(page, info);
  await click('Add widget');
  await click('Connect Any web address');
  await panel.getByLabel('Connection name').fill('Storefront');
  await panel.getByLabel('Server address').fill('https://metrics.example.test');
  await panel.getByLabel('Test path').fill('/wrong');
  await click('Test and save');
  await expect(panel.getByRole('alert')).toBeVisible();
  expect(await dashboards.connections()).toHaveLength(0);
  await panel.getByLabel('Test path').fill('/metrics');
  await click('Test and save');
  await panel.getByLabel('Widget title').fill('Order volume');
  await expect(panel.getByLabel('Request path')).toHaveValue('/metrics');
  await panel.getByLabel('Rows path').fill('samples');
  await panel.getByLabel('Column 1 path').fill('count');
  await panel.getByLabel('Display').selectOption('line');
  await panel.getByRole('combobox', { name: 'Value', exact: true }).selectOption('formula');
  await panel.getByRole('textbox', { name: 'Formula', exact: true }).fill('value * 2');
  await click('Run preview');
  await expect(panel.getByRole('slider')).toHaveAttribute('aria-valuetext', /42/);
  await click('Save widget');
  await expect(panel.getByText('/metrics', { exact: true })).toBeVisible();
  expect(calls).toEqual(['/wrong', '/metrics', '/metrics']);
  await click('Allow query');
  const card = panel.getByRole('article', { name: 'Order volume' });
  await expect(card.getByRole('slider')).toHaveAttribute('aria-valuetext', /42/);
  await click('Refresh Order volume');
  await expect.poll(() => calls.length).toBe(5);
  await page.reload();
  await expect(card.getByRole('slider')).toHaveAttribute('aria-valuetext', /42/);
  await click('Manage Order volume');
  await click('Edit widget');
  await panel.getByLabel('Request path').fill('/different');
  await click('Save changes');
  await expect(panel.getByRole('button', { name: 'Allow query' })).toBeVisible();
  expect(calls).not.toContain('/different');
});

test('import a vendor description and connect without changing the app', async ({ page }, info) => {
  const { panel, click, calls, dashboards } = await openInsights(page, info);
  await click('Data connections');
  await click('Import vendor');
  await panel.getByLabel('Vendor description').fill(
    JSON.stringify({
      id: 'inventory',
      name: 'Inventory',
      description: 'Warehouse stock',
      addresses: [{ id: 'eu', label: 'Europe', origin: 'https://warehouse.example.test' }],
      fields: [{ id: 'store', label: 'Store ID' }],
      signIn: { kind: 'none' },
      language: 'path',
      test: '/status',
      starters: [
        {
          id: 'available',
          title: 'Available items',
          description: 'Stock by location',
          query: '/stores/$store',
          everyMinutes: 5,
          shape: { rows: 'samples', columns: { items: 'count' } },
          draw: { kind: 'table' },
        },
      ],
    }),
  );
  await click('Import vendor');
  await click('Connect Inventory');
  await panel.getByLabel('Store ID').fill('north');
  await click('Test and save');
  await expect(panel.getByText('https://warehouse.example.test', { exact: true })).toBeVisible();
  await click('Back');
  await click('Add widget');
  await click('Use connection');
  await panel.getByRole('button', { name: /Available items/ }).click();
  await click('Save widget');
  expect(calls).toEqual(['/status']);
  await click('Allow query');
  await expect(panel.getByRole('cell', { name: '21' })).toBeVisible();
  expect(calls).toEqual(['/status', '/stores/north']);
  await click('Data connections');
  page.once('dialog', (dialog) => dialog.accept());
  await click('Disconnect');
  await expect(panel.getByRole('button', { name: 'Disconnect' })).toHaveCount(0);
  expect(await dashboards.connections()).toHaveLength(0);
  await click('Back');
  await expect(panel.getByRole('button', { name: 'Review query' })).toBeVisible();
  await expect(panel.getByRole('table')).toHaveCount(0);
});
