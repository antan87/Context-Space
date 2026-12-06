import { useId } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Check, ChevronRight, CircleDashed, CircleHelp, CircleX, MessageCircleQuestion, RefreshCw } from 'lucide-react';
import { Button, questionSurface, Skeleton } from '../../design/index.js';
import { cn } from '../../lib/utils.js';
import { InlinePlanMarkdown } from '../../components/InlinePlanMarkdown.js';
import { chatPath } from '../chat/chatRoute.js';
import { useChangePlanFile } from '../plan/planFile.js';
import { AnswerBox, type AnswerDraftFocus } from '../plan/AnswerBox.js';
import { questionWhy, whenText, whoName } from '../plan/planView.js';
import { isUrgent, summarizeNeeds, type useNeedsYou, type NeedItem, type QuestionNeed } from './needsYou.js';

export interface QuestionDraftState {
  drafts: Readonly<Record<string, string>>;
  setDraft: (key: string, value: string) => void;
  asideOpen: boolean;
  setAsideOpen: (open: boolean) => void;
  openAside: () => void;
  focusedDraftRef: { current: AnswerDraftFocus | null };
}

const questionDraftKey = (workspaceId: string, id: string) => `${workspaceId}\0${id}`;

const PROPOSAL_WORDS: Record<string, string> = { done: 'says it is done', answer: 'proposes an answer', drop: 'asks to drop it', later: 'asks to put it off', reopen: 'asks to reopen it' };
const CLOSE_WORDS: Record<string, string> = { done: 'finished', dropped: 'dropped', later: 'put off', reopened: 'reopened' };

const base = (workspaceId: string) => `/workspaces/${encodeURIComponent(workspaceId)}`;

/**
 * A question in a plan, answered where it is shown: what it holds up, why the AI asks, the answers it suggests and
 * a box for the developer's own. The answer goes into the plan, where every AI reads it, and the card goes away.
 */
function QuestionCard({ item, workspace, draftState }: { item: QuestionNeed; workspace: string; draftState?: QuestionDraftState }) {
  const change = useChangePlanFile(item.workspaceId);
  const when = whenText(item.at);
  const asked = [item.by ? `${whoName(item.by)} asked${when ? ` ${when}` : ''}` : '', item.waiting ? 'waits in the chat' : ''].filter(Boolean).join(' · ');
  const urgent = isUrgent(item);
  const why = questionWhy(item.detail);
  const titleId = useId();
  const draftKey = questionDraftKey(item.workspaceId, item.id);
  return <li>
    <div role="group" aria-labelledby={titleId} className={cn('space-y-2 px-3 py-2.5', urgent ? questionSurface() : 'rounded-card border border-border bg-card')}>
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1.5">
        <p className="flex min-w-0 max-w-full items-center gap-1.5 text-xs text-muted-foreground">
          <CircleHelp aria-hidden="true" className={cn('size-3.5 shrink-0', urgent && 'text-info-foreground')} />
          <span className="min-w-0 [overflow-wrap:anywhere]">
            <Link to={`${base(item.workspaceId)}/board`} className="inline-flex min-h-6 items-center font-medium text-foreground hover:underline">{workspace}</Link>
            {asked && ` · ${asked}`}
          </span>
        </p>
        {item.holdsUp.length > 0 && <p className="max-w-full rounded-md bg-info/10 px-2 py-0.5 text-xs font-medium leading-snug text-info-foreground break-words [overflow-wrap:anywhere]">
          Holds up {item.holdsUp.join(', ')}
        </p>}
      </div>
      <p id={titleId} className="break-words [overflow-wrap:anywhere] text-[15px] font-medium leading-snug text-foreground"><InlinePlanMarkdown content={item.text} /></p>
      {why && <p className="line-clamp-4 whitespace-pre-wrap break-words text-xs text-muted-foreground">{why}</p>}
      <AnswerBox
        question={item.text}
        detail={item.detail}
        error={change.error?.message}
        value={draftState ? (draftState.drafts[draftKey] ?? '') : undefined}
        onValueChange={draftState ? (next) => draftState.setDraft(draftKey, next) : undefined}
        draftKey={draftState ? draftKey : undefined}
        focusedDraftRef={draftState?.focusedDraftRef}
        onReveal={draftState?.openAside}
        onAnswer={(answer) => change.mutateAsync({ type: 'answer', key: item.id, answer, expected: item.text, rev: item.rev, dbId: item.dbId }).then(() => true, () => false)}
      />
      <Link to={`${base(item.workspaceId)}/board`} className="inline-flex min-h-6 items-center gap-1 text-xs font-medium text-primary underline-offset-2 hover:underline">
        Open on the board <ArrowRight aria-hidden="true" className="size-3.5" />
      </Link>
    </div>
  </li>;
}

