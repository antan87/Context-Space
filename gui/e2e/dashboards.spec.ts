import type { Page, TestInfo } from '@playwright/test';
import { Hono } from 'hono';
import { test, expect } from './fixtures.js';

const workspaces = ['alpha', 'beta'].map((id) => ({
  repos: [], assistants: [], mode: 'in-place', createdAt: '2026-12-01T00:00:00.000Z', id, branchName: id, name: `${id} work`, description: 'Shop', workspacePath: `/ws/${id}`,
}));
test.use({ workspacesData: [workspaces, { option: true }], viewport: { width: 1440, height: 900 } });

const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
const shop = {
  id: 'shop', name: 'Shop system', description: 'Orders', addresses: [{ id: 'main', label: 'Main', origin: 'https://shop.example.test' }], fields: [],
  signIn: { kind: 'bearer', label: 'Token' }, language: 'path', test: '/ok',
  starters: [
    { id: 'orders', title: 'Orders', description: 'Per day', query: '/orders', everyMinutes: 5, shape: { rows: 'days', columns: { day: 'day', n: 'n' } }, draw: { kind: 'line', label: 'day', value: 'n' } },
    { id: 'refunds', title: 'Refunds', description: 'Per day', query: '/refunds', everyMinutes: 5, shape: { rows: 'days', columns: { day: 'day', n: 'n' } }, draw: { kind: 'line', label: 'day', value: 'n', good: 'low' } },
    { id: 'open', title: 'Open orders', description: 'One number', query: '/open', everyMinutes: 5, shape: { rows: '', columns: { open: 'open' } }, draw: { kind: 'number', value: 'open' } },
  ],
};

// The built HTTP handlers and real files. Only the outside services are simulated.
async function openDashboards(page: Page, info: TestInfo, seeded: boolean | 'source-only' = false) {
  const { Dashboards } = await import('../../dist/core/dashboard/index.js');
  const { Boards } = await import('../../dist/core/dashboard/boards.js');
  const { registerDashboardRoutes } = await import('../../dist/http/dashboard-routes.js');
  const answers: Record<string, unknown> = {
    '/orders': { days: Array.from({ length: 28 }, (_, i) => ({ day: day(i), n: 20 + (i % 3) })) },
    '/refunds': { days: Array.from({ length: 28 }, (_, i) => ({ day: day(i), n: i === 0 ? 40 : 3 + (i % 3) })) },
    '/open': { open: 7 },
  };
  const dashboards = new Dashboards({
    home: info.outputPath('profile'),
    send: async (request) => {
      const refused = request.headers.authorization === 'Bearer wrong';
      return { status: refused ? 401 : 200, headers: {}, text: JSON.stringify(refused ? {} : answers[request.path] ?? (request.path.includes('contributors') ? [{ login: 'mia', contributions: 9 }, { login: 'noah', contributions: 3 }] : { ok: true, stargazers_count: 12, open_issues_count: 3, workflow_runs: [] })) };
    },
  });
  const boards = new Boards(dashboards);
  await dashboards.saveVendor(shop);
  let connection = '';
  if (seeded) {
    connection = (await dashboards.saveConnection({ vendor: 'shop', name: 'My shop', origin: 'https://shop.example.test', fields: {}, key: { from: 'saved', value: 'right' } })).connection!.id;
    if (seeded === true) {
      const { id } = await boards.create('Shop');
      await dashboards.addStarters((await boards.root(id))!, connection);
      await boards.change(id, { layout: [{ widget: 'orders', size: 'M' }, { widget: 'refunds', size: 'M' }, { widget: 'open-orders', size: 'S' }] });
    }
  }
  const app = new Hono();
  registerDashboardRoutes(app, async () => null, dashboards, { boards });
  await page.route(/\/api\/dashboards?(\/|$)/, async (route) => {
    const request = route.request(), url = new URL(request.url());
    if (url.pathname.endsWith('/found')) return route.fulfill({ json: { found: [{ vendor: 'github', where: 'acme/site', fields: { owner: 'acme', repo: 'site' } }, { vendor: 'shop', where: 'shop.json in site', fields: {} }] } });
    const response = await app.request(url.pathname + url.search, { method: request.method(), headers: { 'content-type': 'application/json' }, body: request.postData() ?? undefined });
    return route.fulfill({ status: response.status, contentType: 'application/json', body: await response.text() });
  });
  await page.goto('/#/overview');
  if (page.viewportSize()!.width < 640) {
    await page.getByRole('button', { name: 'All work', exact: true }).click();
    await page.getByRole('button', { name: 'Global menu' }).click();
    await page.getByRole('menuitem', { name: 'Dashboards' }).click();
  } else await page.getByRole('link', { name: 'Dashboards' }).click();
  return { dashboards, boards, connection, widgets: page.locator('[data-widget]'), titles: () => page.locator('[data-widget] h2').allTextContents() };
}

