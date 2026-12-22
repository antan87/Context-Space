import { waitForMark } from './marks.mjs';

/** Time the navigation and the first usable frame on the same renderer clock. */
export async function openBoard(page, id) {
  const since = await page.evaluate((id) => {
    const start = performance.now();
    location.hash = `#/workspaces/${id}`;
    return start;
  }, id);
  // The shell can retain the old Board or hide the new one during layout.
  // Require the destination's seeded checkpoint to actually receive clicks.
  const card = await page.waitForFunction((id) => {
    const button = document.querySelector(`#board-overview button[aria-label^="Review ${id},"]`);
    if (!button || button.disabled || button.closest('[inert]') ||
        !button.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    const rect = button.getBoundingClientRect();
    const target = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return button.contains(target) && performance.now();
  }, id, { timeout: 20_000 });
  const header = await waitForMark(page, 'cs:ws-header', { match: { id, tab: 'board' }, since });
  const readyAt = Math.max(header.at, await card.jsonValue());
  return { headerMs: Math.round(header.at - since), readyMs: Math.round(readyAt - since) };
}

/** Code auto-opens a file. Wait for the changed-files tree to reflect it. */
export async function changedFiles(page) {
  const code = page.getByRole('region', { name: 'Workspace code', exact: true });
  await waitForMark(page, 'cs:diff-ready', { match: { panel: 'code' }, timeout: 20_000 });
  const show = code.getByRole('button', { name: 'Show the file tree' });
  if (await show.isVisible()) await show.click({ timeout: 5_000 });
  const trees = code.getByRole('tree', { name: / changed files$/ });
  await trees.locator('[data-file-path][aria-selected="true"]').first().waitFor({ timeout: 20_000 });
  return trees;
}
