import { isChatToggleKey } from '../app/chatToggleKey.js';
import { workspaceDraftKeys } from '../lib/draftStorage.js';
import { isAskLine, type AskLine } from '../features/board/askText.js';
import { pointAndAskText, type LineRange } from '../features/board/lineNotes.js';
import { lazy, Suspense, useState, useEffect, useCallback, useRef, type ComponentProps } from 'react';
import {
  Archive,
  ArchiveRestore,
  Copy,
  Trash2,
  FolderGit2,
  Terminal,
  Code2,
  ChevronDown,
  Sparkles,
  MessagesSquare,
  X,
  PanelLeftClose,
  PanelLeftOpen,
  Columns2,
} from 'lucide-react';
import { VscVscode, VscVscodeInsiders } from 'react-icons/vsc';
import { AntigravityIcon } from '../components/icons/AntigravityIcon.js';
import type { Feature, WorkspaceStatus, RepoInfo } from '../types.js';
import { API_BASE } from '../lib/apiBase.js';
import { perfMark } from '../lib/perfMarks.js';
import { BRAND_NAME, LEGACY_BRAND_NAME } from '../brand.js';
import { WorkspaceHeader } from '../features/workspace-shell/WorkspaceHeader.js';
import type { RememberBoardPlace } from '../features/workspace-shell/useWorkspacePlaces.js';
import { ARCHIVED_RECORD_LABEL, SECTION_LABELS, visibleSection, type WorkspaceSection } from '../features/workspace-shell/destinations.js';
import { useLocation } from 'react-router-dom';
import { parseWorkspacePath } from '../features/chat/chatRoute.js';
import { ArchivedNotice, ArchivedWorkspaceView } from '../features/workspace-shell/ArchivedWorkspaceView.js';
import { cockpitStore, upcastWorkspaceToCockpit } from '../features/cockpit/cockpitStore.js';

const renderEditorIcon = (id: string, name: string) => {
  const lower = `${id} ${name}`.toLowerCase();
  if (lower.includes('insiders')) {
    return <VscVscodeInsiders size={15} className="text-[#24C05A] shrink-0" />;
  }
  if (lower.includes('code') || lower.includes('vscode')) {
    return <VscVscode size={15} className="text-[#007ACC] shrink-0" />;
  }
  if (lower.includes('antigravity')) {
    return <AntigravityIcon className="size-3.5 shrink-0" />;
  }
  if (lower.includes('cursor')) {
    return <Sparkles size={14} className="text-purple-400 shrink-0" />;
  }
  if (lower.includes('powershell') || lower.includes('pwsh')) {
    return <Terminal size={14} className="text-info-foreground shrink-0" />;
  }
  if (lower.includes('cmd') || lower.includes('command prompt')) {
    return <Terminal size={14} className="text-warning-foreground shrink-0" />;
  }
  return <Code2 size={14} className="shrink-0" />;
};

import {
  Button,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  IconButton,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  Spinner,
} from '../design/index.js';
import { AddRepoPicker } from '../components/AddRepoPicker.js';
import {
  useConfig,
  useWorkspaceLaunchTargets,
  useWorkspaceLifecycle,
  useWorkspaceRepositories,
} from '../lib/api/queries.js';
import { repoName } from '../lib/status.js';
import { apiFetch } from '../lib/api/client.js';
import { cn } from '../lib/utils.js';
import { toErrorMessage } from '../lib/errors.js';
import { SessionHistory } from '../features/sessions/SessionHistory.js';
import { useFloatingChat } from '../features/chat/floatingChatStore.js';
import { ChatDockSlot } from '../features/chat/ChatDockSlot.js';
import { CHAT_LAYOUT, chatLayout, fittingChatPercent, hasRoomBeside, reviewChatPlacement, useChatLayout } from '../features/chat/chatLayout.js';
import { useMediaQuery } from '../design/index.js';
import { focusWorkspaceChat } from '../features/chat/focusChat.js';
import { useElementWidth } from '../lib/useElementWidth.js';
import { WorkspaceTabs } from '../features/workspace-home/WorkspaceTabs.js';
import { useRunningTerminals } from '../features/chat/useRunningTerminals.js';
import { WorkspaceSkillsTab } from '../features/skills/WorkspaceSkillsTab.js';
import { PullRequestsView, type PullRequestJump, type ShownPullRequest } from '../features/pulls/PullRequestsView.js';
import { GoToFileDialog, type GoToFileChoice, type GoToFileEntry } from '../features/go-to-file/index.js';
import { CodeWindowSlot } from '../features/changes/CodeWindowSlot.js';
import { WorkspaceSummary } from '../features/overview/WorkspaceSummary.js';
import { WorkspaceDomainSettings } from '../features/workspace-settings/WorkspaceDomainSettings.js';
import { summaryRepositories, summarySource } from '../features/overview/workspaceSummaryModel.js';
import { useRepoChanges } from '../features/changes/useRepoChanges.js';
import { workspaceTitle } from '../features/overview/workspaceTitle.js';
import type { WorktreeTitleOverride } from '../features/worktrees/worktreeStore.js';
import { boardOverviewRequests, openBoardStep, openCodeWindow, reopenParkedCodeWindow, showBoardOverview, useCodeWindowFile, useCodeWindowOpen, useCodeWindowParked } from '../features/workspace-shell/openRequests.js';
import type { CommitStepLink } from '../features/board/commitContext.js';