test('one click fills a first dashboard from a project, and can be undone', async ({ page }, info) => {
  const { boards, titles, widgets } = await openDashboards(page, info);
  await expect(page.getByRole('heading', { name: 'What do you want to keep an eye on?' })).toBeVisible();
  await page.getByRole('button', { name: /GitHub acme\/site/ }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Added 4 widgets from acme/site.' })).toBeVisible();
  expect((await titles()).sort()).toEqual(['Latest workflow runs', 'Open issues and pull requests', 'Stars', 'Who contributes']);
  await expect(page.getByRole('article', { name: 'Stars' })).toContainText('12');
  await expect(page.getByRole('article', { name: 'Who contributes' })).toContainText('mia is 75% of what is shown');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(widgets).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'What do you want to keep an eye on?' })).toBeVisible();
  expect((await boards.list()).boards).toEqual([{ id: 'my-dashboard', name: 'My dashboard' }]);
});

test('a source with a key asks for it once, keeps the card open when it is wrong, and then fills the dashboard', async ({ page }, info) => {
  const { dashboards, widgets } = await openDashboards(page, info);
  await page.getByRole('button', { name: /Shop system/ }).click();
  const card = page.getByRole('form', { name: 'Connect Shop system' });
  await expect(card).toContainText('shop.example.test');
  await card.getByLabel('Token').fill('wrong');
  await card.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(card.getByRole('alert')).toContainText('refused the key');
  await card.getByLabel('Token').fill('right');
  await card.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(widgets).toHaveCount(3);
  expect(await dashboards.connections()).toHaveLength(1);
});

test('widgets say what is unusual, share the day you point at, and can be sized, moved, switched and removed', async ({ page }, info) => {
  const { boards, titles } = await openDashboards(page, info, true);
  const refunds = page.getByRole('article', { name: 'Refunds' }), orders = page.getByRole('article', { name: 'Orders', exact: true });
  await expect(refunds).toContainText('Unusual. Normally 3 to 5');
  await expect(orders).toContainText('About the same as the week before');
  await expect(orders).toContainText('so far');
  const slider = orders.getByRole('slider');
  await expect(slider).toHaveAttribute('max', '6');
  await page.getByRole('button', { name: '28 days' }).click();
  await expect(slider).toHaveAttribute('max', '27');
  await slider.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(refunds.locator('strong')).toHaveText('4');
  await slider.blur();
  await expect(refunds.locator('strong')).toHaveText('40');

  await page.getByRole('button', { name: 'Change size of Open orders' }).click();
  await expect.poll(async () => (await boards.view('shop')).layout.at(-1)).toEqual({ widget: 'open-orders', size: 'M' });
  await page.getByRole('button', { name: 'Move widgets' }).click();
  await orders.focus();
  await page.keyboard.press('ArrowRight');
  await expect.poll(titles).toEqual(['Refunds', 'Orders', 'Open orders']);
  await expect(orders).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect.poll(async () => (await boards.view('shop')).layout.map((item) => item.widget)).toEqual(['refunds', 'open-orders', 'orders']);
  await page.getByRole('button', { name: 'Move widgets' }).click();

  await page.getByRole('button', { name: 'More for Refunds' }).click();
  await page.getByRole('menuitem', { name: 'Table' }).click();
  await expect(refunds.getByRole('table')).toBeVisible();
  await page.getByRole('button', { name: 'More for Refunds' }).click();
  await page.getByRole('menuitem', { name: 'Remove' }).click();
  await expect(refunds).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(refunds.getByRole('table')).toBeVisible();
  expect((await boards.view('shop')).layout[0]).toEqual({ widget: 'refunds', size: 'M' });
});

