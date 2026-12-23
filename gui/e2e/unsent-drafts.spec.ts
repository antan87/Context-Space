import { test, expect, type Page } from './fixtures';
import { checkpoint, planFile, step } from './planData';

const file = 'src/calc.ts';
const workspaces = ['reports', 'billing'].map((id) => ({
  id, branchName: id, name: id === 'reports' ? 'Reports export' : 'Billing totals',
  mode: 'worktree', repos: ['/example/shared/app'], assistants: [],
  workspacePath: `/example/workspaces/${id}`, createdAt: '2026-10-01T00:00:00Z',
}));
test.use({
  viewport: { width: 1100, height: 700 },
  sidebarDocked: false,
  workspacesData: [workspaces, { option: true }],
  workspacesStatusData: Object.fromEntries(workspaces.map(({ id }) => [id, {
    id, branchName: id, changedFiles: 1, dirtyRepos: 1, syncStatus: 'up-to-date', runningServices: 0,
  }])),
});

const chatText = 'Could you check how the export handles an empty report?';
const noteText = 'Keep the fallback total at zero for an empty report.';
const otherNote = 'Billing rounds each invoice separately.';
const review = (page: Page) => page.getByRole('region', { name: 'Review', exact: true });
const chat = (page: Page) => page.getByRole('region', { name: 'Conversation', exact: true })
  .getByRole('textbox', { name: 'Message', exact: true });
const note = (page: Page) => page.getByRole('textbox', { name: 'Say what this part should do' });

async function openReview(page: Page) {
  await page.getByRole('button', { name: 'Review, 1 file changed' }).click();
  await expect(review(page).locator('[data-open-file="src/calc.ts"][data-visible="true"]')).toBeVisible();
  await expect(review(page).getByRole('button', { name: 'Ask AI', exact: true })).toBeVisible();
}

async function goToBoard(page: Page, workspace: string) {
  await page.evaluate((id) => { location.hash = `#/workspaces/${id}/board`; }, workspace);
  await expect(page).toHaveURL(new RegExp(`#/workspaces/${workspace}/board$`));
  await expect(page.getByRole('button', { name: 'Review, 1 file changed' })).toBeVisible();
}

async function switchWorkspace(page: Page, workspace: { id: string; name: string }, inputMethod: 'keyboard' | 'mouse') {
  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog', { name: 'Jump to a workspace or page' });
  const input = dialog.getByRole('combobox');
  await input.fill(workspace.name);
  const target = dialog.getByRole('option').filter({ hasText: workspace.name });
  await expect(target).toHaveCount(1);
  if (inputMethod === 'keyboard') await input.press('Enter');
  else await target.click();
  await expect(page).toHaveURL(new RegExp(`#/workspaces/${workspace.id}/board$`));
}

async function mockDraftWorkspace(page: Page, state: { changed?: boolean; waitForConversation?: Promise<void> } = {}) {
  await page.routeWebSocket('**/ws/terminal', (socket) => socket.close());
  await page.addInitScript(() => {
    localStorage.setItem('contextspace_chat_layout_v1', JSON.stringify({ hidden: false, percent: 45 }));
  });
  await page.route('**/api/workspace/*/plan', (route) => route.fulfill({
    json: planFile({ title: 'Reports export', checkpoints: [
      checkpoint('Export CSV', { steps: [step('Handle empty reports', true)] }),
    ] }),
  }));
  await page.route('**/api/workspace/*/changes', (route) => route.fulfill({
    json: { changes: [{
      repoName: 'app', repoPath: '/example/shared/app',
      files: [{ file, type: 'modified', additions: 1, deletions: 1 }],
    }] },
  }));
  await page.route('**/api/workspace/*/changes/symbols', (route) => route.fulfill({ json: { symbols: [] } }));
  await page.route('**/api/workspace/*/changes/diff?*', (route) => {
    const isNew = state.changed && new URL(route.request().url()).pathname.includes('/reports/');
    const start = isNew ? 12 : 8;
    const original = 'const rows = records.length;\nexport const total = 1;\nexport { rows };';
    const modified = original.replace('total = 1', `total = ${isNew ? 3 : 2}`);
    const pad = '\n'.repeat(start - 1);
    return route.fulfill({ json: {
      diff: `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -${start},3 +${start},3 @@\n const rows = records.length;\n-export const total = 1;\n+export const total = ${isNew ? 3 : 2};\n export { rows };\n`,
      fileContent: pad + modified,
      originalContent: pad + original,
    } });
  });
  await page.route('**/api/workspace/*/conversation', async (route) => {
    if (state.waitForConversation) await state.waitForConversation;
    const id = new URL(route.request().url()).pathname.split('/')[3];
    return route.fulfill({ contentType: 'text/event-stream', body: `data: ${JSON.stringify({
      id: `conversation-${id}`, agent: 'claude', agentName: 'Claude', status: 'ready',
      entries: [], commands: null, model: null, memoryTokens: null,
    })}\n\n` });
  });
  await page.route('**/api/**', (route) => {
    if (route.request().method() === 'GET') return route.fallback();
    if (new URL(route.request().url()).pathname === '/api/terminals/bootstrap') return route.fallback();
    return route.fulfill({ status: 405, json: { error: 'Writes are disabled in this fixture' } });
  });

}

