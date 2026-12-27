/**
 * The Board's first view of a plan with a history: a road for each goal, from the plan the person knew to now. A road is straight where
 * the work went as they knew it and bends where an agent left that plan, so what needs a look is what is bent, however much was finished.
 */

import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { ChevronRight, Hand, Pause, Play } from 'lucide-react';
import { Button, IconButton } from '../../../design/index.js';
import type { AskFirstKind, RoadHeld, RoadSurprise, RoadsView as Roads } from '../../../../../src/shared/roads.js';
import { cn } from '../../../lib/utils.js';
import { useAnswerHeld } from '../../plan/heldChange.js';
import { moveMs } from '../canvasView.js';
import { useLayoutElementSize } from '../useLayoutElementSize.js';
import { AskFirstPanel, type AskFirst } from './AskFirst.js';
import { goalArea, opens } from './goalArea.js';
import { HeldCard } from './HeldCard.js';
import { RoadLane, type OpenStep, type RoadRoom } from './RoadLane.js';
import { bigAt, passedAt, roadMoments } from './roadReplay.js';
import { roadScale, type RoadScale } from './roadScale.js';
import { bigOf, headline, momentText, plural, shortTitle, smallOf, storyLines, subline } from './roadWords.js';
import { FinishedSteps, SmallSurprises, SurpriseCard } from './SurprisePanel.js';
import { useAnswerRoads, useAskFirst } from './roadsRequests.js';
import { useReplay, type Replay } from './useReplay.js';

/** From here on the names stand left of the roads and what comes next stands right of them. */
const WIDE = 820;
const NAMES = 176;
const EDGE = { wide: 24, narrow: 16 };
/** The roads end at the next whole ten minutes, so a refresh that brought nothing draws nothing. */
const TEN_MINUTES = 600_000;
const NO_SURPRISES: readonly RoadSurprise[] = [];
const NONE_KNOWN: ReadonlySet<string> = new Set();

export interface RoadsViewProps {
  workspaceId: string;
  roads: Roads;
  /** Finished steps whose work is in the main branch; null while that is not known. */
  merged: ReadonlySet<string> | null;
  /** Every goal of the plan, for the ones with no road and for a goal a step went to. */
  goals: ReadonlyArray<{ id: string; title: string; done: boolean }>;
  /** Who said they work on the step an agent is on, and when: "Claude · 5 min ago". */
  workedOn?: string;
  readOnly: boolean;
  onOpenGoal: (goal: string, from: HTMLElement) => void;
  onOpenStep: OpenStep;
  /** Puts words in the chat box, for the person to finish and send. */
  onAsk?: (text: string) => void;
}

