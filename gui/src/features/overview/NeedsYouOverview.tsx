import { useId } from 'react';
import { Link } from 'react-router-dom';
import { CircleDashed, CircleHelp, CircleX, ListChecks, MessageCircleQuestion, RefreshCw } from 'lucide-react';
import { Button, questionSurface, Skeleton } from '../../design/index.js';
import { cn } from '../../lib/utils.js';
import { InlinePlanMarkdown } from '../../components/InlinePlanMarkdown.js';
import { chatPath } from '../chat/chatRoute.js';
import { useChangePlanFile } from '../plan/planFile.js';
import { AnswerBox } from '../plan/AnswerBox.js';
import { questionWhy, whenText, whoName } from '../plan/planView.js';
import { aiClosedLately, isUrgent, needItems, type useNeedsYou, type NeedItem, type QuestionNeed } from './needsYou.js';

const PROPOSAL_WORDS: Record<string, string> = { done: 'says it is done', answer: 'proposes an answer', drop: 'asks to drop it', later: 'asks to put it off', reopen: 'asks to reopen it' };
const CLOSE_WORDS: Record<string, string> = { done: 'finished', dropped: 'dropped', later: 'put off', reopened: 'reopened' };

const base = (workspaceId: string) => `/workspaces/${encodeURIComponent(workspaceId)}`;

/**
 * A question in a plan, answered where it is shown: what it holds up, why the AI asks, the answers it suggests and
 * a box for the developer's own. The answer goes into the plan, where every AI reads it, and the card goes away.
 */
function QuestionCard({ item, workspace }: { item: QuestionNeed; workspace: string }) {
  const change = useChangePlanFile(item.workspaceId);
  const when = whenText(item.at);
  const asked = [item.by ? `${whoName(item.by)} asked${when ? ` ${when}` : ''}` : '', item.waiting ? 'waits in the chat' : ''].filter(Boolean).join(' · ');
  const urgent = isUrgent(item);
  const why = questionWhy(item.detail);
  const titleId = useId();
  return <li>
    <div role="group" aria-labelledby={titleId} className={cn('space-y-2 px-3 py-2.5', urgent ? questionSurface() : 'rounded-card border border-border bg-card')}>
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1.5">
        <p className="flex min-w-0 max-w-full items-center gap-1.5 text-xs text-muted-foreground">
          <CircleHelp aria-hidden="true" className={cn('size-3.5 shrink-0', urgent && 'text-info-foreground')} />
          <span className="min-w-0 [overflow-wrap:anywhere]">
            <Link to={`${base(item.workspaceId)}/board`} className="inline-flex min-h-6 items-center font-medium hover:text-foreground hover:underline">{workspace}</Link>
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
        question={item.text} detail={item.detail} error={change.error?.message}
        onAnswer={(answer) => change.mutateAsync({ type: 'answer', key: item.id, answer, expected: item.text, rev: item.rev, dbId: item.dbId }).then(() => true, () => false)}
      />
      <Link to={`${base(item.workspaceId)}/board`} className="inline-flex min-h-6 items-center text-[12.5px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">Open on the board</Link>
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
      <span className="pt-0.5 text-xs text-muted-foreground group-hover:text-foreground">{look.action}</span>
    </Link>
  </li>;
}

export function NeedsYouOverview({ query, titles }: {
  query: ReturnType<typeof useNeedsYou>;
  titles: Readonly<Record<string, string>>;
}) {
  const needs = query.data?.workspaces ?? [];
  const { groups, aside } = needItems(needs);
  const items = groups.flatMap((group) => group.items);
  const questions = items.filter((item) => item.kind === 'question' || item.kind === 'chat');
  const other = items.filter((item) => item.kind === 'proposal' || item.kind === 'check');
  const closed = aiClosedLately(needs).slice(0, 8);
  const title = (workspaceId: string) => titles[workspaceId] ?? workspaceId;
  const panel = 'min-w-0 space-y-3 rounded-card border border-border bg-card px-4 py-3';

  return <div className="grid items-start gap-3 @2xl:grid-cols-2">
    <section aria-labelledby="questions-heading" className={panel}>
      <h2 id="questions-heading" className="text-base font-semibold text-foreground">Questions for you</h2>
      {query.isPending && <div role="status" className="space-y-2" aria-label="Loading questions"><Skeleton className="h-10" /><Skeleton className="h-10" /></div>}
      {query.isError && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        Could not read the questions.
        <Button size="xs" variant="outline" className="text-xs" onClick={() => void query.refetch()}><RefreshCw />Try again</Button>
      </div>}
      {query.data && <>
        {questions.length === 0 && aside.length === 0 && <p className="text-sm text-muted-foreground">Nothing waits for your answer.</p>}
        {questions.length > 0 && <ul className="space-y-2">{questions.map((item) => item.kind === 'question'
          ? <QuestionCard key={`${item.workspaceId}-question-${item.id}`} item={item} workspace={title(item.workspaceId)} />
          : <NeedRow key={`${item.workspaceId}-chat`} item={item} workspace={title(item.workspaceId)} />)}</ul>}
        {aside.length > 0 && <details className="rounded-card border border-border px-3 py-1 text-sm">
          <summary className="min-h-6 cursor-pointer py-1 text-xs text-muted-foreground hover:text-foreground">
            {aside.length === 1 ? '1 question nothing waits for' : `${aside.length} questions nothing waits for`}
          </summary>
          <ul className="space-y-2 pb-2 pt-1">{aside.map((item) => <QuestionCard key={`${item.workspaceId}-${item.id}`} item={item} workspace={title(item.workspaceId)} />)}</ul>
        </details>}
        {other.length > 0 && <div className="space-y-1 border-t border-border pt-3">
          <h3 className="text-sm font-medium">Other items to review</h3>
          <ul>{other.map((item) => <NeedRow key={`${item.workspaceId}-${item.kind}-${item.id}`} item={item} workspace={title(item.workspaceId)} />)}</ul>
        </div>}
      </>}
    </section>

    <section aria-labelledby="ai-closed-heading" className={panel}>
      <h2 id="ai-closed-heading" className="text-base font-semibold text-foreground">Finished lately</h2>
      {query.isPending ? <div role="status" aria-label="Loading finished work"><Skeleton className="h-10" /></div>
        : closed.length > 0 ? <ul className="divide-y divide-border">{closed.map((entry) => <li key={`${entry.workspaceId}-${entry.id}-${entry.at}`}>
          <Link to={`${base(entry.workspaceId)}/board`} className="flex items-start gap-2.5 rounded-lg px-2.5 py-1.5 transition-colors hover:bg-accent/50 focus-visible:outline-2 focus-visible:outline-ring">
            <ListChecks aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-[var(--state-done)]" />
            <span className="min-w-0 flex-1 text-sm [overflow-wrap:anywhere]">
              <span className="font-medium">{whoName(entry.by)}</span> {CLOSE_WORDS[entry.action] ?? entry.action} &ldquo;{entry.title}&rdquo;
              {entry.note && <span className="text-muted-foreground">: {entry.note}</span>}
              <span className="block text-xs text-muted-foreground">{title(entry.workspaceId)}{whenText(entry.at) ? ` · ${whenText(entry.at)}` : ''}</span>
            </span>
          </Link>
        </li>)}</ul> : <p className="text-sm text-muted-foreground">{query.isError ? 'Could not read the finished work.' : 'Nothing finished lately.'}</p>}
    </section>
  </div>;
}
