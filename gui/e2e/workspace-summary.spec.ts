import { openAllWork } from './workspaceMenu';
import type { Page, Route } from '@playwright/test';
import { expect, test, chooseTerminal } from './fixtures';
import { checkpoint, decision, planFile } from './planData';

const branch = 'feat/invoice-currency';
const goal = 'Invoices support a currency (EUR default; EUR/USD/SEK) end to end';
const root = '/tmp/lab/workspaces/invoice-currency';
const names = ['ledger-sdk', 'ledger-service'];
const paths = names.map(name => `${root}/${name}`);
const verifiedAt = '2026-12-04T10:13:00Z';
const tickedAt = '2026-12-04T10:10:00Z';
const chatAt = '2026-12-04T10:14:00Z';
const questionText = 'Should voiding a paid invoice be allowed, or only open ones?';
const chatQuestion = { id: 'voiding', message: questionText, harness: 'claude', timestamp: '2026-12-04T10:20:00Z' };
const checkpoints = [
  checkpoint('Invoices can be voided', { done: true }),
  checkpoint('Invoices carry a currency end to end', { done: true }),
];
const plan = planFile({ intro: goal, checkpoints, changes: checkpoints.map(cp => ({
  at: tickedAt, by: 'claude', action: 'ticked', kind: 'checkpoint', key: cp.key, text: cp.title,
})) });
const workspace = (branchName: string, extra = {}) => ({
  id: branchName, branchName, description: branchName, repos: [], assistants: ['claude'],
  workspacePath: root, createdAt: '2026-12-03T08:00:00Z', mode: 'worktree', ...extra,
});

const workspaceStatuses = {
  [branch]: { changedFiles: 6 },
  'Maybe tide alerts by SMS': { changedFiles: 3 },
  'pantry-expires-rule': { changedFiles: 8 },
  'tidepool-station-trend': { changedFiles: 7 },
};

test.use({
  viewport: { width: 1600, height: 900 },
  workspacesData: [[
    workspace(branch, { description: 'Old workspace summary', repos: [...paths].reverse(), flowType: 'feature' }),
    workspace('Maybe tide alerts by SMS'),
    workspace('pantry-expires-rule'),
    workspace('tidepool-station-trend'),
  ], { option: true }],
  workspacesStatusData: workspaceStatuses,
  reposData: { data: [{ name: 'another-repo', path: '/tmp/lab/another-repo', defaultBranch: 'main' }] },
});

const summary = (page: Page) => page.getByRole('region', { name: 'Workspace overview', exact: true });
const left = (page: Page) => summary(page).getByRole('region', { name: "What's left" });
const activity = (page: Page) => summary(page).getByRole('region', { name: 'Recent activity' });
const repoSection = (page: Page) => summary(page).getByRole('region', { name: 'Repos (2)' });
const json = (body: unknown) => (route: Route) => route.fulfill({ json: body });
const url = `/#/workspaces/${encodeURIComponent(branch)}/overview`;

const files = [
  ['docs/MIGRATION.md', 'src/client.ts', 'test/client.test.ts', 'README.md'],
  ['src/invoice.ts', 'test/invoice.test.ts'],
];
const changes = names.map((repoName, i) => ({
  repoName, repoPath: paths[i], files: files[i].map(file => ({
    file, type: 'modified', mtimeMs: Date.parse(verifiedAt) + (file === 'docs/MIGRATION.md' ? 1000 : -1000),
  })),
}));
const proofs = names.map((repoName, i) => ({
  repoName, dirtyFiles: files[i], status: 'pass_dirty', freshness: 'fresh', verifiedAt, command: 'npm test', exitCode: 0,
}));
const report = { overallStatus: 'pass_dirty', canProgress: true, durationMs: 2000, repos: proofs };

