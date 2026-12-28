import { test, expect, type Page } from './fixtures';

const feature = {
  id: 'deliver', branchName: 'deliver', description: 'Safe delivery', mode: 'in-place',
  repos: ['/source/api', '/source/web', '/source/docs'], originalRepos: ['/source/api', '/source/web', '/source/docs'],
  isolatedRepos: {
    api: { worktreePath: '/ws/deliver/api', branchName: 'feat/deliver', baseBranch: 'main', isolatedAt: '2026-09-27T00:00:00Z' },
    web: { worktreePath: '/ws/deliver/web', branchName: 'feat/deliver', baseBranch: 'main', isolatedAt: '2026-09-27T00:00:00Z' },
  },
  assistants: [], workspacePath: '/ws/deliver', createdAt: '2026-09-20T00:00:00Z',
};

const repo = (name: string, overrides: object = {}) => ({
  name, access: 'isolated', editable: true, path: `/ws/deliver/${name}`, sourcePath: `/source/${name}`,
  branch: 'feat/deliver', expectedBranch: 'feat/deliver', onExpectedBranch: true, baseBranch: 'main',
  headSha: 'abc1234def', dirty: true, changedFiles: [{ code: ' M', path: 'src/a.ts' }, { code: '??', path: 'src/b.ts' }],
  ahead: 0, behind: 0, remoteUrl: `git@github.com:o/${name}.git`, ...overrides,
});
const repositories = [
  repo('api'),
  repo('web', { changedFiles: [{ code: ' M', path: 'page.tsx' }] }),
  repo('docs', { access: 'reference', editable: false, path: '/source/docs', expectedBranch: null, branch: 'main', changedFiles: [{ code: ' M', path: 'README.md' }] }),
];
const ready = { ready: true, blockers: [], repos: [
  { name: 'api', state: 'passed-dirty', ready: true, detail: 'api passed on uncommitted changes that are still exactly what was tested.' },
  { name: 'web', state: 'passed-dirty', ready: true, detail: 'web passed on uncommitted changes that are still exactly what was tested.' },
] };
const stale = { ready: false, blockers: ['web has changes that were made after it was verified. Verify again.'], repos: [
  ready.repos[0],
  { name: 'web', state: 'stale', ready: false, detail: 'web has changes that were made after it was verified. Verify again.' },
] };

test.use({ workspacesData: [feature], workspacesStatusData: {
  deliver: { id: 'deliver', branchName: 'deliver', changedFiles: 4, dirtyRepos: 3, syncStatus: 'unknown', runningServices: 0 },
} });

async function mockWorkspace(page: Page, options: { progression?: object; lastFinish?: object | null } = {}) {
  await page.route('**/api/workspace/deliver/lifecycle', route => route.fulfill({ json: { lifecycle: { steps: [] }, report: null } }));
  await page.route('**/api/workspace/deliver/changes', route => route.fulfill({ json: { changes: [
    { repoName: 'api', repoPath: '/ws/deliver/api', files: [{ file: 'src/a.ts', type: 'modified', additions: 1, deletions: 0 }, { file: 'src/b.ts', type: 'untracked', additions: 1, deletions: 0 }] },
    { repoName: 'web', repoPath: '/ws/deliver/web', files: [{ file: 'page.tsx', type: 'modified', additions: 1, deletions: 0 }] },
  ] } }));
  await page.route('**/api/workspace/deliver/changes/symbols', route => route.fulfill({ json: { symbols: [] } }));
  await page.route('**/api/workspace/deliver/repositories', route => route.fulfill({ json: { repositories } }));
  await page.route('**/api/workspace/deliver/progression', route => route.fulfill({ json: options.progression ?? ready }));
  await page.route('**/api/workspace/deliver/finish/last', route => route.fulfill({ json: { lastFinish: options.lastFinish ?? null } }));
}

