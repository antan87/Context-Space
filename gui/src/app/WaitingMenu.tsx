import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CircleCheck, MessageCircleQuestion, X } from 'lucide-react';
import { InlinePlanMarkdown } from '../components/InlinePlanMarkdown.js';
import { Button, IconButton, Sheet, SheetClose, SheetPopup, SheetTitle, SheetTrigger } from '../design/index.js';
import { useAnswerDecision } from '../features/plan/planFile.js';
import { AnswerBox } from '../features/plan/AnswerBox.js';
import { questionWhy } from '../features/plan/planView.js';
import { ConversationQuestionCard } from '../features/chat/ConversationQuestionCard.js';
import { ConversationActionError, postConversationAction } from '../features/chat/conversationAction.js';
import { conversationPath, useConversationView } from '../features/chat/useConversationView.js';
import { cn } from '../lib/utils.js';
import { waitingKey, type WaitingItem } from './waitingWork.js';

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

function ChatReply({ item }: { item: WaitingItem & { kind: 'conversation' } }) {
  const client = useQueryClient();
  const path = conversationPath(item.branch);
  const [error, setError] = useState('');
  const { prompt } = item;
  const shown = useConversationView(path);
  // Any other conversation of the workspace is followed by its id, only while its reply is open.
  const elsewhere = shown.known && shown.snapshot?.id !== prompt.conversationId;
  const other = useConversationView(elsewhere ? `${path}?conversation=${encodeURIComponent(prompt.conversationId)}` : null);
  const { snapshot, connection, known } = elsewhere ? other : shown;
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
    <SheetTrigger className={cn('flex min-h-8 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs font-medium hover:bg-accent max-sm:px-1',
      count > 0 && 'bg-warning/10 text-warning-foreground')}>
      <MessageCircleQuestion size={16} className="max-[440px]:hidden" />
      Waiting for you
      <span aria-live="polite" aria-atomic="true" className={count ? 'rounded-full bg-warning-foreground px-1.5 text-background' : 'sr-only'}>
        {count || ''}<span className="sr-only">{count === 1 ? ' workspace' : count ? ' workspaces' : ''}</span>
      </span>
    </SheetTrigger>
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
              <span>{[item.by, item.kind === 'plan' ? 'Plan' : cli ? 'Terminal' : 'Conversation'].filter(Boolean).join(' · ')}</span>
              {!!item.at && <time dateTime={new Date(item.at).toISOString()}>{new Date(item.at).toLocaleString(undefined,
                { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</time>}
            </div>
            <h3 className="font-semibold">{title(item.branch)}</h3>
            {(!active || item.kind !== 'conversation') && <p className="whitespace-pre-wrap">
              {item.kind === 'plan' ? <InlinePlanMarkdown content={item.text} /> : item.text}
            </p>}
            {active && item.kind === 'plan' && <PlanReply item={item} />}
            {active && item.kind === 'conversation' && <ChatReply item={item} />}
            <div className="flex flex-wrap gap-2">
              {canAnswer && <Button size="sm" variant="outline" aria-expanded={active}
                onClick={() => setExpanded(active ? undefined : item.key)}>{active ? 'Close reply' : 'Review & reply'}</Button>}
              {(item.kind !== 'plan' || item.question.waiting) &&
                <SheetClose render={<Button variant="ghost" size="sm" />} 
                  onClick={() => openChat(item.branch, cli || item.kind === 'plan', item.kind === 'conversation' ? item.prompt.conversationId : undefined)}>
                  {cli || item.kind === 'plan' ? 'Open terminal' : 'Open conversation'}
                </SheetClose>}
            </div>
          </article>;
        })}
      </div>
    </SheetPopup>
  </Sheet>;
}
