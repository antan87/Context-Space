/**
 * Moving about the Board: into an Area and out of it, a jump to a card, and back along the way the person came.
 */

import { useCallback, useLayoutEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import type { ReactFlowInstance } from '@xyflow/react';
import { invalidateReferenceIntent } from '../workspace-shell/openRequests.js';
import type { BoardArea, OverviewNode } from './areas/types.js';
import type { NavItem } from './boardNav.js';
import type { LooseTab } from './boardRows.js';
import type { OpenReader, PendingJump } from './boardState.js';
import { backBoardLabel, backBoardTarget, backBoardTrail, createBoardTrail, pushBoardTrail, type BoardTrail, type BoardTrailFocus } from './boardTrail.js';
import { describeTrailFocus } from './boardTrailFocus.js';
import { growsFrom, revealOverviewNode } from './canvasView.js';
import type { useOpenRow } from './useOpenRow.js';
import type { useSteppedArea } from './useSteppedArea.js';

type SteppedArea = Omit<ReturnType<typeof useSteppedArea>, 'setStepped'>;
type OpenRowState = Pick<ReturnType<typeof useOpenRow>, 'openRef' | 'setOpenState' | 'looseTab' | 'chooseTab'>;

interface BoardMovesOptions extends SteppedArea, OpenRowState {
  areas: BoardArea[];
  /** Saves the place for when the person comes back to the Board. */
  rememberArea: (areaId?: string, rowId?: string | null) => void;
  reader: OpenReader | null;
  setReader: Dispatch<SetStateAction<OpenReader | null>>;
  setThreadSelectedId: Dispatch<SetStateAction<string | null>>;
  closeAddStep: () => void;
  /** The index lies over the Board, as a drawer that is open. */
  drawerOpen: boolean;
  setNarrowNavOpen: Dispatch<SetStateAction<boolean>>;
  /** The Area on the overview that takes the keyboard after stepping out. */
  focusTargetRef: RefObject<string | null>;
  overviewNodes: OverviewNode[];
  overviewFlowRef: RefObject<ReactFlowInstance<OverviewNode> | null>;
  /** The Area on the overview that is kept in view. */
  returnedAreaRef: RefObject<string | null>;
  takeOverview: () => void;
  foldOpen: boolean;
  setFoldOpen: Dispatch<SetStateAction<boolean>>;
  stageContainer: HTMLElement | null;
  stageSize: { width: number; height: number };
}

export function useBoardMoves({
  areas, stepped, steppedRef, openArea, closeArea, rememberArea, openRef, setOpenState, looseTab, chooseTab,
  reader, setReader, setThreadSelectedId, closeAddStep, drawerOpen, setNarrowNavOpen, focusTargetRef,
  overviewNodes, overviewFlowRef, returnedAreaRef, takeOverview, foldOpen, setFoldOpen, stageContainer, stageSize,
}: BoardMovesOptions) {
  // Board trail: places left before a jump (from Now line, news, index, count, step, picture)
  const [boardTrail, setBoardTrail] = useState<BoardTrail>(createBoardTrail);
  const boardTrailRef = useRef<BoardTrail>(boardTrail);
  useLayoutEffect(() => { boardTrailRef.current = boardTrail; }, [boardTrail]);
  const boardBackFocusRef = useRef<BoardTrailFocus | null>(null);
  /** The Area opened from "1 question" or "About: …": Escape in it goes back along the trail, so the keyboard returns to that button. */
  const escapeBackFromRef = useRef<string | null>(null);

  const recordBoardJump = useCallback((originEl?: HTMLElement | null, originAreaId?: string) => {
    const active = (originEl && originEl.isConnected)
      ? originEl
      : (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const focus = describeTrailFocus(active, originAreaId);

    const currStepped = steppedRef.current;
    const narrowWasOpen = drawerOpen;
    if (currStepped?.phase === 'open') {
      const area = areas.find((a) => a.id === currStepped.areaId);
      const title = area?.data?.title ?? currStepped.areaId;
      setBoardTrail((curr) => pushBoardTrail(curr, {
        level: currStepped.areaId,
        title,
        openRow: openRef.current.rowId,
        tab: looseTab,
        page: openRef.current.page,
        fold: false,
        focus,
        narrowNavOpen: narrowWasOpen,
      }));
    } else {
      setBoardTrail((curr) => pushBoardTrail(curr, {
        level: 'overview',
        title: 'Overview',
        openRow: null,
        tab: null,
        page: 0,
        fold: foldOpen,
        focus,
        narrowNavOpen: narrowWasOpen,
      }));
    }
  }, [areas, looseTab, foldOpen, drawerOpen, steppedRef, openRef]);

  // Pending jump to item or area
  const [pendingJump, setPendingJump] = useState<PendingJump | null>(null);
  const pendingJumpRef = useRef<PendingJump | null>(null);
  const jumpSeqRef = useRef(0);
  const jumpFramesRef = useRef(0);
  const [jumpTick, setJumpTick] = useState(0);

  const clearJump = useCallback(() => {
    pendingJumpRef.current = null;
    jumpFramesRef.current = 0;
    setPendingJump(null);
  }, []);

  const goBackOnBoard = useCallback(() => {
    const target = backBoardTarget(boardTrailRef.current);
    if (!target) return;
    rememberArea(target.level === 'overview' ? undefined : target.level, target.openRow);

    setBoardTrail((curr) => backBoardTrail(curr));
    boardBackFocusRef.current = target.focus ?? null;
    focusTargetRef.current = null;
    if (target.narrowNavOpen) {
      setNarrowNavOpen(true);
    }

    if (target.level === 'overview') {
      if (steppedRef.current) {
        closeAddStep();
        clearJump();
        invalidateReferenceIntent();
        setThreadSelectedId(null);
        setReader(null);
        if (target.fold !== undefined) {
          setFoldOpen(target.fold);
        }
        closeArea();
      } else {
        if (target.fold !== undefined) {
          setFoldOpen(target.fold);
        }
      }
    } else {
      clearJump();
      invalidateReferenceIntent();
      setThreadSelectedId(null);
      setReader(null);
      if (target.tab) {
        chooseTab(target.level, target.tab as LooseTab);
      }
      const page = target.page ?? 0;
      if (target.openRow) {
        openRef.current = { rowId: target.openRow, page };
        setOpenState({ areaId: target.level, rowId: target.openRow, page });
      } else {
        openRef.current = { rowId: null, page: 0 };
        setOpenState(null);
      }
      openArea(target.level, '50% 50%');
    }
  }, [clearJump, setReader, setThreadSelectedId, chooseTab, setFoldOpen, rememberArea, setNarrowNavOpen, closeAddStep, setOpenState, steppedRef, openRef, focusTargetRef, openArea, closeArea]);

  const boardBackTarget = backBoardTarget(boardTrail);
  const boardBackLabel = boardBackTarget ? backBoardLabel(boardBackTarget) : null;

  const jumpToArea = useCallback((areaId: string) => {
    rememberArea(areaId);
    clearJump();
    invalidateReferenceIntent();
    setNarrowNavOpen(false);
    if (reader) setReader(null);
    setThreadSelectedId(null);
    if (!overviewNodes.some((n) => n.id === areaId)) {
      setFoldOpen(true);
    }
    const overviewNode = overviewNodes.find((n) => n.id === areaId);
    returnedAreaRef.current = areaId;
    if (overviewNode && overviewFlowRef.current) {
      revealOverviewNode(overviewFlowRef.current, overviewNode, stageSize, takeOverview);
    }
    const nodeEl = stageContainer?.querySelector<HTMLElement>(`.react-flow__node[data-id="${areaId}"]`);
    const origin = growsFrom(stageContainer, nodeEl, '12% 50%');
    openArea(areaId, origin);
  }, [clearJump, reader, setReader, setNarrowNavOpen, setFoldOpen, overviewNodes, stageContainer, stageSize, setThreadSelectedId, takeOverview, rememberArea, openArea, overviewFlowRef, returnedAreaRef]);

  const jumpToItem = useCallback((item: Pick<NavItem, 'areaId' | 'nodeId' | 'readerTarget'>, openReader?: boolean, lightOnly?: boolean) => {
    if (item.nodeId === null) {
      jumpToArea(item.areaId);
      return;
    }
    rememberArea(item.areaId, item.nodeId);
    setNarrowNavOpen(false);
    invalidateReferenceIntent();
    // A jump that does not open the reader closes it, or the card would be behind it; one into another Area closes the old Area's reader too
    const opensReader = Boolean(openReader && item.readerTarget);
    if (!opensReader || stepped?.areaId !== item.areaId) setReader(null);
    if (!stepped && overviewFlowRef.current) {
      returnedAreaRef.current = item.areaId;
      const overviewNode = overviewNodes.find((n) => n.id === item.areaId);
      if (overviewNode) {
        revealOverviewNode(overviewFlowRef.current, overviewNode, stageSize, takeOverview);
      }
    }
    const nodeEl = stageContainer?.querySelector<HTMLElement>(`.react-flow__node[data-id="${item.areaId}"]`);
    const origin = growsFrom(stageContainer, nodeEl, '12% 50%');
    const nextJump = {
      areaId: item.areaId,
      nodeId: item.nodeId,
      ...(opensReader && item.readerTarget ? { readerTarget: item.readerTarget } : {}),
      ...(lightOnly ? { lightOnly: true } : {}),
      request: ++jumpSeqRef.current,
    };
    jumpFramesRef.current = 0;
    pendingJumpRef.current = nextJump;
    setPendingJump(nextJump);
    openArea(item.areaId, origin);
  }, [jumpToArea, stepped, setReader, setNarrowNavOpen, overviewNodes, stageContainer, stageSize, takeOverview, rememberArea, openArea, overviewFlowRef, returnedAreaRef]);

  const stepInto = useCallback((areaId: string, buttonEl: HTMLElement) => {
    rememberArea(areaId);
    clearJump();
    invalidateReferenceIntent();
    setThreadSelectedId(null);
    setReader(null);
    openArea(areaId, growsFrom(stageContainer, buttonEl, '50% 50%'));
  }, [stageContainer, clearJump, setThreadSelectedId, rememberArea, setReader, openArea]);

  const stepOut = useCallback(() => {
    const curr = steppedRef.current;
    if (!curr || curr.phase === 'closing') return;
    rememberArea();
    closeAddStep();
    focusTargetRef.current = curr.areaId;
    clearJump();
    invalidateReferenceIntent();
    setThreadSelectedId(null);
    setReader(null);
    closeArea();
  }, [setReader, clearJump, setThreadSelectedId, rememberArea, closeAddStep, closeArea, steppedRef, focusTargetRef]);

  return {
    boardTrail, boardTrailRef, boardBackFocusRef, escapeBackFromRef, recordBoardJump, goBackOnBoard, boardBackTarget, boardBackLabel,
    pendingJump, pendingJumpRef, jumpSeqRef, jumpFramesRef, jumpTick, setJumpTick, clearJump,
    jumpToArea, jumpToItem, stepInto, stepOut,
  };
}
