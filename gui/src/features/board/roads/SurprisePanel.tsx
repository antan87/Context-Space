/** What the person looks at under the roads: one surprise, the small ones together, or a goal's finished steps. */

import type { ReactNode, Ref } from 'react';
import { Check, ChevronLeft, ChevronRight, MessageCircleQuestion, Undo2, X } from 'lucide-react';
import { Button, IconButton } from '../../../design/index.js';
import type { RoadGoal, RoadStep, RoadSurprise } from '../../../../../src/shared/roads.js';
import { cn } from '../../../lib/utils.js';
import { whoName } from '../../plan/planView.js';
import type { OpenStep } from './RoadLane.js';
import { askOtherway, askWhy, fullTitle, momentText, plural, shortTitle, surpriseTitle } from './roadWords.js';

const SHOWN = 6;

function Frame({ title, meta, actions, onClose, error, children, label }: { title: ReactNode; meta?: ReactNode; actions?: ReactNode; onClose: () => void; error?: string; children: ReactNode; label: string }) {
  return (
    <section
      aria-label={label}
      data-testid="surprise-panel"
      onKeyDown={(event) => { if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); event.stopPropagation(); onClose(); } }}
      className="@container max-h-[48%] shrink-0 overflow-y-auto border-t border-border bg-card px-4 py-3 @min-[54rem]/roads:px-6"
    >
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-60">
          <h3 className="text-base leading-snug font-semibold">{title}</h3>
          {meta && <div className="text-xs text-muted-foreground">{meta}</div>}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {actions}
          <IconButton label="Close" size="sm" icon={<X />} onClick={onClose} />
        </div>
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-destructive-foreground">{error}</p>}
      {children}
    </section>
  );
}

const Column = ({ title, children, className }: { title: string; children: ReactNode; className?: string }) => (
  <div className={cn('min-w-0', className)}>
    <h4 className="mb-1 text-xs font-medium text-muted-foreground">{title}</h4>
    {children}
  </div>
);
const Box = ({ children, quiet }: { children: ReactNode; quiet?: boolean }) => (
  <div className={cn('rounded-card border px-3 py-2 text-sm leading-5', quiet ? 'border-border bg-muted text-muted-foreground' : 'border-border-hover bg-card')}>{children}</div>
);
function Steps({ items, gone }: { items: ReadonlyArray<{ id: string; title: string }>; gone?: boolean }) {
  return (
    <ul className="grid gap-1">
      {items.slice(0, SHOWN).map((item) => <li key={item.id} title={fullTitle(item.title)} className={cn('line-clamp-2', gone && 'text-muted-foreground line-through')}>{shortTitle(item.title)}</li>)}
      {items.length > SHOWN && <li className="text-xs text-muted-foreground">and {items.length - SHOWN} more</li>}
    </ul>
  );
}

export interface SurpriseCardProps {
  surprise: RoadSurprise;
  /** The finished step a choice came with. */
  step?: RoadStep;
  merged: boolean;
  now: number;
  goalTitle: (id: string) => string;
  place: number;
  of: number;
  onWalk: (by: 1 | -1) => void;
  onKnow?: () => void;
  onBack?: () => void;
  /** The person answered it earlier; it is shown again because the roads are played. */
  answered?: boolean;
  onAsk?: (text: string) => void;
  onOpenGoal: (goal: string, from: HTMLElement) => void;
  onClose: () => void;
  busy: boolean;
  error?: string;
  knowRef?: Ref<HTMLButtonElement>;
}

export function SurpriseCard({ surprise: s, step, merged, now, goalTitle, place, of, onWalk, onKnow, onBack, answered, onAsk, onOpenGoal, onClose, busy, error, knowRef }: SurpriseCardProps) {
  const who = whoName(s.by);
  const title = goalTitle(s.goal);
  const many = s.items.length > 1;
  /** What is gone reads the same before and after; only a change needs both. */
  const compared = s.kind !== 'dropped';
  const places = [...new Set(s.items.map((item) => item.to).filter((to): to is string => Boolean(to)))];
  return (
    <Frame
      label="Surprise"
      title={surpriseTitle(s)}
      meta={<span className="flex min-h-6 items-center gap-1"><span className="shrink-0">{momentText(s.at, now)}{title && ', in'}</span>{title && <button type="button" title={title} className="min-h-6 min-w-0 truncate rounded-sm underline decoration-border-hover underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring" onClick={(event) => onOpenGoal(s.goal, event.currentTarget)}>{shortTitle(title)}</button>}</span>}
      onClose={onClose}
      error={error}
      actions={<>
        {of > 1 && <span className="flex items-center text-xs text-muted-foreground tabular-nums">
          <IconButton label="Previous surprise" size="sm" icon={<ChevronLeft />} onClick={() => onWalk(-1)} />
          {place + 1} of {of}
          <IconButton label="Next surprise" size="sm" icon={<ChevronRight />} onClick={() => onWalk(1)} />
        </span>}
        {answered && <span className="flex items-center gap-1 text-xs text-muted-foreground"><Check aria-hidden="true" className="size-3.5" />You answered this</span>}
        {s.back && onBack && <Button variant="outline" size="sm" disabled={busy} onClick={onBack}><Undo2 aria-hidden="true" />{many ? 'Put them back' : 'Put it back'}</Button>}
        {s.kind === 'chose' && onAsk && <Button variant="outline" size="sm" onClick={() => onAsk(askOtherway(s))}>Ask for another way</Button>}
        {onKnow && <Button ref={knowRef} size="sm" disabled={busy} onClick={onKnow}><Check aria-hidden="true" />Fine by me</Button>}
      </>}
    >
      <div className={cn('mt-3 grid gap-4', compared ? '@min-[34rem]:grid-cols-2 @min-[60rem]:grid-cols-[1fr_1fr_16rem]' : '@min-[34rem]:grid-cols-[1fr_16rem]')}>
        {compared && <Column title="You expected">
          <Box quiet>{s.kind === 'rewritten' ? <span title={s.before}>{shortTitle(s.before ?? '')}</span> : <Steps items={s.items} />}</Box>
        </Column>}
        <Column title={compared ? 'What happened' : 'No longer in the plan'}>
          <Box>
            {s.kind === 'rewritten' ? <span title={s.after}>{shortTitle(s.after ?? '')}</span>
              : s.kind === 'chose' ? s.after
              : s.kind === 'moved' ? <>Now under {places.map((to) => shortTitle(goalTitle(to)) || 'another goal').join(' and ')}</>
              : s.items.length ? <Steps items={s.items} gone /> : 'The goal itself'}
            {s.instead && <div className="mt-2 border-t border-border/60 pt-2"><span className="text-xs text-muted-foreground">Added at the same time</span><Steps items={s.instead} /></div>}
          </Box>
        </Column>
        <Column title="Why" className={compared ? '@min-[34rem]:@max-[60rem]:col-span-2' : undefined}>
          {s.why ? <p className="text-sm leading-5">{s.why}</p> : (
            <div className="flex flex-wrap items-center gap-x-2 text-sm leading-5 text-muted-foreground">
              {who} wrote no reason.
              {onAsk && <Button variant="ghost" size="sm" className="-ml-2" onClick={() => onAsk(askWhy(s))}><MessageCircleQuestion aria-hidden="true" />Ask {who} why</Button>}
            </div>
          )}
          {s.kind === 'chose' && (
            <ul className="mt-2 grid gap-1 text-sm">
              <li className={merged ? '' : 'text-muted-foreground'}>{merged ? 'It is in the main branch' : 'Not in the main branch yet'}</li>
              {step?.notTried && <li className="text-state-needs">Not tried for real: {step.notTried}</li>}
            </ul>
          )}
        </Column>
      </div>
    </Frame>
  );
}

