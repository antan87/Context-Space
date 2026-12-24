import { expect, test, type Page } from './fixtures';

const workspaces = [['reports', 'Reports export'], ['billing', 'Billing totals']].map(([id, name]) => ({
  id, branchName: id, name, mode: 'worktree', repos: ['/example/shared/app'], assistants: [],
  workspacePath: `/example/workspaces/${id}`, createdAt: '2026-10-01T00:00:00Z',
}));
test.use({
  viewport: { width: 1280, height: 900 },
  sidebarDocked: false,
  workspacesData: [workspaces, { option: true }],
  reposData: [{ data: [{ name: 'tools', path: '/example/shared/tools' }] }, { option: true }],
});

const READS = /\/api\/workspace\/[^/]+\/(changes|sessions|migration-status)(\?.*)?$/;

/**
 * Counts what the page is told about a workspace, by the last part of the address. A request it lets go of does not count:
 * in development, React opens every page twice, and the first time ends at once.
 */
async function serve(page: Page) {
  const asked: string[] = [];
  page.on('requestfinished', (request) => {
    if (!READS.test(request.url())) return;
    const url = new URL(request.url());
    const [, , , workspace, what] = url.pathname.split('/');
    asked.push(`${workspace} ${what}${url.searchParams.has('newest') ? ' newest' : ''}`);
  });
  await page.route(READS, (route) => {
    const [, , , workspace, what] = new URL(route.request().url()).pathname.split('/');
    if (what === 'migration-status') return route.fulfill({ json: { isLegacy: workspace === 'billing' } });
    if (what === 'changes') return route.fulfill({ json: { token: `${workspace}-1`, changes: [{ repoName: 'app', repoPath: '/example/shared/app', files: [{ file: 'src/a.ts', type: 'modified', additions: 1, deletions: 0 }] }] } });
    return route.fulfill({ json: { sessions: [{ id: `${workspace}-1`, assistant: 'claude', title: `Fix ${workspace} rounding`, messageCount: 4, updatedAt: '2026-10-07T08:00:00Z', createdAt: '2026-10-07T07:00:00Z' }] } });
  });
  const count = (what: string) => asked.filter((entry) => entry === what).length;
  /** How often it was read once no more answers come in: a read that has started may still be on its way. */
  const settled = async (what: string) => {
    let last = -1;
    await expect.poll(() => { const same = count(what) === last; last = count(what); return same; }, { intervals: [500] }).toBe(true);
    return last;
  };
  return { asked, count, settled };
}

const go = (page: Page, address: string) => page.evaluate((hash) => { location.hash = hash; }, `#/workspaces/${address}`);
const title = (page: Page, name: string) => page.getByRole('heading', { name, level: 1 });

test('the Overview reads the changes once and only the newest saved session', async ({ page }) => {
  const { asked, count } = await serve(page);
  await page.goto('/#/workspaces/reports/overview');
  await expect(page.getByTestId('workspace-summary').getByText('1 file to review')).toBeVisible();
  await expect(page.getByText(/^Claude chat · 4 messages/)).toBeVisible();
  await go(page, 'billing/overview');
  await expect(title(page, 'Billing totals')).toBeVisible();
  await expect(page.getByText(/^Claude chat · 4 messages/)).toBeVisible();
  await expect(page.getByText('1 file to review')).toBeVisible();
  await expect.poll(() => count('billing changes')).toBe(1);
  await expect.poll(() => count('billing sessions newest')).toBe(1);
  expect(asked.filter((entry) => entry.endsWith(' sessions'))).toEqual([]);
});

test('Sessions shows each workspace its own list, and the last one at once on return', async ({ page }) => {
  const { count } = await serve(page);
  await page.goto('/#/workspaces/reports/sessions');
  const history = page.getByRole('region', { name: 'AI Sessions & History' });
  await history.getByPlaceholder(/search/i).fill('rounding');
  await expect(history.getByText('Fix reports rounding')).toBeVisible();
  await go(page, 'billing/sessions');
  await expect(history.getByText('Fix billing rounding')).toBeVisible();
  await expect(history.getByText('Fix reports rounding')).toHaveCount(0);

  let answer = () => {};
  await page.route('**/api/workspace/reports/sessions', async (route) => {
    await new Promise<void>((resolve) => { answer = resolve; });
    await route.fulfill({ json: { sessions: [{ id: 'reports-2', assistant: 'claude', title: 'Newer rounding work', messageCount: 1, updatedAt: '2026-10-08T08:00:00Z', createdAt: '2026-10-08T07:00:00Z' }] } });
  });
  await go(page, 'reports/sessions');
  await expect(history.getByText('Fix reports rounding')).toBeVisible();
  answer();
  await expect(history.getByText('Newer rounding work')).toBeVisible();
  await expect.poll(() => count('billing sessions')).toBe(1);
});

test('a legacy workspace says so on each visit, is asked about once, and stops saying so when upgraded', async ({ page }) => {
  const { count } = await serve(page);
  await page.route('**/api/workspace/billing/migrate', (route) => route.fulfill({ json: {} }));
  const notice = page.getByText('Upgrade to use the current workspace format.');
  await page.goto('/#/workspaces/billing/sessions');
  await expect(notice).toBeVisible();
  await go(page, 'reports/sessions');
  await expect(title(page, 'Reports export')).toBeVisible();
  await expect(notice).toBeHidden();
  await go(page, 'billing/sessions');
  await expect(notice).toBeVisible();
  await expect.poll(() => count('billing migration-status')).toBe(1);
  await page.getByRole('button', { name: /^Migrate to/ }).click();
  await expect(notice).toBeHidden();
  await go(page, 'reports/sessions');
  await expect(title(page, 'Reports export')).toBeVisible();
  await go(page, 'billing/sessions');
  await expect(title(page, 'Billing totals')).toBeVisible();
  await expect(notice).toBeHidden();
});

test('closing Review reads the changes again, once for everything that shows them', async ({ page }) => {
  const { count, settled } = await serve(page);
  await page.goto('/#/workspaces/reports/board');
  await page.getByRole('button', { name: 'Review, 1 file changed' }).click();
  const review = page.getByRole('region', { name: 'Review', exact: true });
  await expect(review).toBeVisible();
  await expect.poll(() => count('reports changes')).toBeGreaterThan(1);
  const before = await settled('reports changes');
  await review.getByRole('button', { name: /^Back to the / }).click();
  await expect(review).toBeHidden();
  await expect.poll(() => count('reports changes')).toBeGreaterThan(before);
  await expect(page.getByRole('button', { name: 'Review, 1 file changed' })).toBeVisible();
  expect(await settled('reports changes')).toBe(before + 1);
});
