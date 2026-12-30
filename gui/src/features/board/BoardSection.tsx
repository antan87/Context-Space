import type { LineRange } from '../../lib/content/lineNotes.js';
import type { AskLine } from '../../lib/content/askText.js';
import { parseWorkspacePath } from '../../lib/places/chatRoute.js';
import { boardPlaceOf, boardPlacePath } from '../workspace-shell/workspacePlaces.js';
import type { RememberBoardPlace } from '../workspace-shell/useWorkspacePlaces.js';
import '@xyflow/react/dist/style.css';

import { useCallback, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { type ReactFlowInstance } from '@xyflow/react';
import { Archive, ChevronLeft, Search } from 'lucide-react';

import { Button, IconButton } from '../../design/index.js';
import { useReplaceAddress } from '../../lib/useReplaceAddress.js';
import { cn } from '../../lib/utils.js';
import { isTypingTarget } from '../../lib/keys/typingTarget.js';
import { boardStepRequests, openCodeWindow, useBoardOverviewRequest, useBoardStepRequest } from '../workspace-shell/openRequests.js';
import { BoardActionsContext, BoardReadingContext, firstControl, knowledgeTarget, type BoardActions } from './boardActions.js';
import { isStepless } from './areas/words.js';
import { resolveCountTarget, type AreaCountKind } from './boardCountNav.js';
import type { OverviewNode } from './areas/types.js';
import { areaView } from './boardRows.js';
import { usePlanChanges } from './usePlanChanges.js';
import { useBoardNotes } from './useBoardNotes.js';
import { useAreaActions } from './useAreaActions.js';
import { useBoardReader } from './useBoardReader.js';
import { useBoardIndex } from './useBoardIndex.js';
import { useBoardMoves } from './useBoardMoves.js';
import { useSteppedArea } from './useSteppedArea.js';
import { useOpenRow } from './useOpenRow.js';
import { useOverviewLayout } from './useOverviewLayout.js';
import { useAreaContent } from './useAreaContent.js';
import { useJumpLanding } from './useJumpLanding.js';
import { useAnswerRefresh } from './useAnswerRefresh.js';
import { useReaderDismissal } from './useReaderDismissal.js';
import { useRowActions } from './useRowActions.js';
import { useThreadMarks } from './useThreadMarks.js';
import { useCardHighlight } from './useCardHighlight.js';
import { useTrailFocus } from './useTrailFocus.js';
import { usePlanRequest } from './usePlanRequest.js';
import { AreaHeader } from './AreaHeader.js';
import { useAddStep } from './useAddStep.js';
import { AddStepPanel } from './AddStepPanel.js';
import { AddStepButton, NoteButton, QuestionsButton, ReviewButton } from './BoardButtons.js';
import { AreaCanvas, OverviewCanvas } from './BoardCanvases.js';
import { goalArea } from './roads/goalArea.js';
import { RoadsView } from './roads/RoadsView.js';
import { BoardNotices, EmptyBoard } from './BoardNotices.js';
import { BOARD_NODE, isViewGesture, moveMs, nodeById, revealOverviewNode, showFocused } from './canvasView.js';
import { useLayoutElementSize } from './useLayoutElementSize.js';
import { useBoardSources } from './useBoardSources.js';
import { useBoardNews } from './useBoardNews.js';
import { diagramFixRequest, isQuestionAreaId } from './questionsArea.js';
import { FILES_AREA_ID } from './workspaceFilesArea.js';
import { fileTitle, readerDock } from './boardDock.js';
import { isPicturePath, pictureName, type BoardNode } from './boardLayout.js';
import { BoardReader } from './BoardReader.js';
import { CommitNotesContext } from './commitNotes.js';
import { BoardSidebar } from './BoardSidebar.js';
import { AreaStoryPanel } from './AreaStoryPanel.js';
import { AnswerDocument } from './AnswerDocument.js';
import { isStoryArea } from './areaStory.js';
import { PlanDraftNotice } from './PlanDraftNotice.js';
import { BoardNowLine } from './BoardNowLine.js';
import { BoardTools, type BoardToolsProps } from './BoardTools.js';
import { finishedAreaOf } from './boardHistory.js';
import { AssignmentCard } from './AssignmentCard.js';
import { specTarget } from './assignmentCardView.js';
import { isCodeWindowOpen } from '../workspace-shell/codeWindowOpen.js';
import { backBoardTarget, canGoBackBoard } from './boardTrail.js';

/**
 * The Board: a spatial 2-level surface where people and AIs collaborate.
 *
 * Level 0 ("Board"): Arranges workspace Areas (checkpoints, plan, work) as cards in a grid, as a grid of small cards, or as one-line rows
 * where the cards would not be readable, so that they fit whole on one screen at a readable size.
 *
 * Level 1 (inside an Area): Stepping into an Area recedes Level 0 behind a dimmed scrim while the
 * Area surface grows smoothly from the clicked card's transform-origin to fit all items whole on one
 * screen without scrolling.
 */
export function BoardSection({ workspaceId, workspacePath, workspaceName, active, panelActions, readOnly = false, askInCLI, rememberPlace }: {
  workspaceId: string;
  workspacePath?: string;
  workspaceName?: string;
  active: boolean;
  panelActions?: ReactNode;
  readOnly?: boolean;
  askInCLI?: (context: string | AskLine, range?: LineRange) => void;
  rememberPlace?: RememberBoardPlace;
}) {
  const { pathname, search, state } = useLocation();
  const navigateTo = useNavigate();
  const replaceAddress = useReplaceAddress();
  const address = pathname + search;
  const handledPlace = useRef<string | null>(null);
  const {
    plan, planView, clock, guidance, newsView, boardNewsView, knowledgeEntries, knowledgeNews, board, commitNotes, workspaceFiles,
    roads, merged, changes, codeOpen, areas, showArchived, setShowArchived,
    parts, loading, problems, areasLoading, filesPending, questionsPending, draftsConnected,
  } = useBoardSources({ workspaceId, workspaceName, active, readOnly });
  const root = useRef<HTMLDivElement>(null);

  // The roads: the first view of a plan with a history. They say what is going on themselves, so no line stands above them and what is
  // needed now and then waits in their corner. While they are read nothing is drawn, so the cards never flash by before them.
  const planGoals = useMemo(() => (planView?.checkpoints ?? []).map((cp) => ({ id: cp.key, title: cp.title, done: cp.done })), [planView?.checkpoints]);
  const showsRoads = roads !== undefined && roads !== null && planGoals.length > 0 && areas.length > 0;
  const roadsPending = roads === undefined && planView?.store === 'database' && planGoals.length > 0;
  const onRoads = showsRoads || roadsPending;
  const [corner, setCorner] = useState<HTMLElement | null>(null);

  // Local Board moves have no browser-history entry. Save the place on navigation instead of on data refresh.
  const rememberArea = useCallback((areaId?: string, rowId?: string | null) => {
    if (!active) return;
    handledPlace.current = address;
    if (!areaId) {
      rememberPlace?.(workspaceId);
      return;
    }
    const area = areas.find((entry) => entry.id === areaId);
    if (!area) return;
    const step = rowId?.startsWith('row:step:') ? rowId.slice('row:step:'.length) : undefined;
    rememberPlace?.(workspaceId, { id: area.id, name: area.data.title, step });
  }, [active, address, areas, rememberPlace, workspaceId]);

  // Plane 0 (Overview) elements
  const [stageContainer, setStageContainer] = useState<HTMLDivElement | null>(null);
  const stageSize = useLayoutElementSize(stageContainer);
  const overviewFlowRef = useRef<ReactFlowInstance<OverviewNode> | null>(null);
  const [overviewInstance, setOverviewInstance] = useState<ReactFlowInstance<OverviewNode> | null>(null);
  const overviewTakenRef = useRef(false);
  const returnedAreaRef = useRef<string | null>(null);
  const overviewTakenBefore = useRef(false);
  const takeOverview = useCallback(() => { overviewTakenRef.current = true; }, []);
  const refitOverview = useCallback(() => { overviewTakenRef.current = false; }, []);
  // The form the view was laid out for: a new form is a new layout, so the view goes back to the plan's
  const overviewForm = useRef<string | null>(null);
  const { stepped, setStepped, steppedRef, openArea, closeArea } = useSteppedArea();
  const activeArea = areas.find((a) => a.id === stepped?.areaId);
  const activeAreaTitle = stepped ? activeArea?.data.title : undefined;
  const activeAreaTitleRef = useRef<string | undefined>(undefined);
  useLayoutEffect(() => { activeAreaTitleRef.current = activeAreaTitle; }, [activeAreaTitle]);
  // Follow the thread state: selected card and its connected chain (links, steps, commits)
  const [threadSelectedId, setThreadSelectedId] = useState<string | null>(null);
  const {
    reader, setReader, layout, setLayout, show, openInReader, closeReader, openLinked, goBack, openerRef, openerWasRef, pressedLinkRef,
    activeReaderCardId, readerBack, readerIndexInfo, previousTarget, nextTarget, navigateToReaderTarget,
  } = useBoardReader({ workspaceId, workspacePath, active, areas, activeArea, stepped, steppedRef, activeAreaTitleRef, setThreadSelectedId });
  const { setBoardRow, stageWidth, navSettling, drawerOpen, setNarrowNavOpen, navToggleRef, navExpanded, openSearch, leaveIndexFor, sidebar } = useBoardIndex({
    active, root, areas, areasLoading, stageSize, reader, codeOpen, rail: !onRoads, refitOverview,
  });
  const stageDock = readerDock(stageWidth);
  const { overview, overviewNodes, overviewLines, foldOpen, setFoldOpen } = useOverviewLayout({
    areas, board, stageSize, stageWidth, overviewTakenRef, returnedAreaRef,
    readerBeside: !stepped && Boolean(reader) && layout === 'side' && !stageDock.covers && areas.length > 0,
  });

  const totalArchived = board?.cards.filter((card) => card.archived).length ?? 0;

  // Knowledge opens in the reader from the index (its entry or a found entry): the keyboard returns to the button that was pressed
  const openKnowledge = useCallback((button: HTMLElement, entry?: string) => {
    leaveIndexFor('reader');
    show(knowledgeTarget(entry), button);
  }, [leaveIndexFor, show]);

  const backButtonRef = useRef<HTMLButtonElement>(null);
  const focusTargetRef = useRef<string | null>(null);
  const focusingRef = useRef(false);
  const { refreshText, refreshButtonRef, answerTitleRef, keepAnswerTitle, leaveAnswerTitle } = useAnswerRefresh(activeArea, active);
  const addStep = useAddStep(workspaceId);
  const steppedAreaId = stepped?.areaId;
  const { openState, setOpenState, openRow, openPage, openRef, looseTab, setTabState, chooseTab, showPlace } = useOpenRow(stepped);

  const {
    boardTrail, boardTrailRef, boardBackFocusRef, escapeBackFromRef, recordBoardJump, goBackOnBoard, boardBackTarget, boardBackLabel,
    pendingJump, pendingJumpRef, jumpSeqRef, jumpFramesRef, jumpTick, setJumpTick, clearJump, jumpToArea, jumpToItem, stepInto, stepOut,
  } = useBoardMoves({
    areas, stepped, steppedRef, openArea, closeArea, rememberArea, openRef, setOpenState, looseTab, chooseTab,
    reader, setReader, setThreadSelectedId, closeAddStep: addStep.close, drawerOpen, setNarrowNavOpen, focusTargetRef,
    overviewNodes, overviewFlowRef, returnedAreaRef, takeOverview, foldOpen, setFoldOpen, stageContainer, stageSize,
  });

  // The Now line: what is happening, what waits, what is new, and the way to search
  const { focus, nowParts, newsLines, markSeen, goToNow, goToQuestion, goToNews, returnNewsLine, backToNews } = useBoardNews({
    workspaceId, active, plan, clock, newsView, areas, knowledgeEntries, stepped, root, recordBoardJump, jumpToItem, jumpToArea, show,
  });

  // The Board stays mounted under Docs. Save the visible Area after App records the address,
  // and before explicit Board requests apply and save their destinations.
  const rememberVisibleArea = useEffectEvent(() => {
    if (stepped?.phase === 'open' && !boardPlaceOf(address)) rememberArea(stepped.areaId, openRow);
  });
  useEffect(() => {
    if (active) rememberVisibleArea();
  }, [active]);

  const boardStepRequest = useBoardStepRequest(workspaceId);
  useEffect(() => {
    if (!active || areasLoading || codeOpen || !boardStepRequest) return;
    const { step } = boardStepRequest.request;
    boardStepRequests.acknowledge(workspaceId, boardStepRequest.id);
    const targetArea = areas.find((a) => a.kind !== 'work' && a.planItems?.steps?.some((s) => s.key === step.key));
    if (targetArea) {
      if (stepped?.phase === 'open' && stepped.areaId !== targetArea.id) {
        recordBoardJump(stageContainer, targetArea.id);
      }
      // A step is an entry of the Area's story, named as the rows named it
      jumpToItem({ areaId: targetArea.id, nodeId: `row:step:${step.key}` }, false, true);
    } else {
      const planFile = step.planPath || planView?.file || 'PLAN.md';
      show({ path: planFile, title: fileTitle(planFile) }, null);
    }
  }, [active, areasLoading, codeOpen, boardStepRequest, workspaceId, areas, newsView, stageSize, stepped, stageContainer, jumpToItem, planView, show, recordBoardJump]);

  // Stepped fallback redirect if active area disappeared
  useEffect(() => {
    if (!stepped) return;
    if (!loading && areas.length === 0) {
      clearJump();
      setReader(null);
      setStepped(null);
      return;
    }
    if (areas.length > 0 && !areas.some((a) => a.id === stepped.areaId)) {
      const fallback = areas.find((a) => a.data.current)?.id ?? areas[0]!.id;
      clearJump();
      setStepped((s) => (s ? { ...s, areaId: fallback } : null));
    }
  }, [stepped, loading, areas, setReader, clearJump, setStepped]);

  const overviewRequest = useBoardOverviewRequest(workspaceId);
  // Apply a named place once per arrival, after its Area can be looked up. An explicit Board request takes precedence.
  useEffect(() => {
    const place = parseWorkspacePath(pathname)?.workspace === workspaceId ? boardPlaceOf(address) : null;
    if (!place) {
      handledPlace.current = address;
      return;
    }
    if (!active) return;
    if (handledPlace.current !== address) {
      if (boardStepRequest || overviewRequest) {
        rememberArea();
      } else {
        if (areasLoading || (place.area === FILES_AREA_ID && filesPending) ||
            (isQuestionAreaId(place.area) && questionsPending)) return;

        const area = areas.find((entry) => entry.id === place.area);
        const step = area?.planItems?.steps.find((entry) => entry.key === place.step);
        if (step && area) jumpToItem({ areaId: area.id, nodeId: `row:step:${step.key}` }, false, true);
        else if (area) jumpToArea(area.id);
        else rememberArea();
      }
    }
    // The address is a one-time request. Later Board moves use local state and update the remembered place.
    replaceAddress(boardPlacePath(workspaceId), state);
  }, [active, pathname, address, workspaceId, areasLoading, areas, filesPending, questionsPending, boardStepRequest, overviewRequest, jumpToArea, jumpToItem, rememberArea, replaceAddress, state]);

  const openEmptyAssignment = usePlanRequest({
    workspaceId, active, root, overviewRequest, guidance, areasLoading, shown: !navSettling || areas.length === 0,
    readerOpen: Boolean(reader), stepped, steppedRef, closeReader, stepOut,
  });

  const [areaCanvasContainer, setAreaCanvasContainer] = useState<HTMLDivElement | null>(null);
  // Focus restoration when reader closes. Declared before the step-in/step-out focus effects below: when a jump closes the
  // reader and changes the Area in one commit, the old opener is still connected here, so those later effects must run after
  // it and win (otherwise focus ends on the opener, then falls to BODY when React Flow removes it).
  const wasReaderOpen = useRef(false);
  const skipFocusReturnRef = useRef(false);
  /** The control to put the keyboard on when the reader has closed and the card it came from is not drawn yet (the rows are laid out again). */
  const openerRetry = useRef<{ was: { node: string; label: string }; card: string | null; until: number; placedFor: string | null } | null>(null);
  const [openerTick, setOpenerTick] = useState(0);
  /** The card the reader showed last: when it was walked on from the card it was opened on, that is the card to come back to */
  const lastReadCard = useRef<string | null>(null);
  /** A card's own control: the one the keyboard goes to */
  const findCardControl = useCallback((cardId: string) => {
    const nodeEl = areaCanvasContainer?.querySelector<HTMLElement>(nodeById(cardId));
    return nodeEl ? (firstControl(nodeEl, 'button') ?? firstControl(nodeEl)) : null;
  }, [areaCanvasContainer]);
  const findOpener = useCallback((was: { node: string; label: string }) => {
    const container = stepped ? areaCanvasContainer : stageContainer;
    const nodeEl = container?.querySelector<HTMLElement>(nodeById(was.node));
    if (!nodeEl) return null;
    return nodeEl.querySelector<HTMLElement>(`[aria-label="${was.label.replace(/["\\]/g, '\\$&')}"]`)
      ?? Array.from(nodeEl.querySelectorAll<HTMLAnchorElement>('a')).find((a) => a.textContent?.trim() === was.label)
      ?? null;
  }, [stepped, areaCanvasContainer, stageContainer]);
  useLayoutEffect(() => {
    if (reader) { wasReaderOpen.current = true; return; }
    if (!wasReaderOpen.current) return;
    wasReaderOpen.current = false;
    const read = lastReadCard.current;
    lastReadCard.current = null;
    const from = openerRef.current;
    const was = openerWasRef.current;
    // The reader was walked on to another card: that card is where the keyboard and the view come back to
    const card = stepped && was && read && read !== was.node ? read : null;
    openerRef.current = null;
    openerWasRef.current = null;
    if (skipFocusReturnRef.current) { skipFocusReturnRef.current = false; return; }
    const target = (stepped && card) ? findCardControl(card) : from?.isConnected && from.getClientRects().length > 0 ? from : was ? findOpener(was) : null;
    focusingRef.current = true;
    (target ?? (stepped ? areaCanvasContainer : stageContainer)?.querySelector<HTMLElement>('.react-flow') ?? root.current?.querySelector<HTMLElement>('button'))?.focus({ preventScroll: true });
    focusingRef.current = false;
    if (was) {
      openerRetry.current = { was, card, until: Date.now() + 1500, placedFor: null };
      setOpenerTick((tick) => (tick + 1) % 1000);
    }
  }, [reader, stepped, areaCanvasContainer, stageContainer, findOpener, findCardControl, openerRef, openerWasRef]);

  // The newest nodes and stage size for the focus return below, which must not run again when they change
  const overviewNow = useRef({ nodes: overviewNodes, size: stageSize, viewport: overview.viewport });
  useLayoutEffect(() => { overviewNow.current = { nodes: overviewNodes, size: stageSize, viewport: overview.viewport }; }, [overviewNodes, stageSize, overview.viewport]);

  // Restore keyboard focus to Area button when stepping out
  const tryFocusArea = useCallback((id: string): boolean => {
    if (steppedRef.current?.phase === 'open' || boardBackFocusRef.current !== null) return false;
    const nodeEl = stageContainer?.querySelector<HTMLElement>(nodeById(id));
    const btn = nodeEl?.querySelector<HTMLElement>('button.board-area, [data-card-main]');
    if (btn) {
      focusingRef.current = true;
      btn.focus({ preventScroll: true });
      focusingRef.current = false;
      const { nodes, size, viewport } = overviewNow.current;
      const overviewNode = nodes.find((n) => n.id === id);
      if (overviewNode) {
        returnedAreaRef.current = id;
        revealOverviewNode(overviewFlowRef.current, overviewNode, size, takeOverview, overviewTakenRef.current ? undefined : viewport ?? undefined);
      }
      if (document.activeElement === btn || !steppedRef.current) {
        focusTargetRef.current = null;
      }
      return true;
    }
    return false;
  }, [stageContainer, takeOverview, boardBackFocusRef, steppedRef]);

  useLayoutEffect(() => {
    const id = focusTargetRef.current;
    if (!id || stepped?.phase === 'open') return;
    if (!tryFocusArea(id) && !foldOpen) {
      setFoldOpen(true);
    }
  }, [stepped, foldOpen, tryFocusArea, setFoldOpen]);

  useEffect(() => {
    const id = focusTargetRef.current;
    if (!id || stepped?.phase === 'open') return;
    let frame: number;
    let cancelled = false;
    const deadline = Date.now() + 2000;

    const check = () => {
      if (cancelled) return;
      const currentId = focusTargetRef.current;
      if (!currentId || steppedRef.current?.phase === 'open') return;
      if (tryFocusArea(currentId)) return;
      if (Date.now() < deadline) {
        frame = requestAnimationFrame(check);
      } else {
        focusTargetRef.current = null;
      }
    };

    frame = requestAnimationFrame(check);
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  }, [stepped, foldOpen, tryFocusArea, overviewNodes, steppedRef]);

  // Focus Back button when stepped into an area (skipping when a jump to an item is pending in this area)
  useLayoutEffect(() => {
    if (stepped?.phase === 'open') {
      if (pendingJumpRef.current?.areaId === stepped.areaId || boardBackFocusRef.current !== null) return;
      backButtonRef.current?.focus({ preventScroll: true });
    }
  }, [stepped?.phase, stepped?.areaId, boardBackFocusRef, pendingJumpRef]);

  // Plane 0 Viewport auto-fitting
  const overviewViewport = overview.viewport;

  const formNow = overview.form;
  useEffect(() => {
    if (overviewForm.current !== formNow) {
      // Small cards and rows are only readable at zoom 1, which the old view may not have: whatever the person did, the new layout starts from the plan's view
      if (overviewForm.current !== null) overviewTakenRef.current = false;
      overviewForm.current = formNow;
    }
    if (!overviewViewport || !overviewInstance || overviewTakenRef.current) return;
    void overviewInstance.setViewport(overviewViewport, { duration: moveMs(200) });
  }, [overviewViewport, overviewInstance, formNow]);

  // Expanded cards can grow more than the stage when the window gets taller.
  // Keep the card we returned to visible until the person pans to another place.
  const previousStageSize = useRef(stageSize);
  useEffect(() => {
    const resized = previousStageSize.current !== stageSize;
    previousStageSize.current = stageSize;
    if (!resized || !active || stepped || !foldOpen || !overviewTakenRef.current) return;
    const node = overviewNodes.find((entry) => entry.id === returnedAreaRef.current);
    if (node) revealOverviewNode(overviewFlowRef.current, node, stageSize, takeOverview);
  }, [active, stepped, foldOpen, overviewNodes, stageSize, takeOverview]);

  // Plane 1 (Inside Area) elements
  const areaHeadingId = useId();

  const [areaRow, setAreaRow] = useState<HTMLDivElement | null>(null);
  const areaSection = useLayoutElementSize(areaRow);
  const areaDock = readerDock(areaSection.width);
  const areaCanvasSize = useLayoutElementSize(areaCanvasContainer);
  const areaFlow = useRef<ReactFlowInstance<BoardNode> | null>(null);
  const [areaInstance, setAreaInstance] = useState<ReactFlowInstance<BoardNode> | null>(null);

  useEffect(() => {
    if (!stepped) setAreaInstance(null);
  }, [stepped]);
  const { areaReady, story, storyHasSteps, storyEntry, storyShown, storyRef, answerDoc, areaNodes, areaEdges, isDrawn, placeOf, lightAreaEdges } = useAreaContent({
    stepped, activeArea, board, boardNewsView, planChanges: planView?.changes, areaCanvasContainer, areaCanvasSize,
    openState, setOpenState, openRow, openPage, looseTab, setTabState,
  });

  // A press anywhere ends the looking after the keyboard: whoever pressed has put it where they want it, and putting it back on the opener
  // in the middle of a drag over a card's text (the focus moves, and the selection stops) is the one thing to avoid.
  useEffect(() => {
    const leave = () => {
      openerRetry.current = null;
      focusTargetRef.current = null;
      boardBackFocusRef.current = null;
    };
    document.addEventListener('pointerdown', leave, true);
    return () => document.removeEventListener('pointerdown', leave, true);
  }, [boardBackFocusRef]);

  useTrailFocus({
    boardBackFocusRef, boardTrail, root, stepped, steppedRef, areaCanvasContainer, foldOpen, focusingRef,
    overviewFlowRef, overviewNodes, stageSize, viewport: overview.viewport, overviewTakenRef, takeOverview,
  });

  // Alt+Left goes back on the board trail when focus is on the board and not in a field, reader or code window
  useEffect(() => {
    if (!active) return undefined;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'ArrowLeft' || !event.altKey || event.defaultPrevented) return;
      if (isCodeWindowOpen()) return;
      if (isTypingTarget(event.target)) return;
      if (document.querySelector('[role="dialog"]')) return;
      if (reader) return;
      if (event.target instanceof Element && event.target.closest('[data-board-reader]')) return;
      if (!canGoBackBoard(boardTrailRef.current)) return;

      const target = event.target;
      const inside = target instanceof Node && Boolean(root.current?.contains(target));
      if (!inside && target !== document.body && target !== document.documentElement) return;

      event.preventDefault();
      goBackOnBoard();
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, reader, goBackOnBoard, boardTrailRef]);

  const areaSizeKey = `${areaCanvasSize.width}x${areaCanvasSize.height}`;
  useEffect(() => {
    const retry = openerRetry.current;
    if (!retry) return;
    const target = (stepped && retry.card) ? findCardControl(retry.card) : findOpener(retry.was);
    const active = document.activeElement;
    const adrift = !active || active === document.body || (active instanceof HTMLElement && active.classList.contains('react-flow'));
    // The keyboard has been put somewhere else meanwhile: leave it
    if (!adrift && active !== target) { openerRetry.current = null; return; }
    if (target && adrift) {
      focusingRef.current = true;
      target.focus({ preventScroll: true });
      focusingRef.current = false;
    }
    // The canvas has its whole size again and the card is on another page of the row, or in a row that is folded: its row is opened at its page
    if (!target && retry.placedFor !== areaSizeKey && activeArea && areaReady && !isDrawn(retry.card ?? retry.was.node)) {
      retry.placedFor = areaSizeKey;
      const place = placeOf(activeArea, retry.card ?? retry.was.node, areaCanvasSize);
      if (place) showPlace(activeArea.id, place);
    }
    // The rows may be laid out again a frame or two after the reader closed, so the keyboard is looked after for a few frames
    if (Date.now() > retry.until) { openerRetry.current = null; return; }
    const frame = requestAnimationFrame(() => setOpenerTick((tick) => (tick + 1) % 1000));
    return () => cancelAnimationFrame(frame);
  }, [openerTick, areaNodes, findOpener, activeArea, areaReady, areaCanvasSize, areaSizeKey, showPlace, findCardControl, isDrawn, placeOf]);

  useLayoutEffect(() => { if (reader && activeReaderCardId) lastReadCard.current = activeReaderCardId; }, [reader, activeReaderCardId]);

  // When the canvas changes size (the reader docks beside it, or leaves), the card the reader shows may no longer be drawn: its row is opened at the page it is on
  const lastAreaSize = useRef(areaSizeKey);
  useEffect(() => {
    const changed = lastAreaSize.current !== areaSizeKey;
    lastAreaSize.current = areaSizeKey;
    const card = activeReaderCardId;
    if (!changed || !card || !activeArea || !areaReady || isDrawn(card)) return;
    const place = placeOf(activeArea, card, areaCanvasSize);
    if (place) showPlace(activeArea.id, place);
  }, [areaSizeKey, activeReaderCardId, activeArea, areaReady, areaCanvasSize, showPlace, isDrawn, placeOf]);

  const { keepFocusOn, toggleRow, setRowTab, setRowPage } = useRowActions({
    steppedAreaId, activeArea, areaReady, areaCanvasContainer, areaCanvasSize, areaNodes, board, boardNewsView,
    openState, setOpenState, openRow, openPage, looseTab, chooseTab, threadSelectedId, setThreadSelectedId, focusingRef,
  });

  // The view of Level 1 never moves: whenever the rows change (a row opened or closed, a page, new data, the size of the canvas) it is set again
  useEffect(() => {
    if (!areaInstance || !steppedAreaId) return;
    void areaInstance.setViewport(areaView(), { duration: 0 });
  }, [areaInstance, steppedAreaId, areaNodes, areaCanvasSize]);

  // The card that a jump or the reader went to is lit for a moment
  const setHighlightedNode = useCardHighlight(areaCanvasContainer, areaNodes, storyEntry);

  // Whenever the reader shows or navigates to a card or picture, ensure its containing row on the canvas
  // is unfolded at the right page so all items/pictures in that row are visible, and highlight the card.
  useEffect(() => {
    if (!reader || !activeReaderCardId || !activeArea || !areaReady) return;

    setHighlightedNode({ id: activeReaderCardId, request: ++jumpSeqRef.current });
    // A story is a page that scrolls: the card the reader shows is kept in view, also when the reader docks beside it and the step is laid out again
    if (storyRef.current) {
      const id = activeReaderCardId;
      requestAnimationFrame(() => areaCanvasContainer?.querySelector<HTMLElement>(nodeById(id))?.scrollIntoView({ block: 'nearest' }));
    }

    const place = placeOf(activeArea, activeReaderCardId, areaCanvasSize);
    if (place && 'tab' in place && place.tab) chooseTab(activeArea.id, place.tab);
    if (place?.row) {
      const targetRow = place.row;
      const targetPage = place.page;
      setOpenState((curr) => {
        if (curr && curr.areaId === activeArea.id && curr.rowId === targetRow && curr.page === targetPage) {
          return curr;
        }
        return { areaId: activeArea.id, rowId: targetRow, page: targetPage };
      });
    }
  }, [reader, activeReaderCardId, activeArea, areaReady, areaCanvasSize, chooseTab, placeOf, areaCanvasContainer, setHighlightedNode, jumpSeqRef, setOpenState, storyRef]);

  useThreadMarks({
    threadSelectedId, stepped, board, reader, activeReaderCardId,
    areaCanvasContainer, areaNodes, areaEdges, stageContainer, overviewNodes, overviewLines,
  });

  useJumpLanding({
    pendingJump, jumpTick, setJumpTick, jumpFramesRef, clearJump, stepped, activeArea, areaReady, areaInstance, areaNodes, story, storyShown, answerDoc, placeOf,
    openRef, setOpenState, chooseTab, areaCanvasContainer, areaCanvasSize, backButtonRef, focusingRef, setHighlightedNode, setThreadSelectedId, openInReader,
  });

  useReaderDismissal({
    root, active, reader, layout, stepped, areaCovers: areaDock.covers, stageCovers: stageDock.covers, activeReaderCardId, openerRef,
    drawerOpen, skipFocusReturnRef, closeReader, goBack,
  });

  // Install the Area handler in the same commit that removes the reader.
  // A second Escape can arrive before passive effects run.
  useLayoutEffect(() => {
    if (!stepped || stepped.phase !== 'open' || reader || !active) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (isCodeWindowOpen()) return;
      if (document.querySelector('[role="dialog"]')) return;
      if (drawerOpen) return;
      const target = event.target;
      const inside = target instanceof Node && Boolean(root.current?.contains(target));
      if (!inside && target !== document.body && target !== document.documentElement) return;
      event.preventDefault();
      if (threadSelectedId) {
        setThreadSelectedId(null);
        return;
      }
      // On a narrow Board the story shows one step alone: Escape goes back to its list first
      const storyBack = storyRef.current ? areaCanvasContainer?.querySelector<HTMLButtonElement>('[data-story-back]') : null;
      if (storyBack) {
        storyBack.click();
        return;
      }
      if (openRef.current.rowId && !storyRef.current) {
        const row = openRef.current.rowId;
        if (row.startsWith('row:step:')) rememberArea(stepped.areaId);
        keepFocusOn(row);
        openRef.current = { rowId: null, page: 0 };
        setOpenState(null);
        return;
      }
      // Opened from "1 question" or "About: …": back along the trail, to the button it was opened with
      if (escapeBackFromRef.current === stepped.areaId && backBoardTarget(boardTrailRef.current)) {
        goBackOnBoard();
        return;
      }
      backToNews(stepped.areaId);
      stepOut();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [stepped, reader, active, stepOut, goBackOnBoard, drawerOpen, keepFocusOn, threadSelectedId, areaCanvasContainer, rememberArea, backToNews, boardTrailRef, escapeBackFromRef, openRef, setOpenState, storyRef]);

  // The way back by Escape belongs to the Area it was opened for
  useEffect(() => {
    if (escapeBackFromRef.current && stepped?.areaId !== escapeBackFromRef.current) escapeBackFromRef.current = null;
  }, [stepped, escapeBackFromRef]);

  /** "About: <Area>" in an answer's header: steps into that Area; the trail brings Escape and Back to this button. */
  const goAbout = useCallback((from: HTMLElement) => {
    const about = areas.find((a) => a.id === activeArea?.data.about?.id);
    if (!about) return;
    recordBoardJump(from);
    stepInto(about.id, from);
    escapeBackFromRef.current = about.id;
  }, [areas, activeArea, recordBoardJump, stepInto, escapeBackFromRef]);

  // Level 0 Escape clears thread selection
  useEffect(() => {
    if (stepped || !threadSelectedId || reader || !active) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (isCodeWindowOpen()) return;
      if (document.querySelector('[role="dialog"]')) return;
      if (drawerOpen) return;
      const target = event.target;
      const inside = target instanceof Node && Boolean(root.current?.contains(target));
      if (!inside && target !== document.body && target !== document.documentElement) return;
      event.preventDefault();
      setThreadSelectedId(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [stepped, threadSelectedId, reader, active, drawerOpen]);

  const planChanges = usePlanChanges(workspaceId, planView, focus);

  const { noteActions, openCreateNoteDialog, noteDialogs } = useBoardNotes({ workspaceId, board, areas, openArea: stepped ? activeArea : undefined, jumpToItem });

  const openArtifacts = useCallback(() => navigateTo(
    `/workspaces/${encodeURIComponent(workspaceId)}/documents`, { state: { artifactsList: true } },
  ), [navigateTo, workspaceId]);

  // On its own, not only in the actions below: those are new whenever a plan change starts or ends, and the roads would be drawn again with them.
  const openStep = useCallback((areaId: string, stepKey: string, buttonEl?: HTMLElement | null) => {
    recordBoardJump(buttonEl ?? (document.activeElement as HTMLElement), areaId);
    jumpToItem({ areaId, nodeId: `row:step:${stepKey}` }, false, true);
  }, [recordBoardJump, jumpToItem]);

  // Actions for Plane 0 & Plane 1
  const overviewActions = useMemo<BoardActions>(() => ({
    workspaceId,
    workspacePath,
    readOnly,
    openArea: stepInto,
    openArtifacts,
    openStep,
    openCount: (areaId: string, kind: AreaCountKind, buttonEl?: HTMLElement | null) => {
      recordBoardJump(buttonEl ?? (document.activeElement as HTMLElement), areaId);
      const area = areas.find((a) => a.id === areaId);
      if (!area) return;
      if (kind === 'question') {
        // The newest answer about this Area opens, and Escape comes back to this button
        const answerId = area.data.questionTarget;
        if (!answerId || !areas.some((a) => a.id === answerId)) return;
        clearJump();
        setThreadSelectedId(null);
        const nodeEl = stageContainer?.querySelector<HTMLElement>(`.react-flow__node[data-id="${areaId}"]`);
        stepInto(answerId, buttonEl ?? nodeEl ?? document.body);
        escapeBackFromRef.current = answerId;
        return;
      }
      const target = resolveCountTarget(area, kind);
      clearJump();
      setThreadSelectedId(null);
      if (buttonEl) {
        stepInto(areaId, buttonEl);
      } else {
        const nodeEl = stageContainer?.querySelector<HTMLElement>(`.react-flow__node[data-id="${areaId}"]`);
        stepInto(areaId, nodeEl ?? document.body);
      }
      if (target.tab) {
        chooseTab(areaId, target.tab);
      }
      let targetPage = target.page ?? 0;
      if (target.cardId) {
        const place = placeOf(area, target.cardId, stageSize);
        if (place) {
          if (place.row) target.rowId = place.row;
          if ('tab' in place && place.tab) {
            target.tab = place.tab;
            chooseTab(areaId, place.tab);
          }
          targetPage = place.page;
        }
      }
      // In a story the row is the entry that holds it
      const rowId = target.rowId && isStoryArea(area) ? (placeOf(area, target.rowId, stageSize)?.row ?? null) : target.rowId;
      // An opened answer is a page with no rows to unfold: keeping one would make the first Escape do nothing visible
      if (rowId && !(area.data.kind === 'questions' && area.answer)) {
        openRef.current = { rowId, page: targetPage };
        setOpenState({ areaId, rowId, page: targetPage });
      }
      if (target.cardId) {
        jumpToItem({ areaId, nodeId: target.cardId }, false, true);
      } else if (target.stepKey) {
        jumpToItem({ areaId, nodeId: `row:step:${target.stepKey}` }, false, true);
      } else if (target.rowId === 'row:waiting') {
        jumpToItem({ areaId, nodeId: 'row:waiting' }, false, true);
      }
    },
    openInReader,
    toggleGroup: () => {},
    keepFocus: () => {},
    selectThread: (id) => setThreadSelectedId((curr) => (curr === id ? null : id)),
    ...planChanges,
    ...noteActions,
    askInCLI,
  }), [workspaceId, workspacePath, readOnly, stepInto, openArtifacts, openStep, jumpToItem, clearJump, openInReader, chooseTab, setOpenState, stageContainer, planChanges, setThreadSelectedId, noteActions, askInCLI, areas, stageSize, recordBoardJump, placeOf, escapeBackFromRef, openRef]);

  const openGoal = useCallback((goal: string, from: HTMLElement) => stepInto(goalArea(goal), from), [stepInto]);
  const openGoalStep = useCallback((goal: string, step: string, from: HTMLElement) => openStep(goalArea(goal), step, from), [openStep]);
  const askInChat = useCallback((line: string) => askInCLI?.({ line }), [askInCLI]);

  // A copied code block opens the real file in the Code window, at the lines it is now; the keyboard goes back to the card.
  const openCode = useCallback<NonNullable<BoardActions['openCode']>>((target, from) => {
    const area = activeAreaTitleRef.current;
    if (target.repo) openCodeWindow(workspaceId, { opener: from, area, file: { repoName: target.repo.name, repoPath: target.repo.path, file: target.file, ...(target.line ? { line: target.line } : {}) } });
    else openCodeWindow(workspaceId, { opener: from, area, workspaceFile: { workspaceId, file: target.file, ...(target.line ? { line: target.line } : {}) } });
  }, [workspaceId]);

  const selectThread = useCallback((id: string | null) => setThreadSelectedId((curr) => (curr === id ? null : id)), [setThreadSelectedId]);
  const areaActions = useAreaActions({
    workspaceId,
    workspacePath,
    readOnly,
    activeAreaTitle: activeArea?.data.title,
    isStory: story !== null,
    openInReader,
    openCode,
    toggleRow,
    openArtifacts,
    setRowPage,
    setRowTab,
    selectThread,
    askInCLI,
    planChanges,
    noteActions,
  });

  const backdropPress = useRef({ down: false, up: false });

  const noteButton = readOnly ? null : <NoteButton onPress={() => openCreateNoteDialog()} />;

  // The pane's own icons (hide the chat, close) are the board's to show, since it has no title row of its own: quiet until pointed at or
  // focused. At the overview they stand in its top-right corner, which the layout leaves free; inside an Area, at the end of its heading.
  const paneIcons = panelActions && (
    <div data-pane-actions className="flex shrink-0 items-center gap-0.5 opacity-50 transition-opacity duration-150 focus-within:opacity-100 hover:opacity-100 pointer-coarse:opacity-100">{panelActions}</div>
  );
  const tools: BoardToolsProps = {
    workspaceId, active, news: newsView, newsCount: nowParts.news, newsLines, readOnly,
    gotIt: { pending: markSeen.isPending, error: markSeen.error instanceof Error ? markSeen.error.message : undefined, onGotIt: () => { if (newsView) markSeen.mutate(newsView); } },
    onNewsLine: goToNews,
    returnNewsLine,
    onSearch: openSearch,
    areaForFinished: (item) => finishedAreaOf(areas, item),
    onFinishedJump: (areaId) => {
      recordBoardJump(root.current?.querySelector<HTMLElement>('[data-testid="board-history-button"]'));
      jumpToArea(areaId);
    },
  };
  const backOnBoard = !stepped && boardBackTarget && boardBackTarget.level !== 'overview' ? { label: boardBackLabel!, onBack: goBackOnBoard } : undefined;
  /** The index's own button is in its header while it is open, and otherwise the search that opens it. */
  const searchRef = navExpanded ? undefined : navToggleRef;
  const paneCorner = onRoads ? (
    // Review stands in the menu, and a note goes into a goal, where the button is too.
    <div data-testid="roads-tools" className="absolute right-2 top-2 z-10 flex flex-col-reverse items-end gap-x-2 @min-[40rem]:flex-row @min-[40rem]:items-center">
      {/* Not before the roads are there: without them these stand on the line above the cards, and a list opened here would close. */}
      {showsRoads && <div className="flex items-center gap-0.5 text-muted-foreground">
        {backOnBoard && <IconButton data-testid="board-back-button" label={`Back to ${backOnBoard.label}`} shortcut="Alt+←" icon={<ChevronLeft aria-hidden="true" />} onClick={backOnBoard.onBack} />}
        {nowParts.waiting > 0 && <QuestionsButton waiting={nowParts.waiting} onPress={goToQuestion} />}
        <span ref={setCorner} className="contents" />
        <BoardTools {...tools} searchRef={searchRef} />
      </div>}
      {paneIcons}
    </div>
  ) : (
    <div className="absolute right-2 top-1.5 z-10 flex items-center gap-1.5">
      {!readOnly && <>
        <ReviewButton files={changes.files} onPress={(opener) => openCodeWindow(workspaceId, { opener })} />
        {noteButton}
      </>}
      {paneIcons}
    </div>
  );

  // The reader beside the overview or the open Area
  const readerPane = reader && (
    <BoardReader
      workspaceId={workspaceId}
      workspacePath={workspacePath}
      target={reader.target}
      request={reader.request}
      layout={layout}
      onLayout={setLayout}
      covers={stepped ? areaDock.covers : areas.length === 0 || stageDock.covers}
      width={stepped ? areaDock.width : stageDock.width}
      onClose={closeReader}
      onOpenFile={openLinked}
      active={active}
      back={readerBack ? { label: readerBack, onBack: goBack } : undefined}
      trailId={reader.trail.id}
      restoreFocus={reader.restoreOpener ? { request: reader.request, target: reader.restoreOpener } : null}
      onNext={nextTarget ? () => navigateToReaderTarget(nextTarget) : undefined}
      onPrevious={previousTarget ? () => navigateToReaderTarget(previousTarget) : undefined}
      nextTitle={nextTarget?.title}
      previousTitle={previousTarget?.title}
      indexInfo={readerIndexInfo}
      onAskInCLI={askInCLI}
      readOnly={readOnly}
    />
  );

  // Keep the overview reader mounted as loading/empty content gains its first Area.
  const body = (
      <div ref={setBoardRow} className={cn('relative flex min-h-0 flex-1 overflow-hidden', areas.length > 0 && navSettling && 'pointer-events-none opacity-0')} inert={areas.length > 0 && navSettling ? true : undefined}>
        {<BoardSidebar
          workspaceId={workspaceId}
          workspacePath={workspacePath}
          active={active}
          onOpenFile={(file, button) => {
            leaveIndexFor(file.document ? 'reader' : 'code');
            if (file.repo && !file.document) openCodeWindow(workspaceId, { opener: button, area: stepped ? activeArea?.data.title : undefined, file: { repoName: file.repo.name, repoPath: file.repo.path, file: file.path } });
            else if (!file.document) openCodeWindow(workspaceId, { opener: button, area: stepped ? activeArea?.data.title : undefined, workspaceFile: { workspaceId, file: file.path } });
            else show({ path: file.path, title: isPicturePath(file.path) ? pictureName(file.path) : fileTitle(file.path), repo: file.repo }, button);
          }}
          {...sidebar}
          steppedAreaId={stepped?.areaId ?? null}
          onJumpToArea={(areaId) => {
            recordBoardJump(document.activeElement as HTMLElement);
            jumpToArea(areaId);
          }}
          onJumpToItem={(item, openReaderTarget) => {
            recordBoardJump(document.activeElement as HTMLElement);
            jumpToItem(item, openReaderTarget);
          }}
          knowledge={{ entries: knowledgeEntries, fresh: knowledgeNews }}
          onOpenKnowledge={openKnowledge}
          toggleButtonRef={navToggleRef}
        />}
        <div
          className="relative flex min-h-0 min-w-0 flex-1"
          inert={drawerOpen ? true : undefined}
        >
          {/* Plane 0 Overview: recedes behind scrim when stepped into */}
          <div
            id="board-overview"
            className="board-overview-plane absolute inset-0 flex"
            data-receded={stepped?.phase === 'open'}
            inert={stepped?.phase === 'open' ? true : undefined}
          >
            <div className="relative flex min-w-0 flex-1 flex-col" inert={!stepped && Boolean(reader) && (areas.length === 0 || layout === 'large' || stageDock.covers) ? true : undefined}>
              {guidance.data && (
                <AssignmentCard
                  key={workspaceId}
                  workspaceId={workspaceId}
                  guidance={guidance.data}
                  readOnly={readOnly}
                  hidden={Boolean(stepped) || !active}
                  readerOpen={Boolean(reader)}
                  openEmptyAssignment={openEmptyAssignment}
                  fallbackFocus={navToggleRef}
                  corner={onRoads ? corner : undefined}
                  onOpenSource={(doc, from) => openInReader(specTarget(doc), from)}
                />
              )}
              <div className="relative min-h-0 flex-1">
              <div
                ref={setStageContainer}
                className={cn('absolute inset-0', onRoads && '@container')}
                onPointerDownCapture={(event) => {
                  overviewTakenBefore.current = overviewTakenRef.current;
                  if (isViewGesture(stageContainer, event.target)) {
                    returnedAreaRef.current = null;
                    overviewTakenRef.current = true;
                  }
                }}
                onMouseDownCapture={(event) => {
                  if (event.detail >= 2) overviewTakenRef.current = overviewTakenBefore.current;
                }}
                onWheelCapture={(event) => {
                  if (stageContainer?.contains(event.target as Node)) {
                    returnedAreaRef.current = null;
                    overviewTakenRef.current = true;
                  }
                }}
                onFocusCapture={(event) => {
                  if (focusingRef.current) return;
                  returnedAreaRef.current = null;
                  showFocused(overviewFlowRef.current, event, stageSize, () => {
                    overviewTakenRef.current = true;
                  });
                }}
              >
                {stepped?.phase !== 'open' && paneCorner}
                {areas.length > 0 && !showsRoads && totalArchived > 0 && (
                  <div className="absolute left-3 top-2 z-10">
                    <Button
                      size="xs"
                      className="text-xs"
                      variant={showArchived ? 'secondary' : 'outline'}
                      aria-pressed={showArchived}
                      onClick={() => setShowArchived((s) => !s)}
                    >
                      <Archive aria-hidden="true" />
                      Archived ({totalArchived})
                    </Button>
                  </div>
                )}
                {showsRoads ? <RoadsView
                  key={workspaceId}
                  workspaceId={workspaceId}
                  roads={roads}
                  merged={merged}
                  goals={planGoals}
                  workedOn={nowParts.who}
                  readOnly={readOnly}
                  onOpenGoal={openGoal}
                  onOpenStep={openGoalStep}
                  onAsk={askInCLI && !readOnly ? askInChat : undefined}
                /> : roadsPending ? null : areas.length > 0 ? <BoardActionsContext value={overviewActions}>
                    <OverviewCanvas
                      nodes={overviewNodes}
                      edges={overviewLines}
                      viewport={overviewViewport ?? undefined}
                      scrolls={foldOpen}
                      onInit={(instance) => {
                        overviewFlowRef.current = instance;
                        setOverviewInstance(instance);
                      }}
                      onClear={() => setThreadSelectedId(null)}
                      onMoved={() => {
                        returnedAreaRef.current = null;
                        overviewTakenRef.current = true;
                      }}
                      onFit={() => {
                        returnedAreaRef.current = null;
                        overviewTakenRef.current = false;
                        if (overviewViewport) void overviewFlowRef.current?.setViewport(overviewViewport, { duration: moveMs(200) });
                      }}
                    />
                </BoardActionsContext> : <div className="flex h-full flex-col"><EmptyBoard loading={loading} failed={problems.length > 0}>{noteButton}</EmptyBoard></div>}
              </div>
              </div>
            </div>
            {!stepped && readerPane}
          </div>

        {/* Plane 1 Stepped Area Surface */}
        {stepped && activeArea && (
          <div
            className={cn(
              'board-overview-scrim absolute inset-0 z-20 flex p-3 sm:p-4 bg-background/70',
              stepped.phase === 'closing' && 'pointer-events-none',
            )}
            inert={stepped.phase === 'closing' ? true : undefined}
            aria-hidden={stepped.phase === 'closing' ? 'true' : undefined}
            onPointerDown={(event) => {
              backdropPress.current = { down: event.target === event.currentTarget, up: false };
            }}
            onPointerUp={(event) => {
              backdropPress.current.up = event.target === event.currentTarget;
            }}
            onClick={(event) => {
              const { down, up } = backdropPress.current;
              backdropPress.current = { down: false, up: false };
              if (down && up && event.target === event.currentTarget) {
                stepOut();
              }
            }}
          >
            <section
              id="board-area"
              role="region"
              aria-labelledby={areaHeadingId}
              style={{ transformOrigin: stepped.origin }}
              className={cn(
                'relative flex h-full w-full flex-col overflow-clip rounded-2xl border border-border bg-background shadow-2xl',
                stepped.phase === 'closing' ? 'board-area-exit' : 'board-area-enter',
              )}
            >
              <AreaHeader
                area={activeArea}
                headingId={areaHeadingId}
                titleRef={answerTitleRef}
                backRef={backButtonRef}
                back={boardBackTarget && boardBackTarget.level !== 'overview' ? { label: boardBackLabel!, onBack: goBackOnBoard } : undefined}
                onBoard={boardBackTarget?.level === 'overview' ? goBackOnBoard : stepOut}
                showsWaiting={!story && !areaNodes.some((areaNode) => areaNode.id === activeArea.id)}
                showsCounts={!storyHasSteps}
                onAbout={goAbout}
              >
                  {!isStepless(activeArea.data.kind) && !readOnly && <AddStepButton onPress={addStep.begin} />}
                  {!readOnly && <ReviewButton inArea files={changes.files} onPress={(opener) => openCodeWindow(workspaceId, { opener, area: activeArea.data.title })} />}
                  {!readOnly && activeArea.data.kind !== 'files' && activeArea.data.kind !== 'questions' && <NoteButton inArea onPress={() => openCreateNoteDialog(activeArea.id)} />}
                  {activeArea.archivedCount > 0 && (
                    <Button
                      size="xs"
                      variant={showArchived ? 'secondary' : 'outline'}
                      className="shrink-0 gap-0.5 px-1 @[34rem]:gap-1 @[34rem]:px-1.5 @[44rem]:px-2"
                      aria-pressed={showArchived}
                      aria-label={`Archived (${activeArea.archivedCount})`}
                      title={`Archived (${activeArea.archivedCount})`}
                      onClick={() => setShowArchived((s) => !s)}
                    >
                      <Archive aria-hidden="true" />
                      <span className="hidden @[44rem]:inline">Archived </span>({activeArea.archivedCount})
                    </Button>
                  )}
                  {onRoads && <IconButton ref={searchRef} label="Search the board" shortcut="/" icon={<Search aria-hidden="true" />} onClick={openSearch} />}
                  {paneIcons}
              </AreaHeader>
              {addStep.open && <AddStepPanel area={activeArea} addStep={addStep} />}
              <div ref={setAreaRow} className="relative flex min-h-0 flex-1">
                <div
                  className="relative min-w-0 flex-1"
                  inert={Boolean(reader) && (layout === 'large' || areaDock.covers) ? true : undefined}
                >
                  <div
                    ref={setAreaCanvasContainer}
                    className="absolute inset-0"
                    onFocus={(event) => lightAreaEdges({ focused: (event.target as HTMLElement).closest<HTMLElement>(BOARD_NODE)?.dataset.id ?? null })}
                    onBlur={() => lightAreaEdges({ focused: null })}
                  >
                    <BoardActionsContext value={areaActions}>
                      <BoardReadingContext value={reader?.trail.origin.card ?? null}>
                       <CommitNotesContext value={commitNotes}>
                        {answerDoc && !story ? <AnswerDocument
                          key={activeArea.id}
                          answer={answerDoc}
                          covered={Boolean(reader) && (layout === 'large' || areaDock.covers)}
                          onRefresh={refreshText && askInCLI && !readOnly ? () => askInCLI(refreshText) : undefined}
                          refreshRef={refreshButtonRef}
                          onRefreshFocus={keepAnswerTitle}
                          onRefreshBlur={leaveAnswerTitle}
                          onFixDiagram={askInCLI && !readOnly ? (heading, error) => askInCLI({
                            line: `Regarding ${diagramFixRequest({ path: answerDoc.path, question: answerDoc.question, heading }, error)}: `,
                            preserveFocus: true,
                          }) : undefined}
                        /> : story ? <AreaStoryPanel
                          // One story per Area: the fold of the steps done earlier, the narrow list-or-step and the peek start afresh in the
                          // next Area, and stay through a refetch of the same one (AS1 fix 1, C2)
                          key={activeArea.id}
                          area={activeArea}
                          story={story}
                          kept={openRow}
                          keptId={storyEntry}
                          reveal={pendingJump && pendingJump.areaId === activeArea.id ? pendingJump.request : null}
                          targetCard={pendingJump?.areaId === activeArea.id ? pendingJump.nodeId : activeReaderCardId}
                          files={workspaceFiles ?? []}
                          width={areaCanvasSize.width}
                          onKeep={(entryId) => {
                            rememberArea(activeArea.id, entryId);
                            openRef.current = { rowId: entryId, page: 0 };
                            setOpenState({ areaId: activeArea.id, rowId: entryId, page: 0 });
                          }}
                        /> : <AreaCanvas
                          nodes={areaNodes}
                          edges={areaEdges}
                          onPoint={(id) => lightAreaEdges({ pointed: id })}
                          onInit={(instance) => {
                            areaFlow.current = instance;
                            setAreaInstance(instance);
                          }}
                          onSelect={(id) => setThreadSelectedId((curr) => (id === null || curr === id ? null : id))}
                        />}
                       </CommitNotesContext>
                      </BoardReadingContext>
                    </BoardActionsContext>
                  </div>
                </div>
                {readerPane}
              </div>
            </section>
          </div>
        )}
        </div>
      </div>
    );

  return (
    <div
      ref={root}
      data-board-pane
      className="relative flex h-full min-h-0 min-w-0 flex-col"
      onClickCapture={(event) => {
        pressedLinkRef.current = event.target instanceof Element ? event.target.closest<HTMLElement>('a, button[data-markdown-image]') : null;
      }}
    >
      <BoardNotices parts={parts} hasAreas={areas.length > 0} besideIcons={Boolean(panelActions)} quiet={onRoads && !stepped} />
      {active && planView?.store === 'database' && <PlanDraftNotice key={workspaceId} workspace={workspaceId} connected={draftsConnected} readOnly={readOnly} />}
      {!onRoads && (areas.length > 0 || !areasLoading) && <BoardNowLine parts={nowParts} back={backOnBoard} onNow={goToNow} onQuestion={goToQuestion} tools={tools} />}
      {body}
      {noteDialogs}
    </div>
  );
}