test.beforeEach(async ({ page }) => {
  // Never send a write to an external server, including when opening a dialog or resuming chat.
  await page.route('**/api/**', route => route.request().method() === 'GET' ? route.fallback() : route.abort());
  await page.routeWebSocket('**/ws/**', () => {});
  await page.route('**/api/workspace/*/changes', json({ changes }));
  await page.route('**/api/workspace/*/lifecycle', json({ report, repoVerifications: proofs }));
  await page.route('**/api/workspace/*/repositories', json({ repositories: names.map((name, i) => ({
    name, path: paths[i], sourcePath: `/tmp/lab/${name}`, branch, expectedBranch: branch, baseBranch: 'main',
    onExpectedBranch: true, editable: true, access: 'worktree', headSha: '100b251',
    changedFiles: files[i].map(path => ({ path, code: 'M' })), dirty: true, ahead: null, behind: null,
  })) }));
  await page.route('**/api/workspace/*/questions?waiting=1', json({ openQuestions: [] }));
  await page.route('**/api/workspace/*/plan', json(plan));
  const sessions = [{
    id: 'invoice-chat', assistant: 'claude', workspacePath: root, recordedCwd: root,
    createdAt: '2026-12-04T10:12:00Z', updatedAt: chatAt, messageCount: 40, title: 'Invoice currencies',
  }];
  await page.route('**/api/workspace/*/sessions?newest=1', json({ sessions }));
  await page.route('**/api/workspace/*/sessions?source=claude**', json({ sessions }));
  await page.route('**/api/workspace/*/recent-commits', json({ at: chatAt, from: '2026-12-01T10:14:00Z', commits: [{
    repo: names[0], base: 'main', branch, remoteRepo: null, unpushedBranchCommits: 0, more: 0,
    commits: [{ sha: '100b251', author: 'Dev', at: '2026-12-04T09:52:00Z', subject: 'fix test script', onBase: true, pushed: false }],
  }] }));
  await page.route('**/api/skills?workspace=*', json({ skills: [{ id: 'explain-board', name: 'explain-board', title: 'Explain on the Board' }] }));
  await page.route('**/api/skills/workspace/*', json({ installedSkills: ['explain-board'] }));
});

test('answers the owner’s three questions and opens the Board and Review', async ({ page }) => {
  await page.goto(url);
  await expect(summary(page).getByRole('heading', { name: goal })).toBeVisible();
  await expect(summary(page).getByRole('progressbar')).toHaveAttribute('aria-valuetext', '2 of 2 checkpoints done');
  await expect(summary(page).getByText('plan done, 2 things left below')).toBeVisible();
  await expect(summary(page).getByText('All done', { exact: true })).toHaveCount(0);
  await expect(activity(page).getByText(/Claude chat · 40 messages/)).toBeVisible();
  await expect(activity(page).getByText(/Claude ticked .Invoices can be voided/)).toBeVisible();
  await expect(activity(page).getByText(/Dev committed .fix test script/)).toBeVisible();
  await expect(left(page).getByText('6 files to review')).toBeVisible();
  await expect(left(page).getByText('ledger-sdk: 4')).toBeVisible();
  await expect(left(page).getByText('ledger-service: 2')).toBeVisible();
  await expect(left(page).getByText('Tests need a rerun in ledger-sdk')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Tests need a rerun', exact: true })).toBeVisible();
  await expect(left(page).getByText('Not pushed:', { exact: false })).toHaveCount(0);
  await expect(repoSection(page).getByRole('button', { name: /Show path for/ }).first()).toHaveAccessibleName('Show path for ledger-sdk');
  await expect(repoSection(page).getByText('4 files not committed')).toBeVisible();
  await expect(repoSection(page).getByText('2 files not committed')).toBeVisible();
  await expect(repoSection(page).getByText(/^Tests need a rerun: 1 file changed/)).toBeVisible();
  await expect(repoSection(page).getByText(/^npm test passed/)).toHaveCount(1);

  const reveal = repoSection(page).getByRole('button', { name: 'Show path for ledger-sdk' });
  await expect(repoSection(page).getByText(paths[0], { exact: true })).toBeHidden();
  await reveal.click();
  await expect(repoSection(page).getByText(paths[0], { exact: true })).toBeVisible();

  await left(page).getByRole('button', { name: 'Review changes' }).click();
  const review = page.getByRole('region', { name: 'Review', exact: true });
  await expect(review).toBeVisible();
  await review.getByRole('button', { name: 'Back to the Overview' }).click();
  await expect(left(page).getByRole('button', { name: 'Review changes' })).toBeFocused();
  await expect(summary(page)).toBeVisible();
  await summary(page).getByRole('button', { name: 'Open the Board' }).click();
  await expect(page).toHaveURL(/\/board$/);
});

for (const mode of ['Conversation', 'CLI Chat'] as const) {
test(`shows the full header check warning on Overview with ${mode} docked at 1440px`, async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    localStorage.setItem('contextspace_chat_layout_v1', JSON.stringify({ hidden: false, percent: 50 }));
  });
  await page.goto(url);
  if (mode === 'CLI Chat') await chooseTerminal(page);
  const chat = page.getByRole('region', { name: mode, exact: true });
  await expect(chat).toBeVisible();
  await expect(left(page).getByText('Tests need a rerun in ledger-sdk')).toBeVisible();

  const header = page.locator('header').filter({ has: page.getByRole('group', { name: 'View mode' }) });
  const check = header.getByRole('link', { name: 'Tests need a rerun', exact: true });
  const label = check.getByText('Tests need a rerun', { exact: true });
  await expect(label).toBeVisible();
  const box = (await label.boundingBox())!;
  const headerBox = (await header.boundingBox())!;
  expect(box.width).toBeGreaterThan(0);
  expect(box.height).toBeGreaterThanOrEqual(12);
  expect(box.x).toBeGreaterThanOrEqual(headerBox.x);
  expect(box.x + box.width).toBeLessThanOrEqual(headerBox.x + headerBox.width);
  expect(await header.evaluate(element => element.scrollWidth - element.clientWidth)).toBe(0);

  const split = header.getByRole('button', { name: 'Split', exact: true });
  await split.click();
  await expect(page).toHaveURL(/\/board$/);
  await expect(split).toHaveAttribute('aria-pressed', 'true');
  await expect(chat).toBeVisible();
  await expect(check).toHaveCount(0);
});
}