test('a question goes to the chat unsent, with the data of the widgets you picked', async ({ page }, info) => {
  await openDashboards(page, info, true);
  await expect(page.getByRole('article', { name: 'Refunds' })).toContainText('40');
  await page.getByRole('button', { name: 'Ask about Refunds' }).click();
  await page.getByPlaceholder('Ask about this').fill('Why the jump?');
  await page.getByRole('button', { name: 'Ask in alpha work' }).click();
  await page.getByRole('menuitem', { name: 'beta work' }).click();
  await page.getByRole('button', { name: 'Open in chat' }).click();
  await expect(page).toHaveURL(/workspaces\/beta/);
  const message = page.getByRole('textbox').filter({ hasText: 'Why the jump?' });
  await expect(message).toHaveValue(/Refunds \(Shop system, read .*\nUnusual\. Normally 3 to 5[\s\S]*: 40/);
  await expect(message).not.toHaveValue(/Open orders/);
});

test('an agent asks for a source, and the person sees the address and decides', async ({ page }, info) => {
  const { boards, dashboards } = await openDashboards(page, info, true);
  await boards.askForSource('shop', 'alpha', { why: 'Parcels per day', description: { ...shop, id: 'parcels', name: 'Parcels', starters: [], addresses: [{ id: 'main', label: 'Main', origin: 'https://parcels.example.test' }] } });
  const card = page.getByRole('form', { name: 'To show “Parcels per day”, an agent needs Parcels' });
  await expect(card).toContainText('Check that it is right, because your key goes there: parcels.example.test');
  await card.getByLabel('Token').fill('right');
  await card.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByText('Parcels is connected.')).toBeVisible();
  const { id } = (await dashboards.connections()).find((connection) => connection.vendor === 'parcels')!;
  expect((await boards.view('shop')).agents).toEqual([id]);
  await page.getByRole('button', { name: 'Tell the agent' }).click();
  await expect(page.getByRole('textbox').filter({ hasText: 'Parcels is connected now' })).toBeVisible();
});

test('an agent fills in what it knows, and the person checks it and gives the key', async ({ page }, info) => {
  const { boards, dashboards } = await openDashboards(page, info, true);
  await boards.askForSource('shop', 'alpha', { why: 'Open issues', vendor: 'github', filled: { fields: { owner: 'acme', repo: 'site' } }, readyMade: ['stars'] });
  await boards.askForSource('shop', 'alpha', { why: 'Rain', vendor: 'open-meteo' });
  const card = page.getByRole('form', { name: 'To show “Open issues”, an agent needs GitHub' });
  await expect(card).toContainText('An agent filled in what it knew. Check it before you connect.');
  await expect(card).toContainText('Adds to this dashboard: Stars');
  await expect(page.getByText('1 of 2 sources to connect')).toBeVisible();
  await expect(card.locator('input[name="field-owner"]')).toHaveValue('acme');
  await card.locator('input[name="field-repo"]').fill('shop');
  await card.locator('input[name="key"]').fill('wrong');
  await card.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(card.getByRole('alert')).toContainText('refused the key');
  await expect.poll(async () => (await boards.view('shop')).requests[0]?.problem).toBe('key-refused');
  await expect(card.locator('input[name="field-repo"]')).toHaveValue('shop');
  await page.screenshot({ path: info.outputPath('filled-card.png') });
  await card.locator('input[name="key"]').fill('right');
  await card.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('article', { name: 'Stars' })).toContainText('12');
  expect((await dashboards.connections()).find((connection) => connection.vendor === 'github')).toMatchObject({ fields: { owner: 'acme', repo: 'shop' } });
});

test('an agent can be asked for help from the card, also after a failed try, without the error text or the key', async ({ page }, info) => {
  await openDashboards(page, info, true);
  await page.getByRole('button', { name: 'Sources' }).click();
  await page.getByRole('dialog', { name: 'Sources' }).getByRole('button', { name: 'Connect Cloudflare' }).click();
  const card = page.getByRole('form', { name: 'Connect Cloudflare' });
  await expect(card.getByRole('button', { name: 'Get help from an agent' })).toBeVisible();
  await card.locator('input[name="field-account"]').fill('abc');
  await card.locator('input[name="key"]').fill('wrong');
  await card.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(card.getByRole('alert')).toContainText('refused the key');
  await page.screenshot({ path: info.outputPath('help-card.png') });
  await card.getByRole('button', { name: 'Ask an agent what went wrong' }).click();
  await expect(card).toBeHidden();
  const draft = page.getByRole('textbox').filter({ hasText: 'Help me connect Cloudflare. I tried, and it did not work.' });
  await expect(draft).toContainText('dashboard_sources');
  await expect(draft).not.toContainText('wrong');
  await page.screenshot({ path: info.outputPath('help-chat.png') });
});