type SubTab = WorkspaceSection;

/** The Pull requests view's PR, the last PR file it showed, and a Go to file jump for it: all for one work. */
interface PrTrack { ws: string; shown: ShownPullRequest | null; lastFile: GoToFileEntry | null; jump: PullRequestJump | null }

// React Flow is only needed once the Board is opened, so it loads then, in a chunk of its own.
const BoardSection = lazy(() => import('../features/board/BoardSection.js').then((module) => ({ default: module.BoardSection })));
const DocumentsPage = lazy(() => import('../features/documents/DocumentsPage.js').then((module) => ({ default: module.DocumentsPage })));

// Per workspace, the sections already opened. Module scope keeps them across route changes in a session.
const visitedByWorkspace = new Map<string, Set<WorkspaceSection>>();
function workspaceMemory<T>(store: Map<string, T>, id: string, create: () => T): T {
  let value = store.get(id);
  if (!value) { value = create(); store.set(id, value); }
  return value;
}

interface WorkspacesPageProps {
  customTitles: Record<string, WorktreeTitleOverride>;
  workspaces: Feature[];
  workspaceStatuses: Record<string, WorkspaceStatus>;
  workspacesLoading?: boolean;
  fetchWorkspaces?: () => Promise<void>;
  selectedId: string | null;
  rememberBoardPlace?: RememberBoardPlace;
  subTab: SubTab;
  onSelect?: (id: string) => void;
  onSelectTab: (id: string, tab: SubTab) => void;
  handleCopyPrompt: (ws: Feature) => void;
  handleDeleteWorkspace: (wsName: string) => Promise<void>;
  /** Opens the archive dialog for a workspace. */
  handleArchiveWorkspace?: (wsName: string) => void;
  /** Restores an archived workspace as active. */
  handleUnarchiveWorkspace?: (wsName: string) => Promise<void>;
  deleteWsLoading: string | null;
  repos: RepoInfo[];
  addRepoLoading: boolean;
  handleAddRepo: (wsName: string, repoPath: string) => Promise<void>;
  showToast?: (message: string, type?: 'success' | 'error' | 'info', duration?: number) => void;
  sessionProps: Omit<ComponentProps<typeof SessionHistory>, 'ws'>;
  /** What Code needs to commit, finish and sync. */
  changesProps?: { gitChanges?: { repoName: string; files?: unknown[] }[]; [key: string]: unknown };
}