test('keeps the header check warning in mobile text at 420px with only the icon showing', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto(url);
  const header = page.locator('header').filter({ has: page.getByRole('group', { name: 'View mode' }) });
  const check = header.getByRole('link', { name: 'Tests need a rerun', exact: true });
  await expect(check.locator('svg')).toBeVisible();
  await expect(header).toContainText('Tests need a rerun', { useInnerText: true });
  const label = check.getByText('Tests need a rerun', { exact: true });
  await expect(label).toHaveCSS('position', 'absolute');
  expect((await label.boundingBox())!.width).toBeLessThanOrEqual(1);
  expect(await header.evaluate(element => element.scrollWidth - element.clientWidth)).toBe(0);
});

test('warns about new commits after the test run even when there are no files to review', async ({ page }) => {
  await page.route('**/api/workspace/*/changes', json({ changes: changes.map(repo => ({ ...repo, files: [] })) }));
  const statuses = { ...workspaceStatuses, [branch]: { changedFiles: 0 } };
  await page.route('**/api/workspaces/status', json(statuses));
  await page.route('**/api/workspaces/status?*', json({ statuses, total: 4, nextOffset: null, snapshot: 'fixture' }));
  const committedAt = '2026-12-04T11:00:00Z';
  await page.route('**/api/workspace/*/recent-commits', json({ at: committedAt, from: tickedAt, commits: [{
    repo: names[0], base: 'main', branch, remoteRepo: null, unpushedBranchCommits: 0, more: 0,
    commits: [{ sha: 'abc1234', author: 'Dev', at: committedAt, subject: 'void paid invoices too', pushed: true }],
  }] }));
  const committed = [{ ...proofs[0], freshness: 'stale', freshnessReason: 'commits' }, proofs[1]];
  await page.route('**/api/workspace/*/lifecycle', json({ report, repoVerifications: committed }));
  await page.goto(url);
  await expect(repoSection(page).getByText('Nothing to commit')).toHaveCount(2);
  await expect(left(page).getByText('Tests need a rerun in ledger-sdk')).toBeVisible();
  await expect(repoSection(page).getByText(/^Tests need a rerun: new commits since npm test passed on /)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Tests need a rerun', exact: true })).toBeVisible();
  await expect(summary(page).getByText('All done', { exact: true })).toHaveCount(0);
  await fixShot(page, 'committed-after-test');
});

test('reruns only the selected repo once using its configured command and replaces the warning with a tick', async ({ page }) => {
  const requests: unknown[] = [];
  await page.route('**/api/workspace/*/verify', async route => {
    requests.push(route.request().postDataJSON());
    const updated = [{ ...proofs[0], verifiedAt: '2026-12-04T10:14:00Z' }, proofs[1]];
    await page.route('**/api/workspace/*/lifecycle', json({ report: { ...report, repos: updated.slice(0, 1) }, repoVerifications: updated }));
    await route.fulfill({ json: { report: { ...report, repos: updated.slice(0, 1) } } });
  });
  await page.goto(url);
  await left(page).getByRole('button', { name: 'Run npm test in ledger-sdk' }).evaluate((button: HTMLButtonElement) => {
    button.click();
    button.click();
  });
  await expect(left(page).getByText('Tests need a rerun in ledger-sdk')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Checks passed' })).toBeVisible();
  await expect(repoSection(page).getByText(/^npm test passed/)).toHaveCount(2);
  expect.soft(requests).toHaveLength(1);
  expect(requests[0]).toEqual({ repoName: 'ledger-sdk', allowDirty: true });
});

for (const testedDeletion of [true, false]) {
  test(`handles a file deleted ${testedDeletion ? 'before' : 'after'} the test run`, async ({ page }) => {
    await page.route('**/api/workspace/*/changes', json({ changes: [
      { ...changes[0], files: [{ file: 'README.md', type: 'deleted' }] }, { ...changes[1], files: [] },
    ] }));
    const repoVerifications = [{ ...proofs[0], dirtyFiles: ['README.md'], deletedFiles: testedDeletion ? ['README.md'] : [] }, proofs[1]];
    await page.route('**/api/workspace/*/lifecycle', json({ report, repoVerifications }));
    await page.goto(url);
    await expect(left(page).getByText('1 file to review')).toBeVisible();
    if (testedDeletion) {
      await expect(page.getByRole('link', { name: 'Checks passed' })).toBeVisible();
      await expect(repoSection(page).getByText(/^npm test passed/)).toHaveCount(2);
      await expect(left(page).getByText('Tests need a rerun in ledger-sdk')).toHaveCount(0);
    } else {
      await expect(page.getByRole('link', { name: 'Tests need a rerun', exact: true })).toBeVisible();
      await expect(left(page).getByText(/README.md changed after npm test passed/)).toBeVisible();
    }
    await roundTwoShot(page, testedDeletion ? 'tested-deletion' : 'later-deletion');
  });
}

test('marks a partly tested workspace as not checked yet', async ({ page }) => {
  await page.route('**/api/workspace/*/changes', json({ changes: changes.map(repo => ({ ...repo, files: [] })) }));
  await page.route('**/api/workspace/*/lifecycle', json({ repoVerifications: [proofs[0]] }));
  await page.goto(url);
  await expect(repoSection(page).getByText('Not tested yet')).toBeVisible();
  await expect(left(page).getByText('Nothing left to do here.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Not checked yet' })).toBeVisible();
  await roundTwoShot(page, 'untested-header');
});

test('explains why discarded tested changes need a rerun', async ({ page }) => {
  await page.route('**/api/workspace/*/changes', json({ changes: changes.map(repo => ({ ...repo, files: [] })) }));
  const repoVerifications = [{ ...proofs[0], freshness: 'stale', freshnessReason: 'undone' }, proofs[1]];
  await page.route('**/api/workspace/*/lifecycle', json({ report, repoVerifications }));
  await page.goto(url);
  await expect(page.getByRole('link', { name: 'Tests need a rerun', exact: true })).toBeVisible();
  await expect(repoSection(page).getByText('Tests need a rerun: the tested changes were undone')).toBeVisible();
  await roundTwoShot(page, 'undone');
});

for (const section of ['board', 'plan']) {
  test(`retries a transient changes and lifecycle error on the ${section}`, async ({ page }) => {
    for (const [source, body] of [['changes', { changes }], ['lifecycle', { report, repoVerifications: proofs }]] as const) {
      let failed = false;
      await page.route(`**/api/workspace/*/${source}`, async route => {
        if (failed) return route.fulfill({ json: body });
        await route.fulfill({ status: 500, json: { error: 'Transient failure' } });
        failed = true;
      });
    }
    const waitFor = (source: string) => page.waitForResponse(response => response.url().endsWith(`/${source}`) && response.status() === 200, { timeout: 5000 });
    await Promise.all([waitFor('changes'), waitFor('lifecycle'), page.goto(url.replace(/overview$/, section))]);
  });
}

async function roundTwoShot(page: Page, name: string) {
  const out = process.env.WORKSPACE_SUMMARY_FIX2_SHOTS;
  if (!out) return;
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `${out}/fix2-${name}.png`, animations: 'disabled' });
}