/** Something else that waits, said in words, linking to where it is acted on. */
function NeedRow({ item, workspace }: { item: Exclude<NeedItem, QuestionNeed>; workspace: string }) {
  const when = 'at' in item ? whenText(item.at) : '';
  const look = item.kind === 'chat' ? { Icon: MessageCircleQuestion, tone: 'text-info-foreground', to: chatPath(item.workspaceId), action: 'Answer in the chat' }
    : item.kind === 'proposal' ? { Icon: CircleDashed, tone: 'text-[var(--state-needs)]', to: `${base(item.workspaceId)}/board`, action: 'Decide on the board' }
      : { Icon: CircleX, tone: 'text-[var(--state-reopened)]', to: `${base(item.workspaceId)}/board`, action: 'Open the board' };
  const line = item.kind === 'chat' ? `${whoName(item.by)} asked in the chat${when ? ` ${when}` : ''}`
    : item.kind === 'proposal' ? `${whoName(item.by)} ${PROPOSAL_WORDS[item.action] ?? item.action}${when ? ` · ${when}` : ''}`
      : 'Its check failed';
  return <li>
    <Link to={look.to} title={look.action} className="group flex flex-wrap items-start gap-x-2.5 gap-y-1 rounded-lg px-2.5 py-2 transition-colors hover:bg-accent/50 focus-visible:outline-2 focus-visible:outline-ring">
      <look.Icon aria-hidden="true" className={`mt-0.5 size-4 shrink-0 ${look.tone}`} />
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <span className="line-clamp-2 break-words text-sm text-foreground">{item.text}</span>
        <span className="mt-0.5 block text-xs text-muted-foreground">{workspace} · {line}</span>
      </span>
      <span className="pt-0.5 text-xs font-medium text-primary group-hover:underline">{look.action}</span>
    </Link>
  </li>;
}

function AsideQuestions({ aside, title, draftState }: {
  aside: QuestionNeed[];
  title: (workspaceId: string) => string;
  draftState?: QuestionDraftState;
}) {
  if (!aside.length) return null;
  return (
    <details
      open={draftState?.asideOpen}
      onToggle={(event) => {
        if (draftState && event.currentTarget.open !== draftState.asideOpen) {
          draftState.setAsideOpen(event.currentTarget.open);
        }
      }}
      className="rounded-card border border-border px-3 py-1 text-sm"
    >
      <summary
        onClick={(event) => {
          if (!draftState) return;
          event.preventDefault();
          draftState.setAsideOpen(!draftState.asideOpen);
        }}
        className="min-h-6 cursor-pointer py-1 text-xs text-muted-foreground hover:text-foreground"
      >
        {aside.length === 1 ? '1 question nothing waits for' : `${aside.length} questions nothing waits for`}
      </summary>
      <ul className="space-y-2 pb-2 pt-1">
        {aside.map((item) => (
          <QuestionCard key={`${item.workspaceId}-${item.id}`} item={item} workspace={title(item.workspaceId)} draftState={draftState} />
        ))}
      </ul>
    </details>
  );
}

/**
 * Full-width "Questions for you" surface: promoted above the Workspaces grid when urgent items wait,
 * or rendered as a compact single-line calm bar below the grid when nothing waits.
 */
