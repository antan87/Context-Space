import { beforeEach, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { checkpoint, planFile, step } from '../../../e2e/planData.ts';
import { answerRequests, Refusal, show } from '../../test-support/screen.js';
import type { PlanFileStep, PlanFileView } from '../plan/planFile.js';
import { BoardSection } from './BoardSection.js';

const area = page.css('#board-area');
const areaCard = page.css('#board-overview button.board-area');
const tickBox = (key: string) => area.getByTestId(`step-checkbox-${key}`);
const group = (name: RegExp) => area.getByRole('group', { name });

let plan: PlanFileView;
let sent: unknown[];
let refuse: Refusal | undefined;

/** Opens the Board on a plan with one checkpoint. What it sends changes that plan, as the server would. */
function showBoard(steps: PlanFileStep[]) {
  plan = planFile({ title: 'Reports CSV export', checkpoints: [checkpoint('Reports export to CSV', { check: 'npm test', steps })] });
  const change = (fields: (entry: PlanFileView['checkpoints'][number]) => object) => {
    plan = { ...plan, checkpoints: plan.checkpoints.map((entry) => ({ ...entry, ...fields(entry) })) };
    return { message: 'Done.', plan };
  };
  answerRequests({
    '/api/workspace/demo/plan': () => plan,
    '/api/workspace/demo/plan/steps/*/tick': ({ parts: [key], body }) => {
      const { done } = body as { done: boolean };
      sent.push({ key, done });
      return refuse ?? change((entry) => ({ steps: entry.steps.map((item) => (item.key === key ? { ...item, done } : item)) }));
    },
    '/api/workspace/demo/plan/checkpoints/*/check': ({ parts: [key] }) => {
      sent.push({ check: key });
      return refuse ?? change(() => ({ proof: { canProgress: true, lastVerificationStatus: 'pass', lastVerificationSha: 'a91f2e0', at: new Date().toISOString() } }));
    },
  });
  show(<BoardSection workspaceId="demo" active />, '/workspaces/demo/board');
}

/** Shows one entry of the Area's story large, unfolding the finished ones when it is among them. */
async function showEntry(id: string) {
  const entry = area.css(`[data-story-entry="${id}"]`);
  await expect.element(area.getByRole('navigation', { name: 'Steps' })).toBeVisible();
  const fold = area.getByTestId('story-done-earlier');
  if (!entry.query() && fold.query()?.getAttribute('aria-expanded') === 'false') await fold.click();
  await entry.click();
  return area.css(`[data-story-step="${id}"]`);
}

beforeEach(() => {
  sent = [];
  refuse = undefined;
});

const threeSteps = [step('Write the CSV writer'), step('Background job queue for large exports'), step('Download link in the report page')];

it('ticking a step sends it, moves it to what was just finished, and counts on the card', async () => {
  showBoard(threeSteps);
  await expect.element(areaCard).toMatchTextContent('0 of 3 steps');
  await areaCard.click();
  await expect.element(tickBox('write-the-csv-writer')).toHaveAttribute('aria-checked', 'false');
  await tickBox('write-the-csv-writer').click();
  await expect.element(group(/^Just finished/)).toMatchTextContent('Write the CSV writer');
  await expect.element(group(/^Open steps/)).not.toMatchTextContent('Write the CSV writer');
  expect(sent).toEqual([{ key: 'write-the-csv-writer', done: true }]);
});

it('unticking a finished step moves it back to the open ones', async () => {
  showBoard([step('Write the CSV writer', true), step('Background job queue for large exports')]);
  await areaCard.click();
  await showEntry('row:step:write-the-csv-writer');
  await expect.element(tickBox('write-the-csv-writer')).toHaveAttribute('aria-checked', 'true');
  await tickBox('write-the-csv-writer').click();
  await expect.element(group(/^Open steps/)).toMatchTextContent('Write the CSV writer');
  await expect.element(group(/^Just finished/)).not.toBeInTheDocument();
  expect(sent).toEqual([{ key: 'write-the-csv-writer', done: false }]);
});

it.each([[0, '0 of 3 steps'], [1, '1 of 3 steps'], [3, '3 of 3 steps']])('the card shows how far its steps are with %i done', async (done, words) => {
  showBoard(threeSteps.map((item, index) => ({ ...item, done: index < done })));
  await expect.element(areaCard).toMatchTextContent(words);
  const bar = areaCard.css('.bg-muted > span').element();
  const track = bar.parentElement!.getBoundingClientRect().width;
  await expect.poll(() => bar.getBoundingClientRect().width / track).toBeCloseTo(done / 3, 1);
});

it('running a check shows that it passed, and on which commit', async () => {
  showBoard(threeSteps);
  await areaCard.click();
  await showEntry('row:why');
  await expect.element(area).toMatchTextContent('Check configured');
  await area.getByTestId('run-check-reports-export-to-csv').click();
  await expect.element(area).toMatchTextContent('Check passed on a91f2e0');
  expect(sent).toEqual([{ check: 'reports-export-to-csv' }]);
});

it('a tick that could not be saved says so, and the step stays open', async () => {
  refuse = new Refusal(500, { error: 'Failed to update step: database locked.' });
  showBoard(threeSteps);
  await areaCard.click();
  await tickBox('write-the-csv-writer').click();
  await expect.element(area.getByRole('alert')).toMatchTextContent('Failed to update step: database locked.');
  await expect.element(tickBox('write-the-csv-writer')).toHaveAttribute('aria-checked', 'false');
  await expect.element(area.css('[data-story-entry="row:step:write-the-csv-writer"]')).toBeVisible();
});

it('a check that could not run says why', async () => {
  refuse = new Refusal(500, { error: 'Check execution failed: process timed out.' });
  showBoard(threeSteps);
  await areaCard.click();
  await showEntry('row:why');
  await area.getByTestId('run-check-reports-export-to-csv').click();
  await expect.element(area.getByRole('alert')).toMatchTextContent('Check execution failed: process timed out.');
});

it('a finished step shown large says its whole text and its state, with no dialog and no thread', async () => {
  const text = 'Write the CSV writer with streaming support and high-performance chunking';
  showBoard([step(text, true), step('Background job queue for large exports')]);
  await areaCard.click();
  const large = await showEntry(`row:step:${step(text).key}`);
  await expect.element(large.css('header > h2')).toMatchTextContent(text);
  await expect.element(large.getByText('Done', { exact: true })).toBeVisible();
  expect(page.getByTestId('step-detail-dialog').query()).toBeNull();
  expect(area.css('.board-flow[data-thread-active="true"]').query()).toBeNull();
});

it('a step shown large keeps the formatting and links of its line, and its tick box works', async () => {
  const text = 'Create `parser.ts` with **high throughput** and [specs](https://example.com)';
  showBoard([step(text, true)]);
  await areaCard.click();
  await showEntry(`row:step:${step(text).key}`);
  const line = area.getByRole('region', { name: 'In the plan' });
  await expect.element(line.css('code')).toMatchTextContent('parser.ts');
  await expect.element(line.css('strong')).toMatchTextContent('high throughput');
  await expect.element(line.getByRole('link', { name: 'specs' })).toHaveAttribute('href', expect.stringMatching(/^https:\/\/example\.com\/?$/));
  await tickBox(step(text).key).click();
  await expect.poll(() => sent).toEqual([{ key: step(text).key, done: false }]);
});

it('the keyboard shows a step with Enter and unticks it with Space', async () => {
  const text = 'Write the CSV writer with streaming support and high-performance chunking';
  showBoard([step(text, true)]);
  await areaCard.click();
  await showEntry(`row:step:${step(text).key}`);
  (area.css(`[data-story-entry="row:step:${step(text).key}"]`).element() as HTMLElement).focus();
  await userEvent.keyboard('{Enter}');
  await expect.element(tickBox(step(text).key)).toHaveAttribute('aria-checked', 'true');
  (tickBox(step(text).key).element() as HTMLElement).focus();
  await userEvent.keyboard(' ');
  await expect.poll(() => sent).toEqual([{ key: step(text).key, done: false }]);
});