test('puts a waiting chat question first and opens the chat to answer it', async ({ page }) => {
  await page.route('**/api/workspace/*/questions?waiting=1', json({ openQuestions: [chatQuestion] }));
  await page.goto(url);
  await expect(summary(page).getByText('Waiting for you', { exact: true })).toBeVisible();
  await expect(left(page).getByText('1 question waiting for you')).toBeVisible();
  await expect(summary(page).getByText(questionText, { exact: false })).toHaveCount(1);
  await expect(activity(page).getByText(/Claude chat · waiting for your answer · asked \d\d:\d\d/)).toBeVisible();
  await expect(summary(page).getByText('plan done, 3 things left below')).toBeVisible();
  await left(page).getByRole('button', { name: 'Answer', exact: true }).click();
  await expect(page).toHaveURL(/\/chat$/);
});

test('Open chat in Overview reveals the conversation even with a saved terminal choice', async ({ page }) => {
  await page.addInitScript(id => localStorage.setItem('contextspace_floating_chat_state_v1', JSON.stringify({ terminalChoices: [id] })), branch);
  await page.route('**/api/workspace/*/questions?waiting=1', json({ openQuestions: [chatQuestion] }));
  await page.goto(url);
  await activity(page).getByRole('button', { name: 'Open chat', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Conversation', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'CLI Chat', exact: true })).toBeHidden();
});

test('answers a plan decision with the observed revision', async ({ page }) => {
  const item = decision(questionText, { rev: 7, suggested: ['Only open ones'] });
  const waiting = planFile({ ...plan, decisions: [item], waiting: [item.key], dbId: 'lab', store: 'database' });
  await page.route('**/api/workspace/*/plan', json(waiting));
  await page.route('**/api/workspace/*/plan/decisions/*/answer', async route => {
    expect(route.request().postDataJSON()).toEqual({ answer: 'Only open ones', expected: questionText, rev: 7, dbId: 'lab' });
    await route.fulfill({ json: { message: 'Saved', plan: { ...waiting, decisions: [{ ...item, done: true }], waiting: [] } } });
  });
  await page.goto(url);
  await left(page).getByRole('button', { name: 'Answer', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Answer a plan question' });
  await dialog.getByRole('button', { name: 'Only open ones' }).click();
  await dialog.getByRole('button', { name: 'Save answer' }).click();
  await expect(dialog).toBeHidden();
  await expect(left(page).getByText('1 question waiting for you')).toHaveCount(0);
});

test('keeps facts visible while changes load and if the changes source fails', async ({ page }) => {
  let done!: () => void;
  const wait = new Promise<void>(resolve => { done = resolve; });
  await page.route('**/api/workspace/*/changes', async route => {
    await wait;
    await route.fulfill({ status: 500, json: { error: 'unreadable' } });
  });
  let lifecycleFailures = 0;
  // StrictMode can cancel a request during mount before it receives a response.
  page.on('response', response => {
    if (response.url().endsWith('/lifecycle') && response.status() === 500) lifecycleFailures++;
  });
  await page.route('**/api/workspace/*/lifecycle', async route => {
    await wait;
    await route.fulfill({ status: 500, json: { error: 'unreadable' } });
  });
  await page.goto(url);
  await expect(left(page).getByText('Loading…').first()).toBeVisible();
  await expect.soft(left(page).getByText('Loading…')).toHaveCount(1, { timeout: 1000 });
  await expect.soft(page.getByRole('link', { name: 'Not checked yet' })).toHaveCount(0, { timeout: 1000 });
  await expect.soft(page.getByRole('link', { name: 'Checking…' })).toHaveCount(0, { timeout: 1000 });
  await fixShot(page, 'loading');
  await roundTwoShot(page, 'loading');
  await expect(repoSection(page).getByText('Nothing to commit')).toHaveCount(0);
  done();
  await expect(left(page).getByText('Couldn’t read the repos’ changes.')).toBeVisible();
  await expect(summary(page).getByRole('heading', { name: goal })).toBeVisible();
  await expect(activity(page).getByText(/^Claude chat/)).toBeVisible();
  await expect(repoSection(page).getByText('Couldn’t read the changes')).toHaveCount(2);
  await expect(left(page).getByText('Nothing left to do here.')).toHaveCount(0);
  await expect.soft(left(page).getByText('Couldn’t read the test results.')).toBeVisible({ timeout: 2000 });
  expect(lifecycleFailures).toBe(1);
  await expect(page.getByRole('link', { name: 'Couldn’t check the tests' })).toBeVisible();
  await fixShot(page, 'unknown-checks');
});

test('uses the pane’s 900 px breakpoint regardless of viewport width', async ({ page }) => {
  await page.goto(url);
  const pane = page.getByTestId('workspace-summary');
  const columns = page.getByTestId('workspace-summary-columns');
  const count = () => columns.evaluate(element => getComputedStyle(element).gridTemplateColumns.split(' ').length);
  await expect.poll(count).toBe(2);
  await pane.evaluate(element => { element.style.width = '899px'; });
  await expect.poll(count).toBe(1);
  await pane.evaluate(element => { element.style.width = '900px'; });
  await expect.poll(count).toBe(2);
  expect(await page.evaluate(() => innerWidth)).toBe(1600);
});

test('folds settings and preserves the add repo confirmation', async ({ page }) => {
  await page.goto(url);
  await expect(summary(page).getByRole('button', { name: 'Configure' })).toBeHidden();
  await summary(page).getByText('Workspace settings', { exact: true }).click();
  await expect(summary(page).getByText('Each repo has its own copy (worktree)')).toBeVisible();
  await expect(summary(page).getByText('Flow: Feature (plan, build, verify)')).toBeVisible();
  await expect(summary(page).getByRole('button', { name: 'Configure' })).toBeVisible();
  await expect(summary(page).getByText('optional rules for this kind of work')).toBeVisible();
  await repoSection(page).getByRole('button', { name: 'Add repo', exact: true }).click();
  let dialogMessage: string | undefined;
  page.once('dialog', dialog => {
    dialogMessage = dialog.message();
    void dialog.dismiss();
  });
  await page.getByRole('option', { name: /another-repo/ }).click();
  expect(dialogMessage).toContain('This creates a new git worktree and re-runs analysis.');
});

async function fixShot(page: Page, name: string) {
  const out = process.env.WORKSPACE_SUMMARY_FIX_SHOTS;
  if (!out) return;
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `${out}/fix1-${name}.png`, animations: 'disabled' });
}

const shots = process.env.WORKSPACE_SUMMARY_SHOTS;
if (shots) {
  for (const [name, width, height, dark, docked, waiting] of [
    ['1440-chat-light', 1440, 900, false, true, false],
    ['1100-split-dark', 1100, 700, true, true, false],
    ['1600-light', 1600, 900, false, false, false],
    ['420-light', 420, 800, false, false, false],
    ['1440-question-light', 1440, 900, false, true, true],
  ] as const) {
    test(`screenshot at ${name}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
      await page.addInitScript(hidden => {
        if (window === window.top) localStorage.setItem('contextspace_chat_layout_v1', JSON.stringify({ hidden, percent: 50 }));
      }, !docked);
      if (waiting) await page.route('**/api/workspace/*/questions?waiting=1', json({ openQuestions: [chatQuestion] }));
      await page.goto('/');
      await (await openAllWork(page)).getByRole('link', { name: /feat\/invoice-currency/ }).click();
      await page.getByRole('navigation', { name: 'Workspace', exact: true }).getByRole('link', { name: 'Overview', exact: true }).click();
      await expect(summary(page).getByRole('heading', { name: goal })).toBeVisible();
      await expect(repoSection(page).getByText(/^npm test passed/)).toBeAttached();
      await expect(activity(page).getByText(/^Claude chat/)).toBeVisible();
      if (width === 1440) await expect(page.getByRole('region', { name: 'Conversation', exact: true })).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: `${shots}/${name}.png`, animations: 'disabled' });
      if (width === 1600) {
        await summary(page).getByText('Workspace settings', { exact: true }).click();
        await page.screenshot({ path: `${shots}/1600-settings-light.png`, animations: 'disabled' });
      }
      const pane = page.getByTestId('workspace-summary');
      expect(await pane.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    });
  }
}