export const RoadsView = memo(function RoadsView({ workspaceId, roads, merged: inMain, goals, workedOn, readOnly, onOpenGoal, onOpenStep, onAsk }: RoadsViewProps) {
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const size = useLayoutElementSize(container);
  const wide = size.width >= WIDE;
  const width = Math.max(0, size.width - 2 * (wide ? EDGE.wide : EDGE.narrow));
  const answer = useAnswerRoads(workspaceId);
  const heldAnswer = useAnswerHeld(workspaceId);
  const askFirst = useAskFirst(workspaceId);
  const now = Date.parse(roads.to);
  const merged = inMain ?? NONE_KNOWN;

  const story = useMemo(() => [...roads.surprises, ...roads.known].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)), [roads.surprises, roads.known]);
  const until = Math.ceil(now / TEN_MINUTES) * TEN_MINUTES;
  const room = useMemo<RoadRoom>(() => ({ width, wide, names: wide ? NAMES : 0 }), [width, wide]);
  const scale = useMemo(() => {
    const left = wide ? NAMES : 4;
    const events = [...roads.goals.flatMap((g) => g.finished.map((s) => Date.parse(s.at))), ...story.map((s) => Date.parse(s.at))];
    return roadScale({ from: Date.parse(roads.from), to: until, events, left, right: Math.round(left + (width - left) * (wide ? 0.62 : 0.86)) });
  }, [roads.goals, story, roads.from, until, width, wide]);

  // Played, the roads also show the bends the person has straightened: that is how it went.
  const moments = useMemo(() => roadMoments(roads.goals, story, scale), [roads.goals, story, scale]);
  const timeText = useCallback((at: number) => momentText(new Date(at).toISOString(), until), [until]);
  const pane = useRef<HTMLDivElement>(null);
  const replay = useReplay(pane, moments, scale, timeText);
  const { passed, pause, moveTo } = replay;
  const played = passed !== null;
  const untilOf = useMemo(() => new Map(moments.slice(0, passed ?? 0).map((m) => [m.goal, m.x])), [moments, passed]);
  const settled = useMemo(() => (played ? new Set(roads.known.map((s) => s.id)) : null), [played, roads.known]);
  const seen = played ? story : roads.surprises;

  const big = useMemo(() => bigOf(seen), [seen]);
  const reach = passed ? moments[passed - 1]!.x : 0;
  const small = useMemo(() => smallOf(seen).filter((s) => !played || scale.x(Date.parse(s.at)) <= reach), [seen, played, scale, reach]);
  const byGoal = useMemo(() => {
    const map = new Map<string, { big: RoadSurprise[]; small: RoadSurprise[] }>();
    for (const s of seen) {
      const one = map.get(s.goal) ?? { big: [], small: [] };
      one[s.size].push(s);
      map.set(s.goal, one);
    }
    return map;
  }, [seen]);

  const titles = useMemo(() => new Map([...goals.map((g) => [g.id, g.title] as const), ...roads.goals.map((g) => [g.id, g.title] as const)]), [goals, roads.goals]);
  const goalTitle = useCallback((id: string) => titles.get(id) ?? '', [titles]);

  // Nothing chosen shows the question that waits longest, the first big surprise, or the one the line came to last; null is a panel the person closed. A choice made while
  // the roads are played holds until the line passes something else.
  const [choice, setChoice] = useState<{ what: string | null; when: number | null } | null>(null);
  const chosen = choice?.when === passed ? choice.what : undefined;
  const first = played ? moments.slice(0, passed).reverse().find(bigAt)?.surprise?.id : roads.held[0] ? `held:${roads.held[0].id}` : big[0]?.id;
  const selected = selectedOf(chosen, big, small, roads) ?? (chosen === null ? null : first ?? null);
  const surprise = big.find((s) => s.id === selected);
  /** The finished steps of the mark that was pressed. */
  const picked = useMemo(() => pickedOf(selected), [selected]);
  const held = roads.held.find((one) => `held:${one.id}` === selected);
  // A road shows one question: the one that is open, or the one that waits longest.
  const heldBy = useMemo(() => {
    const map = new Map<string, RoadHeld>();
    for (const one of roads.held) if (one === held || !map.has(one.goal ?? '')) map.set(one.goal ?? '', one);
    return map;
  }, [roads.held, held]);
  const finishedGoal = useMemo(() => {
    const goal = picked ? roads.goals.find((g) => g.finished.some((s) => picked.has(s.id))) : selected?.startsWith('done:') ? roads.goals.find((g) => `done:${g.id}` === selected) : undefined;
    return goal && { ...goal, finished: goal.finished.filter((s) => (!played || scale.x(Date.parse(s.at)) <= reach) && (!picked || picked.has(s.id))), count: goal.finished.length };
  }, [selected, picked, roads.goals, played, scale, reach]);

  const titleRef = useRef<HTMLHeadingElement>(null);
  const knowRef = useRef<HTMLButtonElement>(null);
  /** What was just answered, until the roads are drawn without it; or taken back, until they are drawn with it. */
  const answered = useRef<{ ids: string[]; back?: true } | null>(null);
  const { mutate, isPending, variables, error, reset } = answer;
  const { mutate: answerHeld, isPending: answering, error: heldError, reset: resetHeld } = heldAnswer;
  const leaving = useMemo(() => (isPending && variables ? new Set(variables.ids) : null), [isPending, variables]);
  const moment = useRef(passed);
  useLayoutEffect(() => { moment.current = passed; }, [passed]);
  const choose = useCallback((what: string | null) => setChoice({ what, when: moment.current }), []);
  /** The latest "Fine by me", until the person goes on to something else. */
  const [fine, setFine] = useState<{ ids: string[]; words: string } | null>(null);
  const select = useCallback((what: string | null) => { reset(); resetHeld(); pause(); setFine(null); choose(what); }, [reset, resetHeld, pause, choose]);
  const undo = () => {
    if (!fine || isPending) return;
    const { ids } = fine;
    const one = roads.known.find((s) => s.id === ids[0]);
    answered.current = { ids, back: true };
    mutate({ say: 'unknown', dbId: roads.dbId, ids }, {
      onSuccess: () => { choose(one?.size === 'small' ? 'small' : ids[0]!); setFine(null); },
      onError: () => setFine(null),
    });
  };
  const say = (kind: 'known' | 'back', ids: string[]) => {
    // While the roads are played the story stays where it is; otherwise the next one is shown.
    const next = played ? undefined : big.find((s) => !ids.includes(s.id));
    pause();
    setFine(null);
    answered.current = { ids };
    mutate({ say: kind, dbId: roads.dbId, ids }, {
      onSuccess: () => {
        if (!played) setChoice(next ? { what: next.id, when: null } : null);
        if (kind === 'known') setFine({ ids, words: ids.length === 1 ? 'Marked as fine.' : `${ids.length} marked as fine.` });
      },
    });
  };
  const sayHeld = (id: string, yes: boolean) => {
    setFine(null);
    answered.current = { ids: [id] };
    answerHeld({ dbId: roads.dbId, id, yes }, { onSuccess: () => setChoice(null) });
  };
  const setKinds = askFirst.mutate;
  const kinds = askFirst.isPending ? askFirst.variables.kinds : roads.askFirst.on;
  const ask = useMemo<AskFirst | undefined>(() => (readOnly ? undefined : {
    on: new Set(kinds), week: roads.askFirst.week,
    set: (kind: AskFirstKind, on: boolean) => setKinds({ dbId: roads.dbId, kinds: on ? [...kinds, kind] : kinds.filter((k) => k !== kind) }),
  }), [readOnly, kinds, roads.askFirst.week, roads.dbId, setKinds]);
  // The button that was pressed is gone, or was off meanwhile: the keyboard goes to the next answer, or to what is said now.
  useEffect(() => {
    const said = answered.current;
    if (!said || isPending || answering || (said.back && fine)) return;
    if (!error && !heldError && [...roads.surprises, ...roads.held].some((s) => said.ids.includes(s.id)) !== Boolean(said.back)) return;
    answered.current = null;
    if (document.activeElement === document.body) (knowRef.current ?? titleRef.current)?.focus({ preventScroll: true });
  }, [roads, isPending, error, answering, heldError, fine]);
  const close = () => {
    const from = selected ? container?.querySelector<HTMLElement>(`[data-surprise="${selected}"]`) : null;
    select(null);
    (from ?? titleRef.current)?.focus({ preventScroll: true });
  };
  const walk = (by: 1 | -1) => {
    const at = big.findIndex((s) => s.id === surprise?.id);
    const to = big[(at + by + big.length) % big.length]!.id;
    if (!played) { select(to); return; }
    const { x } = moments.find((m) => m.surprise?.id === to)!;
    moveTo(x);
    setChoice({ what: to, when: passedAt(moments, x) });
  };
  const walkHeld = (by: 1 | -1) => {
    const { length } = roads.held;
    select(`held:${roads.held[(roads.held.indexOf(held!) + by + length) % length]!.id}`);
  };
  // Wherever the keyboard is on the roads: the arrows go from one to the next, and Escape closes what is open.
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !selected) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); return; }
    const by = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
    if (!by || (event.target as HTMLElement).closest('input, textarea, [role=switch]')) return;
    if (held ? roads.held.length < 2 : !surprise || big.length < 2) return;
    event.preventDefault();
    (held ? walkHeld : walk)(by);
  };
  // Where an agent is at work: Now, on the time line, goes there.
  const work = useMemo(() => roads.goals.flatMap((g) => g.next.filter((n) => n.agents?.length).map((n) => ({ goal: g.id, title: n.title })))[0], [roads.goals]);
  const goToWork = () => {
    const lane = container?.querySelector<HTMLElement>(`[data-id="${CSS.escape(goalArea(work!.goal))}"]`);
    lane?.scrollIntoView({ block: 'center', behavior: moveMs(1) ? 'smooth' : 'auto' });
    (lane?.querySelector<HTMLElement>('[data-now]') ?? lane?.querySelector<HTMLElement>('[data-card-main]'))?.focus({ preventScroll: true });
  };
  const surprised = surprise && roads.goals.find((g) => g.id === surprise.goal);
  // In a low window the panel takes the room the bend or the mark stood in, so the roads move to it.
  const about = surprise || held || picked ? selected : undefined;
  useEffect(() => {
    if (about && width > 0) container?.querySelector<HTMLElement>(`[aria-pressed="true"][data-surprise]`)?.scrollIntoView({ block: 'nearest' });
  }, [about, container, width, size.height]);
  const [title, line] = played ? storyLines(moments, passed) : [headline(roads), subline(roads, now)];
  // An undo has no card of its own to say it on.
  const undoError = variables?.say === 'unknown' ? error : null;
  const shared = { now, goalTitle, onClose: close, busy: isPending, error: error instanceof Error && !undoError ? error.message : undefined, knowRef };

  return (
    <div ref={setContainer} data-testid="roads" onKeyDown={onKeyDown} className="@container/roads flex h-full min-h-0 flex-col">
      <header className="px-4 pt-2.5 pb-1 @min-[40rem]/roads:pb-0 @min-[51.25rem]/roads:px-6">
        <h2 ref={titleRef} tabIndex={-1} aria-live={replay.playing ? 'off' : 'polite'} className={cn('pr-32 text-base leading-6 font-semibold outline-none @min-[30rem]/roads:text-lg @min-[40rem]/roads:pr-56', played && 'truncate')}>{title}</h2>
        <div className="mt-0.5 flex items-start gap-1.5">
          {moments.length > 0 && <IconButton label={replay.playing ? 'Pause' : 'Replay'} size="xs" icon={replay.playing ? <Pause /> : <Play />} onClick={replay.toggle} className="-ml-1" />}
          {/* The words change while the roads are played, and their height does not. */}
          <p className={cn('min-h-11 min-w-0 py-0.5 pr-28 text-sm leading-5 text-muted-foreground @min-[30rem]/roads:min-h-6 @min-[40rem]/roads:pr-0', played && 'line-clamp-2 @min-[30rem]/roads:line-clamp-1')}>{fine && !played ? <>{fine.words} <Button variant="link" size="xs" onClick={undo} className="-my-1 h-6 px-1 text-sm">Undo</Button></> : line}</p>
        </div>
        {(heldError ?? undoError) && <p role="alert" className="pb-1 text-sm text-destructive-foreground">{(heldError ?? undoError)!.message}</p>}
      </header>
      {width > 0 && (
        <div ref={pane} data-replay={played || undefined} style={{ '--now': scale.right } as CSSProperties} className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-4 pb-4 @min-[51.25rem]/roads:px-6">
          {roads.goals.length > 0 && <Axis scale={scale} replay={replay} work={work && { label: `Now: ${shortTitle(work.title)}${workedOn ? `, ${workedOn}` : ''}`, onGo: goToWork }} small={!small.length ? '' : big.length ? plural(small.length, 'small one', 'small ones') : small.length > 1 ? 'See them' : 'See it'} on={selected === 'small'} onSmall={() => select(selected === 'small' ? null : 'small')} />}
          <ul aria-label="The goals and how they went">
            {roads.goals.map((goal) => {
              const own = byGoal.get(goal.id);
              const mine = selected !== null && (selected === 'small' ? Boolean(own?.small.length) : selected === `done:${goal.id}` || (picked !== null && goal.finished.some((s) => picked.has(s.id))) || (held !== undefined && (held.goal ?? '') === goal.id) || Boolean(own?.big.some((s) => s.id === selected)));
              return (
                <RoadLane
                  key={goal.id}
                  goal={goal}
                  big={own?.big ?? NO_SURPRISES}
                  small={own?.small ?? NO_SURPRISES}
                  held={heldBy.get(goal.id)}
                  scale={scale}
                  room={room}
                  merged={merged}
                  selected={mine ? selected : null}
                  leaving={own ? leaving : null}
                  until={played ? untilOf.get(goal.id) ?? 0 : null}
                  settled={own ? settled : null}
                  onSelect={select}
                  onOpenGoal={onOpenGoal}
                  onOpenStep={onOpenStep}
                />
              );
            })}
          </ul>
          <QuietGoals goals={goals} shown={roads.goals} onOpenGoal={onOpenGoal} />
          <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-muted-foreground">
            {roads.goals.length > 0 && <Legend roads={roads} merged={merged} />}
            {ask && (
              <button type="button" data-surprise="ask" aria-pressed={selected === 'ask'} onClick={() => select(selected === 'ask' ? null : 'ask')} className="flex min-h-6 items-center gap-1.5 rounded-sm underline decoration-border-hover underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:text-foreground">
                <Hand aria-hidden="true" className="size-3.5" />{ask.on.size ? `Agents ask you first about ${plural(ask.on.size, 'kind', 'kinds')} of change` : 'Let agents ask you first'}
              </button>
            )}
          </div>
        </div>
      )}
      {held ? (
        <HeldCard held={held} place={roads.held.indexOf(held)} of={roads.held.length} onWalk={walkHeld} now={now} goalTitle={goalTitle} onAnswer={readOnly ? undefined : (yes) => sayHeld(held.id, yes)} onAsk={readOnly ? undefined : onAsk} onOpenGoal={onOpenGoal} onClose={close} busy={answering} yesRef={knowRef} />
      ) : selected === 'ask' && ask ? (
        <AskFirstPanel ask={ask} error={askFirst.error?.message} onClose={close} />
      ) : surprise ? (
        <SurpriseCard
          {...shared}
          surprise={surprise}
          step={surprise.kind === 'chose' ? roads.goals.find((g) => g.id === surprise.goal)?.finished.find((s) => s.id === surprise.items[0]?.id) : undefined}
          merged={inMain ? surprise.items.every((item) => inMain.has(item.id)) : undefined}
          place={big.indexOf(surprise)}
          of={big.length}
          onWalk={walk}
          answered={settled?.has(surprise.id)}
          onKnow={readOnly || settled?.has(surprise.id) ? undefined : () => say('known', [surprise.id])}
          onBack={readOnly || settled?.has(surprise.id) ? undefined : () => say('back', [surprise.id])}
          onAsk={readOnly ? undefined : onAsk}
          askFirst={ask}
          onOpenStep={onOpenStep}
          onOpenGoal={!surprised || opens(surprised) ? onOpenGoal : undefined}
        />
      ) : selected === 'small' ? (
        <SmallSurprises {...shared} surprises={small} askFirst={ask} onKnow={readOnly ? undefined : () => say('known', small.map((s) => s.id))} onOpenStep={onOpenStep} />
      ) : finishedGoal ? (
        <FinishedSteps goal={finishedGoal} merged={merged} now={now} onOpenStep={onOpenStep} onClose={close} all={picked && !played ? { count: finishedGoal.count, onShow: () => select(`done:${finishedGoal.id}`) } : undefined} />
      ) : null}
    </div>
  );
});

