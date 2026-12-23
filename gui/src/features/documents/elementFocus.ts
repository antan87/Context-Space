export function isElementVisible(el: Element | null): el is HTMLElement {
  return Boolean(
    el instanceof HTMLElement
    && el.isConnected
    && !el.closest('[inert], [hidden]')
    && el.getClientRects().length > 0
    && !el.matches(':disabled')
    && el.getAttribute('aria-disabled') !== 'true',
  );
}

export function focusGridCard(list: HTMLElement, card: HTMLElement) {
  const view = list.getBoundingClientRect();
  const bounds = card.getBoundingClientRect();
  if (bounds.top < view.top) list.scrollTop += bounds.top - view.top;
  else if (bounds.bottom > view.bottom) list.scrollTop += bounds.bottom - view.bottom;
  card.focus({ preventScroll: true });
}

export function hasVisibleOverlay(): boolean {
  return Array.from(
    document.querySelectorAll('[role="dialog"], [role="alertdialog"], [data-slot="menu-popup"], [data-slot="popover-popup"]'),
  ).some(isElementVisible);
}
