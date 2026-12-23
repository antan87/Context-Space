/**
 * The control the keyboard was on when the person jumped somewhere else on the Board: described when they leave, and found again when they
 * come back. It is described by what it is, not kept as an element, because the canvas is drawn anew in between.
 */

import { firstControl } from './boardActions.js';
import type { BoardTrailFocus } from './boardTrail.js';
import { BOARD_NODE, nodeById } from './canvasView.js';

export function describeTrailFocus(active: HTMLElement | null, originAreaId?: string): BoardTrailFocus | null {
  const nodeEl = active?.closest<HTMLElement>(BOARD_NODE);
  const rawTestId = active?.dataset?.testid ?? active?.closest<HTMLElement>('[data-testid]:not(.react-flow__node):not([data-testid^="rf__"])')?.dataset?.testid;
  const testId = rawTestId?.startsWith('rf__') ? undefined : rawTestId;
  const navItem = active?.dataset?.navItem ?? active?.closest<HTMLElement>('[data-nav-item]')?.dataset?.navItem;
  const countKind = active?.dataset?.countKind ?? active?.closest<HTMLElement>('[data-count-kind]')?.dataset?.countKind;
  const ariaLabel = active?.getAttribute('aria-label') ?? (active instanceof HTMLAnchorElement ? active.textContent?.trim() : undefined);
  const nodeId = originAreaId ?? nodeEl?.dataset?.id ?? nodeEl?.getAttribute?.('data-id');
  return active ? {
    ...(nodeId ? { nodeId } : {}),
    ...(ariaLabel ? { ariaLabel } : {}),
    ...(testId ? { testId } : {}),
    ...(active.id ? { id: active.id } : {}),
    ...(navItem ? { navItem } : {}),
    ...(countKind ? { countKind } : {}),
  } : null;
}

export function findTrailFocus(focus: BoardTrailFocus, container: HTMLElement): HTMLElement | null {
  let target: HTMLElement | null = null;

  if (focus.countKind && focus.nodeId) {
    const nodeEl = container.querySelector<HTMLElement>(nodeById(focus.nodeId))
      ?? document.querySelector<HTMLElement>(nodeById(focus.nodeId));
    if (nodeEl) {
      target = nodeEl.querySelector<HTMLElement>(`button[data-count-kind="${focus.countKind}"]`);
    }
  }

  if (!target && focus.countKind) {
    target = container.querySelector<HTMLElement>(`button[data-count-kind="${focus.countKind}"]`)
      ?? document.querySelector<HTMLElement>(`button[data-count-kind="${focus.countKind}"]`);
  }

  if (!target && focus.navItem) {
    target = container.querySelector<HTMLElement>(`button[data-nav-item="${focus.navItem}"]`)
      ?? document.querySelector<HTMLElement>(`button[data-nav-item="${focus.navItem}"]`);
  }

  if (!target && focus.testId) {
    target = container.querySelector<HTMLElement>(`[data-testid="${focus.testId}"]`) ?? document.querySelector<HTMLElement>(`[data-testid="${focus.testId}"]`);
  }

  if (!target && focus.nodeId) {
    const nodeEl = container.querySelector<HTMLElement>(nodeById(focus.nodeId))
      ?? document.querySelector<HTMLElement>(nodeById(focus.nodeId));
    if (nodeEl) {
      if (focus.ariaLabel) {
        target = nodeEl.querySelector<HTMLElement>(`[aria-label="${focus.ariaLabel.replace(/["\\]/g, '\\$&')}"]`)
          ?? Array.from(nodeEl.querySelectorAll<HTMLButtonElement | HTMLAnchorElement>('button, a')).find((el) => el.textContent?.trim() === focus.ariaLabel)
          ?? null;
      }
      if (!target && !focus.ariaLabel) {
        target = firstControl(nodeEl, 'button') ?? firstControl(nodeEl) ?? nodeEl;
      }
    }
  }

  if (!target && focus.ariaLabel) {
    target = container.querySelector<HTMLElement>(`[aria-label="${focus.ariaLabel.replace(/["\\]/g, '\\$&')}"]`)
      ?? Array.from(container.querySelectorAll<HTMLButtonElement | HTMLAnchorElement>('button, a')).find((el) => el.textContent?.trim() === focus.ariaLabel)
      ?? document.querySelector<HTMLElement>(`[aria-label="${focus.ariaLabel.replace(/["\\]/g, '\\$&')}"]`);
  }

  if (!target && focus.id) {
    target = document.getElementById(focus.id);
  }

  if (!target?.isConnected) return null;
  return target.matches('button, a, input, select, textarea, [tabindex]') ? target : firstControl(target, 'button') ?? firstControl(target) ?? target;
}
