import { useState, useMemo, useEffect, useCallback, useRef, type CSSProperties, type ReactNode } from 'react';
import {
  Menu as MenuIcon,
  FolderGit2,
  Boxes,
  Settings as SettingsIcon,
  BookOpen,
  Plus,
  Sun,
  Moon,
  Search,
  ChevronDown,
  ArrowUpDown,
  Check,
  Activity,
  History,
  PanelLeftClose,
  PanelLeftOpen,
  Pin,
  RefreshCw,
  X,
  type LucideIcon,
} from 'lucide-react';
import {
  IconButton, Menu, MenuItem, MenuPopup, MenuTrigger, Sheet, SheetPopup, SheetTitle, SheetTrigger,
  Tooltip, TooltipPopup, TooltipTrigger, useIsMobile, useMediaQuery,
} from '../design/index.js';
import { ContextSpaceIcon } from '../components/icons/ContextSpaceIcon.js';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { cn } from '../lib/utils.js';
import { useClockTick } from '../lib/useClockTick.js';
import { BRAND_NAME, GITHUB_REPO_URL } from '../brand.js';
import { HOME_LABEL } from '../features/workspace-shell/destinations.js';
import { workspaceTitle } from '../features/overview/workspaceTitle.js';
import type { WorktreeTitleOverride } from '../features/worktrees/worktreeStore.js';
import { QuickSwitch, QuickSwitchField } from './QuickSwitch.js';
import { openQuickSwitch } from './quickSwitchEvents.js';
import { useTheme, COLOR_THEMES } from './ThemeProvider.js';
import { useFloatingChat } from '../features/chat/floatingChatStore.js';
import { useChatThreads } from '../features/chat/useChatThreads.js';
import { shouldReadThreads } from '../features/chat/chatThreads.js';
import { activityNotes, useSessionActivity } from '../features/chat/sessionActivity.js';
import { ActivityDots } from '../features/chat/ActivityDots.js';
import { cycleKeysLabel, isApplePlatform, jumpKeyLabel, sessionModifierName } from '../features/workspace-shell/sessionShortcuts.js';
import { sessionInitials } from '../features/workspace-shell/sessionInitials.js';
import { focusSessionLink, sessionToFocusAfterClose } from '../features/workspace-shell/sessionFocus.js';
import { chatPath, parseWorkspacePath } from '../features/chat/chatRoute.js';
import { workspacePlaceStatus, workspaceSwitchPath, type WorkspacePlaces } from '../features/workspace-shell/workspacePlaces.js';
import { useChatAttention, useWindowAttentive } from '../features/chat/useChatAttention.js';
import { useNeedsYou, waitingQuestionCount } from '../features/overview/needsYou.js';
import { useLiveSessions } from '../features/chat/useLiveSessions.js';
import { liveText, runningFirst } from '../features/chat/liveSessions.js';
import { LiveDot, LiveMarker } from '../features/chat/LiveMarker.js';
import type { Feature, WorkspaceStatus } from '../types.js';
import { RepositoriesPanel, RepositoriesToggle } from './WorkspaceRepositories.js';
import { SidebarResizeHandle } from './SidebarResizeHandle.js';
import { hasUnpreparedRepo } from '../features/worktrees/normalizeWorktrees.js';
import { normalizeWorktreeGroups } from '../features/worktrees/normalizeWorktrees.js';
import { hasBranchDrift } from '../features/worktrees/branchDrift.js';
import { PrepareRepoDialog } from '../features/worktrees/PrepareRepoDialog.js';
import { useWorkspaceRepositories } from '../lib/api/queries.js';
import { useWorktreeNavigationState } from '../features/worktrees/worktreeStore.js';
import { useSidebarWidth } from '../features/worktrees/sidebarWidth.js';
import { isArchivedWorkspace, recentWorkspaces, sortWorkspaces, workspacesForList, type WorkspaceSortOption } from './workspaceList.js';
import { isTypingTarget } from './typingTarget.js';
import { isCodeWindowOpen } from '../features/workspace-shell/codeWindowOpen.js';

const NO_PLACES: WorkspacePlaces = new Map();

interface NavItem {
  label: string;
  description: string;
  to: string;
  icon: LucideIcon;
  match: (p: string) => boolean;
}

const SETUP_ITEMS: NavItem[] = [
  { label: 'Skills & agents', description: 'Assistant instructions and defaults', to: '/skills', icon: Boxes, match: (p) => p.startsWith('/skills') || p.startsWith('/agents') },
];

/** Whatever is open as a modal that `z` must not act behind: a native dialog (Jump to), an expanded view (aria-modal), a Base UI dialog or alert dialog popup, or any sheet popup. The sidebar's own sheet matches too; the `z` handler skips this check while that sheet is open, since `z` closes it. */
const OPEN_MODAL = 'dialog[open], [aria-modal="true"], [data-slot$="dialog-popup"], [data-slot="sheet-popup"]';

export interface AppSidebarProps {
  appVersion: string;
  workspaces?: Feature[];
  workspaceStatuses?: Record<string, WorkspaceStatus>;
  places?: WorkspacePlaces;
  workspacesLoading?: boolean;
  activeWsId?: string | null;
  /** Told when a workspace is chosen, so the sheet can close. The links go to their own addresses; this does not navigate. */
  onSelectWorkspace?: (id: string) => void;
  /** Checks for a new version on request; updates never install without confirmation. */
  onCheckForUpdates?: () => void;
  checkingForUpdates?: boolean;
  /** The update dot with its popover, shown beside the version while a new version waits. */
  updateNotice?: ReactNode;
  /** The update failed: the phone's menu button names it and shows the warning colour. */
  updateFailed?: boolean;
  initialSearch?: string;
  customTitles?: Record<string, WorktreeTitleOverride>;
  /** The content is already inside the phone's own sheet: the full list, with no rail, no pin and no `z`. */
  inSheet?: boolean;
}

