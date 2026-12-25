/** A change that waits for the person's yes: what would happen, why, and the two answers. */

import type { Ref } from 'react';
import { Check, MessageCircleQuestion, X } from 'lucide-react';
import { Button } from '../../../design/index.js';
import type { AskFirstKind, RoadHeld } from '../../../../../src/shared/roads.js';
import { HELD_KINDS, alsoText, askedAbout, dropsGoal, heldAnswers, heldTitle } from '../../plan/heldChange.js';
import { whoName } from '../../plan/planView.js';
import { Box, Column, Frame, Steps, Walk, When } from './RoadPanel.js';
import { momentText, shortTitle, whoWithin } from './roadWords.js';

function Would({ held, kind }: { held: RoadHeld; kind: AskFirstKind }) {
  const asks = askedAbout(held, kind);
  if (!asks.length) return null;
  if (kind === 'rewritten') return asks.map((ask) => (
    <Column key={ask.id} title="A step would become">
      <Box><span className="text-muted-foreground line-through" title={ask.title}>{shortTitle(ask.title)}</span><p className="mt-1" title={ask.after}>{shortTitle(ask.after ?? '')}</p></Box>
    </Column>
  ));
  const goal = kind === 'dropped' && dropsGoal(held);
  const items = goal ? asks.filter((ask) => ask.id !== held.goal) : asks;
  const places = [...new Set(asks.flatMap((ask) => (kind === 'moved' && ask.after ? [shortTitle(ask.after)] : [])))];
  const title = { dropped: goal ? 'The goal would go, with its open steps' : 'Would leave the plan', moved: `Would move to ${places.join(' and ') || 'another goal'}`, added: 'Would join the plan' }[kind];
  return <Column title={title}><Box>{items.length ? <Steps items={items} gone={kind === 'dropped'} /> : 'It has no open steps'}</Box></Column>;
}

export function HeldCard({ held, place, of, onWalk, now, goalTitle, onAnswer, onAsk, onOpenGoal, onClose, busy, yesRef }: {
  held: RoadHeld;
  place: number;
  of: number;
  onWalk: (by: 1 | -1) => void;
  now: number;
  goalTitle: (id: string) => string;
  onAnswer?: (yes: boolean) => void;
  onAsk?: (text: string) => void;
  onOpenGoal: (goal: string, from: HTMLElement) => void;
  onClose: () => void;
  busy: boolean;
  yesRef?: Ref<HTMLButtonElement>;
}) {
  const who = whoName(held.by);
  const goal = goalTitle(held.goal ?? '');
  const words = heldAnswers(held);
  return (
    <Frame
      label="Question for you"
      title={heldTitle(held)}
      meta={<When text={`Asked ${momentText(held.at, now)}${goal && ', about'}`} goal={goal} onOpen={(from) => onOpenGoal(held.goal ?? '', from)} />}
      onClose={onClose}
      walk={<Walk what="question" place={place} of={of} onWalk={onWalk} />}
      actions={onAnswer && <>
        <Button variant="outline" size="sm" disabled={busy} onClick={() => onAnswer(false)}><X aria-hidden="true" />{words.no}</Button>
        <Button ref={yesRef} size="sm" disabled={busy} onClick={() => onAnswer(true)}><Check aria-hidden="true" />{words.yes}</Button>
      </>}
    >
      <div className="mt-3 grid gap-4 @min-[34rem]:grid-cols-[repeat(auto-fit,minmax(14rem,1fr))]">
        {HELD_KINDS.map((kind) => <Would key={kind} held={held} kind={kind} />)}
        <Column title="Why">
          {held.why ? <p className="text-sm leading-5">{held.why}</p> : (
            <div className="flex flex-wrap items-center gap-x-2 text-sm leading-5 text-muted-foreground">
              {who} wrote no reason.
              {onAsk && <Button variant="ghost" size="sm" className="-ml-2" onClick={() => onAsk(`You want to change the plan (${held.asks.map((ask) => `"${shortTitle(ask.title)}"`).join(', ')}): why? `)}><MessageCircleQuestion aria-hidden="true" />Ask {whoWithin(held.by)} why</Button>}
            </div>
          )}
          <p className="mt-1 text-xs text-muted-foreground">Nothing has changed yet. {alsoText(held)}</p>
        </Column>
      </div>
    </Frame>
  );
}
