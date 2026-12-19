import { useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { CircleHelp, FileDiff, FolderGit2, Plus, RefreshCw } from 'lucide-react';
import type { Feature, WorkspaceStatus } from '../types.js';
import { Button, Spinner } from '../design/index.js';
import { cn } from '../lib/utils.js';
import type { WorktreeTitleOverride } from '../features/worktrees/worktreeStore.js';
import { HOME_LABEL } from '../features/workspace-shell/destinations.js';
import { FinishedLatelyOverview } from '../features/overview/NeedsYouOverview.js';
import { useNeedsYou, useWorkspaceQuestionStatus } from '../features/overview/needsYou.js';
import { WorkspaceCard } from '../features/overview/WorkspaceCard.js';
import { olderWorkspacesWaiting, olderWorkspacesWithChanges, overviewGreeting, overviewWorkspaces } from '../features/overview/workspaceCards.js';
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
  const { pathname } = useLocation();
  const now = useClockTick();
  const { openTabs } = useFloatingChat();
  const { assistants: live } = useLiveSessions();
  const recent = overviewWorkspaces(workspaces, places);
  const allOlderWithChanges = olderWorkspacesWithChanges(workspaces, recent, workspaceStatuses);
  const needs = useNeedsYou(workspaces.map((workspace) => workspace.branchName));
  const questionsKnown = Boolean(needs.data) && !needs.isPending && !needs.isError && !needs.isPlaceholderData;
  const { open } = useChatAttention();
  const questionStatus = useWorkspaceQuestionStatus(needs.data?.workspaces, open);
  const olderWaiting = questionsKnown
    ? olderWorkspacesWaiting(workspaces, recent, (ws) => questionStatus(ws.branchName, ws.id).count)
    : [];
  // A workspace is listed once: where questions wait, with its files to review on the same row.
  const waitingBranches = new Set(olderWaiting.map(({ workspace }) => workspace.branchName));
  const olderWithChanges = allOlderWithChanges.filter(({ workspace }) => !waitingBranches.has(workspace.branchName));
  const filesOf = new Map(allOlderWithChanges.map(({ workspace, changedFiles }) => [workspace.branchName, changedFiles]));

  return (
    <div className="mx-auto max-w-7xl @container space-y-4 px-1 pb-12 pt-1 animate-fade-in">
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 px-1 pt-1">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">{HOME_LABEL}</h1>
          <div className="mt-0.5 flex flex-wrap items-baseline gap-x-1.5 text-sm text-muted-foreground">
            <h2 className="text-sm font-normal text-muted-foreground">{overviewGreeting(new Date(now).getHours())}</h2>
            <span aria-hidden="true">·</span>
            <p>Your workspaces, most recent first.</p>
          </div>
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
          <p className="mt-1 text-xs text-muted-foreground">Describe what you want to do — attach repositories now or later.</p>
          <Button onClick={onNewWorkspace} size="sm" className="mt-4">
            <Plus size={14} /> Create workspace
          </Button>
        </div>
      ) : <>
        <section
          aria-label="Workspaces"
          data-workspace-count={totalWorkspaceCount}
          className={cn('grid gap-3 @2xl:grid-cols-2', recent.length >= 5 && '@5xl:grid-cols-3')}
        >
          {recent.map((workspace) => {
            const { count, inChat, question } = questionStatus(workspace.branchName, workspace.id);
            return (
              <WorkspaceCard
                key={workspace.id}
                workspace={workspace}
                title={titleOf(workspace)}
                pathname={pathname}
                places={places}
                now={now}
                live={live.get(workspace.branchName) ?? live.get(workspace.id)}
                chatOpen={openTabs.includes(workspace.branchName) || openTabs.includes(workspace.id)}
                questions={count}
                questionsKnown={questionsKnown}
                question={question}
                chatWaits={inChat}
                status={workspaceStatuses[workspace.branchName]}
                statusesComplete={statusesComplete}
                statusesError={statusesError}
              />
            );
          })}
        </section>

        {statusesError && (
          <div role="alert" className="flex flex-wrap items-center gap-2 rounded-card border border-border bg-card px-4 py-2.5 text-sm text-destructive-foreground">
            Could not check the workspaces for changes.
            <Button size="xs" variant="outline" className="text-xs" onClick={onRetryStatuses}><RefreshCw />Try again</Button>
          </div>
        )}

        {!statusesError && !statusesComplete && (
          <p role="status" className="px-1 text-xs text-muted-foreground">
            Checking {checkedWorkspaceCount} of {workspaces.length} workspaces…
          </p>
        )}

        {olderWaiting.length > 0 && (
          <section aria-labelledby="older-waiting-heading" className="space-y-2 rounded-card border border-border bg-card px-4 py-2.5">
            <h2 id="older-waiting-heading" className="text-xs font-medium text-muted-foreground">
              {olderWaiting.length === 1 ? 'Older workspace waiting for you' : `${olderWaiting.length} older workspaces waiting for you`}
            </h2>
            <ul className="flex flex-wrap gap-2">
              {olderWaiting.map(({ workspace: ws, questions }) => (
                <li key={ws.id}>
                  <Link
                    to={`/workspaces/${encodeURIComponent(ws.branchName)}/chat`}
                    className="inline-flex min-h-7 items-center gap-1.5 rounded-md border border-border px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  >
                    <CircleHelp aria-hidden="true" className="size-3.5 shrink-0 text-[var(--state-needs)]" />
                    <span className="max-w-60 truncate" title={titleOf(ws)}>{titleOf(ws)}</span>
                    <span aria-hidden="true">·</span>
                    <span className="shrink-0 tabular-nums">{questions} {questions === 1 ? 'question' : 'questions'}</span>
                    {filesOf.get(ws.branchName) ? <>
                      <span aria-hidden="true">·</span>
                      <span className="shrink-0 tabular-nums">{filesOf.get(ws.branchName)} {filesOf.get(ws.branchName) === 1 ? 'file' : 'files'} to review</span>
                    </> : null}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}

        {olderWithChanges.length > 0 && (
          <section aria-labelledby="older-review-heading" className="space-y-2 rounded-card border border-border bg-card px-4 py-2.5">
            <h2 id="older-review-heading" className="text-xs font-medium text-muted-foreground">
              {olderWithChanges.length === 1
                ? 'Older workspace with files to review'
                : `${olderWithChanges.length} older workspaces with files to review`}
            </h2>
            <ul className="flex flex-wrap gap-2">
              {olderWithChanges.map(({ workspace: ws, changedFiles }) => (
                <li key={ws.id}>
                  <Link
                    to={`/workspaces/${encodeURIComponent(ws.branchName)}/changes`}
                    className="inline-flex min-h-7 items-center gap-1.5 rounded-md border border-warning/35 bg-warning/10 px-2.5 py-1 text-xs font-medium text-warning-foreground transition-colors hover:border-warning/60 hover:bg-warning/20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  >
                    <FileDiff aria-hidden="true" className="size-3.5 shrink-0" />
                    <span className="max-w-60 truncate" title={titleOf(ws)}>{titleOf(ws)}</span>
                    <span aria-hidden="true">·</span>
                    <span className="shrink-0 tabular-nums">{changedFiles} {changedFiles === 1 ? 'file' : 'files'} to review</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}

        <FinishedLatelyOverview query={needs} titles={titles} />
      </>}
    </div>
  );
}
