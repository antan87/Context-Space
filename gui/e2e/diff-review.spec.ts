import { test, expect } from './fixtures';

const feature = {
  id: 'review', branchName: 'review', description: 'Review changes', mode: 'worktree',
  repos: ['/workspaces/review/app'], originalRepos: ['/source/app'],
  assistants: [], workspacePath: '/workspaces/review', createdAt: '2026-09-20T00:00:00Z',
};
const diff = 'diff --git a/demo.ts b/demo.ts\n--- a/demo.ts\n+++ b/demo.ts\n@@ -1 +1 @@\n-export const answer = 1;\n+export const answer = 2;\n';

test.use({ workspacesData: [feature], workspacesStatusData: {
  review: { id: 'review', branchName: 'review', changedFiles: 1, dirtyRepos: 1, syncStatus: 'up-to-date', runningServices: 0 },
} });

test('opens working-tree markdown rendered from Review and omits the action on code and deleted markdown', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript(() => {
    if (window === window.top) localStorage.setItem('contextspace_chat_layout_v1', JSON.stringify({ hidden: false, percent: 55 }));
  });
  await page.route('**/api/workspace/review/lifecycle', route => route.fulfill({ json: { lifecycle: { steps: [] }, report: null } }));
  await page.route('**/api/terminals/review/status', route => route.fulfill({ json: { available: true, sessions: [], targets: [] } }));
  await page.routeWebSocket('**/ws/terminal', socket => socket.close());
  await page.route('**/api/workspace/review/changes', route => route.fulfill({ json: { changes: [{
    repoName: 'app', repoPath: feature.repos[0], files: [
      { file: 'demo.ts', type: 'modified', additions: 1, deletions: 1 },
      { file: 'docs/guide.md', type: 'modified', additions: 1, deletions: 1 },
      { file: 'docs/removed.markdown', type: 'deleted', additions: 0, deletions: 1 },
    ],
  }] } }));
  await page.route('**/api/workspace/review/changes/symbols', route => route.fulfill({ json: { symbols: [] } }));
  await page.route('**/api/workspace/review/changes/diff?*', route => route.fulfill({ json: {
    diff, fileContent: '# The working tree guide\n\nRead the **upgrade steps**.', originalContent: '# Old guide',
  } }));
  await page.route('**/api/workspace/review/documents/preview?*', route => {
    const params = new URL(route.request().url()).searchParams;
    expect(params.get('repo')).toBe('app');
    expect(params.get('name')).toBe('docs/guide.md');
    return route.fulfill({ json: {
      name: 'docs/guide.md', kind: 'markdown', content: '# The working tree guide\n\nRead the **upgrade steps**.',
      editable: false, readOnlyReason: 'Repository files are read-only here.',
    } });
  });
  await page.goto('/#/workspaces/review/overview');
  await page.getByRole('button', { name: 'Workspace actions' }).click();
  await page.getByRole('menuitem', { name: /^Review/ }).click();
  const review = page.getByRole('region', { name: 'Review', exact: true });
  // The chat sits beside Review at this size; this check is about the rendered markdown action, so it asks for Full width first.
  await review.getByTestId('review-chat-toggle').click();
  const rendered = review.getByRole('button', { name: 'Read rendered' });
  await review.getByRole('treeitem', { name: /demo\.ts/ }).click();
  await expect(rendered).toHaveCount(0);
  await review.getByRole('treeitem', { name: /removed\.markdown/ }).click();
  await expect(rendered).toHaveCount(0);
  await review.getByRole('treeitem', { name: /guide\.md/ }).click();
  await expect(review.getByRole('toolbar', { name: 'Diff' })).toBeVisible();
  await expect(rendered).toBeVisible();
  expect(await rendered.evaluate((button) => {
    const header = button.parentElement!;
    return button.offsetHeight >= 24 && parseFloat(getComputedStyle(button).fontSize) >= 12
      && header.scrollWidth === header.clientWidth && !button.parentElement?.closest('button');
  })).toBe(true);
  await rendered.click();
  const reader = page.locator('[data-board-reader]');
  await expect(reader.getByRole('heading', { name: 'The working tree guide', level: 1 })).toBeVisible();
  await expect(reader.locator('strong')).toHaveText('upgrade steps');
  await expect(reader.getByRole('button', { name: /Edit/ })).toHaveCount(0);
  await expect(review).toBeHidden();
});