const pickedOf = (what: string | null) => (what?.startsWith('steps:') ? new Set(what.slice(6).split(',')) : null);

/** What the person chose, while it is still there to look at. */
function selectedOf(chosen: string | null | undefined, big: readonly RoadSurprise[], small: readonly RoadSurprise[], roads: Roads): string | null {
  if (!chosen) return null;
  const picked = pickedOf(chosen);
  if (picked) return roads.goals.some((g) => g.finished.some((s) => picked.has(s.id))) ? chosen : null;
  const there = chosen === 'small' ? small.length > 0 : chosen === 'ask' || roads.held.some((h) => `held:${h.id}` === chosen) || big.some((s) => s.id === chosen) || roads.goals.some((g) => `done:${g.id}` === chosen && g.finished.length);
  return there ? chosen : null;
}

/** Half the handle's width. The slider reaches this much further on both sides, so the handle's middle is the time it stands at. */
const HANDLE = 8;

/** The days, and the handle that takes the roads back in time. */
function Axis({ scale, replay, work, small, on, onSmall }: { scale: RoadScale; replay: Replay; work?: { label: string; onGo: () => void }; small: string; on: boolean; onSmall: () => void }): ReactNode {
  const { passed, walk, moveTo } = replay;
  const onKeyDown = (event: KeyboardEvent) => {
    const by = event.key === 'ArrowLeft' || event.key === 'ArrowDown' || event.key === 'PageUp' ? -1 : event.key === 'ArrowRight' || event.key === 'ArrowUp' || event.key === 'PageDown' ? 1 : 0;
    if (!by || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    walk(by, event.key.startsWith('Page'));
  };
  return (
    <div className="sticky top-0 z-10 -mx-1 h-11 bg-background px-1 text-xs text-muted-foreground">
      <div className="relative h-full">
        {small && <button type="button" aria-pressed={on} onClick={onSmall} className="absolute left-0 bottom-0.5 min-h-6 rounded-sm underline decoration-border-hover underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:text-foreground">{small}</button>}
        {scale.ticks.filter((tick) => !small || tick.x > scale.left + 34 + small.length * 6.5 || scale.left > 100).map((tick) => (
          <span key={tick.at} className="road-moves road-day absolute bottom-1 -translate-x-1/2 whitespace-nowrap tabular-nums" style={{ left: tick.x, '--x': tick.x } as CSSProperties}>{tick.label}</span>
        ))}
        {passed === null
          ? work
            ? <button type="button" title={work.label} aria-label={work.label} onClick={work.onGo} className="absolute bottom-0 min-h-6 -translate-x-1/2 rounded-sm px-1 font-medium text-state-ai underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring" style={{ left: scale.right }}>Now</button>
            : <span className="absolute bottom-1 -translate-x-1/2 font-medium text-state-ai" style={{ left: scale.right }}>Now</span>
          : <button type="button" onClick={() => moveTo(scale.right)} className="absolute bottom-0 min-h-6 -translate-x-1/2 rounded-sm px-1 underline decoration-border-hover underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring" style={{ left: scale.right }}>Now</button>}
        <span aria-hidden="true" hidden={passed === null} className="road-moves road-time pointer-events-none absolute bottom-1 left-0 w-32 text-center"><span className="road-time-words font-medium whitespace-nowrap text-state-ai tabular-nums" /></span>
        <input
          type="range"
          aria-label="Go back in time"
          title="Drag to go back in time"
          min={scale.left}
          max={scale.right}
          step="any"
          defaultValue={scale.right}
          onInput={(event) => moveTo(event.currentTarget.valueAsNumber)}
          onKeyDown={onKeyDown}
          className="road-handle absolute -top-0.5 h-6"
          style={{ left: scale.left - HANDLE, width: scale.right - scale.left + 2 * HANDLE }}
        />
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
    <ul aria-label="What the marks mean" className="flex flex-wrap gap-x-5 gap-y-1">
      {items.map(([label, mark]) => <li key={label} className="flex items-center gap-2"><svg width="26" height="16" aria-hidden="true">{mark}</svg>{label}</li>)}
    </ul>
  );
}
