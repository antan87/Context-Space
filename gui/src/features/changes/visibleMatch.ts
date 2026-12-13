/**
 * Whether something matching `selector` is open and can be used. Open files that are not shown stay mounted but inert; a Find box
 * left open in one of them takes no keys and must not block any in the file that is shown.
 */
export function visibleMatch(selector: string): boolean {
  return Array.from(document.querySelectorAll(selector)).some((element) => !element.closest('[inert]'));
}