export function QuestionsOverview({ query, titles, draftState }: {
  query: ReturnType<typeof useNeedsYou>;
  titles: Readonly<Record<string, string>>;
  draftState?: QuestionDraftState;
}) {
  const { questions, aside, other, waitingCount, hasUrgent } = summarizeNeeds(query.data?.workspaces ?? []);
  const title = (workspaceId: string) => titles[workspaceId] ?? workspaceId;

  if (hasUrgent) {
    return (
      <section aria-labelledby="questions-heading" className="min-w-0 space-y-3 rounded-card border border-border bg-card px-4 py-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="questions-heading" className="text-base font-semibold text-foreground">Questions for you</h2>
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{waitingCount} waiting</span>
        </div>
        {query.isError && (
          <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-destructive-foreground">
            Could not refresh the questions.
            <Button size="xs" variant="outline" className="text-xs" onClick={() => void query.refetch()}><RefreshCw />Try again</Button>
          </div>
        )}
        {questions.length > 0 && (
          <ul className="space-y-2">
            {questions.map((item) => item.kind === 'question'
              ? <QuestionCard key={`${item.workspaceId}-question-${item.id}`} item={item} workspace={title(item.workspaceId)} draftState={draftState} />
              : <NeedRow key={`${item.workspaceId}-chat`} item={item} workspace={title(item.workspaceId)} />)}
          </ul>
        )}
        <AsideQuestions aside={aside} title={title} draftState={draftState} />
        {other.length > 0 && (
          <div className="space-y-1 border-t border-border pt-3">
            <h3 className="text-sm font-medium text-foreground">Other items to review</h3>
            <ul>
              {other.map((item) => <NeedRow key={`${item.workspaceId}-${item.kind}-${item.id}`} item={item} workspace={title(item.workspaceId)} />)}
            </ul>
          </div>
        )}
      </section>
    );
  }

  return (
    <section aria-labelledby="questions-heading" className={cn('min-w-0 rounded-card border border-border bg-card px-4 py-3', aside.length > 0 && 'space-y-2.5')}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
        <h2 id="questions-heading" className="text-base font-semibold text-foreground">Questions for you</h2>
        {query.isPending ? (
          <div role="status" aria-label="Loading questions">
            <Skeleton className="h-4 w-44" />
          </div>
        ) : query.isError ? (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            Could not read the questions.
            <Button size="xs" variant="outline" className="text-xs" onClick={() => void query.refetch()}><RefreshCw />Try again</Button>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">No questions waiting right now.</p>
        )}
      </div>
      {query.data && <AsideQuestions aside={aside} title={title} draftState={draftState} />}
    </section>
  );
}

/** Full-width "Finished lately" card below the Workspaces grid and calm Questions bar. */
export function FinishedLatelyOverview({ query, titles }: {
  query: ReturnType<typeof useNeedsYou>;
  titles: Readonly<Record<string, string>>;
}) {
  const { closed } = summarizeNeeds(query.data?.workspaces ?? []);
  const title = (workspaceId: string) => titles[workspaceId] ?? workspaceId;

  return (
    <section aria-labelledby="ai-closed-heading" className="min-w-0 space-y-2 rounded-card border border-border bg-card px-4 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="ai-closed-heading" className="text-base font-semibold text-foreground">Finished lately</h2>
        {closed.length > 0 && (
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
            Last {closed.length} completed {closed.length === 1 ? 'item' : 'items'}
          </span>
        )}
      </div>
      {query.isPending ? (
        <div role="status" aria-label="Loading finished work"><Skeleton className="h-10" /></div>
      ) : closed.length > 0 ? (
        <ul className="divide-y divide-border">
          {closed.map((entry) => (
            <li key={`${entry.workspaceId}-${entry.id}-${entry.at}`}>
              <Link
                to={`${base(entry.workspaceId)}/board`}
                className="group flex items-center gap-2.5 rounded-lg px-2 py-2 transition-colors hover:bg-accent/50 focus-visible:outline-2 focus-visible:outline-ring"
              >
                <Check aria-hidden="true" className="mt-0.5 size-4 shrink-0 self-start text-[var(--state-done)]" />
                <span className="min-w-0 flex-1 text-sm [overflow-wrap:anywhere]">
                  <span className="font-medium text-foreground">{whoName(entry.by)}</span> {CLOSE_WORDS[entry.action] ?? entry.action} &ldquo;{entry.title}&rdquo;
                  {entry.note && <span className="text-muted-foreground">: {entry.note}</span>}
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    {title(entry.workspaceId)}{whenText(entry.at) ? ` · ${whenText(entry.at)}` : ''}
                  </span>
                </span>
                <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">{query.isError ? 'Could not read the finished work.' : 'Nothing finished lately.'}</p>
      )}
    </section>
  );
}
