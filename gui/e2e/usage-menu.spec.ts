import { expect, test } from './fixtures';

test('the top bar asks for limits only when Usage is opened, and says when one is close', async ({ page }) => {
  const account = () => ({ agent: 'claude', name: 'Claude', reported: true, limits: {
    status: 'ok', resetsAt: null, reportedAt: Date.now(),
    windows: [{ label: 'Five-hour limit', usedPercent: 91, resetsAt: Date.now() + 38 * 60_000, status: 'ok' }],
  } });
  let checks = 0;
  await page.route('**/api/usage', (route) => route.fulfill({ json: checks ? [account()] : [] }));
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

  // The whole page is one step further, without a workspace, and shows the same check instead of asking again.
  await page.route('**/api/usage/tokens?*', (route) => route.fulfill({ json: { range: '7d', from: 0, to: 1, buckets: [], harnesses: [] } }));
  await page.route('**/api/usage/skills', (route) => route.fulfill({ json: { known: ['claude'], library: 0, skills: [{ harness: 'claude', name: 'review', source: 'personal', indexTokens: 5, fullTokens: 50 }] } }));
  await popup.getByRole('link', { name: 'All accounts & usage' }).click();
  await expect(popup).toBeHidden();
  await expect(page.getByRole('heading', { name: 'AI accounts & usage' })).toBeVisible();
  await expect(page.locator('[data-usage-tool="claude"]')).toContainText('91% used');
  expect(checks).toBe(2);

  await page.locator('[data-usage-tool="claude"]').getByRole('button', { name: 'Claude details' }).click();
  await expect(page.getByRole('dialog', { name: 'Claude' })).toContainText('Five-hour limit');
  await page.keyboard.press('Escape');
  await page.getByRole('tab', { name: 'Skills' }).click();
  await page.getByRole('button', { name: 'Only in Claude' }).click();
  await expect(page.getByRole('button', { name: 'review' })).toBeVisible();
});

test('the app stays when the contents of Usage cannot be loaded', async ({ page }) => {
  await page.route(/UsageMenuContents/, (route) => route.abort());
  await page.route('**/api/usage', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/usage/check', (route) => route.fulfill({ json: [] }));
  await page.goto('/');
  await page.locator('[data-usage-button]').click();
  await expect(page.getByRole('dialog', { name: 'Usage' }).getByRole('button', { name: 'Reload' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-usage-button]')).toBeVisible();
});