test('dashboards are made, renamed and deleted, and sources are managed beside them', async ({ page }, info) => {
  const { boards, dashboards } = await openDashboards(page, info, true);
  await page.getByRole('button', { name: 'Shop', exact: true }).click();
  await page.getByRole('menuitem', { name: 'New dashboard' }).click();
  await expect(page.getByRole('heading', { name: 'My dashboard 2' })).toBeVisible();
  await page.getByRole('button', { name: 'My dashboard 2' }).click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  await page.getByLabel('Name of this dashboard').fill('Money');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Money' })).toBeVisible();
  await page.getByRole('button', { name: 'Sources' }).click();
  const sources = page.getByRole('dialog', { name: 'Sources' });
  await sources.getByRole('switch', { name: 'Agents may read My shop' }).click();
  await expect.poll(async () => (await boards.view('shop')).agents).toHaveLength(1);
  await sources.getByRole('button', { name: 'Open orders' }).click();
  await expect(page.getByRole('article', { name: 'Open orders' })).toContainText('7');
  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'Money', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await expect(page.getByRole('heading', { name: 'Shop', exact: true })).toBeVisible();
  expect((await boards.list()).boards).toEqual([{ id: 'shop', name: 'Shop' }]);
  expect(await dashboards.connections()).toHaveLength(1);
});

test('everything stays reachable on a narrow screen', async ({ page }, info) => {
  await page.setViewportSize({ width: 420, height: 900 });
  await openDashboards(page, info, true);
  await expect(page.getByRole('article')).toHaveCount(3);
  expect(await page.locator('main').evaluate((main) => main.scrollWidth - main.clientWidth)).toBeLessThanOrEqual(0);
  await page.getByRole('button', { name: 'More for Orders' }).click();
  await page.getByRole('menuitem', { name: 'Move later' }).click();
  await expect.poll(() => page.locator('[data-widget] h2').allTextContents()).toEqual(['Refunds', 'Orders', 'Open orders']);
});

test('editing an existing connection before any dashboard exists updates it in place', async ({ page }, info) => {
  const { boards, dashboards } = await openDashboards(page, info, 'source-only');
  await page.getByRole('button', { name: 'Sources' }).click();
  const sources = page.getByRole('dialog', { name: 'Sources' });
  await sources.getByRole('button', { name: 'Edit My shop' }).click();
  await expect(sources.getByRole('heading', { name: 'Edit connection' })).toBeVisible();
  await sources.getByLabel('Connection name').fill('Renamed shop');
  await sources.getByRole('button', { name: 'Test and save' }).click();
  await expect.poll(async () => (await dashboards.connections()).map((entry) => entry.name)).toEqual(['Renamed shop']);
  expect((await boards.list()).boards).toEqual([]);
});

