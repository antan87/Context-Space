/**
 * Marks the thread of the selected card on the canvas (what it is linked to, its step and its commits), and the card the reader shows.
 * The marks are attributes on what React Flow drew, so that selecting a card draws nothing again.
 */

import { useLayoutEffect, useMemo } from 'react';
import type { Edge } from '@xyflow/react';
import type { OverviewNode } from './areas/types.js';
import type { BoardView } from './boardData.js';
import type { BoardNode } from './boardLayout.js';
import type { OpenReader, SteppedState } from './boardState.js';
import { findThreadChain, nodeHolds } from './boardThread.js';
import { BOARD_NODE, nodeById } from './canvasView.js';

interface ThreadMarksOptions {
  threadSelectedId: string | null;
  stepped: SteppedState;
  board: BoardView | undefined;
  reader: OpenReader | null;
  activeReaderCardId: string | null;
  areaCanvasContainer: HTMLElement | null;
  areaNodes: BoardNode[];
  areaEdges: Edge[];
  stageContainer: HTMLElement | null;
  overviewNodes: OverviewNode[];
  overviewLines: Edge[];
}

export function useThreadMarks({ threadSelectedId, stepped, board, reader, activeReaderCardId, areaCanvasContainer, areaNodes, areaEdges, stageContainer, overviewNodes, overviewLines }: ThreadMarksOptions) {
  const threadChain = useMemo(() => {
    if (!threadSelectedId) return null;
    const nodes = stepped ? areaNodes : (overviewNodes as unknown as BoardNode[]);
    const chain = findThreadChain({
      selectedId: threadSelectedId,
      nodes,
      links: board?.links ?? [],
      cards: board?.cards ?? [],
    });
    // What the thread reaches that is not drawn (a picture on the other tab, behind "+N more") is stood for by what holds it: the line goes there
    if (stepped) {
      for (const node of nodes) {
        if (nodeHolds(node)?.some((id) => chain.has(id))) chain.add(node.id);
      }
    }
    return chain;
  }, [threadSelectedId, stepped, areaNodes, overviewNodes, board]);

  useLayoutEffect(() => {
    const container = stepped ? areaCanvasContainer : stageContainer;
    if (!container) return;
    const mark = () => {
    const flowEl = container.querySelector<HTMLElement>('.board-flow');
    if (flowEl) {
      // While the reader is open the board stays readable: the thread is not dimmed, and the open card is marked
      if (threadSelectedId && !reader) {
        flowEl.setAttribute('data-thread-active', 'true');
      } else {
        flowEl.removeAttribute('data-thread-active');
      }
    }
    const nodes = container.querySelectorAll<HTMLElement>(BOARD_NODE);
    for (const el of Array.from(nodes)) {
      const id = el.dataset.id;
      if (reader && activeReaderCardId && el.matches(nodeById(activeReaderCardId))) el.setAttribute('data-reader-open', 'true');
      else el.removeAttribute('data-reader-open');
      if (!threadSelectedId || !threadChain || reader) {
        el.removeAttribute('data-thread');
        el.removeAttribute('data-thread-selected');
      } else if (id === threadSelectedId) {
        el.setAttribute('data-thread', 'active');
        el.setAttribute('data-thread-selected', 'true');
      } else if (id && threadChain.has(id)) {
        el.setAttribute('data-thread', 'active');
        el.removeAttribute('data-thread-selected');
      } else {
        el.removeAttribute('data-thread');
        el.removeAttribute('data-thread-selected');
      }
    }
    const edges = container.querySelectorAll<SVGElement>('.react-flow__edge');
    const currentEdges = stepped ? areaEdges : overviewLines;
    for (const el of Array.from(edges)) {
      const id = el.getAttribute('data-id') || el.id?.replace(/^react-flow__edge-/, '');
      if (!threadSelectedId || !threadChain || !id || reader) {
        el.removeAttribute('data-thread');
      } else {
        const edgeData = currentEdges.find((e) => e.id === id);
        if (edgeData && threadChain.has(edgeData.source) && threadChain.has(edgeData.target)) {
          el.setAttribute('data-thread', 'active');
        } else {
          el.removeAttribute('data-thread');
        }
      }
    }
    };
    mark();
    // The canvas draws a node a frame after the layout changed (a "+N more" that comes with another tab): it is marked when it appears
    const watch = new MutationObserver(mark);
    watch.observe(container, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, [
    threadSelectedId,
    threadChain,
    reader,
    activeReaderCardId,
    stepped,
    areaCanvasContainer,
    stageContainer,
    areaNodes,
    overviewNodes,
    areaEdges,
    overviewLines,
  ]);
}
