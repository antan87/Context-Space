/**
 * The Board's first view of a plan with a history: a road for each goal, from the plan the person knew to now. A road is straight where
 * the work went as they knew it and bends where an agent left that plan, so what needs a look is what is bent, however much was finished.
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import type { RoadSurprise, RoadsView as Roads } from '../../../../../src/shared/roads.js';
import { cn } from '../../../lib/utils.js';
import { useLayoutElementSize } from '../useLayoutElementSize.js';
import { RoadLane, type OpenStep, type RoadRoom } from './RoadLane.js';
import { roadScale } from './roadScale.js';
import { bigOf, headline, plural, shortTitle, smallOf, subline } from './roadWords.js';
import { FinishedSteps, SmallSurprises, SurpriseCard } from './SurprisePanel.js';
import { useAnswerRoads } from './roadsRequests.js';

/** From here on the names stand left of the roads and what comes next stands right of them. */
const WIDE = 820;
const NAMES = 176;
const EDGE = { wide: 24, narrow: 16 };
/** The roads end at the next whole ten minutes, so a refresh that brought nothing draws nothing. */
const TEN_MINUTES = 600_000;
const NO_SURPRISES: readonly RoadSurprise[] = [];

export interface RoadsViewProps {
  workspaceId: string;
  roads: Roads;
  /** Finished steps whose work is in the main branch. */
  merged: ReadonlySet<string>;
  /** Every goal of the plan, for the ones with no road and for a goal a step went to. */
  goals: ReadonlyArray<{ id: string; title: string; done: boolean }>;
  readOnly: boolean;
  onOpenGoal: (goal: string, from: HTMLElement) => void;
  onOpenStep: OpenStep;
  /** Puts words in the chat box, for the person to finish and send. */
  onAsk?: (text: string) => void;
}

