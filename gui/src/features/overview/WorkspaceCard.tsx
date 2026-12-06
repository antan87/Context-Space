import { ArrowRight, FileDiff } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Card, Skeleton } from '../../design/index.js';
import { cn } from '../../lib/utils.js';
import type { Feature, WorkspaceStatus } from '../../types.js';
import { chatPath } from '../chat/chatRoute.js';
import type { LiveSessions } from '../chat/liveSessions.js';
import { usePlanFile } from '../plan/planFile.js';
import { workspaceBackLabel, type WorkspacePlaces, workspaceSwitchPath } from '../workspace-shell/workspacePlaces.js';
import {
  type LiveStatusTone,
  workspaceCardActionLabel,
  workspaceCardPresentation,
  workspaceChips,
  workspaceFilesStatus,
  workspaceRecency,
  workspaceRepoCountText,
} from './workspaceCards.js';

function liveToneClass(tone: LiveStatusTone): string {
  if (tone === 'waiting') return 'text-[var(--state-needs)]';
  if (tone === 'working') return 'text-primary';
  if (tone === 'error') return 'text-destructive-foreground';
  return 'text-muted-foreground';
}

function LiveStatusDot({ tone }: { tone: LiveStatusTone }) {
  if (tone !== 'waiting' && tone !== 'working') return null;
  return (
    <span
      aria-hidden="true"
      className={cn(
        'size-1.5 shrink-0 rounded-full',
        tone === 'waiting' ? 'bg-[var(--state-needs)]' : 'bg-primary',
      )}
    />
  );
}

