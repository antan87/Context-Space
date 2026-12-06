import { ArrowRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Badge, Card, Skeleton } from '../../design/index.js';
import { cn } from '../../lib/utils.js';
import type { Feature } from '../../types.js';
import { chatPath } from '../chat/chatRoute.js';
import type { LiveSessions } from '../chat/liveSessions.js';
import { usePlanFile } from '../plan/planFile.js';
import { workspacePlanProgress } from '../plan/planLabels.js';
import { workspaceBackLabel, type WorkspacePlaces, workspaceSwitchPath } from '../workspace-shell/workspacePlaces.js';
import { lastOpenedText, workspaceChips, workspaceHappening, workspaceStatusLine } from './workspaceCards.js';

export function WorkspaceCard({ workspace, title, pathname, places, now, first, questions, question, chatWaits = false, live, chatOpen }: {
  workspace: Feature;
  title: string;
  pathname: string;
  places: WorkspacePlaces;
  now: number;
  first: boolean;
  questions: number;
  question?: string;
  live?: LiveSessions;
  chatOpen?: boolean;
  /** An AI waits in the workspace's chat for an answer: the card opens the chat, as the sidebar does. */
  chatWaits?: boolean;
}) {
  const query = usePlanFile(workspace.branchName);
  const plan = query.data;
  const place = places.get(workspace.branchName);
  const goal = workspace.description?.trim().split(/\r?\n/, 1)[0]?.trim();
  const progress = plan && workspacePlanProgress(plan);
  const happening = plan && workspaceHappening(plan, now);
  const chips = query.isPending ? [] : workspaceChips(questions);
  const back = first && place && !chatWaits && workspaceBackLabel(workspace, pathname, places);
  const planText = !query.isPending || questions || live?.state === 'waiting'
    ? workspaceStatusLine(plan, { error: query.isError, questions, question, live, chatOpen, inlineWorkingProgress: false }) : undefined;
  const statusLine = planText?.split(/\r?\n/, 1)[0];
  const barProgress = !query.isError && progress && progress.total > 0 ? progress : undefined;
  const barText = barProgress && statusLine !== barProgress.text ? barProgress.text : undefined;
  const stepText = barProgress?.stepText !== barProgress?.text ? barProgress?.stepText : undefined;
  const label = [title, planText, barText, stepText, ...chips.map((chip) => chip.text)].filter(Boolean).join(', ');

  return (
    <Card
      render={<Link to={chatWaits ? chatPath(workspace.branchName) : workspaceSwitchPath(workspace, pathname, places)} aria-label={label} />}
      className={cn(
        'group min-h-44 min-w-0 gap-2.5 rounded-card px-4 py-3.5 shadow-none',
        'hover:border-border-hover hover:shadow-card-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
        first && '@2xl:col-span-2',
      )}
    >
      <div className="flex items-baseline justify-between gap-3">
        <div className="min-w-0">
          <h2 className="truncate text-base font-semibold leading-snug" title={title}>{title}</h2>
          {title !== workspace.branchName && <p className="truncate font-mono text-xs text-muted-foreground" title={workspace.branchName}>{workspace.branchName}</p>}
        </div>
        {place && <time dateTime={new Date(place.openedAt).toISOString()} className="shrink-0 text-xs tabular-nums text-muted-foreground">{lastOpenedText(place.openedAt, now)}</time>}
      </div>
      {goal && <p className="line-clamp-2 text-sm leading-5 text-muted-foreground [overflow-wrap:anywhere]">{goal}</p>}
      {query.isPending ? (
        <div role="status" aria-label="Loading plan" className="space-y-2.5 pt-1">
          {statusLine && <p className={cn('text-xs text-muted-foreground', question && 'truncate')} title={question && planText}>{statusLine}</p>}
          <Skeleton className="h-1.5 w-3/4" />
          <Skeleton className="h-3 w-1/2" />
        </div>
      ) : (
        <>
          <div className="flex min-w-0 items-center gap-3 text-sm font-medium tabular-nums text-foreground">
            <span className="min-w-0 truncate" title={planText}>{statusLine}</span>
          </div>
          {barText && <p className="text-xs tabular-nums text-foreground">{barText}</p>}
          {barProgress && (
            <span role="progressbar" aria-label={plan?.checkpoints.length ? 'Checkpoint progress' : 'Step progress'}
              aria-valuenow={barProgress.done} aria-valuemax={barProgress.total} aria-valuemin={0} aria-valuetext={barProgress.text}
              className="block h-1.5 overflow-hidden rounded-full bg-muted">
              <span className={cn('block h-full rounded-full', barProgress.done === barProgress.total ? 'bg-success' : 'bg-primary')} style={{ width: `${100 * barProgress.done / barProgress.total}%` }} />
            </span>
          )}
          {stepText && <p className="text-xs tabular-nums text-muted-foreground">{stepText}</p>}
          {!query.isError && happening && happening.label !== statusLine && (
            <p className="truncate text-sm leading-5" title={happening.label}>
              {happening.word && <span className="text-muted-foreground">{happening.word}: </span>}{happening.text}
            </p>
          )}
          <div className="mt-auto flex flex-wrap items-center gap-2 pt-1 text-xs">
            {back && <span className="min-w-0 text-muted-foreground [overflow-wrap:anywhere]">{back}</span>}
            {chips.map(({ tone, text }) => <Badge key={tone} variant={tone} className="h-auto rounded-full px-2 py-0.5 text-xs">{text}</Badge>)}
            <span aria-hidden="true" className="ml-auto inline-flex shrink-0 items-center gap-1 font-medium text-primary">
              {chatWaits ? 'Answer in the chat' : place ? 'Continue' : 'Open'} <ArrowRight className="size-3.5" />
            </span>
          </div>
        </>
      )}
    </Card>
  );
}