export function RoadsView({ workspaceId, roads, merged, goals, readOnly, onOpenGoal, onOpenStep, onAsk }: RoadsViewProps) {
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const size = useLayoutElementSize(container);
  const wide = size.width >= WIDE;
  const width = Math.max(0, size.width - 2 * (wide ? EDGE.wide : EDGE.narrow));
  const answer = useAnswerRoads(workspaceId);
  const now = Date.parse(roads.to);

  const big = useMemo(() => bigOf(roads.surprises), [roads.surprises]);
  const small = useMemo(() => smallOf(roads.surprises), [roads.surprises]);
  const byGoal = useMemo(() => {
    const map = new Map<string, { big: RoadSurprise[]; small: RoadSurprise[] }>();
    for (const s of roads.surprises) {
      const one = map.get(s.goal) ?? { big: [], small: [] };
      one[s.size].push(s);
      map.set(s.goal, one);
    }
    return map;
  }, [roads.surprises]);

  const until = Math.ceil(now / TEN_MINUTES) * TEN_MINUTES;
  const room = useMemo<RoadRoom>(() => ({ width, wide, names: wide ? NAMES : 0 }), [width, wide]);
  const scale = useMemo(() => {
    const left = wide ? NAMES : 4;
    const events = [...roads.goals.flatMap((g) => g.finished.map((s) => Date.parse(s.at))), ...roads.surprises.map((s) => Date.parse(s.at))];
    return roadScale({ from: Date.parse(roads.from), to: until, events, left, right: Math.round(left + (width - left) * (wide ? 0.62 : 0.86)) });
  }, [roads.goals, roads.surprises, roads.from, until, width, wide]);

  const titles = useMemo(() => new Map([...goals.map((g) => [g.id, g.title] as const), ...roads.goals.map((g) => [g.id, g.title] as const)]), [goals, roads.goals]);
  const goalTitle = useCallback((id: string) => titles.get(id) ?? '', [titles]);

  // Undefined: nobody chose, so the first big surprise shows. Null: the person closed the panel.
  const [chosen, setChosen] = useState<string | null | undefined>(undefined);
  const selected = selectedOf(chosen, big, small, roads);
  const surprise = big.find((s) => s.id === selected);
  const finishedGoal = selected?.startsWith('done:') ? roads.goals.find((g) => `done:${g.id}` === selected) : undefined;

  const titleRef = useRef<HTMLHeadingElement>(null);
  const knowRef = useRef<HTMLButtonElement>(null);
  /** What was just answered, until the roads are drawn without it. */
  const answered = useRef<string[] | null>(null);
  const { mutate, isPending, variables, error, reset } = answer;
  const leaving = useMemo(() => (isPending && variables ? new Set(variables.ids) : null), [isPending, variables]);
  const select = useCallback((what: string | null) => { reset(); setChosen(what); }, [reset]);
  const say = (kind: 'known' | 'back', ids: string[]) => {
    const next = big.find((s) => !ids.includes(s.id));
    answered.current = ids;
    mutate(kind === 'back' ? { say: kind, dbId: roads.dbId, ids: [ids[0]!] } : { say: kind, dbId: roads.dbId, ids }, {
      onSuccess: () => setChosen(next?.id),
    });
  };
  // The button that was pressed is gone, or was off meanwhile: the keyboard goes to the next answer, or to what is said now.
  useEffect(() => {
    const ids = answered.current;
    if (!ids || isPending || (!error && roads.surprises.some((s) => ids.includes(s.id)))) return;
    answered.current = null;
    if (document.activeElement === document.body) (knowRef.current ?? titleRef.current)?.focus({ preventScroll: true });
  }, [roads, isPending, error]);
  const close = () => {
    const from = surprise ? container?.querySelector<HTMLElement>(`[data-surprise="${surprise.id}"]`) : null;
    select(null);
    (from ?? titleRef.current)?.focus({ preventScroll: true });
  };
  const walk = (by: 1 | -1) => {
    const at = big.findIndex((s) => s.id === surprise?.id);
    select(big[(at + by + big.length) % big.length]!.id);
  };
  // In a low window the panel takes the room the bend stood in, so the roads move to it.
  const about = surprise?.id;
  useEffect(() => {
    if (about && width > 0) container?.querySelector<HTMLElement>(`[aria-pressed="true"][data-surprise]`)?.scrollIntoView({ block: 'nearest' });
  }, [about, container, width, size.height]);
  const shared = { now, goalTitle, onClose: close, busy: isPending, error: error instanceof Error ? error.message : undefined, knowRef };

  return (
    <div ref={setContainer} data-testid="roads" className="@container/roads flex h-full min-h-0 flex-col">
      <header className="px-4 pt-2.5 @min-[51.25rem]/roads:px-6">
        <h2 ref={titleRef} tabIndex={-1} aria-live="polite" className="pr-32 text-base leading-6 font-semibold outline-none @min-[30rem]/roads:text-lg @min-[44rem]/roads:pr-56">{headline(roads)}</h2>
        <p className="mt-0.5 text-sm leading-5 text-muted-foreground">{subline(roads, now)}</p>
      </header>
      {width > 0 && (
        <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-4 pb-4 @min-[51.25rem]/roads:px-6">
          {roads.goals.length > 0 && <Axis scale={scale} small={!small.length ? '' : big.length ? plural(small.length, 'small one', 'small ones') : small.length > 1 ? 'See them' : 'See it'} on={selected === 'small'} onSmall={() => select('small')} />}
          <ul aria-label="The goals and how they went">
            {roads.goals.map((goal) => {
              const own = byGoal.get(goal.id);
              const mine = selected !== null && (selected === 'small' ? Boolean(own?.small.length) : selected === `done:${goal.id}` || Boolean(own?.big.some((s) => s.id === selected)));
              return (
                <RoadLane
                  key={goal.id}
                  goal={goal}
                  big={own?.big ?? NO_SURPRISES}
                  small={own?.small ?? NO_SURPRISES}
                  scale={scale}
                  room={room}
                  merged={merged}
                  selected={mine ? selected : null}
                  leaving={own ? leaving : null}
                  onSelect={select}
                  onOpenGoal={onOpenGoal}
                  onOpenStep={onOpenStep}
                />
              );
            })}
          </ul>
          <QuietGoals goals={goals} shown={roads.goals} onOpenGoal={onOpenGoal} />
          {roads.goals.length > 0 && <Legend roads={roads} merged={merged} />}
        </div>
      )}
      {surprise ? (
        <SurpriseCard
          {...shared}
          surprise={surprise}
          step={surprise.kind === 'chose' ? roads.goals.find((g) => g.id === surprise.goal)?.finished.find((s) => s.id === surprise.items[0]?.id) : undefined}
          merged={surprise.items.every((item) => merged.has(item.id))}
          place={big.indexOf(surprise)}
          of={big.length}
          onWalk={walk}
          onKnow={readOnly ? undefined : () => say('known', [surprise.id])}
          onBack={readOnly ? undefined : () => say('back', [surprise.id])}
          onAsk={readOnly ? undefined : onAsk}
          onOpenGoal={onOpenGoal}
        />
      ) : selected === 'small' ? (
        <SmallSurprises {...shared} surprises={small} onKnow={readOnly ? undefined : () => say('known', small.map((s) => s.id))} onOpenStep={onOpenStep} />
      ) : finishedGoal ? (
        <FinishedSteps goal={finishedGoal} merged={merged} now={now} onOpenStep={onOpenStep} onClose={close} />
      ) : null}
    </div>
  );
}

function selectedOf(chosen: string | null | undefined, big: readonly RoadSurprise[], small: readonly RoadSurprise[], roads: Roads): string | null {
  if (chosen === null) return null;
  if (chosen === 'small' && small.length) return chosen;
  if (chosen && (big.some((s) => s.id === chosen) || roads.goals.some((g) => `done:${g.id}` === chosen && g.finished.length))) return chosen;
  return big[0]?.id ?? null;
}

