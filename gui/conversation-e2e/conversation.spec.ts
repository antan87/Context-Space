import { test, expect, type Page } from '@playwright/test';
import { boardFile, checkpoint, planFile, step, whatsNew } from '../e2e/planData';

const route = '/api/workspace/demo/conversation';

async function installMocks(page: Page) {
  await page.route('**/api/**', (request) => {
    const { pathname } = new URL(request.request().url());
    if (request.request().method() === 'GET') return request.fallback();
    // Only the fake agent's conversations can receive a write.
    return pathname === route
      || pathname === '/api/workspace/beta/conversation'
      || pathname === '/api/workspace/gamma/conversation'
      || pathname === '/api/terminals/bootstrap'
      ? request.fallback() : request.fulfill({ status: 403 });
  });
  await page.routeWebSocket('**/ws/terminal', () => {});
  await page.route('**/api/workspace/*/board**', (request) => request.fulfill({
    json: boardFile({ cards: [] }),
  }));
  await page.route('**/api/workspace/*/plan', (request) => request.fulfill({
    json: planFile({ title: 'Keep conversation drafts', checkpoints: [checkpoint('Drafts', { steps: [step('Store the draft', true)] })] }),
  }));
  await page.route('**/api/workspace/*/news**', (request) => request.fulfill({ json: whatsNew({ empty: true }) }));
  await page.route('**/api/workspace/*/repositories', (request) => request.fulfill({ json: { repositories: [{
    name: 'desktop-app', path: '/tmp/desktop-app', sourcePath: '/tmp/desktop-app', access: 'worktree', editable: true,
    branch: 'keep-draft', baseBranch: 'main', changedFiles: [], dirty: true, onExpectedBranch: true,
  }, {
    name: 'read-only-lib', path: '/tmp/lib', sourcePath: '/tmp/lib', access: 'reference', editable: false,
    branch: 'refs/heads/main', baseBranch: 'main', changedFiles: [], dirty: false,
  }] } }));
  await page.route('**/api/workspace/*/changes**', (request) => request.fulfill({ json: { changes: [{
    repoName: 'desktop-app', repoPath: '/tmp/desktop-app', files: [],
  }] } }));
  await page.route('**/api/terminals/*/status', (request) => request.fulfill({ json: { available: true, sessions: [], targets: [] } }));
  await page.addInitScript(() => {
    localStorage.setItem('ctxspace_sidebar_docked_v1', 'false');
    localStorage.setItem('contextspace_chat_layout_v1', JSON.stringify({ hidden: false, percent: 50 }));
  });
}

test.beforeEach(async ({ page }) => installMocks(page));
const conversationFor = (page: Page) => page.getByRole('region', { name: 'Conversation', exact: true });
const modelFor = (page: Page) => conversationFor(page).getByRole('combobox', { name: 'Model' });
const messageFor = (page: Page) => conversationFor(page).getByRole('textbox', { name: 'Message', exact: true });
const optionsFor = (page: Page) => conversationFor(page).getByRole('button', { name: 'Conversation options' });

async function showAgentPicker(page: Page) {
  await optionsFor(page).click();
  await page.getByRole('menuitem', { name: 'New conversation' }).click();
}

async function startClaude(page: Page) {
  await page.goto('/#/workspaces/demo/chat');
  const conversation = conversationFor(page);
  const picker = conversation.getByRole('button', { name: 'Start Claude conversation' });
  const newConversation = conversation.getByRole('button', { name: 'New conversation', exact: true });
  await expect(picker.or(modelFor(page)).or(newConversation)).toBeVisible();
  if (await newConversation.isVisible()) await newConversation.click();
  else if (await modelFor(page).isVisible()) await showAgentPicker(page);
  await picker.click();
  await expect(modelFor(page)).toHaveText('Opus 5.5');
}

