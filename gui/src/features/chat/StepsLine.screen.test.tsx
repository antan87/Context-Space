import { afterEach, beforeEach, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { createRoot, type Root } from 'react-dom/client';
import { flushSync } from 'react-dom';
import type { ConversationActivity } from '../../../../src/agent/conversation-types.js';
import { turnWork } from './chatWork.js';
import { StepsLine } from './StepsLine.js';

let root: Root;
beforeEach(() => {
  document.body.innerHTML = '<div id="line"></div>';
  root = createRoot(document.querySelector('#line')!);
});
afterEach(() => root.unmount());

const step = (title: string, more: Partial<ConversationActivity> = {}): ConversationActivity =>
  ({ kind: 'activity', id: title, title, tool: 'execute', status: 'in_progress', background: true, paths: [], startedAt: Date.now(), ...more });
const show = (...steps: ConversationActivity[]) => {
  const [turn] = turnWork(steps, undefined, []);
  flushSync(() => root.render(<StepsLine turn={turn!} open={false} onToggle={() => {}} renderChecks={() => <button type="button">3 of 4 passed</button>} />));
};

it('goes on saying that it waits for CI after the answer, until the command ends', async () => {
  const watch = step('gh pr checks 733 --watch');
  show(watch);
  await expect.element(page.getByText('Waiting for CI on #733', { exact: true })).toBeVisible();
  await expect.element(page.getByRole('button', { name: '3 of 4 passed' })).toBeVisible();
  show(watch, step('npm run dev'));
  await expect.element(page.getByText('Waiting for CI on #733 · 1 other command still running')).toBeVisible();
  show({ ...watch, status: 'completed', endedAt: Date.now() });
  expect(document.body.textContent).not.toContain('Waiting');
});

it('still counts commands that wait for nothing', async () => {
  show(step('npm run dev'));
  await expect.element(page.getByText('1 command is still running')).toBeVisible();
});
