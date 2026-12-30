import { test, expect, type Page, type Route } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { boardFile, checkpoint, planFile, step, whatsNew } from '../e2e/planData';
import { boardWithChat, closeDestination, openPlace } from '../e2e/workspaceMenu';

const route = '/api/workspace/demo/conversation';

async function installMocks(page: Page) {
  await page.route('**/api/**', (request) => {
    const { pathname } = new URL(request.request().url());
    if (request.request().method() === 'GET') return request.fallback();
    // Only the fake agent's conversations can receive a write.
    return pathname === route
      || pathname.startsWith(`${route}/agent-options/`)
      || pathname === '/api/workspace/beta/conversation'
      || pathname === '/api/workspace/gamma/conversation'
      || pathname === '/api/workspace/picker-draft/conversation'
      || pathname === '/api/workspace/several/conversation'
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
const iconFor = (page: Page, agent: string) => conversationFor(page).locator(`[data-agent-pill="${agent}"]`);
/** An agent's card, whoever the message is for. */
const openCard = async (page: Page, agent = 'Claude') => {
  await iconFor(page, agent).click({ button: 'right' });
  const card = page.getByRole('dialog', { name: `About ${agent}`, exact: true });
  await expect(card).toBeVisible();
  return card;
};
/** Pressing an agent that is already the only one chosen opens its card, so then there is nothing to press. */
const chooseAgent = async (page: Page, agent: string) => {
  if (await messageFor(page).getAttribute('placeholder') !== `Write to ${agent}`) await iconFor(page, agent).click();
  await expect(messageFor(page)).toHaveAttribute('placeholder', `Write to ${agent}`);
};
const openUsage = async (page: Page, agent = 'Claude') => {
  const card = await openCard(page, agent);
  await card.getByRole('button', { name: 'Usage limits' }).click();
  return card;
};
const send = async (page: Page, text: string) => {
  await messageFor(page).fill(text);
  await conversationFor(page).getByRole('button', { name: 'Send', exact: true }).click();
};
/** To an agent at its limit: a message waits for the reset, unless the person sends it anyway. */
const sendAtLimit = async (page: Page, text: string) => {
  await messageFor(page).fill(text);
  await conversationFor(page).getByRole('button', { name: /^Send at / }).click();
  await conversationFor(page).getByRole('region', { name: 'Queued messages' }).getByRole('button', { name: 'Send now' }).click();
};
const selectModel = async (page: Page, label: string) => {
  await modelFor(page).click();
  await page.getByRole('option', { name: label, exact: true }).click();
};

async function readReconnectedModel(page: Page, token: string) {
  return page.evaluate(async ({ path, token }) => {
    const response = await fetch(path, { headers: { 'x-contextspace-terminal': token } });
    if (!response.ok || !response.body) throw new Error(`Could not reconnect (${response.status})`);
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    try {
      let buffer = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) throw new Error('Stream closed before the initial snapshot');
        buffer += value;
        const newline = buffer.indexOf('\n');
        if (newline !== -1) return JSON.parse(buffer.slice(0, newline).replace(/^data: /, '')).model.current;
      }
    } finally {
      await reader.cancel();
    }
  }, { path: route, token });
}

async function showAgentPicker(page: Page) {
  await optionsFor(page).click();
  await page.getByRole('menuitem', { name: 'New conversation' }).click();
}

async function startConversation(page: Page, agent = 'Claude') {
  await page.goto('/#/workspaces/demo/chat');
  const conversation = conversationFor(page);
  const picker = conversation.getByRole('button', { name: `Start ${agent} conversation` });
  const newConversation = conversation.getByRole('button', { name: 'New conversation', exact: true });
  const agentIcons = conversation.locator('[data-agent-pill]');
  await expect(picker.or(agentIcons).or(newConversation).first()).toBeVisible();
  if (await newConversation.isVisible()) await newConversation.click();
  else if (await agentIcons.first().isVisible()) await showAgentPicker(page);
  await picker.click();
  const initialModels: Record<string, string> = { Claude: 'Opus 5.5', Codex: 'GPT-6.2 Sol', Antigravity: 'Gemini 4 Neon' };
  await expect(modelFor(page)).toHaveText(initialModels[agent]);
}

test('Claude and Codex stream, change model, stop, and restore the app conversation', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 700 });
  await page.goto('/#/workspaces/demo/board');
  await page.getByRole('button', { name: 'Review', exact: true }).click();
  const review = page.getByRole('region', { name: 'Review', exact: true });
  const conversation = page.getByRole('region', { name: 'Conversation', exact: true });
  await expect(review).toBeVisible();
  await expect(conversation).toBeVisible();
  // The branches are behind the chat's menu, so the header leaves the room to the messages.
  await conversation.getByRole('button', { name: 'Conversation options' }).click();
  await expect(page.getByTestId('conversation-location')).toHaveText(/desktop-app · keep-draft · worktree.*read-only-lib · main · read-only checkout/);
  await page.keyboard.press('Escape');
  await expect(page.locator('.xterm')).toHaveCount(0);

  await conversation.getByRole('button', { name: 'Start Claude conversation' }).click();
  const model = conversation.getByRole('combobox', { name: 'Model' });
  await expect(model).toHaveText('Opus 5.5');
  await expect(conversation.getByRole('heading', { level: 2 })).toHaveText('New conversation');
  await expect(iconFor(page, 'Claude')).toHaveText('Claude');
  // The agent shows by its icon beside its name, in the message box and on its replies
  const agentIcon = conversation.getByTestId('conversation-agent').locator('[data-motion] svg');
  await expect(agentIcon).toHaveCount(1);
  await expect(agentIcon).toHaveAttribute('aria-hidden', 'true');
  const claudeIcon = await agentIcon.innerHTML();
  await expect(iconFor(page, 'Claude')).not.toHaveAccessibleName(/memory/);
  await model.click();
  await expect(page.getByRole('option')).toHaveText(['Opus 5.5', 'Sonnet 5.5']);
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
  // The work is one quiet line that names the running step. Its steps open beside the chat, in place of the Board.
  const work = conversation.getByRole('button', { name: '1 step', exact: true });
  const steps = page.getByRole('region', { name: 'Steps', exact: true });
  await expect(work).toHaveAttribute('aria-expanded', 'false');
  await expect(conversation.getByRole('img', { name: 'Running', exact: true })).toHaveCount(0);
  await work.click();
  await expect(work).toHaveAttribute('aria-expanded', 'true');
  await expect(page).toHaveURL(/#\/workspaces\/demo\/steps\?turn=[\w-]+$/);
  await expect(steps.getByRole('img', { name: 'Running', exact: true })).toBeVisible();
  await steps.getByRole('button', { name: /Read the draft store/ }).click();
  await expect(steps.getByText('src/chat/draft.ts', { exact: true })).toBeVisible();
  await expect(conversation.getByText('src/chat/draft.ts', { exact: true })).toHaveCount(0);
  await expect(message).toBeVisible();
  // The icon says how full the memory is; the keyboard opens the card with the full counts and comes back to the icon.
  const icon = iconFor(page, 'Claude');
  await expect(icon).toHaveAccessibleName(/, memory 14%$/);
  await icon.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'About Claude' }).getByText(/1[,.]?432 of 10[,.]?000 tokens used/)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(icon).toBeFocused();
  await conversation.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(steps.getByRole('img', { name: 'Stopped', exact: true })).toBeVisible();
  await expect(conversation.getByText(/^Worked for \d+s$/)).toBeVisible();
  // Closing the steps brings back what was beside the chat.
  await page.getByRole('button', { name: 'Close the steps' }).click();
  await expect(page).toHaveURL(/#\/workspaces\/demo\/board$/);
  await expect(work).toHaveAttribute('aria-expanded', 'false');
  await expect(conversation.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);

  await message.fill('Keep the draft');
  await conversation.getByRole('button', { name: 'Send' }).click();
  await expect(conversation.getByText('The draft stays with the conversation. I used the selected model.')).toBeVisible();
  await page.reload();
  await expect(conversation.getByText('Keep the draft', { exact: true }).last()).toBeVisible();
  await expect(conversation.getByRole('combobox', { name: 'Model' })).toHaveText('Sonnet 5.5');

  await page.setViewportSize({ width: 900, height: 700 });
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
  const codexIcon = await conversation.getByTestId('conversation-agent').locator('[data-motion] svg').innerHTML();
  expect(codexIcon).not.toBe(claudeIcon);
  expect(await conversation.getByRole('article', { name: 'Codex' }).first().locator('p').first().locator('svg').innerHTML()).toBe(codexIcon);
  await expect(page.locator('.xterm')).toHaveCount(0);
  await conversation.getByRole('button', { name: 'Conversation options' }).click();
  await page.getByRole('menuitem', { name: 'Open terminal' }).click();
  const terminal = page.getByRole('region', { name: 'CLI Chat' });
  await expect(terminal).toBeVisible();
  await terminal.getByRole('button', { name: 'Conversation', exact: true }).click();
  await expect(conversation.getByRole('article', { name: 'Codex' }).first()).toBeVisible();

  // A new conversation uses the last confirmed choice for each agent. Leave the shared fixture at its defaults.
  for (const [agent, remembered, initial] of [
    ['Codex', 'GPT-6.2 Swift', 'GPT-6.2 Sol'],
    ['Claude', 'Sonnet 5.5', 'Opus 5.5'],
  ]) {
    await showAgentPicker(page);
    const start = conversation.getByRole('button', { name: `Start ${agent} conversation` });
    await expect(start).toContainText(remembered);
    await start.click();
    await expect(model).toHaveText(remembered);
    await selectModel(page, initial);
    await expect(model).toHaveText(initial);
  }
});

test('effort sits beside the model: chosen before the first message, kept, and a refused change keeps the old one and the draft', async ({ page }) => {
  await startConversation(page);
  const conversation = conversationFor(page);
  const effort = conversation.getByRole('combobox', { name: 'Effort for Claude' });
  await expect(effort).toHaveText('High');
  await expect(effort).toHaveAttribute('title', /more thinking is slower/);
  await effort.click();
  await expect(page.getByRole('option')).toHaveText(['Low', 'Medium', 'High', 'Extra high']);
  await page.getByRole('option', { name: 'Low', exact: true }).click();
  await expect(effort).toHaveText('Low');
  await expect(modelFor(page)).toHaveText('Opus 5.5');
  await send(page, 'Reject next model change');
  await expect(conversation.getByText('Model change fixture ready.', { exact: true })).toBeVisible();
  await messageFor(page).fill('A draft to keep');
  await effort.click();
  await page.getByRole('option', { name: 'Extra high', exact: true }).click();
  await expect(conversation.locator('p:not([data-conversation-announcer])').getByText('Couldn\'t set effort to Extra high; still Low.')).toBeVisible();
  // Screen readers hear the refusal once, through the conversation's polite announcer.
  const announcer = conversation.locator('[data-conversation-announcer]');
  await expect(announcer).toHaveAttribute('aria-live', 'polite');
  await expect(announcer).toHaveText('Couldn\'t set effort to Extra high; still Low.');
  await expect(effort).toHaveText('Low');
  await expect(messageFor(page)).toHaveValue('A draft to keep');
  await page.reload();
  await expect(conversation.getByRole('combobox', { name: 'Effort for Claude' })).toHaveText('Low');
  await expect(announcer).toHaveText('');
  await effort.click();
  await page.getByRole('option', { name: 'High', exact: true }).click();
  await expect(effort).toHaveText('High');
});

test('model and memory follow agent reports, including zero usage', async ({ page }) => {
  await startConversation(page);
  const conversation = conversationFor(page);
  const model = modelFor(page);
  await expect(iconFor(page, 'Claude')).not.toHaveAccessibleName(/memory/);
  await messageFor(page).fill('Keep current model on next change');
  await conversation.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(conversation.getByText('Model change fixture ready.', { exact: true })).toBeVisible();
  await model.click();
  const response = page.waitForResponse((response) =>
    response.url().endsWith(route) && response.request().method() === 'POST'
    && response.request().postDataJSON().action === 'model',
  );
  await page.getByRole('option', { name: 'Sonnet 5.5', exact: true }).click();
  expect((await response).ok()).toBe(true);
  await expect(model).toBeEnabled();
  await expect(model).toHaveText('Opus 5.5');

  await messageFor(page).fill('Report zero usage');
  await conversation.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(iconFor(page, 'Claude')).toHaveAccessibleName(/, memory 0%$/);
  await page.reload();
  await expect(iconFor(page, 'Claude')).toHaveAccessibleName(/, memory 0%$/);
  await expect(model).toHaveText('Opus 5.5');
});

