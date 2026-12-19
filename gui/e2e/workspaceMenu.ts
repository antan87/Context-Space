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

/** A place in the workspace menu. Plan opens the Board; an archived workspace calls its Overview Record. */
export type MenuPlace = 'Overview' | 'Record' | 'Plan' | 'Artifacts' | 'Skills';

/** The menu's link to a place. Its name may carry a count after the label ("Plan 3 of 10"). */
export const placeLink = (page: Page, place: MenuPlace) =>
  workspaceMenu(page).getByRole('link', { name: new RegExp(`^${place}(?![a-z])`) });

/** Opens a place from the workspace menu, unfolding the menu first where it is folded. */
export async function openPlace(page: Page, place: MenuPlace) {
  const menu = await openWorkspaceMenu(page);
  await menu.getByRole('link', { name: new RegExp(`^${place}(?![a-z])`) }).click();
}

/** Goes back to the conversation from the workspace menu. */
export async function openConversationFromMenu(page: Page) {
  const menu = await openWorkspaceMenu(page);
  await menu.getByRole('button', { name: 'Conversation', exact: true }).click();
}

/** Session history is in Find now, not in the menu. Find opens from its button, as a person does, wherever the keyboard is. */
export async function openSessionHistory(page: Page) {
  await page.getByRole('banner').getByRole('button', { name: 'Find', exact: true }).click();
  await page.getByRole('listbox', { name: 'Destinations' }).getByRole('option', { name: /^Session history/ }).click();
}

/** The places the menu offers: an active workspace has Skills and its Overview; an archived one has its Record and no Skills. */
export async function expectMenuPlaces(page: Page, kind: 'active' | 'archived') {
  const menu = await openWorkspaceMenu(page);
  const places: MenuPlace[] = kind === 'active' ? ['Plan', 'Artifacts', 'Overview', 'Skills'] : ['Plan', 'Artifacts', 'Record'];
  for (const place of places) await expect(placeLink(page, place)).toBeVisible();
  for (const place of (kind === 'active' ? ['Record'] : ['Overview', 'Skills']) as MenuPlace[]) await expect(placeLink(page, place)).toHaveCount(0);
  // The old rail and its Sessions item are gone; Session history is in Find.
  await expect(page.getByRole('navigation', { name: 'Workspace', exact: true })).toHaveCount(0);
  await expect(menu.getByRole('link', { name: /^Sessions/ })).toHaveCount(0);
}