export function WorkspacesPage(props: WorkspacesPageProps) {
  const {
    workspaces,
    workspaceStatuses,
    selectedId,
    subTab: requestedSubTab,
    onSelectTab,
    handleCopyPrompt,
    handleDeleteWorkspace,
    handleArchiveWorkspace,
    handleUnarchiveWorkspace,
    deleteWsLoading,
    repos,
    addRepoLoading,
    handleAddRepo,
    showToast,
    sessionProps,
    changesProps,
  } = props;

  const titleOf = (workspace: Feature) => workspaceTitle(workspace, props.customTitles[workspace.branchName]?.title);
  const selected = workspaces.find((w) => w.branchName === selectedId) ?? null;
  // An archived workspace shows only its record; deep links elsewhere land on its overview. With no section in the
  // address, it opens on that record rather than on the plan, where an active workspace opens.
  const archived = Boolean(selected?.archivedAt);
  const { pathname, state: routeState, key: routeKey } = useLocation();
  const bareAddress = parseWorkspacePath(pathname) !== null && !/^\/workspaces\/[^/]+\/[^/]+/.test(pathname);
  const subTab = archived && bareAddress ? 'overview' : visibleSection(requestedSubTab, archived);
  const [restoring, setRestoring] = useState(false);
  const handleRestore = async () => {
    if (!selected || !handleUnarchiveWorkspace) return;
    setRestoring(true);
    try {
      await handleUnarchiveWorkspace(selected.branchName);
    } finally {
      setRestoring(false);
    }
  };
  const selectedBranch = selected?.branchName;
  useEffect(() => {
    if (selectedBranch) perfMark('cs:ws-header', { id: selectedBranch, tab: subTab });
  }, [selectedBranch, subTab]);
  const selectedMode = selected?.mode ?? 'worktree';
  const { openCli: openChat, openDraft, modes: chatModes, activeTab, splitTab, setSplitTab } = useFloatingChat();
  // The chat is the centre of the screen. Other parts open as a panel beside it when there is room, and by themselves when not.
  const layout = useChatLayout();
  const runningTerminals = useRunningTerminals();
  const [body, setBody] = useState<HTMLDivElement | null>(null);
  // The destination, right of the chat: Review lies over it, so the two stay side by side.
  const [panelEl, setPanelEl] = useState<HTMLDivElement | null>(null);
  const bodyWidth = useElementWidth(body);
  const wideEnoughForSplit = useMediaQuery('(min-width: 901px)');
  const roomBeside = wideEnoughForSplit && hasRoomBeside(bodyWidth);
  // The Board keeps its share of the width; the chat takes what is left beside the divider and the rail. The saved share is held
  // back on a narrow body so the Board always keeps room.
  const chatPercent = fittingChatPercent(layout.percent, bodyWidth);
  const dragDivider = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !body) return;
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const move = (next: PointerEvent) => {
      const bounds = body.getBoundingClientRect();
      if (bounds.width > 0) {
        // The chat is the left pane: its share is what lies left of the pointer
        const leftWidth = next.clientX - bounds.left;
        chatLayout.setPercent((leftWidth / bounds.width) * 100);
      }
    };
    const stop = (end: PointerEvent) => {
      if (target.hasPointerCapture(end.pointerId)) target.releasePointerCapture(end.pointerId);
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', stop);
      target.removeEventListener('pointercancel', stop);
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', stop);
    target.addEventListener('pointercancel', stop);
  };

  // A press of "Open the Board" that the Board has not taken yet (it may still be loading) is dropped when the person goes
  // anywhere but the Board, so a later visit is not met with it.
  const selectedBranchName = selected?.branchName;
  useEffect(() => {
    if (selectedBranchName && subTab !== 'board') boardOverviewRequests.discard(selectedBranchName);
  }, [selectedBranchName, subTab]);

  const askInChat = useCallback(async (message: string, onSaved?: () => void, preserveFocus = false) => {
    if (!selected) return false;
    if (roomBeside) chatLayout.setHidden(false);
    openDraft(selected.branchName, message, !roomBeside, workspaceDraftKeys(selected).current, onSaved);
    if (!preserveFocus) focusWorkspaceChat(selected.branchName);
    return true;
  }, [selected, roomBeside, openDraft]);

  const askInCLI = useCallback((context: string | AskLine, range?: LineRange) => {
    if (isAskLine(context)) return askInChat(context.line, undefined, context.preserveFocus);
    return askInChat(range ? pointAndAskText(context, range.line, range.endLine) : `Regarding ${context}: `);
  }, [askInChat]);

  const [isLegacy, setIsLegacy] = useState(false);
  const [migrating, setMigrating] = useState(false);
  const summaryRetry = subTab === 'overview' && !archived ? false : undefined;
  const lifecycleQuery = useWorkspaceLifecycle(selected?.branchName ?? null, { retry: summaryRetry });
  const lifecycleData = lifecycleQuery.data;
  const repositoryQuery = useWorkspaceRepositories(selected?.branchName ?? null);
  const liveRepositories = repositoryQuery.data;
  const codeOpen = useCodeWindowOpen(selectedBranch ?? '');
  const codeWindowFile = useCodeWindowFile(selectedBranch ?? '');
  const reviewParked = useCodeWindowParked(selectedBranch ?? '');
  const [goToFileOpenSeq, setGoToFileOpenSeq] = useState(0);
  // What the Pull requests view shows, kept with the work it belongs to: another work never reads it. (Not reset in an
  // effect: the new work's view tells its PR first, and a reset after that would wipe it.)
  const [prTrack, setPrTrack] = useState<PrTrack | null>(null);
  const prMine = prTrack && prTrack.ws === selectedBranch ? prTrack : null;
  const shownPr = prMine?.shown ?? null;
  const lastPrFile = prMine?.lastFile ?? null;
  const prJump = prMine?.jump ?? null;
  const prJumpSeq = useRef(0);

  const handleShownPrChange = useCallback((next: ShownPullRequest | null) => {
    if (!selectedBranch) return;
    setPrTrack((prev) => {
      const mine = prev && prev.ws === selectedBranch ? prev : { ws: selectedBranch, shown: null, lastFile: null, jump: null };
      return {
        ws: selectedBranch,
        shown: next,
        lastFile: next?.currentFile ? { repo: next.repo, path: next.currentFile } : mine.lastFile,
        // A jump is for the PR on screen: once none is (the view left, or shows an error), it is done with.
        jump: next ? mine.jump : null,
      };
    });
  }, [selectedBranch]);

  const openGoToFile = useCallback(() => {
    setGoToFileOpenSeq((seq) => seq + 1);
  }, []);

  const goToFileOpenTarget: GoToFileEntry | null = codeOpen && codeWindowFile
    ? { repo: codeWindowFile.repoName, path: codeWindowFile.file }
    : subTab === 'pulls' && shownPr?.currentFile
      ? { repo: shownPr.repo, path: shownPr.currentFile }
      : codeWindowFile
        ? { repo: codeWindowFile.repoName, path: codeWindowFile.file }
        : lastPrFile;

  const handleGoToFileChoose = useCallback((choice: GoToFileChoice) => {
    if (!selected) return;
    if (subTab === 'pulls' && !codeOpen && shownPr && shownPr.repo === choice.repo && shownPr.files.includes(choice.path)) {
      prJumpSeq.current += 1;
      const jump: PullRequestJump = { repo: shownPr.repo, number: shownPr.number, path: choice.path, line: choice.line, seq: prJumpSeq.current };
      setPrTrack((prev) => (prev && prev.ws === selected.branchName ? { ...prev, jump } : prev));
      return;
    }
    const repoPath = liveRepositories?.find((r) => r.name === choice.repo)?.path
      ?? selected.repos.find((p) => repoName(p) === choice.repo)
      ?? '';
    openCodeWindow(selected.branchName, {
      file: { repoName: choice.repo, repoPath, file: choice.path, line: choice.line },
      opener: choice.opener,
    });
  }, [selected, subTab, codeOpen, shownPr, liveRepositories]);
  const reviewPlacement = reviewChatPlacement(roomBeside, layout.hidden);
  // Review beside the chat while it is open and there is room; otherwise it has the page to itself.
  const reviewBeside = codeOpen && !archived && reviewPlacement === 'beside';
  // Review over the Terminal view with no chat beside it (full width, or no room) covers the chat slot: it counts as off screen, so
  // the dock is hidden (no Tab into it) and does not mark a question seen.
  const chatCovered = codeOpen && !reviewBeside;

  const showChatFromReview = useCallback(() => {
    if (!selectedBranch) return;
    if (roomBeside) chatLayout.setHidden(false);
    // Also from the Terminal view: Review's entry stays behind a new one, so Browser Back returns to the parked Review
    else onSelectTab(selectedBranch, 'chat');
    focusWorkspaceChat(selectedBranch);
  }, [selectedBranch, roomBeside, onSelectTab]);
  // Ctrl+` (Cmd+J): with a destination open, Expand it or show the chat beside it again (where there is no room for both,
  // the chat takes the page); on the chat alone, the Board opens beside it. Review counts as the destination while it is open.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!isChatToggleKey(event) || !selectedBranch || archived) return;
      event.preventDefault();
      // An open Review is the destination beside the chat. Where the two do not fit, Review takes the key itself and runs its own
      // Show chat, which also keeps its place in the history.
      if (codeOpen) {
        if (roomBeside) chatLayout.toggleHidden();
      } else if (subTab === 'chat') {
        if (!roomBeside) return;
        chatLayout.setHidden(false);
        onSelectTab(selectedBranch, 'board');
      } else if (roomBeside) {
        chatLayout.toggleHidden();
      } else {
        onSelectTab(selectedBranch, 'chat');
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedBranch, archived, subTab, roomBeside, onSelectTab, codeOpen]);
  const { query: changesQuery } = useRepoChanges(selectedBranch ?? '', { enabled: Boolean(selectedBranch) && !archived, paused: codeOpen, retry: summaryRetry });
  const summaryChanges = summarySource(changesQuery);
  const summaryVerification = summarySource({
    ...lifecycleQuery,
    data: lifecycleData && (lifecycleData.repoVerifications ?? lifecycleData.report?.repos ?? []),
  });
  const headerVerification = summaryRepositories({ repos: selected?.repos ?? [], changes: summaryChanges, verification: summaryVerification }).verification;
  const reportStatus = lifecycleQuery.isError ? undefined : lifecycleData?.report?.overallStatus;
  const hasRepoProofs = Boolean(lifecycleData?.repoVerifications?.length || lifecycleData?.report?.repos?.length);
  // Older reports can record an aggregate pass or failure without listing per-repo proofs.
  const aggregateFailed = reportStatus === 'fail' || reportStatus === 'timeout';
  const aggregatePassed = !hasRepoProofs && (reportStatus === 'pass' || reportStatus === 'pass_dirty');
  const rawHeaderStatus = aggregateFailed ? 'fail' : aggregatePassed ? 'pass' : headerVerification;
  // On Overview, hide the header check while loading and report a failed /lifecycle read explicitly.
  // On other workspace tabs, keep the quiet "Not checked yet" icon until a lifecycle payload arrives.
  const headerStatus = subTab !== 'overview' && !lifecycleData && (rawHeaderStatus === 'loading' || rawHeaderStatus === 'unknown')
    ? 'idle'
    : rawHeaderStatus;
  const visitedSections = workspaceMemory(visitedByWorkspace, selected?.branchName ?? '', () => new Set<WorkspaceSection>());
  visitedSections.add(subTab);

  useEffect(() => {
    if (!selected) return;
    const st = workspaceStatuses[selected.branchName];
    const cockpitData = upcastWorkspaceToCockpit(
      selected,
      lifecycleData?.lifecycle ?? null,
      st,
      undefined,
      lifecycleData?.report ?? null,
      liveRepositories,
    );
    cockpitStore.setWorkspaceData({
      workspaceId: selected.branchName,
      workspaceTitle: cockpitData.workspaceTitle,
      workspaceIntent: cockpitData.workspaceIntent,
      iterations: cockpitData.iterations,
      worktrees: cockpitData.worktrees,
      gateStatus: cockpitData.gateStatus,
    });
  }, [selected, workspaceStatuses, lifecycleData, liveRepositories]);

  useEffect(() => {
    if (!selected?.branchName) {
      setIsLegacy(false);
      return;
    }
    const controller = new AbortController();
    fetch(`${API_BASE}/api/workspace/${encodeURIComponent(selected.branchName)}/migration-status`, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : { isLegacy: false }))
      .then((data) => {
        if (!controller.signal.aborted) setIsLegacy(Boolean(data?.isLegacy));
      })
      .catch(() => {
        if (!controller.signal.aborted) setIsLegacy(false);
      });
    return () => controller.abort();
  }, [selected?.branchName]);

  const handleMigrateWorkspace = async () => {
    if (!selected?.branchName || migrating) return;
    setMigrating(true);
    try {
      const res = await fetch(`${API_BASE}/api/workspace/${encodeURIComponent(selected.branchName)}/migrate`, {
        method: 'POST',
      });
      if (!res.ok) throw new Error('Migration failed');
      showToast?.(`Workspace successfully upgraded to native ${BRAND_NAME}!`, 'success');
      setIsLegacy(false);
      props.fetchWorkspaces?.();
    } catch (e) {
      showToast?.(toErrorMessage(e, 'Failed to migrate workspace'), 'error');
    } finally {
      setMigrating(false);
    }
  };

  const availableRepos = selected
    ? repos.filter((r) => {
        const selectedNames = new Set(selected.repos.map((rp) => repoName(rp)));
        const selectedPaths = new Set([...selected.repos, ...(selected.originalRepos ?? [])]);
        return !selectedPaths.has(r.path) && !selectedNames.has(r.name);
      })
    : [];

  const launchTargets = useWorkspaceLaunchTargets();
  const config = useConfig().data?.config;
  const [openingEditor, setOpeningEditor] = useState<string | null>(null);

  const availableEditors = launchTargets.data?.filter((t) => t.kind === 'editor' && t.available) ?? [];
  const preferredEditorId = config?.defaultEditor
    ? ({
        code: 'vscode',
        vscode: 'vscode',
        'code-insiders': 'vscode-insiders',
        'vscode-insiders': 'vscode-insiders',
        cursor: 'cursor',
        antigravity: 'antigravity',
        idea: 'intellij',
        intellij: 'intellij',
        webstorm: 'webstorm',
        charm: 'pycharm',
        pycharm: 'pycharm',
        subl: 'sublime',
        sublime: 'sublime',
        zed: 'zed',
        windsurf: 'windsurf',
      } as Record<string, string>)[config.defaultEditor] || config.defaultEditor
    : undefined;

  const primaryEditor = (preferredEditorId ? availableEditors.find((e) => e.id === preferredEditorId) : undefined)
    || availableEditors.find((e) => e.id === 'vscode-insiders')
    || availableEditors.find((e) => e.id === 'vscode')
    || availableEditors[0];

  const handleOpenEditor = async (targetId: string) => {
    if (openingEditor || !selected) return;
    setOpeningEditor(targetId);
    try {
      await apiFetch(`/api/workspace/${encodeURIComponent(selected.branchName)}/launch`, {
        method: 'POST',
        body: JSON.stringify({ targetId }),
      });
      showToast?.(`Opened workspace in ${targetId}.`, 'success');
    } catch (e) {
      showToast?.(`Failed to open ${targetId}: ${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setOpeningEditor(null);
    }
  };

  const migrationNotice = isLegacy && (
    <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs">
      <span className="text-warning-foreground">
        <strong className="font-semibold">Legacy {LEGACY_BRAND_NAME} workspace.</strong> Upgrade to use the current workspace format.
      </span>
      <Button variant="outline" size="sm" onClick={() => void handleMigrateWorkspace()} disabled={migrating}>
        {migrating ? 'Upgrading…' : `Migrate to ${BRAND_NAME}`}
      </Button>
    </div>
  );

  const renderInspector = () => {
    if (!selected) return null;
    const st = workspaceStatuses[selected.branchName];
    const totalChangedFiles = st?.changedFiles ?? 0;
    const showPanel = subTab !== 'chat' || reviewBeside;
    // The plan is the workspace's home. A running session shows beside it when there is room; with none running, the
    // plan has the sessions beside it instead, so starting one is a click.
    const runningCount = (runningTerminals.data ?? []).filter((terminal) => terminal.workspace === selected.branchName && terminal.state === 'running').length;
    const sessionRunning = runningCount > 0;
    const showChat = !archived && ((subTab === 'chat' && !chatCovered) || reviewBeside || (roomBeside && !layout.hidden && (subTab !== 'plan' || sessionRunning)));
    const sessionsOnPlan = !archived && subTab === 'plan' && !showChat;

    const panelActions = <>
      {roomBeside && !archived && (
        <IconButton
          size="sm"
          label={layout.hidden ? 'Show the chat beside this' : 'Hide the chat and give this the whole width'}
          icon={layout.hidden ? <PanelLeftOpen /> : <PanelLeftClose />}
          onClick={() => chatLayout.toggleHidden()}
        />
      )}
      {/* The keyboard goes to the chat's composer: the menu item that opened this may be folded away */}
      {!archived && <IconButton size="sm" label="Close this panel and give the chat the whole screen" icon={<X />} onClick={() => { onSelectTab(selected.branchName, 'chat'); focusWorkspaceChat(selected.branchName); }} />}
    </>;

    const PanelTitle = subTab === 'overview' ? 'h2' : 'p';
    const sectionLabel = archived && subTab === 'overview' ? ARCHIVED_RECORD_LABEL : SECTION_LABELS[subTab];

    return (
      <div className="flex h-full min-h-0 min-w-0 flex-col w-full">
        <WorkspaceHeader
          className={subTab === 'documents' ? 'hidden md:block' : undefined}
          compact={showChat}
          nowLine={subTab === 'board'}
          workspaceId={selected.branchName}
          title={titleOf(selected)}
          branchName={titleOf(selected) !== selected.branchName ? selected.branchName : undefined}
          mode={selectedMode}
          repoCount={selected.repos.length}
          changedFiles={st ? totalChangedFiles : null}
          warns={!archived}
          verification={{
            overallStatus: headerStatus,
            durationMs: lifecycleData?.report?.durationMs,
          }}
          showProgressInCompact={subTab === 'overview'}
          showVerificationLabel={subTab === 'overview'}
          actions={<>
              {primaryEditor && !archived && (
                // On a phone the title and the menu need the room; the editor opens on the computer, not the phone.
                <div className="hidden sm:contents">{availableEditors.length > 1 ? (
                  <div className="inline-flex h-7 items-center rounded-md border border-border/40 bg-muted/20 text-xs transition-colors">
                    <button
                      type="button"
                      disabled={Boolean(openingEditor)}
                      onClick={() => void handleOpenEditor(primaryEditor.id)}
                      title={`Open in ${primaryEditor.name}`}
                      aria-label={`Open in ${primaryEditor.name}`}
                      className="inline-flex h-full items-center px-2 text-foreground hover:bg-muted/40 transition-colors cursor-pointer rounded-l-md disabled:opacity-50"
                    >
                      {openingEditor === primaryEditor.id ? <Spinner className="size-3.5" /> : renderEditorIcon(primaryEditor.id, primaryEditor.name)}
                    </button>
                    <Menu>
                      <MenuTrigger aria-label="Choose editor" title="Choose editor" className="inline-flex h-full w-6 items-center justify-center text-muted-foreground hover:bg-muted/40 hover:text-foreground transition-colors cursor-pointer rounded-r-md border-l border-border/30">
                        <ChevronDown size={11} />
                      </MenuTrigger>
                      <MenuPopup align="end" className="w-52">
                        <div className="px-2 py-1 text-xs font-medium text-muted-foreground">
                          Open in Editor
                        </div>
                        {availableEditors.map((ed) => (
                          <MenuItem
                            key={ed.id}
                            onClick={() => void handleOpenEditor(ed.id)}
                            className={cn(
                              'flex items-center justify-between text-xs py-1.5',
                              ed.id === primaryEditor.id && 'font-bold text-primary bg-primary/5'
                            )}
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              {renderEditorIcon(ed.id, ed.name)}
                              <span className="truncate">{ed.name}</span>
                            </div>
                            {ed.id === primaryEditor.id && <span className="text-xs text-primary font-mono">(default)</span>}
                          </MenuItem>
                        ))}
                      </MenuPopup>
                    </Menu>
                  </div>
                ) : (
                  <IconButton
                    size="sm"
                    label={`Open in ${primaryEditor.name}`}
                    disabled={Boolean(openingEditor)}
                    onClick={() => void handleOpenEditor(primaryEditor.id)}
                    icon={openingEditor === primaryEditor.id ? <Spinner className="size-3.5" /> : renderEditorIcon(primaryEditor.id, primaryEditor.name)}
                  />
                )}</div>
              )}


              {/* A second workspace docks beside the chat on screen, so only that workspace offers it. */}
              {!archived && activeTab === selected.branchName && (
                <Menu>
                  <MenuTrigger
                    aria-label="Dock a second workspace"
                    className={cn(
                      'grid size-7 place-items-center rounded-md border border-border/40 transition-colors cursor-pointer',
                      splitTab ? 'text-primary bg-primary/10 border-primary/40' : 'text-muted-foreground bg-muted/20 hover:border-border/70 hover:bg-muted/40 hover:text-foreground'
                    )}
                    title="Dock a second workspace"
                  >
                    <Columns2 size={13} />
                  </MenuTrigger>
                  <MenuPopup align="end" className="max-h-72 w-56 overflow-y-auto p-1.5">
                    {splitTab && (
                      <MenuItem onClick={() => setSplitTab(null)} className="text-xs">
                        Close docked workspace
                      </MenuItem>
                    )}
                    {workspaces
                      .filter((workspace) => workspace.branchName !== selected.branchName)
                      .map((workspace) => (
                        <MenuItem
                          key={workspace.branchName}
                          onClick={() => setSplitTab(workspace.branchName)}
                          className="flex items-center gap-2 text-xs"
                        >
                          <FolderGit2 className="size-3" />
                          <span className="truncate" title={titleOf(workspace)}>{titleOf(workspace)}</span>
                          {splitTab === workspace.branchName && (
                            <span className="ml-auto text-primary font-medium">Docked</span>
                          )}
                        </MenuItem>
                      ))}
                    {workspaces.length < 2 && (
                      <p className="p-2 text-xs text-muted-foreground">
                        Open another workspace to dock it here.
                      </p>
                    )}
                  </MenuPopup>
                </Menu>
              )}

          </>}
          menuItems={<>
                  <MenuItem onClick={() => handleCopyPrompt(selected)} className="flex items-center gap-2 text-xs py-1.5">
                    <Copy size={12} /> <span>Copy AI Context</span>
                  </MenuItem>
                  {archived ? (
                    handleUnarchiveWorkspace && (
                      <MenuItem onClick={() => void handleRestore()} disabled={restoring} className="flex items-center gap-2 text-xs py-1.5">
                        <ArchiveRestore size={12} /> <span>{restoring ? 'Restoring…' : 'Restore workspace'}</span>
                      </MenuItem>
                    )
                  ) : (
                    handleArchiveWorkspace && (
                      <MenuItem onClick={() => handleArchiveWorkspace(selected.branchName)} className="flex items-center gap-2 text-xs py-1.5">
                        <Archive size={12} /> <span>Archive workspace…</span>
                      </MenuItem>
                    )
                  )}
                  <MenuItem
                    onClick={() => void handleDeleteWorkspace(selected.branchName)}
                    disabled={deleteWsLoading === selected.branchName}
                    className="flex items-center gap-2 text-xs py-1.5 text-destructive hover:bg-destructive/10"
                  >
                    <Trash2 size={12} />
                    <span>{deleteWsLoading === selected.branchName ? 'Deleting…' : 'Delete workspace…'}</span>
                  </MenuItem>
          </>}
        />
        {/* Tab Navigation & Content Container */}
        <div ref={setBody} className="flex min-h-0 flex-1 flex-col md:flex-row">
          {!archived && (
            <CodeWindowSlot
              key={selected.branchName}
              ws={selected}
              cover={reviewBeside && panelEl ? panelEl : body}
              chatPlacement={reviewPlacement}
              onShowChat={showChatFromReview}
              sectionProps={changesProps as never}
              showToast={showToast}
              askInCLI={askInCLI}
              askAI={askInChat}
              returnTo={subTab === 'chat' ? chatModes[selected.branchName] === 'cli' ? 'terminal' : 'conversation' : subTab === 'overview' ? 'overview' : 'board'}
              onOpenStep={(step: CommitStepLink) => {
                openBoardStep(selected.branchName, step);
                if (subTab !== 'board') onSelectTab(selected.branchName, 'board');
              }}
            />
          )}
          {showChat && (
            <div className="flex h-full min-h-0 min-w-0 flex-col" style={{ flex: showPanel ? '1 1 0%' : '1 1 100%' }}>
              {/* Where Review and the chat do not fit side by side, the chat has the page and Review waits, one press away. */}
              {subTab === 'chat' && !roomBeside && reviewParked && !codeOpen && (
                <div data-testid="review-parked" className="flex shrink-0 items-center gap-2 border-b border-border bg-muted/30 px-3 py-1.5 text-xs">
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">Review is open, with your file and place kept</span>
                  <Button size="sm" variant="outline" className="shrink-0" onClick={() => reopenParkedCodeWindow(selected.branchName)}>Show Review</Button>
                </div>
              )}
              {/* The chat is not rendered here: it lives above the router and sits over this box, so it stays alive. */}
              <div className="min-h-0 flex-1"><ChatDockSlot /></div>
            </div>
          )}
          {showChat && showPanel && (
            <div
              role="separator" tabIndex={0} aria-orientation="vertical" aria-label="Resize the workspace panes"
              aria-valuemin={CHAT_LAYOUT.minPercent} aria-valuemax={fittingChatPercent(CHAT_LAYOUT.maxPercent, bodyWidth)} aria-valuenow={Math.round(chatPercent)}
              className="group z-10 -mx-0.5 flex w-1.5 shrink-0 cursor-col-resize items-center justify-center bg-border/60 hover:bg-primary/40 focus-visible:bg-primary/50 focus-visible:outline-hidden"
              title="Drag, or use the arrow keys, to resize the panes"
              onPointerDown={dragDivider}
              onKeyDown={(event) => {
                if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
                event.preventDefault();
                chatLayout.setPercent(chatPercent + (event.key === 'ArrowRight' ? 3 : -3));
              }}
            />
          )}
          {showPanel && (
          <div ref={setPanelEl} className="relative flex min-w-0 flex-1 flex-col" style={{ flex: showChat ? `0 0 ${100 - chatPercent}%` : '1 1 100%' }}>
            {/* What is open, and the way back to the chat, which is always one click: the cross, or the menu's Conversation.
                Code, Docs and the Board carry these in their own toolbars or corners, so each spends no row on a title. */}
            {subTab !== 'board' && subTab !== 'documents' && subTab !== 'chat' && (
            <div className="z-10 flex shrink-0 items-center gap-0.5 border-b border-border/60 bg-background/95 px-6 py-1.5 backdrop-blur">
              {/* The overview is named here. Other panels have headings in their content, with the same region name. */}
              {sessionsOnPlan ? <WorkspaceTabs workspace={selected.branchName} />
                : <PanelTitle className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">{sectionLabel}</PanelTitle>}
              {panelActions}
            </div>
            )}
            {archived && (
              <div className="px-6 pt-3 shrink-0">
                <ArchivedNotice workspace={selected} onRestore={() => void handleRestore()} restoring={restoring} />
              </div>
            )}
          {/* The board fills the panel: its canvas pans and zooms on its own, so it is not inside the page's scroll. It
              stays mounted once opened, so coming back keeps where the canvas was looking. */}
          {visitedSections.has('board') && (
            <div role="region" aria-label={SECTION_LABELS.board} hidden={subTab !== 'board'} className="min-h-0 flex-1">
              <Suspense fallback={<div role="status" className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground"><Spinner role="presentation" aria-hidden="true" className="size-4" />Loading the board</div>}>
                <BoardSection rememberPlace={props.rememberBoardPlace} key={selected.branchName} workspaceId={selected.branchName} workspacePath={selected.workspacePath} workspaceName={selected.name} active={subTab === 'board'} panelActions={panelActions} readOnly={archived} askInCLI={archived ? undefined : askInCLI} />
              </Suspense>
            </div>
          )}
          {visitedSections.has('documents') && (
            <div
              role="region"
              aria-label={SECTION_LABELS.documents}
              hidden={subTab !== 'documents'}
              className={cn('min-h-0 flex-1', subTab === 'documents' && 'flex flex-col')}
            >
              <Suspense fallback={<div role="status" className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground"><Spinner role="presentation" aria-hidden="true" className="size-4" />Loading artifacts</div>}>
                <DocumentsPage
                  key={selected.branchName}
                  workspaceId={selected.branchName}
                  workspacePath={selected.workspacePath}
                  workspaceName={selected.name}
                  active={subTab === 'documents'}
                  panelActions={panelActions}
                  readOnly={archived}
                  askInCLI={archived ? undefined : askInCLI}
                />
              </Suspense>
            </div>
          )}
          <div hidden={subTab === 'board' || subTab === 'documents'} className="min-h-0 flex-1 overflow-y-auto">
        <div className={subTab === 'overview' && !archived ? 'min-h-full bg-muted/40' : 'px-6 pb-12 pt-5'}>
          {subTab !== 'overview' && migrationNotice}
          <div role="region" aria-label={sectionLabel} className="pb-6">
              {subTab === 'overview' && archived && <ArchivedWorkspaceView workspace={selected} />}
              {subTab === 'overview' && !archived && (
                <WorkspaceSummary
                  key={selected.branchName}
                  workspace={selected}
                  settingsRequest={routeState?.workspaceSettings ? routeKey : undefined}
                  changes={summaryChanges}
                  verification={summaryVerification}
                  repositories={repositoryQuery}
                  onBoard={() => { showBoardOverview(selected.branchName); onSelectTab(selected.branchName, 'board'); }}
                  onChat={() => onSelectTab(selected.branchName, 'chat')}
                  onConfigureSkills={() => onSelectTab(selected.branchName, 'skills')}
                  addRepo={<AddRepoPicker
                    label="Add repo"
                    repos={availableRepos}
                    disabled={addRepoLoading}
                    onAdd={(repoPath) => {
                      const promptMsg = selectedMode === 'in-place'
                        ? `Add repository "${repoName(repoPath)}" to this workspace?\nThis maps the repository and updates analysis.`
                        : `Add repository "${repoName(repoPath)}" to this workspace?\nThis creates a new git worktree and re-runs analysis.`;
                      if (window.confirm(promptMsg)) void handleAddRepo(selected.branchName, repoPath);
                    }}
                  />}
                  settings={<>
                    <WorkspaceDomainSettings
                      workspace={selected}
                      open={routeState?.workspaceSettings === 'brief'}
                      openKey={routeKey}
                      onWorkspaceChanged={props.fetchWorkspaces}
                      showToast={showToast}
                    />
                    {migrationNotice}
                  </>}
                />
              )}
              {subTab === 'sessions' && (
                <section aria-labelledby="session-history-heading" className="space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-xl border border-border bg-card shadow-xs">
                    <div>
                      <h2 id="session-history-heading" className="text-sm font-semibold text-foreground">
                        AI Sessions & History
                      </h2>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        Inspect recorded session logs, turns, and token usage, or open active conversations in CLI chat.
                      </p>
                    </div>
                    <Button
                      variant="outline"
                      size="xs"
                      onClick={() => openChat(selected.branchName)}
                      className="shrink-0 cursor-pointer self-start sm:self-auto"
                      title="Open CLI chat for this workspace"
                    >
                      <MessagesSquare className="size-3.5" />
                      <span>Open CLI Chat</span>
                    </Button>
                  </div>
                  <SessionHistory ws={selected} showToast={showToast} {...sessionProps} />
                </section>
              )}
              {subTab === 'skills' && <WorkspaceSkillsTab ws={selected} showToast={showToast} />}
              {subTab === 'pulls' && (
                <PullRequestsView
                  key={selected.branchName}
                  workspaceId={selected.branchName}
                  active
                  onAsk={archived ? undefined : (text) => void askInChat(text)}
                  canMerge={!archived}
                  onOpenGoToFile={archived ? undefined : openGoToFile}
                  onShownPrChange={handleShownPrChange}
                  jump={prJump}
                />
              )}
          </div>
        </div>
          </div>
          </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="flex flex-col flex-1 min-h-0 animate-fade-in w-full min-w-0 bg-transparent">
      {!selected ? (
        <div className="flex-1 flex items-center justify-center p-8">
          <div className="max-w-md w-full">
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <FolderGit2 />
                </EmptyMedia>
                <EmptyTitle>No workspace selected</EmptyTitle>
                <EmptyDescription>
                  Select a workspace from the sidebar to inspect git changes, context, or launch AI assistants.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          </div>
        </div>
      ) : (
        <div className="flex-1 min-h-0 min-w-0 h-full overflow-hidden flex flex-col">
          <div className="flex w-full flex-1 min-h-0 min-w-0 flex-col">
            {renderInspector()}
          </div>
          {/* Archived work has returned its worktrees: there are no files to go to. */}
          {!archived && <GoToFileDialog
            key={selected.branchName}
            workspaceId={selected.branchName}
            openRequestSeq={goToFileOpenSeq}
            openFileTarget={goToFileOpenTarget}
            onChoose={handleGoToFileChoose}
          />}
        </div>
      )}
    </div>
  );
}
