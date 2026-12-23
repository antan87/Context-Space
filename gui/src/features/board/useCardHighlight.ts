/**
 * Lights a card for a moment, so that the eye finds what a jump or the reader went to.
 */

import { useEffect, useLayoutEffect, useState } from 'react';
import type { BoardNode } from './boardLayout.js';
import { BOARD_NODE, nodeById } from './canvasView.js';

/** `areaNodes` and `storyEntry` are what is drawn: when that changes, the light is put on the card again. */
export function useCardHighlight(areaCanvasContainer: HTMLElement | null, areaNodes: BoardNode[], storyEntry: string | null) {
  const [highlightedNode, setHighlightedNode] = useState<{ id: string; request: number } | null>(null);

  useEffect(() => {
    if (!highlightedNode) return;
    const timer = setTimeout(() => {
      setHighlightedNode((curr) => (curr?.request === highlightedNode.request ? null : curr));
    }, 2200);
    return () => clearTimeout(timer);
  }, [highlightedNode]);

  useLayoutEffect(() => {
    const nodes = areaCanvasContainer?.querySelectorAll<HTMLElement>(BOARD_NODE) ?? [];
    for (const el of Array.from(nodes)) {
      if (highlightedNode && el.matches(nodeById(highlightedNode.id))) {
        el.setAttribute('data-highlighted', 'true');
      } else if (el.hasAttribute('data-highlighted')) {
        el.removeAttribute('data-highlighted');
      }
    }
  }, [highlightedNode, areaCanvasContainer, areaNodes, storyEntry]);

  return setHighlightedNode;
}