function Axis({ scale, small, on, onSmall }: { scale: ReturnType<typeof roadScale>; small: string; on: boolean; onSmall: () => void }): ReactNode {
  return (
    <div className="sticky top-0 z-10 -mx-1 h-8 bg-background px-1 text-xs text-muted-foreground">
      <div className="relative h-full">
        {small && <button type="button" aria-pressed={on} onClick={onSmall} className="absolute left-0 bottom-0.5 min-h-6 rounded-sm underline decoration-border-hover underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:text-foreground">{small}</button>}
        {scale.ticks.filter((tick) => !small || tick.x > scale.left + 60 || scale.left > 100).map((tick) => (
          <span key={tick.at} className="absolute bottom-1 -translate-x-1/2 whitespace-nowrap tabular-nums" style={{ left: tick.x }}>{tick.label}</span>
        ))}
        <span className="absolute bottom-1 -translate-x-1/2 font-medium text-state-ai" style={{ left: scale.right }}>Now</span>
      </div>
    </div>
  );
}

/** Goals nothing happened to since the person last knew the plan: one line, and their names when asked for. */
function QuietGoals({ goals, shown, onOpenGoal }: { goals: RoadsViewProps['goals']; shown: Roads['goals']; onOpenGoal: RoadsViewProps['onOpenGoal'] }) {
  const id = useId();
  const quiet = useMemo(() => { const on = new Set(shown.map((g) => g.id)); return goals.filter((g) => !on.has(g.id)); }, [goals, shown]);
  const [open, setOpen] = useState(shown.length === 0);
  if (!quiet.length) return null;
  const done = quiet.filter((g) => g.done).length;
  const waiting = quiet.length - done;
  const words = [waiting && `${plural(waiting, 'goal', 'goals')} not started or resting`, done && `${done} finished earlier`].filter(Boolean).join(', ');
  return (
    <div className="border-t border-border/60 pt-1">
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen((was) => !was)} className="flex min-h-7 items-center gap-1 rounded-sm text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
        <ChevronRight aria-hidden="true" className={cn('size-3.5 transition-transform motion-reduce:transition-none', open && 'rotate-90')} />{words}
      </button>
      <ul id={id} hidden={!open} className="grid gap-x-6 pl-4.5 @min-[40rem]/roads:grid-cols-2">
        {quiet.map((goal) => (
          <li key={goal.id} data-board-node="" data-id={`checkpoint:${goal.id}`} className="min-w-0">
            <button type="button" data-card-main="" title={goal.title} onClick={(event) => onOpenGoal(goal.id, event.currentTarget)} className={cn('min-h-7 max-w-full truncate rounded-sm text-left text-sm outline-none hover:text-primary focus-visible:ring-2 focus-visible:ring-ring', goal.done && 'text-muted-foreground')}>{shortTitle(goal.title)}{goal.done && <span className="sr-only">, finished</span>}</button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Legend({ roads, merged }: { roads: Roads; merged: ReadonlySet<string> }) {
  const steps = roads.goals.flatMap((g) => g.finished);
  const items: Array<[string, ReactNode]> = [];
  if (roads.surprises.length) items.push(['Left the plan you know', <><path d="M0 13H26" strokeWidth="2" strokeDasharray="4 3" className="stroke-border-hover" /><path d="M1 13C6 13 6 4 11 4H15C20 4 20 13 25 13" strokeWidth="3" className="fill-none stroke-state-ai" /></>]);
  if (steps.some((s) => s.origin !== 'asked')) items.push(['Finished step', <><path d="M0 8H26" strokeWidth="4" className="stroke-foreground" /><circle cx="13" cy="8" r="3.5" strokeWidth="2" className="fill-background stroke-foreground" /></>]);
  if (steps.some((s) => s.origin === 'asked')) items.push(['You asked for it', <><path d="M0 13H26M13 13V5" strokeWidth="3" className="stroke-foreground" /><circle cx="13" cy="4" r="3.5" className="fill-foreground" /></>]);
  if (steps.some((s) => merged.has(s.id))) items.push(['Merged', <rect y="5" width="26" height="6" rx="1" className="fill-border-hover" />]);
  if (steps.some((s) => s.notTried)) items.push(['Not tried for real', <rect x="1" y="4" width="24" height="8" rx="1" strokeWidth="1.5" strokeDasharray="4 3" className="fill-background stroke-state-needs" />]);
  if (!items.length) return null;
  return (
    <ul aria-label="What the marks mean" className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
      {items.map(([label, mark]) => <li key={label} className="flex items-center gap-2"><svg width="26" height="16" aria-hidden="true">{mark}</svg>{label}</li>)}
    </ul>
  );
}