test('unsent chat and line note return after switching work and reloading, with explicit recovery on a changed diff', async ({ page }) => {
  const state = { changed: false };
  await mockDraftWorkspace(page, state);
  await page.goto('/#/workspaces/reports/chat');
  await chat(page).fill(chatText);
  await goToBoard(page, 'reports');
  await openReview(page);
  await review(page).getByRole('button', { name: 'Ask AI', exact: true }).click();
  await note(page).fill(noteText);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();

  await switchWorkspace(page, workspaces[1]!, 'keyboard');
  await openReview(page);
  await review(page).getByRole('button', { name: 'Ask AI', exact: true }).click();
  await expect(note(page)).toHaveValue('');
  await note(page).fill(otherNote);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.evaluate(() => { location.hash = '#/workspaces/billing/chat'; });
  await expect(chat(page)).toHaveValue('');

  await switchWorkspace(page, workspaces[0]!, 'mouse');
  await openReview(page);
  await review(page).getByRole('button', { name: 'Resume', exact: true }).click();
  await expect(note(page)).toHaveValue(noteText);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.evaluate(() => { location.hash = '#/workspaces/reports/chat'; });
  await expect(chat(page)).toHaveValue(chatText);
  await page.reload();
  await expect(chat(page)).toHaveValue(chatText);

  await goToBoard(page, 'reports');
  await openReview(page);
  await review(page).getByRole('button', { name: 'Resume', exact: true }).click();
  await expect(note(page)).toHaveValue(noteText);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();

  state.changed = true;
  await page.reload();
  await openReview(page);
  await expect(review(page).getByText('Your unsent note on src/calc.ts lines 8–10 (written on an older version)')).toBeVisible();
  await expect(review(page).getByRole('button', { name: 'Discard', exact: true })).toBeVisible();
  await expect(review(page).getByRole('button', { name: 'Resume', exact: true })).toHaveCount(0);
  await review(page).getByRole('button', { name: 'Ask AI', exact: true }).click();
  await expect(note(page)).toHaveValue('');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await review(page).getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(note(page)).toHaveValue(noteText);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(review(page).getByText('Your unsent note on src/calc.ts lines 12–14', { exact: true })).toBeVisible();
});

test('Send to AI keeps the line note if reloaded before the first conversation snapshot', async ({ page }) => {
  let release!: () => void;
  const waitForConversation = new Promise<void>((resolve) => { release = resolve; });
  await mockDraftWorkspace(page, { waitForConversation });
  try {
    await page.goto('/#/workspaces/reports/board');
    await openReview(page);
    await review(page).getByRole('button', { name: 'Ask AI', exact: true }).click();
    await note(page).fill(noteText);
    await page.getByRole('button', { name: 'Send to AI', exact: true }).click();
    await expect(note(page)).toHaveCount(0);
    await page.reload();
    await goToBoard(page, 'reports');
    await openReview(page);
    await review(page).getByRole('button', { name: 'Resume', exact: true }).click({ timeout: 5000 });
    await expect(note(page)).toHaveValue(noteText);
    await page.getByRole('button', { name: 'Send to AI', exact: true }).click();
    release();
    await expect(chat(page)).toHaveValue(new RegExp(noteText));
    await goToBoard(page, 'reports');
    await openReview(page);
    await expect(review(page).getByRole('button', { name: 'Resume', exact: true })).toHaveCount(0);
  } finally {
    release();
  }
});

