import type { LineRange } from './lineNotes.js';
import type { AskLine } from './askText.js';
import { parseWorkspacePath } from '../chat/chatRoute.js';
import { boardPlaceOf, boardPlacePath } from '../workspace-shell/workspacePlaces.js';
import type { RememberBoardPlace } from '../workspace-shell/useWorkspacePlaces.js';
import '@xyflow/react/dist/style.css';

import { useCallback, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { type ReactFlowInstance } from '@xyflow/react';
import { Archive } from 'lucide-react';

import { Button } from '../../design/index.js';
import { cn } from '../../lib/utils.js';
import { isTypingTarget } from '../../app/typingTarget.js';
import { boardStepRequests, invalidateReferenceIntent, openCodeWindow, useBoardOverviewRequest, useBoardStepRequest } from '../workspace-shell/openRequests.js';
import { BoardActionsContext, BoardReadingContext, firstControl, knowledgeTarget, type BoardActions, type ReaderTarget } from './boardActions.js';
import { isStepless } from './areas/words.js';
import { overviewEdges, compactFocusCard, overviewPlan } from './overview/plan.js';
import { resolveCountTarget, type AreaCountKind } from './boardCountNav.js';
import type { BoardArea as AreaModel, OverviewNode } from './areas/types.js';
import { areaLayout, areaPlace, areaRows, areaRowIds, areaView, type LooseTab } from './boardRows.js';
import { usePlanChanges } from './usePlanChanges.js';
import { useBoardNotes } from './useBoardNotes.js';
import { useAreaActions } from './useAreaActions.js';
import { useBoardReader } from './useBoardReader.js';
import { useReaderDismissal } from './useReaderDismissal.js';
import { useRowActions } from './useRowActions.js';
import { useThreadMarks } from './useThreadMarks.js';
import { useCardHighlight } from './useCardHighlight.js';
import { useTrailFocus } from './useTrailFocus.js';
import { describeTrailFocus } from './boardTrailFocus.js';
import { usePlanRequest } from './usePlanRequest.js';
import type { SteppedState } from './boardState.js';
import { AreaHeader } from './AreaHeader.js';
import { useAddStep } from './useAddStep.js';
import { AddStepPanel } from './AddStepPanel.js';
import { AddStepButton, NoteButton, ReviewButton } from './BoardButtons.js';
import { AreaCanvas, OverviewCanvas } from './BoardCanvases.js';
import { BoardNotices, EmptyBoard } from './BoardNotices.js';
import { BOARD_NODE, isViewGesture, moveMs, nodeById, revealOverviewNode, showFocused } from './canvasView.js';
import { useLayoutElementSize } from './useLayoutElementSize.js';
import { useBoardSources } from './useBoardSources.js';
import { useBoardNews } from './useBoardNews.js';
import { diagramFixRequest, isQuestionAreaId, refreshRequest } from './questionsArea.js';
import { FILES_AREA_ID } from './workspaceFilesArea.js';
import { fileTitle, readerDock } from './boardDock.js';
import { boardEdges, isPicturePath, oneLinePerPair, pictureName, type BoardNode } from './boardLayout.js';
import {
  buildBoardNav,
  readNavMode,
  navStartsOpen,
  readNavChoice,
  SIDEBAR,
  sidebarDock,
  totalBoardWaiting,
  writeNavMode,
  writeNavOpen,
  type NavItem,
  type NavMode,
} from './boardNav.js';
import { BoardReader } from './BoardReader.js';
import { CommitNotesContext } from './commitNotes.js';
import { BoardSidebar } from './BoardSidebar.js';
import { AreaStoryPanel } from './AreaStoryPanel.js';
import { AnswerDocument } from './AnswerDocument.js';
import { areaStory, isStoryArea, keptEntry, storyDrawn, storyPlace } from './areaStory.js';
import { PlanDraftNotice } from './PlanDraftNotice.js';
import { BoardNowLine } from './BoardNowLine.js';
import { finishedAreaOf } from './boardHistory.js';
import { AssignmentCard } from './AssignmentCard.js';
import { specTarget } from './assignmentCardView.js';
import { isCodeWindowOpen } from '../workspace-shell/codeWindowOpen.js';
import {
  backBoardLabel,
  backBoardTarget,
  backBoardTrail,
  canGoBackBoard,
  createBoardTrail,
  pushBoardTrail,
  type BoardTrail,
  type BoardTrailFocus,
} from './boardTrail.js';

/** How many frames a jump from the Board index waits for the card to be drawn in its Area, before it gives up. */
const JUMP_FRAMES = 30;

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
  const address = pathname + search;
  const handledPlace = useRef<string | null>(null);
  const {
    plan, planView, clock, guidance, newsView, boardNewsView, knowledgeEntries, knowledgeNews, board, commitNotes, workspaceFiles,
    changes, codeOpen, areas, showArchived, setShowArchived,
    parts, loading, problems, areasLoading, filesPending, questionsPending, draftsConnected,
  } = useBoardSources({ workspaceId, workspaceName, active, readOnly });
  const root = useRef<HTMLDivElement>(null);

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
  // The form the view was laid out for: a new form is a new layout, so the view goes back to the plan's
  const overviewForm = useRef<string | null>(null);
  const [boardRow, setBoardRow] = useState<HTMLDivElement | null>(null);
  const boardRowSize = useLayoutElementSize(boardRow);
  const navDock = sidebarDock(boardRowSize.width);
  // What the person chose (kept per device), else what suits the Areas: it starts closed when that gives a better form of the overview
  // (cards over small cards over rows). That is decided once, when the Areas and the section's size are known and the index docks (where it overlays, it takes no
  // room, so there is nothing to decide), and then left alone as the board changes. Until it is decided, and until the stage has the
  // size it has with the index as decided, the board is laid out but not drawn: the index and the rows are not seen for a moment and
  // then replaced by cards.
  const [navChoice, setNavChoice] = useState(readNavChoice);
  const [navAuto, setNavAuto] = useState<boolean | null>(null);
  const [navShown, setNavShown] = useState(false);
  const navOpen = navChoice ?? navAuto ?? false;
  const navUndecided = navChoice === null && navAuto === null && !navDock.overlays;
  useLayoutEffect(() => {
    if (!navUndecided || areasLoading || areas.length === 0 || boardRowSize.width === 0) return;
    setNavAuto(navStartsOpen(areas, boardRowSize));
  }, [navUndecided, areasLoading, areas, boardRowSize]);
  const stageWidth = boardRowSize.width - (navOpen ? SIDEBAR.width : SIDEBAR.railWidth);
  const stageDock = readerDock(stageWidth);
  // Reader and stepped state sit here: the focus card's form below depends on them
  const [stepped, setStepped] = useState<SteppedState>(null);
  // The Area that is open now, for what runs later (a press, an answer that arrives)
  const activeArea = areas.find((a) => a.id === stepped?.areaId);
  const activeAreaTitle = stepped ? activeArea?.data.title : undefined;
  const steppedRef = useRef<SteppedState>(null);
  const activeAreaTitleRef = useRef<string | undefined>(undefined);
  useLayoutEffect(() => { steppedRef.current = stepped; }, [stepped]);
  useLayoutEffect(() => { activeAreaTitleRef.current = activeAreaTitle; }, [activeAreaTitle]);
  // Follow the thread state: selected card and its connected chain (links, steps, commits)
  const [threadSelectedId, setThreadSelectedId] = useState<string | null>(null);
  const {
    reader, setReader, layout, setLayout, show, openInReader, closeReader, openLinked, goBack, openerRef, openerWasRef, pressedLinkRef,
    activeReaderCardId, readerBack, readerIndexInfo, previousTarget, nextTarget, navigateToReaderTarget,
  } = useBoardReader({ workspaceId, workspacePath, active, areas, activeArea, stepped, steppedRef, activeAreaTitleRef, setThreadSelectedId });
  // The Areas folded into the overview's last row, shown (not saved)
  const [foldOpen, setFoldOpen] = useState(false);

  // The focus card is compact or not by the stage with no reader docked beside it, so a reader opening or closing never changes the card
  const readerBeside = !stepped && Boolean(reader) && layout === 'side' && !stageDock.covers && areas.length > 0;
  const compactHero = compactFocusCard(stageSize, readerBeside ? Math.max(stageSize.width, stageWidth) : undefined);
  const overview = useMemo(() => overviewPlan(areas, stageSize, { expanded: foldOpen, compact: compactHero }), [areas, stageSize, foldOpen, compactHero]);
  const toggleFold = useCallback(() => {
    // The rows are laid out again and the view follows them
    overviewTakenRef.current = false;
    returnedAreaRef.current = null;
    setFoldOpen((open) => !open);
  }, [setFoldOpen]);
  const overviewNodes = useMemo<OverviewNode[]>(
    () => overview.nodes.map((node): OverviewNode => (node.type === 'areaFold' ? { ...node, data: { ...node.data, onToggle: toggleFold } } : node)),
    [overview.nodes, toggleFold],
  );
  const overviewLines = useMemo(() => overviewEdges(areas, overviewNodes, board?.links ?? []), [areas, overviewNodes, board?.links]);
  // Only rows and small cards fold, and only they scroll: a form without a fold (or one that fits every Area) leaves the folded Areas as they were
  const foldNode = overview.nodes.find((node) => node.type === 'areaFold');
  const foldKind = foldNode?.data?.kind;
  const prevFoldKind = useRef(foldKind);
  useEffect(() => {
    if (!foldNode && foldOpen) {
      // The fold went away by itself (the window grew): the view is laid out again, as when the person closes it
      overviewTakenRef.current = false;
      setFoldOpen(false);
    } else if (prevFoldKind.current === 'more' && foldKind === 'done' && foldOpen) {
      overviewTakenRef.current = false;
      setFoldOpen(false);
    }
    prevFoldKind.current = foldKind;
  }, [foldNode, foldKind, foldOpen]);

  const totalArchived = board?.cards.filter((card) => card.archived).length ?? 0;

  // Board index sidebar state
  const navSettling = navChoice === null && !navShown && !navDock.overlays;
  useLayoutEffect(() => {
    if (navSettling && !navUndecided && Math.abs(stageSize.width - stageWidth) <= 1 && stageSize.height > 0) setNavShown(true);
  }, [navSettling, navUndecided, stageSize, stageWidth]);
  useEffect(() => {
    // The stage is sized by the layout: this only keeps the board from staying hidden if it ever is not
    if (!navSettling || navUndecided) return;
    const timer = setTimeout(() => setNavShown(true), 400);
    return () => clearTimeout(timer);
  }, [navSettling, navUndecided]);
  const [narrowNavOpen, setNarrowNavOpen] = useState(false);
  const navToggleRef = useRef<HTMLButtonElement>(null);
  const navFocusDue = useRef(false);
  const navExpanded = navDock.overlays ? narrowNavOpen : navOpen;
  const onToggleNavOpen = useCallback(() => {
    navFocusDue.current = true;
    overviewTakenRef.current = false;
    writeNavOpen(!navOpen);
    setNavChoice(!navOpen);
  }, [navOpen]);
  const openNarrowNav = useCallback(() => {
    navFocusDue.current = true;
    setNarrowNavOpen(true);
  }, [setNarrowNavOpen]);
  const closeNarrowNav = useCallback(() => {
    navFocusDue.current = true;
    setNarrowNavOpen(false);
  }, [setNarrowNavOpen]);
  const [navMode, setNavModeState] = useState<NavMode>(readNavMode);
  const onNavModeChange = useCallback((next: NavMode) => {
    setNavModeState(next);
    writeNavMode(next);
  }, []);
  const [navQuery, setNavQuery] = useState('');
  const fileReturnPending = useRef<{ kind: 'reader' | 'code'; seen: boolean } | null>(null);
  const [fileReturn, setFileReturn] = useState(0);
  useEffect(() => {
    const pending = fileReturnPending.current;
    if (!pending) return;
    const busy = pending.kind === 'reader' ? Boolean(reader) : codeOpen;
    if (busy) { pending.seen = true; return; }
    if (!pending.seen) return;
    fileReturnPending.current = null;
    if (!active) return;
    if (navDock.overlays) setNarrowNavOpen(true);
    setFileReturn((value) => value + 1);
  }, [reader, codeOpen, active, navDock.overlays]);
  // Knowledge opens in the reader from the index (its entry or a found entry): the keyboard returns to the button that was pressed
  const openKnowledge = useCallback((button: HTMLElement, entry?: string) => {
    fileReturnPending.current = { kind: 'reader', seen: false };
    if (navDock.overlays) setNarrowNavOpen(false);
    show(knowledgeTarget(entry), button);
  }, [navDock.overlays, show, setNarrowNavOpen]);
  const navSections = useMemo(
    () => buildBoardNav(areas, { mode: navMode, query: navQuery }),
    [areas, navMode, navQuery],
  );
  const navWaitingCount = useMemo(() => totalBoardWaiting(areas), [areas]);

  useEffect(() => {
    if (!navDock.overlays && narrowNavOpen) {
      setNarrowNavOpen(false);
    }
  }, [navDock.overlays, narrowNavOpen]);

  // The rail and the header each have their own toggle, so the one that was pressed is gone when the index opens or
  // closes: focus the one that is shown now (the narrow drawer's search box takes the focus when it opens)
  useLayoutEffect(() => {
    if (!navFocusDue.current) return;
    navFocusDue.current = false;
    if (navDock.overlays && narrowNavOpen) return;
    navToggleRef.current?.focus({ preventScroll: true });
  }, [navExpanded, navDock.overlays, narrowNavOpen]);

  // Stepping In and Out state
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (closeTimer.current) clearTimeout(closeTimer.current); }, []);
  const backButtonRef = useRef<HTMLButtonElement>(null);
  const focusTarget = useRef<string | null>(null);
  const focusingRef = useRef(false);

  const refreshButtonRef = useRef<HTMLButtonElement>(null);
  const answerTitleRef = useRef<HTMLHeadingElement>(null);
  const restoreAnswerTitle = useRef(false);
  const refreshText = activeArea?.answer ? refreshRequest(activeArea.answer) : null;
  // Refresh had the keyboard: when the answer is fresh again (and Refresh is gone), the keyboard goes to the answer's title
  const keepAnswerTitle = useCallback(() => { restoreAnswerTitle.current = true; }, []);
  const leaveAnswerTitle = useCallback((moving: boolean) => { if (moving) restoreAnswerTitle.current = false; }, []);
  useLayoutEffect(() => {
    if (!refreshText && restoreAnswerTitle.current && active) answerTitleRef.current?.focus({ preventScroll: true });
    if (!refreshText) restoreAnswerTitle.current = false;
  }, [refreshText, active, activeArea?.id]);
  const addStep = useAddStep(workspaceId);
  const closeAddStep = addStep.close;

  // Which row of the Area is open, and its page, if any (not saved). One at a time; it belongs to the Area it was opened in.
  const [openState, setOpenState] = useState<{ areaId: string; rowId: string; page: number } | null>(null);
  const steppedAreaId = stepped?.areaId;
  const openRow = openState && openState.areaId === steppedAreaId ? openState.rowId : null;
  const openPage = openState && openState.areaId === steppedAreaId ? openState.page : 0;
  const openRef = useRef<{ rowId: string | null; page: number }>({ rowId: null, page: 0 });
  useLayoutEffect(() => { openRef.current = { rowId: openRow, page: openPage }; }, [openRow, openPage]);
  useEffect(() => {
    if (!stepped) setOpenState(null);
  }, [stepped]);
  // Which tab of the row that is not tied to a step shows, if one was chosen (not saved); it belongs to the Area it was chosen in
  const [tabState, setTabState] = useState<{ areaId: string; tab: LooseTab } | null>(null);
  const looseTab = tabState && tabState.areaId === steppedAreaId ? tabState.tab : undefined;
  useEffect(() => {
    if (!stepped) setTabState(null);
  }, [stepped]);
  const chooseTab = useCallback((areaId: string, tab: LooseTab) => {
    setTabState((curr) => (curr && curr.areaId === areaId && curr.tab === tab ? curr : { areaId, tab }));
  }, []);

  // Board trail: places left before a jump (from Now line, news, index, count, step, picture)
  const [boardTrail, setBoardTrail] = useState<BoardTrail>(createBoardTrail);
  const boardTrailRef = useRef<BoardTrail>(boardTrail);
  useLayoutEffect(() => { boardTrailRef.current = boardTrail; }, [boardTrail]);
  const boardBackFocusRef = useRef<BoardTrailFocus | null>(null);
  /** The Area opened from "1 question" or "About: …": Escape in it goes back along the trail, so the keyboard returns to that button. */
  const escapeBackFrom = useRef<string | null>(null);

  const recordBoardJump = useCallback((originEl?: HTMLElement | null, originAreaId?: string) => {
    const active = (originEl && originEl.isConnected)
      ? originEl
      : (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const focus = describeTrailFocus(active, originAreaId);

    const currStepped = steppedRef.current;
    const narrowWasOpen = Boolean(navDock.overlays && narrowNavOpen);
    if (currStepped?.phase === 'open') {
      const area = areas.find((a) => a.id === currStepped.areaId);
      const title = area?.data?.title ?? currStepped.areaId;
      setBoardTrail((curr) => pushBoardTrail(curr, {
        level: currStepped.areaId,
        title,
        openRow: openRef.current.rowId,
        tab: tabState && tabState.areaId === currStepped.areaId ? tabState.tab : undefined,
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
  }, [areas, tabState, foldOpen, navDock.overlays, narrowNavOpen]);

  // Pending jump to item or area
  const [pendingJump, setPendingJump] = useState<{
    areaId: string;
    nodeId: string;
    readerTarget?: ReaderTarget;
    /** A jump that only lights the card (the add of a note): no thread is selected, so nothing else dims */
    lightOnly?: boolean;
    request: number;
  } | null>(null);
  const pendingJumpRef = useRef<typeof pendingJump>(null);
  const jumpSeq = useRef(0);
  const jumpFrames = useRef(0);
  const [jumpTick, setJumpTick] = useState(0);

  const clearJump = useCallback(() => {
    pendingJumpRef.current = null;
    jumpFrames.current = 0;
    setPendingJump(null);
  }, []);

  const goBackOnBoard = useCallback(() => {
    const target = backBoardTarget(boardTrailRef.current);
    if (!target) return;
    rememberArea(target.level === 'overview' ? undefined : target.level, target.openRow);

    setBoardTrail((curr) => backBoardTrail(curr));
    boardBackFocusRef.current = target.focus ?? null;
    focusTarget.current = null;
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
        if (closeTimer.current) {
          clearTimeout(closeTimer.current);
          closeTimer.current = null;
        }
        if (target.fold !== undefined) {
          setFoldOpen(target.fold);
        }
        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
          setStepped(null);
        } else {
          setStepped((curr) => (curr ? { ...curr, phase: 'closing' } : null));
          closeTimer.current = setTimeout(() => {
            closeTimer.current = null;
            setStepped(null);
          }, 210);
        }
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
      if (closeTimer.current) {
        clearTimeout(closeTimer.current);
        closeTimer.current = null;
      }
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
      setStepped((curr) =>
        curr?.areaId === target.level && curr.phase === 'open'
          ? curr
          : { areaId: target.level, origin: '50% 50%', phase: 'open' },
      );
    }
  }, [clearJump, setReader, setThreadSelectedId, chooseTab, setFoldOpen, rememberArea, setNarrowNavOpen, closeAddStep, setOpenState]);

  const boardBackTarget = backBoardTarget(boardTrail);
  const boardBackLabel = boardBackTarget ? backBoardLabel(boardBackTarget) : null;

  const jumpToArea = useCallback((areaId: string) => {
    rememberArea(areaId);
    clearJump();
    invalidateReferenceIntent();
    setNarrowNavOpen(false);
    if (reader) setReader(null);
    setThreadSelectedId(null);
    if (closeTimer.current) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
    if (!overviewNodes.some((n) => n.id === areaId)) {
      setFoldOpen(true);
    }
    const overviewNode = overviewNodes.find((n) => n.id === areaId);
    returnedAreaRef.current = areaId;
    if (overviewNode && overviewFlowRef.current) {
      revealOverviewNode(overviewFlowRef.current, overviewNode, stageSize, takeOverview);
    }
    const nodeEl = stageContainer?.querySelector<HTMLElement>(`.react-flow__node[data-id="${areaId}"]`);
    let origin = '12% 50%';
    if (nodeEl && stageContainer) {
      const btnRect = nodeEl.getBoundingClientRect();
      const stageRect = stageContainer.getBoundingClientRect();
      if (stageRect.width > 0 && stageRect.height > 0) {
        const xPct = Math.round(((btnRect.left + btnRect.width / 2 - stageRect.left) / stageRect.width) * 100);
        const yPct = Math.round(((btnRect.top + btnRect.height / 2 - stageRect.top) / stageRect.height) * 100);
        origin = `${xPct}% ${yPct}%`;
      }
    }
    setStepped((curr) =>
      curr?.areaId === areaId && curr.phase === 'open'
        ? curr
        : { areaId, origin, phase: 'open' },
    );
  }, [clearJump, reader, setReader, setNarrowNavOpen, setFoldOpen, overviewNodes, stageContainer, stageSize, setThreadSelectedId, takeOverview, rememberArea]);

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
    if (closeTimer.current) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
    if (!stepped && overviewFlowRef.current) {
      returnedAreaRef.current = item.areaId;
      const overviewNode = overviewNodes.find((n) => n.id === item.areaId);
      if (overviewNode) {
        revealOverviewNode(overviewFlowRef.current, overviewNode, stageSize, takeOverview);
      }
    }
    const nodeEl = stageContainer?.querySelector<HTMLElement>(`.react-flow__node[data-id="${item.areaId}"]`);
    let origin = '12% 50%';
    if (nodeEl && stageContainer) {
      const btnRect = nodeEl.getBoundingClientRect();
      const stageRect = stageContainer.getBoundingClientRect();
      if (stageRect.width > 0 && stageRect.height > 0) {
        const xPct = Math.round(((btnRect.left + btnRect.width / 2 - stageRect.left) / stageRect.width) * 100);
        const yPct = Math.round(((btnRect.top + btnRect.height / 2 - stageRect.top) / stageRect.height) * 100);
        origin = `${xPct}% ${yPct}%`;
      }
    }
    const nextJump = {
      areaId: item.areaId,
      nodeId: item.nodeId,
      ...(opensReader && item.readerTarget ? { readerTarget: item.readerTarget } : {}),
      ...(lightOnly ? { lightOnly: true } : {}),
      request: ++jumpSeq.current,
    };
    jumpFrames.current = 0;
    pendingJumpRef.current = nextJump;
    setPendingJump(nextJump);
    setStepped((curr) =>
      curr?.areaId === item.areaId && curr.phase === 'open'
        ? curr
        : { areaId: item.areaId, origin, phase: 'open' },
    );
  }, [jumpToArea, stepped, setReader, setNarrowNavOpen, overviewNodes, stageContainer, stageSize, takeOverview, rememberArea]);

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
  // The search is the Board index's own: opening it (it may be folded to its rail, or a drawer) and putting the keyboard in its box
  const [searchRequest, setSearchRequest] = useState(0);
  const openSearch = useCallback(() => {
    if (navDock.overlays) {
      if (!narrowNavOpen) openNarrowNav();
    } else if (!navOpen) {
      overviewTakenRef.current = false;
      writeNavOpen(true);
      setNavChoice(true);
    }
    setSearchRequest((n) => n + 1);
  }, [navDock.overlays, narrowNavOpen, navOpen, openNarrowNav]);
  useEffect(() => {
    if (!active || areas.length === 0) return undefined;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== '/' || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      // Another pane that owns the key while the keyboard is in it (the chat's saved conversations) keeps it; a modal dialog keeps it from the Board behind it
      if (isTypingTarget(event.target) || isCodeWindowOpen() || document.querySelector('[role="dialog"]') || document.activeElement?.closest('[data-slash-owner]')) return;
      event.preventDefault();
      openSearch();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, areas.length, openSearch]);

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
  }, [stepped, loading, areas, setReader, clearJump]);

  const stepInto = useCallback((areaId: string, buttonEl: HTMLElement) => {
    rememberArea(areaId);
    clearJump();
    invalidateReferenceIntent();
    setThreadSelectedId(null);
    setReader(null);
    if (closeTimer.current) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
    const btnRect = buttonEl.getBoundingClientRect();
    const stageRect = stageContainer?.getBoundingClientRect();
    const xPct = stageRect && stageRect.width > 0 ? Math.round(((btnRect.left + btnRect.width / 2 - stageRect.left) / stageRect.width) * 100) : 50;
    const yPct = stageRect && stageRect.height > 0 ? Math.round(((btnRect.top + btnRect.height / 2 - stageRect.top) / stageRect.height) * 100) : 50;
    setStepped({ areaId, origin: `${xPct}% ${yPct}%`, phase: 'open' });
  }, [stageContainer, clearJump, setThreadSelectedId, rememberArea, setReader]);

  const stepOut = useCallback(() => {
    const curr = steppedRef.current;
    if (!curr || curr.phase === 'closing') return;
    rememberArea();
    closeAddStep();
    focusTarget.current = curr.areaId;
    clearJump();
    invalidateReferenceIntent();
    setThreadSelectedId(null);
    setReader(null);
    if (closeTimer.current) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setStepped(null);
      return;
    }
    setStepped({ ...curr, phase: 'closing' });
    closeTimer.current = setTimeout(() => {
      closeTimer.current = null;
      setStepped(null);
    }, 210);
  }, [setReader, clearJump, setThreadSelectedId, rememberArea, closeAddStep]);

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
    navigateTo(boardPlacePath(workspaceId), { replace: true, state });
  }, [active, pathname, address, workspaceId, areasLoading, areas, filesPending, questionsPending, boardStepRequest, overviewRequest, jumpToArea, jumpToItem, rememberArea, navigateTo, state]);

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
    const nodeEl = Array.from(stageContainer?.querySelectorAll<HTMLElement>('.react-flow__node') ?? [])
      .find((el) => el.dataset.id === id);
    const btn = nodeEl?.querySelector<HTMLElement>('button.board-area');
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
        focusTarget.current = null;
      }
      return true;
    }
    return false;
  }, [stageContainer, takeOverview]);

  useLayoutEffect(() => {
    const id = focusTarget.current;
    if (!id || stepped?.phase === 'open') return;
    if (!tryFocusArea(id) && !foldOpen) {
      setFoldOpen(true);
    }
  }, [stepped, foldOpen, tryFocusArea]);

  useEffect(() => {
    const id = focusTarget.current;
    if (!id || stepped?.phase === 'open') return;
    let frame: number;
    let cancelled = false;
    const deadline = Date.now() + 2000;

    const check = () => {
      if (cancelled) return;
      const currentId = focusTarget.current;
      if (!currentId || steppedRef.current?.phase === 'open') return;
      if (tryFocusArea(currentId)) return;
      if (Date.now() < deadline) {
        frame = requestAnimationFrame(check);
      } else {
        focusTarget.current = null;
      }
    };

    frame = requestAnimationFrame(check);
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  }, [stepped, foldOpen, tryFocusArea, overviewNodes]);

  // Focus Back button when stepped into an area (skipping when a jump to an item is pending in this area)
  useLayoutEffect(() => {
    if (stepped?.phase === 'open') {
      if (pendingJumpRef.current?.areaId === stepped.areaId || boardBackFocusRef.current !== null) return;
      backButtonRef.current?.focus({ preventScroll: true });
    }
  }, [stepped?.phase, stepped?.areaId]);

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
  // The tab that shows when none was chosen is decided once, when the row first shows with tabs, and held: a picture arriving later does not turn it
  const looseDefault = useMemo(
    () => (stepped && activeArea ? areaRows(activeArea, { news: boardNewsView }).find((row) => row.tabs)?.tabs?.first : undefined),
    [stepped, activeArea, boardNewsView],
  );
  useEffect(() => {
    if (!steppedAreaId || !looseDefault) return;
    setTabState((curr) => (curr && curr.areaId === steppedAreaId ? curr : { areaId: steppedAreaId, tab: looseDefault }));
  }, [steppedAreaId, looseDefault]);
  /** Where a card is: its tab, its row and its page. */
  const showPlace = useCallback((areaId: string, place: { row: string | null; page: number; tab?: LooseTab }) => {
    if (place.tab) chooseTab(areaId, place.tab);
    setOpenState(place.row ? { areaId, rowId: place.row, page: place.page } : null);
  }, []);

  // The rows are laid out for the canvas as it is: what the reader docked beside it leaves
  const areaReady = areaCanvasSize.width > 0 && areaCanvasSize.height > 0;
  // An Area of the plan is read as a story (AreaStory): its steps as a list and one step large, in place of the rows
  const story = useMemo(
    () => (activeArea && isStoryArea(activeArea) ? areaStory(activeArea, { changes: planView?.changes, news: boardNewsView }) : null),
    [activeArea, planView?.changes, boardNewsView],
  );
  const storyHasSteps = story?.entries.some((entry) => entry.kind === 'step');
  // An answer from explain/ is read as a page too (AnswerDocument), not as rows of cards on the canvas
  const answerDoc = activeArea?.data.kind === 'questions' && activeArea.answer ? activeArea.answer : null;
  // The arrival choice is made once per opening. A live refresh can update that entry or remove it, but cannot choose another for it.
  const [storyChoice, setStoryChoice] = useState<{ areaId: string; requested: string | null; entry: string | null } | null>(null);
  const sameStory = storyChoice !== null && storyChoice.areaId === activeArea?.id;
  const previous = sameStory && storyChoice.requested === openRow ? storyChoice.entry : null;
  const storyEntry = story ? keptEntry(story, openRow, previous) : null;
  if (story && activeArea) {
    if (!sameStory || storyChoice.requested !== openRow || storyChoice.entry !== storyEntry) {
      setStoryChoice({ areaId: activeArea.id, requested: openRow, entry: storyEntry });
    }
  } else if (storyChoice) setStoryChoice(null);
  const storyRef = useRef(story);
  useLayoutEffect(() => { storyRef.current = story; }, [story]);
  const areaDrawn = useMemo(() => {
    if (!activeArea || !areaReady || isStoryArea(activeArea)) return { nodes: [] as BoardNode[], open: null };
    const { nodes, open } = areaLayout(activeArea, { news: boardNewsView, size: areaCanvasSize, openRow, page: openPage, ...(looseTab ? { tab: looseTab } : {}) });
    return { nodes: nodes.map((node) => (node.width !== undefined && node.height !== undefined ? { ...node, measured: { width: node.width, height: node.height } } : node) as BoardNode[][number]), open };
  }, [activeArea, areaReady, boardNewsView, areaCanvasSize, openRow, openPage, looseTab]);
  const areaNodes = areaDrawn.nodes;
  const areaOpen = areaDrawn.open;
  const rowIds = useMemo(() => (story ? story.entries.map((entry) => entry.id) : activeArea && areaReady ? areaRowIds(activeArea, { news: boardNewsView, size: areaCanvasSize }) : []), [story, activeArea, areaReady, boardNewsView, areaCanvasSize]);
  /** Whether a node is drawn now: on the canvas, or in the step the story shows. */
  const storyShown = useMemo(() => (story ? storyDrawn(story, storyEntry, activeArea?.id) : null), [story, storyEntry, activeArea?.id]);
  const isDrawn = useCallback((id: string) => (storyShown ? storyShown.has(id) : areaNodes.some((areaNode) => areaNode.id === id)), [storyShown, areaNodes]);
  /** Where a node is in an Area: the row and page that draw it, or in a story the entry that holds it. */
  const placeOf = useCallback((area: AreaModel, nodeId: string, size: { width: number; height: number }) => {
    if (!isStoryArea(area)) return areaPlace(area, { news: boardNewsView, size }, nodeId);
    const told = area.id === activeArea?.id && storyRef.current ? storyRef.current : areaStory(area, { changes: planView?.changes, news: boardNewsView });
    const entry = storyPlace(told, nodeId, area.id);
    return entry ? { row: entry, page: 0 } : null;
  }, [boardNewsView, activeArea?.id, planView?.changes]);

  // A row that is no longer there (a live change took its things away), or a page past the end, is let go at once, so Escape works on the first press
  useEffect(() => {
    if (!openState || openState.areaId !== steppedAreaId || !areaReady || !activeArea) return;
    if (!rowIds.includes(openState.rowId)) {
      // Keep the story's replacement when releasing a request whose entry has disappeared.
      if (story) setStoryChoice({ areaId: activeArea.id, requested: null, entry: storyEntry });
      setOpenState(null);
    } else if (areaOpen && areaOpen.page !== openState.page) setOpenState({ ...openState, page: areaOpen.page });
  }, [openState, steppedAreaId, areaReady, activeArea, rowIds, areaOpen, story, storyEntry]);

  const areaEdges = useMemo(() => oneLinePerPair(boardEdges(areaNodes, board?.links ?? [])), [areaNodes, board]);
  // Inside an Area a line is drawn only for a card the pointer is on or the keyboard is in (`data-lit`, see features/board/board.css). This sets the attribute on the
  // lines in the DOM and keeps no state: a render on every hover or focus would move things under a press in progress.
  const litNodes = useRef<{ pointed: string | null; focused: string | null }>({ pointed: null, focused: null });
  const lightAreaEdges = useCallback((change: Partial<{ pointed: string | null; focused: string | null }>) => {
    litNodes.current = { ...litNodes.current, ...change };
    const { pointed, focused } = litNodes.current;
    for (const el of Array.from(areaCanvasContainer?.querySelectorAll<SVGElement>('.react-flow__edge') ?? [])) {
      const id = el.getAttribute('data-id') || el.id?.replace(/^react-flow__edge-/, '');
      const edge = areaEdges.find((entry) => entry.id === id);
      const lit = Boolean(edge) && [pointed, focused].some((node) => node !== null && (edge!.source === node || edge!.target === node));
      el.toggleAttribute('data-lit', lit);
    }
  }, [areaCanvasContainer, areaEdges]);
  // The lines are drawn again when the rows change: what was lit is lit again
  useLayoutEffect(() => { lightAreaEdges({}); }, [lightAreaEdges, areaNodes]);

  // A press anywhere ends the looking after the keyboard: whoever pressed has put it where they want it, and putting it back on the opener
  // in the middle of a drag over a card's text (the focus moves, and the selection stops) is the one thing to avoid.
  useEffect(() => {
    const leave = () => {
      openerRetry.current = null;
      focusTarget.current = null;
      boardBackFocusRef.current = null;
    };
    document.addEventListener('pointerdown', leave, true);
    return () => document.removeEventListener('pointerdown', leave, true);
  }, []);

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
  }, [active, reader, goBackOnBoard]);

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

  const activeAreaId = activeArea?.id;

  // The card that a jump or the reader went to is lit for a moment
  const setHighlightedNode = useCardHighlight(areaCanvasContainer, areaNodes, storyEntry);

  // Whenever the reader shows or navigates to a card or picture, ensure its containing row on the canvas
  // is unfolded at the right page so all items/pictures in that row are visible, and highlight the card.
  useEffect(() => {
    if (!reader || !activeReaderCardId || !activeArea || !areaReady) return;

    setHighlightedNode({ id: activeReaderCardId, request: ++jumpSeq.current });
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
  }, [reader, activeReaderCardId, activeArea, areaReady, areaCanvasSize, chooseTab, placeOf, areaCanvasContainer, setHighlightedNode]);

  useThreadMarks({
    threadSelectedId, stepped, board, reader, activeReaderCardId,
    areaCanvasContainer, areaNodes, areaEdges, stageContainer, overviewNodes, overviewLines,
  });

  // Executing pendingJump: a card in a folded row, behind "+N more" or on another page is drawn when its row is open at its page
  useEffect(() => {
    if (
      !pendingJump ||
      stepped?.phase !== 'open' ||
      activeAreaId !== pendingJump.areaId ||
      !areaReady ||
      (!areaInstance && !story && !answerDoc)
    ) {
      return;
    }

    const matchesTarget = (id: string | undefined, targetId: string) => {
      if (!id) return false;
      if (id === targetId) return true;
      if (id.includes(':step:') && targetId.includes(':step:')) {
        return id.split(':step:')[1] === targetId.split(':step:')[1];
      }
      return false;
    };

    // A question seen in a peek still needs to be kept before its index jump lands.
    const keepQuestion = story && pendingJump.nodeId.startsWith('decision:') && pendingJump.nodeId !== openRef.current.rowId;
    const nodeEl = keepQuestion ? undefined : areaCanvasContainer?.querySelector<HTMLElement>(nodeById(pendingJump.nodeId)) ?? Array.from(
      areaCanvasContainer?.querySelectorAll<HTMLElement>(BOARD_NODE) ?? [],
    ).find((el) => matchesTarget(el.dataset.id, pendingJump.nodeId));

    if (!nodeEl) {
      // The cards of an Area that was just chosen are drawn a frame or two later (and the old Area's are on the screen until then):
      // look again each frame for a while, and give up at once on a card that this Area does not have
      // A story draws what it keeps only when it shows its step (on a narrow Board it may show its list): the entry is kept, and shown
      const drawn = storyShown ? false : areaNodes.some((areaNode) => matchesTarget(areaNode.id, pendingJump.nodeId));
      const place = drawn || !activeArea ? null : placeOf(activeArea, pendingJump.nodeId, areaCanvasSize);
      if (!drawn && (!place || jumpFrames.current >= JUMP_FRAMES)) {
        clearJump();
        backButtonRef.current?.focus({ preventScroll: true });
        return;
      }
      if (place && 'tab' in place && place.tab) chooseTab(pendingJump.areaId, place.tab);
      if (place && (place.row !== openRef.current.rowId || (place.row !== null && place.page !== openRef.current.page))) {
        openRef.current = { rowId: place.row, page: place.page };
        setOpenState(place.row ? { areaId: pendingJump.areaId, rowId: place.row, page: place.page } : null);
      }
      if (jumpFrames.current >= JUMP_FRAMES) {
        clearJump();
        backButtonRef.current?.focus({ preventScroll: true });
        return;
      }
      const frame = requestAnimationFrame(() => {
        jumpFrames.current += 1;
        setJumpTick((tick) => tick + 1);
      });
      return () => cancelAnimationFrame(frame);
    }

    const jump = pendingJump;
    clearJump();

    const actualId = nodeEl.dataset.id ?? jump.nodeId;
    // Trigger node highlight
    setHighlightedNode({ id: actualId, request: jump.request });

    // Select thread (the add of a note only lights the note: a selected thread dims everything else). A story draws no threads, so a
    // jump into one only lights the card: else the first Escape would be spent clearing a thread nobody can see (AS1 fix 1, B2)
    setThreadSelectedId(jump.lightOnly || story || answerDoc ? null : actualId);

    // A story is a page that scrolls (a canvas never does): the card is brought into view first
    if (story || answerDoc) nodeEl.scrollIntoView({ block: 'nearest' });
    // The cards are not stops of their own (nothing is moved here), so the keyboard goes to the card's first control, or to the card itself
    const inner = firstControl(nodeEl);
    if (!inner && nodeEl.tabIndex < 0) nodeEl.tabIndex = -1;
    const cardFocusEl = nodeEl.tabIndex >= 0 ? nodeEl : (inner ?? nodeEl);

    if (jump.readerTarget) {
      const openerEl = firstControl(nodeEl, 'button') ?? cardFocusEl;
      openInReader(jump.readerTarget, openerEl);
    } else {
      focusingRef.current = true;
      cardFocusEl.focus({ preventScroll: true });
      focusingRef.current = false;
    }
  }, [
    pendingJump,
    stepped?.phase,
    activeAreaId,
    activeArea,
    areaReady,
    areaInstance,
    areaCanvasSize,
    areaCanvasContainer,
    areaNodes,
    jumpTick,
    openInReader,
    clearJump,
    story,
    answerDoc,
    storyShown,
    placeOf,
    setHighlightedNode,
  ]);

  // Narrow sidebar Escape handling
  useEffect(() => {
    if (!navDock.overlays || !narrowNavOpen || !active) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (isCodeWindowOpen()) return;
      if (document.querySelector('[role="dialog"]')) return;
      const target = event.target;
      const inside = target instanceof Node && Boolean(root.current?.contains(target));
      if (!inside && target !== document.body && target !== document.documentElement) return;
      event.preventDefault();
      closeNarrowNav();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [navDock.overlays, narrowNavOpen, active, closeNarrowNav]);

  useReaderDismissal({
    root, active, reader, layout, stepped, areaCovers: areaDock.covers, stageCovers: stageDock.covers, activeReaderCardId, openerRef,
    drawerOpen: navDock.overlays && narrowNavOpen, skipFocusReturnRef, closeReader, goBack,
  });

  // Install the Area handler in the same commit that removes the reader.
  // A second Escape can arrive before passive effects run.
  useLayoutEffect(() => {
    if (!stepped || stepped.phase !== 'open' || reader || !active) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (isCodeWindowOpen()) return;
      if (document.querySelector('[role="dialog"]')) return;
      if (navDock.overlays && narrowNavOpen) return;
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
      if (escapeBackFrom.current === stepped.areaId && backBoardTarget(boardTrailRef.current)) {
        goBackOnBoard();
        return;
      }
      backToNews(stepped.areaId);
      stepOut();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [stepped, reader, active, stepOut, goBackOnBoard, navDock.overlays, narrowNavOpen, keepFocusOn, threadSelectedId, areaCanvasContainer, rememberArea, backToNews]);

  // The way back by Escape belongs to the Area it was opened for
  useEffect(() => {
    if (escapeBackFrom.current && stepped?.areaId !== escapeBackFrom.current) escapeBackFrom.current = null;
  }, [stepped]);

  /** "About: <Area>" in an answer's header: steps into that Area; the trail brings Escape and Back to this button. */
  const goAbout = useCallback((from: HTMLElement) => {
    const about = areas.find((a) => a.id === activeArea?.data.about?.id);
    if (!about) return;
    recordBoardJump(from);
    stepInto(about.id, from);
    escapeBackFrom.current = about.id;
  }, [areas, activeArea, recordBoardJump, stepInto]);

  // Level 0 Escape clears thread selection
  useEffect(() => {
    if (stepped || !threadSelectedId || reader || !active) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (isCodeWindowOpen()) return;
      if (document.querySelector('[role="dialog"]')) return;
      if (navDock.overlays && narrowNavOpen) return;
      const target = event.target;
      const inside = target instanceof Node && Boolean(root.current?.contains(target));
      if (!inside && target !== document.body && target !== document.documentElement) return;
      event.preventDefault();
      setThreadSelectedId(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [stepped, threadSelectedId, reader, active, navDock.overlays, narrowNavOpen]);

  const planChanges = usePlanChanges(workspaceId, planView, focus);

  const { noteActions, openCreateNoteDialog, noteDialogs } = useBoardNotes({ workspaceId, board, areas, openArea: stepped ? activeArea : undefined, jumpToItem });

  const openArtifacts = useCallback(() => navigateTo(
    `/workspaces/${encodeURIComponent(workspaceId)}/documents`, { state: { artifactsList: true } },
  ), [navigateTo, workspaceId]);

  // Actions for Plane 0 & Plane 1
  const overviewActions = useMemo<BoardActions>(() => ({
    workspaceId,
    workspacePath,
    readOnly,
    openArea: stepInto,
    openArtifacts,
    openStep: (areaId: string, stepKey: string, buttonEl?: HTMLElement | null) => {
      recordBoardJump(buttonEl ?? (document.activeElement as HTMLElement), areaId);
      jumpToItem({ areaId, nodeId: `row:step:${stepKey}` }, false, true);
    },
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
        escapeBackFrom.current = answerId;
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
  }), [workspaceId, workspacePath, readOnly, stepInto, openArtifacts, jumpToItem, clearJump, openInReader, chooseTab, setOpenState, stageContainer, planChanges, setThreadSelectedId, noteActions, askInCLI, areas, stageSize, recordBoardJump, placeOf]);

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
  const paneCorner = (
    <div className="absolute right-2 top-1.5 z-10 flex items-center gap-1.5">
      {!readOnly && <ReviewButton files={changes.files} onPress={(opener) => openCodeWindow(workspaceId, { opener })} />}
      {noteButton}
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
          fileReturn={fileReturn}
          onOpenFile={(file, button) => {
            fileReturnPending.current = { kind: !file.document ? 'code' : 'reader', seen: false };
            if (navDock.overlays) setNarrowNavOpen(false);
            if (file.repo && !file.document) openCodeWindow(workspaceId, { opener: button, area: stepped ? activeArea?.data.title : undefined, file: { repoName: file.repo.name, repoPath: file.repo.path, file: file.path } });
            else if (!file.document) openCodeWindow(workspaceId, { opener: button, area: stepped ? activeArea?.data.title : undefined, workspaceFile: { workspaceId, file: file.path } });
            else show({ path: file.path, title: isPicturePath(file.path) ? pictureName(file.path) : fileTitle(file.path), repo: file.repo }, button);
          }}
          dock={navDock}
          open={navOpen}
          onToggleOpen={onToggleNavOpen}
          narrowOpen={narrowNavOpen}
          onOpenNarrow={openNarrowNav}
          onCloseNarrow={closeNarrowNav}
          mode={navMode}
          onModeChange={onNavModeChange}
          query={navQuery}
          onQueryChange={setNavQuery}
          sections={navSections}
          waitingCount={navWaitingCount}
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
          focusSearch={searchRequest}
        />}
        <div
          className="relative flex min-h-0 min-w-0 flex-1"
          inert={navDock.overlays && narrowNavOpen ? true : undefined}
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
                  onOpenSource={(doc, from) => openInReader(specTarget(doc), from)}
                />
              )}
              <div className="relative min-h-0 flex-1">
              <div
                ref={setStageContainer}
                className="absolute inset-0"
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
                {areas.length > 0 && totalArchived > 0 && (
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
                {areas.length > 0 ? <BoardActionsContext value={overviewActions}>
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
      <BoardNotices parts={parts} hasAreas={areas.length > 0} besideIcons={Boolean(panelActions)} />
      {active && planView?.store === 'database' && <PlanDraftNotice key={workspaceId} workspace={workspaceId} connected={draftsConnected} readOnly={readOnly} />}
      {(areas.length > 0 || !areasLoading) && (
        <BoardNowLine
          workspaceId={workspaceId}
          active={active}
          parts={nowParts}
          news={newsView}
          newsLines={newsLines}
          readOnly={readOnly}
          gotIt={{ pending: markSeen.isPending, error: markSeen.error instanceof Error ? markSeen.error.message : undefined, onGotIt: () => { if (newsView) markSeen.mutate(newsView); } }}
          back={!stepped && boardBackTarget && boardBackTarget.level !== 'overview' ? { label: boardBackLabel!, onBack: goBackOnBoard } : undefined}
          onNow={goToNow}
          onQuestion={goToQuestion}
          onNewsLine={goToNews}
          returnNewsLine={returnNewsLine}
          onSearch={openSearch}
          areaForFinished={(item) => finishedAreaOf(areas, item)}
          onFinishedJump={(areaId) => {
            recordBoardJump(root.current?.querySelector<HTMLElement>('[data-testid="board-history-button"]'));
            jumpToArea(areaId);
          }}
        />
      )}
      {body}
      {noteDialogs}
    </div>
  );
}