for (const { agent, previous, selected } of [
  { agent: 'Claude', previous: 'Opus 5.5', selected: 'Sonnet 5.5' },
  { agent: 'Codex', previous: 'GPT-6.2 Sol', selected: 'GPT-6.2 Swift' },
]) {
  for (const outcome of ['Reject', 'Time out']) {
    test(`${agent}: ${outcome} a model change without losing the previous model or draft`, async ({ page }) => {
      await startConversation(page, agent);
      const conversation = conversationFor(page);
      const model = modelFor(page);
      const message = messageFor(page);
      await send(page, `${outcome} next model change`);
      await expect(conversation.getByText('Model change fixture ready.', { exact: true })).toBeVisible();

      await message.fill('Continue here with my unsent draft');
      await selectModel(page, selected);
      await expect(model).toBeDisabled();
      const notice = conversation.locator('p:not([data-conversation-announcer])').getByText(`Couldn't switch to ${selected}; still using ${previous}.`, { exact: true });
      await expect(notice).toBeVisible();
      await expect(conversation.getByRole('alert')).toHaveCount(0);
      await expect(model).toBeEnabled();
      await expect(model).toHaveText(previous);
      await expect(message).toHaveValue('Continue here with my unsent draft');

      await page.reload();
      await expect(model).toHaveText(previous);
      await expect(message).toHaveValue('Continue here with my unsent draft');
      await expect(notice).toBeVisible();
    });
  }

  for (const superseded of [false, true]) {
    test(`${agent}: ${superseded ? 'ignores a superseded' : 'applies a'} late model acknowledgement`, async ({ page }) => {
      const request = page.waitForRequest((request) =>
        request.url().endsWith(route) && request.method() === 'GET',
      );
      await startConversation(page, agent);
      const token = await (await request).headerValue('x-contextspace-terminal');
      if (!token) throw new Error('Missing dashboard session token');
      const conversation = conversationFor(page);
      const model = modelFor(page);
      const failure = conversation.locator('p:not([data-conversation-announcer])').getByText(`Couldn't switch to ${selected}; still using ${previous}.`, { exact: true });
      const followUp = conversation.getByText(`Switched to ${selected} after all.`, { exact: true });

      await send(page, 'Delay next model acknowledgement');
      await expect(conversation.getByText('Model change fixture ready.', { exact: true })).toBeVisible();
      await selectModel(page, selected);
      await expect(failure).toBeVisible();
      await expect(model).toHaveText(previous);
      if (superseded) {
        await selectModel(page, previous);
        await expect(model).toBeEnabled();
      }

      await send(page, 'Release model acknowledgement');
      await expect(conversation.getByText('Model acknowledgement released.', { exact: true })).toBeVisible();
      const expected = superseded ? previous : selected;
      await expect(model).toHaveText(expected);
      if (superseded) {
        await expect(followUp).toHaveCount(0);
        await expect(failure).toBeVisible();
      } else {
        await expect(followUp).toBeVisible();
        await expect(failure).toHaveCount(0);
      }
      expect(await readReconnectedModel(page, token)).toBe(superseded ? 'default' : 'fast');
      await page.reload();
      await expect(model).toHaveText(expected);
      await expect(superseded ? failure : followUp).toBeVisible();

      await send(page, 'Continue with the current model');
      await expect(conversation.getByText(superseded
        ? 'The draft stays with the conversation.'
        : 'The draft stays with the conversation. I used the selected model.', { exact: true })).toBeVisible();
    });
  }

  for (const acknowledgementFirst of [true, false]) {
    test(`${agent}: keeps the original model change when its acknowledgement arrives ${acknowledgementFirst ? 'before' : 'after'} the retry rejection`, async ({ page }) => {
      const request = page.waitForRequest((request) =>
        request.url().endsWith(route) && request.method() === 'GET',
      );
      await startConversation(page, agent);
      const token = await (await request).headerValue('x-contextspace-terminal');
      if (!token) throw new Error('Missing dashboard session token');
      const conversation = conversationFor(page);
      const model = modelFor(page);
      const failure = conversation.locator('p:not([data-conversation-announcer])').getByText(`Couldn't switch to ${selected}; still using ${previous}.`, { exact: true });
      const followUp = conversation.getByText(`Switched to ${selected} after all.`, { exact: true });

      await send(page, 'Delay next model acknowledgement');
      await expect(conversation.getByText('Model change fixture ready.', { exact: true })).toBeVisible();
      await selectModel(page, selected);
      await expect(failure).toBeVisible();
      await expect(model).toHaveText(previous);

      await send(page, acknowledgementFirst
        ? 'Reject retry after releasing model acknowledgement'
        : 'Reject next model change');
      await expect(conversation.getByText(acknowledgementFirst
        ? 'Model retry fixture ready.'
        : 'Model change fixture ready.', { exact: true })).toHaveCount(acknowledgementFirst ? 1 : 2);
      const rejection = page.waitForResponse((response) =>
        response.url().endsWith(route) && response.request().method() === 'POST'
        && response.request().postDataJSON().action === 'model',
      );
      await selectModel(page, selected);
      expect((await rejection).status()).toBe(502);
      await expect(model).toBeEnabled();

      if (!acknowledgementFirst) {
        await expect(model).toHaveText(previous);
        await send(page, 'Release model acknowledgement');
        await expect(conversation.getByText('Model acknowledgement released.', { exact: true })).toBeVisible();
      }

      await expect(model).toHaveText(selected);
      await expect(followUp).toBeVisible();
      // When the retry failed first, its own notice was corrected and the earlier timeout remains in history.
      await expect(failure).toHaveCount(acknowledgementFirst ? 0 : 1);
      expect(await readReconnectedModel(page, token)).toBe('fast');
      await page.reload();
      await expect(model).toHaveText(selected);
      await expect(followUp).toBeVisible();

      await send(page, 'Continue with the current model');
      await expect(conversation.getByText('The draft stays with the conversation. I used the selected model.', { exact: true })).toBeVisible();
    });
  }
}

test('ignores a legacy CLI selection and shows an unsent draft after reload', async ({ page }) => {
  await page.addInitScript(() => {
    const key = 'contextspace_floating_chat_state_v1';
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ modes: { demo: 'cli' } }));
  });
  await page.goto('/#/workspaces/demo/chat');
  const conversation = page.getByRole('region', { name: 'Conversation', exact: true });
  await expect(conversation).toBeVisible();
  await startConversation(page);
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

test('an opened New conversation picker does not reopen on Back after switching away and evicting the pane', async ({ page }) => {
  await startConversation(page);
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByTestId('menu-new-conversation').click();
  const conversation = conversationFor(page);
  await conversation.getByRole('button', { name: 'Start Codex conversation' }).click();
  await expect(modelFor(page)).toHaveText('GPT-6.2 Sol');

  await page.evaluate(() => { location.hash = '#/workspaces/beta/chat'; });
  await expect(page.locator('[data-workspace-pane="beta"]')).toBeVisible();
  await page.evaluate(() => { location.hash = '#/workspaces/gamma/chat'; });
  await expect(page.locator('[data-workspace-pane="gamma"]')).toBeVisible();
  await expect(page.locator('[data-workspace-pane="demo"]')).toHaveCount(0);

  await page.goBack();
  await expect(page.locator('[data-workspace-pane="beta"]')).toBeVisible();
  await page.goBack();
  await expect(page.locator('[data-workspace-pane="demo"]')).toBeVisible();
  await expect(modelFor(page)).toHaveText('GPT-6.2 Sol');
  await expect(conversation.getByRole('button', { name: 'Start Claude conversation' })).toHaveCount(0);
});