export function WorkspaceCard({
  workspace,
  title,
  pathname,
  places,
  now,
  questions,
  questionsKnown = false,
  question,
  chatWaits = false,
  live,
  chatOpen,
  status,
  statusesComplete = true,
  statusesError = false,
}: {
  workspace: Feature;
  title: string;
  pathname: string;
  places: WorkspacePlaces;
  now: number;
  questions: number;
  questionsKnown?: boolean;
  question?: string;
  live?: LiveSessions;
  chatOpen?: boolean;
  /** An AI waits in the workspace's chat for an answer: the card opens the chat, as the sidebar does. */
  chatWaits?: boolean;
  status?: WorkspaceStatus;
  statusesComplete?: boolean;
  statusesError?: boolean;
}) {
  const query = usePlanFile(workspace.branchName);
  const plan = query.data;
  const place = places.get(workspace.branchName);
  const goal = workspace.description?.trim().split(/\r?\n/, 1)[0]?.trim();
  const repoCount = workspaceRepoCountText(workspace.repos);
  const recency = workspaceRecency(place, workspace.createdAt, now);
  const filesStatus = workspaceFilesStatus(status, { statusesComplete, statusesError });
  const chips = query.isPending ? [] : workspaceChips(questions);
  const rawBack = place && !chatWaits ? workspaceBackLabel(workspace, pathname, places) : undefined;
  const back = rawBack && rawBack !== 'Back to: Board' ? rawBack : undefined;
  const actionLabel = workspaceCardActionLabel({ chatWaits, live, visited: Boolean(place) });

  const presentation = workspaceCardPresentation({
    plan,
    planPending: query.isPending,
    planError: query.isError,
    questions,
    questionsKnown,
    question,
    live,
    chatOpen,
    filesStatus,
    now,
  });

  const label = [
    title,
    ...presentation.accessibleSummary,
    ...chips.map((chip) => chip.text),
  ].filter(Boolean).join(', ');

  const destination = chatWaits ? chatPath(workspace.branchName) : workspaceSwitchPath(workspace, pathname, places);

  return (
    <Card
      render={<article />}
      className={cn(
        'group relative flex min-h-44 min-w-0 flex-col gap-2 rounded-card px-4 py-3.5 shadow-none transition-colors',
        'has-[[data-card-link]:hover]:border-border-hover has-[[data-card-link]:hover]:shadow-card-hover',
        'has-[[data-card-link]:focus-visible]:outline-2 has-[[data-card-link]:focus-visible]:outline-offset-2 has-[[data-card-link]:focus-visible]:outline-ring',
      )}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <Link
          to={destination}
          aria-label={label}
          data-card-link
          className="block min-h-6 min-w-48 max-w-full flex-1 text-inherit after:absolute after:inset-0 focus-visible:outline-none"
        >
          <h2 className="truncate text-base font-semibold leading-snug text-foreground" title={title}>
            {title}
          </h2>
        </Link>
        {(repoCount || recency) && (
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
            {repoCount}
            {repoCount && recency && <span aria-hidden="true"> · </span>}
            {recency && <time dateTime={recency.iso}>{recency.text}</time>}
          </span>
        )}
      </div>

      {goal && (
        <p className="line-clamp-2 text-sm leading-5 text-muted-foreground [overflow-wrap:anywhere]">
          {goal}
        </p>
      )}

      {query.isPending ? (
        <div role="status" aria-label="Loading plan" className="space-y-2 pt-1">
          {presentation.liveLine && (
            <p
              className={cn('flex min-w-0 items-center gap-1.5 text-sm font-medium', liveToneClass(presentation.liveLine.tone))}
              title={question ? presentation.liveLine.fullText : undefined}
            >
              <LiveStatusDot tone={presentation.liveLine.tone} />
              <span className="min-w-0 truncate">{presentation.liveLine.text}</span>
            </p>
          )}
          <Skeleton className="h-1.5 w-3/4" />
          <Skeleton className="h-3 w-1/2" />
        </div>
      ) : (
        <div className="space-y-1.5 pt-0.5">
          {presentation.liveLine && (
            <p
              className={cn('flex min-w-0 items-center gap-1.5 text-sm font-medium', liveToneClass(presentation.liveLine.tone))}
              title={presentation.liveLine.fullText}
            >
              <LiveStatusDot tone={presentation.liveLine.tone} />
              <span className="min-w-0 truncate">{presentation.liveLine.text}</span>
            </p>
          )}
          {presentation.bar && (
            <>
              <p className="text-sm font-semibold tabular-nums text-foreground">{presentation.bar.text}</p>
              <span
                role="progressbar"
                aria-label={presentation.bar.ariaLabel}
                aria-valuenow={presentation.bar.done}
                aria-valuemax={presentation.bar.total}
                aria-valuemin={0}
                aria-valuetext={presentation.bar.text}
                className="block h-1.5 overflow-hidden rounded-full bg-secondary"
              >
                <span
                  className={cn('block h-full rounded-full', presentation.bar.tone === 'success' ? 'bg-success' : 'bg-primary')}
                  style={{ width: `${100 * presentation.bar.done / presentation.bar.total}%` }}
                />
              </span>
            </>
          )}
          {presentation.emptyHeadline && (
            <p className={cn(presentation.liveLine ? 'text-xs text-muted-foreground' : 'text-sm font-semibold text-foreground')}>
              {presentation.emptyHeadline}
            </p>
          )}
          {presentation.secondaryStepText && (
            <p className="text-xs tabular-nums text-muted-foreground">{presentation.secondaryStepText}</p>
          )}
          {presentation.detail && (
            <p
              className={cn(
                'truncate text-xs leading-5',
                presentation.detail.word || presentation.detail.text === 'All done' ? 'text-foreground' : 'text-muted-foreground',
              )}
              title={presentation.detail.label}
            >
              {presentation.detail.word && <span className="text-muted-foreground">{presentation.detail.word}: </span>}
              {presentation.detail.text}
            </p>
          )}
        </div>
      )}

      {back && (
        <p className="truncate text-xs text-muted-foreground" title={back}>
          {back}
        </p>
      )}

      <footer className="mt-auto flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-border/60 pt-2.5 text-xs">
        <div className="min-w-0">
          {filesStatus.state === 'dirty' ? (
            <Link
              to={`/workspaces/${encodeURIComponent(workspace.branchName)}/changes`}
              aria-label={`${filesStatus.text} in ${title}`}
              className={cn(
                'relative z-10 inline-flex min-h-7 items-center gap-1.5 rounded-md border border-warning/35 bg-warning/10 px-2.5 py-1 text-xs font-medium tabular-nums text-warning-foreground transition-colors',
                'hover:border-warning/60 hover:bg-warning/20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
              )}
            >
              <FileDiff aria-hidden="true" className="size-3.5 shrink-0" />
              <span>{filesStatus.text}</span>
            </Link>
          ) : filesStatus.text ? (
            <span className="text-xs text-muted-foreground">{filesStatus.text}</span>
          ) : null}
        </div>
        <span
          aria-hidden="true"
          className="ml-auto inline-flex shrink-0 items-center gap-1 font-medium text-primary group-has-[[data-card-link]:hover]:underline"
        >
          {actionLabel} <ArrowRight className="size-3.5" />
        </span>
      </footer>
    </Card>
  );
}