async function openCommitReview(page: Page) {
  await page.goto('/#/workspaces/deliver/changes');
  await page.getByRole('button', { name: 'Review & commit', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Review commit' });
  await expect(panel.getByTestId('commit-repo-api')).toBeVisible();
  return panel;
}

test.describe('reviewed commit', () => {
  for (const failure of [
    { name: 'HTTP 500 with an error body', fulfill: { status: 500, json: { error: 'fatal: Unable to create index.lock' } }, text: /index\.lock/ },
    { name: 'an unreadable response', fulfill: { status: 502, contentType: 'text/html', body: '<html>bad gateway</html>' }, text: /unreadable response/ },
  ]) {
    test(`keeps the message and selection after ${failure.name}`, async ({ page }) => {
      await mockWorkspace(page);
      await page.route('**/api/workspace/deliver/commit', route => route.fulfill(failure.fulfill));
      const panel = await openCommitReview(page);
      await panel.getByRole('checkbox', { name: 'Include api/src/b.ts' }).click();
      await panel.getByLabel('Commit message').fill('feat: reviewed change');
      await panel.getByRole('button', { name: 'Commit & push selected' }).click();

      await expect(panel.getByRole('alert')).toContainText(failure.text);
      await expect(panel.getByRole('alert')).toContainText('Your message and file selection are kept.');
      await expect(panel.getByLabel('Commit message')).toHaveValue('feat: reviewed change');
      await expect(panel.getByRole('checkbox', { name: 'Include api/src/b.ts' })).toHaveAttribute('aria-checked', 'false');
      await expect(panel.getByRole('checkbox', { name: 'Include api/src/a.ts' })).toHaveAttribute('aria-checked', 'true');
    });
  }

  test('keeps the draft when the connection drops', async ({ page }) => {
    await mockWorkspace(page);
    await page.route('**/api/workspace/deliver/commit', route => route.abort('connectionreset'));
    const panel = await openCommitReview(page);
    await panel.getByLabel('Commit message').fill('feat: offline');
    await panel.getByRole('button', { name: 'Commit & push selected' }).click();
    await expect(panel.getByRole('alert')).toContainText('Could not reach ContextSpace');
    await expect(panel.getByLabel('Commit message')).toHaveValue('feat: offline');
  });

  test('names every destination, sends only the reviewed files, and leaves the reference out', async ({ page }) => {
    await mockWorkspace(page);
    let body: any;
    await page.route('**/api/workspace/deliver/commit', async route => {
      body = route.request().postDataJSON();
      await route.fulfill({ json: { skipped: [], results: [
        { repoName: 'api', success: true, committed: true, pushed: true, branch: 'feat/deliver', commitHash: 'aaa1111', filesChanged: 1, message: 'ok' },
        { repoName: 'web', success: true, committed: true, pushed: true, branch: 'feat/deliver', commitHash: 'bbb2222', filesChanged: 1, message: 'ok' },
      ] } });
    });
    const panel = await openCommitReview(page);
    await expect(panel.getByTestId('commit-repo-api')).toContainText('feat/deliver → github.com/o/api');
    await expect(panel.getByTestId('commit-repo-docs')).toContainText('read-only reference');
    await expect(panel.getByRole('checkbox', { name: 'Commit changes in docs' })).toHaveCount(0);
    await panel.getByRole('checkbox', { name: 'Include api/src/b.ts' }).click();
    await expect(panel.getByTestId('commit-review-summary')).toContainText('Commit 2 files in api (feat/deliver), web (feat/deliver), then push to github.com/o/api, github.com/o/web');

    await panel.getByLabel('Commit message').fill('feat: reviewed');
    await panel.getByRole('button', { name: 'Commit & push selected' }).click();
    await expect(page.getByText('Commit results', { exact: true })).toBeVisible();
    expect(body).toEqual({ message: 'feat: reviewed', noPush: false, files: { api: ['src/a.ts'], web: ['page.tsx'] } });
    await expect(page.getByText(/aaa1111\) on feat\/deliver, pushed/)).toBeVisible();
  });

  test('a push that failed after its commit retries only the push', async ({ page }) => {
    await mockWorkspace(page);
    const commits: any[] = [];
    let pushed: any;
    await page.route('**/api/workspace/deliver/commit', async route => {
      commits.push(route.request().postDataJSON());
      await route.fulfill({ json: { skipped: [], results: [
        { repoName: 'api', success: true, committed: true, pushed: true, branch: 'feat/deliver', commitHash: 'aaa1111', filesChanged: 2, message: 'ok' },
        { repoName: 'web', success: false, committed: true, pushed: false, pushError: 'remote rejected', branch: 'feat/deliver', commitHash: 'bbb2222', filesChanged: 1, message: 'push failed' },
      ] } });
    });
    await page.route('**/api/workspace/deliver/push', async route => {
      pushed = route.request().postDataJSON();
      await route.fulfill({ json: { results: [{ name: 'web', pushed: true, branch: 'feat/deliver' }] } });
    });
    const panel = await openCommitReview(page);
    await panel.getByLabel('Commit message').fill('feat: partial');
    await panel.getByRole('button', { name: 'Commit & push selected' }).click();
    await expect(panel.getByText(/web:.*committed bbb2222 on feat\/deliver, push failed — remote rejected/)).toBeVisible();
    await expect(panel.getByLabel('Commit message')).toHaveValue('feat: partial');

    await panel.getByRole('button', { name: 'Retry push (web)' }).click();
    await expect(panel.getByText(/web:.*committed bbb2222 on feat\/deliver, pushed/)).toBeVisible();
    expect(pushed).toEqual({ repos: ['web'] });
    expect(commits).toHaveLength(1);
  });
});

test('prepare for editing previews path, branch and base before creating anything', async ({ page }) => {
  await mockWorkspace(page);
  const isolateCalls: any[] = [];
  await page.route('**/api/workspace/deliver/isolate', async route => {
    const request = route.request().postDataJSON();
    isolateCalls.push(request);
    const plan = { repoName: 'docs', sourcePath: '/source/docs', worktreePath: '/ws/deliver/docs', branchName: 'feat/deliver', baseBranch: 'main', alreadyIsolated: false, conflicts: [] };
    await route.fulfill({ json: request.dryRun ? plan : { success: true, ...plan } });
  });
  await page.goto('/#/workspaces/deliver/changes');
  await page.getByRole('button', { name: 'Show repos', exact: true }).click();
  await page.getByRole('button', { name: 'Prepare docs for editing', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Prepare docs for editing' });
  await expect(dialog.getByTestId('prepare-plan')).toContainText('/ws/deliver/docs');
  await expect(dialog.getByTestId('prepare-plan')).toContainText('feat/deliver');
  await expect(dialog.getByTestId('prepare-plan')).toContainText('/source/docs (unchanged)');
  expect(isolateCalls).toEqual([{ repo: 'docs', dryRun: true }]);

  await dialog.getByRole('button', { name: 'Prepare for editing' }).click();
  await expect(dialog).toHaveCount(0);
  expect(isolateCalls[1]).toEqual({ repo: 'docs', branchName: 'feat/deliver', baseBranch: 'main' });
  // Editable repos offer no prepare action; only the reference does.
  await expect(page.getByRole('button', { name: 'Prepare api for editing', exact: true })).toHaveCount(0);
});

/** Review is drawn, which takes a while when its code is loaded for the first time, and the frame after it, in which it takes the keyboard, is over. */
async function reviewSettled(page: Page) {
  await expect(page.locator('[data-code-window]')).toBeVisible({ timeout: 15_000 });
  await page.evaluate(() => new Promise<void>((resolve) => {
    let frames = 5;
    const next = () => { frames -= 1; if (frames) requestAnimationFrame(next); else resolve(); };
    requestAnimationFrame(next);
  }));
}
const keyboardInRepoList = (page: Page) => page.evaluate(() => Boolean(document.activeElement?.closest('[data-slot="popover-popup"]')));

test('a repo list opened while Review loads keeps the keyboard', async ({ page }) => {
  await mockWorkspace(page);
  let load = () => {};
  const held = new Promise<void>((resolve) => { load = resolve; });
  // The code of Review itself: CodeWindow.tsx from the dev server, CodeWindow-<hash>.js in a build.
  await page.route(/\/CodeWindow(\.tsx|-[\w-]+\.js)/, async route => { await held; await route.continue(); });
  await page.goto('/#/workspaces/deliver/changes');
  await page.getByRole('button', { name: 'Show repos', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Prepare docs for editing', exact: true })).toBeVisible();
  await expect(page.locator('[data-code-window]')).toHaveCount(0);

  load();
  await reviewSettled(page);
  expect(await keyboardInRepoList(page)).toBe(true);
});

test('a repo list opened in the frame Review appears in stays open', async ({ page }) => {
  await mockWorkspace(page);
  await page.addInitScript(() => {
    const observer = new MutationObserver(() => {
      if (!document.querySelector('[data-code-window]')) return;
      observer.disconnect();
      const toggle = document.querySelector<HTMLElement>('button[aria-label="Show repos"]');
      toggle?.focus();
      toggle?.click();
    });
    observer.observe(document, { childList: true, subtree: true });
  });
  await page.goto('/#/workspaces/deliver/changes');
  await reviewSettled(page);
  await expect(page.getByRole('button', { name: 'Prepare docs for editing', exact: true })).toBeVisible();
  expect(await keyboardInRepoList(page)).toBe(true);
});

test('a path collision is shown and cannot be confirmed', async ({ page }) => {
  await mockWorkspace(page);
  await page.route('**/api/workspace/deliver/isolate', route => route.fulfill({ json: {
    repoName: 'docs', sourcePath: '/source/docs', worktreePath: '/ws/deliver/docs', branchName: 'feat/deliver', baseBranch: 'main',
    alreadyIsolated: false, conflicts: ['A folder already exists at /ws/deliver/docs. Move or remove it first.'],
  } }));
  await page.goto('/#/workspaces/deliver/changes');
  await page.getByRole('button', { name: 'Show repos', exact: true }).click();
  await page.getByRole('button', { name: 'Prepare docs for editing', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Prepare docs for editing' });
  await expect(dialog.getByRole('alert')).toContainText('A folder already exists');
  await expect(dialog.getByRole('button', { name: 'Prepare for editing' })).toBeDisabled();
});

/** What a preview says about two repositories, with what Finish has to give back. */
const planned = [
  { name: 'api', committed: false, pushed: false, branch: 'feat/deliver', baseBranch: 'main', remoteUrl: 'git@github.com:o/api.git', pushUrls: ['git@github.com:o/api.git', 'https://git.example.com/copy/api.git'], headSha: 'abc1234def', reviewed: 'seen-api', changedFiles: 2, wouldCommit: true, wouldPush: true, wouldOpenPr: true },
  { name: 'web', committed: false, pushed: false, branch: 'feat/deliver', baseBranch: 'main', remoteUrl: 'git@github.com:o/web.git', headSha: 'def5678abc', reviewed: 'seen-web', changedFiles: 1, wouldCommit: true, wouldPush: true, prUrl: 'https://github.com/o/web/pull/2', baseMoved: { commits: 3, files: ['page.tsx'] } },
];

test.describe('finish', () => {
  test('stale evidence blocks finish until an explicit, reasoned override', async ({ page }) => {
    await mockWorkspace(page, { progression: stale });
    let body: any;
    await page.route('**/api/workspace/deliver/finish', async route => {
      body = route.request().postDataJSON();
      if (body.dryRun) return route.fulfill({ json: { blocked: false, dryRun: true, safeToCleanup: false, policy: stale, repos: planned } });
      await route.fulfill({ json: {
        blocked: false, dryRun: false, safeToCleanup: false, policy: stale,
        override: { at: 'now', operation: 'finish', reason: body.overrideReason, blockers: stale.blockers },
        repos: [
          { name: 'api', committed: true, commitHash: 'aaa1111', pushed: true, branch: 'feat/deliver', remoteUrl: null, compareUrl: 'https://github.com/o/api/compare/main...feat/deliver' },
          { name: 'web', committed: true, commitHash: 'bbb2222', pushed: false, branch: 'feat/deliver', remoteUrl: null, error: 'remote rejected' },
          { name: 'docs', committed: false, pushed: false, branch: 'main', remoteUrl: null, skipped: '"docs" is a read-only reference.' },
        ],
      } });
    });
    await page.goto('/#/workspaces/deliver/changes');
    await page.getByRole('button', { name: 'Finish…' }).click();
    const panel = page.getByRole('region', { name: 'Finish work' });
    await expect(panel.getByTestId('finish-evidence')).toContainText('web has changes that were made after it was verified');
    await panel.getByLabel('Commit message for remaining changes').fill('feat: deliver');
    await expect(panel.getByRole('button', { name: 'Finish', exact: true })).toBeDisabled();

    await panel.getByRole('checkbox', { name: 'Finish anyway, with a reason' }).click();
    await panel.getByLabel(/This reason is recorded/).fill('short');
    await expect(panel.getByRole('button', { name: 'Finish', exact: true })).toBeDisabled();
    await panel.getByLabel(/This reason is recorded/).fill('Hotfix approved by the owner');
    await expect(panel.getByRole('button', { name: 'Finish', exact: true })).toBeDisabled();
    await panel.getByRole('button', { name: 'Preview' }).click();
    const preview = panel.getByTestId('finish-preview');
    await expect(preview).toContainText('api at abc1234: commit 2 files on feat/deliver; push feat/deliver → github.com/o/api and git.example.com/copy/api; open a pull request into main');
    await expect(preview).toContainText('main has 3 commits that this branch does not have, and changed page.tsx too');
    await panel.getByRole('button', { name: 'Finish', exact: true }).click();

    await expect(panel.getByTestId('finish-result')).toContainText('Recorded reason: Hotfix approved by the owner');
    await expect(panel.getByTestId('finish-result')).toContainText('web: committed bbb2222, failed — remote rejected');
    await expect(panel.getByTestId('finish-result')).toContainText('Cleanup is unavailable');
    expect(body).toMatchObject({ message: 'feat: deliver', createPrs: true, overrideReason: 'Hotfix approved by the owner', dryRun: false, reviewed: { api: 'seen-api', web: 'seen-web' } });
  });

  test('a repository that changed after the preview is named, and has to be looked at again', async ({ page }) => {
    await mockWorkspace(page);
    let looks = 0;
    await page.route('**/api/workspace/deliver/finish', route => {
      if (route.request().postDataJSON().dryRun) {
        looks += 1;
        return route.fulfill({ json: { blocked: false, dryRun: true, safeToCleanup: false, policy: ready, repos: planned } });
      }
      return route.fulfill(looks === 1
        ? { status: 409, json: { blocked: true, changedSince: ['web'], dryRun: false, safeToCleanup: false, policy: ready, repos: [] } }
        : { json: { blocked: false, dryRun: false, safeToCleanup: false, policy: ready, repos: [
          { name: 'api', committed: true, commitHash: 'aaa1111', pushed: true, branch: 'feat/deliver', remoteUrl: null, prUrl: 'https://github.com/o/api/pull/1' },
          { name: 'web', committed: true, commitHash: 'bbb2222', pushed: true, branch: 'feat/deliver', remoteUrl: null, prError: 'GitHub is down' },
        ] } });
    });
    await page.goto('/#/workspaces/deliver/changes');
    await page.getByRole('button', { name: 'Finish…' }).click();
    const panel = page.getByRole('region', { name: 'Finish work' });
    const finish = panel.getByRole('button', { name: 'Finish', exact: true });
    await panel.getByLabel('Commit message for remaining changes').fill('feat: deliver');
    await panel.getByRole('button', { name: 'Preview' }).click();
    await finish.click();
    await expect(panel.getByRole('alert')).toContainText('web changed after you looked, so nothing was committed or pushed anywhere.');
    await expect(finish).toBeDisabled();
    await expect(panel.getByLabel('Commit message for remaining changes')).toHaveValue('feat: deliver');

    await panel.getByRole('button', { name: 'Preview' }).click();
    // Without pull requests Finish would do something else than was shown.
    await panel.getByRole('checkbox', { name: 'Create pull requests' }).click();
    await expect(finish).toBeDisabled();
    await panel.getByRole('checkbox', { name: 'Create pull requests' }).click();
    await finish.click();
    await expect(panel.getByTestId('finish-result')).toContainText('web: committed bbb2222, pushed, no pull request — GitHub is down');
    await expect(panel.getByTestId('finish-result')).toContainText('Finish again to retry the pull request.');
  });

  test('a preview from before there was a commit message has to be made again', async ({ page }) => {
    await mockWorkspace(page);
    let changesKnown = () => {};
    const waiting = new Promise<void>((resolve) => { changesKnown = resolve; });
    await page.route('**/api/workspace/deliver/repositories', async route => {
      await waiting;
      await route.fulfill({ json: { repositories } });
    });
    await page.route('**/api/workspace/deliver/finish', route => route.fulfill({ json: {
      blocked: false, dryRun: true, safeToCleanup: false, policy: ready, repos: [
        { ...planned[0], wouldCommit: false, wouldPush: false, wouldOpenPr: false, baseUnread: true, error: 'uncommitted changes and no commit message provided' },
        { ...planned[1], prUrl: undefined, prError: 'HTTP 502', baseMoved: { commits: 1 } },
      ],
    } }));
    await page.goto('/#/workspaces/deliver/changes');
    await page.getByRole('button', { name: 'Finish…' }).click();
    const panel = page.getByRole('region', { name: 'Finish work' });
    const finish = panel.getByRole('button', { name: 'Finish', exact: true });
    await panel.getByRole('button', { name: 'Preview' }).click();
    const preview = panel.getByTestId('finish-preview');
    await expect(preview).toContainText('The remote gave no answer about main, so it may have newer commits');
    await expect(preview).toContainText('cannot tell whether there is a pull request — HTTP 502');
    await expect(preview).toContainText('main has 1 commit that this branch does not have. Whether they change the same files cannot be told here');

    changesKnown();
    await panel.getByLabel('Commit message for remaining changes').fill('feat: deliver');
    await expect(preview).toHaveCount(0);
    await expect(finish).toBeDisabled();
    await panel.getByRole('button', { name: 'Preview' }).click();
    await expect(finish).toBeEnabled();
    // Other words for the same commit are the same work.
    await panel.getByLabel('Commit message for remaining changes').fill('feat: deliver it');
    await expect(finish).toBeEnabled();
  });

  test('after a restart the partial finish is shown and resumed', async ({ page }) => {
    await mockWorkspace(page, { lastFinish: {
      startedAt: '2026-09-27T10:00:00Z', completedAt: '2026-09-27T10:01:00Z', status: 'partial', safeToCleanup: false,
      repos: [
        { name: 'api', committed: true, commitHash: 'aaa1111', pushed: true },
        { name: 'web', committed: true, commitHash: 'bbb2222', pushed: false, error: 'remote rejected' },
      ],
    } });
    await page.route('**/api/workspace/deliver/finish', route => route.fulfill({ json: {
      blocked: false, dryRun: true, safeToCleanup: false, policy: ready,
      repos: [{ name: 'web', committed: false, pushed: false, branch: 'feat/deliver', remoteUrl: 'git@github.com:o/web.git', wouldCommit: false, wouldPush: true }],
    } }));
    await page.goto('/#/workspaces/deliver/changes');
    await page.getByRole('button', { name: 'Finish…' }).click();
    const panel = page.getByRole('region', { name: 'Finish work' });
    await expect(panel.getByTestId('finish-resume')).toContainText('web: committed bbb2222, failed — remote rejected');
    await expect(panel.getByRole('button', { name: 'Resume finish' })).toBeVisible();
    await panel.getByLabel('Commit message for remaining changes').fill('feat: deliver');
    await panel.getByRole('button', { name: 'Preview' }).click();
    await expect(panel.getByTestId('finish-preview')).toContainText('web: push feat/deliver → github.com/o/web');
  });
});
