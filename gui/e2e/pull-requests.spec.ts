import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { openPlace, placeLink } from './workspaceMenu.js';

/**
 * Pull requests, beside the chat: where the work's pull request is, its code with each comment at its line, the
 * comments with their replies, and the checks, read from GitHub by the server (mocked here).
 */
const workspaces = [
  { repos: ['/ws/alpha/NexusFlow'], assistants: [], mode: 'in-place', createdAt: '2026-12-01T00:00:00.000Z', id: 'alpha', branchName: 'alpha', name: 'Alpha work', description: 'PR view test', workspacePath: '/ws/alpha' },
];
test.use({ workspacesData: [workspaces, { option: true }], viewport: { width: 1440, height: 900 } });

const LONG = `**Exclude generated answer timestamps.**\n\n${'Two reads compare unequal when nothing changed. '.repeat(20)}\n\nThe last line of a long comment.`;

const view = {
  repo: 'NexusFlow', hostRepo: 'o/r', number: 562, title: 'Read an answer as a page', url: 'https://github.com/o/r/pull/562',
  state: 'OPEN', draft: false, head: 'feat/answer-document', base: 'main', headSha: 'abc', commits: 6, additions: 4, deletions: 1,
  mergedAt: null, mergeable: 'MERGEABLE', mergeState: 'BLOCKED', reviewDecision: null, mergeMethod: 'merge',
  files: [
    { path: 'src/a.ts', additions: 3, deletions: 1, change: 'modified', diff: { path: 'src/a.ts', binary: false, more: 0, hunks: [{ header: 'function main() {', lines: [
      { kind: ' ', text: 'const a = 1;', old: 10, new: 10 },
      { kind: '-', text: 'const b = 2;', old: 11 },
      { kind: '+', text: 'const b = 3;', new: 11 },
      { kind: '+', text: 'const c = 4;', new: 12 },
    ] }] } },
    { path: 'docs/readme.md', additions: 1, deletions: 0, change: 'modified', diff: { path: 'docs/readme.md', binary: false, more: 0, hunks: [{ header: '', lines: [{ kind: '+', text: 'Hello', new: 1 }] }] } },
  ],
  filesMore: 0,
  threads: [
    { path: 'docs/readme.md', line: 1, side: 'RIGHT', resolved: true, outdated: false, comments: [{ author: 'coderabbitai', body: 'Say who it is for.', at: '2026-12-19T06:30:00Z', url: 'u0' }, { author: 'antan87', body: 'Fixed in a729701f.', at: '2026-12-19T07:00:00Z', url: 'u1' }] },
    { path: 'src/a.ts', line: 11, side: 'RIGHT', resolved: false, outdated: false, comments: [{ author: 'coderabbitai', body: LONG, at: '2026-12-19T08:00:00Z', url: 'u2' }] },
  ],
  threadsMore: 0,
  reviews: [{ author: 'coderabbitai', state: 'commented', body: 'Two findings, both small.', at: '2026-12-19T08:00:00Z', url: 'r1' }],
  checks: [
    { group: 'CI', name: 'build (ubuntu)', state: 'success', url: 'https://github.com/o/r/actions/1' },
    { group: 'CI', name: 'build (windows)', state: 'failure', url: 'https://github.com/o/r/actions/2' },
    { group: 'Security Analysis', name: 'CodeQL', state: 'success' },
  ],
  checksMore: 0,
  at: '2026-12-20T08:00:00Z',
};

/** The list's address, read plainly or with ?refresh=1. */
const LIST = /\/api\/workspace\/alpha\/pull-requests(\?.*)?$/;

async function mockPullRequests(page: Page, list: object, detail: object = view) {
  await page.route(LIST, (route) => route.fulfill({ json: list }));
  await page.route('**/api/workspace/alpha/pull-requests/NexusFlow/562', (route) => route.fulfill({ json: detail }));
}

const listed = { pullRequests: [{ repo: 'NexusFlow', number: 562, title: 'Read an answer as a page', state: 'OPEN', url: view.url }], notes: [], pending: false };
const panel = (page: Page) => page.getByRole('article', { name: 'Pull request #562' });

