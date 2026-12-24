import { expect, test } from './fixtures';

test('the top bar asks for limits only when Usage is opened, and says when one is close', async ({ page }) => {
  const account = () => ({ agent: 'claude', name: 'Claude', reported: true, limits: {
    status: 'ok', resetsAt: null, reportedAt: Date.now(),
    windows: [{ label: 'Five-hour limit', usedPercent: 91, resetsAt: Date.now() + 38 * 60_000, status: 'ok' }],
  } });
  let checks = 0;
  await page.route('**/api/usage', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/usage/check', (route) => { checks += 1; return route.fulfill({ json: [account()] }); });
  await page.goto('/');

  const button = page.locator('[data-usage-button]');
  await expect(button).toContainText('Usage');
  expect(checks).toBe(0);
  await button.click();
  const popup = page.getByRole('dialog', { name: 'Usage' });
  await expect(popup.getByText('91% used')).toBeVisible();
  await expect(popup.getByText('Checked just now')).toBeVisible();
  await expect(button).toContainText('Claude 5-hour 91%');
  expect(checks).toBe(1);
  await popup.getByRole('button', { name: 'Check again' }).click();
  await expect.poll(() => checks).toBe(2);
});
