import { workspace } from './boardHelpers';
import { test, expect } from './fixtures';
import { checkpoint, planFile, step } from './planData';

test.use({ workspacesData: [[workspace], { option: true }], viewport: { width: 1280, height: 800 } });

// One journey through the whole app. What else a step can do is in src/features/board/stepTicking.screen.test.tsx.
test('a step ticked on the Board is sent, moves to what was just finished, and still counts after the app loads again', async ({ page }) => {
  let done = false;
  const plan = () => planFile({
    title: 'Reports CSV export',
    checkpoints: [checkpoint('Reports export to CSV', { steps: [step('Write the CSV writer', done), step('Background job queue for large exports')] })],
  });
  await page.route('**/api/workspace/demo/plan', (route) => route.fulfill({ json: plan() }));
  await page.route('**/api/workspace/demo/plan/steps/write-the-csv-writer/tick', (route) => {
    ({ done } = route.request().postDataJSON());
    return route.fulfill({ json: { message: 'Step marked done.', plan: plan() } });
  });
  const area = page.locator('#board-area');
  const card = page.locator('#board-overview button.board-area');

  await page.goto('/#/workspaces/demo/board');
  await expect(card).toContainText('0 of 2 steps');
  await card.click();
  await area.getByTestId('step-checkbox-write-the-csv-writer').click();
  await expect(area.getByRole('group', { name: /^Just finished/ })).toContainText('Write the CSV writer');
  await expect(area.getByRole('group', { name: /^Open steps/ })).not.toContainText('Write the CSV writer');
  expect(done).toBe(true);

  await page.goto('about:blank');
  await page.goto('/#/workspaces/demo/board');
  await expect(card).toContainText('1 of 2 steps');
});
