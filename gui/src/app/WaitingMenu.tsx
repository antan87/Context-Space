import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CircleCheck, Inbox, X } from 'lucide-react';
import { InlinePlanMarkdown } from '../components/InlinePlanMarkdown.js';
import { Button, IconButton, Sheet, SheetClose, SheetPopup, SheetTitle, SheetTrigger, Tooltip, TooltipPopup, TooltipTrigger } from '../design/index.js';
import { useAnswerDecision } from '../features/plan/planFile.js';
import { AnswerBox } from '../features/plan/AnswerBox.js';
import { alsoText, heldAnswers, heldVerb, useAnswerHeld } from '../features/plan/heldChange.js';
import { questionWhy } from '../features/plan/planView.js';
import { ConversationQuestionCard } from '../features/chat/ConversationQuestionCard.js';
import { ConversationActionError, postConversationAction } from '../features/chat/conversationAction.js';
import { conversationPath, useConversationView } from '../features/chat/useConversationView.js';
import { waitingKey, type WaitingItem } from './waitingWork.js';
import { dateTimeText } from '../lib/time.js';

function PlanReply({ item }: { item: WaitingItem & { kind: 'plan' } }) {
  const { question } = item;
  const save = useAnswerDecision(item.branch);
  if (save.isSuccess) return <p role="status">{question.waiting ? 'Answer saved in the plan. Now tell the agent in its terminal.' : 'Answer saved'}</p>;
  return <>
    {questionWhy(question.detail) && <p className="whitespace-pre-wrap">{questionWhy(question.detail)}</p>}
    {question.holdsUp.length > 0 && <p className="text-xs text-muted-foreground">Holding up {question.holdsUp.join(', ')}</p>}
    {question.waiting && <p className="text-xs text-muted-foreground">The agent waits in its terminal. Your answer is saved in the plan; open the terminal to tell the agent to continue.</p>}
    <AnswerBox question={question.title} detail={question.detail} busy={save.isPending} error={save.error?.message}
      onAnswer={answer => save.mutateAsync({ key: question.id, expected: question.title,
        rev: question.rev, dbId: question.dbId, answer, optimistic: false }).then(() => true, () => false)} />
  </>;
}

function HeldReply({ item }: { item: WaitingItem & { kind: 'held' } }) {
  const { held } = item;
  const save = useAnswerHeld(item.branch);
  const words = heldAnswers(held);
  const mixed = held.asks.some((ask) => ask.kind !== held.asks[0]!.kind);
  if (save.isSuccess) return <p role="status">{save.variables.yes ? 'Done, as the agent asked' : 'The plan stays as it is'}</p>;
  return <>
    <ul className="space-y-1">
      {held.asks.slice(0, 6).map(ask => <li key={`${ask.kind}:${ask.id}`}>{mixed && <span className="text-muted-foreground">{heldVerb(ask.kind)}: </span>}<InlinePlanMarkdown content={ask.title} />{ask.after && <span className="text-muted-foreground"> to: <InlinePlanMarkdown content={ask.after} /></span>}</li>)}
      {held.asks.length > 6 && <li className="text-xs text-muted-foreground">and {held.asks.length - 6} more</li>}
    </ul>
    <p className="text-muted-foreground">{held.why ?? 'No reason given'}</p>
    {held.also ? <p className="text-xs text-muted-foreground">{alsoText(held)}</p> : null}
    {save.error && <p role="alert" className="text-destructive">{save.error.message}</p>}
    <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="outline" disabled={save.isPending} onClick={() => save.mutate({ dbId: held.dbId, id: held.id, yes: false })}>{words.no}</Button>
      <Button size="sm" variant="outline" disabled={save.isPending} onClick={() => save.mutate({ dbId: held.dbId, id: held.id, yes: true })}>{words.yes}</Button>
    </div>
  </>;
}

function ChatReply({ item }: { item: WaitingItem & { kind: 'conversation' } }) {
  const client = useQueryClient();
  const path = conversationPath(item.branch);
  const [error, setError] = useState('');
  const { prompt } = item;
  // Followed by its id, while its reply is open: the workspace can show another one before the answer is written.
  const { snapshot, connection, known } = useConversationView(`${path}?conversation=${encodeURIComponent(prompt.conversationId)}`);
  if (!known) return <p role="status">{connection === 'offline' ? 'Reconnecting…' : 'Loading question…'}</p>;
  const entry = snapshot?.entries.find(entry => entry.kind === 'question' && entry.requestId === prompt.requestId);
  if (snapshot?.id !== prompt.conversationId || entry?.kind !== 'question' || entry.status !== 'waiting') {
    return <p role="status">This question is no longer waiting.</p>;
  }
  return <>
    <ConversationQuestionCard entry={entry} agent={snapshot.agent ?? ''} name={prompt.by ?? 'Agent'}
      disabled={connection !== 'open'} onAnswer={async (decision, content) => {
        setError('');
        try {
          await postConversationAction(path, snapshot.id, { action: 'answer', requestId: entry.requestId, decision, content });
          void client.invalidateQueries({ queryKey: waitingKey });
          return { ok: true };
        } catch (reason) {
          const message = reason instanceof Error ? reason.message : 'Could not send this answer.';
          const field = reason instanceof ConversationActionError ? reason.field : undefined;
          if (!field) setError(message);
          return { ok: false, error: message, field };
        }
      }} />
    {error && <p role="alert" className="text-destructive">{error}</p>}
  </>;
}