test.describe('Pull requests beside the chat', () => {
  test('the menu opens the pull request: where it is, its code with the comment at its line', async ({ page }) => {
    await mockPullRequests(page, listed);
    await page.goto('/#/workspaces/alpha/chat');
    await openPlace(page, 'Pull requests');
    await expect(placeLink(page, 'Pull requests')).toHaveAttribute('aria-current', 'page');

    await expect(panel(page).getByRole('heading', { name: 'Read an answer as a page' })).toBeVisible();
    // Where it is, in icons with counts: their words are the tooltip and what a screen reader says.
    const status = page.getByTestId('pull-request-status');
    await expect(status.getByTitle('1 of 3 checks failed')).toBeVisible();
    await expect(status.getByTitle('2 of 3 checks passed')).toBeVisible();
    await expect(status.getByTitle('1 of 2 comments open')).toBeVisible();
    await expect(status).toContainText('A check failed.');
    await expect(status.getByRole('button', { name: 'Merge #562 into main' })).toBeVisible();
    await expect(panel(page).getByRole('link', { name: 'Open #562 on GitHub' })).toHaveAttribute('href', view.url);

    // Code: the files with what changed and how many comments; the diff of the first, the comment under its line.
    const files = panel(page).getByRole('list', { name: 'Files' });
    await expect(files.getByRole('button')).toHaveText([/a\.ts\s*\+3 −1\s*1/, /readme\.md\s*\+1 −0\s*1/]);
    const diff = panel(page).getByRole('region', { name: 'src/a.ts' });
    await expect(diff.locator('tr[data-new-line="11"]')).toContainText('const b = 3;');
    await expect(diff.getByTestId('pull-request-thread')).toContainText('Exclude generated answer timestamps.');
    await expect(diff.getByTestId('pull-request-thread').getByRole('img', { name: 'Open' })).toBeVisible();

    await files.getByRole('button', { name: /readme\.md/ }).click();
    const readme = panel(page).getByRole('region', { name: 'docs/readme.md' });
    await expect(readme.getByTestId('pull-request-thread')).toContainText('Fixed in a729701f.');
    await expect(readme.getByTestId('pull-request-thread').getByRole('img', { name: 'Resolved' })).toBeVisible();
  });

  test('Comments lists the open ones first and goes to a comment’s line in the code', async ({ page }) => {
    await mockPullRequests(page, listed);
    await page.goto('/#/workspaces/alpha/pulls');
    await panel(page).getByRole('tab', { name: 'Comments · 3' }).click();
    const threads = panel(page).getByTestId('pull-request-thread');
    await expect(threads).toHaveCount(2);
    await expect(threads.first()).toContainText('Exclude generated answer timestamps.');

    // A long comment shows its start, and the rest on Show all.
    const last = threads.first().getByText('The last line of a long comment.');
    await threads.first().getByRole('button', { name: 'Show all of this comment' }).click();
    await expect(last).toBeInViewport();
    await expect(threads.first().getByRole('button', { name: 'Show less of this comment' })).toHaveAttribute('aria-expanded', 'true');

    await expect(panel(page).getByText('Two findings, both small.')).toBeVisible();

    await threads.first().getByRole('button', { name: 'a.ts line 11' }).click();
    await expect(panel(page).getByRole('tab', { name: /Code/ })).toHaveAttribute('aria-selected', 'true');
    await expect(panel(page).locator('tr[data-new-line="11"]')).toBeInViewport();
  });

  test('Checks are grouped by workflow, failed first, each linking to its run', async ({ page }) => {
    await mockPullRequests(page, listed);
    await page.goto('/#/workspaces/alpha/pulls');
    await panel(page).getByRole('tab', { name: 'Checks · 3' }).click();
    const ci = panel(page).getByRole('region', { name: 'CI' });
    await expect(ci.getByRole('listitem')).toHaveText(['build (windows)', 'build (ubuntu)']);
    await expect(ci.getByRole('img', { name: 'Failed' })).toHaveCount(1);
    await expect(ci.getByRole('link', { name: 'build (windows)' })).toHaveAttribute('href', 'https://github.com/o/r/actions/2');
    await expect(panel(page).getByRole('region', { name: 'Security Analysis' })).toContainText('CodeQL');
  });

  test('a merged pull request says so, and work without one says why', async ({ page }) => {
    let list: object = { ...listed, pullRequests: [{ ...listed.pullRequests[0], state: 'MERGED' }] };
    await page.route(LIST, (route) => route.fulfill({ json: list }));
    await page.route('**/api/workspace/alpha/pull-requests/NexusFlow/562', (route) => route.fulfill({ json: { ...view, state: 'MERGED', mergedAt: new Date(Date.now() - 2 * 3600_000).toISOString() } }));
    await page.goto('/#/workspaces/alpha/pulls');
    await expect(page.getByTestId('pull-request-status')).toHaveText('Merged 2 h ago');
    await expect(page.getByRole('button', { name: /^Merge #562/ })).toHaveCount(0);

    list = { pullRequests: [], notes: [{ repo: 'NexusFlow', note: 'No pull request for feat/pr-view yet.' }], pending: false };
    await page.reload();
    await expect(page.getByText('This work has no pull request yet.')).toBeVisible();
    await expect(page.getByText('No pull request for feat/pr-view yet.')).toBeVisible();
  });

  test('pull requests of earlier branches stay, under the current branch’s', async ({ page }) => {
    const earlier = { repo: 'NexusFlow', number: 562, title: 'Read an answer as a page', state: 'OPEN', url: view.url, earlierBranch: 'feat/answer-document' };
    const now = { repo: 'NexusFlow', number: 570, title: 'The next thing, with a title much too long for the narrow panel beside the chat to show in full', state: 'OPEN', url: 'u' };
    let list: object = { pullRequests: [earlier], notes: [{ repo: 'NexusFlow', note: 'No pull request for feat/next yet.' }], pending: false };
    await page.route(LIST, (route) => route.fulfill({ json: list }));
    await page.route('**/api/workspace/alpha/pull-requests/NexusFlow/*', (route) => route.fulfill({ json: route.request().url().endsWith('570') ? { ...view, number: 570, title: now.title } : view }));
    await page.goto('/#/workspaces/alpha/pulls');
    await expect(panel(page)).toBeVisible();
    await expect(page.getByText('From an earlier branch. No pull request for feat/next yet.')).toBeVisible();
    await expect(page.getByRole('button', { name: /^Merge #562/ })).toBeVisible();

    list = { pullRequests: [now, earlier], notes: [], pending: false };
    await page.reload();
    await expect(page.getByRole('article', { name: 'Pull request #570' })).toBeVisible();
    await expect(page.getByText('From an earlier branch.')).toHaveCount(0);
    const choose = page.getByRole('combobox', { name: 'Pull request' });
    await expect(choose.locator('optgroup[label="Earlier branches"] option')).toHaveText(['NexusFlow #562 · Read an answer as a page']);
    // A long title is cut short instead of pushing the choice out of the panel.
    const [box, inside] = await Promise.all([choose.boundingBox(), page.getByTestId('pull-request-view').boundingBox()]);
    expect(box!.x + box!.width).toBeLessThanOrEqual(inside!.x + inside!.width + 1);
    await choose.selectOption({ label: 'NexusFlow #562 · Read an answer as a page' });
    await expect(panel(page)).toBeVisible();
  });

  test('GitHub not answering shows its reason and a way to try again', async ({ page }) => {
    let signedIn = false;
    await page.route(LIST, (route) => signedIn
      ? route.fulfill({ json: listed })
      : route.fulfill({ status: 502, json: { error: 'The GitHub CLI is not signed in. Run gh auth login, then try again.' } }));
    await page.route('**/api/workspace/alpha/pull-requests/NexusFlow/562', (route) => route.fulfill({ json: view }));
    await page.goto('/#/workspaces/alpha/pulls');
    await expect(page.getByRole('alert')).toContainText('The GitHub CLI is not signed in.');
    signedIn = true;
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(panel(page).getByRole('heading', { name: 'Read an answer as a page' })).toBeVisible();
  });

  test('Merge now asks once, then merges the head that was shown; Don’t merge leaves it', async ({ page }) => {
    const posts: unknown[] = [];
    let merged = false;
    await page.route(LIST, (route) => route.fulfill({ json: merged ? { ...listed, pullRequests: [{ ...listed.pullRequests[0], state: 'MERGED' }] } : listed }));
    await page.route('**/api/workspace/alpha/pull-requests/NexusFlow/562', (route) => route.fulfill({ json: merged ? { ...view, state: 'MERGED', mergedAt: new Date().toISOString() } : view }));
    let refuse = true;
    await page.route('**/api/workspace/alpha/pull-requests/NexusFlow/562/merge', (route) => {
      posts.push(route.request().postDataJSON());
      if (refuse) return route.fulfill({ status: 502, json: { error: 'GitHub did not merge it: Required status check "build (windows)" is failing.' } });
      merged = true;
      return route.fulfill({ json: { merged: true } });
    });
    await page.goto('/#/workspaces/alpha/pulls');
    const status = page.getByTestId('pull-request-status');

    await status.getByRole('button', { name: 'Merge #562 into main' }).click();
    await expect(status).toContainText('Merge #562 into main?');
    await expect(status.getByRole('button', { name: 'Yes, merge #562 into main' })).toBeFocused();
    await status.getByRole('button', { name: 'Don’t merge' }).click();
    await expect(status.getByRole('button', { name: 'Merge #562 into main' })).toBeVisible();
    expect(posts).toEqual([]);

    // GitHub's own refusal is passed on.
    await status.getByRole('button', { name: 'Merge #562 into main' }).click();
    await status.getByRole('button', { name: 'Yes, merge #562 into main' }).click();
    await expect(status.getByRole('alert')).toContainText('Required status check "build (windows)" is failing.');
    expect(posts).toEqual([{ headSha: 'abc', method: 'merge', base: 'main', hostRepo: view.hostRepo }]);

    refuse = false;
    await status.getByRole('button', { name: 'Merge #562 into main' }).click();
    await status.getByRole('button', { name: 'Yes, merge #562 into main' }).click();
    await expect(status).toHaveText('Merged now');
    expect(posts).toHaveLength(2);
  });

  test('a merge GitHub made from newer commits still says so once the pull request reads as merged', async ({ page }) => {
    let merged = false;
    await page.route(LIST, (route) => route.fulfill({ json: listed }));
    await page.route('**/api/workspace/alpha/pull-requests/NexusFlow/562', (route) => route.fulfill({ json: merged ? { ...view, state: 'MERGED', headSha: 'fff', mergedAt: new Date().toISOString() } : view }));
    await page.route('**/api/workspace/alpha/pull-requests/NexusFlow/562/merge', (route) => {
      merged = true;
      return route.fulfill({ status: 502, json: { error: '#562 was merged on GitHub with newer commits than the ones you saw, not from here. Look on GitHub.' } });
    });
    await page.goto('/#/workspaces/alpha/pulls');
    const status = page.getByTestId('pull-request-status');
    await status.getByRole('button', { name: 'Merge #562 into main' }).click();
    await status.getByRole('button', { name: 'Yes, merge #562 into main' }).click();
    await expect(status).toContainText('Merged now');
    await expect(status.getByRole('alert')).toHaveText('#562 was merged on GitHub with newer commits than the ones you saw, not from here. Look on GitHub.');
  });

  test('a new head read while Merge now is asking takes the question back; Yes sends only what was confirmed', async ({ page }) => {
    const posts: unknown[] = [];
    let detail: object = view;
    await mockPullRequests(page, listed);
    await page.route('**/api/workspace/alpha/pull-requests/NexusFlow/562', (route) => route.fulfill({ json: detail }));
    await page.route('**/api/workspace/alpha/pull-requests/NexusFlow/562/merge', (route) => {
      posts.push(route.request().postDataJSON());
      return route.fulfill({ json: { merged: true } });
    });
    await page.goto('/#/workspaces/alpha/pulls');
    const status = page.getByTestId('pull-request-status');
    await status.getByRole('button', { name: 'Merge #562 into main' }).click();
    await expect(status.getByRole('button', { name: 'Yes, merge #562 into main' })).toBeVisible();

    detail = { ...view, headSha: 'def' };
    await page.getByRole('button', { name: 'Read it again from GitHub' }).click();
    await expect(status.getByRole('button', { name: 'Yes, merge #562 into main' })).toHaveCount(0);
    await expect(status.getByRole('button', { name: 'Merge #562 into main' })).toBeVisible();
    expect(posts).toEqual([]);

    await status.getByRole('button', { name: 'Merge #562 into main' }).click();
    await status.getByRole('button', { name: 'Yes, merge #562 into main' }).click();
    await expect.poll(() => posts).toEqual([{ headSha: 'def', method: 'merge', base: 'main', hostRepo: view.hostRepo }]);
  });

  test('a draft, one with conflicts, or one of a read-only reference offers no Merge now', async ({ page }) => {
    let detail: object = { ...view, draft: true };
    await mockPullRequests(page, listed);
    await page.route('**/api/workspace/alpha/pull-requests/NexusFlow/562', (route) => route.fulfill({ json: detail }));
    await page.goto('/#/workspaces/alpha/pulls');
    await expect(page.getByTestId('pull-request-status')).toContainText('It is a draft.');
    await expect(page.getByRole('button', { name: /^Merge #562/ })).toHaveCount(0);
    detail = { ...view, mergeable: 'CONFLICTING', mergeState: 'DIRTY' };
    await page.getByRole('button', { name: 'Read it again from GitHub' }).click();
    await expect(page.getByTestId('pull-request-status')).toContainText('It has conflicts with main.');
    await expect(page.getByRole('button', { name: /^Merge #562/ })).toHaveCount(0);
    // A read-only reference repository: nothing is merged from it.
    detail = { ...view, editable: false };
    await page.getByRole('button', { name: 'Read it again from GitHub' }).click();
    await expect(page.getByTestId('pull-request-status')).not.toContainText('conflicts');
    await expect(page.getByRole('button', { name: /^Merge #562/ })).toHaveCount(0);
    detail = view;
    await page.getByRole('button', { name: 'Read it again from GitHub' }).click();
    await expect(page.getByRole('button', { name: 'Merge #562 into main' })).toBeVisible();
  });

  test('Ask in the chat puts the comment, its place and its link into the chat’s draft', async ({ page }) => {
    await mockPullRequests(page, listed);
    await page.goto('/#/workspaces/alpha/pulls');
    await panel(page).getByRole('region', { name: 'src/a.ts' }).getByRole('button', { name: 'Ask in the chat about this comment' }).click();
    await expect(page.getByRole('textbox', { name: 'Draft for a new conversation' })).toHaveValue(
      /^About coderabbitai’s comment on #562, src\/a\.ts line 11 \(u2\):\n> \*\*Exclude generated answer timestamps\.\*\*\n> …\n\n$/,
    );
  });

  test('a comment on a removed line sits under that line, and Comments goes back to it', async ({ page }) => {
    const left = { path: 'src/a.ts', line: 11, side: 'LEFT', resolved: false, outdated: false, comments: [{ author: 'devon', body: 'Why drop b = 2?', at: '2026-12-19T09:00:00Z', url: 'u3' }] };
    const far = { path: 'src/far/z.ts', line: 3, side: 'RIGHT', resolved: false, outdated: false, comments: [{ author: 'devon', body: 'Past the first hundred.', at: '2026-12-19T09:00:00Z', url: 'u4' }] };
    await mockPullRequests(page, listed, { ...view, threads: [left, far] });
    await page.goto('/#/workspaces/alpha/pulls');
    const diff = panel(page).getByRole('region', { name: 'src/a.ts' });
    // Under the removed line 11 (const b = 2), not the added one with the same number.
    const removed = diff.locator('tr[data-old-line="11"]');
    await expect(removed).toContainText('const b = 2;');
    await expect(removed.locator('xpath=following-sibling::tr[1]')).toContainText('Why drop b = 2?');
    await expect(diff.locator('tr[data-new-line="11"]').locator('xpath=following-sibling::tr[1]')).not.toContainText('Why drop b = 2?');

    await panel(page).getByRole('tab', { name: /Comments/ }).click();
    await panel(page).getByRole('button', { name: 'a.ts old line 11' }).click();
    await expect(removed).toHaveClass(/outline-primary/);

    // A comment on a file GitHub did not list shows with that file's name, not another file's diff.
    await panel(page).getByRole('tab', { name: /Comments/ }).click();
    await panel(page).getByRole('button', { name: 'z.ts line 3' }).click();
    const unlisted = panel(page).getByRole('region', { name: 'src/far/z.ts' });
    await expect(unlisted).toContainText('GitHub lists only the first 2 files of this pull request');
    await expect(unlisted.getByTestId('pull-request-thread')).toContainText('Past the first hundred.');
    await expect(panel(page).getByRole('region', { name: 'src/a.ts' })).toHaveCount(0);
  });

  test('looking again asks GitHub itself, past the server’s cache', async ({ page }) => {
    const asked: string[] = [];
    await page.route(LIST, (route) => {
      const search = new URL(route.request().url()).search;
      if (!search) return route.fulfill({ json: { pullRequests: [], notes: [], pending: false } });
      asked.push(search);
      return route.fulfill({ json: listed });
    });
    await page.route('**/api/workspace/alpha/pull-requests/NexusFlow/562', (route) => route.fulfill({ json: view }));
    await page.goto('/#/workspaces/alpha/pulls');
    await expect(page.getByText('This work has no pull request yet.')).toBeVisible();
    await page.getByRole('button', { name: 'Look on GitHub again' }).click();
    await expect(panel(page).getByRole('heading', { name: 'Read an answer as a page' })).toBeVisible();
    expect(asked).toEqual(['?refresh=1']);
  });
});

test('PR code colours follow the theme and survive a refetch', async ({ page }) => {
  const path = 'src/colours.ts';
  const detail = { ...view, files: [{ ...view.files[0], path, diff: { path, binary: false, more: 0, hunks: [{ header: '', lines: [
    { kind: '+', text: 'const label = "hello"; // comment', new: 1 },
    { kind: '+', text: '<script>alert(1)</script>', new: 2 },
  ] }] } }, { ...view.files[0], path: 'example.unknown', diff: { path: 'example.unknown', binary: false, more: 0, hunks: [{ header: '', lines: [{ kind: '+', text: 'const label = 1;', new: 1 }] }] } }] };
  await page.emulateMedia({ colorScheme: 'light' });
  await mockPullRequests(page, listed, detail);
  await page.goto('/#/workspaces/alpha/pulls');
  const diff = panel(page).getByRole('region', { name: path });
  const cell = diff.locator('tr[data-new-line="1"] td').last();
  const colours = async () => cell.evaluate((td) => {
    const spans = [...td.querySelectorAll('span')];
    return ['const', '"hello"', '// comment'].map((word) => {
      const token = spans.find((s) => s.textContent === word);
      return token ? getComputedStyle(token).color : getComputedStyle(td).color;
    });
  });
  const distinct = async () => new Set([...await colours(), await cell.evaluate((td) => getComputedStyle(td).color)]).size;
  await expect.poll(distinct).toBe(4);
  const light = await colours();
  await expect(diff.locator('tr[data-new-line="2"] td').last()).toHaveText('<script>alert(1)</script>');
  await expect(diff.locator('script')).toHaveCount(0);
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await expect.poll(colours).not.toEqual(light);
  await expect.poll(distinct).toBe(4);
  const dark = await colours();
  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith('/pull-requests/NexusFlow/562')),
    page.getByRole('button', { name: 'Read it again from GitHub' }).click(),
  ]);
  await expect.poll(colours).toEqual(dark);
  await panel(page).getByRole('button', { name: /example\.unknown/ }).click();
  const unknown = panel(page).getByRole('region', { name: 'example.unknown' }).locator('tr[data-new-line="1"] td').last();
  await expect(unknown).toHaveText('const label = 1;');
  await expect(unknown.locator('span')).toHaveCount(0);
});

test('a removed comment opener does not colour added code, and light comment colours stay readable on tinted rows', async ({ page }) => {
  const path = 'src/sides.ts';
  const detail = { ...view, files: [{ ...view.files[0], path, diff: { path, binary: false, more: 0, hunks: [{ header: '', lines: [
    { kind: '-', text: '/*', old: 1 },
    { kind: '+', text: 'if (ready) { // go', new: 1 },
    { kind: ' ', text: 'doWork();', old: 2, new: 2 },
    { kind: '-', text: '*/', old: 3 },
    { kind: '+', text: '}', new: 3 },
  ] }] } }] };
  await page.emulateMedia({ colorScheme: 'light' });
  await mockPullRequests(page, listed, detail);
  await page.goto('/#/workspaces/alpha/pulls');
  const diff = panel(page).getByRole('region', { name: path });
  const added = diff.locator('tr[data-new-line="1"]');
  const colourOf = (word: string) => added.locator('td').last().evaluate((td, w) => {
    const span = [...td.querySelectorAll('span')].find((s) => s.textContent === w);
    return span ? getComputedStyle(span).color : null;
  }, word);
  await expect.poll(() => colourOf('if')).not.toBeNull();
  // "if" is a keyword in the new file, not part of a comment the old file opened.
  expect(await colourOf('if')).not.toEqual(await colourOf('// go'));
  const contrast = await added.evaluate((row) => {
    // Any CSS colour (oklab included) as sRGB 0-255 and alpha 0-1, through a canvas.
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    const parse = (c: string) => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1); const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data; return [r!, g!, b!, a! / 255]; };
    const lum = ([r, g, b]: number[]) => [r!, g!, b!].reduce((s, v, i) => { const x = v / 255; return s + [0.2126, 0.7152, 0.0722][i]! * (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4); }, 0);
    // The row's tint over the surface it sits on.
    let el: HTMLElement | null = row as HTMLElement;
    const layers: number[][] = [];
    while (el) { const bg = parse(getComputedStyle(el).backgroundColor); if (bg.length >= 3 && (bg[3] ?? 1) > 0) { layers.push(bg); if ((bg[3] ?? 1) >= 1) break; } el = el.parentElement; }
    const base = layers.pop() ?? [255, 255, 255];
    const bg = layers.reverse().reduce((acc, [r, g, b, a = 1]) => [r! * a + acc[0]! * (1 - a), g! * a + acc[1]! * (1 - a), b! * a + acc[2]! * (1 - a)], base.slice(0, 3));
    const span = [...row.querySelectorAll('td:last-child span')].find((s) => s.textContent === '// go')!;
    const fg = parse(getComputedStyle(span).color);
    const [hi, lo] = [lum(bg), lum(fg)].sort((a, b) => b - a);
    return (hi! + 0.05) / (lo! + 0.05);
  });
  expect(contrast).toBeGreaterThanOrEqual(4.5);
});

test.describe('Azure DevOps pull requests', () => {
  test.use({ viewport: { width: 1280, height: 800 } });
  const url = 'https://dev.azure.com/org/project/_git/repo/pullrequest/562';
  const azure = {
    ...view, host: 'azure', hostRepo: 'org/project/repo', url,
    threads: view.threads.map((thread, index) => ({
      ...thread, resolution: thread.resolved ? "Won't fix" : undefined,
      comments: thread.comments.map(comment => ({ ...comment, url: url + '?discussionId=' + index + '#comment-' + comment.url })),
    })),
    checks: [{ group: 'Policies', name: 'Required review', state: 'failure' }, { group: 'Build', name: 'CI', state: 'pending' }],
  };
  test('shows Azure code, resolution and checks, and hides Merge now for a read-only reference', async ({ page }) => {
    await mockPullRequests(page, { ...listed, pullRequests: [{ ...listed.pullRequests[0], host: 'azure', url }] }, { ...azure, editable: false, azureStrategy: 'noFastForward' });
    await page.goto('/#/workspaces/alpha/chat');
    await openPlace(page, 'Pull requests');
    await expect(panel(page)).toContainText('Azure DevOps #562');
    await expect(panel(page).getByRole('link', { name: 'Open #562 on Azure DevOps' })).toHaveAttribute('href', url);
    await expect(panel(page).getByRole('button', { name: /^Merge #562/ })).toHaveCount(0);
    await expect(panel(page).locator('tr[data-new-line="11"] + tr')).toContainText('Exclude generated answer timestamps.');
    await panel(page).getByRole('tab', { name: /Comments/ }).click();
    await expect(panel(page).getByText("Won't fix", { exact: true })).toBeVisible();
    await panel(page).getByRole('tab', { name: /Checks/ }).click();
    await expect(panel(page).getByRole('region', { name: 'Policies' })).toContainText('Required review');
    await expect(panel(page).getByRole('region', { name: 'Policies' }).getByLabel('Failed')).toBeVisible();
    await panel(page).getByRole('tab', { name: /Code/ }).click();
  });

  test('Merge now on an Azure PR confirms, merges, and reads the list again', async ({ page }) => {
    const posts: unknown[] = [];
    let listReads = 0;
    let merged = false;
    const azureEditable = {
      ...azure,
      editable: true,
      mergeState: 'CLEAN',
      reviewDecision: 'APPROVED',
      mergeMethod: 'squash',
      azureStrategy: 'squash',
      checks: [{ group: 'Policies', name: 'Required review', state: 'success' }],
    };
    const azureListed = { ...listed, pullRequests: [{ ...listed.pullRequests[0], host: 'azure', url }] };
    await page.route(LIST, (route) => {
      listReads += 1;
      return route.fulfill({ json: merged ? { ...azureListed, pullRequests: [{ ...azureListed.pullRequests[0], state: 'MERGED' }] } : azureListed });
    });
    await page.route('**/api/workspace/alpha/pull-requests/NexusFlow/562', (route) =>
      route.fulfill({ json: merged ? { ...azureEditable, state: 'MERGED', mergedAt: new Date().toISOString() } : azureEditable }),
    );
    await page.route('**/api/workspace/alpha/pull-requests/NexusFlow/562/merge', (route) => {
      posts.push(route.request().postDataJSON());
      merged = true;
      return route.fulfill({ json: { merged: true } });
    });

    await page.goto('/#/workspaces/alpha/pulls');
    const status = page.getByTestId('pull-request-status');
    await status.getByRole('button', { name: 'Merge #562 into main by squash' }).click();
    await expect(status).toContainText('Merge #562 into main by squash?');
    await expect(status.getByRole('button', { name: 'Yes, merge #562 into main by squash' })).toBeFocused();
    if (process.env.AZURE_PR_PICTURES) {
      await page.screenshot({ path: process.env.AZURE_PR_PICTURES + '/azure-merge-confirm-light.png' });
      await page.evaluate(() => document.documentElement.classList.add('dark'));
      await page.screenshot({ path: process.env.AZURE_PR_PICTURES + '/azure-merge-confirm-dark.png' });
      await page.evaluate(() => document.documentElement.classList.remove('dark'));
    }
    const listBefore = listReads;
    await status.getByRole('button', { name: 'Yes, merge #562 into main by squash' }).click();
    await expect(status).toHaveText('Merged now');
    expect(posts).toEqual([{ headSha: 'abc', method: 'squash', base: 'main', hostRepo: 'org/project/repo', strategy: 'squash' }]);
    await expect.poll(() => listReads).toBeGreaterThan(listBefore);
  });

  test('a refused Azure merge shows Azure’s reason', async ({ page }) => {
    const azureEditable = { ...azure, editable: true, azureStrategy: 'noFastForward' };
    const azureListed = { ...listed, pullRequests: [{ ...listed.pullRequests[0], host: 'azure', url }] };
    await mockPullRequests(page, azureListed, azureEditable);
    await page.route('**/api/workspace/alpha/pull-requests/NexusFlow/562/merge', (route) =>
      route.fulfill({ status: 502, json: { error: 'Azure DevOps did not merge #562: a branch policy rejected it.' } }),
    );

    await page.goto('/#/workspaces/alpha/pulls');
    const status = page.getByTestId('pull-request-status');
    await status.getByRole('button', { name: 'Merge #562 into main by merge commit' }).click();
    await status.getByRole('button', { name: 'Yes, merge #562 into main by merge commit' }).click();
    await expect(status.getByRole('alert')).toContainText('Azure DevOps did not merge #562: a branch policy rejected it.');
  });
  test('keeps a refused Azure merge’s reason when the next read cannot get the merge rules', async ({ page }) => {
    let refused = false;
    const ruled = { ...azure, editable: true, azureStrategy: 'noFastForward' };
    const unread = { ...azure, editable: true };
    await page.route(LIST, (route) => route.fulfill({ json: { ...listed, pullRequests: [{ ...listed.pullRequests[0], host: 'azure', url }] } }));
    await page.route('**/api/workspace/alpha/pull-requests/NexusFlow/562', (route) => route.fulfill({ json: refused ? unread : ruled }));
    await page.route('**/api/workspace/alpha/pull-requests/NexusFlow/562/merge', (route) => {
      refused = true;
      return route.fulfill({ status: 502, json: { error: 'Azure DevOps did not merge #562: a branch policy rejected it.' } });
    });
    await page.goto('/#/workspaces/alpha/pulls');
    const status = page.getByTestId('pull-request-status');
    await status.getByRole('button', { name: 'Merge #562 into main by merge commit' }).click();
    await status.getByRole('button', { name: 'Yes, merge #562 into main by merge commit' }).click();
    await expect(status.getByRole('alert')).toContainText('a branch policy rejected it.');
    await expect(status.getByRole('button', { name: /^Merge #562/ })).toHaveCount(0);
  });

  test('keeps a refused Azure merge’s reason when the pull request has conflicts by the next read', async ({ page }) => {
    let refused = false;
    const ruled = { ...azure, editable: true, azureStrategy: 'noFastForward' };
    await page.route(LIST, (route) => route.fulfill({ json: { ...listed, pullRequests: [{ ...listed.pullRequests[0], host: 'azure', url }] } }));
    await page.route('**/api/workspace/alpha/pull-requests/NexusFlow/562', (route) => route.fulfill({ json: refused ? { ...ruled, mergeable: 'CONFLICTING', mergeState: 'DIRTY' } : ruled }));
    await page.route('**/api/workspace/alpha/pull-requests/NexusFlow/562/merge', (route) => {
      refused = true;
      return route.fulfill({ status: 502, json: { error: 'Azure DevOps did not merge #562: it has conflicts.' } });
    });
    await page.goto('/#/workspaces/alpha/pulls');
    const status = page.getByTestId('pull-request-status');
    await status.getByRole('button', { name: 'Merge #562 into main by merge commit' }).click();
    await status.getByRole('button', { name: 'Yes, merge #562 into main by merge commit' }).click();
    await expect(status).toContainText('Conflicting');
    await expect(status.getByRole('alert')).toContainText('it has conflicts.');
    await expect(status.getByRole('button', { name: /^Merge #562/ })).toHaveCount(0);
  });

  test('keeps a refused Azure merge’s reason when the pull request was closed by the next read', async ({ page }) => {
    let refused = false;
    const ruled = { ...azure, editable: true, azureStrategy: 'noFastForward' };
    await page.route(LIST, (route) => route.fulfill({ json: { ...listed, pullRequests: [{ ...listed.pullRequests[0], host: 'azure', url }] } }));
    await page.route('**/api/workspace/alpha/pull-requests/NexusFlow/562', (route) => route.fulfill({ json: refused ? { ...ruled, state: 'CLOSED' } : ruled }));
    await page.route('**/api/workspace/alpha/pull-requests/NexusFlow/562/merge', (route) => {
      refused = true;
      return route.fulfill({ status: 502, json: { error: '#562 was abandoned on Azure DevOps instead of merging.' } });
    });
    await page.goto('/#/workspaces/alpha/pulls');
    const status = page.getByTestId('pull-request-status');
    await status.getByRole('button', { name: 'Merge #562 into main by merge commit' }).click();
    await status.getByRole('button', { name: 'Yes, merge #562 into main by merge commit' }).click();
    await expect(status).toContainText('Closed without merging.');
    await expect(status.getByRole('alert')).toContainText('was abandoned');
  });

  test('a merge still running shows on its own pull request only', async ({ page }) => {
    const ruled = { ...azure, editable: true, azureStrategy: 'noFastForward' };
    const first = { ...listed.pullRequests[0], host: 'azure', url };
    await page.route(LIST, (route) => route.fulfill({ json: { ...listed, pullRequests: [first, { ...first, number: 563, title: 'Another one' }] } }));
    await page.route('**/api/workspace/alpha/pull-requests/NexusFlow/562', (route) => route.fulfill({ json: ruled }));
    await page.route('**/api/workspace/alpha/pull-requests/NexusFlow/563', (route) => route.fulfill({ json: { ...ruled, number: 563, title: 'Another one' } }));
    let finish = () => {};
    const finished = new Promise<void>((resolve) => { finish = resolve; });
    await page.route('**/api/workspace/alpha/pull-requests/NexusFlow/562/merge', async (route) => {
      await finished;
      await route.fulfill({ status: 502, json: { error: 'Azure DevOps did not merge #562.' } });
    });
    await page.goto('/#/workspaces/alpha/pulls');
    const status = page.getByTestId('pull-request-status');
    const choose = page.getByRole('combobox', { name: 'Pull request' });
    // Both are read first, so changing between them keeps the same view.
    await expect(status.getByRole('button', { name: /^Merge #562/ })).toBeVisible();
    await choose.selectOption({ index: 1 });
    await expect(status.getByRole('button', { name: /^Merge #563/ })).toBeVisible();
    await choose.selectOption({ index: 0 });
    await status.getByRole('button', { name: /^Merge #562/ }).click();
    await status.getByRole('button', { name: /^Yes, merge #562/ }).click();
    await expect(status).toContainText('Merging #562');
    await choose.selectOption({ index: 1 });
    await expect(page.getByRole('article', { name: 'Pull request #563' })).toBeVisible();
    await expect(status).not.toContainText('Merging');
    await expect(status.getByRole('button', { name: /^Merge #563/ })).toHaveCount(0);
    finish();
    await expect(status.getByRole('button', { name: /^Merge #563/ })).toBeVisible();
    await expect(status.getByRole('alert')).toHaveCount(0);
  });

  test('offers no Azure Merge now when its merge rules were not read', async ({ page }) => {
    const unread = { ...azure, editable: true, mergeState: 'CLEAN' };
    await mockPullRequests(page, { ...listed, pullRequests: [{ ...listed.pullRequests[0], host: 'azure', url }] }, unread);
    await page.goto('/#/workspaces/alpha/pulls');
    const status = page.getByTestId('pull-request-status');
    await expect(status).toContainText('Policies clear');
    await expect(status.getByRole('button', { name: /^Merge #562/ })).toHaveCount(0);
  });

  test('shows Azure sign-in note', async ({ page }) => {
    await mockPullRequests(page, { pullRequests: [], pending: false, hosts: ['azure'], notes: [{ repo: 'NexusFlow', note: 'Sign in to Azure DevOps to see its pull requests: run az login, or set AZURE_DEVOPS_EXT_PAT.' }] });
    await page.goto('/#/workspaces/alpha/pulls');
    await expect(page.getByText('Sign in to Azure DevOps to see its pull requests: run az login, or set AZURE_DEVOPS_EXT_PAT.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Look on Azure DevOps again' })).toBeVisible();
  });
});
