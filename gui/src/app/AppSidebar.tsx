import { useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { useQueries, useQuery } from '@tanstack/react-query';
import { ArrowLeft, Cable, FileDiff, FolderOpen, GitPullRequest, House, ListChecks, MessageSquare, PanelLeft, Plus, Search, X, Zap } from 'lucide-react';
import { Button, ContextRing, Dialog, DialogClose, DialogPopup, DialogTitle, IconButton, Sheet, SheetClose, SheetPopup, SheetTitle, useMediaQuery } from '../design/index.js';
import { ContextSpaceIcon } from '../components/icons/ContextSpaceIcon.js';
import { BRAND_NAME } from '../brand.js';
import { useConversationMenuState } from './useConversationMenuState.js';
import { AllWork } from './AllWork.js';
import { ALL_WORK_PATH, isAllWorkPath } from './allWorkPath.js';
import { isActiveReviewEntry, readReviewMarker, retireReviewToken } from '../features/changes/reviewHistory.js';
import { QuickSwitch } from './QuickSwitch.js';
import { openQuickSwitch } from './quickSwitchEvents.js';
import { SidebarResizeHandle } from './SidebarResizeHandle.js';
import { isTypingTarget } from './typingTarget.js';
import { recentWorkspaces } from './workspaceList.js';
import { workspaceTitle } from '../features/overview/workspaceTitle.js';
import { useNeedsYou, useWorkspaceQuestionStatus } from '../features/overview/needsYou.js';
import { useChatAttention, useWindowAttentive } from '../features/chat/useChatAttention.js';
import { useLiveSessions } from '../features/chat/useLiveSessions.js';
import { useFloatingChat } from '../features/chat/floatingChatStore.js';
import { activityNotes, useSessionActivity } from '../features/chat/sessionActivity.js';
import { chatPath, dockNavigationState, markChatEntryUnpinned, parseWorkspacePath } from '../features/chat/chatRoute.js';
import { conversationPath, readConversationSnapshot, useConversationView } from '../features/chat/useConversationView.js';
import { useConversationAgents } from '../features/chat/useConversationAgents.js';
import { workspacePlaceStatus, workspaceSwitchPath, type WorkspacePlaces } from '../features/workspace-shell/workspacePlaces.js';
import { ARTIFACTS_LABEL, shownSection, workspaceMenuPath } from '../features/workspace-shell/destinations.js';
import { focusReturnTarget } from '../features/workspace-shell/navigationContract.js';
import { isCodeWindowOpen } from '../features/workspace-shell/codeWindowOpen.js';
import { closeCodeWindow, dropUnacceptedCodeWindowRequest, openCodeWindow, useCodeWindowOpen } from '../features/workspace-shell/openRequests.js';
import { usePlanFile } from '../features/plan/planFile.js';
import { workspacePlanProgress } from '../features/plan/planLabels.js';
import { focusOf } from '../features/plan/focus.js';
import { cleanDocumentCatalog, documentCatalogKey } from '../features/documents/documentsCatalog.js';
import { normalizeWorktreeGroups, hasUnpreparedRepo } from '../features/worktrees/normalizeWorktrees.js';
import { hasBranchDrift } from '../features/worktrees/branchDrift.js';
import { FooterRepositories } from '../features/worktrees/FooterRepositories.js';
import { clampSidebarWidth, useSidebarWidth } from '../features/worktrees/sidebarWidth.js';
import type { WorktreeTitleOverride } from '../features/worktrees/worktreeStore.js';
import { useWorkspaceRepositories } from '../lib/api/queries.js';
import { apiFetch } from '../lib/api/client.js';
import { useClockTick } from '../lib/useClockTick.js';
import { cn } from '../lib/utils.js';
import { WaitingMenu } from './WaitingMenu.js';
import { UsageMenu } from './UsageMenu.js';
import { SettingsMenu, type AppDefaults } from './SettingsMenu.js';
import { waitingWork, useWaitingPrompts } from './waitingWork.js';
import type { ConversationSnapshot } from '../../../src/agent/conversation-types.js';
import type { Feature, WorkspaceStatus } from '../types.js';

const NO_PLACES: WorkspacePlaces = new Map();
const NO_WORKSPACES: Feature[] = [];
// The workspace sheet stays mounted for its exit animation after All work takes focus.
const OPEN_MODAL = 'dialog[open], [data-slot$="dialog-popup"], [data-slot="sheet-popup"]:not([data-closed]), [data-slot="menu-popup"], [data-slot="popover-popup"]';
const ROW = 'flex min-h-8 w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[length:var(--type-ui-size)] hover:bg-accent aria-[current=page]:bg-primary/10 aria-[current=page]:font-semibold aria-[current=page]:text-primary';
const META = 'text-xs text-muted-foreground';

export interface AppSidebarProps {
  appVersion: string;
  defaults?: AppDefaults;
  workspaces?: Feature[];
  workspaceStatuses?: Record<string, WorkspaceStatus>;
  places?: WorkspacePlaces;
  workspacesLoading?: boolean;
  onCheckForUpdates?: () => void;
  checkingForUpdates?: boolean;
  updateNotice?: ReactNode;
  updateFailed?: boolean;
  initialSearch?: string;
  customTitles?: Record<string, WorktreeTitleOverride>;
  onRestore?: (branch: string) => Promise<void>;
}

function subscribeViewportResize(onResize: () => void) {
  window.addEventListener('resize', onResize);
  return () => window.removeEventListener('resize', onResize);
}

function isVisible(element: HTMLElement) {
  return element.isConnected && element.getClientRects().length > 0 && !element.closest('[inert]');
}

function OtherWorkLink({ workspace, snapshot, title, to, fallback, waiting, tab, activity, onSelect }: {
  workspace: Feature; snapshot?: ConversationSnapshot | null; title: string; to: string; fallback: string; waiting: boolean; tab?: string; activity: string; onSelect: () => void;
}) {
  const conversation = useConversationMenuState(workspace, snapshot);
  return <Link to={to} onClick={onSelect} data-sidebar-session={tab} aria-description={activity || undefined} aria-label={title} className={cn(ROW, 'block py-2')}>
    <span className="block truncate font-medium" title={title}>{title}</span>
    <span className={cn('block truncate', waiting || conversation.waiting ? 'text-xs text-warning-foreground' : META)}>
      {waiting ? 'Waiting for you' : conversation.status ?? fallback}
    </span>
  </Link>;
}

/** The window chrome owns navigation. The workspace content stays mounted as the menu opens or folds. */
export function AppSidebar(props: AppSidebarProps & { children: ReactNode | ((allWorkPage: ReactNode) => ReactNode) }) {
  const { children, workspaces = NO_WORKSPACES, workspaceStatuses, places = NO_PLACES, customTitles } = props;
  const { pathname, search, hash, key, state } = useLocation();
  const allWork = isAllWorkPath(pathname);
  const allWorkFrom = allWork && typeof state?.allWorkFrom === 'string' ? state.allWorkFrom as string : undefined;
  const allWorkFromKey = allWork && typeof state?.allWorkFromKey === 'string' ? state.allWorkFromKey as string : undefined;
  const navigate = useNavigate();
  const navigationType = useNavigationType();
  const route = parseWorkspacePath(pathname);
  const workspace = workspaces.find(entry => entry.branchName === route?.workspace || entry.id === route?.workspace);
  const branch = workspace?.branchName;
  const archived = Boolean(workspace?.archivedAt);
  const section = shownSection(pathname, archived);
  const titleOf = (entry: Feature) => workspaceTitle(entry, customTitles?.[entry.branchName]?.title);
  const title = workspace && titleOf(workspace);
  const { openTabs, modes, setMode, reveal } = useFloatingChat();
  const activity = useSessionActivity();
  const attentive = useWindowAttentive();
  const { open: questions } = useChatAttention();
  const activeIds = useMemo(() => workspaces.filter(entry => !entry.archivedAt).map(entry => entry.branchName), [workspaces]);
  const needs = useNeedsYou(activeIds, { enabled: attentive });
  const questionStatus = useWorkspaceQuestionStatus(needs.data?.workspaces, questions);
  const { live } = useLiveSessions();
  const now = useClockTick();
  const statusOf = (id: string, alias = id) => workspacePlaceStatus(
    places.get(id), questionStatus(id, alias).count, live.get(id)?.state === 'working' || live.get(alias)?.state === 'working', now,
  );
  const codeOpen = useCodeWindowOpen(branch ?? '');
  const wide = useMediaQuery('(min-width: 1040px)');
  const narrow = useMediaQuery('(max-width: 900px)');
  const [foldedByUser, setFoldedByUser] = useState(() => {
    try { return localStorage.getItem('ctxspace_sidebar_docked_v1') === 'false'; } catch { return false; }
  });
  const docked = Boolean(workspace && wide && !foldedByUser);
  const [sheet, setSheet] = useState(false);
  const [connections, setConnections] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const findButton = useRef<HTMLButtonElement>(null);
  const allOpener = useRef<{ key: string; element: HTMLElement | null; docked: boolean } | null>(null);
  const connectionOpener = useRef<HTMLElement | null>(null);
  const menuFirst = useRef<HTMLButtonElement>(null);
  const { width, setWidth, reset } = useSidebarWidth();
  const viewportWidth = useSyncExternalStore(subscribeViewportResize, () => window.innerWidth, () => Infinity);
  const menuWidth = clampSidebarWidth(width, viewportWidth);
  const [resizing, setResizing] = useState(false);
  const fallback = () => menuButton.current ?? findButton.current;
  const finalFocus = (opener: HTMLElement | null) => focusReturnTarget('navigation', true, opener, fallback(), isVisible);
  // All work focuses its heading as it mounts. If the menu sheet was open, the content was inert then
  // and the focus did not take, so the closing sheet hands it to the heading instead.
  const allWorkHeading = () => document.querySelector<HTMLElement>('[data-all-work-heading]') ?? false;
  // Review adds its history entry in a router transition, so this render's location can still be the entry before it.
  // A press reads the entry the browser is on.
  function liveEntry(): { key: string; usr: unknown } {
    const live = window.history.state as { key?: unknown; usr?: unknown } | null;
    return live && typeof live.key === 'string' ? { key: live.key, usr: live.usr } : { key, usr: state };
  }

  function showAllWork() {
    const live = liveEntry();
    allOpener.current = { key: live.key, element: docked ? menuFirst.current : menuButton.current, docked };
    setSheet(false);
    navigate(ALL_WORK_PATH, { state: { allWorkFrom: pathname, allWorkFromKey: live.key, archived, __review: readReviewMarker(live.usr) } });
  }

  function leaveAllWork() {
    if (allWorkFrom) navigate(-1);
  }

  function leaveForGlobalDestination() {
    const { usr } = liveEntry();
    const review = readReviewMarker(usr);
    if (!review || !isActiveReviewEntry(usr, review.workspace)) return;
    retireReviewToken(review.token);
    closeCodeWindow(review.workspace, null);
  }

  const showConnections = (event: MouseEvent<HTMLButtonElement>) => {
    connectionOpener.current = event.currentTarget;
    setSheet(false);
    setConnections(true);
  };

  useEffect(() => {
    setSheet(false);
    setConnections(false);
  }, [pathname, search, hash]);

  // Review pressed before the workspace page loaded waits for this entry. Leaving it first cancels the request.
  const pendingReview = useRef<{ workspace: string; key: string; id: number } | null>(null);
  useEffect(() => {
    const pending = pendingReview.current;
    if (!pending || pending.key === key) return;
    pendingReview.current = null;
    dropUnacceptedCodeWindowRequest(pending.workspace, pending.id);
  }, [key]);

  const restoreAllWorkFocus = useEffectEvent(() => {
    const opener = allOpener.current;
    if (navigationType !== 'POP' || opener?.key !== key) return;
    const element = opener.docked && docked ? menuFirst.current : opener.element;
    finalFocus(element)?.focus({ preventScroll: true });
  });

  // Only a Back or Forward that leaves All work returns focus to its opener. A later Back onto the
  // opener's entry from somewhere else is ordinary navigation. The opener stays saved for Forward to All work.
  const wasAllWork = useRef(allWork);
  useEffect(() => {
    const left = wasAllWork.current && !allWork;
    wasAllWork.current = allWork;
    if (left) restoreAllWorkFocus();
  }, [allWork, key]);

  useEffect(() => { if (docked) setSheet(false); }, [docked]);

  const view = useConversationView(branch && !archived ? conversationPath(branch) : null);
  // A new conversation replaces the current one, so it waits until the agent is ready or has ended.
  const conversationBusy = Boolean(view.snapshot && !['ready', 'ended'].includes(view.snapshot.status));
  const conversation = useConversationMenuState(workspace, view.snapshot);
  const agents = useConversationAgents(conversationPath(branch ?? ''), Boolean(branch && !archived));
  const connected = agents.data?.filter(agent => agent.installed).length;
  const plan = usePlanFile(branch ?? null).data;
  const progress = plan && workspacePlanProgress(plan);
  const focus = focusOf(plan, undefined, now);
  const milestones = plan?.checkpoints.map(checkpoint => ({
    title: checkpoint.title,
    state: checkpoint.done ? 'done' as const : checkpoint === focus?.checkpoint ? 'in_progress' as const : 'upcoming' as const,
  })) ?? [];
  const catalog = useQuery({
    queryKey: documentCatalogKey(branch ?? null),
    queryFn: async ({ signal }) => cleanDocumentCatalog(await apiFetch<unknown>(
      `/api/workspace/${encodeURIComponent(branch!)}/documents/catalog`, { signal },
    )),
    enabled: Boolean(branch),
    staleTime: 60_000,
    retry: false,
  });
  const repos = useWorkspaceRepositories(branch ?? null).data;
  const groups = workspace ? normalizeWorktreeGroups(workspace, workspaceStatuses?.[workspace.branchName], repos) : [];
  const needsPreparing = !archived && hasUnpreparedRepo(groups);
  const drift = !archived && hasBranchDrift(groups);

  const other = workspaces.filter(entry => !entry.archivedAt && entry !== workspace);
  const previous = recentWorkspaces(other, places, 1)[0];
  const prompts = useWaitingPrompts(activeIds, attentive);
  const waiting = waitingWork(workspaces, needs.data?.workspaces ?? [], questions, prompts.data ?? [],
    branch && view.known ? { branch, snapshot: view.snapshot } : undefined);
  const waitingBranches = new Set(waiting.map(item => item.branch));
  const ordered = [...new Set([...recentWorkspaces(other, places, other.length), ...other])];
  const shortList = ordered.slice(0, 4);
  // Only the open workspace has a live stream. The short list takes snapshots
  // so it does not occupy the browser's connections with idle background streams.
  const otherConversations = useQueries({
    queries: (workspace ? shortList : []).map(entry => ({
      queryKey: ['workspace-menu-conversation', entry.branchName],
      queryFn: ({ signal }: { signal: AbortSignal }) => readConversationSnapshot(conversationPath(entry.branchName), signal),
      staleTime: 20_000,
      refetchInterval: 20_000,
      retry: false,
    })),
  });
  const waitingHere = workspace && !archived && (conversation.waiting || questionStatus(workspace.branchName, workspace.id).count > 0);

  function switchBack() {
    if (!previous) return;
    if (!workspace) reveal(previous.branchName);
    navigate(workspaceSwitchPath(previous, pathname, places), { state: dockNavigationState() });
  }

  function toggleMenu() {
    if (allWork) return;
    if (!workspace) {
      showAllWork();
    } else if (wide) {
      setFoldedByUser(!foldedByUser);
      try { localStorage.setItem('ctxspace_sidebar_docked_v1', String(foldedByUser)); } catch { /* Optional preference. */ }
      menuButton.current?.focus();
    } else {
      setSheet(open => !open);
    }
  }

  const onShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.repeat || event.isComposing || event.ctrlKey || event.metaKey) return;
    const modal = document.querySelector(OPEN_MODAL);
    if (event.altKey && !event.shiftKey && event.key.toLowerCase() === 'j' && previous && (!modal || sheet && modal.matches('[data-slot="sheet-popup"]'))) {
      event.preventDefault();
      switchBack();
    }
    if (!event.altKey && !isTypingTarget(event.target) && (event.key.toLowerCase() === 'z' || event.key === '[')) {
      if (event.key === '[' && (document.querySelector('[data-board-reader]') || isCodeWindowOpen())) return;
      if (modal && !(sheet && modal.matches('[data-slot="sheet-popup"]'))) return;
      event.preventDefault();
      toggleMenu();
    }
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onShortcut(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  const dismissAllWork = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.repeat || event.isComposing ||
        event.altKey || event.shiftKey || event.ctrlKey || event.metaKey || document.querySelector(OPEN_MODAL)) return;
    // A just-closed menu can still consume Escape at its trigger.
    event.preventDefault();
    event.stopPropagation();
    leaveAllWork();
  });
  useEffect(() => {
    if (!allWorkFrom) return;
    const listener = (event: KeyboardEvent) => dismissAllWork(event);
    window.addEventListener('keydown', listener, true);
    return () => window.removeEventListener('keydown', listener, true);
  }, [allWorkFrom]);

  function openConversation(id: string, fresh = false) {
    setSheet(false);
    if (codeOpen && branch === id) closeCodeWindow(id, null);
    setMode(id, 'chat');
    reveal(id);
    navigate(chatPath(id), { state: { newConversation: fresh ? id : undefined } });
  }

  const find = (inOverlay = false) => {
    if (inOverlay) setSheet(false);
    openQuickSwitch();
  };

  const link = (entry: 'plan' | 'documents' | 'overview' | 'skills' | 'pulls', label: string, icon: ReactNode, count?: ReactNode) =>
    <Link to={workspaceMenuPath(branch!, entry)} className={ROW} aria-current={
      !codeOpen && section === (entry === 'plan' ? 'board' : entry) ? 'page' : undefined
    } onClick={() => setSheet(false)}>
      {icon}<span className="min-w-0 flex-1 truncate">{label}</span>{count && <span className={META}>{count}</span>}
    </Link>;

  function review(event: MouseEvent<HTMLButtonElement>) {
    if (!branch || archived) return;
    const opener = docked ? event.currentTarget : menuButton.current;
    setSheet(false);
    pendingReview.current = { workspace: branch, key, id: openCodeWindow(branch, { opener, locationKey: key }) };
  }

  const menuActions = <>
    <WaitingMenu items={waiting} title={id => {
      const entry = workspaces.find(ws => ws.branchName === id);
      return entry ? titleOf(entry) : id;
    }} loading={activeIds.length > 0 && (needs.isPending || prompts.isPending)}
      failed={needs.isError || prompts.isError}
      openChat={(id, cli) => {
        if (!cli) return openConversation(id);
        setSheet(false);
        if (codeOpen && branch === id) closeCodeWindow(id, null);
        setMode(id, 'cli');
        reveal(id);
        navigate(chatPath(id));
      }} />
    <UsageMenu />
    <SettingsMenu branch={archived ? undefined : branch} title={title} defaults={props.defaults}
      onNavigate={global => {
        setSheet(false);
        if (global) leaveForGlobalDestination();
      }} />
  </>;

  const menu = workspace && <nav aria-label="This work" className="flex h-full w-full min-h-0 min-w-0 flex-col overflow-hidden border-r border-[var(--divider)] bg-card">
    <div className="max-h-[68%] shrink-0 overflow-y-auto overscroll-contain px-3 py-2">
      <div className="flex min-h-8 items-center justify-between gap-2 px-2">
        <span className={cn(META, 'font-medium')}>Workspace</span>
        <button ref={menuFirst} type="button" data-workspace-navigation-opener="" className="min-h-6 rounded text-xs text-primary underline-offset-4 hover:underline" onClick={showAllWork}>All work</button>
      </div>
      <Link to={workspaceMenuPath(workspace.branchName, 'overview')} onClick={() => setSheet(false)} className={cn(ROW, 'mb-1 font-semibold')}>
        <ContextRing size={30} aria-hidden="true" className="shrink-0" milestones={milestones} currentIndex={focus?.checkpoint ? plan?.checkpoints.indexOf(focus.checkpoint) : undefined} />
        <span className="min-w-0 truncate" title={title}>{title}</span>
      </Link>
      {!archived && <>
        <button type="button" className={ROW} aria-current={section === 'chat' && !codeOpen && modes[workspace.branchName] !== 'cli' ? 'page' : undefined}
          data-sidebar-session={openTabs.includes(workspace.branchName) ? workspace.branchName : undefined}
          onClick={() => openConversation(workspace.branchName)}>
          <MessageSquare size={15} /> <span>Conversation</span>
        </button>
        <div className="mb-1 pl-4">
          {(conversation.title || conversation.status || waitingHere) && <button type="button" className={cn(ROW, 'block')}
            onClick={() => openConversation(workspace.branchName)}>
            <span className="block truncate font-medium" title={conversation.title}>{conversation.title || 'Current conversation'}</span>
            <span className={cn('block', META)}>
              {conversation.agent && conversation.agent !== conversation.title && <>{conversation.agent}{(conversation.status || waitingHere) && ' · '}</>}
              <span className={waitingHere ? 'text-warning-foreground' : undefined}>{conversation.status ?? (waitingHere ? 'Question' : undefined)}</span>
            </span>
          </button>}
          <button type="button" className={cn(ROW, 'text-muted-foreground')} data-testid="menu-new-conversation"
            disabled={conversationBusy}
            onClick={() => openConversation(workspace.branchName, true)}><Plus size={14} /> New conversation</button>
        </div>
      </>}
      {link('plan', 'Plan', <ListChecks size={15} />, section !== 'board' && !!progress?.total && `${progress.done} of ${progress.total}`)}
      {link('documents', ARTIFACTS_LABEL, <FolderOpen size={15} />, catalog.data?.items.length || undefined)}
      {!archived && <button type="button" className={ROW} aria-current={codeOpen ? 'page' : undefined} onClick={review}><FileDiff size={15} /> Review</button>}
      {!archived && link('pulls', 'Pull requests', <GitPullRequest size={15} />)}
      <div className="my-1 border-t border-[var(--divider)]" />
      {link('overview', archived ? 'Record' : 'Overview', <House size={15} />)}
      {!archived && link('skills', 'Skills', <Zap size={15} />)}
    </div>
    <div className="flex min-h-0 flex-1 flex-col border-t border-[var(--divider)] bg-muted/30">
      <div className="flex min-h-9 shrink-0 flex-wrap items-center justify-between gap-x-1 px-4">
        <span className={META}>Other workspaces · {ordered.length}</span>
        <button type="button" className="min-h-6 rounded text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
          aria-keyshortcuts="Alt+J" disabled={!previous} onClick={switchBack} title={previous && titleOf(previous)}>Switch back <kbd className="sr-only">Alt J</kbd></button>
      </div>
      <div role="region" aria-label="Other workspaces" tabIndex={0} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-2">
        {!ordered.length && <p className={cn(META, 'px-2')}>No other active workspaces</p>}
        {ordered.map((entry, index) => <OtherWorkLink key={entry.id} workspace={entry} snapshot={otherConversations[index]?.data} title={titleOf(entry)}
          waiting={waitingBranches.has(entry.branchName)} to={workspaceSwitchPath(entry, pathname, places)} fallback={statusOf(entry.branchName, entry.id)}
          tab={openTabs.find(tab => tab === entry.branchName || tab === entry.id)} onSelect={() => setSheet(false)}
          activity={activityNotes(activity[entry.branchName]).join(', ')} />)}
      </div>
    </div>
    <div className="shrink-0 border-t border-[var(--divider)] px-3 py-1">
      {!archived && <button type="button" className={ROW} onClick={showConnections}>
        <Cable size={15} /> <span className="flex-1">Connections</span>{connected !== undefined && <span className={META}>{connected}</span>}
      </button>}
      {!docked && <button type="button" className={ROW} onClick={() => find(true)} aria-keyshortcuts="Control+k Meta+k">
        <Search size={15} /> <span className="flex-1">Find</span><kbd className={META}>Ctrl K</kbd>
      </button>}
    </div>
  </nav>;

  return (
    <div className="flex h-dvh min-h-0 flex-col bg-background text-foreground">
      <QuickSwitch customTitles={customTitles} workspaces={workspaces} places={places} statusOf={statusOf}
        onOpen={() => setSheet(false)} fallbackFocus={() => findButton.current} />
      <header className="flex h-11 shrink-0 items-center gap-1 border-b border-[var(--divider)] bg-card px-2 sm:gap-2">
        {!narrow && <Link to="/overview" aria-label={`${BRAND_NAME} Home`} className="flex shrink-0 items-center gap-2 text-sm font-semibold">
          <ContextSpaceIcon size={20} />{BRAND_NAME}
        </Link>}
        {!allWork && <button type="button" ref={menuButton} data-testid="workspace-menu-toggle" data-workspace-navigation-opener="" onClick={toggleMenu} aria-label={workspace ? 'Menu' : 'All work'}
          aria-expanded={workspace ? docked || sheet : undefined} aria-keyshortcuts="z ["
          className="flex min-h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-sm hover:bg-accent">
          <PanelLeft size={15} /> <span className="max-[380px]:sr-only">{workspace ? 'Menu' : 'All work'}</span>
        </button>}
        {narrow && <span className="min-w-0 flex-1 truncate text-sm font-semibold max-[540px]:invisible" title={title}>{title ?? BRAND_NAME}</span>}
        {(!sheet || docked) && <button type="button" ref={findButton} onClick={() => find()} aria-keyshortcuts="Control+k Meta+k"
          className={cn('flex min-h-7 shrink-0 items-center gap-2 rounded-md px-2 text-xs hover:bg-accent',
            !narrow && 'mx-auto min-w-0 w-full max-w-sm shrink border border-border text-muted-foreground')} aria-label="Find">
          <Search size={14} /> <span className="max-sm:sr-only truncate">{narrow ? 'Find' : 'Find workspaces, files and conversations'}</span>
          {!narrow && <kbd className="ml-auto">Ctrl K</kbd>}
        </button>}
        {!narrow && workspace && !docked && <Button variant="ghost" size="sm" disabled={!previous}
          onClick={switchBack} aria-keyshortcuts="Alt+J" title={previous && titleOf(previous)}>
          <ArrowLeft size={14} /> Switch back <kbd>Alt J</kbd>
        </Button>}
        {(!sheet || docked) && menuActions}
        {props.updateNotice && <div aria-label={props.updateFailed ? "Update needs attention" : "Update available"}>{props.updateNotice}</div>}
      </header>
      {workspace && !archived && narrow && <nav inert={sheet || undefined} aria-label="Workspace shortcuts"
        className="flex shrink-0 justify-around border-b bg-muted/30 px-1 text-xs [&>*]:flex [&>*]:min-h-9 [&>*]:items-center [&>*]:gap-1 [&>*]:rounded-md [&>*]:px-1 [&>*:hover]:bg-accent [&>*[aria-current]]:bg-primary/10 [&>*[aria-current]]:text-primary">
        <button type="button" onClick={() => openConversation(workspace.branchName)}
          aria-current={section === 'chat' && !codeOpen && modes[workspace.branchName] !== 'cli' ? 'page' : undefined}>
          <MessageSquare size={14} /> Conversation
        </button>
        <button type="button" onClick={review} aria-current={codeOpen ? 'page' : undefined}><FileDiff size={14} /> Review</button>
        <Link to={workspaceMenuPath(workspace.branchName, 'pulls')} aria-current={!codeOpen && section === 'pulls' ? 'page' : undefined}>
          <GitPullRequest size={14} /> Pull requests
        </Link>
      </nav>}
      <div className="flex min-h-0 min-w-0 flex-1" inert={sheet && !docked || undefined}
        aria-hidden={sheet && !docked || undefined}>
        {docked && <div className={cn('relative flex shrink-0', !resizing && 'motion-safe:transition-[width] motion-safe:duration-150')}
          style={{ width: menuWidth }}>
          {menu}
          <SidebarResizeHandle width={menuWidth} onResize={setWidth} onReset={reset} onDraggingChange={setResizing} />
        </div>}
        {typeof children === 'function' ? children(allWork ? (
          <AllWork {...props} from={allWorkFrom} archivedInitially={Boolean(state?.archived)} attentive={attentive}
            questionStatus={questionStatus} onBack={leaveAllWork} onGlobalNavigate={leaveForGlobalDestination} onResume={openConversation} onUnpin={entry => {
              const origin = allWorkFrom && parseWorkspacePath(allWorkFrom);
              if (allWorkFromKey && origin && [entry.branchName, entry.id].includes(origin.workspace)) {
                markChatEntryUnpinned(allWorkFromKey);
              }
            }} />
        ) : null) : children}
      </div>
      {workspace && <footer className="flex min-h-7 shrink-0 items-center gap-2 border-t border-[var(--divider)] bg-card px-3 text-xs text-muted-foreground">
        <span className="min-w-0 max-w-[45%] shrink-0 truncate" title={title}>{title}</span>
        <FooterRepositories key={workspace.branchName} workspace={workspace.branchName} groups={groups} readonly={archived}
          warning={needsPreparing ? 'A reference repo needs preparing for editing' : drift ? 'A repo is on a different branch' : undefined} />
      </footer>}
      <Sheet open={sheet && !docked} onOpenChange={setSheet}>
        <SheetPopup side="left" showCloseButton={false} finalFocus={() => connections ? false : allWork ? allWorkHeading() : finalFocus(menuButton.current)}
          initialFocus={menuFirst} className={narrow ? 'w-full max-w-none' : 'w-[min(280px,88vw)]'}>
          <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-[var(--divider)] px-3">
            <SheetTitle className="sr-only">Workspace menu</SheetTitle>
            {sheet && !docked && menuActions}
            <SheetClose render={<IconButton label="Close menu" icon={<X />} />} />
          </div>
          {menu}
        </SheetPopup>
      </Sheet>
      <Dialog open={connections} onOpenChange={setConnections}>
        <DialogPopup finalFocus={() => finalFocus(connectionOpener.current)} className="gap-3 p-5">
          <DialogTitle>Connections</DialogTitle>
          {agents.isError ? <Button variant="outline" onClick={() => void agents.checkAgain()}>Check again</Button>
            : !agents.data ? <p role="status" className={META}>Checking installed agents…</p>
              : <ul className="space-y-2 text-sm">{agents.data.map(agent => <li key={agent.id} className="flex items-center justify-between gap-3">
                <span>{agent.name}</span><span className={META}>{agent.installed ? 'Connected' : agent.problem || 'Unavailable'}</span>
              </li>)}</ul>}
          {branch && conversationBusy && <p id="connections-busy" className={META}>Finish or stop the current turn to choose another agent.</p>}
          <div className="flex flex-wrap gap-2">
            {branch && <Button size="sm" variant="outline" disabled={conversationBusy} aria-describedby={conversationBusy ? 'connections-busy' : undefined}
              onClick={() => { setConnections(false); openConversation(branch, true); }}>Choose an agent</Button>}
            <Button size="sm" variant="ghost" render={<Link to="/settings" />}>Settings</Button>
            <DialogClose render={<Button size="sm" variant="ghost" />} className="sr-only">Close connections</DialogClose>
          </div>
        </DialogPopup>
      </Dialog>
    </div>
  );
}