export function SmallSurprises({ surprises, now, goalTitle, onKnow, onOpenStep, onClose, busy, error, knowRef }: {
  surprises: readonly RoadSurprise[]; now: number; goalTitle: (id: string) => string; onKnow?: () => void; onOpenStep: OpenStep; onClose: () => void; busy: boolean; error?: string; knowRef?: Ref<HTMLButtonElement>;
}) {
  const rows = [...surprises].reverse().flatMap((s) => s.items.map((item) => ({ s, item })));
  return (
    <Frame
      label="Small surprises"
      title={plural(surprises.length, 'small surprise', 'small surprises')}
      meta="Steps that joined or changed goal on the way. Nobody wrote who asked for them, and it may have been you."
      onClose={onClose}
      error={error}
      actions={onKnow && <Button ref={knowRef} size="sm" disabled={busy} onClick={onKnow}><Check aria-hidden="true" />Fine by me{surprises.length > 1 ? ', all' : ''}</Button>}
    >
      <ul className="mt-2 divide-y divide-border/60">
        {rows.map(({ s, item }) => (
          <li key={`${s.id}${item.id}`} className="flex flex-wrap items-baseline gap-x-3 py-1">
            <StepLink title={item.title} onOpen={(from) => onOpenStep(item.to ?? s.goal, item.id, from)} />
            <span className="text-xs text-muted-foreground">{s.kind === 'moved' ? `Moved to ${shortTitle(goalTitle(item.to ?? ''))}` : `Added to ${shortTitle(goalTitle(s.goal))}`} by {whoName(s.by)}, {momentText(s.at, now)}</span>
          </li>
        ))}
      </ul>
    </Frame>
  );
}

const StepLink = ({ title, onOpen }: { title: string; onOpen: (from: HTMLElement) => void }) => (
  <button type="button" title={fullTitle(title)} onClick={(event) => onOpen(event.currentTarget)} className="min-h-6 min-w-0 flex-1 basis-72 truncate rounded-sm text-left text-sm outline-none hover:text-primary focus-visible:ring-2 focus-visible:ring-ring">{shortTitle(title)}</button>
);

const ORIGIN = { plan: '', asked: 'You asked for it', added: 'Added on the way' } as const;

export function FinishedSteps({ goal, merged, now, onOpenStep, onClose }: { goal: RoadGoal; merged: ReadonlySet<string>; now: number; onOpenStep: OpenStep; onClose: () => void }) {
  return (
    <Frame label="Finished steps" title={`${plural(goal.finished.length, 'step', 'steps')} finished`} meta={`In ${shortTitle(goal.title)}, newest first.${goal.finishedBefore ? ` ${plural(goal.finishedBefore, 'step was', 'steps were')} finished before that.` : ''}`} onClose={onClose}>
      <ul className="mt-2 divide-y divide-border/60">
        {[...goal.finished].reverse().map((step) => (
          <li key={step.id} className="py-1">
            <div className="flex flex-wrap items-baseline gap-x-3">
              <StepLink title={step.title} onOpen={(from) => onOpenStep(goal.id, step.id, from)} />
              <span className="text-xs text-muted-foreground">{[ORIGIN[step.origin], merged.has(step.id) && 'Merged', `${whoName(step.by)}, ${momentText(step.at, now)}`].filter(Boolean).join('. ')}</span>
            </div>
            {step.askedFor && <p className="text-xs text-muted-foreground">Your words: {step.askedFor}</p>}
            {step.notTried && <p className="text-xs text-state-needs">Not tried for real: {step.notTried}</p>}
          </li>
        ))}
      </ul>
    </Frame>
  );
}
