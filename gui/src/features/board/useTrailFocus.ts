/**
 * Puts the keyboard back on the control a jump was made from, when the person goes back along the Board's trail.
 */

import { useCallback, useEffect, useLayoutEffect, type RefObject } from 'react';
import type { ReactFlowInstance } from '@xyflow/react';
import type { OverviewNode } from './areas/types.js';
import { firstControl } from './boardActions.js';
import type { SteppedState } from './boardState.js';
import type { BoardTrail, BoardTrailFocus } from './boardTrail.js';
import { findTrailFocus } from './boardTrailFocus.js';
import { nodeById, revealOverviewNode } from './canvasView.js';

interface TrailFocusOptions {
  /** The control to go back to, until it is found or the person presses somewhere. */
  boardBackFocusRef: RefObject<BoardTrailFocus | null>;
  boardTrail: BoardTrail;
  root: RefObject<HTMLDivElement | null>;
  stepped: SteppedState;
  steppedRef: RefObject<SteppedState>;
  areaCanvasContainer: HTMLElement | null;
  foldOpen: boolean;
  /** Set while the Board moves the keyboard itself, so that the view does not follow it. */
  focusingRef: RefObject<boolean>;
  overviewFlowRef: RefObject<ReactFlowInstance<OverviewNode> | null>;
  overviewNodes: OverviewNode[];
  stageSize: { width: number; height: number };
  viewport: { x: number; y: number; zoom: number } | null;
  overviewTakenRef: RefObject<boolean>;
  takeOverview: () => void;
}

export function useTrailFocus({
  boardBackFocusRef, boardTrail, root, stepped, steppedRef, areaCanvasContainer, foldOpen, focusingRef,
  overviewFlowRef, overviewNodes, stageSize, viewport, overviewTakenRef, takeOverview,
}: TrailFocusOptions) {
  const restoreBoardFocus = useCallback((focus: BoardTrailFocus, container: HTMLElement | null): boolean => {
    if (!container) return false;
    if (steppedRef.current?.phase === 'closing') return false;

    const target = findTrailFocus(focus, container);
    if (target) {
      if (focus.nodeId && overviewFlowRef.current) {
        const overviewNode = overviewNodes.find((n) => n.id === focus.nodeId);
        if (overviewNode) {
          revealOverviewNode(overviewFlowRef.current, overviewNode, stageSize, takeOverview, overviewTakenRef.current ? undefined : viewport ?? undefined);
        }
      }

      focusingRef.current = true;
      target.focus({ preventScroll: true });
      focusingRef.current = false;

      return document.activeElement === target;
    }
    return false;
  }, [overviewNodes, stageSize, takeOverview, viewport, steppedRef, overviewFlowRef, overviewTakenRef, focusingRef]);

  useLayoutEffect(() => {
    const focus = boardBackFocusRef.current;
    if (!focus) return;
    if (stepped?.phase === 'closing') return;
    const container = stepped?.phase === 'open' ? areaCanvasContainer : root.current;
    if (restoreBoardFocus(focus, container) && document.activeElement !== document.body) {
      boardBackFocusRef.current = null;
    }
  }, [boardTrail, stepped, areaCanvasContainer, restoreBoardFocus, boardBackFocusRef, root]);

  useEffect(() => {
    const focus = boardBackFocusRef.current;
    if (!focus) return;
    let frame: number;
    let cancelled = false;
    const deadline = Date.now() + 2000;

    const check = () => {
      if (cancelled) return;
      const currentFocus = boardBackFocusRef.current;
      if (!currentFocus) return;
      if (steppedRef.current?.phase === 'closing') {
        frame = requestAnimationFrame(check);
        return;
      }
      const container = steppedRef.current?.phase === 'open' ? areaCanvasContainer : root.current;
      if (restoreBoardFocus(currentFocus, container)) {
        if (document.activeElement === document.body) {
          frame = requestAnimationFrame(check);
          return;
        }
        boardBackFocusRef.current = null;
        return;
      }
      if (Date.now() < deadline) {
        frame = requestAnimationFrame(check);
      } else {
        if (currentFocus.nodeId) {
          const nodeEl = container?.querySelector<HTMLElement>(nodeById(currentFocus.nodeId))
            ?? document.querySelector<HTMLElement>(nodeById(currentFocus.nodeId));
          if (nodeEl) {
            const fallback = firstControl(nodeEl, 'button') ?? firstControl(nodeEl);
            if (fallback) fallback.focus({ preventScroll: true });
          }
        }
        boardBackFocusRef.current = null;
      }
    };

    frame = requestAnimationFrame(check);
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  }, [boardTrail, stepped, areaCanvasContainer, restoreBoardFocus, foldOpen, boardBackFocusRef, root, steppedRef]);
}
