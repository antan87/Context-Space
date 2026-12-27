/** What the person looks at under the roads: one surprise, the small ones together, or a goal's finished steps. */

import type { Ref } from 'react';
import { Check, MessageCircleQuestion, Undo2 } from 'lucide-react';
import { Button } from '../../../design/index.js';
import type { RoadGoal, RoadStep, RoadSurprise, SurpriseItem } from '../../../../../src/shared/roads.js';
import { cn } from '../../../lib/utils.js';
import { whoName } from '../../plan/planView.js';
import { AskFirstSwitch, type AskFirst } from './AskFirst.js';
import type { OpenStep } from './RoadLane.js';
import { Box, Column, Frame, StepLink, Steps, Walk, When } from './RoadPanel.js';
import { askOtherway, askWhy, momentText, plural, shortTitle, surpriseTitle, whoWithin } from './roadWords.js';

export interface SurpriseCardProps {
  surprise: RoadSurprise;
  /** The finished step a choice came with. */
  step?: RoadStep;
  /** Whether its work is in the main branch, when that is known. */
  merged?: boolean;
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
  /** Lets the person be asked first from now on. */
  askFirst?: AskFirst;
  /** Left out when there is nothing left to open. */
  onOpenGoal?: (goal: string, from: HTMLElement) => void;
  onOpenStep: OpenStep;
  onClose: () => void;
  busy: boolean;
  error?: string;
  knowRef?: Ref<HTMLButtonElement>;
}

export function SurpriseCard({ surprise: s, step, merged, now, goalTitle, place, of, onWalk, onKnow, onBack, answered, onAsk, askFirst, onOpenGoal, onOpenStep, onClose, busy, error, knowRef }: SurpriseCardProps) {
  const who = whoName(s.by);
  const title = goalTitle(s.goal);
  const many = s.items.length > 1;
  /** What is gone reads the same before and after; only a change needs both. */
  const compared = s.kind !== 'dropped';
  const places = [...new Set(s.items.map((item) => item.to).filter((to): to is string => Boolean(to)))];
  const open = (item: SurpriseItem, from: HTMLElement) => onOpenStep(item.to ?? s.goal, item.id, from);
  return (
    <Frame
      label="Surprise"
      title={surpriseTitle(s)}
      meta={<When text={`${momentText(s.at, now)}${title && ', in'}`} goal={title} onOpen={onOpenGoal && ((from) => onOpenGoal(s.goal, from))} />}
      onClose={onClose}
      error={error}
      walk={<Walk what="surprise" place={place} of={of} onWalk={onWalk} />}
      actions={<>
        {answered && <span className="flex items-center gap-1 text-xs text-muted-foreground"><Check aria-hidden="true" className="size-3.5" />{s.agreed ? 'You agreed to this' : 'You answered this'}</span>}
        {s.back && onBack && <Button variant="outline" size="sm" disabled={busy} onClick={onBack}><Undo2 aria-hidden="true" />{many ? 'Put them back' : 'Put it back'}</Button>}
        {s.kind === 'chose' && onAsk && <Button variant="outline" size="sm" onClick={() => onAsk(askOtherway(s))}>Ask for another way</Button>}
        {onKnow && <Button ref={knowRef} size="sm" disabled={busy} onClick={onKnow}><Check aria-hidden="true" />Fine by me</Button>}
      </>}
    >
      <div className={cn('mt-3 grid gap-4', compared ? '@min-[34rem]:grid-cols-2 @min-[60rem]:grid-cols-[1fr_1fr_16rem]' : '@min-[34rem]:grid-cols-[1fr_16rem]')}>
        {compared && <Column title="You expected">
          <Box quiet>{s.kind === 'rewritten' ? <span title={s.before}>{shortTitle(s.before ?? '')}</span> : <Steps items={s.items} onOpen={open} />}</Box>
        </Column>}
        <Column title={compared ? 'What happened' : 'No longer in the plan'}>
          <Box>
            {s.kind === 'rewritten' ? <StepLink title={s.after ?? ''} onOpen={(from) => open(s.items[0]!, from)} />
              : s.kind === 'chose' ? s.after
              : s.kind === 'moved' ? <>Now under {places.map((to) => shortTitle(goalTitle(to)) || 'another goal').join(' and ')}</>
              : s.items.length ? <Steps items={s.items} gone /> : 'The goal itself'}
            {s.instead && <div className="mt-2 border-t border-border/60 pt-2"><span className="text-xs text-muted-foreground">Added at the same time</span><Steps items={s.instead} onOpen={open} /></div>}
          </Box>
        </Column>
        <Column title="Why" className={compared ? '@min-[34rem]:@max-[60rem]:col-span-2' : undefined}>
          {s.why ? <p className="text-sm leading-5">{s.why}</p> : (
            <div className="flex flex-wrap items-center gap-x-2 text-sm leading-5 text-muted-foreground">
              {who} wrote no reason.
              {onAsk && <Button variant="ghost" size="sm" className="-ml-2" onClick={() => onAsk(askWhy(s))}><MessageCircleQuestion aria-hidden="true" />Ask {whoWithin(s.by)} why</Button>}
            </div>
          )}
          {s.agreed && <p className="mt-1 text-sm leading-5 text-muted-foreground">You said: {s.agreed}</p>}
          {askFirst && s.kind !== 'chose' && <AskFirstSwitch kind={s.kind} ask={askFirst} className="mt-2" />}
          {s.kind === 'chose' && (
            <ul className="mt-2 grid gap-1 text-sm">
              {merged !== undefined && <li className={merged ? '' : 'text-muted-foreground'}>{merged ? 'It is in the main branch' : 'Not in the main branch yet'}</li>}
              {step?.notTried && <li className="text-state-needs">Not tried for real: {step.notTried}</li>}
            </ul>
          )}
        </Column>
      </div>
    </Frame>
  );
}