test('Claude and Codex stream, change model, stop, and restore the app conversation', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 700 });
  await page.goto('/#/workspaces/demo/board');
  await page.getByRole('button', { name: 'Review', exact: true }).click();
  const review = page.getByRole('region', { name: 'Review', exact: true });
  const conversation = page.getByRole('region', { name: 'Conversation', exact: true });
  await expect(review).toBeVisible();
  await expect(conversation).toBeVisible();
  await expect(conversation.getByTestId('conversation-location')).toHaveText(/desktop-app · keep-draft · worktree.*read-only-lib · main · read-only checkout/);
  await expect(page.locator('.xterm')).toHaveCount(0);

  await conversation.getByRole('button', { name: 'Start Claude conversation' }).click();
  const model = conversation.getByRole('combobox', { name: 'Model' });
  await expect(model).toHaveText('Opus 5.5');
  await expect(conversation.getByRole('heading', { level: 2 })).toHaveText('New conversation');
  await expect(conversation.locator('header').getByText('Claude', { exact: true })).toBeVisible();
  // The agent shows by its icon beside its name, in the header and on its replies
  const agentIcon = conversation.getByTestId('conversation-agent').locator('svg');
  await expect(agentIcon).toHaveCount(1);
  await expect(agentIcon).toHaveAttribute('aria-hidden', 'true');
  const claudeIcon = await agentIcon.innerHTML();
  await expect(conversation.getByText('Memory · Unknown')).toBeVisible();
  await model.click();
  await page.getByRole('option', { name: 'Sonnet 5.5' }).click();
  await expect(model).toHaveText('Sonnet 5.5');

  await conversation.getByRole('button', { name: 'Skills' }).click();
  const workspaceSkills = page.getByRole('region', { name: 'Workspace skills' });
  await expect(workspaceSkills.getByText('/grill-me', { exact: true })).toHaveCount(1);
  await expect(workspaceSkills.getByText('Name clash')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Agent commands' }).getByText('/grill-me', { exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Plugins' }).getByText('/tools:format')).toBeVisible();
  await page.keyboard.press('Escape');

  const message = conversation.getByRole('textbox', { name: 'Message' });
  await message.fill('Wait here');
  await conversation.getByRole('button', { name: 'Send' }).click();
  await expect(conversation.getByText('I found where the draft is saved.')).toBeVisible();
  await expect(conversation.getByText('Read the draft store')).toBeVisible();
  const claudeReply = conversation.getByRole('article', { name: 'Claude' }).first();
  expect(await claudeReply.locator('p').first().locator('svg').innerHTML()).toBe(claudeIcon);
  await expect(conversation.getByRole('article', { name: 'You' }).first().locator('svg')).toHaveCount(0);
  await expect(conversation.getByText('Running', { exact: true })).toBeVisible();
  await expect(conversation.getByText(/Memory · 1[,.]?432 tokens/)).toBeVisible();
  await conversation.getByRole('button', { name: 'Stop' }).click();
  await expect(conversation.getByText('Stopped', { exact: true })).toBeVisible();
  await expect(conversation.getByRole('button', { name: 'Stop' })).toHaveCount(0);

  await message.fill('Keep the draft');
  await conversation.getByRole('button', { name: 'Send' }).click();
  await expect(conversation.getByText('The draft stays with the conversation. I used the selected model.')).toBeVisible();
  await page.reload();
  await expect(conversation.getByText('Keep the draft', { exact: true }).last()).toBeVisible();
  await expect(conversation.getByRole('combobox', { name: 'Model' })).toHaveText('Sonnet 5.5');

  await page.setViewportSize({ width: 960, height: 700 });
  await page.getByRole('button', { name: /Review/ }).first().click();
  await expect(review).toBeVisible();
  await expect(conversation).toBeHidden();
  await page.getByTestId('review-chat-toggle').click();
  await expect(conversation).toBeVisible();
  await conversation.getByRole('button', { name: 'Conversation options' }).click();
  await page.getByRole('menuitem', { name: 'New conversation' }).click();
  await conversation.getByRole('button', { name: 'Start Codex conversation' }).click();
  await expect(model).toHaveText('GPT-6.2 Sol');
  await model.click();
  await page.getByRole('option', { name: 'GPT-6.2 Swift' }).click();
  await expect(model).toHaveText('GPT-6.2 Swift');
  await message.fill('Follow up with Codex');
  await conversation.getByRole('button', { name: 'Send' }).click();
  await expect(conversation.getByText('The draft stays with the conversation. I used the selected model.')).toBeVisible();
  // Codex has its own icon, not Claude's
  const codexIcon = await conversation.getByTestId('conversation-agent').locator('svg').innerHTML();
  expect(codexIcon).not.toBe(claudeIcon);
  expect(await conversation.getByRole('article', { name: 'Codex' }).first().locator('p').first().locator('svg').innerHTML()).toBe(codexIcon);
  await expect(page.locator('.xterm')).toHaveCount(0);
  await conversation.getByRole('button', { name: 'Conversation options' }).click();
  await page.getByRole('menuitem', { name: 'Open terminal' }).click();
  const terminal = page.getByRole('region', { name: 'CLI Chat' });
  await expect(terminal).toBeVisible();
  await terminal.getByRole('button', { name: 'Conversation', exact: true }).click();
  await expect(conversation.getByRole('article', { name: 'Codex' }).first()).toBeVisible();
});