test('export and reimport a copy without granting any query, even with a matching connection', async ({ page }, info) => {
  const { boards } = await openDashboards(page, info, true);
  await expect(page.getByRole('article', { name: 'Open orders' })).toContainText('7');
  const menu = page.getByRole('button', { name: 'Shop', exact: true });
  await menu.click();
  await page.getByRole('menuitem', { name: 'Export dashboard' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Shop · 3 widgets');
  await dialog.getByText('View file contents').click();
  await expect(dialog.locator('pre')).toContainText('/orders');
  const downloaded = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Download file' }).click();
  const file = await downloaded;
  expect(file.suggestedFilename()).toBe('Shop.dashboard.json');
  const path = await file.path();
  const { readFile } = await import('node:fs/promises');
  const data = await readFile(path, 'utf8');
  expect(data).not.toMatch(/"right"|"readings"|"agents"|"connection"/);
  await menu.click();
  await page.getByRole('menuitem', { name: 'Import from file' }).click();
  await dialog.locator('input').setInputFiles(path);
  await expect(dialog).toContainText('every query paused');
  await dialog.locator('summary').first().click();
  await expect(dialog.locator('pre').first()).toBeVisible();
  expect((await boards.list()).boards).toHaveLength(1);
  await dialog.getByRole('button', { name: 'Import copy' }).click();
  const review = page.getByRole('button', { name: 'Review', exact: true });
  await expect(review).toHaveCount(3);
  const copies = (await boards.list()).boards;
  expect(copies).toHaveLength(2);
  const copy = copies.find((entry) => entry.id !== 'shop')!;
  expect((await boards.view(copy.id)).widgets.every((entry) => !entry.allowed)).toBe(true);
  await page.getByRole('article', { name: 'Open orders' }).getByRole('button', { name: 'Review' }).click();
  await expect(dialog).toContainText('/open');
  await expect(dialog).toContainText('Query paused');
  await dialog.getByRole('button', { name: 'Allow this query' }).click();
  await expect(page.getByRole('article', { name: 'Open orders' })).toContainText('7');
  await expect(review).toHaveCount(2);
  expect((await boards.view('shop')).widgets.every((entry) => entry.allowed)).toBe(true);
});

test('a bundled example can start without credentials or a dashboard on a narrow screen', async ({ page }, info) => {
  await page.setViewportSize({ width: 420, height: 844 });
  const { boards, widgets } = await openDashboards(page, info);
  await page.getByRole('button', { name: 'Start from an example' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: /Weather at home/ }).click();
  await expect(dialog).toContainText('Temperature now');
  await dialog.getByRole('button', { name: 'Back' }).click();
  await dialog.getByRole('button', { name: /Weather at home/ }).click();
  const expected = await dialog.getByRole('listitem').allTextContents();
  expect(expected).toContain('Temperature now');
  expect(await dialog.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
  await dialog.getByRole('button', { name: 'Create dashboard' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Weather at home' })).toBeVisible();
  await expect(widgets.locator('h2')).toHaveText(expected);
  await page.getByRole('article', { name: 'The coming week' }).getByRole('button', { name: 'Review' }).click();
  await expect(dialog).toContainText('Connecting a source leaves this query paused');
  await dialog.getByText('View drawing code').click();
  await expect(dialog.locator('details pre')).toContainText('<svg');
  const { boards: [board] } = await boards.list();
  expect((await boards.view(board.id)).widgets.every((entry) => !entry.allowed)).toBe(true);
});

test('only the source chosen for an example can read, without granting agents access', async ({ page }, info) => {
  const { boards } = await openDashboards(page, info);
  await page.getByRole('button', { name: 'Start from an example' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: /A package people use/ }).click();
  await dialog.getByRole('button', { name: 'Connect npm' }).click();
  await dialog.getByRole('textbox', { name: /Package/ }).fill('react');
  await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(dialog.getByRole('combobox')).toHaveValue(/.+/);
  await dialog.getByRole('button', { name: 'Create dashboard' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'A package people use' })).toBeVisible();
  const { boards: [board] } = await boards.list();
  const saved = await boards.view(board.id);
  expect(saved.widgets.some((entry) => entry.allowed)).toBe(true);
  for (const entry of saved.widgets) expect(entry.allowed).toBe(entry.widget.vendor === 'npm');
  expect(saved.agents).toEqual([]);
});

test('a bad file can be replaced, and a source supplied by a file never asks for agent access', async ({ page }, info) => {
  const { boards } = await openDashboards(page, info);
  await page.getByRole('button', { name: 'Import from file' }).click();
  const dialog = page.getByRole('dialog');
  const choose = (text: string) => dialog.locator('input').setInputFiles({ name: 'data.json', mimeType: 'application/json', buffer: Buffer.from(text) });
  await choose('bad');
  await expect(dialog.getByRole('alert')).toContainText('cannot be read');
  await choose(JSON.stringify({ dashboard: 2 }));
  await expect(dialog.getByRole('alert')).toContainText('newer version');
  expect((await boards.list()).boards).toHaveLength(0);
  const { title, query, everyMinutes, shape, draw } = shop.starters[0];
  await choose(JSON.stringify({ dashboard: 1, name: 'Parcels', widgets: [{ title, query, everyMinutes, shape, draw, vendor: 'parcels', size: 'M' }],
    vendors: [{ ...shop, id: 'parcels', name: 'Shipping', starters: [] }] }));
  await expect(dialog).toContainText('Address supplied by the file');
  await dialog.getByRole('button', { name: 'Import copy' }).click();
  const form = page.getByRole('form', { name: /Connect Shipping/ });
  await expect(form).toContainText('The file suggested this address');
  await expect(form.getByRole('switch')).toHaveCount(0);
  await form.getByLabel('Token').fill('right');
  await form.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(form).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Review', exact: true })).toBeVisible();
  expect((await boards.view('parcels')).agents).toEqual([]);
});
