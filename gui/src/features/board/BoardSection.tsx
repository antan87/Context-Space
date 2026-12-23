import { lineNoteViewer } from '../changes/codeLineNotes.js';
import { ApiError, apiFetch } from '../../lib/api/client.js';
import type { ReferenceTarget } from '../workspace-shell/openRequests.js';
import { describeOpener, type OpenerTarget } from '../workspace-shell/openRequests.js';
import type { LineRange } from './lineNotes.js';
import type { AskLine } from './askText.js';
import { useOpenFileReference } from '../workspace-shell/useOpenFileReference.js';
import { parseWorkspacePath } from '../chat/chatRoute.js';
import { boardPlaceOf, boardPlacePath } from '../workspace-shell/workspacePlaces.js';
import type { RememberBoardPlace } from '../workspace-shell/useWorkspacePlaces.js';
import '@xyflow/react/dist/style.css';

import { useCallback, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router-dom';
import { Background, BackgroundVariant, ConnectionMode, MarkerType, ReactFlow, type DefaultEdgeOptions, type NodeTypes, type ReactFlowInstance } from '@xyflow/react';
import { Archive, ChevronLeft, Code2, Kanban, ListPlus, Plus, RefreshCw, StickyNote } from 'lucide-react';

import { Badge, Button, Empty, EmptyDescription, EmptyHeader, EmptyMedia, IconButton, Input, Spinner } from '../../design/index.js';
import { useWorkGuidance } from '../progress/progressRequests.js';
import { cn } from '../../lib/utils.js';
import { usePageVisible } from '../../lib/usePageVisible.js';
import { useClockTick } from '../../lib/useClockTick.js';
import { useAnswerDecision, useChangePlanFile, usePlanFile, usePlanReadFailed, useRunCheckpointCheck, useSetPlanNow, useTickPlanStep, type AnswerOptions } from '../plan/planFile.js';
import { checkpointErrorText } from '../plan/planLabels.js';
import { focusOf, focusSignature, stableNow, workableKeys } from '../plan/focus.js';
import { boardNews, useIncomingCommits, useMarkNewsSeen, useRecentCommits, useWhatsNew } from '../plan/whatsNew.js';
import { isTypingTarget } from '../../app/typingTarget.js';
import { useFeedConnected } from '../progress/useScreenFeed.js';
import { BOARD_OVERVIEW_REQUEST_MS, boardOverviewRequests, boardStepRequests, codeRequests, documentRequests, invalidateReferenceIntent, openCodeWindow, referenceIntentIsCurrent, useBoardOverviewRequest, useBoardStepRequest, useCodeWindowOpen, useDocumentRequest } from '../workspace-shell/openRequests.js';
import { filesChangedText } from '../changes/changeSummary.js';
import { useRepoChanges } from '../changes/useRepoChanges.js';
import { BoardActionsContext, BoardReadingContext, firstControl, knowledgeTarget, type BoardActions, type ReaderTarget } from './boardActions.js';
import { parseKnowledge } from '../knowledge/knowledgeEntries.js';
import { knowledgeFileKey, useKnowledge } from '../knowledge/useKnowledge.js';
import {
  isStepless,
  buildBoardAreas,
  overviewEdges,
  OVERVIEW_INSET,
  compactFocusCard,
  overviewPlan,
  resolveCountTarget,
  stepsText,
  waitingText,
  type AreaCountKind,
  type BoardArea as AreaModel,
  type OverviewNode,
} from './boardAreas.js';
import { areaLayout, areaPlace, areaRows, areaRowIds, areaView, READABLE_ZOOM, type LooseTab } from './boardRows.js';
import { addNoteChange, boardKey, deleteNoteChange, isBoardAreaId, updateNoteChange, useBoard, useChangeBoard, useWorkspaceFiles, workspaceFilesKey } from './boardData.js';
import { isNoteConflict } from './noteConflict.js';
import { questionsKey, useQuestions } from './questionsData.js';
import { diagramFixRequest, isAnswerCardId, isQuestionAreaId, refreshRequest } from './questionsArea.js';
import { artifactTitle } from '../documents/artifactFiles.js';
import { cleanDocumentCatalog, documentCatalogKey } from '../documents/documentsCatalog.js';
import { recentRepositoryDocuments } from '../documents/repositoryDocuments.js';
import { FILES_AREA_ID, formatWorkspaceFileCounts } from './workspaceFilesArea.js';
import { NoteDialog, type NoteDialogProps } from './NoteDialog.js';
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
import { BoardArea, BoardAreaFold, BoardAreaMini, BoardAreaRow, BoardCheckpoint, BoardCommit, BoardDocument, BoardAnswerCard, BoardFile, BoardFoldRow, BoardLane, BoardMoreTile, BoardNote, BoardPager, BoardPlaceholder, BoardRowHead, BoardUncommitted, hasDragSelection } from './BoardNodes.js';
import { REVEAL_MARGIN, revealViewport } from './boardReveal.js';
import { BoardReader } from './BoardReader.js';
import { commitOpenFor } from './commitSequence.js';
import { CommitNotesContext, commitNotesOf, requestNotesView } from './commitNotes.js';
import { collectAreaReaderTargets, findReaderTargetIndex, isSameReaderTarget, pictureFallback, useReaderLayout, type ReaderLayout } from './boardReaderLayout.js';
import { BoardSidebar } from './BoardSidebar.js';
import { AreaStoryPanel } from './AreaStoryPanel.js';
import { AnswerDocument } from './AnswerDocument.js';
import { areaStory, isStoryArea, keptEntry, storyDrawn, storyPlace } from './areaStory.js';
import { PlanDraftNotice } from './PlanDraftNotice.js';
import { BoardNowLine } from './BoardNowLine.js';
import { finishedAreaOf } from './boardHistory.js';
import { AssignmentCard } from './AssignmentCard.js';
import { assignmentCardView, hasAssignmentContent, specTarget } from './assignmentCardView.js';
import { firstWaiting, newsLines as buildNewsLines, nowLineParts, nowLineTarget, type NewsLine } from './nowLine.js';
import { findThreadChain } from './boardThread.js';
import { isCodeWindowOpen } from '../workspace-shell/codeWindowOpen.js';
import { escapeReachesNavigation, navigationAction } from '../workspace-shell/navigationContract.js';
import { backLabel, backTarget, backTrail, pushTrail, startTrail, type ReaderTrail } from './boardReaderTrail.js';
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

const OVERVIEW_NODE_TYPES: NodeTypes = { area: BoardArea, areaRow: BoardAreaRow, areaMini: BoardAreaMini, areaFold: BoardAreaFold, checkpoint: BoardCheckpoint };
const AREA_NODE_TYPES: NodeTypes = {
  lane: BoardLane,
  checkpoint: BoardCheckpoint,
  document: BoardDocument,
  commit: BoardCommit,
  placeholder: BoardPlaceholder,
  uncommitted: BoardUncommitted,
  note: BoardNote,
  file: BoardFile,
  answer: BoardAnswerCard,
  step: BoardRowHead,
  fold: BoardFoldRow,
  more: BoardMoreTile,
  pager: BoardPager,
};

const PAN_STEP = 96;
/** A node of the Board: one on a canvas, or a card on the page of an Area's story (`AreaStory`), which carries the same id. */
const BOARD_NODE = '.react-flow__node, [data-board-node]';
const nodeById = (id: string) => {
  const quoted = id.replace(/["\\]/g, '\\$&');
  return `.react-flow__node[data-id="${quoted}"], [data-board-node][data-id="${quoted}"], [data-board-node][data-story-aliases~="${encodeURIComponent(id)}"]`;
};
/** How many frames a jump from the Board index waits for the card to be drawn in its Area, before it gives up. */
const JUMP_FRAMES = 30;
/** How long a move of the view takes, in ms: none for those who ask for less motion. */
const moveMs = (ms: number) => (window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : ms);
/** Lines point from the thing that was linked to the thing it was linked to. */
const EDGE_OPTIONS: DefaultEdgeOptions = { markerEnd: { type: MarkerType.ArrowClosed, color: 'var(--muted-foreground)', width: 14, height: 14 } };

type BoardFlowInstance = ReactFlowInstance<OverviewNode> | ReactFlowInstance<BoardNode>;

/**
 * Arrow keys pan and zero puts the board back where it fits: the canvas is a keyboard stop of its own. Nothing zooms.
 */
function navigate(flow: BoardFlowInstance | null, event: KeyboardEvent<HTMLDivElement>, onMoved: () => void, onFit: () => void) {
  const onNode = event.target instanceof HTMLElement && event.target.classList.contains('react-flow__node');
  if (!flow || (event.target !== event.currentTarget && !onNode) || event.altKey || event.ctrlKey || event.metaKey) return;
  const { x, y, zoom } = flow.getViewport();
  const pan = (dx: number, dy: number) => void flow.setViewport({ x: x + dx, y: y + dy, zoom }, { duration: moveMs(120) });
  switch (event.key) {
    case 'ArrowLeft': pan(PAN_STEP, 0); break;
    case 'ArrowRight': pan(-PAN_STEP, 0); break;
    case 'ArrowUp': pan(0, PAN_STEP); break;
    case 'ArrowDown': pan(0, -PAN_STEP); break;
    case '0': onFit(); event.preventDefault(); return;
    default: return;
  }
  onMoved();
  event.preventDefault();
}

/**
 * Whether a press went to the canvas itself.
 */
function isViewGesture(container: HTMLElement | null, target: EventTarget): boolean {
  if (!(target instanceof Element) || !container?.contains(target)) return false;
  if (target.closest('.react-flow__node button, .react-flow__node a, .react-flow__node [role="button"]')) return false;
  return Boolean(target.closest('.react-flow__pane'));
}

/**
 * A node that gets the keyboard's focus while out of view is brought into view.
 */
function showFocused(flow: BoardFlowInstance | null, event: FocusEvent<HTMLDivElement>, size: { width: number; height: number }, onMoved: () => void) {
  const target = event.target as HTMLElement;
  const id = target.closest<HTMLElement>('.react-flow__node')?.dataset.id;
  const node = id ? flow?.getInternalNode(id) : undefined;
  if (!flow || !node) return;
  const { x, y, zoom } = flow.getViewport();
  const { x: left, y: top } = node.internals.positionAbsolute;
  const width = node.measured.width ?? node.width ?? 0;
  const height = node.measured.height ?? node.height ?? 0;
  const next = revealViewport({ x, y, zoom }, { x: left, y: top, width, height }, size, REVEAL_MARGIN, OVERVIEW_INSET.top);
  if (!next) return;
  onMoved();
  void flow.setViewport(next, { duration: moveMs(200) });
}

/** Brings an overview node whole into view, moving the least needed, and not at all when it already is. */
function revealOverviewNode(flow: ReactFlowInstance<OverviewNode> | null, node: { position: { x: number; y: number }; width?: number | null; height?: number | null }, size: { width: number; height: number }, onMoved: () => void, from?: { x: number; y: number; zoom: number }) {
  if (!flow) return;
  const next = revealViewport(from ?? flow.getViewport(), { x: node.position.x, y: node.position.y, width: node.width ?? 260, height: node.height ?? 160 }, size, REVEAL_MARGIN, OVERVIEW_INSET.top);
  if (!next) return;
  // The view is the person's now (as after a pan): a layout that changes later does not take it back
  onMoved();
  void flow.setViewport(next, { duration: moveMs(300) });
}

/** One part of the data that could not be read; the rest of the board still shows. */
function SourceProblem({ what, error, onRetry }: { what: string; error: unknown; onRetry: () => void }) {
  return <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-1.5 text-xs text-destructive-foreground">
    <span className="min-w-0 flex-1 break-words">{what} could not be read: {error instanceof Error ? error.message : 'unknown error'}</span>
    <Button size="xs" variant="outline" onClick={onRetry}><RefreshCw />Retry</Button>
  </div>;
}

type SteppedState = { areaId: string; origin: string; phase: 'open' | 'closing' } | null;

/**
 * Unscaled width and height of an element, unaffected by CSS scale transforms on ancestor planes.
 */
function useLayoutElementSize(element: HTMLElement | null): { width: number; height: number } {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    if (!element) {
      setSize((current) => (current.width === 0 && current.height === 0 ? current : { width: 0, height: 0 }));
      return;
    }
    const update = () => {
      const width = element.offsetWidth;
      const height = element.offsetHeight;
      setSize((current) => (current.width === width && current.height === height ? current : { width, height }));
    };
    update();
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const width = Math.round(entry.borderBoxSize?.[0]?.inlineSize ?? (entry.target as HTMLElement).offsetWidth);
        const height = Math.round(entry.borderBoxSize?.[0]?.blockSize ?? (entry.target as HTMLElement).offsetHeight);
        setSize((current) => (current.width === width && current.height === height ? current : { width, height }));
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return size;
}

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
/** What a node stands for that is not drawn (the other tab, behind "+N more", on another page, in a folded row). */
const nodeHolds = (node: BoardNode): string[] | undefined =>
  node.type === 'fold' || node.type === 'more' || node.type === 'pager' || node.type === 'step' ? node.data.holds : node.type === 'lane' ? node.data.group?.holds : undefined;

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
  const plan = usePlanFile(workspaceId);
  const guidance = useWorkGuidance(workspaceId);
  const news = useWhatsNew(workspaceId);
  // The board draws the recent commits; the news only says which are new, so Got it never takes work off it
  const recent = useRecentCommits(workspaceId);

  const visible = usePageVisible();
  const listening = active && visible;
  useIncomingCommits(workspaceId, { enabled: listening });
  const connected = useFeedConnected(workspaceId, listening);
  const boardQuery = useBoard(workspaceId, { poll: listening && !connected });
  const queryClient = useQueryClient();
  const workspaceFilesQuery = useWorkspaceFiles(workspaceId, { active: listening });
  const repositoryArtifacts = useQuery({
    ...recentRepositoryDocuments(workspaceId, listening),
    refetchOnWindowFocus: false, // useWorkspaceFiles refreshes this listing on native window focus.
  });
  const artifacts = useQuery({
    queryKey: documentCatalogKey(workspaceId),
    queryFn: async ({ signal }) => cleanDocumentCatalog(await apiFetch<unknown>(
      `/api/workspace/${encodeURIComponent(workspaceId)}/documents/catalog`, { signal },
    )),
    enabled: listening,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const artifactCatalog = useMemo(() => artifacts.data?.items.map(item => ({
    ...item, title: artifactTitle(item.path, item.title, [workspaceId, workspaceName]),
  })), [artifacts.data, workspaceId, workspaceName]);
  const questionsQuery = useQuestions(workspaceId, { active: listening });
  const root = useRef<HTMLDivElement>(null);

  const planView = plan.data;
  // The focus and the "5 min ago" are worked out from this, so an idle board lets a claim run out
  const clock = useClockTick();
  // The Areas are built for a time that moves only when the focus does, so a tick leaves them (and the dialogs drawn from them) as they are
  const focusNow = useMemo(() => focusSignature(focusOf(planView, undefined, clock)), [planView, clock]);
  const [built, setBuilt] = useState(() => stableNow(undefined, focusNow, clock));
  if (built.signature !== focusNow) setBuilt(stableNow(built, focusNow, clock));
  const documents = guidance.data?.documents;
  const newsView = news.data;
  const docsNewsSig = newsView
    ? `${newsView.documents.more}:${newsView.documents.items.map((item) => `${item.name}:${item.change}`).join(',')}:${newsView.answers?.more ?? 0}:${newsView.answers?.items.map((item) => `${item.path}:${item.change}:${item.at}`).join(',') ?? ''}`
    : '';
  const prevDocsNewsRef = useRef<{ workspaceId: string; sig: string | null }>({ workspaceId, sig: null });
  useEffect(() => {
    if (!newsView) return;
    const prev = prevDocsNewsRef.current;
    if (prev.workspaceId !== workspaceId || prev.sig === null) {
      prevDocsNewsRef.current = { workspaceId, sig: docsNewsSig };
      return;
    }
    if (docsNewsSig !== prev.sig) {
      prevDocsNewsRef.current = { workspaceId, sig: docsNewsSig };
      if (newsView.documents.items.length > 0 || newsView.documents.more > 0 || (newsView.answers?.items.length ?? 0) > 0 || (newsView.answers?.more ?? 0) > 0) {
        void queryClient.invalidateQueries({ queryKey: workspaceFilesKey(workspaceId) });
        void queryClient.invalidateQueries({ queryKey: questionsKey(workspaceId) });
      }
    }
  }, [workspaceId, newsView, docsNewsSig, queryClient]);
  const boardNewsView = useMemo(() => boardNews(newsView, recent.data), [newsView, recent.data]);
  // Knowledge: the index says how many entries there are and which are new, and a search or a news line reaches one. The text is
  // read again when the news says something was added, and the reader that shows it keeps its place.
  const knowledgeQuery = useKnowledge(workspaceId, { enabled: active });
  const knowledgeText = knowledgeQuery.data;
  const knowledgeEntries = useMemo(() => (knowledgeText === undefined ? null : parseKnowledge(knowledgeText).entries), [knowledgeText]);
  const knowledgeNews = newsView && !newsView.empty ? newsView.knowledge.items.length + newsView.knowledge.more : 0;
  const knowledgeNewsSig = newsView ? newsView.knowledge.items.map((item) => item.id).join(',') + `:${newsView.knowledge.more}` : '';
  const prevKnowledgeSig = useRef<{ workspaceId: string; sig: string | null }>({ workspaceId, sig: null });
  useEffect(() => {
    if (!newsView) return;
    const prev = prevKnowledgeSig.current;
    prevKnowledgeSig.current = { workspaceId, sig: knowledgeNewsSig };
    if (prev.workspaceId === workspaceId && prev.sig !== null && prev.sig !== knowledgeNewsSig) void queryClient.invalidateQueries({ queryKey: knowledgeFileKey(workspaceId) });
  }, [workspaceId, newsView, knowledgeNewsSig, queryClient]);
  const board = boardQuery.data;
  const commitNotes = useMemo(() => commitNotesOf(board?.cards), [board?.cards]);
  const workspaceFiles = workspaceFilesQuery.data?.files;
  const questions = questionsQuery.data;
  const [showArchived, setShowArchived] = useState(false);

  // Source loading & error indicators
  const parts = [
    { what: 'The plan', query: plan },
    { what: 'The documents', query: guidance },
    { what: 'The commits', query: news },
    { what: 'The notes and files', query: boardQuery },
  ].map(({ what, query }) => ({ what, query, loading: !query.data && !query.isError, failed: !query.data && query.isError }));
  const loading = parts.some((part) => part.loading);
  const problems = parts.filter((part) => part.failed);

  // Logical Areas
  // The work not committed yet: the Code button counts it and the current Area draws one card for each repository that has some.
  // While the Code window is open that section polls the same listing, so this one rests.
  const codeOpen = useCodeWindowOpen(workspaceId);
  const { summary: changes } = useRepoChanges(workspaceId, { enabled: listening && !readOnly, paused: codeOpen });
  const areas = useMemo(
    () => buildBoardAreas({ plan: planView, documents, news: boardNewsView, board, workspaceFiles, artifactCatalog, workspaceNames: [workspaceId, workspaceName], recentRepositoryArtifacts: repositoryArtifacts.data?.items, questions, showArchived, focusNow: built.at }).map((area) => (area.data.current && changes.repos.length > 0 ? { ...area, uncommitted: changes.repos } : area)),
    [planView, documents, boardNewsView, board, workspaceFiles, artifactCatalog, workspaceId, workspaceName, repositoryArtifacts.data?.items, questions, showArchived, changes.repos, built.at],
  );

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
  const overviewFlow = useRef<ReactFlowInstance<OverviewNode> | null>(null);
  const [overviewInstance, setOverviewInstance] = useState<ReactFlowInstance<OverviewNode> | null>(null);
  const overviewTaken = useRef(false);
  const returnedArea = useRef<string | null>(null);
  const overviewTakenBefore = useRef(false);
  const takeOverview = useCallback(() => { overviewTaken.current = true; }, []);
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
  // The plan, the documents and the notes make the Areas; the commits only add a line of counts to one, so the decision does not wait for them
  const areasLoading = [plan, guidance, boardQuery].some((query) => !query.data && !query.isError);
  useLayoutEffect(() => {
    if (!navUndecided || areasLoading || areas.length === 0 || boardRowSize.width === 0) return;
    setNavAuto(navStartsOpen(areas, boardRowSize));
  }, [navUndecided, areasLoading, areas, boardRowSize]);
  const stageWidth = boardRowSize.width - (navOpen ? SIDEBAR.width : SIDEBAR.railWidth);
  const stageDock = readerDock(stageWidth);
  // Reader and stepped state sit here: the focus card's form below depends on them
  const [reader, setReader] = useState<{
    target: ReaderTarget;
    request: number;
    trail: ReaderTrail;
    stepSequenceKey?: string;
    trailOpeners?: Array<OpenerTarget | null>;
    restoreOpener?: OpenerTarget | null;
  } | null>(null);
  const [layout, setLayout] = useReaderLayout();
  const [stepped, setStepped] = useState<SteppedState>(null);
  // The Areas folded into the overview's last row, shown (not saved)
  const [foldOpen, setFoldOpen] = useState(false);

  // The focus card is compact or not by the stage with no reader docked beside it, so a reader opening or closing never changes the card
  const readerBeside = !stepped && Boolean(reader) && layout === 'side' && !stageDock.covers && areas.length > 0;
  const compactHero = compactFocusCard(stageSize, readerBeside ? Math.max(stageSize.width, stageWidth) : undefined);
  const overview = useMemo(() => overviewPlan(areas, stageSize, { expanded: foldOpen, compact: compactHero }), [areas, stageSize, foldOpen, compactHero]);
  const toggleFold = useCallback(() => {
    // The rows are laid out again and the view follows them
    overviewTaken.current = false;
    returnedArea.current = null;
    setFoldOpen((open) => !open);
  }, []);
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
      overviewTaken.current = false;
      setFoldOpen(false);
    } else if (prevFoldKind.current === 'more' && foldKind === 'done' && foldOpen) {
      overviewTaken.current = false;
      setFoldOpen(false);
    }
    prevFoldKind.current = foldKind;
  }, [foldNode, foldKind, foldOpen]);

  const totalArchived = board?.cards.filter((card) => card.archived).length ?? 0;

  // Reader state
  const requests = useRef(0);
  const opener = useRef<HTMLElement | null>(null);
  /** Which node and control the opener was, to find it again when the rows were laid out again and its button was drawn anew. */
  const openerWas = useRef<{ node: string; label: string } | null>(null);
  const pressedLink = useRef<HTMLElement | null>(null);

  const show = useCallback((target: ReaderTarget, from: HTMLElement | null, preserveIntent = false) => {
    if (!preserveIntent) invalidateReferenceIntent();
    // A commit opens in the Code window (its Commits mode), with the commits of the row it was pressed in, in the order the row shows them.
    const commitOpen = commitOpenFor(areas, target);
    if (commitOpen) {
      openCodeWindow(workspaceId, { opener: from ?? pressedLink.current, commit: commitOpen, area: commitOpen.sequence?.label ?? activeAreaTitleRef.current, preserveIntent: true });
      return;
    }
    opener.current = from ?? pressedLink.current;
    const openerNode = opener.current?.closest(BOARD_NODE);
    const node = target.card && openerNode?.matches(nodeById(target.card)) ? target.card : openerNode?.getAttribute('data-id');
    const label = opener.current?.getAttribute('aria-label') ?? (opener.current instanceof HTMLAnchorElement ? opener.current.textContent?.trim() : null);
    openerWas.current = node && label ? { node, label } : null;
    requests.current += 1;
    const orderedAreas = stepped
      ? [...areas.filter((a) => a.id === stepped.areaId), ...areas.filter((a) => a.id !== stepped.areaId)]
      : areas;
    const allTargets = orderedAreas.flatMap((a) => collectAreaReaderTargets(a));
    const matching = allTargets.find((t) =>
      isSameReaderTarget(t, target)
      || (!target.card && !t.source && !target.source && !t.repo && !target.repo && !t.commit && !target.commit && !isAnswerCardId(t.card) && t.path === target.path),
    );
    const unmatchedPicture = !matching && !target.source && !target.commit && !target.knowledge && isPicturePath(target.path);
    const fallback = unmatchedPicture ? pictureFallback(target.path, target.repo) : null;
    const resolved: ReaderTarget = matching
      ? {
          ...matching,
          ...target,
          ...(matching.title && isPicturePath(matching.path) && !from?.closest('[data-board-artifacts]') ? { title: matching.title } : {}),
          ...(matching.card ? { card: matching.card } : {}),
          stepKey: matching.stepKey,
          ...(matching.text ? { text: matching.text } : {}),
          ...(matching.byline ? { byline: matching.byline } : {}),
        }
      : fallback
        ? {
            ...target,
            stepKey: undefined,
            ...(!target.title || target.title === fileTitle(target.path) || target.title === fallback.title ? { title: fallback.title } : {}),
            ...(target.text ? {} : { text: fallback.text }),
          }
        : target;
    const stepSequenceKey = target.stepKey && matching?.stepKey && isPicturePath(resolved.path) ? matching.stepKey : undefined;
    setReader({ target: resolved, request: requests.current, trail: startTrail(resolved), ...(stepSequenceKey ? { stepSequenceKey } : {}) });
  }, [areas, setReader, stepped, workspaceId]);

  const openInReader = useCallback((target: ReaderTarget, from: HTMLElement | null) => show(target, from), [show]);
  const closeReader = useCallback(() => {
    invalidateReferenceIntent();
    setReader(null);
    setThreadSelectedId(null);
  }, [setReader]);
  const changeLayout = useCallback((next: ReaderLayout) => setLayout(next), [setLayout]);

  // Following something from inside the reader is a step deeper: the place left stays on the trail, and Back, Alt+Left and Escape return to it.
  // (The card the trail started from keeps the keyboard and the light; the opener is not touched.)
  const activeAreaTitleRef = useRef<string | undefined>(undefined);
  const openFileReference = useOpenFileReference(workspaceId, workspacePath ?? '', [], () => activeAreaTitleRef.current);
  const areasRef = useRef(areas);
  useLayoutEffect(() => {
    areasRef.current = areas;
  }, [areas]);
  const openLinked = useCallback((path: string, line?: number, root = workspacePath, openerEl?: HTMLElement | null) => {
    const trigger = openerEl ?? pressedLink.current;
    const triggerDesc = describeOpener(trigger);
    const fromMarkdownPic = Boolean(trigger?.hasAttribute('data-markdown-image'));
    void openFileReference({ path, line, cwd: root, onReader: (resolved, intent) => {
      requests.current += 1;
      const request = requests.current;
      setReader((current) => {
        if (!current || !referenceIntentIsCurrent(intent)) return current;
        const activeId = steppedRef.current?.areaId;
        const currentArea = activeId
          ? areasRef.current.find((a) => a.id === activeId)
          : areasRef.current.find((a) => collectAreaReaderTargets(a).some((t) => isSameReaderTarget(t, current.trail.origin)));
        const orderedAreas = currentArea
          ? [currentArea, ...areasRef.current.filter((a) => a !== currentArea)]
          : areasRef.current;
        const allTargets = orderedAreas.flatMap((a) => collectAreaReaderTargets(a));
        const repo = resolved.origin.kind === 'repository' ? { name: resolved.origin.repoName, path: resolved.origin.repoPath } : undefined;
        const preferredStepKey = current.stepSequenceKey ?? current.trail.origin.stepKey;
        const candidates = !repo ? allTargets.filter((t) => !t.source && !t.repo && !t.commit && !isAnswerCardId(t.card) && t.path === resolved.file) : [];
        const matched = (preferredStepKey ? candidates.find((t) => t.stepKey === preferredStepKey) : undefined) ?? candidates[0];
        const target = matched
          ?? (fromMarkdownPic && isPicturePath(resolved.file)
            ? {
                path: resolved.file,
                ...pictureFallback(resolved.file, repo),
                ...(repo ? { repo } : {}),
              }
            : {
                path: resolved.file,
                title: fileTitle(resolved.file),
                ...(repo ? { repo } : {}),
              });
        const trail = pushTrail(current.trail, target);
        if (trail === current.trail) return { ...current, request, restoreOpener: null };
        const trailOpeners = [...(current.trailOpeners ?? []), triggerDesc].slice(-(trail.entries.length - 1));
        return {
          target,
          request,
          trail,
          ...(current.stepSequenceKey ? { stepSequenceKey: current.stepSequenceKey } : {}),
          trailOpeners,
          restoreOpener: null,
        };
      });
    } });
  }, [openFileReference, workspacePath]);
  const goBack = useCallback(() => {
    invalidateReferenceIntent();
    requests.current += 1;
    const request = requests.current;
    setReader((current) => {
      const target = current && backTarget(current.trail);
      if (!current || !target) return current;
      const trail = backTrail(current.trail);
      const trailOpeners = current.trailOpeners ?? [];
      const restoreOpener = trailOpeners.length > 0 ? (trailOpeners[trailOpeners.length - 1] ?? null) : null;
      return {
        target,
        request,
        trail,
        ...(current.stepSequenceKey ? { stepSequenceKey: current.stepSequenceKey } : {}),
        trailOpeners: trailOpeners.slice(0, -1),
        restoreOpener,
      };
    });
  }, []);
  const documentRequest = useDocumentRequest(workspaceId);
  useEffect(() => {
    if (!active || !documentRequest) return;
    const { name, title, repo, opener: from, intent } = documentRequest.request;
    if (intent === undefined || referenceIntentIsCurrent(intent)) {
      pressedLink.current = null;
      show({ path: name, title: title ?? (isPicturePath(name) ? pictureName(name) : fileTitle(name)), repo }, from ?? null, intent !== undefined);
    }
    documentRequests.acknowledge(workspaceId, documentRequest.id);
  }, [active, documentRequest, show, workspaceId]);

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
    overviewTaken.current = false;
    writeNavOpen(!navOpen);
    setNavChoice(!navOpen);
  }, [navOpen]);
  const openNarrowNav = useCallback(() => {
    navFocusDue.current = true;
    setNarrowNavOpen(true);
  }, []);
  const closeNarrowNav = useCallback(() => {
    navFocusDue.current = true;
    setNarrowNavOpen(false);
  }, []);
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
  }, [navDock.overlays, show]);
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
  const steppedRef = useRef<SteppedState>(null);
  useLayoutEffect(() => { steppedRef.current = stepped; }, [stepped]);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (closeTimer.current) clearTimeout(closeTimer.current); }, []);
  const backButtonRef = useRef<HTMLButtonElement>(null);
  const focusTarget = useRef<string | null>(null);
  const focusing = useRef(false);

  const activeArea = areas.find((a) => a.id === stepped?.areaId);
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
  activeAreaTitleRef.current = stepped ? activeArea?.data.title : undefined;
  const [areaAddStepOpen, setAreaAddStepOpen] = useState(false);
  const [areaAddStepText, setAreaAddStepText] = useState('');
  const [areaAddStepError, setAreaAddStepError] = useState<string | null>(null);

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
  const boardBackFocus = useRef<BoardTrailFocus | null>(null);
  /** The Area opened from "1 question" or "About: …": Escape in it goes back along the trail, so the keyboard returns to that button. */
  const escapeBackFrom = useRef<string | null>(null);

  const recordBoardJump = useCallback((originEl?: HTMLElement | null, originAreaId?: string) => {
    const active = (originEl && originEl.isConnected)
      ? originEl
      : (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const nodeEl = active?.closest<HTMLElement>(BOARD_NODE);
    const rawTestId = active?.dataset?.testid ?? active?.closest<HTMLElement>('[data-testid]:not(.react-flow__node):not([data-testid^="rf__"])')?.dataset?.testid;
    const testId = rawTestId?.startsWith('rf__') ? undefined : rawTestId;
    const navItem = active?.dataset?.navItem ?? active?.closest<HTMLElement>('[data-nav-item]')?.dataset?.navItem;
    const countKind = active?.dataset?.countKind ?? active?.closest<HTMLElement>('[data-count-kind]')?.dataset?.countKind;
    const ariaLabel = active?.getAttribute('aria-label') ?? (active instanceof HTMLAnchorElement ? active.textContent?.trim() : undefined);
    const nodeId = originAreaId ?? nodeEl?.dataset?.id ?? nodeEl?.getAttribute?.('data-id');
    const focus: BoardTrailFocus | null = active ? {
      ...(nodeId ? { nodeId } : {}),
      ...(ariaLabel ? { ariaLabel } : {}),
      ...(testId ? { testId } : {}),
      ...(active.id ? { id: active.id } : {}),
      ...(navItem ? { navItem } : {}),
      ...(countKind ? { countKind } : {}),
    } : null;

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

  // Follow the thread state: selected card and its connected chain (links, steps, commits)
  const [threadSelectedId, setThreadSelectedId] = useState<string | null>(null);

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
    boardBackFocus.current = target.focus ?? null;
    focusTarget.current = null;
    if (target.narrowNavOpen) {
      setNarrowNavOpen(true);
    }

    if (target.level === 'overview') {
      if (steppedRef.current) {
        setAreaAddStepOpen(false);
        setAreaAddStepText('');
        setAreaAddStepError(null);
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
  }, [clearJump, setReader, setThreadSelectedId, chooseTab, setFoldOpen, rememberArea]);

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
    returnedArea.current = areaId;
    if (overviewNode && overviewFlow.current) {
      revealOverviewNode(overviewFlow.current, overviewNode, stageSize, takeOverview);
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
  }, [clearJump, reader, setReader, setNarrowNavOpen, overviewNodes, stageContainer, stageSize, setThreadSelectedId, takeOverview, rememberArea]);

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
    if (!stepped && overviewFlow.current) {
      returnedArea.current = item.areaId;
      const overviewNode = overviewNodes.find((n) => n.id === item.areaId);
      if (overviewNode) {
        revealOverviewNode(overviewFlow.current, overviewNode, stageSize, takeOverview);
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
  const focus = useMemo(() => focusOf(planView, undefined, clock), [planView, clock]);
  const planError = usePlanReadFailed(workspaceId, plan);
  const nowParts = useMemo(() => nowLineParts({ plan: planView, planError, focus, areas, news: newsView, now: new Date(clock) }), [planView, planError, focus, areas, newsView, clock]);
  const newsLines = useMemo(() => (newsView && !newsView.empty ? buildNewsLines(newsView, areas, new Date(clock), knowledgeEntries ?? []) : []), [newsView, areas, clock, knowledgeEntries]);
  const markSeen = useMarkNewsSeen(workspaceId);
  const newsAnswerOrigin = useRef<{ areaId: string; key: string } | null>(null);
  useEffect(() => {
    if (!active || stepped?.phase !== 'open' || stepped.areaId !== newsAnswerOrigin.current?.areaId) newsAnswerOrigin.current = null;
  }, [active, stepped]);
  const [returnNewsLine, setReturnNewsLine] = useState<{ key: string; sequence: number }>();
  const pendingNewsReturn = useRef<string | null>(null);
  useEffect(() => {
    if (stepped || !active || !pendingNewsReturn.current) return;
    const key = pendingNewsReturn.current;
    pendingNewsReturn.current = null;
    setReturnNewsLine((previous) => ({ key, sequence: (previous?.sequence ?? 0) + 1 }));
  }, [stepped, active]);
  const goToNow = useCallback(() => {
    const target = nowLineTarget(areas, focus);
    if (!target) return;
    const originBtn = root.current?.querySelector<HTMLElement>('[data-testid="board-now-main"]');
    recordBoardJump(originBtn);
    if (target.nodeId) jumpToItem({ areaId: target.areaId, nodeId: target.nodeId }, false, true);
    else jumpToArea(target.areaId);
  }, [areas, focus, jumpToItem, jumpToArea, recordBoardJump]);
  const goToQuestion = useCallback(() => {
    const waiting = firstWaiting(areas);
    if (waiting) {
      const originBtn = root.current?.querySelector<HTMLElement>('[data-testid="board-now-question"]');
      recordBoardJump(originBtn);
      jumpToItem(waiting, false);
    }
  }, [areas, jumpToItem, recordBoardJump]);
  const goToNews = useCallback(async (line: NewsLine) => {
    const originBtn = root.current?.querySelector<HTMLElement>('[data-testid="board-now-news"]');
    // A knowledge line opens Knowledge in the reader, on its entry or at the top
    if (line.lineNote) {
      const note = line.lineNote;
      if (lineNoteViewer(note.path) === 'reader') {
        invalidateReferenceIntent();
        show({ path: note.path, title: fileTitle(note.path), line: note.line, endLine: note.endLine, lineNoteId: note.id, ...(note.repo ? { repo: { name: note.repo, path: '' } } : {}) }, originBtn ?? null);
      } else if (!note.repo) {
        openCodeWindow(workspaceId, { opener: originBtn, workspaceFile: { workspaceId, file: note.path, line: note.line, lineNoteId: note.id } });
      } else {
        // Resolve the actual checkout (including in-place repositories), never guess its path.
        const intent = invalidateReferenceIntent();
        const named = `${note.repo}/${note.path}`;
        codeRequests.open(workspaceId, { kind: 'locating', path: named, line: note.line, intent });
        openCodeWindow(workspaceId, { opener: originBtn, preserveIntent: true });
        try {
          const result = await apiFetch<{ status: string; target?: ReferenceTarget }>(`/api/workspace/${encodeURIComponent(workspaceId)}/files/reference?${new URLSearchParams({ path: named })}`);
          if (!referenceIntentIsCurrent(intent) || !root.current?.isConnected) return;
          if (result.status === 'found' && result.target?.origin.kind === 'repository') {
            const target = result.target;
            const origin = target.origin as Extract<ReferenceTarget['origin'], { kind: 'repository' }>;
            openCodeWindow(workspaceId, { opener: originBtn, preserveIntent: true, file: { repoName: origin.repoName, repoPath: origin.repoPath, file: target.file, line: note.line, lineNoteId: note.id } });
          } else codeRequests.open(workspaceId, { kind: 'not-found', path: named, line: note.line, reason: 'missing', intent });
        } catch (error) {
          if (referenceIntentIsCurrent(intent) && root.current?.isConnected) codeRequests.open(workspaceId, { kind: 'not-found', path: named, line: note.line, reason: 'error', message: error instanceof Error ? error.message : 'Could not locate this file.', intent });
        }
      }
      return;
    }
    if (line.knowledge) {
      invalidateReferenceIntent();
      show(knowledgeTarget(line.knowledge.entry), originBtn ?? null);
      return;
    }
    if (line.reviewCommit) {
      if (line.notesInView) requestNotesView(line.reviewCommit.repo, line.reviewCommit.sha);
      openCodeWindow(workspaceId, { opener: originBtn ?? null, commit: line.reviewCommit });
      return;
    }
    if (!line.jump) return;
    newsAnswerOrigin.current = line.jump.areaId.startsWith('question:') ? { areaId: line.jump.areaId, key: line.key! } : null;
    recordBoardJump(originBtn);
    if (line.jump.nodeId) jumpToItem({ areaId: line.jump.areaId, nodeId: line.jump.nodeId, readerTarget: line.jump.readerTarget }, false);
    else jumpToArea(line.jump.areaId);
  }, [jumpToItem, jumpToArea, recordBoardJump, show, workspaceId]);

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
      overviewTaken.current = false;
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
  }, [stageContainer, clearJump, setThreadSelectedId, rememberArea]);

  const stepOut = useCallback(() => {
    const curr = steppedRef.current;
    if (!curr || curr.phase === 'closing') return;
    rememberArea();
    setAreaAddStepOpen(false);
    setAreaAddStepText('');
    setAreaAddStepError(null);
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
  }, [setReader, clearJump, setThreadSelectedId, rememberArea]);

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
        if (areasLoading || (place.area === FILES_AREA_ID && (workspaceFilesQuery.isPending || artifacts.isPending || repositoryArtifacts.isPending)) ||
            (isQuestionAreaId(place.area) && questionsQuery.isPending)) return;

        const area = areas.find((entry) => entry.id === place.area);
        const step = area?.planItems?.steps.find((entry) => entry.key === place.step);
        if (step && area) jumpToItem({ areaId: area.id, nodeId: `row:step:${step.key}` }, false, true);
        else if (area) jumpToArea(area.id);
        else rememberArea();
      }
    }
    // The address is a one-time request. Later Board moves use local state and update the remembered place.
    navigateTo(boardPlacePath(workspaceId), { replace: true, state });
  }, [active, pathname, address, workspaceId, areasLoading, areas, workspaceFilesQuery.isPending, artifacts.isPending, repositoryArtifacts.isPending,
    questionsQuery.isPending, boardStepRequest, overviewRequest, jumpToArea, jumpToItem, rememberArea, navigateTo, state]);

  // "Open plan & sources" leaves any Area or reader behind. With no saved Assignment row,
  // the same shortcut reveals the existing editor after the overview becomes interactive.
  const emptyAssignment = Boolean(overviewRequest && guidance.data && !hasAssignmentContent(assignmentCardView(guidance.data)));
  const overviewReady = !stepped && !reader && !areasLoading && (!navSettling || areas.length === 0);
  const openEmptyAssignment = Boolean(active && overviewRequest && !overviewRequest.request.acted && emptyAssignment
    && overviewReady && Date.now() - overviewRequest.request.at <= BOARD_OVERVIEW_REQUEST_MS);
  // A deadline keeps a late chat attachment from taking the keyboard as the plan opens.
  const [overviewFocusUntil, setOverviewFocusUntil] = useState<number | null>(null);
  useEffect(() => {
    if (!overviewRequest || !active) return;
    if (Date.now() - overviewRequest.request.at > BOARD_OVERVIEW_REQUEST_MS) {
      boardOverviewRequests.acknowledge(workspaceId, overviewRequest.id);
      return;
    }
    if (!emptyAssignment) {
      if (guidance.isPending) return;
      boardOverviewRequests.acknowledge(workspaceId, overviewRequest.id);
    }
    closeReader();
    if (steppedRef.current?.phase === 'open') stepOut();
    else if (emptyAssignment) {
      if (overviewReady) boardOverviewRequests.acknowledge(workspaceId, overviewRequest.id);
    } else if (!steppedRef.current && !overviewRequest.request.acted) {
      setOverviewFocusUntil(overviewRequest.request.at + BOARD_OVERVIEW_REQUEST_MS);
    }
  }, [overviewRequest, active, workspaceId, emptyAssignment, guidance.isPending, overviewReady, closeReader, stepOut]);
  useEffect(() => {
    if (!active || stepped) setOverviewFocusUntil(null);
  }, [active, stepped]);
  useEffect(() => {
    if (overviewFocusUntil === null || !active || stepped || areasLoading) return;
    let frame = 0;
    let tries = 0;
    let rested = 0;
    const done = () => setOverviewFocusUntil(null);
    // The chat's terminal takes the keyboard when it attaches, a moment after this: that is beaten. A person acting (a press or a key
    // anywhere) ends the wish at once, and so does the keyboard resting in the Board for a few frames.
    const acted = () => done();
    document.addEventListener('pointerdown', acted, true);
    document.addEventListener('keydown', acted, true);
    const attempt = () => {
      if (Date.now() > overviewFocusUntil) { done(); return; }
      const plane = document.getElementById('board-overview');
      const usable = (el: HTMLElement | null | undefined) => (el && !el.closest('[inert]') ? el : null);
      const target = usable(plane?.querySelector<HTMLElement>('.react-flow')) ?? usable(plane?.querySelector<HTMLElement>('button'));
      const held = document.activeElement;
      const free = !held || held === document.body || Boolean(held.closest('[role="region"][aria-label="CLI Chat"]'));
      const inBoard = Boolean(root.current?.contains(held));
      if (!free && !inBoard) { done(); return; }
      if (target && free) target.focus({ preventScroll: true });
      rested = root.current?.contains(document.activeElement) ? rested + 1 : 0;
      tries += 1;
      // Resting in the Board for a few frames is not enough while the terminal may still attach: wait out a short grace first.
      if ((rested >= 30 && tries >= 30) || tries > 90) { done(); return; }
      frame = requestAnimationFrame(attempt);
    };
    frame = requestAnimationFrame(attempt);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('pointerdown', acted, true);
      document.removeEventListener('keydown', acted, true);
    };
  }, [overviewFocusUntil, active, stepped, areasLoading]);

  const [areaCanvasContainer, setAreaCanvasContainer] = useState<HTMLDivElement | null>(null);
  // Focus restoration when reader closes. Declared before the step-in/step-out focus effects below: when a jump closes the
  // reader and changes the Area in one commit, the old opener is still connected here, so those later effects must run after
  // it and win (otherwise focus ends on the opener, then falls to BODY when React Flow removes it).
  const wasReaderOpen = useRef(false);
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
    const from = opener.current;
    const was = openerWas.current;
    // The reader was walked on to another card: that card is where the keyboard and the view come back to
    const card = stepped && was && read && read !== was.node ? read : null;
    opener.current = null;
    openerWas.current = null;
    if (skipFocusReturn.current) { skipFocusReturn.current = false; return; }
    const target = (stepped && card) ? findCardControl(card) : from?.isConnected && from.getClientRects().length > 0 ? from : was ? findOpener(was) : null;
    focusing.current = true;
    (target ?? (stepped ? areaCanvasContainer : stageContainer)?.querySelector<HTMLElement>('.react-flow') ?? root.current?.querySelector<HTMLElement>('button'))?.focus({ preventScroll: true });
    focusing.current = false;
    if (was) {
      openerRetry.current = { was, card, until: Date.now() + 1500, placedFor: null };
      setOpenerTick((tick) => (tick + 1) % 1000);
    }
  }, [reader, stepped, areaCanvasContainer, stageContainer, findOpener, findCardControl]);

  // The newest nodes and stage size for the focus return below, which must not run again when they change
  const overviewNow = useRef({ nodes: overviewNodes, size: stageSize, viewport: overview.viewport });
  overviewNow.current = { nodes: overviewNodes, size: stageSize, viewport: overview.viewport };

  // Restore keyboard focus to Area button when stepping out
  const tryFocusArea = useCallback((id: string): boolean => {
    if (steppedRef.current?.phase === 'open' || boardBackFocus.current !== null) return false;
    const nodeEl = Array.from(stageContainer?.querySelectorAll<HTMLElement>('.react-flow__node') ?? [])
      .find((el) => el.dataset.id === id);
    const btn = nodeEl?.querySelector<HTMLElement>('button.board-area');
    if (btn) {
      focusing.current = true;
      btn.focus({ preventScroll: true });
      focusing.current = false;
      const { nodes, size, viewport } = overviewNow.current;
      const overviewNode = nodes.find((n) => n.id === id);
      if (overviewNode) {
        returnedArea.current = id;
        revealOverviewNode(overviewFlow.current, overviewNode, size, takeOverview, overviewTaken.current ? undefined : viewport ?? undefined);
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
      if (pendingJumpRef.current?.areaId === stepped.areaId || boardBackFocus.current !== null) return;
      backButtonRef.current?.focus({ preventScroll: true });
    }
  }, [stepped?.phase, stepped?.areaId]);

  // Plane 0 Viewport auto-fitting
  const overviewViewport = overview.viewport;

  const formNow = overview.form;
  useEffect(() => {
    if (overviewForm.current !== formNow) {
      // Small cards and rows are only readable at zoom 1, which the old view may not have: whatever the person did, the new layout starts from the plan's view
      if (overviewForm.current !== null) overviewTaken.current = false;
      overviewForm.current = formNow;
    }
    if (!overviewViewport || !overviewInstance || overviewTaken.current) return;
    void overviewInstance.setViewport(overviewViewport, { duration: moveMs(200) });
  }, [overviewViewport, overviewInstance, formNow]);

  // Expanded cards can grow more than the stage when the window gets taller.
  // Keep the card we returned to visible until the person pans to another place.
  const previousStageSize = useRef(stageSize);
  useEffect(() => {
    const resized = previousStageSize.current !== stageSize;
    previousStageSize.current = stageSize;
    if (!resized || !active || stepped || !foldOpen || !overviewTaken.current) return;
    const node = overviewNodes.find((entry) => entry.id === returnedArea.current);
    if (node) revealOverviewNode(overviewFlow.current, node, stageSize, takeOverview);
  }, [active, stepped, foldOpen, overviewNodes, stageSize, takeOverview]);

  // Plane 1 (Inside Area) elements
  const areaHeadingId = useId();
  const areaSubmittingRef = useRef(false);
  const changePlanMutation = useChangePlanFile(workspaceId);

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
      boardBackFocus.current = null;
    };
    document.addEventListener('pointerdown', leave, true);
    return () => document.removeEventListener('pointerdown', leave, true);
  }, []);

  // Focus restoration when returning along the board trail
  const restoreBoardFocus = useCallback((focus: BoardTrailFocus, container: HTMLElement | null): boolean => {
    if (!container) return false;
    if (steppedRef.current?.phase === 'closing') return false;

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

    if (target && target.isConnected) {
      if (!target.matches('button, a, input, select, textarea, [tabindex]')) {
        target = firstControl(target, 'button') ?? firstControl(target) ?? target;
      }

      if (focus.nodeId && overviewFlow.current) {
        const overviewNode = overviewNodes.find((n) => n.id === focus.nodeId);
        if (overviewNode) {
          revealOverviewNode(overviewFlow.current, overviewNode, stageSize, takeOverview, overviewTaken.current ? undefined : overview.viewport ?? undefined);
        }
      }

      focusing.current = true;
      target.focus({ preventScroll: true });
      focusing.current = false;

      return document.activeElement === target;
    }
    return false;
  }, [overviewNodes, stageSize, takeOverview, overview.viewport]);

  useLayoutEffect(() => {
    const focus = boardBackFocus.current;
    if (!focus) return;
    if (stepped?.phase === 'closing') return;
    const container = stepped?.phase === 'open' ? areaCanvasContainer : root.current;
    if (restoreBoardFocus(focus, container) && document.activeElement !== document.body) {
      boardBackFocus.current = null;
    }
  }, [boardTrail, stepped, areaCanvasContainer, restoreBoardFocus]);

  useEffect(() => {
    const focus = boardBackFocus.current;
    if (!focus) return;
    let frame: number;
    let cancelled = false;
    const deadline = Date.now() + 2000;

    const check = () => {
      if (cancelled) return;
      const currentFocus = boardBackFocus.current;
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
        boardBackFocus.current = null;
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
        boardBackFocus.current = null;
      }
    };

    frame = requestAnimationFrame(check);
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  }, [boardTrail, stepped, areaCanvasContainer, restoreBoardFocus, foldOpen]);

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
      focusing.current = true;
      target.focus({ preventScroll: true });
      focusing.current = false;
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

  const activeReaderCardId = useMemo(() => {
    // The card lit is the one the trail started from, not the file followed from it
    const lit = reader?.trail.origin;
    if (!lit) return null;
    if (lit.card) return lit.card;
    if (activeArea) {
      if (lit.path && !lit.repo && !lit.source && !lit.commit) {
        const match = activeArea.cards.find((c) => 'path' in c && c.path === lit.path);
        if (match) return match.id;
      }
      const allTargets = collectAreaReaderTargets(activeArea);
      const found = allTargets.find((t) => isSameReaderTarget(t, lit));
      if (found?.card) return found.card;
      if (lit.path && !lit.repo && !lit.source && !lit.commit) {
        const byPath = allTargets.find((t) => !t.repo && !t.source && !t.commit && t.path === lit.path);
        if (byPath?.card) return byPath.card;
      }
    }
    return null;
  }, [reader, activeArea]);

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
  }, [steppedAreaId, keepFocusOn, keepsThread, openState, looseTab]);
  const setRowTab = useCallback((rowId: string, tab: LooseTab) => {
    if (!steppedAreaId) return;
    if (!keepsThread({ openRow: openRow, page: openRow === rowId ? 0 : openPage, tab })) setThreadSelectedId(null);
    chooseTab(steppedAreaId, tab);
    setOpenState((curr) => (curr && curr.areaId === steppedAreaId && curr.rowId === rowId ? { ...curr, page: 0 } : curr));
  }, [steppedAreaId, chooseTab, keepsThread, openRow, openPage]);
  const setRowPage = useCallback((rowId: string, page: number) => {
    if (!keepsThread({ openRow: rowId, page: Math.max(0, page), tab: looseTab })) setThreadSelectedId(null);
    setOpenState((curr) => (steppedAreaId && curr && curr.rowId === rowId ? { ...curr, page: Math.max(0, page) } : curr));
  }, [steppedAreaId, keepsThread, openRow, looseTab]);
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
      focusing.current = true;
      controls[0].focus({ preventScroll: true });
      focusing.current = false;
      return;
    }
    if (rowFocusFrames.current >= 12) { rowFocus.current = null; return; }
    const frame = requestAnimationFrame(() => { rowFocusFrames.current += 1; setRowFocusTick((tick) => (tick + 1) % 1000); });
    return () => cancelAnimationFrame(frame);
  }, [areaNodes, areaCanvasContainer, rowFocusTick]);

  // The view of Level 1 never moves: whenever the rows change (a row opened or closed, a page, new data, the size of the canvas) it is set again
  useEffect(() => {
    if (!areaInstance || !steppedAreaId) return;
    void areaInstance.setViewport(areaView(), { duration: 0 });
  }, [areaInstance, steppedAreaId, areaNodes, areaCanvasSize]);

  const activeAreaId = activeArea?.id;

  // Highlight state for nodes jumped to from the Board index sidebar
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
  }, [reader, activeReaderCardId, activeArea, areaReady, areaCanvasSize, chooseTab, placeOf, areaCanvasContainer]);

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
      focusing.current = true;
      cardFocusEl.focus({ preventScroll: true });
      focusing.current = false;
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

  // A press outside the reader closes it. In the large window or a docked one that covers the canvas: anywhere in the Board pane outside the window (the index and the Area
  // header too). Beside the canvas: anything in the Area except another card (the card does its own thing, and the reader shows it), so a row header,
  // "+N more", the pager, a tab or empty space closes it and still does its own action; the open card, pressed again, closes it and does nothing else.
  // The press must begin and end there, so a text selected in the window and dragged out of it does not close it. The reader's own menu is out of the DOM
  // of this pane (a portal), and a press that only dismisses that menu does not also close the reader.
  const skipFocusReturn = useRef(false);
  useEffect(() => {
    const pane = root.current;
    if (!reader || !pane) return undefined;
    const press: { down: 'no' | 'close' | 'same'; up: 'no' | 'close' | 'same'; ignored: boolean; x: number; y: number } = { down: 'no', up: 'no', ignored: false, x: 0, y: 0 };
    const currentCovers = stepped ? areaDock.covers : stageDock.covers;
    const classify = (target: EventTarget | null): 'no' | 'close' | 'same' => {
      if (!(target instanceof Element) || target.closest('[data-board-reader]')) return 'no';
      // The panel's own Expand / Show chat and Close change the room the Board has, not what it shows: the reader stays open
      if (target.closest('[data-pane-actions]')) return 'no';
      if (stepped) {
        if (!target.closest('#board-area')) return 'close';
        const nodeEl = target.closest(BOARD_NODE);
        if (!nodeEl) return 'close';
        if (/react-flow__node-(fold|more|pager|step)(\s|$)/.test(nodeEl.getAttribute('class') ?? '')) return 'close';
        if (activeReaderCardId !== null && nodeEl.matches(nodeById(activeReaderCardId)) && !target.closest('[data-story-variant]')) return 'same';
        return layout === 'large' || currentCovers ? 'close' : 'no';
      }
      // Level 0 overview (!stepped):
      if (!target.closest('#board-overview')) return 'close';
      const clickedBtn = target.closest('button');
      const openPath = reader?.target.path;
      const openCard = reader?.target.card;
      const clickedCard = clickedBtn?.getAttribute('data-card');
      const clickedPath = clickedBtn?.getAttribute('data-path');
      const isSameThumbnail = Boolean(
        clickedBtn &&
        openPath &&
        (openCard && clickedCard ? clickedCard === openCard
          : clickedPath ? clickedPath === openPath
          : (
            clickedBtn === opener.current ||
            clickedBtn.getAttribute('aria-label') === (reader?.target.title || openPath) ||
            clickedBtn.querySelector(`img[src*="${encodeURIComponent(openPath)}"]`) ||
            clickedBtn.querySelector(`img[src*="${openPath}"]`)
          ))
      );
      if (isSameThumbnail) return 'same';
      if (layout === 'large' || currentCovers) return 'close';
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
    };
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
        skipFocusReturn.current = true;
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
  }, [reader, layout, areaDock.covers, stageDock.covers, stepped, activeReaderCardId, closeReader]);

  // Reader Escape handling. Escape that closes the reader's open menu is the menu's alone: whether one was open is seen first, in the
  // capture phase, because the menu is already closing by the time this listener runs.
  const menuHadEscape = useRef(false);
  const canStepBack = useRef(false);
  canStepBack.current = Boolean(reader && backTarget(reader.trail));
  useEffect(() => {
    if (!reader || !active) return;
    const onCapture = (event: globalThis.KeyboardEvent) => { menuHadEscape.current = event.key === 'Escape' && document.querySelector('[data-slot="menu-popup"]') !== null; };
    window.addEventListener('keydown', onCapture, true);
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (!escapeReachesNavigation(event.key, event.defaultPrevented, menuHadEscape.current)) return;
      if (isCodeWindowOpen()) return;
      if (document.querySelector('[role="dialog"]')) return;
      if (navDock.overlays && narrowNavOpen) return;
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
  }, [reader, active, closeReader, goBack, navDock.overlays, narrowNavOpen]);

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
      if (newsAnswerOrigin.current?.areaId === stepped.areaId) {
        const key = newsAnswerOrigin.current.key;
        newsAnswerOrigin.current = null;
        pendingNewsReturn.current = key;
        stepOut();
        return;
      }
      stepOut();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [stepped, reader, active, stepOut, goBackOnBoard, navDock.overlays, narrowNavOpen, keepFocusOn, threadSelectedId, areaCanvasContainer, rememberArea]);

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

  // Reader sequential element navigation within the active area (or the area owning the Level 0 open target)
  const readerArea = useMemo(() => {
    if (activeArea) return activeArea;
    if (!reader) return null;
    return areas.find((a) => collectAreaReaderTargets(a).some((t) =>
      isSameReaderTarget(t, reader.target)
      || (!reader.target.card && !t.source && !reader.target.source && !t.repo && !reader.target.repo && !t.commit && !reader.target.commit && t.path === reader.target.path),
    )) ?? null;
  }, [activeArea, reader, areas]);

  const areaReaderTargets = useMemo(() => {
    if (!readerArea) return [];
    return reader?.stepSequenceKey
      ? collectAreaReaderTargets(readerArea, reader.stepSequenceKey)
      : collectAreaReaderTargets(readerArea);
  }, [readerArea, reader?.stepSequenceKey]);

  const currentReaderIndex = useMemo(() => {
    if (!reader) return -1;
    return findReaderTargetIndex(areaReaderTargets, reader.trail.origin);
  }, [areaReaderTargets, reader]);

  const hasPreviousTarget = currentReaderIndex > 0;
  const hasNextTarget = currentReaderIndex >= 0 && currentReaderIndex < areaReaderTargets.length - 1;
  const previousTarget = hasPreviousTarget ? areaReaderTargets[currentReaderIndex - 1] : null;
  const nextTarget = hasNextTarget ? areaReaderTargets[currentReaderIndex + 1] : null;

  const readerBackTarget = reader ? backTarget(reader.trail) : null;
  const readerBack = readerBackTarget ? backLabel(readerBackTarget) : null;

  const readerIndexInfo = currentReaderIndex >= 0 && areaReaderTargets.length > 0
    ? { current: currentReaderIndex + 1, total: areaReaderTargets.length }
    : undefined;

  const navigateToReaderTarget = useCallback(
    (target: ReaderTarget) => {
      invalidateReferenceIntent();
      requests.current += 1;
      const targetArea = readerArea ?? activeArea;
      const resolvedCard = target.card ?? (targetArea ? collectAreaReaderTargets(targetArea).find((t) => isSameReaderTarget(t, target))?.card : undefined);
      const resolvedTarget = resolvedCard ? { ...target, card: resolvedCard } : target;
      const nextRequest = requests.current;
      setReader((current) => ({
        target: resolvedTarget,
        request: nextRequest,
        trail: startTrail(resolvedTarget),
        ...(current?.stepSequenceKey ? { stepSequenceKey: current.stepSequenceKey } : {}),
      }));
    },
    [readerArea, activeArea],
  );

  const [decisionErrors, setDecisionErrors] = useState<Record<string, string>>({});
  const [busyStepKeys, setBusyStepKeys] = useState<Set<string>>(new Set());
  const [stepErrors, setStepErrors] = useState<Record<string, string>>({});

  const answerMutation = useAnswerDecision(workspaceId);
  const tickStepMutation = useTickPlanStep(workspaceId);
  const runCheckMutation = useRunCheckpointCheck(workspaceId);
  const setNowMutation = useSetPlanNow(workspaceId);
  const setNow = useCallback(async (key: string | null) => {
    try {
      await setNowMutation.mutateAsync(key);
      return true;
    } catch {
      return false;
    }
  }, [setNowMutation]);
  const nowKeys = useMemo(() => workableKeys(planView), [planView]);
  const nowKey = focus?.source === 'set' ? focus.step?.key ?? null : null;

  const answerDecision = useCallback(async (key: string, answer: string, expected?: string, options?: AnswerOptions) => {
    setDecisionErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    try {
      await answerMutation.mutateAsync({ key, answer, expected, ...options });
      return true;
    } catch (err) {
      setDecisionErrors((prev) => ({
        ...prev,
        [key]: err instanceof Error ? err.message : 'Could not save answer.',
      }));
      throw err;
    }
  }, [answerMutation]);

  const toggleStep = useCallback(async (key: string, done: boolean, expected?: string, rev?: number) => {
    setBusyStepKeys((prev) => new Set(prev).add(key));
    setStepErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    try {
      await tickStepMutation.mutateAsync({ key, done, expected, rev, dbId: planView?.dbId });
      return true;
    } catch (err) {
      setStepErrors((prev) => ({
        ...prev,
        [key]: err instanceof Error ? checkpointErrorText(err.message) : 'Could not update step.',
      }));
      return false;
    } finally {
      setBusyStepKeys((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  }, [tickStepMutation, planView?.dbId]);

  const runCheck = useCallback(async (checkpointKey: string) => {
    setBusyStepKeys((prev) => new Set(prev).add(checkpointKey));
    setStepErrors((prev) => {
      if (!prev[checkpointKey]) return prev;
      const next = { ...prev };
      delete next[checkpointKey];
      return next;
    });
    try {
      await runCheckMutation.mutateAsync({ key: checkpointKey });
      return true;
    } catch (err) {
      setStepErrors((prev) => ({
        ...prev,
        [checkpointKey]: err instanceof Error ? err.message : 'Check failed.',
      }));
      return false;
    } finally {
      setBusyStepKeys((prev) => {
        const next = new Set(prev);
        next.delete(checkpointKey);
        return next;
      });
    }
  }, [runCheckMutation]);

  const changeBoardMutation = useChangeBoard(workspaceId);

  // A note that was just added: the board goes to it as soon as the board data has it (no fixed delay; the data may arrive after the mutation returns)
  const boardIdsRef = useRef<Set<string>>(new Set());
  const addRequest = useRef<{ body: string; requestId: string; dbId: string } | null>(null);
  boardIdsRef.current = new Set(board?.cards.map((card) => card.id) ?? []);
  const [addedNoteId, setAddedNoteId] = useState<string | null>(null);
  useEffect(() => {
    if (!addedNoteId) return;
    const area = areas.find((entry) => entry.cards.some((card) => card.id === addedNoteId));
    if (!area) return;
    setAddedNoteId(null);
    jumpToItem({ areaId: area.id, nodeId: addedNoteId }, false, true);
  }, [addedNoteId, areas, jumpToItem]);

  const addNote = useCallback(async (note: { title: string; body?: string; area?: string; step?: string; pinned?: boolean }) => {
    try {
      const before = boardIdsRef.current;
      const changes = [addNoteChange(note)];
      const body = JSON.stringify(changes);
      if (addRequest.current?.body !== body) {
        addRequest.current = board?.dbId ? { body, requestId: crypto.randomUUID(), dbId: board.dbId } : null;
      }
      const request = addRequest.current;
      const result = await changeBoardMutation.mutateAsync({ changes, ...(request ? { requestId: request.requestId, dbId: request.dbId } : {}) });
      addRequest.current = null;
      const id = result.addedCardId ?? result.cards.findLast((card) => !before.has(card.id))?.id;
      if (id) setAddedNoteId(id);
      return true;
    } catch (err) {
      if (err instanceof ApiError) throw err;
      console.error('Failed to add note:', err);
      return false;
    }
  }, [changeBoardMutation, board?.dbId]);

  const noteConflictSeen = useRef(false);

  const updateNote = useCallback(async (id: string, updates: { title?: string; body?: string; pinned?: boolean; archived?: boolean; area?: string | null; step?: string | null; rev?: number }, dbId?: string) => {
    try {
      await changeBoardMutation.mutateAsync({ changes: [updateNoteChange(id, updates)], dbId: dbId ?? board?.dbId });
      noteConflictSeen.current = false;
      return true;
    } catch (err) {
      // Surface server errors (rev conflict, 503 Busy, 409 moved/replaced, 400 validation) so the dialog shows them plainly.
      if (isNoteConflict(err)) noteConflictSeen.current = true;
      if (err instanceof ApiError) throw err;
      console.error('Failed to update note:', err);
      return false;
    }
  }, [changeBoardMutation, board?.dbId]);

  const deleteNote = useCallback(async (id: string) => {
    try {
      const card = board?.cards.find((entry) => entry.id === id);
      await changeBoardMutation.mutateAsync({ changes: [deleteNoteChange(id, card?.rev)], dbId: board?.dbId, ...(board?.dbId ? { revision: board.revision } : {}) });
      return true;
    } catch (err) {
      console.error('Failed to delete note:', err);
      return false;
    }
  }, [changeBoardMutation, board]);

  const availableAreas = useMemo(() => areas
    .filter((a) => isBoardAreaId(a.id))
    .map((a) => ({
      id: a.id,
      title: a.data.title,
      steps: a.planItems?.steps?.map((s) => ({ key: s.key, text: s.text, done: s.done })),
    })), [areas]);

  const [createNoteOpen, setCreateNoteOpen] = useState(false);
  const [createNoteDefaults, setCreateNoteDefaults] = useState<{ areaId?: string; stepKey?: string }>({});
  const [editingNote, setEditingNote] = useState<(NonNullable<NoteDialogProps['note']> & { dbId?: string }) | null>(null);
  const editNote = useCallback((note: NonNullable<NoteDialogProps['note']>) => {
    setEditingNote({ ...note, dbId: board?.dbId });
  }, [board?.dbId]);
  useEffect(() => {
    setEditingNote(null);
    noteConflictSeen.current = false;
  }, [workspaceId]);

  const openCreateNoteDialog = useCallback((defaultAreaId?: string, defaultStepKey?: string) => {
    let targetAreaId = defaultAreaId && isBoardAreaId(defaultAreaId) ? defaultAreaId : undefined;
    if (!targetAreaId) {
      if (stepped && activeArea && isBoardAreaId(activeArea.id)) {
        targetAreaId = activeArea.id;
      } else {
        const currentCheckpoint = areas.find((a) => a.data.kind === 'checkpoint' && a.data.current && isBoardAreaId(a.id));
        if (currentCheckpoint) {
          targetAreaId = currentCheckpoint.id;
        } else if (areas.some((a) => a.id === 'plan:own')) {
          targetAreaId = 'plan:own';
        } else {
          const firstValid = areas.find((a) => isBoardAreaId(a.id));
          targetAreaId = firstValid ? firstValid.id : undefined;
        }
      }
    }
    setCreateNoteDefaults({ areaId: targetAreaId, stepKey: defaultStepKey });
    setCreateNoteOpen(true);
  }, [stepped, activeArea, areas]);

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
    answerDecision,
    planDbId: planView?.dbId,
    decisionErrors,
    toggleStep,
    setNow,
    nowKeys,
    nowKey,
    runCheck,
    busyStepKeys,
    stepErrors,
    addNote,
    editNote,
    updateNote,
    deleteNote,
    availableAreas,
    askInCLI,
  }), [workspaceId, workspacePath, readOnly, stepInto, openArtifacts, jumpToItem, clearJump, openInReader, chooseTab, setOpenState, stageContainer, answerDecision, planView?.dbId, setThreadSelectedId, decisionErrors, toggleStep, setNow, nowKeys, nowKey, runCheck, busyStepKeys, stepErrors, addNote, editNote, updateNote, deleteNote, availableAreas, askInCLI, areas, stageSize, recordBoardJump, placeOf]);

  // A copied code block opens the real file in the Code window, at the lines it is now; the keyboard goes back to the card.
  const openCode = useCallback<NonNullable<BoardActions['openCode']>>((target, from) => {
    const area = activeAreaTitleRef.current;
    if (target.repo) openCodeWindow(workspaceId, { opener: from, area, file: { repoName: target.repo.name, repoPath: target.repo.path, file: target.file, ...(target.line ? { line: target.line } : {}) } });
    else openCodeWindow(workspaceId, { opener: from, area, workspaceFile: { workspaceId, file: target.file, ...(target.line ? { line: target.line } : {}) } });
  }, [workspaceId]);

  const isStory = story !== null;
  const areaActions = useMemo<BoardActions>(() => ({
    workspaceId,
    workspacePath,
    readOnly,
    activeAreaTitle: activeArea?.data.title,
    openInReader,
    openCode,
    toggleGroup: () => {},
    keepFocus: () => {},
    toggleRow,
    openArtifacts,
    setRowPage,
    setRowTab,
    selectThread: (id) => setThreadSelectedId((curr) => (curr === id ? null : id)),
    // Keep the question in view until its answer saves, so a failed save leaves its controls and error in place.
    answerDecision: isStory
      ? (key, answer, expected, options) => answerDecision(key, answer, expected, { ...options, optimistic: false })
      : answerDecision,
    planDbId: planView?.dbId,
    decisionErrors,
    toggleStep,
    setNow,
    nowKeys,
    nowKey,
    runCheck,
    busyStepKeys,
    stepErrors,
    addNote,
    editNote,
    updateNote,
    deleteNote,
    availableAreas,
    askInCLI,
  }), [workspaceId, workspacePath, readOnly, activeArea?.data.title, openInReader, openCode, toggleRow, openArtifacts, setRowPage, setRowTab, answerDecision, planView?.dbId, setThreadSelectedId, decisionErrors, toggleStep, setNow, nowKeys, nowKey, runCheck, busyStepKeys, stepErrors, addNote, editNote, updateNote, deleteNote, availableAreas, askInCLI, isStory]);

  const backdropPress = useRef({ down: false, up: false });

  // `inArea`: in the header of an Area, narrower than LABELS_FROM the label gives way to the icon (the name and the tooltip stay), so that the
  // pane icon and Close are never pushed out of the header
  const noteButton = (defaultAreaId?: string, inArea = false) => (
    readOnly ? null : inArea ? (
      <>
        <IconButton
          label="Add a note"
          variant="outline"
          size="sm"
          icon={<StickyNote aria-hidden="true" />}
          className="nodrag nopan cursor-pointer @[44rem]:hidden"
          data-testid="area-add-note-icon"
          onClick={() => openCreateNoteDialog(defaultAreaId)}
        />
        <Button
          size="sm"
          variant="outline"
          title="Add a note"
          aria-label="Add a note"
          className="nodrag nopan hidden gap-1.5 px-2.5 text-[12.5px] font-medium @[44rem]:inline-flex"
          onClick={() => openCreateNoteDialog(defaultAreaId)}
        >
          <Plus className="size-4" aria-hidden="true" />
          <span className="sr-only">+ </span>
          <span>Note</span>
        </Button>
      </>
    ) : (
      <Button
        size="sm"
        variant="outline"
        title="Add a note"
        className="nodrag nopan gap-1.5 text-[12.5px] font-medium"
        onClick={() => openCreateNoteDialog(defaultAreaId)}
      >
        <Plus className="size-4" aria-hidden="true" />
        <span className="sr-only">+ </span>
        <span>Note</span>
      </Button>
    )
  );

  // The way into the Code window: the files changed and not committed yet. Shown with the Add buttons, at Level 0 and in an Area.
  // `inArea`: narrower than 44rem the word gives way to the icon, and the count stays
  const codeButton = (inArea = false) => {
    if (readOnly) return null;
    const name = changes.files > 0 ? `Review, ${filesChangedText(changes.files)}` : 'Review';
    return (
      <Button
        size="sm"
        variant="outline"
        title={name}
        aria-label={name}
        data-testid="board-code-button"
        className={cn('nodrag nopan min-h-[24px] cursor-pointer gap-1.5 px-2.5 text-[12.5px] font-medium', inArea && 'gap-0.5 px-1 @[34rem]:gap-1 @[34rem]:px-1.5 @[44rem]:gap-1.5 @[44rem]:px-2.5')}
        onClick={(event) => openCodeWindow(workspaceId, { opener: event.currentTarget, area: inArea ? activeArea?.data.title : undefined })}
      >
        <Code2 className="size-4" aria-hidden="true" />
        <span className={inArea ? 'hidden @[44rem]:inline' : undefined}>Review</span>
        {changes.files > 0 && <span className={cn('tabular-nums text-muted-foreground', inArea && 'hidden @[30rem]:inline')}>{changes.files}</span>}
      </Button>
    );
  };

  // The pane's own icons (hide the chat, close) are the board's to show, since it has no title row of its own: quiet until pointed at or
  // focused. At the overview they stand in its top-right corner, which the layout leaves free; inside an Area, at the end of its heading.
  const paneIcons = panelActions && (
    <div data-pane-actions className="flex shrink-0 items-center gap-0.5 opacity-50 transition-opacity duration-150 focus-within:opacity-100 hover:opacity-100 pointer-coarse:opacity-100">{panelActions}</div>
  );
  const paneCorner = (
    <div className="absolute right-2 top-1.5 z-10 flex items-center gap-1.5">
      {codeButton()}
      {noteButton()}
      {paneIcons}
    </div>
  );

  const notices = (problems.length > 0 || (loading && areas.length > 0)) && (
    <div className={cn('shrink-0 space-y-1.5 border-b border-border/60 px-4 py-2', areas.length === 0 && panelActions && 'pr-24')}>
      {problems.map((part) => (
        <SourceProblem key={part.what} what={part.what} error={part.query.error} onRetry={() => void part.query.refetch()} />
      ))}
      {loading && (
        <p role="status" className="text-xs text-muted-foreground">
          Still loading: {parts.filter((part) => part.loading).map((part) => part.what.replace(/^The /, '')).join(', ')}
        </p>
      )}
    </div>
  );

  let emptyBody;
  if (loading) {
    emptyBody = (
      <div role="status" className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
        <Spinner role="presentation" aria-hidden="true" className="size-4" />Loading the board
      </div>
    );
  } else if (problems.length === 0) {
    emptyBody = (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon"><Kanban aria-hidden="true" /></EmptyMedia>
          <EmptyDescription>Nothing on the board yet. The plan, documents and commits of this workspace appear here, and so do the notes and files you and the AI add.</EmptyDescription>
        </EmptyHeader>
        <div className="mt-2">
          {noteButton()}
        </div>
      </Empty>
    );
  }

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
                  overviewTakenBefore.current = overviewTaken.current;
                  if (isViewGesture(stageContainer, event.target)) {
                    returnedArea.current = null;
                    overviewTaken.current = true;
                  }
                }}
                onMouseDownCapture={(event) => {
                  if (event.detail >= 2) overviewTaken.current = overviewTakenBefore.current;
                }}
                onWheelCapture={(event) => {
                  if (stageContainer?.contains(event.target as Node)) {
                    returnedArea.current = null;
                    overviewTaken.current = true;
                  }
                }}
                onFocusCapture={(event) => {
                  if (focusing.current) return;
                  returnedArea.current = null;
                  showFocused(overviewFlow.current, event, stageSize, () => {
                    overviewTaken.current = true;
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
                    <ReactFlow
                      id="board-overview-flow"
                      className="board-flow"
                      proOptions={{ hideAttribution: true }}
                      aria-label="Board overview canvas. Arrow keys pan, zero puts the board back in view. Press a card to open it."
                      tabIndex={0}
                      nodes={overviewNodes}
                      edges={overviewLines}
                      nodeTypes={OVERVIEW_NODE_TYPES}
                      defaultEdgeOptions={EDGE_OPTIONS}
                      defaultViewport={overviewViewport ?? undefined}
                      connectionMode={ConnectionMode.Loose}
                      onInit={(instance) => {
                        overviewFlow.current = instance;
                        setOverviewInstance(instance);
                      }}
                      onPaneClick={() => setThreadSelectedId(null)}
                      onKeyDown={(event) => {
                        navigate(overviewFlow.current, event, () => {
                          returnedArea.current = null;
                          overviewTaken.current = true;
                        }, () => {
                          returnedArea.current = null;
                          overviewTaken.current = false;
                          if (overviewViewport) void overviewFlow.current?.setViewport(overviewViewport, { duration: moveMs(200) });
                        });
                      }}
                      nodesDraggable={false}
                      nodesConnectable={false}
                      nodesFocusable={false}
                      edgesFocusable={false}
                      elementsSelectable={false}
                      deleteKeyCode={null}
                      panActivationKeyCode={null}
                      selectionKeyCode={null}
                      multiSelectionKeyCode={null}
                      zoomActivationKeyCode={null}
                      disableKeyboardA11y
                      zoomOnScroll={false}
                      zoomOnPinch={false}
                      zoomOnDoubleClick={false}
                      panOnScroll={foldOpen}
                      minZoom={READABLE_ZOOM}
                      maxZoom={1}
                      attributionPosition="bottom-center"
                    >
                      <Background variant={BackgroundVariant.Dots} gap={20} size={1.5} />
                    </ReactFlow>
                </BoardActionsContext> : <div className="flex h-full flex-col">{emptyBody}</div>}
              </div>
              </div>
            </div>
            {!stepped && reader && (
              <BoardReader
                workspaceId={workspaceId}
                workspacePath={workspacePath}
                target={reader.target}
                request={reader.request}
                layout={layout}
                onLayout={changeLayout}
                covers={areas.length === 0 || stageDock.covers}
                width={stageDock.width}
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
            )}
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
              <header className="@container shrink-0 border-b border-border/60">
              {/* One 48 px line from 22rem up; narrower than that (a phone) the title keeps 7rem and the buttons wrap under it, so that nothing is pushed out */}
              <div className={cn("flex min-h-12 flex-wrap items-center gap-x-1 gap-y-1 px-3 py-1.5 @[22rem]:flex-nowrap @[22rem]:gap-x-1.5 @[22rem]:py-0", activeArea.data.kind === 'questions' && "@[22rem]:flex-wrap @[22rem]:py-1.5")}>
                {boardBackTarget && boardBackTarget.level !== 'overview' && (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    className="max-w-40 shrink min-w-0 gap-1 font-medium"
                    data-testid="board-back-button"
                    aria-label={`Back to ${boardBackLabel}`}
                    title={`Back to ${boardBackLabel} (Alt+←)`}
                    onClick={goBackOnBoard}
                  >
                    <ChevronLeft aria-hidden="true" className="size-3.5 shrink-0" />
                    <span className="truncate">{boardBackLabel}</span>
                  </Button>
                )}
                <Button
                  ref={backButtonRef}
                  type="button"
                  size="xs"
                  variant="outline"
                  className="shrink-0"
                  onClick={boardBackTarget?.level === 'overview' ? goBackOnBoard : stepOut}
                >
                  Board ›
                </Button>
                <h2
                  ref={activeArea.data.kind === 'questions' ? answerTitleRef : undefined}
                  tabIndex={activeArea.data.kind === 'questions' ? -1 : undefined}
                  id={areaHeadingId}
                  className={cn(
                    'max-w-full text-sm font-semibold text-foreground',
                    // An answer's question may take two lines rather than be cut short
                    activeArea.data.kind === 'questions' ? 'line-clamp-2 break-words' : 'truncate',
                    boardBackTarget && boardBackTarget.level !== 'overview'
                      ? 'min-w-[7.5rem] @[22rem]:min-w-[7.5rem]'
                      : 'min-w-[7rem] @[22rem]:min-w-[2rem]',
                    activeArea.data.kind === 'questions' && 'min-w-[12rem] flex-1 @[22rem]:min-w-[12rem]',
                  )}
                  title={activeArea.data.title}
                >
                  {activeArea.data.title}
                </h2>
                {activeArea.data.kind === 'checkpoint' && activeArea.data.done && (
                  <span className="sr-only shrink-0 @[26rem]:not-sr-only"><Badge variant="success">Done</Badge></span>
                )}
                {activeArea.data.waitingCount > 0 && !story && !areaNodes.some((areaNode) => areaNode.id === activeArea.id) && (
                  <span className="sr-only shrink-0 @[26rem]:not-sr-only"><Badge variant="warning">{waitingText(activeArea.data.waitingCount)}</Badge></span>
                )}
                {activeArea.data.kind !== 'work' && activeArea.data.kind !== 'questions' && !storyHasSteps && (
                  <span className="sr-only shrink-0 whitespace-nowrap text-[12.5px] text-muted-foreground @[34rem]:not-sr-only @[34rem]:inline">
                    {activeArea.data.kind === 'files'
                      ? formatWorkspaceFileCounts(activeArea.data).join(' · ')
                      : stepsText(activeArea.data)}
                  </span>
                )}
                {activeArea.data.about && (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    className="nodrag nopan min-h-[24px] max-w-[14rem] min-w-0 shrink gap-1 text-[12.5px] font-medium"
                    data-testid="board-about-button"
                    aria-label={`About: ${activeArea.data.about.title}`}
                    title={`About: ${activeArea.data.about.title}`}
                    onClick={(event) => goAbout(event.currentTarget)}
                  >
                    <span className="truncate">About: {activeArea.data.about.title}</span>
                  </Button>
                )}
                <div className="ml-auto flex shrink-0 items-center gap-0.5 @[34rem]:gap-1">
                  {!isStepless(activeArea.data.kind) && !readOnly && (
                    <>
                      <IconButton
                        label="Add a step"
                        variant="outline"
                        size="sm"
                        icon={<ListPlus aria-hidden="true" />}
                        className="nodrag nopan cursor-pointer @[44rem]:hidden"
                        data-testid="area-add-step-icon"
                        onClick={() => {
                          changePlanMutation.beginAdd();
                          setAreaAddStepOpen(true);
                          setAreaAddStepError(null);
                        }}
                      />
                      <Button
                        size="sm"
                        variant="outline"
                        data-testid="area-add-step-button"
                        title="Add a step"
                        aria-label="Add a step"
                        className="nodrag nopan hidden min-h-[24px] cursor-pointer gap-1.5 px-2.5 text-[12.5px] font-medium @[44rem]:inline-flex"
                        onClick={() => {
                          changePlanMutation.beginAdd();
                          setAreaAddStepOpen(true);
                          setAreaAddStepError(null);
                        }}
                      >
                        <Plus className="size-4" aria-hidden="true" />
                        <span className="sr-only">+ </span>
                        <span>Step</span>
                      </Button>
                    </>
                  )}
                  {codeButton(true)}
                  {activeArea.data.kind !== 'files' && activeArea.data.kind !== 'questions' && noteButton(activeArea.id, true)}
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
                </div>
              </div>
              </header>
              {areaAddStepOpen && (
                <div data-testid="area-add-step-panel" className="border-b border-border bg-card px-3 py-2">
                  <form
                    data-testid="area-add-step-form"
                    className="flex flex-wrap items-center gap-2"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const step = areaAddStepText.trim();
                      if (!step || changePlanMutation.isPending || areaSubmittingRef.current) return;
                      areaSubmittingRef.current = true;
                      setAreaAddStepError(null);
                      try {
                        const cpKey = activeArea.checkpointKey ?? (activeArea.data.kind === 'checkpoint' ? activeArea.id.replace(/^area:checkpoint:|^checkpoint:/, '') : undefined);
                        await changePlanMutation.mutateAsync({
                          type: 'add',
                          step,
                          ...(cpKey ? { checkpoint: cpKey } : {}),
                        });
                        setAreaAddStepText('');
                        setAreaAddStepOpen(false);
                      } catch (err) {
                        setAreaAddStepError(err instanceof Error ? err.message : 'Could not add step.');
                      } finally {
                        areaSubmittingRef.current = false;
                      }
                    }}
                  >
                    <Input
                      autoFocus
                      data-testid="area-add-step-input"
                      aria-label="New step description"
                      placeholder={`Add step to ${activeArea.data.title}…`}
                      value={areaAddStepText}
                      onChange={(e) => setAreaAddStepText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          e.preventDefault();
                          setAreaAddStepOpen(false);
                          setAreaAddStepText('');
                          setAreaAddStepError(null);
                        }
                      }}
                      className="min-h-[28px] h-7 flex-1 text-[12.5px] px-2.5 py-1 min-w-[200px]"
                    />
                    <Button
                      size="xs"
                      type="submit"
                      data-testid="area-add-step-submit"
                      disabled={changePlanMutation.isPending || !areaAddStepText.trim()}
                      className="min-h-[24px] text-[12.5px] px-3 cursor-pointer"
                    >
                      {changePlanMutation.isPending ? 'Adding…' : 'Add'}
                    </Button>
                    <Button
                      size="xs"
                      type="button"
                      variant="ghost"
                      data-testid="area-add-step-cancel"
                      onClick={() => {
                        setAreaAddStepOpen(false);
                        setAreaAddStepText('');
                        setAreaAddStepError(null);
                      }}
                      className="min-h-[24px] text-[12.5px] px-2.5 cursor-pointer"
                    >
                      Cancel
                    </Button>
                    {areaAddStepError && <p role="alert" className="w-full text-[12.5px] text-destructive">{areaAddStepError}</p>}
                  </form>
                </div>
              )}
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
                        /> : <ReactFlow
                          id="board-area-flow"
                          className="board-flow board-flow-rows"
                          proOptions={{ hideAttribution: true }}
                          aria-label="Board card. Press a step, a folded row or a plus button to open that row."
                          tabIndex={0}
                          nodes={areaNodes}
                          edges={areaEdges}
                          onNodeMouseEnter={(_event, node) => lightAreaEdges({ pointed: node.id })}
                          onNodeMouseLeave={() => lightAreaEdges({ pointed: null })}
                          nodeTypes={AREA_NODE_TYPES}
                          defaultEdgeOptions={EDGE_OPTIONS}
                          defaultViewport={areaView()}
                          panOnDrag={false}
                          panOnScroll={false}
                          zoomOnScroll={false}
                          zoomOnPinch={false}
                          preventScrolling={false}
                          connectionMode={ConnectionMode.Loose}
                          onInit={(instance) => {
                            areaFlow.current = instance;
                            setAreaInstance(instance);
                          }}
                          onPaneClick={() => setThreadSelectedId(null)}
                          onNodeClick={(event, node) => {
                            const target = event.target as HTMLElement | null;
                            if (target?.closest('button, a, input, textarea, select')) return;
                            const nodeEl = target?.closest('.react-flow__node') ?? event.currentTarget;
                            if (hasDragSelection(nodeEl, event)) return;
                            if (!['fold', 'more', 'pager'].includes(node.type ?? '')) {
                              setThreadSelectedId((curr) => (curr === node.id ? null : node.id));
                            }
                          }}
                          nodesDraggable={false}
                          nodesConnectable={false}
                          nodesFocusable={false}
                          edgesFocusable={false}
                          elementsSelectable={false}
                          deleteKeyCode={null}
                          panActivationKeyCode={null}
                          selectionKeyCode={null}
                          multiSelectionKeyCode={null}
                          zoomActivationKeyCode={null}
                          disableKeyboardA11y
                          zoomOnDoubleClick={false}
                          minZoom={READABLE_ZOOM}
                          maxZoom={READABLE_ZOOM}
                          attributionPosition="bottom-center"
                        >
                          <Background variant={BackgroundVariant.Dots} gap={20} size={1.5} />
                        </ReactFlow>}
                       </CommitNotesContext>
                      </BoardReadingContext>
                    </BoardActionsContext>
                  </div>
                </div>
                {reader && (
                  <BoardReader
                    workspaceId={workspaceId}
                    workspacePath={workspacePath}
                    target={reader.target}
                    request={reader.request}
                    layout={layout}
                    onLayout={changeLayout}
                    covers={areaDock.covers}
                    width={areaDock.width}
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
                )}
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
        pressedLink.current = event.target instanceof Element ? event.target.closest<HTMLElement>('a, button[data-markdown-image]') : null;
      }}
    >
      {notices}
      {active && planView?.store === 'database' && <PlanDraftNotice key={workspaceId} workspace={workspaceId} connected={connected || !visible} readOnly={readOnly} />}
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
      <NoteDialog
        open={createNoteOpen}
        onOpenChange={(open) => {
          if (!open) addRequest.current = null;
          setCreateNoteOpen(open);
        }}
        defaultAreaId={createNoteDefaults.areaId}
        defaultStepKey={createNoteDefaults.stepKey}
        areas={availableAreas}
        onSave={async (newNote) => {
          return addNote({
            title: newNote.title ?? '',
            body: newNote.body,
            pinned: newNote.pinned,
            area: newNote.area ?? undefined,
            step: newNote.step ?? undefined,
          });
        }}
      />
      <NoteDialog
        open={editingNote !== null}
        onOpenChange={(open) => {
          if (!open) {
            setEditingNote(null);
            if (noteConflictSeen.current) {
              noteConflictSeen.current = false;
              void queryClient.invalidateQueries({ queryKey: boardKey(workspaceId) });
            }
          }
        }}
        note={editingNote}
        areas={availableAreas}
        onSave={async (updates) => (editingNote ? updateNote(editingNote.id, updates, editingNote.dbId) : false)}
      />
    </div>
  );
}