test('ignores a legacy CLI selection and shows an unsent draft after reload', async ({ page }) => {
  await page.addInitScript(() => {
    const key = 'contextspace_floating_chat_state_v1';
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ modes: { demo: 'cli' } }));
  });
  await page.goto('/#/workspaces/demo/chat');
  const conversation = page.getByRole('region', { name: 'Conversation', exact: true });
  await expect(conversation).toBeVisible();
  await startClaude(page);
  const draft = messageFor(page);
  await draft.fill('Still typing');
  await page.reload();
  await expect(draft).toHaveValue('Still typing');
  await page.evaluate(() => { location.hash = '#/workspaces/beta/chat'; });
  await expect(page.locator('[data-workspace-pane="beta"]')).toBeVisible();
  await page.evaluate(() => { location.hash = '#/workspaces/gamma/chat'; });
  await expect(page.locator('[data-workspace-pane="gamma"]')).toBeVisible();
  await expect(page.locator('[data-workspace-pane="demo"]')).toHaveCount(0);
  await page.evaluate(() => { location.hash = '#/workspaces/demo/chat'; });
  await expect(draft).toHaveValue('Still typing');
  await optionsFor(page).click();
  await page.getByRole('menuitem', { name: 'Open terminal' }).click();
  await expect(page.getByRole('region', { name: 'CLI Chat', exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('region', { name: 'CLI Chat', exact: true })).toBeVisible();
});

test('a stale picker closes and drafts require explicit recovery for the new agent', async ({ page, context }) => {
  await startClaude(page);
  await messageFor(page).fill('For Claude only');
  await showAgentPicker(page);
  await expect(conversationFor(page).getByRole('button', { name: 'Start Codex conversation' })).toBeVisible();

  const other = await context.newPage();
  await installMocks(other);
  await other.goto('/#/workspaces/demo/chat');
  await expect(modelFor(other)).toHaveText('Opus 5.5');
  await showAgentPicker(other);
  await conversationFor(other).getByRole('button', { name: 'Start Codex conversation' }).click();
  await expect(modelFor(page)).toHaveText('GPT-6.2 Sol');
  await expect(messageFor(page)).toHaveValue('');
  await expect(conversationFor(page).getByRole('button', { name: 'Send' })).toBeDisabled();
  await expect(conversationFor(page).getByRole('button', { name: 'Start Claude conversation' })).toHaveCount(0);
  await page.getByText('Unsent draft for Claude').click();
  await expect(page.getByText('For Claude only', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Use in this conversation' }).click();
  await expect(messageFor(page)).toHaveValue('For Claude only');
  await showAgentPicker(page);
  await conversationFor(page).getByRole('button', { name: 'Start Claude conversation' }).click();
  await expect(modelFor(page)).toHaveText('Opus 5.5');
  await expect(messageFor(page)).toHaveValue('');
  await expect(conversationFor(page).getByText('Unsent draft for Codex')).toBeVisible();
  await other.close();
});

test('Escape dismisses each conversation popup and keeps Review usable', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 700 });
  await startClaude(page);
  await page.goto('/#/workspaces/demo/board');
  await page.getByRole('button', { name: 'Review', exact: true }).click();
  const review = page.getByRole('region', { name: 'Review', exact: true });
  const popups = [
    { trigger: modelFor(page), body: page.getByRole('listbox') },
    { trigger: conversationFor(page).getByRole('button', { name: 'Skills' }), body: page.getByRole('region', { name: 'Workspace skills' }) },
    { trigger: optionsFor(page), body: page.getByRole('menuitem', { name: 'Open terminal' }) },
  ];
  for (const { trigger, body } of popups) {
    for (const settled of [false, true]) {
      await trigger.click();
      if (settled) await expect(body).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(body).toBeHidden();
      await expect(review).toBeVisible();
      await trigger.click({ trial: true });
    }
  }
});

