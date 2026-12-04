import { expect, test } from './fixtures';

test('waits through a temporary startup error and opens the requested page', async ({ page, setupMocks, configData }) => {
  void setupMocks;
  let ready = false;
  await page.route('**/api/config', (route) => ready
    ? route.fulfill({ json: configData })
    : route.fulfill({ status: 503, json: { error: 'Starting' } }));

  await page.emulateMedia({ reducedMotion: 'reduce' });
  const unavailable = page.waitForResponse((response) =>
    response.url().endsWith('/api/config') && response.status() === 503);
  await page.goto('/#/overview');
  await unavailable;

  await expect(page.getByRole('status')).toHaveText('Connecting to the local server…');
  const animation = await page.locator('.startup-aura').evaluate(
    (aura) => getComputedStyle(aura, '::before').animationName,
  );
  expect(animation).toBe('none');

  ready = true;
  await expect(page.getByRole('heading', { name: /^Good (morning|afternoon|evening)$/ })).toBeVisible();
  await expect(page).toHaveURL(/#\/overview$/);
});

test('offers keyboard retry after the startup deadline and opens first-run setup', async ({ page, setupMocks, configData }) => {
  void setupMocks;
  let ready = false;
  await page.route('**/api/config', (route) => ready
    ? route.fulfill({ json: { ...configData, exists: false, suggested: { devDir: '/code', workspacesDir: '/workspaces' } } })
    : route.abort('connectionrefused'));
  await page.route('**/api/config/validate', (route) => route.fulfill({ json: { ok: true } }));

  await page.goto('/');
  await expect(page.getByRole('alert')).toHaveText('Couldn’t connect to the local server.', { timeout: 12_000 });

  ready = true;
  const retry = page.getByRole('button', { name: 'Try again' });
  await page.keyboard.press('Tab');
  await expect(retry).toBeFocused();
  await page.keyboard.press('Enter');

  await expect(page.getByRole('heading', { name: 'Set up ContextSpace' })).toBeVisible();
  await expect(page.getByLabel('Code folder', { exact: true })).toHaveValue('/code');
});
