/**
 * What a press on the Board means for the reader that is open.
 *
 * In the large window or a docked one that covers the canvas: anywhere in the Board pane outside the window (the index and the Area
 * header too) closes it. Beside the canvas: anything in the Area except another card (the card does its own thing, and the reader shows
 * it), so a row header, "+N more", the pager, a tab or empty space closes it and still does its own action; the open card, pressed again,
 * closes it and does nothing else.
 */

import type { ReaderLayout } from './boardReaderLayout.js';
import type { OpenReader } from './boardState.js';
import { BOARD_NODE, nodeById } from './canvasView.js';

interface PressedBeside {
  reader: OpenReader;
  /** Inside an Area, or on the overview. */
  areaOpen: boolean;
  /** The reader is docked over the canvas instead of beside it. */
  covers: boolean;
  layout: ReaderLayout;
  /** The card that is lit for the reader. */
  card: string | null;
  /** The control the reader was opened from. */
  opener: HTMLElement | null;
}

/** What a press on `target` does to the open reader: nothing, close it, or close it because its own card was pressed again. */
export function pressMeans(target: EventTarget | null, { reader, areaOpen, covers, layout, card, opener }: PressedBeside): 'no' | 'close' | 'same' {
  if (!(target instanceof Element) || target.closest('[data-board-reader]')) return 'no';
  // The panel's own Expand / Show chat and Close change the room the Board has, not what it shows: the reader stays open
  if (target.closest('[data-pane-actions]')) return 'no';
  if (areaOpen) {
    if (!target.closest('#board-area')) return 'close';
    const nodeEl = target.closest(BOARD_NODE);
    if (!nodeEl) return 'close';
    if (/react-flow__node-(fold|more|pager|step)(\s|$)/.test(nodeEl.getAttribute('class') ?? '')) return 'close';
    if (card !== null && nodeEl.matches(nodeById(card)) && !target.closest('[data-story-variant]')) return 'same';
    return layout === 'large' || covers ? 'close' : 'no';
  }
  // Level 0 overview:
  if (!target.closest('#board-overview')) return 'close';
  const clickedBtn = target.closest('button');
  const openPath = reader.target.path;
  const openCard = reader.target.card;
  const clickedCard = clickedBtn?.getAttribute('data-card');
  const clickedPath = clickedBtn?.getAttribute('data-path');
  const isSameThumbnail = Boolean(
    clickedBtn &&
    openPath &&
    (openCard && clickedCard ? clickedCard === openCard
      : clickedPath ? clickedPath === openPath
      : (
        clickedBtn === opener ||
        clickedBtn.getAttribute('aria-label') === (reader.target.title || openPath) ||
        clickedBtn.querySelector(`img[src*="${encodeURIComponent(openPath)}"]`) ||
        clickedBtn.querySelector(`img[src*="${openPath}"]`)
      ))
  );
  if (isSameThumbnail) return 'same';
  if (layout === 'large' || covers) return 'close';
  if (clickedBtn) {
    const isAnotherThumb = Boolean(
      clickedBtn.hasAttribute('data-path') ||
      clickedBtn.getAttribute('aria-label')?.includes('Picture') ||
      clickedBtn.querySelector('img')
    );
    if (isAnotherThumb) return 'no';
    return 'close';
  }
  return 'close';
}
