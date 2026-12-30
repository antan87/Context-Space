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
export type MenuPlace = 'Overview' | 'Record' | 'Plan' | 'Artifacts' | 'Pull requests' | 'Insights' | 'Skills';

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
  const places: MenuPlace[] = kind === 'active' ? ['Plan', 'Artifacts', 'Pull requests', 'Insights', 'Overview', 'Skills'] : ['Plan', 'Artifacts', 'Record'];
  for (const place of places) await expect(placeLink(page, place)).toBeVisible();
  for (const place of (kind === 'active' ? ['Record'] : ['Overview', 'Pull requests', 'Insights', 'Skills']) as MenuPlace[]) await expect(placeLink(page, place)).toHaveCount(0);
  // The old rail and its Sessions item are gone; Session history is in Find.
  await expect(page.getByRole('navigation', { name: 'Workspace', exact: true })).toHaveCount(0);
  await expect(menu.getByRole('link', { name: /^Sessions/ })).toHaveCount(0);
}

// ─── The chat with one destination beside it (1c): what the Board / Split / Chat switch did, through the destination's own controls ───

export const SHOW_CHAT = 'Show the chat beside this';
export const HIDE_CHAT = 'Hide the chat and give this the whole width';
export const CLOSE_DESTINATION = 'Close this panel and give the chat the whole screen';
const onScreen = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).filter({ visible: true });
/** The open destination's Expand / Show chat toggle, whichever it shows now. */
export const chatToggle = (page: Page) => onScreen(page, SHOW_CHAT).or(onScreen(page, HIDE_CHAT));
/** The open destination's Close. */
export const closeDestination = (page: Page) => onScreen(page, CLOSE_DESTINATION);

/** The Board on screen: opened from the menu (Plan) unless the address is already the Board. Waits for its own controls. */
async function showBoard(page: Page) {
  if (!/#\/workspaces\/[^/?#]+\/board(?:$|[/?#])/.test(page.url())) await openPlace(page, 'Plan');
  await expect(page.getByRole('region', { name: 'Board', exact: true })).toBeVisible();
  await expect(closeDestination(page)).toBeVisible();
}

/** The Board with the chat beside it (the old "Split"). Needs room for both. */
export async function boardWithChat(page: Page) {
  await showBoard(page);
  // On a laptop window the menu gives its room up, which is what the chat beside the Board needs
  const menu = page.getByRole('button', { name: 'Menu', exact: true });
  if (!(await chatToggle(page).isVisible()) && await menu.getAttribute('aria-expanded') === 'true') await menu.click();
  await expect(chatToggle(page)).toBeVisible();
  if (await onScreen(page, SHOW_CHAT).isVisible()) await onScreen(page, SHOW_CHAT).click();
  await expect(onScreen(page, HIDE_CHAT)).toBeVisible();
}

/** The Board by itself (the old "Board"): Expand where the chat is beside it; with no room for two it is alone already. */
export async function boardAlone(page: Page) {
  await showBoard(page);
  if (await onScreen(page, HIDE_CHAT).isVisible()) await onScreen(page, HIDE_CHAT).click();
  await expect(onScreen(page, HIDE_CHAT)).toHaveCount(0);
}

/** The chat by itself (the old "Chat"): Close the open destination, or the menu's Conversation when none is open. */
export async function chatAlone(page: Page) {
  const close = closeDestination(page);
  // Any address but the chat's has a destination open: wait for its Close rather than race it while it draws
  if (!/#\/workspaces\/[^/?#]+\/chat(?:$|[/?#])/.test(page.url())) {
    await expect(close).toBeVisible();
    // The address changes a moment before the page does. A click keeps the button it found first, and that of the page
    // just left stays in the document, hidden: so look for it again instead of waiting for that one.
    await expect(async () => {
      if (await close.isVisible()) await close.click({ timeout: 1_000 });
      await expect(close).toHaveCount(0, { timeout: 1_000 });
    }).toPass();
  } else if (await close.isVisible()) await close.click();
  await expect(close).toHaveCount(0);
}

/** The chat is beside the open destination (the old "Split" pressed). */
export async function expectChatBeside(page: Page) {
  await expect(onScreen(page, HIDE_CHAT)).toBeVisible();
}

/** The Board alone or with the chat beside it, by the old switch's names. */
export const boardIn = (page: Page, mode: 'board' | 'split') => (mode === 'board' ? boardAlone(page) : boardWithChat(page));