test('older text stays readable when a newer draft occupies the only hunk', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const state = { changed: false };
  await mockDraftWorkspace(page, state);
  await page.goto('/#/workspaces/reports/board');
  await openReview(page);
  await review(page).getByRole('button', { name: 'Ask AI', exact: true }).click();
  await note(page).fill(noteText);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  state.changed = true;
  await page.reload();
  await openReview(page);
  await review(page).getByRole('button', { name: 'Ask AI', exact: true }).click();
  await note(page).fill('Check the new total with a second record.');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(review(page).getByRole('button', { name: 'Restore', exact: true })).toBeDisabled();
  await review(page).getByRole('button', { name: 'Show', exact: true }).click({ timeout: 5000 });
  await expect(review(page).getByText(noteText, { exact: true })).toBeVisible();
  await review(page).getByRole('button', { name: 'Copy', exact: true }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(noteText);
  await review(page).getByRole('button', { name: 'Resume', exact: true }).click();
  await expect(note(page)).toHaveValue('Check the new total with a second record.');
  await note(page).press('Escape');
  await expect(review(page).getByRole('button', { name: 'Resume', exact: true })).toBeFocused();
});

test('a recreated workspace starts empty and offers path-only drafts for explicit recovery', async ({ page }) => {
  await mockDraftWorkspace(page);
  await page.goto('/#/workspaces/reports/chat');
  await chat(page).fill(chatText);
  await goToBoard(page, 'reports');
  await openReview(page);
  await review(page).getByRole('button', { name: 'Ask AI', exact: true }).click();
  await note(page).fill(noteText);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.evaluate(({ workspacePath, createdAt }) => {
    const prefix = 'contextspace:line-note-drafts:';
    const currentNotes = sessionStorage.getItem(prefix + JSON.stringify([workspacePath, createdAt]));
    if (!currentNotes) throw new Error('No current note draft available');
    const notes = JSON.parse(currentNotes);
    for (const draft of Object.values(notes) as Array<{ text: string }>) draft.text = 'Recovered path-only note.';
    sessionStorage.setItem(prefix + workspacePath, JSON.stringify(notes));
    sessionStorage.setItem('contextspace:conversation-drafts:' + workspacePath, JSON.stringify({
      'conversation-reports': { text: 'Recovered path-only message.', recipient: 'Claude' },
    }));
  }, workspaces[0]!);

  await page.route('**/api/workspaces', (route) => route.fulfill({
    json: [{ ...workspaces[0]!, createdAt: '2026-10-02T00:00:00Z' }, workspaces[1]],
  }));
  await page.goto('/#/workspaces/reports/chat');
  await page.reload();
  await expect(chat(page)).toHaveValue('');
  await page.getByText('Unsent draft for Claude (earlier workspace)').click();
  await expect(page.getByText('Recovered path-only message.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Use in this conversation' }).click();
  await expect(chat(page)).toHaveValue('Recovered path-only message.');

  await goToBoard(page, 'reports');
  await openReview(page);
  await expect(review(page).getByRole('button', { name: 'Resume', exact: true })).toHaveCount(0);
  await review(page).getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(note(page)).toHaveValue('Recovered path-only note.');
});

async function interruptDraftReads(page: Page, kind: 'conversation' | 'line-note') {
  await page.addInitScript((draftKind) => {
    const getItem = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key) {
      if (this === sessionStorage && key.startsWith(`contextspace:${draftKind}-drafts:`) &&
        localStorage.getItem('test-block-draft-reads')) throw new Error('Temporary draft read failure');
      return getItem.call(this, key);
    };
  }, kind);
  await page.evaluate(() => localStorage.setItem('test-block-draft-reads', '1'));
  await page.reload();
}

const resumeDraftReads = (page: Page) => page.evaluate(() => localStorage.removeItem('test-block-draft-reads'));

