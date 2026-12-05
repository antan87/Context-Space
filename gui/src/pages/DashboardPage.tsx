import { useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { FileDiff, FolderGit2, Plus, RefreshCw } from 'lucide-react';
import type { Feature, WorkspaceStatus } from '../types.js';
import { Button, Spinner } from '../design/index.js';
import type { WorktreeTitleOverride } from '../features/worktrees/worktreeStore.js';
import { HOME_LABEL } from '../features/workspace-shell/destinations.js';
import { NeedsYouOverview } from '../features/overview/NeedsYouOverview.js';
import { useNeedsYou, useWorkspaceQuestionStatus } from '../features/overview/needsYou.js';
import { WorkspaceCard } from '../features/overview/WorkspaceCard.js';
import { overviewGreeting, overviewWorkspaces } from '../features/overview/workspaceCards.js';
import type { WorkspacePlaces } from '../features/workspace-shell/workspacePlaces.js';
import { workspaceTitle } from '../features/overview/workspaceTitle.js';
import { perfMarkOnce } from '../lib/perfMarks.js';
import { useChatAttention } from '../features/chat/useChatAttention.js';
import { useFloatingChat } from '../features/chat/floatingChatStore.js';
import { useLiveSessions } from '../features/chat/useLiveSessions.js';
import { useClockTick } from '../lib/useClockTick.js';

interface DashboardPageProps {
  workspaces: Feature[];
  totalWorkspaceCount: number;
  customTitles: Record<string, WorktreeTitleOverride>;
  workspaceStatuses: Record<string, WorkspaceStatus>;
  workspacesLoading?: boolean;
  checkedWorkspaceCount?: number;
  statusesComplete?: boolean;
  statusesError?: boolean;
  onRetryStatuses?: () => void;
  places: WorkspacePlaces;
  onNewWorkspace: () => void;
}

export function DashboardPage({
  workspaces,
  totalWorkspaceCount,
  customTitles,
  workspaceStatuses,
  workspacesLoading = false,
  checkedWorkspaceCount = 0,
  statusesComplete = false,
  statusesError = false,
  onRetryStatuses,
  places,
  onNewWorkspace,
}: DashboardPageProps) {
  // Usable means the overview is on screen; Git status is optional work.
  useEffect(() => {
    if (!workspacesLoading) perfMarkOnce('cs:overview-usable', { workspaces: workspaces.length });
    if (checkedWorkspaceCount > 0) perfMarkOnce('cs:overview-status-first', { checked: checkedWorkspaceCount });
    if (statusesComplete) perfMarkOnce('cs:overview-status-complete', { checked: checkedWorkspaceCount });
  }, [workspacesLoading, workspaces.length, checkedWorkspaceCount, statusesComplete]);

  const titleOf = (ws: Feature) => workspaceTitle(ws, customTitles[ws.branchName]?.title);
  const titles = Object.fromEntries(workspaces.map((ws) => [ws.branchName, titleOf(ws)]));
  const withChanges = workspaces.filter((ws) => (workspaceStatuses[ws.branchName]?.changedFiles ?? 0) > 0);
  const { pathname } = useLocation();
  const now = useClockTick();
  const { openTabs } = useFloatingChat();
  const { assistants: live } = useLiveSessions();
  const recent = overviewWorkspaces(workspaces, places);
  const needs = useNeedsYou(workspaces.map((workspace) => workspace.branchName));
  const { open } = useChatAttention();
  const questionStatus = useWorkspaceQuestionStatus(needs.data?.workspaces, open);

  return (
    <div className="mx-auto max-w-7xl @container space-y-6 px-1 pb-12 pt-1 animate-fade-in">
      <header className="flex flex-wrap items-center justify-between gap-4 px-1 pt-1">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">{HOME_LABEL}</h1>
          <h2 className="text-sm font-medium text-foreground">{overviewGreeting(new Date(now).getHours())}</h2>
          <p className="mt-0.5 text-sm text-muted-foreground">Your workspaces, most recent first.</p>
        </div>
        <Button onClick={onNewWorkspace} size="sm" className="gap-1.5 shadow-sm">
          <Plus size={14} /> New workspace
        </Button>
      </header>

      {workspacesLoading ? (
        <div className="rounded-xl border border-border bg-card p-10">
          <Spinner aria-label="Loading workspaces" className="mx-auto size-5 text-primary" />
        </div>
      ) : !workspaces.length ? (
        <div className="rounded-xl border border-dashed border-border bg-card p-8 text-center">
          <FolderGit2 className="mx-auto size-5 text-muted-foreground" />
          <p className="mt-3 text-sm font-medium">No workspaces yet</p>
          <p className="mt-1 text-xs text-muted-foreground">Choose repositories and describe what you want to do.</p>
          <Button onClick={onNewWorkspace} size="sm" className="mt-4">
            <Plus size={14} /> Create workspace
          </Button>
        </div>
      ) : <>
        <section aria-label="Workspaces" data-workspace-count={totalWorkspaceCount} className="grid gap-3 @2xl:grid-cols-2 @5xl:grid-cols-3">
          {recent.map((workspace, index) => {
            const { count, inChat, question } = questionStatus(workspace.branchName, workspace.id);
            return <WorkspaceCard key={workspace.id} workspace={workspace} title={titleOf(workspace)}
              pathname={pathname} places={places} now={now} first={index === 0} live={live.get(workspace.branchName) ?? live.get(workspace.id)}
              chatOpen={openTabs.includes(workspace.branchName) || openTabs.includes(workspace.id)}
              questions={count} question={question} chatWaits={inChat} />;
          })}
        </section>

        <NeedsYouOverview query={needs} titles={titles} />

        <section aria-labelledby="review-heading" className="space-y-1.5 rounded-xl border border-border bg-card px-4 py-3 shadow-xs">
          <h2 id="review-heading" className="text-base font-semibold text-foreground">Changes to review</h2>
          {statusesError ? <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
            Could not check the workspaces for changes.
            <Button size="xs" variant="outline" className="text-xs" onClick={onRetryStatuses}><RefreshCw />Try again</Button>
          </div>
            : !statusesComplete && !withChanges.length ? <p role="status" className="text-sm text-muted-foreground">Checking {checkedWorkspaceCount} of {workspaces.length} workspaces…</p>
              : !withChanges.length ? <p className="text-sm text-muted-foreground">No changes waiting for review.</p>
                : <ul>{withChanges.map((ws) => {
                  const files = workspaceStatuses[ws.branchName]!.changedFiles;
                  return <li key={ws.id}>
                    <Link to={`/workspaces/${encodeURIComponent(ws.branchName)}/changes`} className="flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm transition-colors hover:bg-accent/50 focus-visible:outline-2 focus-visible:outline-ring">
                      <FileDiff aria-hidden="true" className="size-4 shrink-0 text-[var(--state-needs)]" />
                      <span className="min-w-0 flex-1 truncate" title={titleOf(ws)}>{titleOf(ws)}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">{files} {files === 1 ? 'file' : 'files'} · Review diffs</span>
                    </Link>
                  </li>;
                })}</ul>}
        </section>

      </>}
    </div>
  );
}