function SidebarContents({
  appVersion,
  workspaces = [],
  workspaceStatuses = {},
  places = NO_PLACES,
  workspacesLoading = false,
  activeWsId = null,
  onSelectWorkspace,
  onCheckForUpdates,
  checkingForUpdates = false,
  updateNotice,
  initialSearch = '',
  customTitles,
  inSheet = false,
}: AppSidebarProps) {
  const { pathname } = useLocation();
  const titleOf = (workspace: Feature) => workspaceTitle(workspace, customTitles?.[workspace.branchName]?.title);
  const { theme, setTheme, colorTheme, setColorTheme } = useTheme();
  const { openTabs, removeTab, openCli } = useFloatingChat();
  const apple = useMemo(() => isApplePlatform(), []);
  const modifierName = sessionModifierName(apple);

  const currentWsId = parseWorkspacePath(pathname)?.workspace ?? activeWsId;
  const getSwitchRoute = (workspace: Pick<Feature, 'branchName' | 'archivedAt'>) => workspaceSwitchPath(workspace, pathname, places);
  const isWorkspaceRoute = Boolean(currentWsId);

  const activeWorkspace = useMemo(() => {
    if (!currentWsId) return null;
    return workspaces.find((w) => w.branchName === currentWsId || w.id === currentWsId) || null;
  }, [workspaces, currentWsId]);

  // The active workspace's repositories are folded away until asked for. Nothing opens them by itself: when one needs
  // preparing for editing, the icon says so with a dot.
  const [repositoriesOpen, setRepositoriesOpen] = useState(false);
  const activeBranch = activeWorkspace?.branchName;
  useEffect(() => { setRepositoriesOpen(false); }, [activeBranch]);

  // Closing a session from the list hands keyboard focus to its neighbour, so it is not dropped on the page.
  const closeSession = useCallback((branchName: string) => {
    const next = sessionToFocusAfterClose(openTabs, branchName);
    if (activeWorkspace?.branchName === branchName || activeWorkspace?.id === branchName) {
      setRepositoriesOpen(false);
    }
    removeTab(branchName);
    if (next) requestAnimationFrame(() => focusSessionLink(next));
  }, [openTabs, removeTab, activeWorkspace?.branchName, activeWorkspace?.id]);
  const closeOnDelete = useCallback((event: React.KeyboardEvent, branchName: string) => {
    if (event.key !== 'Delete') return;
    event.preventDefault();
    closeSession(branchName);
  }, [closeSession]);
  // Where a CLI is running, for the markers and status lines.
  const { live: liveSessions, now: liveNow } = useLiveSessions();
  // What the browser's terminals report that the server cannot: stopped or disconnected, and output nobody has seen.
  const activity = useSessionActivity();
  // What each AI is waiting for: the first line of its question, until it is answered.
  const { open: openQuestions } = useChatAttention();
  const questions = useMemo(() => new Map(openQuestions.map((request) => [request.workspaceId, request.message.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? ''] as const)), [openQuestions]);
  const questionOf = (workspace: Feature) => workspace.archivedAt
    ? undefined
    : questions.get(workspace.branchName) ?? questions.get(workspace.id);
  // The plan questions that wait, as the Overview cards count them (one shared request with the Overview), read while
  // the window is being looked at, and again as soon as a chat question comes or goes, so both count it together.
  const windowAttentive = useWindowAttentive();
  const activeIds = useMemo(() => workspaces.filter((workspace) => !workspace.archivedAt).map((workspace) => workspace.branchName), [workspaces]);
  const needs = useNeedsYou(activeIds, { enabled: windowAttentive });
  const questionCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const { workspaceId } of openQuestions) counts.set(workspaceId, (counts.get(workspaceId) ?? 0) + 1);
    for (const workspace of needs.data?.workspaces ?? []) {
      counts.set(workspace.workspaceId, Math.max(counts.get(workspace.workspaceId) ?? 0, waitingQuestionCount(workspace)));
    }
    return counts;
  }, [openQuestions, needs.data]);
  const now = useClockTick();
  const statusOf = (branch: string, id = branch) => workspacePlaceStatus(
    places.get(branch), questionCounts.get(branch) ?? questionCounts.get(id) ?? 0,
    liveSessions.get(branch)?.state === 'working' || liveSessions.get(id)?.state === 'working', now,
  );

  const [search, setSearch] = useState(initialSearch);
  const [sortBy, setSortBy] = useState<WorkspaceSortOption>('opened-desc');
  const [visibleWorkspaceCount, setVisibleWorkspaceCount] = useState(30);
  // Archived workspaces are records, listed separately so they stay out of the way. The list follows the workspace on
  // screen: opening an archived record shows the archived list, and going to an active workspace, or to any page that
  // is not a workspace, shows the active one, so the way back never depends on a toggle the person set earlier and forgot.
  const onScreenArchived = isArchivedWorkspace(activeWorkspace);
  const [showArchived, setShowArchived] = useState(onScreenArchived);
  useEffect(() => {
    setShowArchived(onScreenArchived);
    setVisibleWorkspaceCount(30);
  }, [activeBranch, onScreenArchived]);
  const archivedCount = useMemo(() => workspaces.filter((w) => w.archivedAt).length, [workspaces]);
  const activeCount = workspaces.length - archivedCount;
  const [sessionsExpanded, setSessionsExpanded] = useState(true);
  const [workspacesExpanded, setWorkspacesExpanded] = useState(true);
  const prevSearchRef = useRef(search);
  useEffect(() => {
    const prev = prevSearchRef.current.trim();
    const curr = search.trim();
    if (curr && curr !== prev) {
      setSessionsExpanded(true);
      setWorkspacesExpanded(true);
    }
    prevSearchRef.current = search;
  }, [search]);
  const isSessionsListOpen = sessionsExpanded;
  const isWorkspacesListOpen = workspacesExpanded;
  const [appearanceExpanded, setAppearanceExpanded] = useState(false);

  // A wide desktop starts with the list docked. The person can collapse it to the rail, where it opens over the
  // page as a sheet. A narrow window (split screen, 200% zoom) always uses the sheet.
  const { isDocked, setDocked } = useWorktreeNavigationState();
  const narrow = !useMediaQuery('(min-width: 1000px)');
  const docked = !inSheet && isDocked && !narrow;
  const railShown = !inSheet && !docked;
  const [sheetOpen, setSheetOpen] = useState(false);
  const railButton = useRef<HTMLButtonElement>(null);
  // Where focus goes back to when the sheet closes: whatever opened it, else the rail's button.
  const sheetOpener = useRef<HTMLElement | null>(null);
  const openSheet = useCallback(() => {
    sheetOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setSheetOpen(true);
  }, []);
  const closeSheet = useCallback(() => setSheetOpen(false), []);
  useEffect(() => { setSheetOpen(false); }, [pathname]);
  // A sheet left open while the list docked (another tab, or a window that grew) must not come back when it undocks.
  useEffect(() => { if (docked) setSheetOpen(false); }, [docked]);
  const sheetFinalFocus = useCallback(() => {
    const opener = sheetOpener.current;
    return opener && opener.isConnected && opener !== document.body ? opener : railButton.current;
  }, []);
  const dock = useCallback(() => {
    setDocked(true);
    setSheetOpen(false);
    requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-sidebar-undock]')?.focus());
  }, [setDocked]);
  const undock = useCallback(() => {
    setDocked(false);
    requestAnimationFrame(() => railButton.current?.focus());
  }, [setDocked]);
  // The width the person dragged it to. The rail and the phone's sheet keep their own, so it applies to the docked sidebar and the sheet.
  const { width: sidebarWidth, setWidth: setSidebarWidth, reset: resetSidebarWidth } = useSidebarWidth();
  const [resizingSidebar, setResizingSidebar] = useState(false);

  // The sidebar is the only place that shows what each open chat is working on, so it reads that: while the full list
  // is showing, docked or open as a sheet (the rail shows no summaries), and the window is being looked at. A closed
  // sheet is not mounted.
  const chatThreads = useChatThreads(workspaces, shouldReadThreads({ sidebarExpanded: !railShown || sheetOpen, windowAttentive }));

  const liveRepositories = useWorkspaceRepositories(activeWorkspace?.branchName ?? null);
  const [preparingRepo, setPreparingRepo] = useState<string | null>(null);
  const repoGroups = useMemo(() => {
    if (!activeWorkspace) return [];
    return normalizeWorktreeGroups(activeWorkspace, workspaceStatuses[activeWorkspace.branchName], liveRepositories.data);
  }, [activeWorkspace, workspaceStatuses, liveRepositories.data]);
  const needsPreparing = !activeWorkspace?.archivedAt && hasUnpreparedRepo(repoGroups);
  const branchChanged = !activeWorkspace?.archivedAt && hasBranchDrift(repoGroups);

  // Keyboard shortcut (Z or [): on the rail it opens or closes the sheet, and on the docked sidebar it undocks it.
  useEffect(() => {
    if (inSheet) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      // A letter typed into a field, or used to pick an option in a select, is not the shortcut.
      if (isTypingTarget(e.target)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      // While the Board's reader is open, [ and ] move through its cards: they are not the sidebar's
      if (e.key === '[' && (document.querySelector('[data-board-reader]') || isCodeWindowOpen())) return;
      if (e.key === 'z' || e.key === 'Z' || e.key === '[') {
        // Not behind a modal, whatever the mode: undocking there would move focus behind it, and a sheet would open invisible.
        if (!sheetOpen && document.querySelector(OPEN_MODAL)) return;
        if (docked) undock();
        else if (sheetOpen) closeSheet();
        else openSheet();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [inSheet, docked, sheetOpen, undock, openSheet, closeSheet]);

  const listedWorkspaces = useMemo(() => workspacesForList(workspaces, showArchived, search, customTitles), [workspaces, showArchived, search, customTitles]);
  const filteredWorkspaces = useMemo(
    () => sortWorkspaces(listedWorkspaces, sortBy, places, workspaceStatuses, customTitles),
    [listedWorkspaces, sortBy, places, workspaceStatuses, customTitles],
  );
  const recent = search.trim() ? [] : recentWorkspaces(listedWorkspaces, places, 8);

  const filteredOpenTabs = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return openTabs;
    return openTabs.filter((tab) => {
      const ws = workspaces.find((w) => w.branchName === tab || w.id === tab);
      const label = ws ? workspaceTitle(ws, customTitles?.[ws.branchName]?.title) : tab;
      const desc = ws?.description ?? '';
      const repos = ws?.repos?.join(' ') ?? '';
      return `${label} ${ws?.name ?? ""} ${tab} ${desc} ${repos}`.toLowerCase().includes(q);
    });
  }, [openTabs, search, workspaces, customTitles]);

  const otherWorkspaces = useMemo(() => {
    return filteredWorkspaces.filter((w) => !openTabs.includes(w.branchName) && !openTabs.includes(w.id));
  }, [filteredWorkspaces, openTabs]);

  const shownWorkspaces = (sortBy === 'opened-desc' ? otherWorkspaces : runningFirst(otherWorkspaces, liveSessions))
    .slice(0, visibleWorkspaceCount);

  const linkClass = (active: boolean) =>
    cn(
      'flex items-center gap-2 rounded-md px-2 py-1.5 text-xs font-medium transition-colors cursor-pointer',
      active ? 'bg-primary/10 text-primary font-semibold' : 'text-muted-foreground hover:bg-accent hover:text-foreground',
    );

  const sortLabelMap: Record<WorkspaceSortOption, string> = {
    'opened-desc': 'Recently opened',
    'created-desc': 'Newest',
    'created-asc': 'Oldest',
    'changes-desc': 'Changes',
    'name-asc': 'A–Z',
    'repos-desc': 'Repos',
  };

  // ─── RAIL (56px / w-14) ─────────────────────────
  const rail = (
      <aside key="rail" data-sidebar="rail" className="context-sidebar flex w-14 shrink-0 flex-col border-r border-border bg-card select-none h-screen overflow-hidden transition-[width] duration-200 items-center py-3 justify-between z-30">
        {/* Top Icons */}
        <div className="flex flex-col items-center gap-3 w-full">
          <Link to="/overview" aria-label={`${BRAND_NAME} ${HOME_LABEL}`} title={`${BRAND_NAME} v${appVersion}`}>
            <ContextSpaceIcon size={24} className="rounded-md shadow-xs hover:scale-105 transition-transform" />
          </Link>
          {updateNotice}

          <button
            type="button"
            onClick={openQuickSwitch}
            aria-label="Jump to a workspace"
            title={`Jump to… (${apple ? '⌘' : 'Ctrl '}K)`}
            aria-keyshortcuts="Control+k Meta+k"
            className="p-2 rounded-lg text-muted-foreground hover:text-foreground hover:bg-accent transition-colors cursor-pointer"
          >
            <Search size={16} />
          </button>

          <NavLink
            to="/overview"
            aria-label={HOME_LABEL}
            title={HOME_LABEL}
            className={({ isActive }) =>
              cn(
                'p-2 rounded-lg transition-colors cursor-pointer',
                isActive ? 'bg-primary/15 text-primary' : 'text-muted-foreground hover:text-foreground hover:bg-accent'
              )
            }
          >
            <Activity size={16} />
          </NavLink>

          <NavLink
            to="/new"
            aria-label="Start new work"
            title="Start new work"
            className="p-2 rounded-lg text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
          >
            <Plus size={16} />
          </NavLink>

          {/* Open Sessions Stack */}
          {openTabs.length > 0 && (
            <>
              <div className="my-1 w-6 border-t border-border/60" />
              {/* The top padding gives each tile's close button, which sits over the tile's corner, room above the first tile. */}
              <div className="-mt-3 flex flex-col items-center gap-3 overflow-y-auto no-scrollbar max-h-[calc(100vh-230px)] w-full px-2 pt-3" role="group" aria-label="Open sessions">
                {openTabs.map((tab, idx) => {
                  const ws = workspaces.find((w) => w.branchName === tab || w.id === tab);
                  const isSelected = currentWsId === tab || activeWsId === tab;
                  const live = liveSessions.get(tab);
                  const question = questions.get(tab);
                  const st = workspaceStatuses[tab];
                  const hasChanges = Boolean(st && st.changedFiles > 0);
                  const label = ws ? workspaceTitle(ws, customTitles?.[ws.branchName]?.title) : tab;
                  const shortcutNum = idx < 9 ? idx + 1 : null;
                  const notes = activityNotes(activity[tab]).map((note) => `, ${note.toLowerCase()}`).join('');

                  return (
                    <div key={`rail-${tab}`} className="group relative flex items-center justify-center w-full">
                      {isSelected && (
                        <span
                          className="absolute -left-2 top-1.5 bottom-1.5 w-1 rounded-r-full bg-primary z-20"
                          aria-hidden="true"
                        />
                      )}
                      <Tooltip>
                        <TooltipTrigger render={
                          <Link
                            to={getSwitchRoute(ws ?? { branchName: tab })}
                            onClick={() => onSelectWorkspace?.(tab)}
                            onKeyDown={(event) => closeOnDelete(event, tab)}
                            data-sidebar-session={tab}
                            aria-keyshortcuts="Delete"
                            aria-current={isSelected ? 'page' : undefined}
                            aria-label={`Open session: ${label}${isSelected ? ' (active)' : ''}${shortcutNum ? ` (${modifierName}+${shortcutNum})` : ''}${notes}`}
                            className={cn(
                              'relative flex size-9 shrink-0 items-center justify-center rounded-lg text-xs font-semibold tracking-tight transition-colors cursor-pointer',
                              isSelected
                                ? 'bg-primary text-primary-foreground shadow-sm z-10'
                                : 'bg-muted/50 text-muted-foreground hover:text-foreground hover:bg-accent border border-transparent'
                            )}
                          />
                        }>
                          <span aria-hidden="true">{sessionInitials(label)}</span>
                          <ActivityDots activity={activity[tab]} announce={false} className="absolute bottom-1 right-1" />
                          {question !== undefined ? (
                            <span className="absolute top-1 right-1 size-2 rounded-full bg-[var(--state-needs)] animate-pulse" title="Waiting for your input" />
                          ) : live ? (
                            <span className="absolute top-1 right-1">
                              <LiveDot state={live.state} title={liveText(live, liveNow)} />
                            </span>
                          ) : hasChanges ? (
                            <span className="absolute top-1 right-1 size-1.5 rounded-full bg-warning-foreground" title={`${st!.changedFiles} changed files`} />
                          ) : null}
                        </TooltipTrigger>
                        <TooltipPopup side="right" sideOffset={12} className="max-w-64">
                          <span className="block wrap-anywhere font-semibold">{label}</span>
                          <span className="block text-muted-foreground">{statusOf(ws?.branchName ?? tab, ws?.id)}</span>
                        </TooltipPopup>
                      </Tooltip>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          closeSession(tab);
                        }}
                        aria-label={`Close session ${label}`}
                        title={`Close session ${label}`}
                        className={cn(
                          'group/close absolute -left-2 -top-3 z-20 grid size-6 place-items-center rounded-full text-muted-foreground transition-opacity hover:text-destructive focus-visible:opacity-100 focus-visible:outline-none group-hover:opacity-100 group-focus-within:opacity-100 cursor-pointer',
                          isSelected ? 'opacity-90' : 'opacity-0'
                        )}
                      >
                        {/* The button is 24 px for the pointer; the circle you see stays small. */}
                        <span className="grid size-4 place-items-center rounded-full border border-border bg-card shadow-xs group-focus-visible/close:ring-2 group-focus-visible/close:ring-ring group-focus-visible/close:ring-offset-1 group-focus-visible/close:ring-offset-card"><X size={10} aria-hidden="true" /></span>
                      </button>
                    </div>
                  );
                })}
              </div>
            </>
          )}

          {/* The workspace on screen when it is not one of the open sessions (archived, or its chat was closed). It sits
              after them, so showing it never moves a session. */}
          {isWorkspaceRoute && activeWorkspace && !openTabs.includes(activeWorkspace.branchName) && !openTabs.includes(activeWorkspace.id) && (
            <>
              <div className="my-1 w-6 border-t border-border/60" />
              <div className="relative flex items-center justify-center w-full">
                <span
                  className="absolute -left-2 top-1.5 bottom-1.5 w-1 rounded-r-full bg-primary z-20"
                  aria-hidden="true"
                />
                <Tooltip>
                  <TooltipTrigger
                    type="button"
                    onClick={openSheet}
                    aria-label={`Active Workspace: ${titleOf(activeWorkspace)} (Click to show workspaces)`}
                    className="relative flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary text-xs font-semibold tracking-tight text-primary-foreground shadow-sm transition-colors cursor-pointer"
                  >
                    <span aria-hidden="true">{sessionInitials(titleOf(activeWorkspace))}</span>
                    {(workspaceStatuses[activeWorkspace.branchName]?.changedFiles ?? 0) > 0 && (
                      <span className="absolute top-1 right-1 size-1.5 rounded-full bg-warning-foreground animate-pulse" />
                    )}
                  </TooltipTrigger>
                  <TooltipPopup side="right" sideOffset={12} className="max-w-64">
                    <span className="block wrap-anywhere font-semibold">{titleOf(activeWorkspace)}</span>
                    <span className="block text-muted-foreground">{statusOf(activeWorkspace.branchName, activeWorkspace.id)}</span>
                  </TooltipPopup>
                </Tooltip>
              </div>
            </>
          )}
        </div>

        {/* Bottom: theme, and the full list */}
        <div className="flex flex-col items-center gap-2">
          <button
            type="button"
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            className="p-2 rounded-lg text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
          >
            {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
          </button>

          <button
            ref={railButton}
            type="button"
            onClick={sheetOpen ? closeSheet : openSheet}
            aria-label="Show workspaces (z)"
            title="Show workspaces (z)"
            aria-keyshortcuts="z ["
            aria-haspopup="dialog"
            aria-expanded={sheetOpen}
            className="p-2 rounded-lg text-muted-foreground hover:text-primary hover:bg-primary/10 border border-border/50 transition-colors cursor-pointer"
          >
            <PanelLeftOpen size={16} />
          </button>
        </div>
      </aside>
  );

  // ─── THE FULL LIST (256px by default, w-64; the person can drag it wider): docked beside the page, or in the sheet ──
  const fullSidebar = (
    <aside
      key="full"
      data-sidebar="full"
      className={cn(
        'context-sidebar flex flex-col bg-card select-none overflow-hidden',
        railShown
          ? 'h-full w-full'
          : 'w-[min(var(--sidebar-width,16rem),45vw)] shrink-0 border-r border-border h-screen',
        // It follows the pointer while dragged, and eases only when it changes any other way.
        docked && !resizingSidebar && 'transition-[width] duration-200',
      )}
      style={docked ? ({ '--sidebar-width': `${sidebarWidth}px` } as CSSProperties) : undefined}
    >
      {/* Top Header */}
      <div className="flex h-11 items-center justify-between px-3 border-b border-border/60">
        <Link to="/overview" className="flex items-center gap-2 group">
          <ContextSpaceIcon size={22} className="rounded-md shadow-xs transition-transform duration-200 group-hover:scale-105" />
          <span className="text-xs font-bold tracking-tight text-foreground group-hover:text-primary transition-colors">
            {BRAND_NAME}
          </span>
        </Link>
        <span className="flex items-center gap-0.5">
          <span className="text-xs font-mono text-muted-foreground">v{appVersion}</span>
          {updateNotice}
          {onCheckForUpdates && (
            <IconButton label="Check for updates" icon={<RefreshCw className={checkingForUpdates ? 'animate-spin' : undefined} />} disabled={checkingForUpdates} onClick={onCheckForUpdates} className="text-muted-foreground" />
          )}
        </span>
      </div>

      {/* Main Content Area */}
      <div className="flex-1 overflow-y-auto custom-scrollbar p-2 flex flex-col gap-2">
        {(
          /* ─── WORKSPACE LIST ─────────────────────────────────────────────
             Always shown, on a workspace page too, so moving between workspaces never
             means going back first. The active one is marked, and its repositories and
             branches are one disclosure away instead of replacing the list. */
          <div className="flex flex-col gap-2 min-w-0">
            <QuickSwitchField />

            {/* Top Nav Actions */}
            <div className="flex flex-col gap-0.5">
              <NavLink to="/overview" aria-label={HOME_LABEL} className={({ isActive }) => linkClass(isActive)}>
                <Activity size={14} />
                <span className="min-w-0"><span className="block">{HOME_LABEL}</span><span className="block text-xs font-normal text-muted-foreground">Pick up where you left off</span></span>
              </NavLink>
              <NavLink to="/new" aria-label="New workspace" className={({ isActive }) => linkClass(isActive)}>
                <Plus size={14} />
                <span className="min-w-0"><span className="block">New workspace</span><span className="block text-xs font-normal text-muted-foreground">Start a task with your repos</span></span>
              </NavLink>
            </div>

            {recent.length > 0 && (
              <section aria-label="Recent workspaces" className="border-t border-border/60 pt-2">
                <h2 className="px-2 pb-1 text-xs font-semibold text-muted-foreground">Recent</h2>
                <ul className="space-y-0.5">
                  {recent.map((workspace) => {
                    const name = titleOf(workspace);
                    const selected = currentWsId === workspace.branchName || currentWsId === workspace.id;
                    return (
                      <li key={workspace.branchName}>
                        <Link
                          to={questionOf(workspace) !== undefined ? chatPath(workspace.branchName) : getSwitchRoute(workspace)}
                          onClick={() => onSelectWorkspace?.(workspace.branchName)}
                          aria-current={selected ? 'page' : undefined}
                          className={cn('block min-h-6 rounded-md px-2 py-1.5 hover:bg-accent', selected && 'bg-primary/10')}
                        >
                          <span className="line-clamp-2 wrap-anywhere text-sm font-medium leading-snug" title={name}>{name}</span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {name !== workspace.branchName && <><span className="font-mono" title={workspace.branchName}>{workspace.branchName}</span>{' · '}</>}
                            {statusOf(workspace.branchName, workspace.id)}
                          </span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}

            {/* Filter Search & Sort */}
            <div className="pt-2 border-t border-border/60">
              <div className="flex items-center gap-1 mb-1">
                <div className="relative flex-1">
                  <Search size={11} className="absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none z-10" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => { setSearch(e.target.value); setVisibleWorkspaceCount(30); }}
                    placeholder="Filter..."
                    className="w-full rounded-md border border-border/60 bg-muted/30 pl-6 pr-6 py-1 text-xs text-foreground placeholder:text-muted-foreground/60 focus:bg-background focus:outline-hidden focus:ring-1 focus:ring-primary"
                  />
                  {search && (
                    <button
                      type="button"
                      onClick={() => setSearch('')}
                      className="absolute right-0 top-1/2 grid size-6 -translate-y-1/2 place-items-center text-xs text-muted-foreground hover:text-foreground cursor-pointer"
                      aria-label="Clear filter"
                    >
                      ✕
                    </button>
                  )}
                </div>

                <Menu>
                  <MenuTrigger
                    aria-label="Sort workspaces"
                    className="inline-flex size-6 items-center justify-center rounded-md border border-border/60 bg-muted/30 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors cursor-pointer"
                  >
                    <ArrowUpDown size={11} />
                  </MenuTrigger>
                  <MenuPopup side="bottom" align="end" className="w-40 text-xs">
                    {(Object.keys(sortLabelMap) as WorkspaceSortOption[]).map((key) => (
                      <MenuItem key={key} onClick={() => { setSortBy(key); setVisibleWorkspaceCount(30); }} className="flex items-center justify-between">
                        <span>{sortLabelMap[key]}</span>
                        {sortBy === key && <Check size={12} className="text-primary" />}
                      </MenuItem>
                    ))}
                  </MenuPopup>
                </Menu>
              </div>
            </div>

            {/* Open Sessions Section */}
            {openTabs.length > 0 && (
              <div className="pt-2 border-t border-border/60">
                <button
                  type="button"
                  onClick={() => setSessionsExpanded((open) => !open)}
                  aria-expanded={isSessionsListOpen}
                  className="flex min-h-6 w-full items-center justify-between pb-1.5 px-1 text-left rounded hover:bg-accent/40 transition-colors group cursor-pointer"
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    <ChevronDown
                      size={12}
                      className={cn('shrink-0 text-muted-foreground transition-transform duration-200', !isSessionsListOpen && '-rotate-90')}
                    />
                    <span className="text-xs font-medium text-muted-foreground group-hover:text-foreground transition-colors">
                      Open Sessions
                    </span>
                    <span className="text-xs font-mono text-muted-foreground [@media(hover:none)]:hidden">
                      ({cycleKeysLabel(apple)})
                    </span>
                  </div>
                  <span className="text-xs font-mono text-muted-foreground bg-muted/60 px-1.5 py-0.2 rounded-full shrink-0">
                    {search.trim() ? filteredOpenTabs.length : openTabs.length}
                  </span>
                </button>
                {isSessionsListOpen && (
                  <div className="flex flex-col gap-1" role="group" aria-label="Open sessions list">
                    {filteredOpenTabs.length === 0 ? (
                      <div className="px-2 py-2 text-center text-xs text-muted-foreground italic">
                        No open sessions match
                      </div>
                    ) : (
                      filteredOpenTabs.map((tab, idx) => {
                      const ws = workspaces.find((w) => w.branchName === tab || w.id === tab);
                      const isSelected = currentWsId === tab || activeWsId === tab;
                      const live = liveSessions.get(tab);
                      const question = questions.get(tab);
                      const thread = chatThreads.summaries.get(tab);
                      const needsYou = question !== undefined ? 'Waiting for you' : thread?.tone === 'needs' ? thread.label : '';
                      const line = question || thread?.goal || '';
                      const st = workspaceStatuses[tab];
                      const hasChanges = Boolean(st && st.changedFiles > 0);
                      const label = ws ? workspaceTitle(ws, customTitles?.[ws.branchName]?.title) : tab;
                      const shortcutNum = idx < 9 ? idx + 1 : null;
                      const showRepositories = isSelected && repositoriesOpen && Boolean(activeWorkspace);

                      return (
                        <div key={`open-session-${tab}`}>
                          <div
                            className={cn(
                              'group relative flex items-start gap-1 rounded-lg px-2.5 pb-2.5 pt-1.5 text-xs transition-colors border',
                              isSelected
                                ? 'bg-primary/10 text-foreground border-primary/30 font-semibold shadow-2xs pl-3'
                                : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground border-transparent'
                            )}
                          >
                            {isSelected && (
                              <span className="absolute left-0 top-1.5 bottom-1.5 w-1 rounded-r bg-primary" aria-hidden="true" />
                            )}
                            <Link
                              to={getSwitchRoute(ws ?? { branchName: tab })}
                              onClick={() => onSelectWorkspace?.(tab)}
                              onKeyDown={(event) => closeOnDelete(event, tab)}
                              data-sidebar-session={tab}
                              aria-keyshortcuts="Delete"
                              aria-current={isSelected ? 'page' : undefined}
                              className="flex min-w-0 flex-1 flex-col gap-0.5 [@media(hover:none)]:pr-20"
                            >
                              {/* The name is what tells sessions apart, so it takes the room and wraps to a second line before
                                  it is cut. The row's buttons float over its corner on hover instead of taking width from it. */}
                              <div className="flex items-start gap-1.5 min-w-0">
                                {isSelected ? (
                                  <span className="mt-[3px] size-2 shrink-0 rounded-full bg-primary" aria-hidden="true" />
                                ) : (
                                  <FolderGit2 size={13} className="mt-px shrink-0 text-muted-foreground" />
                                )}
                                <span className={cn('min-w-0 flex-1 break-words line-clamp-2 font-medium leading-snug', isSelected ? 'text-foreground' : 'text-foreground/90')} title={label}>
                                  {label}
                                </span>
                                <ActivityDots activity={activity[tab]} className="mt-[5px]" />
                                {shortcutNum && (
                                  <span className="shrink-0 text-xs font-mono font-normal text-muted-foreground bg-muted/60 px-1 py-0.2 rounded [@media(hover:none)]:hidden" title={`Shortcut: ${modifierName}+${shortcutNum}`}>
                                    {jumpKeyLabel(shortcutNum, apple)}
                                  </span>
                                )}
                                {live && (
                                  <span className="mt-[3px] shrink-0">
                                    <LiveDot state={live.state} title={liveText(live, liveNow)} />
                                  </span>
                                )}
                              </div>
                              <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground pr-20">
                                {question ? (
                                  <span className="truncate font-medium text-[var(--state-needs)]" title={question}>
                                    <span className="sr-only">Waiting for you: </span>{question}
                                  </span>
                                ) : line || needsYou ? (
                                  <>
                                    {needsYou && <span className="state-chip shrink-0 text-xs!" data-tone="needs">{needsYou}</span>}
                                    {line && <span className="truncate" title={line}>{line}</span>}
                                  </>
                                ) : (
                                  <>
                                    {ws && label !== ws.branchName && <span className="truncate font-mono" title={ws.branchName}>{ws.branchName}</span>}
                                    <span className="shrink-0 whitespace-nowrap">{ws?.repos.length ?? 0} {ws?.repos.length === 1 ? 'repo' : 'repos'}</span>
                                  </>
                                )}
                                {hasChanges && <span className="shrink-0 whitespace-nowrap text-warning-foreground font-semibold">• ±{st!.changedFiles}</span>}
                              </span>
                            </Link>
                            {/* Action controls for the session: On the active session, controls are clearly discoverable
                                and accessible. RepositoriesToggle sits to the left of the close button, keeping the close 'X'
                                consistently anchored at the far right. */}
                            <div className={cn(
                              'absolute bottom-0.5 right-1.5 z-10 flex items-center gap-1 rounded-md bg-popover px-0.5 shadow-xs ring-1 ring-border/60 transition-opacity',
                              isSelected
                                ? 'opacity-100'
                                : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100',
                            )}>
                              {isSelected && activeWorkspace && (
                                <RepositoriesToggle branch={tab} open={repositoriesOpen} needsPreparing={needsPreparing} branchChanged={branchChanged} onToggle={() => setRepositoriesOpen((open) => !open)} />
                              )}
                              {!ws?.archivedAt && (
                                <button
                                  type="button"
                                  onClick={() => openCli(tab)}
                                  className="inline-flex size-6 items-center justify-center rounded hover:bg-background text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary cursor-pointer"
                                  title={`Resume CLI chat for ${tab}`}
                                  aria-label={`Resume CLI chat for ${tab}`}
                                >
                                  <History size={12} aria-hidden="true" />
                                </button>
                              )}
                              {live && <LiveMarker live={live} now={liveNow} />}
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  closeSession(tab);
                                }}
                                aria-label={`Close session ${label}`}
                                title={`Close session ${label}`}
                                className="inline-flex size-6 items-center justify-center rounded hover:bg-destructive/10 focus-visible:outline-2 focus-visible:outline-primary hover:text-destructive text-muted-foreground cursor-pointer shrink-0"
                              >
                                <X size={12} />
                              </button>
                            </div>
                          </div>
                          {showRepositories && activeWorkspace && (
                            <RepositoriesPanel groups={repoGroups} archived={Boolean(activeWorkspace.archivedAt)} onPrepare={setPreparingRepo} />
                          )}
                        </div>
                      );
                    }))}
                  </div>
                )}
              </div>
            )}

            {/* Workspaces Section */}
            <div className="pt-2 border-t border-border/60">
              <button
                type="button"
                onClick={() => setWorkspacesExpanded((open) => !open)}
                aria-expanded={isWorkspacesListOpen}
                className="flex min-h-6 w-full items-center justify-between pb-1.5 px-1 text-left rounded hover:bg-accent/40 transition-colors group cursor-pointer"
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <ChevronDown
                    size={12}
                    className={cn('shrink-0 text-muted-foreground transition-transform duration-200', !isWorkspacesListOpen && '-rotate-90')}
                  />
                  <span className="text-xs font-medium text-muted-foreground group-hover:text-foreground transition-colors">
                    {showArchived && !search.trim() ? 'Archived workspaces' : 'Workspaces'}
                  </span>
                </div>
                <span className="text-xs font-mono text-muted-foreground bg-muted/60 px-1.5 py-0.2 rounded-full shrink-0">
                  {otherWorkspaces.length}
                </span>
              </button>

              {isWorkspacesListOpen && (
                <>
                  {/* Which list. At the top, where both ways are always in view, so no list can hide the way to the other.
                      A search ignores it and looks through both. */}
                  {(archivedCount > 0 || showArchived) && (
                    <div role="group" aria-label="Which workspaces to list" className="mb-1.5 grid grid-cols-2 gap-0.5 rounded-md bg-muted/50 p-0.5 text-xs">
                      {([false, true] as const).map((archived) => (
                        <button
                          key={String(archived)}
                          type="button"
                          aria-pressed={showArchived === archived}
                          onClick={() => { setShowArchived(archived); setVisibleWorkspaceCount(30); }}
                          className={cn(
                            'cursor-pointer rounded px-2 py-1 font-medium transition-colors',
                            showArchived === archived ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground',
                          )}
                        >
                          {archived ? `Archived (${archivedCount})` : `Active (${activeCount})`}
                        </button>
                      ))}
                    </div>
                  )}
                  {/* Workspaces Rows */}
                  <div data-sidebar-workspaces="" className="flex flex-col gap-1">
                    {workspacesLoading && workspaces.length === 0 ? (
                      <div className="px-2 py-3 text-center text-xs text-muted-foreground italic">
                        Loading workspaces...
                      </div>
                    ) : otherWorkspaces.length === 0 ? (
                      <div className="px-2 py-3 text-center text-xs text-muted-foreground italic">
                        {search.trim() ? 'No workspaces match' : showArchived ? 'No archived workspaces' : 'No active workspaces'}
                      </div>
                    ) : (
                      shownWorkspaces.map((w, index) => {
                        const isSelected = currentWsId === w.branchName || currentWsId === w.id || activeWsId === w.branchName || activeWsId === w.id;
                        const live = liveSessions.get(w.branchName);
                        const title = titleOf(w);
                        const startsRunning = sortBy !== 'opened-desc' && Boolean(live) && index === 0;
                        const endsRunning = sortBy !== 'opened-desc' && !live && index > 0 && liveSessions.has(shownWorkspaces[index - 1]!.branchName);
                        const st = workspaceStatuses[w.branchName];
                        const hasChanges = Boolean(st && st.changedFiles > 0);
                        // A workspace with an open chat or a running CLI says what the AI asks while it waits, else what the
                        // chat is working on, and when it needs you.
                        const thread = chatThreads.summaries.get(w.branchName);
                        const question = questionOf(w);
                        const needsYou = question !== undefined ? 'Waiting for you' : thread?.tone === 'needs' ? thread.label : '';
                        const line = question || thread?.goal || '';
                        const showRepositories = isSelected && repositoriesOpen && Boolean(activeWorkspace);

                        return (
                          <div key={w.id}>
                          {startsRunning && <p className="px-2.5 pb-1 text-xs font-medium text-muted-foreground">Running now</p>}
                          {endsRunning && <div aria-hidden="true" className="mx-2.5 mb-2 mt-1 border-t border-border/70" />}
                          <div
                            className={cn(
                              'group flex items-start gap-1 rounded-md px-2.5 py-1.5 text-xs transition-colors border',
                              isSelected
                                ? 'bg-accent text-foreground font-medium border-border/70 shadow-2xs'
                                : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground border-transparent'
                            )}
                          >
                            <Link
                              to={question !== undefined ? chatPath(w.branchName) : getSwitchRoute(w)}
                              data-sidebar-workspace={w.branchName}
                              onClick={() => onSelectWorkspace?.(w.branchName)}
                              aria-current={isSelected ? 'page' : undefined}
                              className="flex min-w-0 flex-1 flex-col gap-0.5"
                            >
                              <span className="break-words line-clamp-2 font-medium leading-snug text-foreground" title={title}>
                                {title}
                              </span>
                              <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                                {question ? (
                                  // The dot beside the row already says it waits, so the room goes to what it asks.
                                  <span className="truncate font-medium text-[var(--state-needs)]" title={question}><span className="sr-only">Waiting for you: </span>{question}</span>
                                ) : line || needsYou ? (
                                  <>
                                    {needsYou && <span className="state-chip shrink-0 text-xs!" data-tone="needs">{needsYou}</span>}
                                    {line && <span className="truncate" title={line}>{line}</span>}
                                  </>
                                ) : (
                                  <>
                                    {title !== w.branchName && <span className="truncate font-mono" title={w.branchName}>{w.branchName}</span>}
                                    {title === w.branchName && w.description && <span className="truncate" title={w.description}>{w.description}</span>}
                                    <span className="shrink-0 whitespace-nowrap">{w.repos.length} {w.repos.length === 1 ? 'repo' : 'repos'}</span>
                                  </>
                                )}
                                {w.archivedAt && <span className="font-semibold">archived</span>}
                                {hasChanges && <span className="shrink-0 whitespace-nowrap text-warning-foreground font-semibold">• ±{st!.changedFiles}</span>}
                              </span>
                              {live && <span className="sr-only">{liveText(live, liveNow)}</span>}
                            </Link>
                            <div className="flex items-center gap-1 shrink-0">
                              {isSelected && activeWorkspace && (
                                <RepositoriesToggle branch={w.branchName} open={repositoriesOpen} needsPreparing={needsPreparing} branchChanged={branchChanged} onToggle={() => setRepositoriesOpen((open) => !open)} />
                              )}
                              {!w.archivedAt && (
                                <button
                                  type="button"
                                  onClick={() => openCli(w.branchName)}
                                  className="grid size-6 place-items-center rounded hover:bg-background text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"
                                  title={`Resume CLI chat for ${w.branchName}`}
                                  aria-label={`Resume CLI chat for ${w.branchName}`}
                                >
                                  <History size={12} aria-hidden="true" />
                                </button>
                              )}
                              {/* Only where a CLI runs. Uncommitted changes are the ± count beside the name. */}
                              {live && <LiveMarker live={live} now={liveNow} />}
                            </div>
                          </div>
                          {showRepositories && activeWorkspace && (
                            <RepositoriesPanel groups={repoGroups} archived={Boolean(activeWorkspace.archivedAt)} onPrepare={setPreparingRepo} />
                          )}
                          </div>
                        );
                      })
                    )}
                  </div>
                  {otherWorkspaces.length > visibleWorkspaceCount && (
                    <button type="button" className="mt-2 w-full rounded-md px-2 py-1.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
                      onClick={() => setVisibleWorkspaceCount((count) => count + 30)}>
                      Show more workspaces ({otherWorkspaces.length - visibleWorkspaceCount} remaining)
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        )}

        {activeWorkspace && <PrepareRepoDialog wsId={activeWorkspace.branchName} repoName={preparingRepo} onClose={() => setPreparingRepo(null)} />}

        <div className="border-t border-border/60 pt-2">
          <p className="px-2 pb-1 text-xs font-medium text-muted-foreground">Administration</p>
          {SETUP_ITEMS.map((item) => {
            const Icon = item.icon;
            return <NavLink key={item.to} to={item.to} aria-label={item.label} className={linkClass(item.match(pathname))}>
              <Icon size={14} />
              <span className="min-w-0"><span className="block">{item.label}</span><span className="block text-xs font-normal text-muted-foreground">{item.description}</span></span>
            </NavLink>;
          })}
        </div>

        <div className="mt-auto border-t border-border/60 pt-2">
          <NavLink to="/settings" aria-label="Settings" className={linkClass(pathname.startsWith('/settings'))}>
            <SettingsIcon size={14} /><span>Settings</span>
          </NavLink>
          <a href={`${GITHUB_REPO_URL}#readme`} target="_blank" rel="noreferrer"
            className="flex items-center gap-2 rounded-md px-2 py-1.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground">
            <BookOpen size={14} /><span>Guide</span>
          </a>
          <button type="button" onClick={() => setAppearanceExpanded((open) => !open)} aria-expanded={appearanceExpanded}
            className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground">
            <span>Appearance</span><ChevronDown size={13} className={cn('transition-transform', appearanceExpanded && 'rotate-180')} />
          </button>
          {appearanceExpanded && <div className="space-y-2 p-2">
            <div className="grid grid-cols-3 gap-1">
              {COLOR_THEMES.map((palette) => <button key={palette.id} type="button" onClick={() => setColorTheme(palette.id)}
                aria-label={`Switch to ${palette.label} palette`} aria-pressed={colorTheme === palette.id}
                title={`${palette.label} palette — ${palette.description}`}
                className={cn('flex flex-col items-center gap-1 rounded p-1 text-xs', colorTheme === palette.id ? 'bg-accent ring-1 ring-border' : 'hover:bg-accent/60')}>
                <span className={cn('size-2 rounded-full', palette.dotClass)} />{palette.label}
              </button>)}
            </div>
            <button type="button" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
              className="flex min-h-6 items-center gap-2 text-xs text-muted-foreground hover:text-foreground">
              {theme === 'dark' ? <Sun size={13} /> : <Moon size={13} />}
              {theme === 'dark' ? 'Light mode' : 'Dark mode'}
            </button>
          </div>}
        </div>
      </div>

      {/* Bottom footer: pin the list open from the sheet, or undock it back to the rail. Neither in the phone's sheet,
          nor in a narrow window, which cannot dock. */}
      {!inSheet && (docked || !narrow) && (
        <div className="h-9 px-3 border-t border-border/60 flex items-center justify-between text-xs text-muted-foreground bg-muted/20">
          {docked ? (
            <button
              type="button"
              onClick={undock}
              data-sidebar-undock=""
              className="flex min-h-6 items-center gap-1.5 hover:text-foreground transition-colors cursor-pointer text-xs"
              title="Collapse into the slim rail (Shortcut: z)"
            >
              <PanelLeftClose size={13} />
              <span>Collapse (z)</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={dock}
              className="flex min-h-6 items-center gap-1.5 hover:text-foreground transition-colors cursor-pointer text-xs"
              title="Keep the sidebar open beside the page"
            >
              <Pin size={13} />
              <span>Keep the sidebar open</span>
            </button>
          )}
        </div>
      )}
    </aside>
  );

  return (
    <>
      <QuickSwitch customTitles={customTitles} workspaces={workspaces} places={places} statusOf={statusOf} onOpen={closeSheet} fallbackFocus={() => railButton.current} />
      {inSheet ? fullSidebar : docked ? (
        <>
          {fullSidebar}
          <SidebarResizeHandle width={sidebarWidth} onResize={setSidebarWidth} onReset={resetSidebarWidth} onDraggingChange={setResizingSidebar} />
        </>
      ) : (
        <>
          {rail}
          <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
            <SheetPopup
              side="left"
              backdrop={false}
              showCloseButton={false}
              finalFocus={sheetFinalFocus}
              className="w-[min(var(--sidebar-width,16rem),45vw)] max-w-none shadow-[8px_0_24px_-12px_rgb(0_0_0/0.25)] dark:shadow-[8px_0_24px_-8px_rgb(0_0_0/0.6)]"
              initialFocus={() => document.querySelector<HTMLElement>('[data-sidebar-jump]')}
              style={narrow ? undefined : ({ '--sidebar-width': `${sidebarWidth}px` } as CSSProperties)}
              onClick={(event) => {
                if ((event.target as HTMLElement).closest('a')) closeSheet();
              }}
            >
              <SheetTitle className="sr-only">Workspaces</SheetTitle>
              {fullSidebar}
            </SheetPopup>
          </Sheet>
        </>
      )}
    </>
  );
}

export function AppSidebar(props: AppSidebarProps) {
  const isMobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const location = useLocation();

  useEffect(() => {
    setOpen(false);
  }, [location.pathname]);

  if (!isMobile) return <SidebarContents {...props} />;

  return (
    <div className="fixed inset-x-0 top-0 z-40 flex h-12 items-center border-b border-border bg-card px-3 md:hidden">
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetTrigger className="inline-flex items-center gap-2 rounded-md px-2 py-2 text-sm font-medium" aria-label={props.updateNotice ? `Open navigation, ${props.updateFailed ? 'update needs attention' : 'update available'}` : 'Open navigation'}>
          <MenuIcon size={20} /> {BRAND_NAME}
          {props.updateNotice && <span aria-hidden="true" data-testid="mobile-update-dot" className={`size-2 rounded-full ${props.updateFailed ? 'bg-[var(--state-needs)]' : 'bg-primary'}`} />}
        </SheetTrigger>
        <SheetPopup
          side="left"
          className="w-72"
          onClick={(event) => {
            if ((event.target as HTMLElement).closest('a')) setOpen(false);
          }}
        >
          <SheetTitle className="sr-only">Navigation</SheetTitle>
          <SidebarContents
            {...props}
            inSheet
            onSelectWorkspace={(id) => {
              props.onSelectWorkspace?.(id);
              setOpen(false);
            }}
          />
        </SheetPopup>
      </Sheet>
    </div>
  );
}
