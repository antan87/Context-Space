import { expect, type Page } from '@playwright/test';

export const workspaceMenu = (page: Page) => page.getByRole('navigation', { name: 'This work', exact: true }).and(page.locator(':not([data-closed] *)'));
export const allWork = (page: Page) => page.getByRole('main', { name: 'All work', exact: true });

export async function openWorkspaceMenu(page: Page) {
  const menu = workspaceMenu(page);
  if (await menu.isVisible()) return menu;
  const toggle = page.getByRole('button', { name: 'Menu', exact: true });
  await expect(toggle).toBeVisible();
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
  await expect(menu).toBeVisible();
  return menu;
}

const allWorkAddress = /#\/all-work$/;

export async function openAllWork(page: Page) {
  if (!allWorkAddress.test(page.url())) {
    const workspaceRoute = /#\/workspaces\/([^/?#]+)(?:\/([^/?#]+))?/.exec(page.url());
    const opener = workspaceRoute ? await openWorkspaceMenu(page) : page.getByRole('banner');
    if (workspaceRoute?.[2] === 'chat' && await opener.getByRole('button', { name: 'Conversation', exact: true }).isVisible()) {
      // A direct chat address pins its session when the chat destination mounts.
      const branch = JSON.stringify(decodeURIComponent(workspaceRoute[1]!));
      await expect(page.locator(`[data-workspace-pane=${branch}]`)).toBeAttached({ timeout: 20_000 });
    }
    await opener.getByRole('button', { name: 'All work', exact: true }).click();
  }
  await expect(page).toHaveURL(allWorkAddress);
  const surface = allWork(page);
  await expect(surface).toBeVisible();
  return surface;
}

export async function closeAllWork(page: Page) {
  const surface = allWork(page);
  if (allWorkAddress.test(page.url())) {
    await surface.getByRole('button', { name: 'Back', exact: true }).click();
  }
  await expect(page).not.toHaveURL(allWorkAddress);
  await expect(surface).not.toBeAttached();
}

export async function openGlobalMenu(page: Page) {
  const surface = await openAllWork(page);
  await surface.getByRole('button', { name: 'Global menu', exact: true }).click();
  return page.getByRole('menu');
}
