import { expect, test, type Page } from './fixtures';

const reports = {
  id: 'reports', branchName: 'reports', name: 'Reports export', description: 'Export reports as CSV.',
  mode: 'worktree', repos: ['/example/shared/app'], assistants: [], domainPacks: ['finance'],
  workspacePath: '/example/workspaces/reports', createdAt: '2026-10-01T00:00:00Z',
};
const billing = { ...reports, id: 'billing', branchName: 'billing', name: 'Billing totals', description: 'Round each invoice.', workspacePath: '/example/workspaces/billing' };
const finance = { id: 'finance', name: 'Finance', description: 'Money rules', categoryType: 'vertical', tags: ['finance'], rules: ['Amounts carry a currency'], skills: ['pdf'] };
const audit = { id: 'audit', name: 'Audit', description: 'Trail rules', categoryType: 'trait', tags: ['audit'], isTemplate: true, builtin: true };
const skills = [{ id: 'pdf', name: 'pdf', title: 'Read PDFs' }, { id: 'csv', name: 'csv', title: 'Write CSV' }];

test.use({ viewport: { width: 1280, height: 900 }, sidebarDocked: false, workspacesData: [[reports, billing], { option: true }] });

interface Server { reads: string[]; saved: { path: string; method: string; body: unknown }[]; assigned: string[]; failSpec: boolean }

/** The skills, the categories and the brief, as the server keeps them. */
async function serve(page: Page): Promise<Server> {
  const server: Server = { reads: [], saved: [], assigned: ['finance'], failSpec: false };
  const packs = [finance, audit] as Record<string, unknown>[];
  await page.route(/\/api\/(skills|enterprise\/domain-packs|workspace\/[^/]+\/(domain-packs|update-spec))/, (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'GET') server.reads.push(path);
    else server.saved.push({ path, method: request.method(), body: request.postDataJSON() });
    if (path.endsWith('/update-spec')) return server.failSpec ? route.fulfill({ status: 500, json: { error: 'No' } }) : route.fulfill({ json: { newlyMatched: [] } });
    if (path.startsWith('/api/skills/workspace/')) return route.fulfill({ json: { config: { schemaVersion: 2, revision: 1, enabledSkills: ['pdf'], enabledAgents: [], enabledCategories: [] }, resolvedSkills: ['pdf'], installedSkills: ['pdf'] } });
    if (path === '/api/skills/categories') return route.fulfill({ json: { categories: [] } });
    if (path === '/api/skills') return route.fulfill({ json: { skills, diagnostics: [] } });
    if (path.startsWith('/api/enterprise/')) {
      if (request.method() === 'POST') packs.push(request.postDataJSON());
      return route.fulfill({ json: request.method() === 'GET' ? { domainPacks: packs } : { success: true } });
    }
    if (request.method() === 'POST') server.assigned = request.postDataJSON().domainPacks;
    return route.fulfill({ json: {
      organization: null, domainPacks: [], verticals: [], traits: [], assignedDomainPackIds: server.assigned,
      allRules: server.assigned.includes('finance') ? finance.rules : [], editRepos: [], referenceRepos: [],
    } });
  });
  return server;
}

const go = (page: Page, address: string) => page.evaluate((hash) => { location.hash = hash; }, `#/workspaces/${address}`);

/** Opens the brief of the workspace with this goal. The Overview left behind can still be on screen for a moment. */
async function openBrief(page: Page, goal: string) {
  await expect(page.getByTestId('workspace-summary').getByRole('heading', { name: goal, exact: true })).toBeVisible();
  await page.getByText('Workspace settings', { exact: true }).click();
  await page.getByText('Domain context:').click();
}

test('the Overview shows the skills and the category rules, and the Board, chat and plan read neither', async ({ page }) => {
  const server = await serve(page);
  await page.goto('/#/workspaces/reports/board');
  await expect(page.getByRole('heading', { name: 'Reports export', level: 1 })).toBeVisible();
  await go(page, 'billing/board');
  await expect(page.getByRole('heading', { name: 'Billing totals', level: 1 })).toBeVisible();
  await go(page, 'billing/chat');
  await expect(page.getByRole('region', { name: 'Conversation', exact: true })).toBeVisible();
  await go(page, 'reports/documents');
  await expect(page.getByRole('region', { name: 'Artifacts', exact: true })).toBeVisible();
  expect(server.reads).toEqual([]);

  await go(page, 'reports/overview');
  await openBrief(page, reports.description);
  await expect(page.getByText('Skills: Read PDFs')).toBeVisible();
  await expect(page.getByText('Active Rules & Verification (1)')).toBeVisible();
  await expect(page.getByText('Amounts carry a currency')).toBeVisible();
  // By now a late read for the sections passed on the way would have arrived too.
  expect(server.reads.filter((path) => path.includes('billing'))).toEqual([]);
});

