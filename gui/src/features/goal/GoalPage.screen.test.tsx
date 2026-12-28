import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { checkpoint, decision, planFile, step, whatsNew } from '../../../e2e/planData.ts';
import { answerRequests, Refusal, show, type ScreenRequest } from '../../test-support/screen.js';
import { codeWindowRequests } from '../workspace-shell/openRequests.js';
import { GoalPage } from './GoalPage.js';

const actors = '/api/workspace/demo/plan/actors';
const feed = '/api/workspace/demo/conversation/agent-messages';
const plan = '/api/workspace/demo/plan';
const news = '/api/workspace/demo/news';
const noMessages = { items: [], waitingCount: 0, activeExchange: null };
const goal = checkpoint('Weekly discount', { steps: [step('Price', true), step('Receipt'), step('Publish')] });

function openGoal(routes: Parameters<typeof answerRequests>[0]) {
  answerRequests({
    '/api/terminals/bootstrap': { token: 'test', expiresAt: Date.now() + 300_000 },
    [actors]: { steps: {} }, [feed]: noMessages, ...routes,
  });
  show(<div data-testid="pane" style={{ width: 320 }}><GoalPage workspaceId="demo" /></div>, '/workspaces/demo/goal');
}

describe('Goal', () => {
  it('starts on the active goal, switches to other work and distinguishes shared, finished and unclaimed steps', async () => {
    openGoal({
      [plan]: planFile({
        checkpoints: [checkpoint('Logging'), goal], steps: [step('Documentation', true), step('Links', true)],
        now: { key: 'receipt', at: new Date().toISOString(), by: 'codex' },
      }),
      [actors]: { steps: { price: { doneBy: 'claude' }, receipt: { agents: ['codex', 'claude'] },
        documentation: { doneBy: 'user' }, links: { doneBy: 'ai' } } },
    });
    await expect.element(page.getByRole('heading', { name: goal.title })).toBeVisible();
    await expect.element(page.getByText('1 of 3 steps done')).toBeVisible();
    await expect.element(page.getByText('Done by Claude')).toBeVisible();
    await expect.element(page.getByText('Working · Codex, Claude')).toBeVisible();
    await expect.element(page.getByText('To do', { exact: true })).toBeVisible();
    await page.getByRole('combobox').selectOptions('Done · Other work');
    await expect.element(page.getByText('Done by you')).toBeVisible();
    await expect.element(page.getByText('Done by AI')).toBeVisible();
    await expect.element(page.getByRole('link', { name: 'View in Plan' })).toHaveAttribute('href', '/workspaces/demo/board?area=plan%3Aown');
  });

  it('keeps a suggested answer through switching goals and a refused save, then submits the observed decision', async () => {
    const question = decision('Keep the original price?', { rev: 3, suggested: ['Keep it', 'Apply discount'] });
    const data = (done: boolean) => planFile({ store: 'database', dbId: 'db', checkpoints: [
      goal, checkpoint('Existing bookings', { decisions: [{ ...question, done }] }),
    ] });
    const sent: unknown[] = [];
    openGoal({
      [plan]: data(false),
      [`${plan}/decisions/${question.key}/answer`]: ({ body }: ScreenRequest) => {
        sent.push(body);
        return sent.length === 1 ? new Refusal(409, { error: 'Please retry' }) : { plan: data(true) };
      },
    });
    await page.getByRole('button', { name: 'Keep it' }).click();
    const switcher = page.getByRole('combobox');
    await switcher.selectOptions(goal.title);
    await page.getByRole('button', { name: '1 question elsewhere' }).click();
    const send = page.getByRole('button', { name: 'Answer', exact: true });
    await send.click();
    await expect.element(page.getByRole('alert')).toHaveTextContent('Please retry');
    await expect.element(page.getByRole('textbox')).toHaveValue('Keep it');
    await send.click();
    await expect.element(page.getByRole('textbox')).not.toBeInTheDocument();
    await expect.element(page.getByRole('heading', { name: 'Existing bookings' })).toBeVisible();
    expect(sent[1]).toEqual({ answer: 'Keep it', expected: question.question, rev: 3, dbId: 'db' });
  });

  it('opens Review and marks just the displayed workspace news snapshot seen', async () => {
    const report = whatsNew({ documents: { items: [{ name: 'Receipt.html', kind: 'html', at: new Date().toISOString(), change: 'added' }], more: 0 } });
    let sent: unknown;
    openGoal({
      [news]: () => sent ? whatsNew() : report,
      [`${news}/seen`]: ({ body }: ScreenRequest) => { sent = body; return { ok: true }; },
    });
    await expect.element(page.getByText('No goals yet')).toBeVisible();
    await expect.element(page.getByText('No agent messages or handovers yet.')).toBeVisible();
    expect(document.querySelectorAll('ol').length).toBe(0);
    await expect.element(page.getByText('Receipt.html added')).toBeVisible();
    const review = page.getByRole('button', { name: 'Open review' });
    await review.click();
    expect(codeWindowRequests.get('demo')?.request.opener).toBe(review.element());
    codeWindowRequests.discard('demo');
    await page.getByRole('button', { name: 'Mark seen' }).click();
    await expect.element(page.getByText('No new changes')).toBeVisible();
    expect(sent).toEqual({ reader: 'user', at: report.at });
  });

  it('keeps undated cancellations out of recent messages and shows waiting, denied and handover states separately', async () => {
    const base = { roomId: 'a', roomTitle: 'Bookings', from: 'Claude', to: 'Codex', at: Date.now(), kind: 'waiting' };
    openGoal({
      [feed]: { ...noMessages, waitingCount: 1, items: [
        { ...base, id: 'a', text: 'May I ask?', status: 'waiting', at: null },
        { ...base, id: 'b', text: 'Rejected', status: 'denied' },
        { ...base, id: 'c', text: 'Taking over', kind: 'handover', limitLabel: 'five-hour limit' },
        { ...base, id: 'd', text: 'X'.repeat(1600) + 'End of message', kind: 'message', status: 'delivered' },
        { ...base, id: 'e', text: 'Old request', status: 'cancelled', at: null },
      ] },
    });
    await expect.element(page.getByText('1 waiting for you')).toBeVisible();
    await expect.element(page.getByText('Waits for you in chat')).toBeVisible();
    await expect.element(page.getByText('Denied')).toBeVisible();
    await expect.element(page.getByText('Handover · five-hour limit')).toBeVisible();
    expect(page.getByText('Old request').query()).toBeNull();
    expect(page.getByText('End of message').query()).toBeNull();
    await page.getByRole('button', { name: 'Read more' }).click();
    await expect.element(page.getByText('End of message')).toBeVisible();
    const pane = page.getByTestId('pane').element();
    expect(pane.scrollWidth).toBe(pane.clientWidth);
    await page.getByRole('button', { name: 'Show 1 more' }).click();
    await expect.element(page.getByText('Old request')).toBeVisible();
    expect(page.getByText('Old request').element().closest('li')?.querySelector('time')).toBeNull();
  });

  it('keeps steps readable while messages fail and retries the feed', async () => {
    let unavailable = true;
    openGoal({ [plan]: planFile({ checkpoints: [goal] }), [feed]: () => unavailable ? new Refusal(503, {}) : noMessages });
    await expect.element(page.getByText('Could not refresh agent messages')).toBeVisible();
    await expect.element(page.getByText('Price', { exact: true })).toBeVisible();
    unavailable = false;
    await page.getByRole('button', { name: 'Retry' }).click();
    await expect.element(page.getByText('No agent messages or handovers yet.')).toBeVisible();
  });
});
