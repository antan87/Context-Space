import { test, expect } from './fixtures';

const workspace = { id: 'work', branchName: 'work', name: 'Invoices', description: 'Invoices', repos: [], assistants: [], workspacePath: '/ws/work', createdAt: '2026-06-01T00:00:00.000Z' };
test.use({ workspacesData: [[workspace], { scope: 'test' }], locale: 'en-US' });

test('the person picks how dates and times are written, and the whole app follows, also after a reload', async ({ page }, testInfo) => {
  await page.clock.setFixedTime(new Date(2026, 11, 30, 17, 51));
  await page.addInitScript(() => localStorage.setItem('ctxspace_workspace_places_v1', JSON.stringify([
    { route: '/workspaces/work/board', openedAt: new Date(2026, 11, 30, 16, 51).getTime() },
  ])));
  const card = page.getByRole('region', { name: 'Workspaces', exact: true }).getByRole('article').first();
  await page.goto('/#/overview');
  await expect(card).toContainText(/Last opened 4:51\sPM/);

  // Another window changing the setting updates this page right away, without navigating or reloading.
  await page.evaluate(() => window.dispatchEvent(new StorageEvent('storage', {
    key: 'ctxspace_time_format_v1',
    newValue: JSON.stringify({ clock: '24', date: 'iso' }),
  })));
  await expect(card).toContainText('Last opened 16:51');
  await page.evaluate(() => window.dispatchEvent(new StorageEvent('storage', {
    key: 'ctxspace_time_format_v1',
    newValue: JSON.stringify({ clock: 'auto', date: 'auto' }),
  })));
  await expect(card).toContainText(/Last opened 4:51\sPM/);

  await page.goto('/#/settings');
  const time = page.getByRole('combobox', { name: 'Time format' });
  const date = page.getByRole('combobox', { name: 'Date format' });
  await expect(time).toContainText('Same as this computer');
  await time.click();
  await page.getByRole('option', { name: '24-hour (14:32)' }).click();
  await date.click();
  await page.getByRole('option', { name: '2026-12-30', exact: true }).click();
  await expect(time).toHaveText('24-hour (14:32)');
  await expect(date).toHaveText('2026-12-30');
  await page.screenshot({ path: testInfo.outputPath('settings.png') });
  await page.setViewportSize({ width: 420, height: 800 });
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await page.screenshot({ path: testInfo.outputPath('settings-narrow-dark.png') });
  await page.setViewportSize({ width: 1280, height: 800 });

  await page.goto('/#/overview');
  await expect(card).toContainText('Last opened 16:51');
  await page.reload();
  await expect(card).toContainText('Last opened 16:51');
});