test('a brief being written survives a look at the Board, a failed save keeps it, and Cancel drops it', async ({ page }) => {
  const server = await serve(page);
  server.failSpec = true;
  await page.goto('/#/workspaces/reports/overview');
  await openBrief(page, reports.description);
  await page.getByRole('button', { name: 'Edit brief' }).click();
  const brief = page.getByPlaceholder(/Describe the intended outcome/);
  await expect(brief).toHaveValue('Export reports as CSV.');
  await brief.fill('Export reports as CSV and PDF.');
  await go(page, 'reports/board');
  await expect(page.getByTestId('workspace-summary')).toBeHidden();
  await go(page, 'reports/overview');
  await openBrief(page, reports.description);
  await expect(brief).toHaveValue('Export reports as CSV and PDF.');

  await page.getByRole('button', { name: 'Save & Match' }).click();
  await expect(page.getByText('Failed to update specification')).toBeVisible();
  await expect(brief).toHaveValue('Export reports as CSV and PDF.');
  server.failSpec = false;
  await page.getByRole('button', { name: 'Save & Match' }).click();
  await expect(brief).toBeHidden();
  expect(server.saved.at(-1)).toEqual({ path: '/api/workspace/reports/update-spec', method: 'POST', body: { description: 'Export reports as CSV and PDF.', autoMatchDomains: true } });

  await page.getByRole('button', { name: 'Edit brief' }).click();
  await brief.fill('Not this.');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Edit brief' }).click();
  await expect(brief).toHaveValue('Export reports as CSV.');
  // Another workspace starts from its own brief.
  await go(page, 'billing/overview');
  await openBrief(page, billing.description);
  await page.getByRole('button', { name: 'Edit brief' }).click();
  await expect(brief).toHaveValue('Round each invoice.');
});

test('categories are turned on and off, created and edited from the workspace settings', async ({ page }) => {
  const server = await serve(page);
  await page.goto('/#/workspaces/reports/overview');
  await openBrief(page, reports.description);
  await page.getByTitle(/^Finance: Money rules/).click();
  await expect(page.getByText('Updated domain packs (0 active)')).toBeVisible();
  await expect(page.getByText('Active Rules & Verification (1)')).toBeHidden();
  await page.getByTitle(/^Cross-cutting Trait: Audit/).click();
  await expect(page.getByText('Updated domain packs (1 active)')).toBeVisible();
  expect(server.assigned).toEqual(['audit']);

  await page.getByRole('button', { name: 'New Category / Trait' }).click();
  const create = page.getByRole('dialog', { name: 'Create Enterprise Category or Trait' });
  await create.getByPlaceholder('e.g. Order Processing').fill('Orders');
  await create.getByPlaceholder('e.g. orders', { exact: true }).fill('orders');
  await create.getByRole('button', { name: 'Create Category' }).click();
  await expect(create).toBeHidden();
  await expect(page.getByRole('button', { name: 'Inspect & edit Orders details' })).toBeVisible();
  expect(server.assigned).toEqual(['audit', 'orders']);

  await page.getByRole('button', { name: 'Inspect & edit Finance details' }).click();
  const edit = page.getByRole('dialog', { name: 'Inspect & Edit Category' });
  await expect(edit.getByText('Read PDFs', { exact: true })).toBeVisible();
  await edit.getByRole('combobox').last().selectOption('csv');
  await edit.getByRole('button', { name: 'Attach Skill' }).click();
  await edit.getByRole('button', { name: 'Save Changes' }).click();
  await expect(edit).toBeHidden();
  expect(server.saved.at(-1)).toMatchObject({ path: '/api/enterprise/domain-packs/finance', method: 'PUT', body: { id: 'finance', skills: ['pdf', 'csv'], rules: ['Amounts carry a currency'] } });
});
