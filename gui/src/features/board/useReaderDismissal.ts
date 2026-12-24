/**
 * Closing the reader: a press outside it (`readerPress.ts` says which presses count), or Escape.
 */

import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { isCodeWindowOpen } from '../workspace-shell/codeWindowOpen.js';
import { escapeReachesNavigation, navigationAction } from '../workspace-shell/navigationContract.js';
import type { ReaderLayout } from './boardReaderLayout.js';
import { backTarget } from './boardReaderTrail.js';
import type { OpenReader, SteppedState } from './boardState.js';
import { pressMeans } from './readerPress.js';

interface ReaderDismissalOptions {
  root: RefObject<HTMLDivElement | null>;
  active: boolean;
  reader: OpenReader | null;
  layout: ReaderLayout;
  stepped: SteppedState;
  /** The docked reader covers the canvas: inside an Area, and on the overview. */
  areaCovers: boolean;
  stageCovers: boolean;
  activeReaderCardId: string | null;
  openerRef: RefObject<HTMLElement | null>;
  /** The narrow Board's index is open: Escape is its own then. */
  drawerOpen: boolean;
  /** Set when the control that was pressed keeps the keyboard, so that closing the reader leaves it there. */
  skipFocusReturnRef: RefObject<boolean>;
  closeReader: () => void;
  goBack: () => void;
}

export function useReaderDismissal({ root, active, reader, layout, stepped, areaCovers, stageCovers, activeReaderCardId, openerRef, drawerOpen, skipFocusReturnRef, closeReader, goBack }: ReaderDismissalOptions) {
  // The press must begin and end outside, so a text selected in the window and dragged out of it does not close it. The reader's own menu is
  // out of the DOM of this pane (a portal), and a press that only dismisses that menu does not also close the reader.
  useEffect(() => {
    const pane = root.current;
    if (!reader || !pane) return undefined;
    const press: { down: 'no' | 'close' | 'same'; up: 'no' | 'close' | 'same'; ignored: boolean; x: number; y: number } = { down: 'no', up: 'no', ignored: false, x: 0, y: 0 };
    const currentCovers = stepped ? areaCovers : stageCovers;
    const classify = (target: EventTarget | null) => pressMeans(target, { reader, areaOpen: stepped !== null, covers: currentCovers, layout, card: activeReaderCardId, opener: openerRef.current });
    const onDown = (event: PointerEvent) => {
      press.ignored = document.querySelector('[data-slot="menu-popup"]') !== null;
      press.down = classify(event.target);
      press.up = 'no';
      press.x = event.clientX;
      press.y = event.clientY;
    };
    // A drag (an attempt to pan, or a selection) is not a press
    const onUp = (event: PointerEvent) => {
      press.up = layout !== 'large' && !currentCovers && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 8 ? 'no' : classify(event.target);
    };
    const onClick = (event: MouseEvent) => {
      const { down, up, ignored } = press;
      press.down = 'no';
      press.up = 'no';
      if (down === 'no' || down !== up || ignored) return;
      if (down === 'same') {
        // Nothing else of the press happens: the card would open the reader again, and select its thread
        event.stopPropagation();
      } else if (event.target instanceof Element && event.target.closest('button, a, [role="button"], [role="tab"]')) {
        // The control that was pressed keeps the keyboard
        skipFocusReturnRef.current = true;
      }
      closeReader();
    };
    pane.addEventListener('pointerdown', onDown, true);
    pane.addEventListener('pointerup', onUp, true);
    pane.addEventListener('click', onClick);
    return () => {
      pane.removeEventListener('pointerdown', onDown, true);
      pane.removeEventListener('pointerup', onUp, true);
      pane.removeEventListener('click', onClick);
    };
  }, [reader, layout, areaCovers, stageCovers, stepped, activeReaderCardId, closeReader, openerRef, root, skipFocusReturnRef]);

  // Reader Escape handling. Escape that closes the reader's open menu is the menu's alone: whether one was open is seen first, in the
  // capture phase, because the menu is already closing by the time this listener runs.
  const menuHadEscape = useRef(false);
  const canStepBack = useRef(false);
  useLayoutEffect(() => { canStepBack.current = Boolean(reader && backTarget(reader.trail)); }, [reader]);
  useEffect(() => {
    if (!reader || !active) return;
    const onCapture = (event: globalThis.KeyboardEvent) => { menuHadEscape.current = event.key === 'Escape' && document.querySelector('[data-slot="menu-popup"]') !== null; };
    window.addEventListener('keydown', onCapture, true);
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (!escapeReachesNavigation(event.key, event.defaultPrevented, menuHadEscape.current)) return;
      if (isCodeWindowOpen()) return;
      if (document.querySelector('[role="dialog"]')) return;
      if (drawerOpen) return;
      const target = event.target;
      const inside = target instanceof Node && Boolean(root.current?.contains(target));
      if (!inside && target !== document.body && target !== document.documentElement) return;
      event.preventDefault();
      // One step back: along the trail if there is one, else the reader closes
      if (navigationAction('escape', { scope: 'inline', canGoBack: canStepBack.current }) === 'step-back') goBack();
      else closeReader();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onCapture, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [reader, active, closeReader, goBack, drawerOpen, root]);
}