test('a crashed agent leaves one ended notice, stopped activity and a direct restart', async ({ page }) => {
  await startClaude(page);
  await messageFor(page).fill('End the conversation');
  const conversation = conversationFor(page);
  await conversation.getByRole('button', { name: 'Send' }).click();
  await expect(conversation.getByText('Stopped', { exact: true })).toBeVisible();
  await expect(conversation.getByText('This conversation ended.', { exact: true })).toHaveCount(1);
  await conversation.getByRole('button', { name: 'New conversation', exact: true }).click();
  await expect(conversation.getByRole('button', { name: 'Start Codex conversation' })).toBeVisible();
});

test('disconnecting the feed no longer says the agent is working', async ({ page }) => {
  await page.route('**/api/workspace/demo/conversation', (request) => request.fulfill({
    contentType: 'text/event-stream',
    body: `data: ${JSON.stringify({
      id: 'offline-example', agent: 'claude', status: 'working', turnId: 'earlier',
      model: null, memoryTokens: null, commands: null,
      entries: [{ kind: 'agent', text: 'This part of the reply arrived.' }],
    })}\n\n`,
  }));
  await page.goto('/#/workspaces/demo/chat');
  const conversation = conversationFor(page);
  await expect(conversation.getByText('Conversation disconnected. Reconnecting…')).toBeVisible();
  await expect(conversation.getByText('This part of the reply arrived.')).toBeVisible();
  await expect(conversation.getByText('Claude is working')).toHaveCount(0);
});

test('a question asked before starting moves into the new conversation message box with focus', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 700 });
  await page.goto('/#/workspaces/beta/board');
  await page.locator('.board-overview-plane button.board-area').filter({ hasText: 'Drafts' }).click();
  await page.getByRole('option', { name: /Store the draft/ }).click();
  await page.getByRole('button', { name: 'Ask in chat about "Store the draft"', exact: true }).click();

  const conversation = conversationFor(page);
  const preStartDraft = conversation.getByRole('textbox', { name: 'Draft for a new conversation' });
  await expect(preStartDraft).toBeVisible();
  const asked = await preStartDraft.inputValue();
  expect(asked).toContain('Store the draft');
  const edited = `${asked} Check the restart case too.`;
  await preStartDraft.fill(edited);

  await conversation.getByRole('button', { name: 'Start Claude conversation' }).click();
  await expect(modelFor(page)).toHaveText('Opus 5.5');
  const message = messageFor(page);
  await expect(message).toHaveValue(edited);
  await expect(conversation.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
  await expect(message).toBeFocused();
  await expect(conversation.getByText('Unsent question')).toHaveCount(0);
  await expect(conversation.getByRole('article', { name: 'You' })).toHaveCount(0);
});