test('Connections lets the person choose an agent for a new conversation while one is working', async ({ page }) => {
  await startConversation(page);
  await send(page, 'Wait here');
  const conversation = conversationFor(page);
  await expect(conversation.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('button', { name: /^Connections/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Connections' });
  await dialog.getByRole('button', { name: 'Choose an agent', exact: true }).click();
  await expect(conversation.getByRole('button', { name: 'Start Codex conversation' })).toBeVisible();
  await conversation.getByRole('button', { name: 'Back', exact: true }).click();
  // The fake agent is shared by the suite: end the turn so the next test starts with a ready conversation.
  await conversation.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(conversation.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
});

test('two conversations go on side by side, each with its own unsent text, and the menu says what each waits for', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => localStorage.setItem('ctxspace_sidebar_docked_v1', 'true'));
  await page.goto('/#/workspaces/several/chat');
  const conversation = conversationFor(page);
  await conversation.getByRole('button', { name: 'Start Claude conversation' }).click();
  await expect(modelFor(page)).toHaveText('Opus 5.5');
  await send(page, 'Wait here');
  await expect(conversation.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
  await messageFor(page).fill('For the first one');

  const list = page.getByRole('list', { name: 'Conversations' });
  const row = (name: string) => list.getByRole('button', { name });
  // One conversation makes no list: the way to the chat says what it is about and what it does.
  await expect(page.getByRole('navigation', { name: 'This work' }).getByRole('button', { name: 'Conversation', exact: true })).toHaveAccessibleDescription('Wait here, Running');
  await expect(list).toHaveCount(0);
  await page.getByTestId('menu-new-conversation').click();
  await conversation.getByRole('button', { name: 'Start Codex conversation' }).click();
  await expect(modelFor(page)).toHaveText('GPT-6.2 Sol');
  await expect(messageFor(page)).toHaveValue('');
  await expect(conversation.getByText('For the first one')).toHaveCount(0);
  await send(page, 'Please ask me');
  await expect(row('Please ask me')).toContainText(/Codex.*Question/);
  await messageFor(page).fill('For the second one');

  await row('Wait here').click();
  await expect(messageFor(page)).toHaveValue('For the first one');
  await expect(conversation.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
  await expect(row('Wait here')).toHaveAttribute('aria-current', 'true');
  await expect(row('Please ask me')).toContainText('Question');
  if (process.env.CONVERSATION_TEST_SCRATCH) await page.screenshot({ path: join(process.env.CONVERSATION_TEST_SCRATCH, 'two-conversations.png') });

  // The waiting list has the question of the conversation in the background, and opens that one.
  const waiting = page.getByRole('dialog', { name: 'Waiting for you' });
  await page.getByRole('button', { name: /^Waiting for you/ }).click();
  await waiting.getByRole('button', { name: 'Open conversation' }).click();
  await expect(messageFor(page)).toHaveValue('For the second one');
  await expect(row('Please ask me')).toHaveAttribute('aria-current', 'true');
  // It can also be answered there, without leaving the first one.
  await row('Wait here').click();
  await expect(messageFor(page)).toHaveValue('For the first one');
  await page.getByRole('button', { name: /^Waiting for you/ }).click();
  await waiting.getByRole('button', { name: 'Review & reply' }).click();
  await waiting.getByRole('button', { name: 'PostgreSQL' }).click();
  await expect(waiting.getByText('No requests waiting')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(row('Please ask me')).toContainText('Unsent');
  await expect(messageFor(page)).toHaveValue('For the first one');

  // Choosing an agent for a third one ends when an open conversation is picked instead.
  await page.getByTestId('menu-new-conversation').click();
  await expect(conversation.getByRole('button', { name: 'Start Claude conversation' })).toBeVisible();
  await row('Please ask me').click();
  await expect(messageFor(page)).toHaveValue('For the second one');
  await page.reload();
  await row('Wait here').click();
  await expect(messageFor(page)).toHaveValue('For the first one');

  // An action that fails after another one is shown says nothing there: it was not about that one.
  let release!: () => void;
  let held = new Promise<void>(resolve => { release = resolve; });
  const failStop = async (route: Route) => {
    if (route.request().method() !== 'POST' || route.request().postDataJSON().action !== 'stop') return route.fallback();
    await held;
    return route.fulfill({ status: 502, json: { error: 'Could not stop.' } });
  };
  await page.route('**/api/workspace/several/conversation', failStop);
  const stop = conversation.getByRole('button', { name: 'Stop', exact: true });
  await stop.click();
  await row('Please ask me').click();
  await expect(messageFor(page)).toHaveValue('For the second one');
  const failed = page.waitForResponse(response => response.status() === 502);
  release();
  await (await failed).finished();
  // Time to draw what the page made of it.
  await page.evaluate(() => new Promise(done => { setTimeout(done, 250); }));
  await expect(conversation.getByText('Could not stop.')).toHaveCount(0);
  await row('Wait here').click();
  await expect(messageFor(page)).toHaveValue('For the first one');
  held = Promise.resolve();
  await stop.click();
  await expect(conversation.getByText('Could not stop.')).toBeVisible();
  await page.unroute('**/api/workspace/several/conversation', failStop);
  await stop.click();
  await expect(row('Wait here')).toContainText('Unsent');
});

test('a stale picker closes and drafts require explicit recovery for the new agent', async ({ page, context }) => {
  await startConversation(page);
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
  await startConversation(page);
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
      await expect(trigger).toHaveAttribute('aria-expanded', 'true');
      if (settled) await expect(body).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(body).toBeHidden();
      await expect(review).toBeVisible();
      await trigger.click({ trial: true });
    }
  }
});

for (const agent of ['Claude', 'Antigravity']) test(`${agent} leaves one ended notice and recovers the unsent draft when restarted`, async ({ page }) => {
  await startConversation(page, agent);
  const message = messageFor(page);
  await message.fill('End the conversation');
  let allowSend!: () => void;
  const sending = new Promise<void>((resolve) => { allowSend = resolve; });
  await page.route('**/api/workspace/demo/conversation', async (request) => {
    if (request.request().method() === 'POST' && request.request().postDataJSON().action === 'send') await sending;
    return request.fallback();
  });
  const conversation = conversationFor(page);
  await conversation.getByRole('button', { name: 'Send' }).click();
  try {
    await message.fill('Still typing when the agent stopped');
  } finally {
    allowSend();
  }
  await expect(conversation.getByText('This conversation ended.', { exact: true })).toHaveCount(1);
  await conversation.getByRole('button', { name: '1 step', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Steps', exact: true }).getByRole('img', { name: 'Stopped', exact: true })).toBeVisible();
  await page.reload();
  await expect(conversation.getByText('Still typing when the agent stopped', { exact: true })).toBeVisible();
  await conversation.getByRole('button', { name: 'New conversation', exact: true }).click();
  await expect(conversation.getByRole('button', { name: 'Start Codex conversation' })).toBeVisible();
  await conversation.getByRole('button', { name: `Start ${agent} conversation` }).click();
  await expect(message).toHaveValue('Still typing when the agent stopped');
});

test('an ended conversation continues with the same agent and its earlier messages', async ({ page }) => {
  await startConversation(page, 'Claude');
  const conversation = conversationFor(page);
  await messageFor(page).fill('End the conversation');
  await conversation.getByRole('button', { name: 'Send' }).click();
  await expect(conversation.getByText('This conversation ended.', { exact: true })).toBeVisible();
  await page.reload();
  await conversation.getByRole('button', { name: 'Continue with Claude', exact: true }).click();
  await expect(conversation.getByText('This conversation ended.', { exact: true })).toHaveCount(0);
  await expect(conversation.getByText('End the conversation', { exact: true }).first()).toBeVisible();
  await messageFor(page).fill('Still there?');
  await expect(conversation.getByRole('button', { name: 'Send' })).toBeEnabled();
});

test('disconnecting the feed no longer says the agent is working', async ({ page }) => {
  await page.route('**/api/workspace/demo/conversation', (request) => request.fulfill({
    contentType: 'text/event-stream',
    body: `data: ${JSON.stringify({
      id: 'offline-example', agent: 'claude', agentName: 'Claude', status: 'working', turnId: 'earlier',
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
  await startConversation(page);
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
  await startConversation(page);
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
  await startConversation(page);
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

  // While working: Enter queues the message for after this turn instead of sending it.
  await message.fill('Next turn only');
  await message.focus();
  await page.keyboard.press('Enter');
  await expect(message).toHaveValue('');
  const queued = conversation.getByRole('region', { name: 'Queued messages' });
  await expect(queued.getByRole('listitem')).toHaveText(['Next turn only']);

  await conversation.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(conversation.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  await expect(queued.getByRole('status')).toHaveText('1 queued · Paused');
  await queued.getByRole('button', { name: 'Remove queued message 1' }).click();
  await expect(queued).toHaveCount(0);
  await expect(conversation.getByRole('article', { name: 'You' }).filter({ hasText: 'Next turn only' })).toHaveCount(0);
});

test('the Board\'s Close opens the conversation, not the CLI, and the menu brings the Board back, at 900 and 1100 px', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto('/#/workspaces/gamma/board');
  const board = page.getByRole('region', { name: 'Board', exact: true });
  // No Board / Split / Chat switch any more
  await expect(page.getByRole('group', { name: 'View mode', exact: true })).toHaveCount(0);

  // Close on the Board opens the app conversation, not the CLI terminal.
  await closeDestination(page).click();
  await expect(page).toHaveURL(/#\/workspaces\/gamma\/chat$/);
  await expect(conversationFor(page)).toBeVisible();
  await expect(page.getByRole('region', { name: 'CLI Chat', exact: true })).toHaveCount(0);

  // Back to the Board from the menu, then use Ask about this in the single-pane layout.
  await openPlace(page, 'Plan');
  await expect(board).toBeVisible();
  await page.locator('.board-overview-plane button.board-area').filter({ hasText: 'Drafts' }).click();
  await page.getByRole('option', { name: /Store the draft/ }).click();
  await page.getByRole('button', { name: 'Ask in chat about "Store the draft"', exact: true }).click();
  await expect(conversationFor(page)).toBeVisible();
  await expect(board).toBeHidden();

  await openPlace(page, 'Plan');
  await expect(page).toHaveURL(/#\/workspaces\/gamma\/board$/);
  await expect(board).toBeVisible();

  // At 1100px: the Board with the chat beside it; Close leaves the conversation (not the CLI); Review opened beside the
  // chat leaves by its own Back; Open terminal shows the CLI.
  await page.setViewportSize({ width: 1100, height: 700 });
  await boardWithChat(page);
  await closeDestination(page).click();
  await expect(page).toHaveURL(/#\/workspaces\/gamma\/chat$/);
  await expect(conversationFor(page)).toBeVisible();
  await expect(page.getByRole('region', { name: 'CLI Chat', exact: true })).toHaveCount(0);

  await page.getByRole('button', { name: /^Workspace actions/ }).click();
  await page.getByRole('menuitem', { name: /^Review/ }).click();
  const review = page.getByRole('region', { name: 'Review', exact: true });
  await expect(review).toBeVisible();
  await expect(conversationFor(page)).toBeVisible();
  await review.locator('button[title$="(Esc)"]').first().click();
  await expect(review).toBeHidden();
  await expect(conversationFor(page)).toBeVisible();

  await optionsFor(page).click();
  await page.getByRole('menuitem', { name: 'Open terminal' }).click();
  await expect(page.getByRole('region', { name: 'CLI Chat', exact: true })).toBeVisible();
  await openPlace(page, 'Plan');
  await expect(board).toBeVisible();
});

test('while the agent works, the status line explains queuing and Enter queues the message without losing it', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 700 });
  await startConversation(page);
  const conversation = conversationFor(page);
  const message = messageFor(page);

  await message.fill('Wait here');
  await conversation.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(conversation.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();

  const workingStatus = conversation.getByRole('status').filter({ hasText: 'Claude is working' });
  await expect(workingStatus).toHaveCount(1);
  // The agent's sign moves and a clock counts the turn; the sentence stays for screen readers.
  await expect(workingStatus).toHaveText(/^Read the draft storeClaude is working\d+s\. Write your next message now: Queue sends it after this turn\. Press Stop to interrupt\.$/);
  // The logo turns inside its tile; the tile itself stays still.
  const sign = workingStatus.locator('.agent-working-sign[data-motion="turn"] svg');
  await expect(sign).toHaveCSS('animation-name', 'agent-turn');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(sign).toHaveCSS('animation-name', 'none');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect(workingStatus.locator('[data-agent-working-elapsed]')).toHaveText(/^[1-9]\d*s$/, { timeout: 3_000 });
  const statusId = await workingStatus.getAttribute('id');
  expect(statusId).toBeTruthy();
  await expect(message).toHaveAttribute('aria-describedby', statusId!);

  await message.focus();
  await message.type('Draft while working');
  await page.keyboard.press('Shift+Enter');
  await message.type('Second line');
  await page.keyboard.press('Enter');
  await expect(message).toHaveValue('');
  const queued = conversation.getByRole('region', { name: 'Queued messages' });
  await expect(queued.getByRole('listitem')).toHaveText(['Draft while working\nSecond line']);
  await expect(conversation.getByRole('article', { name: 'You' }).filter({ hasText: 'Draft while working' })).toHaveCount(0);

  // Stop pauses what waits; resuming sends it once.
  await conversation.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(workingStatus).toHaveCount(0);
  await expect(message).not.toHaveAttribute('aria-describedby', /.+/);
  await expect(queued.getByRole('status')).toHaveText('1 queued · Paused');
  await queued.getByRole('button', { name: 'Resume queue' }).click();
  await expect(conversation.getByRole('article', { name: 'You' }).filter({ hasText: 'Draft while working' })).toHaveCount(1);
  await expect(queued).toHaveCount(0);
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
  const hint = conversation.getByText('Pick an agent to start. Your question goes into the message box; nothing is sent yet.');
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
  await page.setViewportSize({ width: 900, height: 700 });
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
  await expect(iconFor(page, 'Claude')).toHaveText('Claude');
  const message = messageFor(page);
  await expect(message).toHaveValue('About the plan step "Store the draft" in Drafts: ');
  await expect(conversation.getByRole('article', { name: 'You' })).toHaveCount(0);

  await conversation.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(conversation.getByText('The draft stays with the conversation.')).toBeVisible();
  await expect(conversation.getByRole('heading', { level: 2 })).toHaveText('Store the draft');
  await expect(iconFor(page, 'Claude')).toHaveText('Claude');
  await expect(page).toHaveURL(/#\/workspaces\/gamma\/chat$/);
});

const permissionFor = (page: Page) => conversationFor(page).getByRole('article', { name: /^Claude (?:asks|asked) to run a command$/ });

async function requestPermission(page: Page, prompt = 'Please run the tests', agent = 'Claude') {
  await startConversation(page, agent);
  await messageFor(page).fill(prompt);
  await conversationFor(page).getByRole('button', { name: 'Send' }).click();
}

test('a fresh Claude chat accepts workspace edits without a permission card', async ({ page }) => {
  await requestPermission(page, 'Please change the file');
  const conversation = conversationFor(page);
  await expect(conversation.getByText('Workspace edit accepted in acceptEdits mode.')).toBeVisible();
  await expect(conversation.getByRole('article', { name: /Claude (asks|asked) to change/ })).toHaveCount(0);
});

test.describe('chat permission', () => {
  test.use({ actionTimeout: 5_000 });

  test.afterEach(async ({ page }, testInfo) => {
    if (testInfo.status === testInfo.expectedStatus) return;
    const stop = conversationFor(page).getByRole('button', { name: 'Stop', exact: true });
    if (await stop.isVisible()) {
      await stop.click();
      await expect(modelFor(page)).toBeEnabled();
    }
  });

  test('shows all Codex file-change locations outside the workspace', async ({ page }) => {
    await requestPermission(page, 'Please change the file outside the workspace', 'Codex');
    const card = conversationFor(page).getByRole('article', { name: 'Codex asks to change 2 files' });
    await expect(card).toContainText(/outside-workspace[\\/]draft\.ts/);
    await expect(card).toContainText(/outside-workspace[\\/]draft\.test\.ts/);
    await card.getByRole('button', { name: 'Allow once' }).click();
    const answered = conversationFor(page).getByRole('article', { name: 'Codex asked to change 2 files' });
    await expect(answered.getByText('Allowed once.')).toBeVisible();
  });

  test('names a Claude MCP tool and allows it once', async ({ page }) => {
    await requestPermission(page, 'Please use the tool');
    const card = conversationFor(page).getByRole('article', { name: 'Claude asks to use a tool' });
    await expect(card).toContainText('slack: send_message');
    await expect(card).toContainText('channel: demo');
    await expect(card).toContainText('text: Draft ready for review');
    await expect(card).not.toContainText('{"channel"');
    await card.getByRole('button', { name: 'Allow once', exact: true }).click();
    const answered = conversationFor(page).getByRole('article', { name: 'Claude asked to use a tool' });
    await expect(answered.getByText('Allowed once.')).toBeVisible();
    await expect(conversationFor(page).getByText('It ran.', { exact: true })).toBeVisible();
  });

  test('shows the Codex sandbox grant duration before and after Allow', async ({ page }) => {
    await requestPermission(page, 'Please ask for more access', 'Codex');
    const card = conversationFor(page).getByRole('article', { name: 'Codex asks for more access' });
    await expect(card.getByText('Only for the rest of this answer.')).toBeVisible();
    await expect(card).toContainText('Read and write: /tmp/draft-cache');
    await expect(card).toContainText('Internet access');
    await expect(card).not.toContainText('Network access:');
    await expect(card.getByRole('button', { name: 'Allow once', exact: true })).toHaveCount(0);
    await card.getByRole('button', { name: 'Allow for this answer', exact: true }).click();
    const answered = conversationFor(page).getByRole('article', { name: 'Codex asked for more access' });
    await expect(answered.getByText('Allowed until Codex finishes this answer.')).toBeVisible();
    await expect(conversationFor(page).getByText('It ran.', { exact: true })).toBeVisible();
  });

  test('shows waiting status while a permission needs an answer', async ({ page }) => {
    await requestPermission(page);
    const conversation = conversationFor(page);
    const turnStatus = conversation.getByRole('status').filter({ hasText: /^Claude is (working|waiting)/ });
    await expect(turnStatus).toHaveText('Claude is waiting for your answer above.');
    await permissionFor(page).getByRole('button', { name: 'Deny' }).click();
    await expect(conversation.getByText('Claude is waiting for your answer above.')).toHaveCount(0);
  });

  test('keeps the permission card static on hover', async ({ page }) => {
    await requestPermission(page);
    const card = permissionFor(page);
    await card.hover({ position: { x: 5, y: 5 } });
    await expect(card).toHaveCSS('translate', 'none');
    await expect(card).toHaveCSS('box-shadow', 'none');
    await expect(card).not.toHaveCSS('cursor', 'pointer');
    await card.getByRole('button', { name: 'Deny' }).click();
    await expect(modelFor(page)).toBeEnabled();
  });

  test('allows one run and shows one result', async ({ page }) => {
    await requestPermission(page);
    const card = permissionFor(page);
    await expect(card.getByText('Claude asks to run a command')).toBeVisible();
    await expect(card.getByText('npm test -- sleep.test.ts', { exact: true })).toBeVisible();
    await expect(card.getByText('Only this once.')).toBeVisible();
    await card.getByRole('button', { name: 'Allow once' }).click();
    await expect(card.getByText('Claude asked to run a command')).toBeVisible();
    await expect(card.getByText('Allowed once.')).toBeVisible();
    await expect(messageFor(page)).toBeFocused();
    await expect(conversationFor(page).getByText('It ran.', { exact: true })).toBeVisible();
    await expect(conversationFor(page).getByText('Approved tool execution.', { exact: true })).toHaveCount(0);
  });

  test('denies the request and preserves the draft and focus', async ({ page }) => {
    await requestPermission(page);
    const message = messageFor(page);
    await message.fill('What about the restart case?');
    const card = permissionFor(page);
    await expect(card).toBeVisible();
    await expect(message).toBeFocused();
    await card.getByRole('button', { name: 'Deny' }).click();
    await expect(card.getByText('You said no. It did not run.')).toBeVisible();
    await expect(message).toHaveValue('What about the restart case?');
    await expect(message).toBeFocused();
    const conversation = conversationFor(page);
    await expect(conversation.getByText('It did not run.', { exact: true })).toBeVisible();
    await expect(conversation.getByText(/Denied\. That request didn't run/)).toHaveCount(0);
  });

  test('offers only Deny for a permanent-only request', async ({ page }) => {
    await requestPermission(page, 'permanent only');
    const card = permissionFor(page);
    await expect(card.getByText("Claude can't ask to be allowed just once, so nothing has run. You can tell Claude what to do instead.")).toBeVisible();
    await expect(card.getByRole('button', { name: 'Allow once' })).toHaveCount(0);
    await card.getByRole('button', { name: 'Deny' }).click();
    await expect(card.getByText('You said no. It did not run.')).toBeVisible();
  });

  test('stops a waiting request and returns to ready', async ({ page }) => {
    await requestPermission(page);
    const card = permissionFor(page);
    await expect(card.getByRole('button', { name: 'Allow once' })).toBeVisible();
    await conversationFor(page).getByRole('button', { name: 'Stop', exact: true }).click();
    await expect(card.getByText('Stopped before you answered. It did not run.')).toBeVisible();
    await expect(modelFor(page)).toBeEnabled();
  });

  test('restores a waiting request after reload and lets it be answered', async ({ page }) => {
    await requestPermission(page);
    const allow = permissionFor(page).getByRole('button', { name: 'Allow once' });
    await expect(allow).toBeVisible();
    await page.reload();
    await allow.click();
    await expect(permissionFor(page).getByText('Allowed once.')).toBeVisible();
    await expect(conversationFor(page).getByText('It ran.', { exact: true })).toBeVisible();
  });

  test('sends one answer on a double click', async ({ page }) => {
    let answers = 0;
    await page.route('**/api/workspace/demo/conversation', async (route) => {
      if (route.request().method() === 'POST' && route.request().postDataJSON().action === 'permission') {
        answers++;
        // Keep the first answer in flight through the second click.
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      await route.fallback();
    });
    await requestPermission(page);
    await permissionFor(page).getByRole('button', { name: 'Allow once' }).dblclick();
    await expect(conversationFor(page).getByText('It ran.', { exact: true })).toHaveCount(1);
    expect(answers).toBe(1);
  });
});

const questionFor = (page: Page, agent: 'Claude' | 'Codex' = 'Claude') =>
  conversationFor(page).getByRole('article', { name: new RegExp(`^${agent} (?:asks|asked)$`) });

async function requestQuestion(page: Page, prompt: string, agent: 'Claude' | 'Codex' = 'Claude') {
  await startConversation(page, agent);
  await messageFor(page).fill(prompt);
  await conversationFor(page).getByRole('button', { name: 'Send' }).click();
}

test.describe('chat question', () => {
  test.use({ actionTimeout: 5_000 });

  test.afterEach(async ({ page }, testInfo) => {
    if (testInfo.status === testInfo.expectedStatus) return;
    const stop = conversationFor(page).getByRole('button', { name: 'Stop', exact: true });
    if (await stop.isVisible()) {
      await stop.click();
      await expect(modelFor(page)).toBeEnabled();
    }
  });

  test('single choice answers with one click, shows ✓ label, preserves draft and focus', async ({ page }) => {
    await requestQuestion(page, 'Please ask me');
    const conversation = conversationFor(page);
    const message = messageFor(page);
    await message.fill('Keep this draft');
    const card = questionFor(page);
    await expect(card.getByText('Claude asks', { exact: true })).toBeVisible();
    await expect(card.getByText('Which storage backend should we use?')).toBeVisible();
    const turnStatus = conversation.getByRole('status').filter({ hasText: /^Claude is (working|waiting)/ });
    await expect(turnStatus).toHaveText('Claude is waiting for your answer above.');
    await expect(message).toBeFocused();

    await card.getByRole('button', { name: 'SQLite', exact: true }).click();
    await expect(card.getByText('Claude asked', { exact: true })).toBeVisible();
    await expect(card.getByText('✓ SQLite', { exact: true })).toBeVisible();
    await expect(card.getByRole('button', { name: 'SQLite', exact: true })).toHaveCount(0);
    await expect(conversation.getByText('You chose sqlite.', { exact: true })).toBeVisible();
    await expect(message).toHaveValue('Keep this draft');
    await expect(message).toBeFocused();
  });

  test('form checks required field, ignores Enter in multi-field input, sends both values and shows them', async ({ page }) => {
    await requestQuestion(page, 'Please ask a form');
    const conversation = conversationFor(page);
    const message = messageFor(page);
    await message.fill('Form draft');
    const card = questionFor(page);
    await expect(card.getByText('Configure the test run before I start.')).toBeVisible();

    await card.getByRole('button', { name: 'Send answer', exact: true }).click();
    const branchInput = card.getByRole('textbox', { name: /Branch name/ });
    await expect(branchInput).toBeFocused();
    await expect(card.getByRole('alert')).toBeVisible();
    await expect(card.getByRole('button', { name: 'Send answer', exact: true })).toBeVisible();

    await branchInput.fill('feat/chat');
    await branchInput.press('Enter');
    await expect(card.getByRole('button', { name: 'Send answer', exact: true })).toBeVisible();

    await card.getByRole('checkbox', { name: 'Linux' }).click();
    await card.getByRole('checkbox', { name: 'macOS' }).click();
    await card.getByRole('button', { name: 'Send answer', exact: true }).click();

    await expect(card.getByRole('status')).toContainText('✓ Branch name: feat/chat');
    await expect(card.getByRole('status')).toContainText('Targets: Linux, macOS');
    await expect(conversation.getByText('You chose branch: feat/chat; targets: linux, macos.', { exact: true })).toBeVisible();
    await expect(message).toHaveValue('Form draft');
    await expect(message).toBeFocused();
  });

  test('Other text is sent for a choice plus custom answer question', async ({ page }) => {
    await requestQuestion(page, 'Please ask other');
    const conversation = conversationFor(page);
    const message = messageFor(page);
    await message.fill('Other draft');
    const card = questionFor(page);
    await expect(card.getByRole('button', { name: /Vitest/ })).toBeVisible();
    await expect(card.getByRole('button', { name: /Playwright/ })).toBeVisible();

    const otherInput = card.getByRole('textbox', { name: /Other/ });
    await otherInput.fill('Node test runner');
    await card.getByRole('button', { name: 'Send answer', exact: true }).click();

    await expect(card.getByText('✓ Node test runner', { exact: true })).toBeVisible();
    await expect(conversation.getByText('You chose Node test runner.', { exact: true })).toBeVisible();
    await expect(message).toHaveValue('Other draft');
    await expect(message).toBeFocused();
  });

  test('Skip shows You skipped this question. and preserves draft', async ({ page }) => {
    await requestQuestion(page, 'Please ask me');
    const conversation = conversationFor(page);
    const message = messageFor(page);
    await message.fill('Skip draft');
    const card = questionFor(page);
    await card.getByRole('button', { name: 'Skip', exact: true }).click();

    await expect(card.getByText('You skipped this question.', { exact: true })).toBeVisible();
    await expect(conversation.getByText('Skipped.', { exact: true })).toBeVisible();
    await expect(message).toHaveValue('Skip draft');
    await expect(message).toBeFocused();
  });

  test('nested schema offers only Skip', async ({ page }) => {
    await requestQuestion(page, 'Please ask nested');
    const conversation = conversationFor(page);
    const message = messageFor(page);
    await message.fill('Nested draft');
    const card = questionFor(page);
    await expect(card.getByText("This question can't be answered here. Skip it, then write your answer in the message box.")).toBeVisible();
    await expect(card.getByRole('button', { name: 'Send answer' })).toHaveCount(0);
    await card.getByRole('button', { name: 'Skip', exact: true }).click();

    await expect(card.getByText('You skipped this question.', { exact: true })).toBeVisible();
    await expect(conversation.getByText('Skipped.', { exact: true })).toBeVisible();
    await expect(message).toHaveValue('Nested draft');
  });

  test('Stop while waiting shows Stopped before you answered.', async ({ page }) => {
    await requestQuestion(page, 'Please ask me');
    const message = messageFor(page);
    await message.fill('Stop draft');
    const card = questionFor(page);
    await expect(card.getByRole('button', { name: 'SQLite', exact: true })).toBeVisible();
    await conversationFor(page).getByRole('button', { name: 'Stop', exact: true }).click();

    await expect(card.getByText('Stopped before you answered.', { exact: true })).toBeVisible();
    await expect(modelFor(page)).toBeEnabled();
    await expect(message).toHaveValue('Stop draft');
  });

  test('reload while waiting keeps the question answerable', async ({ page }) => {
    await requestQuestion(page, 'Please ask me');
    const message = messageFor(page);
    await message.fill('Reload draft');
    const choice = questionFor(page).getByRole('button', { name: 'PostgreSQL', exact: true });
    await expect(choice).toBeVisible();
    await page.reload();

    await choice.click();
    await expect(questionFor(page).getByText('✓ PostgreSQL', { exact: true })).toBeVisible();
    await expect(conversationFor(page).getByText('You chose postgres.', { exact: true })).toBeVisible();
    await expect(message).toHaveValue('Reload draft');
  });

  test('sends one answer on a double click', async ({ page }) => {
    let answers = 0;
    await page.route('**/api/workspace/demo/conversation', async (route) => {
      if (route.request().method() === 'POST' && route.request().postDataJSON().action === 'answer') {
        answers++;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      await route.fallback();
    });
    await requestQuestion(page, 'Please ask me');
    await questionFor(page).getByRole('button', { name: 'In-memory', exact: true }).dblclick();
    await expect(conversationFor(page).getByText('You chose memory.', { exact: true })).toHaveCount(1);
    expect(answers).toBe(1);
  });

  test('withdrawn question settles immediately without ✓ while the turn continues', async ({ page }) => {
    await requestQuestion(page, 'Please ask withdraw', 'Codex');
    const conversation = conversationFor(page);
    const card = questionFor(page, 'Codex');

    await expect(card.getByText('Confirm the optional cleanup?')).toBeVisible();
    await expect(card.getByText('The question was withdrawn.', { exact: true })).toBeVisible();
    await expect(conversation.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
    await expect(card.getByRole('button', { name: 'Run cleanup', exact: true })).toHaveCount(0);
    await expect(card.getByText(/✓/)).toHaveCount(0);
    await expect(conversation.getByText('Continuing without waiting for an answer.', { exact: true })).toBeVisible();
    await expect(modelFor(page)).toBeEnabled();
    await expect(card.getByText('The question was withdrawn.', { exact: true })).toBeVisible();
  });

  test('secret question masks input, shows ✓ Answer sent, and never exposes the secret after reload', async ({ page }) => {
    const secretValue = 'top-secret-token-42';
    await requestQuestion(page, 'Please ask secret', 'Codex');
    const conversation = conversationFor(page);
    const card = questionFor(page, 'Codex');
    const secretInput = card.getByLabel(/API token/);
    await expect(secretInput).toBeVisible();
    await expect(secretInput).toHaveAttribute('type', 'password');

    await secretInput.fill(secretValue);
    await card.getByRole('button', { name: 'Send answer', exact: true }).click();

    await expect(card.getByText('✓ Answer sent', { exact: true })).toBeVisible();
    await expect(conversation.getByText(`Secret received (${secretValue.length} chars).`, { exact: true })).toBeVisible();
    await expect(conversation).not.toContainText(secretValue);

    await page.reload();
    await expect(questionFor(page, 'Codex').getByText('✓ Answer sent', { exact: true })).toBeVisible();
    await expect(conversationFor(page)).not.toContainText(secretValue);
  });

  test('schema rules show inline errors next to refused fields and accept fixed values', async ({ page }) => {
    await requestQuestion(page, 'Please ask rules');
    const conversation = conversationFor(page);
    const card = questionFor(page);
    const branchInput = card.getByRole('textbox', { name: /Branch name/ });
    const emailInput = card.getByRole('textbox', { name: /Contact email/ });

    await branchInput.fill('main');
    await emailInput.fill('not-an-email');
    await card.getByRole('button', { name: 'Send answer', exact: true }).click();

    await expect(branchInput).toBeFocused();
    await expect(branchInput).toHaveAttribute('aria-invalid', 'true');
    await expect(emailInput).toHaveAttribute('aria-invalid', 'true');
    await expect(card.getByRole('alert')).toHaveCount(2);
    await expect(card.getByRole('button', { name: 'Send answer', exact: true })).toBeVisible();

    await branchInput.fill('feat/fix1');
    await card.getByRole('button', { name: 'Send answer', exact: true }).click();
    await expect(emailInput).toBeFocused();
    await expect(card.getByRole('alert')).toHaveCount(1);

    await emailInput.fill('dev@example.com');
    await card.getByRole('button', { name: 'Send answer', exact: true }).click();

    await expect(card.getByRole('status')).toContainText('✓ Branch name: feat/fix1');
    await expect(card.getByRole('status')).toContainText('Contact email: dev@example.com');
    await expect(conversation.getByText('You chose branch: feat/fix1; contact: dev@example.com.', { exact: true })).toBeVisible();
  });

  test('choosing a Claude option selects it without closing the card so a note can be added', async ({ page }) => {
    await requestQuestion(page, 'Please ask other');
    const conversation = conversationFor(page);
    const card = questionFor(page);
    const vitest = card.getByRole('button', { name: /Vitest/ });
    const otherInput = card.getByRole('textbox', { name: /Other/ });

    await vitest.click();
    await expect(vitest).toHaveAttribute('aria-pressed', 'true');
    await expect(otherInput).toBeVisible();
    await expect(card.getByRole('button', { name: 'Send answer', exact: true })).toBeVisible();

    await otherInput.fill('run in watch mode');
    await card.getByRole('button', { name: 'Send answer', exact: true }).click();

    await expect(card.getByRole('status')).toContainText('✓ Test runner: Vitest');
    await expect(card.getByRole('status')).toContainText('Other: run in watch mode');
    await expect(conversation.getByText('You chose question_0: Vitest; question_0_custom: run in watch mode.', { exact: true })).toBeVisible();
  });

  test('Claude multi-select with Other sends chosen options and custom text together', async ({ page }) => {
    await requestQuestion(page, 'Please ask multi other');
    const conversation = conversationFor(page);
    const card = questionFor(page);

    await card.getByRole('checkbox', { name: 'Linux' }).click();
    await card.getByRole('checkbox', { name: 'macOS' }).click();
    await card.getByRole('textbox', { name: /Other/ }).fill('FreeBSD');
    await card.getByRole('button', { name: 'Send answer', exact: true }).click();

    await expect(card.getByRole('status')).toContainText('✓ Platforms: Linux, macOS');
    await expect(card.getByRole('status')).toContainText('Other: FreeBSD');
    await expect(conversation.getByText('You chose question_0: Linux, macOS; question_0_custom: FreeBSD.', { exact: true })).toBeVisible();
  });

  test('Codex None of the above with note sends both values together', async ({ page }) => {
    await requestQuestion(page, 'Please ask codex other', 'Codex');
    const conversation = conversationFor(page);
    const card = questionFor(page, 'Codex');

    await card.getByRole('radio', { name: /None of the above/ }).click();
    await card.getByRole('textbox', { name: /Additional answer or note/ }).fill('DuckDB');
    await card.getByRole('button', { name: 'Send answer', exact: true }).click();

    await expect(card.getByRole('status')).toContainText('✓ Which database should we migrate first?: None of the above');
    await expect(card.getByRole('status')).toContainText('Additional answer or note: DuckDB');
    await expect(conversation.getByText('You chose q1: None of the above; q1_note: DuckDB.', { exact: true })).toBeVisible();
  });

  test('date-time field prefills default and submits RFC 3339 accepted by the server', async ({ page }) => {
    await requestQuestion(page, 'Please ask datetime');
    const conversation = conversationFor(page);
    const card = questionFor(page);
    const input = card.getByLabel(/Deploy at/);
    await expect(input).toHaveAttribute('type', 'datetime-local');
    await expect(input).toHaveValue(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);

    await input.fill('2026-12-15T09:45');
    await card.getByRole('button', { name: 'Send answer', exact: true }).click();

    await expect(card.getByRole('status')).toContainText(/^✓ 2026-12-15T09:45:00(?:Z|[+-]\d{2}:\d{2})$/);
    await expect(conversation.getByText(/^You chose 2026-12-15T09:45:00(?:Z|[+-]\d{2}:\d{2})\.$/)).toBeVisible();
  });

  test('server 400 field refusal renders inline and focuses the field on single-choice cards', async ({ page }) => {
    let refusedOnce = false;
    await page.route('**/api/workspace/demo/conversation', async (route) => {
      if (
        !refusedOnce
        && route.request().method() === 'POST'
        && route.request().postDataJSON().action === 'answer'
      ) {
        refusedOnce = true;
        await route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Server refused this choice.', field: 'storage' }),
        });
        return;
      }
      await route.fallback();
    });
    await requestQuestion(page, 'Please ask me');
    const card = questionFor(page);
    const sqlite = card.getByRole('button', { name: 'SQLite', exact: true });
    await sqlite.click();

    await expect(card.getByRole('alert')).toHaveText('Server refused this choice.');
    await expect(sqlite).toBeFocused();

    await sqlite.click();
    await expect(card.getByText('✓ SQLite', { exact: true })).toBeVisible();
    await expect(card.getByRole('alert')).toHaveCount(0);
  });
});

test('shows the reported mode beside effort, updates it, and hides an unlisted mode', async ({ page }) => {
  await startConversation(page);
  const conversation = conversationFor(page);
  const mode = conversation.getByRole('combobox', { name: 'What Claude may do without asking' });
  await expect(mode).toHaveText('Accept workspace edits');
  await expect(iconFor(page, 'Claude')).not.toHaveAccessibleName(/memory/);
  await send(page, 'Report Auto mode');
  await expect(mode).toHaveText('Auto');
  await expect(conversation.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
  await send(page, 'Report an unlisted mode');
  await expect(mode).toHaveCount(0);
  await expect(iconFor(page, 'Claude')).not.toHaveAccessibleName(/memory/);
});

test('two agents build at the same time, each with a permission of its own', async ({ page }) => {
  await startConversation(page);
  const conversation = conversationFor(page);
  const sendButton = conversation.getByRole('button', { name: 'Send', exact: true });
  await expect(iconFor(page, 'Claude')).toHaveAttribute('data-access', 'Can edit');

  await conversation.getByRole('button', { name: 'Add an agent' }).click();
  await page.getByRole('list', { name: 'Agents to add' }).getByText('Codex', { exact: true }).click();
  await page.getByRole('button', { name: 'Asks first', exact: true }).click();
  await page.getByRole('button', { name: 'Bring into chat' }).click();
  await expect(iconFor(page, 'Codex')).toHaveAttribute('data-access', 'Asks first');
  await expect(page.getByRole('list', { name: 'Agents to add' })).toHaveCount(0);
  await expect(iconFor(page, 'Claude')).toHaveAttribute('data-access', 'Can edit');

  // Codex gets its part while Claude is still busy with its own.
  await chooseAgent(page, 'Claude');
  await messageFor(page).fill('Wait here');
  await sendButton.click();
  await expect(conversation.getByRole('status').filter({ hasText: 'Claude is working' })).toBeVisible();
  await chooseAgent(page, 'Codex');
  await messageFor(page).fill('Please change the file');
  await sendButton.click();
  const request = conversation.getByRole('article', { name: /^Codex asks to change/ });
  await request.getByRole('button', { name: 'Let Codex edit' }).click();
  await expect(conversation.getByRole('article', { name: /^Codex asked to change/ }).getByText('Allowed once.')).toBeVisible();

  // Its answer ends, the new permission counts, and it changes a file without asking. Claude kept working and kept its own.
  await expect(iconFor(page, 'Codex')).toHaveAttribute('data-access', 'Can edit');
  await messageFor(page).fill('Please change the file');
  await sendButton.click();
  await expect(conversation.getByText(/^Workspace edit accepted in /)).toBeVisible();
  await expect(conversation.getByRole('article', { name: /^Codex (?:asks|asked) to change/ })).toHaveCount(1);
  await expect(conversation.getByRole('status').filter({ hasText: 'Claude is working' })).toBeVisible();
  await expect(iconFor(page, 'Claude')).toHaveAttribute('data-access', 'Can edit');
  await conversation.getByRole('button', { name: 'Stop Claude' }).click();
  await expect(conversation.getByRole('button', { name: 'Stop Claude' })).toHaveCount(0);
});

test('the mode menu lists what the agent offers, warns at full access, and changes only the mode', async ({ page }) => {
  await startConversation(page);
  const conversation = conversationFor(page);
  const mode = conversation.getByRole('combobox', { name: 'What Claude may do without asking' });
  const effort = conversation.getByRole('combobox', { name: 'Effort for Claude' });
  await mode.click();
  await expect(page.getByRole('option')).toHaveText(['Ask before edits', 'Accept workspace edits', 'Auto', /^Bypass permissions/]);
  const full = page.getByRole('option', { name: /Bypass permissions/ });
  await expect(full).toContainText('Runs commands and changes files without asking');
  await full.click();
  await expect(mode).toHaveText('Bypass permissions');
  await expect(mode).toHaveClass(/text-destructive/);
  await expect(effort).toHaveText('High');
  await expect(modelFor(page)).toHaveText('Opus 5.5');
  await mode.click();
  await page.getByRole('option', { name: 'Auto', exact: true }).click();
  await expect(mode).toHaveText('Auto');
  await expect(mode).not.toHaveClass(/text-destructive/);
});

test('messages written while the agent works wait in order, can be edited, sent now, or paused by Stop', async ({ page }) => {
  await startConversation(page);
  const conversation = conversationFor(page);
  const you = conversation.getByRole('article', { name: 'You' });
  await send(page, 'Wait here');
  const queueButton = conversation.getByRole('button', { name: 'Queue', exact: true });
  await expect(queueButton).toBeVisible();
  await messageFor(page).fill('Reply after a moment');
  await messageFor(page).press('Enter');
  const queued = conversation.getByRole('region', { name: 'Queued messages' });
  await expect(queued.getByRole('status')).toHaveText('1 queued · Will send in order after this turn');
  await expect(messageFor(page)).toHaveValue('');
  await messageFor(page).fill('A second thought');
  await queueButton.click();
  await expect(queued.getByRole('listitem')).toHaveText(['Reply after a moment', 'A second thought']);

  await queued.getByRole('button', { name: 'Edit queued message 2' }).click();
  const editor = queued.getByRole('textbox', { name: 'Edit queued message 2' });
  await expect(editor).toBeFocused();
  await expect(queued.getByRole('status')).toHaveText('2 queued · Paused');
  await editor.fill('A better second thought');
  await queued.getByRole('button', { name: 'Save' }).click();
  await expect(queued.getByRole('listitem').nth(1)).toHaveText('A better second thought');
  await expect(queued.getByRole('status')).toHaveText('2 queued · Will send in order after this turn');

  await queued.getByRole('button', { name: 'Send now (stops this turn)' }).first().click();
  await expect(queued.getByText('Stop this turn and send this instead?')).toBeVisible();
  // The message box grew with the question: the newest line still shows in full above it.
  await expect(conversation.getByRole('status').filter({ hasText: 'Claude is working' })).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  await expect(queued.getByText('Stop this turn and send this instead?')).toHaveCount(0);
  await queued.getByRole('button', { name: 'Send now (stops this turn)' }).first().click();
  await queued.getByRole('button', { name: 'Stop and send' }).click();
  await expect(you).toHaveCount(3, { timeout: 10_000 });
  await expect(you.nth(1)).toContainText('Reply after a moment');
  await expect(you.nth(2)).toContainText('A better second thought');
  await expect(queued).toHaveCount(0);
  await expect(conversation.getByRole('button', { name: 'Send', exact: true })).toBeVisible({ timeout: 10_000 });

  await send(page, 'Wait here');
  await messageFor(page).fill('Held by Stop');
  await queueButton.click();
  await conversation.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(queued.getByRole('status')).toHaveText('1 queued · Paused');
  await expect(queued.getByRole('button', { name: 'Resume queue' })).toBeVisible();
  await queued.getByRole('button', { name: 'Remove queued message 1' }).click();
  await expect(queued).toHaveCount(0);
  await expect(you).toHaveCount(4);
});

test('a message still waiting when the conversation ends goes back to the message box', async ({ page }) => {
  await startConversation(page);
  const conversation = conversationFor(page);
  await send(page, 'End the conversation later');
  await messageFor(page).fill('Never sent');
  await conversation.getByRole('button', { name: 'Queue', exact: true }).click();
  const queued = conversation.getByRole('region', { name: 'Queued messages' });
  await expect(queued.getByRole('status')).toHaveText('1 queued · Not sent: the conversation ended', { timeout: 10_000 });
  await expect(queued.getByRole('button', { name: /Edit|Send now/ })).toHaveCount(0);
  await queued.getByRole('button', { name: 'Back to the message box' }).click();
  await expect(queued).toHaveCount(0);
  await expect(conversation.getByText('Never sent', { exact: true })).toBeVisible();
  await conversation.getByRole('button', { name: 'New conversation', exact: true }).click();
  await conversation.getByRole('button', { name: 'Start Claude conversation' }).click();
  await expect(messageFor(page)).toHaveValue('Never sent');
});

test('a turn is one quiet line, and its steps, with the failed one and its command, open beside the chat', async ({ page }) => {
  await startConversation(page);
  const conversation = conversationFor(page);
  const steps = page.getByRole('region', { name: 'Steps', exact: true });
  await send(page, 'Look around');
  await expect(conversation.getByText('The draft is saved in the store. One test fails.')).toBeVisible();
  const line = conversation.getByRole('button', { name: '5 steps', exact: true });
  await expect(line).toHaveAttribute('aria-expanded', 'false');
  // Nothing of the commands is in the chat, also not the one that failed.
  await expect(conversation.getByText(/npm test|Run the tests|failed/)).toHaveCount(0);
  await messageFor(page).fill('Half a thought');
  await line.click();
  await expect(steps.getByText(/5 steps · 1 failed/)).toBeVisible();
  await expect(steps.getByRole('listitem')).toHaveCount(4);
  await expect(steps.getByRole('img', { name: 'Failed', exact: true })).toHaveCount(1);
  await steps.getByRole('button', { name: /Read 3 files/ }).click();
  await expect(steps.getByText('src/chat/store.ts', { exact: true })).toBeVisible();
  // The row has the agent's own words; the command is behind it.
  await expect(steps.getByText('cd app && npm test 2>&1 | tail -40', { exact: true })).toHaveCount(0);
  await steps.getByRole('button', { name: /Run the tests/ }).click();
  await expect(steps.getByText('cd app && npm test 2>&1 | tail -40', { exact: true })).toBeVisible();
  await expect(steps.getByRole('region', { name: 'Output', exact: true })).toHaveText('✗ keeps the draft\nTests  1 failed | 11 passed (12)');
  await expect(conversation.getByText(/11 passed/)).toHaveCount(0);
  // Pressing the line again closes the steps. The chat was alone before, so it is again.
  await line.click();
  await expect(page).toHaveURL(/#\/workspaces\/demo\/chat$/);
  await expect(steps).toHaveCount(0);
  await expect(messageFor(page)).toHaveValue('Half a thought');
});

test('a test run shows how it came out, and while it runs how long the same one took before', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await startConversation(page);
  const conversation = conversationFor(page);
  const steps = page.getByRole('region', { name: 'Steps', exact: true });
  const goOn = () => conversation.getByRole('button', { name: 'Allow once' }).click();
  await send(page, 'Run the slow tests');
  await conversation.getByRole('button', { name: '1 step', exact: true }).click();
  const row = steps.getByRole('button', { name: /Run the slow tests/ });
  // Under a second is no time worth keeping. An earlier chat of this workspace can have run them too.
  await expect(row).toHaveText(/(?:tests|· )(?:[2-9]s|[1-5]\ds|\d+m \d\ds)$/);
  for (let i = 0; i < 3; i += 1) await goOn();
  await expect(row).toHaveText(/80 passed · (?:\d+m )?\d+s$/);
  await expect(conversation.getByText('80 passed')).toHaveCount(0);

  await send(page, 'Run the slow tests');
  await expect(conversation.getByRole('button', { name: 'Allow once' })).toBeVisible();
  await conversation.getByRole('button', { name: '1 step', exact: true }).last().click();
  await expect(row).toHaveText(/last time (?:\d+m )?\d+s · (?:\d+m )?\d+s$/);
  if (process.env.CONVERSATION_TEST_SCRATCH) await page.screenshot({ path: join(process.env.CONVERSATION_TEST_SCRATCH, 'tests-running.png'), animations: 'disabled' });
  // With little room the time that counts stays.
  await page.setViewportSize({ width: 420, height: 800 });
  await expect(row.getByText(/last time/)).toBeHidden();
  await expect(row.getByText(/^(?:\d+m )?\d+s$/)).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });
  for (let i = 0; i < 3; i += 1) await goOn();
  await expect(row).toHaveText(/80 passed · (?:\d+m )?\d+s$/);

  await send(page, 'Look around');
  await expect(conversation.getByText('The draft is saved in the store. One test fails.')).toBeVisible();
  await conversation.getByRole('button', { name: '5 steps', exact: true }).click();
  await expect(steps.getByRole('button', { name: /Run the tests/ })).toHaveText('Run the tests1 failed · 11 passed');
  if (process.env.CONVERSATION_TEST_SCRATCH) await page.screenshot({ path: join(process.env.CONVERSATION_TEST_SCRATCH, 'tests-failed.png'), animations: 'disabled' });
});

test('a command the agent leaves running is said in the chat and shown as running, until it ends with its own result', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await startConversation(page);
  const conversation = conversationFor(page);
  const steps = page.getByRole('region', { name: 'Steps', exact: true });
  await send(page, 'Leave commands running');
  await expect(conversation.getByText('Both are started.')).toBeVisible();
  await expect(conversation.getByText('2 commands are still running', { exact: true })).toBeVisible();
  await conversation.getByRole('button', { name: '2 steps', exact: true }).click();
  await expect(steps.getByRole('img', { name: 'Running', exact: true })).toHaveCount(2);
  await steps.getByRole('button', { name: /Start the web app.*in the background/ }).click();
  await expect(steps.getByText('No output yet. It can come only when the command ends.')).toBeVisible();
  await steps.getByRole('button', { name: /npm run watch.*in the background/ }).click();
  await expect(steps.getByRole('region', { name: 'Output', exact: true })).toHaveText('watching');
  if (process.env.CONVERSATION_TEST_SCRATCH) await page.screenshot({ path: join(process.env.CONVERSATION_TEST_SCRATCH, 'left-running.png') });

  await send(page, 'End the commands');
  await expect(conversation.getByText('Both ended.')).toBeVisible();
  await expect(conversation.getByText(/still running/)).toHaveCount(0);
  await expect(steps.getByRole('img', { name: 'Running', exact: true })).toHaveCount(0);
  await expect(steps.getByRole('img', { name: 'Failed', exact: true })).toHaveCount(1);
  await expect(steps.getByRole('img', { name: 'Done', exact: true })).toHaveCount(1);
  await expect(steps.getByText('in the background')).toHaveCount(0);
  await expect(steps.getByText(/port 5173 is taken/)).toBeVisible();
  if (process.env.CONVERSATION_TEST_SCRATCH) await page.screenshot({ path: join(process.env.CONVERSATION_TEST_SCRATCH, 'left-running-ended.png') });
});

test('the chat and the menu say that the agent waits for CI and how far it is, also after its answer', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript(() => localStorage.setItem('ctxspace_sidebar_docked_v1', 'true'));
  const pr = { repo: 'app', number: 733, title: 'Compare test runs in one folder', state: 'OPEN', url: 'https://github.com/o/app/pull/733' };
  await page.route(/\/api\/workspace\/demo\/pull-requests(\?.*)?$/, (route) => route.fulfill({ json: { pullRequests: [pr], notes: [], pending: false, seen: [] } }));
  await page.route('**/api/workspace/demo/pull-requests/app/733', (route) => route.fulfill({ json: {
    ...pr, hostRepo: 'o/app', draft: false, head: 'fix', base: 'main', headSha: 'abc', commits: 1, additions: 1, deletions: 0, mergedAt: null,
    mergeable: 'MERGEABLE', mergeState: 'BLOCKED', reviewDecision: null, mergeMethod: 'merge', files: [], filesMore: 0, threads: [], threadsMore: 0, reviews: [],
    checks: Array.from({ length: 16 }, (_, index) => ({ group: 'CI', name: `check ${index}`, state: index < 12 ? 'success' : 'pending' })), checksMore: 0, at: new Date().toISOString(),
  } }));
  const shot = async (name: string) => {
    if (process.env.CONVERSATION_TEST_SCRATCH) await page.screenshot({ path: join(process.env.CONVERSATION_TEST_SCRATCH, `${name}.png`), animations: 'disabled' });
  };
  await startConversation(page);
  const conversation = conversationFor(page);
  const checks = conversation.getByRole('button', { name: 'Show pull request #733: 12 of 16 checks passed' });
  // On the conversation, and on the row of its workspace.
  const waitsInMenu = page.getByRole('navigation', { name: 'This work' }).getByTitle('Waiting for CI', { exact: true });
  await send(page, 'Watch the checks');
  await expect(conversation.locator('[data-agent-working-step]')).toHaveText('Waiting for CI on #733');
  await expect(checks).toBeVisible();
  await expect(waitsInMenu).toHaveCount(2);
  await expect(conversation.getByRole('article', { name: 'You' }).locator('time')).toHaveText(/\d/);
  await shot('waits-for-ci');
  await conversation.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(waitsInMenu).toHaveCount(0);

  await send(page, 'Leave the checks watched');
  await expect(conversation.getByText('I will merge it when the checks pass.')).toBeVisible();
  await expect(conversation.locator('[data-steps-line]').last()).toContainText('Waiting for CI on #733');
  await expect(waitsInMenu).toHaveCount(2);
  await shot('waits-for-ci-after-answer');
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize({ width: 420, height: 800 });
  await shot('waits-for-ci-narrow');
  await page.setViewportSize({ width: 1280, height: 800 });
  await checks.click();
  await expect(page).toHaveURL(/\/pulls/);
});

test('what the agent does by itself when its command ends is a turn of its own, with its own steps', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await startConversation(page);
  const conversation = conversationFor(page);
  await send(page, 'Build and go on');
  await expect(conversation.getByText('The build is started.')).toBeVisible();
  await expect(conversation.getByText('The build is done.')).toBeVisible();
  // It can ask in a turn of its own too, and goes on with the answer.
  await conversation.getByRole('button', { name: 'Allow once' }).click();
  await expect(conversation.getByText('It looks right.')).toBeVisible();
  await expect(conversation.getByText('a notice')).toHaveCount(0);
  await expect(conversation.getByRole('button', { name: '1 step', exact: true })).toHaveCount(2);
  await expect(conversation.getByText(/still running/)).toHaveCount(0);
  if (process.env.CONVERSATION_TEST_SCRATCH) await page.screenshot({ path: join(process.env.CONVERSATION_TEST_SCRATCH, 'follow-up.png'), animations: 'disabled' });
  await send(page, 'Look around');
  await expect(conversation.getByText(/One test fails/)).toBeVisible();
});

test('the output of a running command shows while it runs, follows its end until someone scrolls up, and is still there after a reload', async ({ page }) => {
  await startConversation(page);
  const conversation = conversationFor(page);
  const steps = page.getByRole('region', { name: 'Steps', exact: true });
  const output = steps.getByRole('region', { name: 'Output', exact: true });
  const running = steps.getByRole('img', { name: 'Running', exact: true });
  const fromEnd = () => output.evaluate((box) => box.scrollHeight - box.clientHeight - box.scrollTop);
  // The scripted command goes on when it is allowed to.
  const goOn = () => conversation.getByRole('button', { name: 'Allow once' }).click();
  await send(page, 'Run the slow tests');
  await conversation.getByRole('button', { name: '1 step', exact: true }).click();
  await steps.getByRole('button', { name: /Run the slow tests/ }).click();
  await expect(steps.getByText('No output yet.', { exact: true })).toBeVisible();
  await goOn();
  await expect(output).toContainText('✓ test 40');
  await expect(running).toBeVisible();
  expect(await output.evaluate((box) => box.scrollHeight > box.clientHeight)).toBe(true);
  await expect.poll(fromEnd).toBeLessThan(2);
  await goOn();
  await expect(output).toContainText('✓ test 60');
  await expect.poll(fromEnd).toBeLessThan(2);
  // Someone who reads further up is left there.
  await output.hover();
  await page.mouse.wheel(0, -10_000);
  await expect.poll(() => output.evaluate((box) => box.scrollTop)).toBe(0);
  await goOn();
  await expect(output).toContainText('✓ test 80');
  await expect(steps.getByRole('img', { name: 'Done', exact: true })).toBeVisible();
  expect(await output.evaluate((box) => box.scrollTop)).toBe(0);
  await expect(steps.getByRole('listitem')).toHaveCount(1);
  await page.reload();
  await steps.getByRole('button', { name: /Run the slow tests/ }).click();
  await expect(output).toContainText('✓ test 80');
});

test('helpers show among the steps of the agent that started them, and each opens to its own steps in the same place', async ({ page }) => {
  await startConversation(page);
  const conversation = conversationFor(page);
  const steps = page.getByRole('region', { name: 'Steps', exact: true });
  const list = steps.getByRole('list', { name: 'Steps', exact: true });
  const back = steps.getByRole('button', { name: 'All steps', exact: true });
  const row = (name: string) => list.getByRole('button', { name: new RegExp(name) });
  const allow = conversation.getByRole('button', { name: 'Allow once', exact: true });
  await send(page, 'Ask three helpers');

  // The chat keeps to one line, and the request of a helper is asked there.
  await expect(allow).toBeVisible();
  await expect(conversation.getByText('Claude is waiting for your answer above.', { exact: true })).toBeVisible();
  await expect(conversation.getByText('Check token expiry')).toHaveCount(0);
  await conversation.getByRole('button', { name: '1 step · 3 helpers', exact: true }).click();
  await expect(steps.getByText('Claude · 1 step · 3 helpers · 1 failed', { exact: true })).toBeVisible();
  await expect(list.getByRole('listitem')).toHaveText([/^Search for verifyToken/, /^Look up how sessions end/, /^Check token expiry/, /^Look for other ways in/]);
  await expect(row('Look up how sessions end')).toContainText('Explore');
  await expect(row('Look up how sessions end')).toContainText('Sessions end after 30 days.');
  await expect(row('Check token expiry')).toContainText('Waiting for your answer in the chat');
  await expect(row('Look for other ways in')).toContainText('Failed: the account reached its limit');

  // Going on in the chat: now the agent waits for the one helper that is left.
  await allow.click();
  await expect(conversation.locator('[data-agent-working-step]')).toHaveText('Waiting for 1 helper');
  await expect(row('Check token expiry')).toContainText('Run the sign-in tests');
  await row('Check token expiry').click();
  await expect(page).toHaveURL(/helper=sub-expiry/);
  await expect(back).toBeFocused();
  await expect(steps.getByRole('heading', { name: 'Check token expiry', exact: true })).toBeVisible();
  await expect(steps.getByText('general-purpose · Sonnet 5.6 · 2 steps', { exact: true })).toBeVisible();
  await expect(steps.getByText(/^Task: Check that an expired token is refused everywhere/)).toBeVisible();
  await expect(steps.getByRole('region', { name: 'Answer', exact: true })).toHaveCount(0);
  await steps.getByRole('button', { name: /Run the sign-in tests/ }).click();
  await expect(steps.getByText('cd app && npx vitest run src/auth', { exact: true })).toBeVisible();
  await expect(steps.getByRole('region', { name: 'Output', exact: true })).toHaveText('✓ refuses a missing token\n✓ accepts a fresh token');

  // The browser's Back and a reload know the helper that is open.
  await page.reload();
  await expect(steps.getByRole('heading', { name: 'Check token expiry', exact: true })).toBeVisible();
  await page.goBack();
  await expect(list).toBeVisible();
  await row('Look up how sessions end').click();
  const answer = steps.getByRole('region', { name: 'Answer', exact: true });
  await expect(answer).toContainText('Nothing ends them earlier: endSession is never called.');
  await expect(steps.getByText('Thirty days, it seems.')).toHaveCount(0);
  await back.click();
  await expect(row('Look up how sessions end')).toBeFocused();

  // Stopping the agent stops its helper. The line stays, and closes what it opened.
  await conversation.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(row('Check token expiry').getByRole('img', { name: 'Stopped', exact: true })).toBeVisible();
  await row('Check token expiry').click();
  await expect(back).toBeVisible();
  await conversation.getByRole('button', { name: '1 step · 3 helpers', exact: true }).click();
  await expect(steps).toHaveCount(0);
});

test('the line of a finished turn says that a helper goes on, until it is done', async ({ page }) => {
  await startConversation(page);
  const conversation = conversationFor(page);
  const line = conversation.locator('[data-steps-line]');
  await send(page, 'Run background subagent approval');
  await expect(conversation.getByText('Parent done while helper works.', { exact: true })).toBeVisible();
  await expect(line.getByRole('status')).toHaveText('A helper is waiting for your answer');
  await conversation.getByRole('button', { name: 'Allow once', exact: true }).click();
  await expect(line).toHaveText(/^Worked for \d+s1 helper$/);
});

test('steps opened over Review give Review back when they close, from the line and from the panel', async ({ page }) => {
  await startConversation(page);
  const steps = page.getByRole('region', { name: 'Steps', exact: true });
  const review = page.getByRole('region', { name: 'Review', exact: true });
  await send(page, 'Look around');
  const line = conversationFor(page).getByRole('button', { name: '5 steps', exact: true });
  await expect(line).toBeVisible();
  await page.setViewportSize({ width: 1100, height: 700 });
  await page.goto('/#/workspaces/demo/board');
  for (const close of [() => line.click(), () => page.getByRole('button', { name: 'Close the steps', exact: true }).click()]) {
    if (!await review.isVisible()) await page.getByRole('button', { name: 'Review', exact: true }).click();
    await expect(review).toBeVisible();
    await line.click();
    await expect(steps).toBeVisible();
    await expect(review).toBeHidden();
    await close();
    await expect(review).toBeVisible();
    await expect(steps).toHaveCount(0);
  }
  // Also after another workspace was looked at meanwhile, when Review's own window is gone.
  await line.click();
  await expect(steps).toBeVisible();
  await page.evaluate(() => { location.hash = '#/workspaces/beta/chat'; });
  await expect(steps).toHaveCount(0);
  await page.goBack();
  await expect(steps).toBeVisible();
  await page.getByRole('button', { name: 'Close the steps', exact: true }).click();
  await expect(review).toBeVisible();
});

test('Free up memory runs the agent\'s own compact command and keeps the draft', async ({ page }) => {
  await startConversation(page);
  const conversation = conversationFor(page);
  await messageFor(page).fill('A draft to keep');
  const free = (await openCard(page)).getByRole('button', { name: 'Free up memory (/compact)' });
  await expect(free).toBeEnabled();
  await free.click();
  await expect(conversation.getByRole('article', { name: 'You' }).getByText('/compact', { exact: true })).toBeVisible();
  await expect(messageFor(page)).toHaveValue('A draft to keep');
});

test('removes Allow when the agent withdraws a permission and keeps working', async ({ page }) => {
  await startConversation(page, 'Codex');
  await send(page, 'Withdraw permission');
  const conversation = conversationFor(page);
  const card = conversation.getByRole('article', { name: /Codex ask(s|ed) to run a command/ });
  await expect(card.getByRole('button', { name: 'Allow once', exact: true })).toBeVisible();
  await expect(card.getByRole('status')).toHaveText('Stopped before you answered. It did not run.');
  await expect(card.getByRole('button')).toHaveCount(0);
  await expect(conversation.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
  await expect(conversation.getByText('Continuing without permission.', { exact: true })).toBeVisible();
});

test('the picker and conversation work at 420 pixels', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto('/#/workspaces/demo/chat');
  const conversation = conversationFor(page);
  const claude = conversation.getByRole('button', { name: 'Start Claude conversation' });
  const codex = conversation.getByRole('button', { name: 'Start Codex conversation' });
  const restart = conversation.getByRole('button', { name: 'New conversation', exact: true });
  await expect(codex.or(modelFor(page)).or(restart)).toBeVisible();
  if (await restart.isVisible()) await restart.click();
  else if (await modelFor(page).isVisible()) await showAgentPicker(page);
  await expect(claude).toBeVisible();
  await codex.click();
  await expect(modelFor(page)).toHaveText('GPT-6.2 Sol');
  await send(page, 'Where is the draft saved?');
  await expect(conversation.getByText('The draft stays with the conversation.', { exact: true })).toBeVisible();
});

test('retry loads the server order, skips an unavailable agent and focuses the first available choice', async ({ page }) => {
  let requests = 0;
  await page.route('**/api/workspace/picker/conversation/agents*', async (request) => {
    if (++requests === 1) return request.fulfill({ status: 503 });
    const intercepted = request.request();
    const response = await request.fetch({ headers: { ...await intercepted.allHeaders(), origin: new URL(intercepted.url()).origin } });
    expect(response.ok()).toBe(true);
    // This test exercises the server order with no saved preference.
    const [claude, codex] = await response.json();
    for (const agent of [claude, codex]) {
      delete agent.suggested;
      delete agent.preferred;
    }
    const rechecked = new URL(intercepted.url()).searchParams.has('refresh') && requests > 2;
    return request.fulfill({ response, json: [
      rechecked ? claude : { ...claude, installed: false, problem: 'Claude was not found.', recoveryCommand: 'npm install -g @anthropic-ai/claude-code' },
      codex,
      { id: 'pi', name: 'Third agent', installed: true },
      { id: 'fourth', name: 'Fourth agent', installed: true, permissionNote: 'Uses your settings.' },
    ] });
  });
  await page.goto('/#/workspaces/picker/chat');
  const conversation = conversationFor(page);
  await expect(conversation.getByRole('alert')).toHaveText('Could not load agents.');
  await conversation.getByRole('button', { name: 'Retry' }).press('Enter');
  const choices = conversation.getByRole('group', { name: 'Agent' }).getByRole('button', { name: /^Start / });
  await expect(choices).toHaveCount(4);
  const [claude, codex, third, fourth] = await choices.all();
  await expect(claude).toHaveAccessibleName('Start Claude conversation');
  await expect(claude).toBeDisabled();
  await expect(claude).toContainText('Claude was not found.');
  await expect(claude).not.toContainText('Choose a model in chat');
  await expect(claude.locator('code')).toHaveText('npm install -g @anthropic-ai/claude-code');
  await expect(codex).toHaveAccessibleName('Start Codex conversation');
  await expect(codex).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(third).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(fourth).toBeFocused();
  await expect(fourth).toHaveAccessibleName('Start Fourth agent conversation');
  await expect(fourth).toContainText('Uses your settings.');
  await expect(fourth.locator('svg')).toHaveCount(2);
  expect(requests).toBe(2);
  await conversation.getByRole('button', { name: 'Check again', exact: true }).click();
  await expect(claude).toBeEnabled();
  await expect(claude).toContainText('Choose a model in chat');
  await expect(conversation.getByRole('button', { name: 'Check again', exact: true })).toHaveCount(0);
  expect(requests).toBe(3);
});

for (const scene of [
  { width: 1100, height: 800, theme: 'light', view: 'board', name: '1100-split-light' },
  { width: 420, height: 800, theme: 'dark', view: 'chat', name: '420-dark' },
] as const) {
  test(`Antigravity picker and conversation at ${scene.name}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scene.theme });
    await page.setViewportSize({ width: scene.width, height: scene.height });
    await page.goto(`/#/workspaces/demo/${scene.view}`);
    const conversation = conversationFor(page);
    if (scene.view === 'board') await expect(page.getByRole('region', { name: 'Board', exact: true })).toBeVisible();
    const start = conversation.getByRole('button', { name: 'Start Antigravity conversation' });
    const restart = conversation.getByRole('button', { name: 'New conversation', exact: true });
    await expect(start.or(restart).or(modelFor(page))).toBeVisible();
    if (await restart.isVisible()) await restart.click();
    else if (await modelFor(page).isVisible()) await showAgentPicker(page);
    const choices = conversation.getByRole('group', { name: 'Agent' }).getByRole('button', { name: /^Start / });
    await expect(choices).toHaveCount(3);
    for (const name of ['Claude', 'Codex', 'Antigravity']) {
      await expect(conversation.getByRole('button', { name: `Start ${name} conversation` })).toBeVisible();
    }
    await expect(start).toBeEnabled();
    await expect(start.locator('img')).toBeVisible();
    await expect(start).toContainText('Antigravity uses your own Antigravity settings. With "always proceed" it runs commands without asking.');
    const scratch = process.env.CONVERSATION_TEST_SCRATCH;
    const pictures = scratch && join(scratch, 'pics');
    if (pictures) {
      await mkdir(pictures, { recursive: true });
      await page.screenshot({ path: join(pictures, `picker-${scene.name}.png`), animations: 'disabled' });
    }

    await start.click();
    await expect(modelFor(page)).toHaveText('Gemini 4 Neon');
    await selectModel(page, 'Gemini 4 Hydrogen');
    await expect(modelFor(page)).toHaveText('Gemini 4 Hydrogen');
    await send(page, 'Where is the draft saved?');
    await expect(conversation.getByText('The draft stays with the conversation.', { exact: true })).toBeVisible();
    await expect(conversation.getByTestId('conversation-agent').locator('img')).toBeVisible();
    if (pictures) await page.screenshot({ path: join(pictures, `conversation-${scene.name}.png`), animations: 'disabled' });

    await send(page, 'Report quota');
    await expect(conversation.locator('p:not([data-conversation-announcer])').getByText('Antigravity reached its individual quota. Try again when the limit resets.')).toHaveCount(1);
    await expect(conversation.getByText('Individual quota reached', { exact: true })).toHaveCount(0);
    await expect(messageFor(page)).toBeEnabled();
    await selectModel(page, 'Gemini 4 Neon');
    await expect(modelFor(page)).toHaveText('Gemini 4 Neon');
  });
}

test('a failed start keeps the unsent draft and leaves legacy drafts available for recovery', async ({ page }) => {
  const workspaces = await (await page.request.get('/api/workspaces')).json();
  const workspace = workspaces.find(({ branchName }: { branchName: string }) => branchName === 'picker-draft');
  await page.addInitScript(({ workspacePath, createdAt }) => {
    const prefix = 'contextspace:conversation-drafts:';
    const key = prefix + JSON.stringify([workspacePath, createdAt]);
    if (sessionStorage.getItem(key) === null) {
      sessionStorage.setItem(key, JSON.stringify({ unassigned: { text: 'Keep my question' } }));
      sessionStorage.setItem(prefix + workspacePath, JSON.stringify({
        earlier: { text: 'A draft from an earlier workspace', recipient: 'Codex' },
      }));
    }
  }, workspace);
  const path = '**/api/workspace/picker-draft/conversation';
  await page.route(path, (request) => request.request().method() === 'POST'
    ? request.fulfill({ status: 502, json: { error: 'Could not start the agent.' } })
    : request.fallback());
  await page.goto('/#/workspaces/picker-draft/chat');
  const conversation = conversationFor(page);
  const draft = conversation.getByRole('textbox', { name: 'Draft for a new conversation' });
  await expect(draft).toHaveValue('Keep my question');
  const start = conversation.getByRole('button', { name: 'Start Claude conversation' });
  await start.click();
  await expect(conversation.getByRole('alert')).toHaveText('Could not start the agent.');
  await expect(draft).toHaveValue('Keep my question');
  await page.unroute(path);
  await start.click();
  await expect(modelFor(page)).toHaveText('Opus 5.5');
  await expect(messageFor(page)).toHaveValue('Keep my question');
  await expect(conversation.getByRole('article', { name: 'You' })).toHaveCount(0);
  await conversation.getByText('Unsent draft for Codex (earlier workspace)').click();
  await expect(conversation.getByText('A draft from an earlier workspace')).toBeVisible();
});

test.describe('chat sign-in', () => {
  test.use({ actionTimeout: 5_000 });
  const signInFor = (page: Page, agent: 'Claude' | 'Codex') =>
    conversationFor(page).getByRole('article', { name: new RegExp(`^${agent} (?:asks|asked) you to sign in$`) });

  test.beforeEach(async ({ page }) => {
    // The page would open in the system browser; here only the address it was given is kept.
    await page.addInitScript(() => {
      const opened: string[] = [];
      (window as unknown as { openedPages: string[] }).openedPages = opened;
      window.open = (url?: string | URL) => { opened.push(String(url)); return null; };
    });
  });
  const openedPages = (page: Page) => page.evaluate(() => (window as unknown as { openedPages: string[] }).openedPages);

  test('opens the sign-in page in the browser, waits, and says when the sign-in is over', async ({ page }) => {
    await requestQuestion(page, 'Sign in during the reply', 'Codex');
    const card = signInFor(page, 'Codex');
    await expect(card.getByText('Authenticate with MCP server tracker', { exact: true })).toBeVisible();
    await expect(card.getByText('auth.example.test', { exact: true })).toBeVisible();
    expect(await openedPages(page)).toEqual([]);
    await card.getByRole('button', { name: 'Open sign-in page' }).click();
    expect(await openedPages(page)).toEqual(['https://auth.example.test/authorize?state=fake']);
    await expect(card.getByRole('status')).toContainText('Codex says the sign-in is over.');
    await expect(card.getByRole('button', { name: 'Open sign-in page' })).toHaveCount(0);
    await expect(conversationFor(page).getByText('Sign-in: accept.', { exact: true })).toBeVisible();
  });

  test('takes a sign-in asked for after the reply, and Cancel opens nothing', async ({ page }) => {
    await requestQuestion(page, 'Sign in after the reply');
    await expect(conversationFor(page).getByText('Reconnecting tracker.', { exact: true })).toBeVisible();
    const card = signInFor(page, 'Claude');
    await expect(card.getByRole('button', { name: 'Open sign-in page' })).toBeVisible();
    await expect(modelFor(page)).toBeEnabled();
    await card.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(card.getByText('You cancelled the sign-in.', { exact: true })).toBeVisible();
    expect(await openedPages(page)).toEqual([]);
  });
});

test.describe('chat MCP servers', () => {
  test.use({ actionTimeout: 5_000 });
  const mcpFor = (page: Page) => conversationFor(page).getByRole('button', { name: /^MCP servers/ });
  const panelFor = (page: Page, agent: string) => page.getByRole('dialog').filter({ hasText: `MCP servers for ${agent}` });

  test('shows what the agent reported, ContextSpace first, and never calls a server connected', async ({ page }) => {
    await requestQuestion(page, 'Report MCP trouble');
    await expect(modelFor(page)).toBeEnabled();
    await expect(mcpFor(page)).toHaveAccessibleName('MCP servers, 3 with a problem at the start');
    await mcpFor(page).click();
    const panel = panelFor(page, 'Claude');
    const servers = panel.getByRole('list', { name: 'Servers' }).getByRole('listitem');
    await expect(servers).toHaveCount(3);
    await expect(servers.nth(0)).toContainText('ContextSpace');
    await expect(servers.nth(0)).toContainText('Not working at the start: MCP server failed to start: connection closed');
    await expect(servers.nth(1)).toContainText('tracker');
    await expect(servers.nth(1)).toContainText('From your Claude settings · Needed a sign-in at the start');
    await expect(panel).not.toContainText(/connected/i);
  });

  test('Check and Reconnect run the agent\'s /mcp in the conversation, and a sign-in asks there', async ({ page }) => {
    await page.addInitScript(() => { window.open = () => null; });
    await startConversation(page, 'Codex');
    await mcpFor(page).click();
    const panel = panelFor(page, 'Codex');
    await expect(panel.getByRole('listitem').first()).toContainText('Added for this workspace · No problem reported');
    await panel.getByRole('button', { name: 'Check', exact: true }).click();
    await expect(conversationFor(page).getByText('MCP servers: 2 (1 needs authentication)')).toBeVisible();
    await expect(modelFor(page)).toBeEnabled();
    await mcpFor(page).click();
    await panelFor(page, 'Codex').getByRole('button', { name: 'Reconnect and sign in' }).click();
    const card = conversationFor(page).getByRole('article', { name: 'Codex asks you to sign in' });
    await expect(card.getByRole('button', { name: 'Open sign-in page' })).toBeVisible();
  });

  test('the answer to Check shows at the bottom, even after scrolling up', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 560 });
    await startConversation(page, 'Codex');
    for (const text of ['Report MCP trouble', 'Report MCP trouble', 'Report MCP trouble']) {
      await messageFor(page).fill(text);
      await messageFor(page).press('Enter');
      await expect(modelFor(page)).toBeEnabled();
    }
    const log = conversationFor(page).locator('.overflow-y-auto').first();
    // The history is taller than the box, so scrolling to the top leaves the newest line out of view.
    expect(await log.evaluate((box) => box.scrollHeight > box.clientHeight + 100)).toBe(true);
    await log.evaluate((box) => { box.scrollTop = 0; box.dispatchEvent(new Event('scroll')); });
    await mcpFor(page).click();
    await panelFor(page, 'Codex').getByRole('button', { name: 'Check', exact: true }).click();
    await expect(conversationFor(page).getByText('MCP servers: 2 (1 needs authentication)')).toBeInViewport();
  });

  test('an agent without /mcp sends the person to its own terminal', async ({ page }) => {
    await startConversation(page, 'Antigravity');
    await mcpFor(page).click();
    const panel = panelFor(page, 'Antigravity');
    await expect(panel).toContainText("Antigravity doesn't check them from the chat.");
    await expect(panel.getByRole('button', { name: 'Check', exact: true })).toHaveCount(0);
  });
});

test.describe('Resume in chat from a past session', () => {
  const past = '5e55a0e0-0000-4000-8000-000000000001';
  const broken = '5e55a0e0-0000-4000-8000-000000000002';
  const session = (id: string, title: string) => ({
    id, assistant: 'claude', title, createdAt: '2026-12-16T10:00:00.000Z', updatedAt: '2026-12-16T10:05:00.000Z',
    messageCount: 2, workspacePath: '/tmp/resume', threadKind: 'main',
  });
  async function openTranscript(page: Page, id: string, title: string) {
    await page.route('**/api/workspace/resume/conversation', (request) => request.continue());
    await page.route('**/api/workspace/resume/sessions**', (request) => request.fulfill({ json: { sessions: [session(id, title)] } }));
    await page.route(`**/api/session/claude/${id}/transcript`, (request) => request.fulfill({ json: { messages: [
      { role: 'user', content: 'Where is the CSV export?', timestamp: '2026-12-16T10:00:00.000Z' },
      { role: 'assistant', content: 'It is in src/export.ts.', timestamp: '2026-12-16T10:01:00.000Z' },
    ] } }));
    await page.goto('/#/workspaces/resume/sessions');
    // The grouped list starts folded; the timeline lists every session.
    await page.getByRole('button', { name: 'Timeline', exact: true }).click();
    await page.getByTitle('Inspect transcript log').first().click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('Where is the CSV export?');
    return dialog;
  }

  test('opens the past session in the chat with its turns, and takes the next message', async ({ page }) => {
    const dialog = await openTranscript(page, past, 'CSV export question');
    await expect(dialog.getByRole('button', { name: 'Resume in Terminal' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Resume in chat' }).click();
    await expect(page).toHaveURL(/#\/workspaces\/resume\/chat$/);
    const pane = page.locator('[data-workspace-pane="resume"]');
    await expect(pane.getByRole('heading', { name: 'Where is the CSV export?' })).toBeVisible();
    await expect(pane.getByRole('article', { name: 'You' }).getByText('Where is the CSV export?')).toBeVisible();
    await expect(pane.getByText('It is in src/export.ts.')).toBeVisible();
    // The saved session's tool calls fold like a live run's.
    // It has no times, so the line says what was done.
    await expect(pane.getByText('Read 1 file', { exact: true })).toBeVisible();
    await expect(pane.getByRole('button', { name: '1 step', exact: true })).toHaveAttribute('aria-expanded', 'false');
    const box = pane.getByRole('textbox', { name: /message/i });
    await expect(box).toBeEnabled();
    await box.fill('And where are the tests?');
    await box.press('Enter');
    await expect(pane.getByRole('article', { name: 'You' }).getByText('And where are the tests?')).toBeVisible();
    await expect(pane.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0, { timeout: 15_000 });
  });

  test('a workspace last left on its terminal switches to the chat to resume there', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('contextspace_floating_chat_state_v1', JSON.stringify({ terminalChoices: ['resume'] })));
    const dialog = await openTranscript(page, past, 'CSV export question');
    await dialog.getByRole('button', { name: 'Resume in chat' }).click();
    const pane = page.locator('[data-workspace-pane="resume"]');
    await expect(pane.getByRole('article', { name: 'You' }).getByText('Where is the CSV export?')).toBeVisible();
    await expect(pane.getByRole('textbox', { name: /message/i })).toBeEnabled();
  });

  test('a session that does not load says so and offers the terminal, never a new conversation', async ({ page }) => {
    const dialog = await openTranscript(page, broken, 'Lost session');
    await dialog.getByRole('button', { name: 'Resume in chat' }).click();
    const pane = page.locator('[data-workspace-pane="resume"]');
    await expect(pane.locator('p:not([data-conversation-announcer])').getByText(/could not open this conversation/)).toBeVisible();
    await expect(pane.getByText('This conversation ended.')).toBeVisible();
    await expect(pane.getByRole('button', { name: 'Resume in terminal' })).toBeVisible();
    await expect(pane.getByText('Where is the CSV export?')).toHaveCount(0);
    await expect(pane.getByRole('button', { name: /^Continue with/ })).toHaveCount(0);
  });
});

test('a queued message whose answer was lost is sent once, and a hold left by a reload can be let go', async ({ page }) => {
  await startConversation(page);
  const conversation = conversationFor(page);
  const message = messageFor(page);
  const queued = conversation.getByRole('region', { name: 'Queued messages' });
  await message.fill('Wait here');
  await conversation.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(conversation.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();

  // The queue request reaches the server, but its answer never comes back.
  let lose = true;
  await page.route('**/api/workspace/demo/conversation', async (route) => {
    if (lose && route.request().method() === 'POST' && route.request().postDataJSON().action === 'queue') {
      lose = false;
      await route.fetch();
      return route.abort();
    }
    return route.fallback();
  });
  await message.fill('Only once');
  await conversation.getByRole('button', { name: 'Queue', exact: true }).click();
  await expect(queued.getByRole('listitem')).toHaveText(['Only once']);
  await expect(message).toHaveValue('Only once');
  await conversation.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(queued.getByRole('status')).toHaveText('1 queued · Paused');
  // The turn is over, yet sending the same words again only confirms the waiting copy.
  await conversation.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(message).toHaveValue('');
  await expect(queued.getByRole('listitem')).toHaveText(['Only once']);
  await queued.getByRole('button', { name: 'Resume queue' }).click();
  await expect(conversation.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0, { timeout: 10_000 });
  await expect(conversation.getByRole('article', { name: 'You' }).filter({ hasText: 'Only once' })).toHaveCount(1);

  // A reload while editing leaves the queue held with no editor open: it can be let go.
  await message.fill('Wait here');
  await conversation.getByRole('button', { name: 'Send', exact: true }).click();
  await message.fill('Edit me later');
  await conversation.getByRole('button', { name: 'Queue', exact: true }).click();
  await queued.getByRole('button', { name: 'Edit queued message 1' }).click();
  await expect(queued.getByRole('textbox', { name: 'Edit queued message 1' })).toBeVisible();
  await page.reload();
  await expect(queued.getByRole('status')).toHaveText('1 queued · Paused');
  await queued.getByRole('button', { name: 'Let the queue go on' }).click();
  await expect(queued.getByRole('status')).toHaveText('1 queued · Will send in order after this turn');
  await expect(queued.getByRole('button', { name: 'Edit queued message 1' })).toBeVisible();
  await conversation.getByRole('button', { name: 'Stop', exact: true }).click();
  await queued.getByRole('button', { name: 'Remove queued message 1' }).click();
  await expect(queued).toHaveCount(0);
});

test('open steps follow the chat: a stopped turn, then the next conversation', async ({ page }) => {
  await startConversation(page);
  const conversation = conversationFor(page);
  const steps = page.getByRole('region', { name: 'Steps', exact: true });
  const line = conversation.getByRole('button', { name: '1 step', exact: true });
  await send(page, 'Wait here');
  await line.click();
  await expect(line).toHaveAttribute('aria-expanded', 'true');
  await expect(steps.getByRole('img', { name: 'Running', exact: true })).toBeVisible();
  await conversation.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(steps.getByRole('img', { name: 'Stopped', exact: true })).toBeVisible();
  await expect(line).toHaveAttribute('aria-expanded', 'true');

  // Nothing of the earlier conversation stays beside the new one.
  await showAgentPicker(page);
  await conversation.getByRole('button', { name: 'Start Claude conversation' }).click();
  await expect(steps.getByRole('status')).toHaveText(/^No steps yet\./);
  await send(page, 'Wait here');
  await expect(steps.getByRole('img', { name: 'Running', exact: true })).toBeVisible();
  await expect(steps.getByRole('listitem')).toHaveCount(1);
  await conversation.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(steps.getByRole('img', { name: 'Stopped', exact: true })).toBeVisible();
  await line.click();
  await expect(steps).toHaveCount(0);
});

test('the account limit shows beside the message box only when close or reached, apart from memory', async ({ page }) => {
  await startConversation(page);
  const conversation = conversationFor(page);
  const notice = conversation.locator('[data-limit-notice]');
  const icon = iconFor(page, 'Claude');
  await send(page, 'Report limit');
  // 19% used: nothing beside the message box, the windows only in the card.
  await expect(icon).toHaveAccessibleName(/, memory 14%$/);
  await expect(notice).toHaveCount(0);
  const card = await openUsage(page);
  await expect(card.locator('[data-usage-headline]')).toHaveText(/^Next resetin (2h|1h 5\dm)Five-hour limit, /);
  await expect(card.getByText('19% used')).toBeVisible();
  await expect(card.getByText('21% used')).toBeVisible();
  await expect(card.getByText('Updated just now')).toBeVisible();
  await page.keyboard.press('Escape');
  await send(page, 'Report limit warning');
  await expect(notice).toHaveAttribute('data-limit-notice', 'near');
  await expect(icon).toHaveAccessibleName(/, memory 14%, 5-hour 84%, resets in (2h|1h 5\dm)$/);
  await send(page, 'Report limit reached');
  await expect(notice).toHaveAttribute('data-limit-notice', 'reached');
  // The clock on the icon says when it resets; hovering or the card says which limit.
  await expect(notice).toHaveText(/\d/);
  await expect(icon).toHaveAccessibleName(/, memory 14%, 5-hour limit reached, continue \S+/);
  await openUsage(page);
  await expect(card.locator('[data-usage-headline]')).toHaveText(/^You can continuein (2h|1h 5\dm)When the five-hour limit resets, /);
  await page.keyboard.press('Escape');

  // Codex answers with its limits as soon as it connects, before any message, and again after each turn.
  await showAgentPicker(page);
  await conversation.getByRole('button', { name: 'Start Codex conversation' }).click();
  const codexCard = await openUsage(page, 'Codex');
  await expect(codexCard.getByText('12% used')).toBeVisible();
  await expect(codexCard.getByText('21% used')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(notice).toHaveCount(0);
  await send(page, 'Report limit warning');
  await expect(iconFor(page, 'Codex')).toHaveAccessibleName(/, 5-hour 84%, resets in (2h|1h 5\dm)$/);
  await send(page, 'Report limit reached');
  await expect(iconFor(page, 'Codex')).toHaveAccessibleName(/, 5-hour limit reached, continue \S+/);
});

async function addCodexForHandover(page: Page, access: 'Can edit' | 'Asks first', source = 'Claude') {
  const chat = conversationFor(page);
  await chat.getByRole('button', { name: 'Add an agent' }).click();
  await page.getByRole('list', { name: 'Agents to add' }).getByText('Codex', { exact: true }).click();
  await page.getByRole('button', { name: access, exact: true }).click();
  await page.getByRole('button', { name: 'Bring into chat' }).click();
  await expect(chat.locator('[data-agent-pill="Codex"]')).toHaveAttribute('data-access', access);
  await chooseAgent(page, source);
}

test('Antigravity handover works without a reset time even when Codex joins after the stop', async ({ page }) => {
  await startConversation(page, 'Antigravity');
  await send(page, 'Report quota');
  const chat = conversationFor(page);
  await expect(chat.getByText('Antigravity reached its individual quota. Try again when the limit resets.').last()).toBeVisible();
  await addCodexForHandover(page, 'Can edit', 'Antigravity');
  await expect(chat.locator('[data-limit-resume]')).toHaveCount(0);
  await chat.getByRole('button', { name: 'Let Codex continue' }).click();
  await expect(messageFor(page)).toHaveAttribute('placeholder', 'Write to Codex');
  await expect(chat.getByText('Antigravity reached its usage limit. Codex takes over.', { exact: true }).last()).toBeVisible();
});

test('one-time handover shows access, explains a refusal and lets the person retry', async ({ page }) => {
  await startConversation(page);
  await addCodexForHandover(page, 'Asks first');
  const chat = conversationFor(page);
  const transfer = chat.getByRole('button', { name: 'Let Codex continue' });
  await expect(transfer).toHaveCount(0);
  await send(page, 'Stop at the limit');
  await expect(transfer).toContainText('Asks first');
  await expect(messageFor(page)).toHaveAttribute('placeholder', 'Write to Claude');
  await expect(chat.getByText(/Codex takes over/)).toHaveCount(0);
  const reason = 'Codex has reached its limit too.';
  await page.route('**' + route, (request) => request.fulfill({ status: 409, json: { error: reason } }), { times: 1 });
  await transfer.click();
  await expect(chat.getByRole('alert').filter({ hasText: reason })).toBeVisible();
  await transfer.click();
  await expect(chat.getByText('Claude reached its five-hour limit. Codex takes over.', { exact: true }).last()).toBeVisible();
  await expect(messageFor(page)).toHaveAttribute('placeholder', 'Write to Codex');
  await expect(transfer).toHaveCount(0);
  await expect(chat.locator('[data-limit-resume]')).toHaveCount(0);
});

test('a message to an agent at its limit waits for the reset, and holds up nobody else', async ({ page }) => {
  await startConversation(page);
  await addCodexForHandover(page, 'Can edit', 'Claude');
  const conversation = conversationFor(page);
  const queue = conversation.getByRole('region', { name: 'Queued messages' });
  const yours = conversation.getByRole('article', { name: 'You' });
  await send(page, 'Report limit reached');
  await expect(iconFor(page, 'Claude').locator('[data-limit-notice="reached"]')).toBeVisible();

  await messageFor(page).fill('Look at this later');
  await conversation.getByRole('button', { name: /^Send at / }).click();
  await expect(messageFor(page)).toHaveValue('');
  await expect(queue.getByRole('status')).toHaveText('1 queued · Waits for a limit to reset');
  await expect(queue.getByRole('listitem')).toHaveText(/^Look at this laterClaude at \S/);
  await expect(yours).toHaveCount(1);

  await chooseAgent(page, 'Codex');
  await send(page, 'Where is the draft saved?');
  await expect(yours).toHaveCount(2);
  await expect(conversation.getByText('The draft stays with the conversation.', { exact: true })).toBeVisible();
  await expect(queue.getByRole('listitem')).toHaveCount(1);
  await page.reload();
  await expect(queue.getByRole('listitem')).toHaveText(/^Look at this laterClaude at \S/);

  await queue.getByRole('button', { name: 'Send now' }).click();
  await expect(yours).toHaveCount(3);
  await expect(queue).toHaveCount(0);
});

test('automatic handover is off by default, can be cleared, and only runs after opt-in', async ({ page }) => {
  await startConversation(page);
  const chat = conversationFor(page);
  const menu = page.getByRole('region', { name: 'When a limit stops an agent' });
  await openUsage(page);
  await expect(menu).toContainText('Add a different AI');
  await page.keyboard.press('Escape');
  await addCodexForHandover(page, 'Can edit');
  await openUsage(page);
  const wait = menu.getByRole('button', { name: 'Wait' });
  const backup = menu.getByRole('button', { name: /^Codex/ });
  await expect(wait).toHaveAttribute('aria-pressed', 'true');
  await backup.click();
  await expect(backup).toHaveAttribute('aria-pressed', 'true');
  await wait.click();
  await expect(wait).toHaveAttribute('aria-pressed', 'true');
  await backup.click();
  await expect(backup).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await send(page, 'Stop at the limit');
  await expect(messageFor(page)).toHaveAttribute('placeholder', 'Write to Codex');
  await expect(chat.getByText('Claude reached its five-hour limit. Codex takes over.', { exact: true }).last()).toBeVisible();
});

test('a handover cannot use a backup while it is being removed or after it leaves', async ({ page }) => {
  await startConversation(page);
  await addCodexForHandover(page, 'Asks first');
  await send(page, 'Stop at the limit');
  const chat = conversationFor(page);
  const transfer = chat.getByRole('button', { name: 'Let Codex continue' });
  await expect(transfer).toBeEnabled();
  await openUsage(page);
  const menu = page.getByRole('region', { name: 'When a limit stops an agent' });
  const backup = menu.getByRole('button', { name: /^Codex/ });
  await expect(backup).toContainText('Asks first');
  await backup.click();
  await expect(backup).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');

  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**' + route, async (request) => {
    if (request.request().method() === 'POST' && request.request().postDataJSON().action === 'remove') await held;
    await request.fallback();
  });
  try {
    await (await openCard(page, 'Codex')).getByRole('button', { name: 'Remove Codex from chat' }).click();
    await openUsage(page);
    await expect(backup).toBeDisabled();
    await expect(transfer).toBeDisabled();
  } finally {
    release();
  }
  await expect(menu).toContainText('Add a different AI');
  await expect(backup).toHaveCount(0);
  await expect(transfer).toHaveCount(0);
});

test('a reached limit offers to continue at the reset, or only to tell, and writing takes over', async ({ page }) => {
  await startConversation(page);
  const conversation = conversationFor(page);
  const line = conversation.locator('[data-limit-resume]');
  await send(page, 'Report limit warning');
  await expect(line).toHaveCount(0);
  await send(page, 'Report limit reached');
  await expect(line).toHaveAttribute('data-limit-resume', 'offer');
  await line.getByRole('button', { name: 'Continue at reset' }).click();
  await expect(line).toHaveAttribute('data-limit-resume', 'waiting');
  await expect(line).toHaveText(/^Continues at .+, in (2h|1h 5\dm)$/);
  // The clock stays on the icon for as long as the limit does.
  await expect(conversation.locator('[data-limit-notice]')).toHaveCount(1);
  await line.getByRole('button', { name: 'Cancel' }).click();
  await line.getByRole('button', { name: 'Only tell me at the reset' }).click();
  await expect(line).toHaveText(/^Tells you at /);
  await sendAtLimit(page, 'Report limit');
  await expect(line).toHaveCount(0);
});

test('Always continue is one setting in the usage popup, and plans the reset when a limit stops the agent', async ({ page }) => {
  // The tests block writes outside the chat; this setting is one, kept in the test server's own config.
  await page.route('**/api/config', (request) => request.continue());
  await startConversation(page);
  const conversation = conversationFor(page);
  const line = conversation.locator('[data-limit-resume]');
  const setting = page.getByRole('checkbox', { name: 'Always continue when a limit resets' });
  try {
    await send(page, 'Stop at the limit');
    await expect(line).toHaveAttribute('data-limit-resume', 'offer');
    await openUsage(page);
    await expect(setting).not.toBeChecked();
    await setting.click();
    await expect(setting).toBeChecked();
    // Turned on while a limit is reached: it counts for this one too.
    await expect(line).toHaveAttribute('data-limit-resume', 'waiting');
    await page.keyboard.press('Escape');
    await sendAtLimit(page, 'Report limit');
    await expect(line).toHaveCount(0);
    await send(page, 'Stop at the limit');
    await expect(line).toHaveText(/^Continues at /);
    await line.getByRole('button', { name: 'Cancel' }).click();
    await expect(line).toHaveAttribute('data-limit-resume', 'offer');
  } finally {
    await page.request.post('/api/config', { data: { continueAtReset: false } });
  }
});

test('an agent that shows nothing for a minute gets a way out, and one that has replied does not', async ({ page }) => {
  await page.clock.install();
  await startConversation(page);
  const conversation = conversationFor(page);
  const silent = conversation.locator('[data-agent-silent]');
  const working = conversation.locator('[data-agent-working]');
  const stop = conversation.getByRole('button', { name: 'Stop', exact: true });
  await messageFor(page).fill('Wait here');
  await conversation.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(conversation.getByText('I found where the draft is saved.')).toBeVisible();
  await page.clock.fastForward('01:05');
  await expect(working.locator('[data-agent-working-elapsed]')).toHaveText(/^1m/);
  await expect(silent).toHaveCount(0);
  await stop.click();
  await expect(working).toHaveCount(0);

  await messageFor(page).fill('Say nothing');
  await conversation.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(working).toBeVisible();
  await expect(silent).toHaveCount(0);
  await page.clock.fastForward('01:05');
  await expect(silent).toHaveText('Nothing from Claude yet. If it stays quiet, press Stop and send your message again.');
  await stop.click();
  await expect(silent).toHaveCount(0);
});

test('a reset time that passes drops out of the limit line on an idle screen', async ({ page }) => {
  await page.clock.install();
  await startConversation(page);
  const notice = conversationFor(page).locator('[data-limit-notice]');
  await send(page, 'Report limit warning');
  await expect(iconFor(page, 'Claude')).toHaveAccessibleName(/, 5-hour 84%, resets in (2h|1h 5\dm)$/);
  // The fake agent's reset is two hours ahead; nothing else happens on the screen meanwhile.
  await page.clock.fastForward('02:01:00');
  await expect(notice).toHaveCount(0);
  await expect((await openUsage(page)).getByText('Has reset. New numbers come with the next reply.')).toBeVisible();
});