test('a chat edit during a failed read keeps the earlier message available for recovery', async ({ page }) => {
  await mockDraftWorkspace(page);
  await page.goto('/#/workspaces/reports/chat');
  await chat(page).fill(chatText);
  await interruptDraftReads(page, 'conversation');
  await expect(chat(page)).toHaveValue('');

  const edit = 'Check the latest export too.';
  await chat(page).fill(edit);
  await expect(page.getByText('The app could not save this draft for restart.')).toBeVisible();
  await resumeDraftReads(page);
  const conversation = page.getByRole('region', { name: 'Conversation', exact: true });
  await expect(conversation.getByText('Your earlier unsent message')).toBeVisible();
  await expect(chat(page)).toHaveValue(edit);
  await page.reload();
  await expect(chat(page)).toHaveValue(edit);
  const restore = conversation.getByRole('button', { name: 'Restore', exact: true });
  await expect(restore).toBeDisabled();
  await conversation.getByRole('button', { name: 'Show', exact: true }).click();
  await expect(conversation.getByText(chatText, { exact: true })).toBeVisible();
  await chat(page).fill('');
  await restore.click();
  await expect(chat(page)).toHaveValue(chatText);
  await expect(conversation.getByText('Your earlier unsent message')).toHaveCount(0);
});

test('a same-hunk edit during a failed read keeps the earlier note available for recovery', async ({ page }) => {
  await mockDraftWorkspace(page);
  await page.goto('/#/workspaces/reports/board');
  await openReview(page);
  const ask = review(page).getByRole('button', { name: 'Ask AI', exact: true });
  await ask.click();
  await note(page).fill(noteText);
  await note(page).press('Escape');
  await interruptDraftReads(page, 'line-note');
  await openReview(page);
  await ask.click();
  await expect(note(page)).toHaveValue('');

  const edit = 'Check the new total with a second record.';
  await note(page).fill(edit);
  const dialog = page.getByRole('dialog', { name: 'Ask AI about this change' });
  await expect(dialog.getByText('The draft change could not be saved for restart.')).toBeVisible();
  await resumeDraftReads(page);
  await expect(dialog.getByText('Your earlier unsent note on src/calc.ts lines 8–10')).toBeVisible();
  await expect(note(page)).toHaveValue(edit);
  await dialog.getByRole('button', { name: 'Show', exact: true }).click();
  await expect(dialog.getByText(noteText, { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(dialog.getByText(noteText, { exact: true })).toHaveCount(0);
  await expect(note(page)).toHaveValue(edit);
});

test('Review pressed while another workspace is still loading opens for that workspace, and Back closes it', async ({ page }) => {
  await mockDraftWorkspace(page);
  await page.goto('/#/workspaces/billing/board');
  await expect(page.getByRole('heading', { name: 'Billing totals', level: 1 })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Review, 1 file changed' })).toBeVisible();
  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog', { name: 'Jump to a workspace or page' });
  await dialog.getByRole('combobox').fill('Reports export');
  const target = dialog.getByRole('option').filter({ hasText: 'Reports export' });
  await expect(target).toHaveCount(1);
  // Both presses in one task: the address is already the new workspace's, the Board on screen still the old one's.
  const pressed = await target.evaluate((option: HTMLElement) => {
    option.click();
    const before = { address: location.hash, title: document.querySelector('h1')?.textContent };
    document.querySelector<HTMLElement>('[data-testid="board-code-button"]')!.click();
    return before;
  });
  expect(pressed).toEqual({ address: '#/workspaces/reports/board', title: 'Billing totals' });

  await expect(page.getByRole('heading', { name: 'Reports export', level: 1 })).toBeVisible();
  await expect(review(page).locator('[data-open-file="src/calc.ts"][data-visible="true"]')).toBeVisible();
  expect(await page.evaluate(() => history.state?.usr?.__review?.workspace)).toBe('reports');
  await page.goBack();
  await expect(review(page)).toBeHidden();
  await expect(page).toHaveURL(/#\/workspaces\/reports\/board$/);
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Billing totals', level: 1 })).toBeVisible();
  await expect(review(page)).toBeHidden();
});