test('Ask about this lands in a running conversation when clicked before the first snapshot arrives', async ({ page }) => {
  await startClaude(page);
  await page.setViewportSize({ width: 960, height: 700 });
  let delayed = false;
  await page.route('**/api/workspace/demo/conversation', async (request) => {
    if (request.request().method() === 'GET' && !delayed) {
      delayed = true;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return request.fallback();
  });
  await page.goto('/#/workspaces/demo/board');
  await page.reload();
  await expect(conversationFor(page)).toBeHidden();

  await page.locator('.board-overview-plane button.board-area').filter({ hasText: 'Drafts' }).click();
  await page.getByRole('option', { name: /Store the draft/ }).click();
  await page.getByRole('button', { name: 'Ask in chat about "Store the draft"', exact: true }).click();

  const conversation = conversationFor(page);
  const message = messageFor(page);
  await expect(message).toBeVisible();
  await expect(message).toHaveValue(/Store the draft/);
  await expect(conversation.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
  await expect(message).toBeFocused();
  await expect(conversation.getByText('Unsent question')).toHaveCount(0);
  await expect(conversation.getByRole('article', { name: 'You' })).toHaveCount(0);
});

test('Ask about this waits across a transient initial disconnect and lands in the running conversation', async ({ page }) => {
  await startClaude(page);
  await page.setViewportSize({ width: 960, height: 700 });
  let failedOnce = false;
  await page.route('**/api/workspace/demo/conversation', async (request) => {
    if (request.request().method() === 'GET' && !failedOnce) {
      failedOnce = true;
      return request.fulfill({ status: 503, body: 'starting' });
    }
    return request.fallback();
  });
  await page.goto('/#/workspaces/demo/board');
  await page.reload();
  await expect(conversationFor(page)).toBeHidden();

  await page.locator('.board-overview-plane button.board-area').filter({ hasText: 'Drafts' }).click();
  await page.getByRole('option', { name: /Store the draft/ }).click();
  await page.getByRole('button', { name: 'Ask in chat about "Store the draft"', exact: true }).click();

  const conversation = conversationFor(page);
  const message = messageFor(page);
  await expect(message).toBeVisible();
  await expect(message).toHaveValue(/Store the draft/);
  await expect(conversation.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
  await expect(message).toBeFocused();
  await expect(conversation.getByText('Unsent question')).toHaveCount(0);
  await expect(conversation.getByRole('article', { name: 'You' })).toHaveCount(0);
});

test('Ask about this with no conversation and delayed first snapshot focuses the new-conversation draft', async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 700 });
  let delayed = false;
  await page.route('**/api/workspace/gamma/conversation', async (request) => {
    if (request.request().method() === 'GET' && !delayed) {
      delayed = true;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return request.fallback();
  });
  await page.goto('/#/workspaces/gamma/board');
  await expect(conversationFor(page)).toBeHidden();

  await page.locator('.board-overview-plane button.board-area').filter({ hasText: 'Drafts' }).click();
  await page.getByRole('option', { name: /Store the draft/ }).click();
  await page.getByRole('button', { name: 'Ask in chat about "Store the draft"', exact: true }).click();

  const conversation = conversationFor(page);
  const preStartDraft = conversation.getByRole('textbox', { name: 'Draft for a new conversation' });
  await expect(preStartDraft).toBeVisible();
  await expect(preStartDraft).toHaveValue(/Store the draft/);
  await expect(preStartDraft).toBeFocused();
});

test('Enter sends, Shift+Enter adds a new line, Ctrl+Enter sends, and IME or disabled Send never sends', async ({ page }) => {
  await startClaude(page);
  const conversation = conversationFor(page);
  const message = messageFor(page);
  await message.focus();

  // Disabled Send (empty draft): Enter does nothing.
  await expect(conversation.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  await page.keyboard.press('Enter');
  await expect(message).toHaveValue('');
  await expect(conversation.getByRole('article', { name: 'You' })).toHaveCount(0);

  // Shift+Enter inserts a newline without sending.
  await message.type('Line one');
  await page.keyboard.press('Shift+Enter');
  await message.type('Line two');
  await expect(message).toHaveValue('Line one\nLine two');
  await expect(conversation.getByRole('article', { name: 'You' })).toHaveCount(0);

  // IME composition Enter does nothing.
  await message.evaluate((el) => {
    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    Object.defineProperty(event, 'isComposing', { value: true });
    el.dispatchEvent(event);
  });
  await expect(message).toHaveValue('Line one\nLine two');
  await expect(conversation.getByRole('article', { name: 'You' })).toHaveCount(0);

  // Plain Enter sends.
  await page.keyboard.press('Enter');
  await expect(conversation.getByText('The draft stays with the conversation.')).toBeVisible();
  await expect(conversation.getByRole('article', { name: 'You' }).last()).toContainText('Line one\nLine two');

  // Ctrl/Cmd+Enter also still sends.
  await message.fill('Wait here');
  await message.focus();
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(conversation.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();

  // While working (Send disabled): Enter never sends.
  await message.fill('Next turn only');
  await message.focus();
  await page.keyboard.press('Enter');
  await expect(message).toHaveValue('Next turn only');

  await conversation.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(conversation.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
  await expect(message).toHaveValue('Next turn only');
  await expect(conversation.getByRole('article', { name: 'You' }).filter({ hasText: 'Next turn only' })).toHaveCount(0);
});

test('top bar calls the chat view Chat, opens the conversation, and keeps it marked at 960px', async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 700 });
  await page.goto('/#/workspaces/gamma/board');
  const modeGroup = page.getByRole('group', { name: 'View mode', exact: true });
  const boardBtn = page.getByTestId('view-mode-board');
  const chatBtn = modeGroup.getByRole('button', { name: 'Chat', exact: true });
  await expect(boardBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(chatBtn).toBeVisible();
  await expect(chatBtn).toHaveAttribute('data-testid', 'view-mode-terminal');
  await expect(chatBtn).toHaveAttribute('title', 'Chat (Ctrl+3)');
  await expect(chatBtn).toHaveText(/Chat/);
  await expect(modeGroup.getByRole('button', { name: 'Terminal', exact: true })).toHaveCount(0);

  // Clicking Chat from Board opens the app conversation, not the CLI terminal.
  await chatBtn.click();
  await expect(page).toHaveURL(/#\/workspaces\/gamma\/chat$/);
  await expect(conversationFor(page)).toBeVisible();
  await expect(page.getByRole('region', { name: 'CLI Chat', exact: true })).toHaveCount(0);
  await expect(chatBtn).toHaveAttribute('aria-pressed', 'true');

  // Return to Board, then use Ask about this at 960px.
  await boardBtn.click();
  await expect(page.getByRole('region', { name: 'Board', exact: true })).toBeVisible();
  await page.locator('.board-overview-plane button.board-area').filter({ hasText: 'Drafts' }).click();
  await page.getByRole('option', { name: /Store the draft/ }).click();
  await page.getByRole('button', { name: 'Ask in chat about "Store the draft"', exact: true }).click();

  await expect(conversationFor(page)).toBeVisible();
  await expect(page.getByRole('region', { name: 'Board', exact: true })).toBeHidden();
  await expect(chatBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(boardBtn).toBeVisible();
  await expect(boardBtn).toHaveAttribute('aria-pressed', 'false');

  // Clicking Chat while the chat is already on screen does nothing and keeps the conversation open.
  await chatBtn.click();
  await expect(conversationFor(page)).toBeVisible();
  await expect(page.getByRole('region', { name: 'CLI Chat', exact: true })).toHaveCount(0);
  await expect(chatBtn).toHaveAttribute('aria-pressed', 'true');

  await boardBtn.click();
  await expect(page).toHaveURL(/#\/workspaces\/gamma\/board$/);
  await expect(boardBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('region', { name: 'Board', exact: true })).toBeVisible();

  // At 1100px: Chat opens the conversation (not CLI), closes Review opened beside Chat on /chat,
  // and shows the terminal when the user explicitly chose Open terminal.
  await page.setViewportSize({ width: 1100, height: 700 });
  await page.getByTestId('view-mode-split').click();
  await chatBtn.click();
  await expect(page).toHaveURL(/#\/workspaces\/gamma\/chat$/);
  await expect(conversationFor(page)).toBeVisible();
  await expect(page.getByRole('region', { name: 'CLI Chat', exact: true })).toHaveCount(0);

  await page.getByRole('button', { name: /^Workspace actions/ }).click();
  await page.getByRole('menuitem', { name: /^Review/ }).click();
  const review = page.getByRole('region', { name: 'Review', exact: true });
  await expect(review).toBeVisible();
  await expect(conversationFor(page)).toBeVisible();
  await chatBtn.click();
  await expect(review).toBeHidden();
  await expect(conversationFor(page)).toBeVisible();

  await optionsFor(page).click();
  await page.getByRole('menuitem', { name: 'Open terminal' }).click();
  await expect(page.getByRole('region', { name: 'CLI Chat', exact: true })).toBeVisible();
  await boardBtn.click();
  await expect(page.getByRole('region', { name: 'Board', exact: true })).toBeVisible();
  await chatBtn.click();
  await expect(page.getByRole('region', { name: 'CLI Chat', exact: true })).toBeVisible();
});

test('while the agent works, the status line explains drafting and Enter sends nothing and loses nothing', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 700 });
  await startClaude(page);
  const conversation = conversationFor(page);
  const message = messageFor(page);

  await message.fill('Wait here');
  await conversation.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(conversation.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();

  const workingStatus = conversation.getByRole('status').filter({ hasText: 'Claude is working' });
  await expect(workingStatus).toHaveCount(1);
  await expect(workingStatus).toHaveText('Claude is working. You can write your next message now. Press Stop to interrupt.');
  const statusId = await workingStatus.getAttribute('id');
  expect(statusId).toBeTruthy();
  await expect(message).toHaveAttribute('aria-describedby', statusId!);

  await message.focus();
  await message.type('Draft while working');
  await page.keyboard.press('Enter');
  await expect(message).toHaveValue('Draft while working');
  await expect(conversation.getByRole('article', { name: 'You' }).filter({ hasText: 'Draft while working' })).toHaveCount(0);

  await page.keyboard.press('Shift+Enter');
  await message.type('Second line');
  await page.keyboard.press('Enter');
  await expect(message).toHaveValue('Draft while working\nSecond line');
  await expect(conversation.getByRole('article', { name: 'You' }).filter({ hasText: 'Draft while working' })).toHaveCount(0);

  await conversation.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(conversation.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
  await expect(workingStatus).toHaveCount(0);
  await expect(message).not.toHaveAttribute('aria-describedby', /.+/);
  await expect(message).toHaveValue('Draft while working\nSecond line');
  await expect(conversation.getByRole('article', { name: 'You' }).filter({ hasText: 'Draft while working' })).toHaveCount(0);

  // Once the agent stops, pressing Enter sends the preserved draft cleanly.
  await message.focus();
  await page.keyboard.press('Enter');
  await expect(conversation.getByRole('article', { name: 'You' }).filter({ hasText: 'Draft while working' })).toHaveCount(1);
  await expect(message).toHaveValue('');
});

test('a waiting question before picking an agent explains what happens next', async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 700 });
  await page.goto('/#/workspaces/gamma/board');
  await page.locator('.board-overview-plane button.board-area').filter({ hasText: 'Drafts' }).click();
  await page.getByRole('option', { name: /Store the draft/ }).click();
  await page.getByRole('button', { name: 'Ask in chat about "Store the draft"', exact: true }).click();

  const conversation = conversationFor(page);
  const preStartDraft = conversation.getByRole('textbox', { name: 'Draft for a new conversation' });
  await expect(preStartDraft).toBeVisible();
  await expect(preStartDraft).toBeFocused();
  const label = conversation.getByText('Your question', { exact: true });
  await expect(label).toBeVisible();
  const hint = conversation.getByText('Pick Claude or Codex to start. Your question goes into the message box; nothing is sent yet.');
  await expect(hint).toBeVisible();
  await expect(conversation.getByRole('button', { name: 'Send', exact: true })).toHaveCount(0);

  const claudeBtn = conversation.getByRole('button', { name: 'Start Claude conversation' });
  const draftBox = (await preStartDraft.boundingBox())!;
  const claudeBox = (await claudeBtn.boundingBox())!;
  expect(draftBox.y).toBeLessThan(claudeBox.y);
  await page.keyboard.press('Tab');
  await expect(claudeBtn).toBeFocused();

  // Clicking the visible label focuses the box, and clearing it to retype keeps the box mounted and focused.
  await label.click();
  await expect(preStartDraft).toBeFocused();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Backspace');
  await expect(preStartDraft).toBeVisible();
  await expect(preStartDraft).toBeFocused();
  await expect(preStartDraft).toHaveValue('');
  await preStartDraft.type('Only check restart persistence');
  await expect(preStartDraft).toHaveValue('Only check restart persistence');
});

test('Ask about this uses plain wording and titles the conversation by topic', async ({ page }) => {
  await page.route('**/api/workspace/gamma/plan', (request) => request.fulfill({
    json: planFile({ title: 'Keep conversation drafts', checkpoints: [checkpoint('Drafts', { steps: [step('Store the draft', false)] })] }),
  }));
  await page.setViewportSize({ width: 960, height: 700 });
  await page.goto('/#/workspaces/gamma/board');
  await page.locator('.board-overview-plane button.board-area').filter({ hasText: 'Drafts' }).click();
  await page.getByRole('option', { name: /Store the draft/ }).click();
  const nowBtn = page.getByTestId('story-step-now');
  await expect(nowBtn).toHaveText('Work on this now');
  const askBtn = page.getByRole('button', { name: 'Ask in chat about "Store the draft"', exact: true });
  await expect(askBtn).toBeVisible();
  await expect(askBtn).toHaveAttribute('title', 'Ask in chat about "Store the draft"');
  await expect(askBtn).toHaveText('Ask');
  await expect(askBtn.locator('svg.lucide-message-square')).toHaveCount(1);
  await expect(askBtn.locator('svg.lucide-terminal')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Ask about this' })).toHaveCount(0);
  const nowBox = (await nowBtn.boundingBox())!;
  const askBox = (await askBtn.boundingBox())!;
  expect(askBox.width).toBeGreaterThanOrEqual(24);
  expect(askBox.height).toBeGreaterThanOrEqual(24);
  expect(askBox.width).toBeLessThan(nowBox.width); // one short word, smaller than "Work on this now"
  expect(Math.round(askBox.height)).toBe(28);
  expect(nowBox.x + nowBox.width).toBeLessThanOrEqual(askBox.x);
  for (const side of ['border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width'] as const) {
    await expect(askBtn).toHaveCSS(side, '0px');
  }
  const [nowColor, askColor] = await Promise.all([
    nowBtn.evaluate((el) => getComputedStyle(el).color),
    askBtn.evaluate((el) => getComputedStyle(el).color),
  ]);
  expect(askColor).not.toBe(nowColor);
  await askBtn.click();

  const conversation = conversationFor(page);
  await expect(conversation.getByRole('heading', { level: 2 })).toHaveText('New conversation');
  const preStartDraft = conversation.getByRole('textbox', { name: 'Draft for a new conversation' });
  await expect(preStartDraft).toHaveValue('About the plan step "Store the draft" in Drafts: ');

  await conversation.getByRole('button', { name: 'Start Claude conversation' }).click();
  await expect(modelFor(page)).toHaveText('Opus 5.5');
  await expect(conversation.getByRole('heading', { level: 2 })).toHaveText('New conversation');
  await expect(conversation.locator('header').getByText('Claude', { exact: true })).toBeVisible();
  const message = messageFor(page);
  await expect(message).toHaveValue('About the plan step "Store the draft" in Drafts: ');
  await expect(conversation.getByRole('article', { name: 'You' })).toHaveCount(0);

  await conversation.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(conversation.getByText('The draft stays with the conversation.')).toBeVisible();
  await expect(conversation.getByRole('heading', { level: 2 })).toHaveText('Store the draft');
  await expect(conversation.locator('header').getByText('Claude', { exact: true })).toBeVisible();
  await expect(page.getByTestId('view-mode-terminal')).toHaveAttribute('aria-pressed', 'true');
});
