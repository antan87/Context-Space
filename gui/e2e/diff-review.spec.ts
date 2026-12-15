import { test, expect, chooseTerminal } from './fixtures';

const feature = {
  id: 'review', branchName: 'review', description: 'Review changes', mode: 'worktree',
  repos: ['/workspaces/review/app'], originalRepos: ['/source/app'],
  assistants: [], workspacePath: '/workspaces/review', createdAt: '2026-09-20T00:00:00Z',
};
const diff = 'diff --git a/demo.ts b/demo.ts\n--- a/demo.ts\n+++ b/demo.ts\n@@ -1 +1 @@\n-export const answer = 1;\n+export const answer = 2;\n';

test.use({ workspacesData: [feature], workspacesStatusData: {
  review: { id: 'review', branchName: 'review', changedFiles: 1, dirtyRepos: 1, syncStatus: 'up-to-date', runningServices: 0 },
} });

for (const startInTerminal of [false, true]) {
test(`reviews the worktree and keeps the full Ask AI draft from ${startInTerminal ? 'a chosen terminal' : 'the default conversation'}`, async ({ page }) => {
  const json = (body: unknown) => ({ contentType: 'application/json', body: JSON.stringify(body) });
  await page.route('**/api/workspace/review/lifecycle', route => route.fulfill(json({ lifecycle: { steps: [] }, report: null })));
  await page.route('**/api/workspace/review/changes', route => route.fulfill(json({ changes: [{ repoName: 'app', repoPath: feature.repos[0], files: [{ file: 'demo.ts', type: 'modified', additions: 1, deletions: 1 }] }] })));
  await page.route('**/api/workspace/review/changes/symbols', route => route.fulfill(json({ symbols: [] })));
  await page.route('**/api/workspace/review/changes/diff?*', route => route.fulfill(json({ diff, fileContent: 'export const answer = 2;\n', originalContent: 'export const answer = 1;\n', symbols: [] })));
  await page.route('**/api/terminals/review/status', route => route.fulfill({ json: { available: true, sessions: [], targets: [] } }));
  await page.routeWebSocket('**/ws/terminal', socket => socket.close());
  let openFeed!: () => void;
  const feed = new Promise<void>(resolve => { openFeed = resolve; });
  if (!startInTerminal) await page.route('**/api/workspace/review/conversation', async route => {
    await feed;
    await route.fulfill({ contentType: 'text/event-stream', body: 'data: null\n\n' }).catch(() => undefined);
  });
  page.once('close', openFeed);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => localStorage.setItem('contextspace_chat_layout_v1', JSON.stringify({ hidden: false, percent: 50 })));
  await page.goto('/#/workspaces/review/overview');
  if (startInTerminal) await chooseTerminal(page);
  await expect(page.getByRole('heading', { level: 1, name: 'review' })).toBeVisible();
  // The one workspace header reports the changes and links to where they are reviewed.
  await page.getByRole('button', { name: 'Workspace actions' }).click();
  await expect(page.getByRole('menuitem', { name: /^Review/ })).toContainText('1 file');
  await page.getByRole('menuitem', { name: /^Review/ }).click();
  await expect(page).toHaveURL(/\/board/);
  const code = page.getByRole('region', { name: 'Review', exact: true });
  await expect(code).toBeVisible();
  const files = code.getByRole('button', { name: 'Repo files', exact: true });
  await expect(files).toBeVisible();
  const file = code.getByRole('treeitem', { name: /demo\.ts/ });
  // Beside the chat the tree may be folded with the only changed file already open; never click Repo files
  // here, which loads an unmocked tree.
  const opened = code.getByRole('button', { name: 'app demo.ts', exact: true });
  await expect(opened.or(file).first()).toBeVisible();
  if (await file.isVisible()) await file.click();
  await expect(opened).toBeVisible();
  const diffToolbar = code.getByRole('toolbar', { name: 'Diff' });
  const sideBySide = diffToolbar.getByRole('button', { name: 'Side by side' });
  // Beside the chat Review may start inline (it picks side by side only when wide); the button flips either way.
  const start = await sideBySide.getAttribute('aria-pressed');
  const other = start === 'true' ? 'false' : 'true';
  await sideBySide.click();
  await expect(sideBySide).toHaveAttribute('aria-pressed', other);
  await sideBySide.click();
  await expect(sideBySide).toHaveAttribute('aria-pressed', start!);
  // Accepting a change needs a caller that can apply it; the review does not offer it.
  await diffToolbar.getByRole('button', { name: 'More diff options' }).click();
  // Only an open menu can show that the item is absent, and only one that has opened can be closed by Escape.
  const moreOptions = page.getByRole('menu', { name: 'More diff options' });
  await expect(moreOptions).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /Accept this change/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(moreOptions).toBeHidden();
  await diffToolbar.getByRole('button', { name: 'Ask AI', exact: true }).click();
  await page.getByPlaceholder('e.g. Ensure null safety when calculating vacation debt...').fill('Use answer 3 instead.');
  await page.getByRole('button', { name: 'Send to AI', exact: true }).click();
  const conversation = page.getByRole('region', { name: 'Conversation', exact: true });
  await expect(conversation).toBeVisible();
  await expect(code).toBeHidden();
  openFeed();
  const draft = conversation.getByRole('textbox', { name: 'Draft for a new conversation' });
  await expect(draft).toHaveValue(/app\/demo\.ts[\s\S]*Use answer 3 instead\.[\s\S]*\+export const answer = 2;/);
  const references = await page.evaluate(async () => {
    // Exercise the provider's search against real Monaco text models.
    const monaco = await import('/node_modules/monaco-editor/esm/vs/editor/editor.api.js');
    const { findChangesetReferences } = await import('/src/features/changes/utils/changesetSymbolIndex.ts');
    const modified = monaco.editor.createModel('answer answerExtra answer', 'typescript', monaco.Uri.parse('file:///test/references.ts'));
    const original = monaco.editor.createModel('answer', 'typescript', monaco.Uri.parse('diff-original:///test/references.ts'));
    try {
      return findChangesetReferences([modified, original], 'answer').map((result) => result.range.startColumn);
    } finally {
      modified.dispose();
      original.dispose();
    }
  });
  expect(references).toEqual([1, 20]);
});
}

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
