/**
 * Opening a row of the open Area, its tabs and its pages. The control that was pressed is drawn anew when the row changes, so the keyboard
 * is put on the row's control again.
 */

import { useCallback, useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import type { WhatsNewView } from '../plan/whatsNew.js';
import type { BoardArea } from './areas/types.js';
import type { BoardView } from './boardData.js';
import type { BoardNode } from './boardLayout.js';
import { areaLayout, type LooseTab } from './boardRows.js';
import { findThreadChain, nodeHolds } from './boardThread.js';

interface OpenRow { areaId: string; rowId: string; page: number }

interface RowActionsOptions {
  steppedAreaId: string | undefined;
  activeArea: BoardArea | undefined;
  areaReady: boolean;
  areaCanvasContainer: HTMLElement | null;
  areaCanvasSize: { width: number; height: number };
  areaNodes: BoardNode[];
  board: BoardView | undefined;
  boardNewsView: WhatsNewView | undefined;
  openState: OpenRow | null;
  setOpenState: Dispatch<SetStateAction<OpenRow | null>>;
  openRow: string | null;
  openPage: number;
  looseTab: LooseTab | undefined;
  chooseTab: (areaId: string, tab: LooseTab) => void;
  threadSelectedId: string | null;
  setThreadSelectedId: Dispatch<SetStateAction<string | null>>;
  /** Set while the Board moves the keyboard itself, so that the view does not follow it. */
  focusingRef: RefObject<boolean>;
}

export function useRowActions({
  steppedAreaId, activeArea, areaReady, areaCanvasContainer, areaCanvasSize, areaNodes, board, boardNewsView,
  openState, setOpenState, openRow, openPage, looseTab, chooseTab, threadSelectedId, setThreadSelectedId, focusingRef,
}: RowActionsOptions) {
  // Opening or closing a row: the control that was pressed is swapped for another node, so the keyboard is put on the row's control again
  const rowFocus = useRef<{ rowId: string; pressed: HTMLElement | null } | null>(null);
  const rowFocusFrames = useRef(0);
  const keepFocusOn = useCallback((rowId: string) => {
    rowFocusFrames.current = 0;
    rowFocus.current = { rowId, pressed: document.activeElement instanceof HTMLElement ? document.activeElement : null };
  }, []);
  // A press that changes what the row shows ends the thread only when what it then shows holds nothing of it (no card of it, no "+N more", pager or header that holds one): the board is never left dark with nothing lit
  const keepsThread = useCallback((next: { openRow: string | null; page: number; tab: LooseTab | undefined }) => {
    if (!threadSelectedId || !activeArea || !areaReady) return false;
    const { nodes } = areaLayout(activeArea, { news: boardNewsView, size: areaCanvasSize, openRow: next.openRow, page: next.page, ...(next.tab ? { tab: next.tab } : {}) });
    const reached = findThreadChain({ selectedId: threadSelectedId, nodes: nodes as BoardNode[], links: board?.links ?? [], cards: board?.cards ?? [] });
    reached.delete(threadSelectedId);
    return nodes.some((node) => reached.has(node.id) || nodeHolds(node as BoardNode)?.some((id) => reached.has(id)));
  }, [threadSelectedId, activeArea, areaReady, boardNewsView, areaCanvasSize, board]);
  const toggleRow = useCallback((rowId: string) => {
    keepFocusOn(rowId);
    const closing = openState && openState.areaId === steppedAreaId && openState.rowId === rowId;
    if (!keepsThread({ openRow: closing ? null : rowId, page: 0, tab: looseTab })) setThreadSelectedId(null);
    setOpenState((curr) => {
      if (!steppedAreaId) return null;
      return curr && curr.areaId === steppedAreaId && curr.rowId === rowId ? null : { areaId: steppedAreaId, rowId, page: 0 };
    });
  }, [steppedAreaId, keepFocusOn, keepsThread, openState, looseTab, setThreadSelectedId, setOpenState]);
  const setRowTab = useCallback((rowId: string, tab: LooseTab) => {
    if (!steppedAreaId) return;
    if (!keepsThread({ openRow: openRow, page: openRow === rowId ? 0 : openPage, tab })) setThreadSelectedId(null);
    chooseTab(steppedAreaId, tab);
    setOpenState((curr) => (curr && curr.areaId === steppedAreaId && curr.rowId === rowId ? { ...curr, page: 0 } : curr));
  }, [steppedAreaId, chooseTab, keepsThread, openRow, openPage, setThreadSelectedId, setOpenState]);
  const setRowPage = useCallback((rowId: string, page: number) => {
    if (!keepsThread({ openRow: rowId, page: Math.max(0, page), tab: looseTab })) setThreadSelectedId(null);
    setOpenState((curr) => (steppedAreaId && curr && curr.rowId === rowId ? { ...curr, page: Math.max(0, page) } : curr));
  }, [steppedAreaId, keepsThread, looseTab, setThreadSelectedId, setOpenState]);
  // The control that was pressed may be swapped for another one a frame or two after the row changes (it is drawn then), so for
  // a few frames the keyboard is put on the row's control whenever the pressed one is gone
  const [rowFocusTick, setRowFocusTick] = useState(0);
  useEffect(() => {
    const pending = rowFocus.current;
    if (!pending) return;
    const gone = !pending.pressed?.isConnected || pending.pressed.matches(':disabled') || document.activeElement === document.body || document.activeElement === null;
    const controls = Array.from(areaCanvasContainer?.querySelectorAll<HTMLElement>('[data-row-control]') ?? []).filter((el) => el.dataset.rowControl === pending.rowId);
    if (gone && controls[0]) {
      rowFocus.current = null;
      focusingRef.current = true;
      controls[0].focus({ preventScroll: true });
      focusingRef.current = false;
      return;
    }
    if (rowFocusFrames.current >= 12) { rowFocus.current = null; return; }
    const frame = requestAnimationFrame(() => { rowFocusFrames.current += 1; setRowFocusTick((tick) => (tick + 1) % 1000); });
    return () => cancelAnimationFrame(frame);
  }, [areaNodes, areaCanvasContainer, rowFocusTick, focusingRef]);

  return { keepFocusOn, toggleRow, setRowTab, setRowPage };
}