export function WaitingMenu({ items, title, loading, failed, openChat }: {
  items: WaitingItem[]; title: (branch: string) => string; loading: boolean; failed: boolean;
  openChat: (branch: string, cli: boolean, conversationId?: string) => void;
}) {
  const headingRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState<string>();
  const count = new Set(items.map(item => item.branch)).size;
  return <Sheet onOpenChange={open => { if (!open) setExpanded(undefined); }}>
    <Tooltip>
      <TooltipTrigger render={
        <SheetTrigger className="flex min-h-8 min-w-8 shrink-0 items-center justify-center gap-1.5 rounded-md px-2 text-xs font-medium hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring">
          <Inbox size={16} aria-hidden="true" />
          <span className="max-md:sr-only">Waiting for you</span>
          <span aria-live="polite" aria-atomic="true" className={count ? 'rounded-full bg-warning/15 px-1.5 text-warning-foreground tabular-nums' : 'sr-only'}>
            {count || ''}<span className="sr-only">{count === 1 ? ' workspace' : count ? ' workspaces' : ''}</span>
          </span>
        </SheetTrigger>
      } />
      <TooltipPopup side="bottom">Waiting for you{count > 0 && ` · ${count} ${count === 1 ? 'workspace' : 'workspaces'}`}</TooltipPopup>
    </Tooltip>
    <SheetPopup initialFocus={headingRef} className="w-full max-w-[26rem]" showCloseButton={false} backdrop={false}>
      <div tabIndex={-1} ref={headingRef} className="flex items-center justify-between border-b px-4 py-3 outline-none">
        <SheetTitle>Waiting for you</SheetTitle>
        <SheetClose render={<IconButton label="Close waiting list" icon={<X />} />} />
      </div>
      <div className="min-h-0 space-y-3 overflow-y-auto overscroll-contain p-4 text-sm">
        {failed && <p role="alert">Some requests could not be checked. Retrying…</p>}
        {!count && !failed && (loading ? <p>Checking workspaces…</p> :
          <p className="flex items-center gap-2"><CircleCheck size={16} />No requests waiting</p>)}
        {count > 0 && <p className="text-xs text-muted-foreground">{count} {count === 1 ? 'workspace' : 'workspaces'} · Oldest first</p>}
        {items.map(item => {
          const active = expanded === item.key;
          const cli = item.kind === 'cli';
          const canAnswer = item.kind === 'plan' || (item.kind === 'conversation' && item.prompt.answerable);
          return <article key={item.key} className="space-y-3 rounded-card border bg-card p-4 wrap-anywhere">
            <div className="flex justify-between gap-2 text-xs text-muted-foreground">
              <span>{[item.by, item.kind === 'plan' || item.kind === 'held' ? 'Plan' : cli ? 'Terminal' : 'Conversation'].filter(Boolean).join(' · ')}</span>
              {!!item.at && <time dateTime={new Date(item.at).toISOString()}>{dateTimeText(item.at)}</time>}
            </div>
            <h3 className="font-semibold">{title(item.branch)}</h3>
            {(!active || item.kind !== 'conversation') && <p className="whitespace-pre-wrap">
              {item.kind === 'plan' ? <InlinePlanMarkdown content={item.text} /> : item.text}
            </p>}
            {item.kind === 'held' && <HeldReply item={item} />}
            {active && item.kind === 'plan' && <PlanReply item={item} />}
            {active && item.kind === 'conversation' && <ChatReply item={item} />}
            {item.kind !== 'held' && <div className="flex flex-wrap gap-2">
              {canAnswer && <Button size="sm" variant="outline" aria-expanded={active}
                onClick={() => setExpanded(active ? undefined : item.key)}>{active ? 'Close reply' : 'Review & reply'}</Button>}
              {(item.kind !== 'plan' || item.question.waiting) &&
                <SheetClose render={<Button variant="ghost" size="sm" />} 
                  onClick={() => openChat(item.branch, cli || item.kind === 'plan', item.kind === 'conversation' ? item.prompt.conversationId : item.kind === 'reply' ? item.conversationId : undefined)}>
                  {cli || item.kind === 'plan' ? 'Open terminal' : 'Open conversation'}
                </SheetClose>}
            </div>}
          </article>;
        })}
      </div>
    </SheetPopup>
  </Sheet>;
}