export function SmallSurprises({ surprises, now, goalTitle, askFirst, onKnow, onOpenStep, onClose, busy, error, knowRef }: {
  askFirst?: AskFirst; surprises: readonly RoadSurprise[]; now: number; goalTitle: (id: string) => string; onKnow?: () => void; onOpenStep: OpenStep; onClose: () => void; busy: boolean; error?: string; knowRef?: Ref<HTMLButtonElement>;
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
            <StepLink className={ROW} title={item.title} onOpen={(from) => onOpenStep(item.to ?? s.goal, item.id, from)} />
            <span className="text-xs text-muted-foreground">{s.kind === 'moved' ? `Moved to ${shortTitle(goalTitle(item.to ?? ''))}` : `Added to ${shortTitle(goalTitle(s.goal))}`} by {whoName(s.by)}, {momentText(s.at, now)}</span>
          </li>
        ))}
      </ul>
      {askFirst && surprises.some((s) => s.kind === 'added') && <AskFirstSwitch kind="added" ask={askFirst} className="mt-2" />}
    </Frame>
  );
}

const ROW = 'min-w-0 flex-1 basis-72 truncate text-sm';

const ORIGIN = { plan: '', asked: 'You asked for it', added: 'Added on the way' } as const;

/** `all`, for a mark on the road that stands for some of the steps, shows every finished step of the goal. */
export function FinishedSteps({ goal, merged, now, onOpenStep, onClose, all }: { goal: RoadGoal; merged: ReadonlySet<string>; now: number; onOpenStep: OpenStep; onClose: () => void; all?: { count: number; onShow: () => void } }) {
  return (
    <Frame label="Finished steps" title={`${plural(goal.finished.length, 'step', 'steps')} finished`} meta={`In ${shortTitle(goal.title)}${all ? '' : ', newest first.'}${!all && goal.finishedBefore ? ` ${plural(goal.finishedBefore, 'step was', 'steps were')} finished before that.` : ''}`} onClose={onClose} actions={all && all.count > goal.finished.length && <Button variant="outline" size="sm" onClick={all.onShow}>See all {all.count}</Button>}>
      <ul className="mt-2 divide-y divide-border/60">
        {[...goal.finished].reverse().map((step) => (
          <li key={step.id} className="py-1">
            <div className="flex flex-wrap items-baseline gap-x-3">
              <StepLink className={ROW} title={step.title} onOpen={(from) => onOpenStep(goal.id, step.id, from)} />
              <span className="text-xs text-muted-foreground">{[step.agreed ? 'Added on the way, with your yes' : ORIGIN[step.origin], merged.has(step.id) && 'Merged', `${whoName(step.by)}, ${momentText(step.at, now)}`].filter(Boolean).join('. ')}</span>
            </div>
            {step.askedFor && <p className="text-xs text-muted-foreground">Your words: {step.askedFor}</p>}
            {step.notTried && <p className="text-xs text-state-needs">Not tried for real: {step.notTried}</p>}
          </li>
        ))}
      </ul>
    </Frame>
  );
}
