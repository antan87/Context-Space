/**
 * One goal's road. It gets only what is its own (its goal, its surprises, the shared time scale), so when one goal changes, one lane is
 * drawn again and the others are left alone.
 */

import { memo, useMemo, type CSSProperties } from 'react';
import type { RoadGoal, RoadHeld, RoadNext, RoadSurprise } from '../../../../../src/shared/roads.js';
import { cn } from '../../../lib/utils.js';
import { AgentSign } from '../../chat/AgentSign.js';
import { heldQuestion } from '../../plan/heldChange.js';
import { whoName } from '../../plan/planView.js';
import { goalArea, opens } from './goalArea.js';
import type { RoadScale } from './roadScale.js';
import { BEND, bendEnd, bendPath, dotAreas, labelPlaces, roadShape, type Bend, type RoadDot } from './roadShape.js';
import { bendLabel, bendNote, fullTitle, goalStatus, goalWho, plural, shortTitle } from './roadWords.js';

/** The measures every lane shares. `wide` has the names on the left and what comes next on the right; otherwise both go above and below. */
export interface RoadRoom { width: number; wide: boolean; names: number }
export type OpenStep = (goal: string, step: string, from: HTMLElement) => void;

export interface RoadLaneProps {
  goal: RoadGoal;
  big: readonly RoadSurprise[];
  small: readonly RoadSurprise[];
  /** The question about this goal that waits longest. */
  held?: RoadHeld;
  scale: RoadScale;
  room: RoadRoom;
  merged: ReadonlySet<string>;
  /** What the panel shows, when it is about this goal. */
  selected: string | null;
  /** Being answered: these bends straighten. */
  leaving: ReadonlySet<string> | null;
  /** While the roads are played: how far this goal's story has come. Null shows the road as it is now. */
  until: number | null;
  /** While the roads are played, the ones answered earlier are drawn too. */
  settled: ReadonlySet<string> | null;
  /** Null closes what the panel shows. */
  onSelect: (what: string | null) => void;
  onOpenGoal: (goal: string, from: HTMLElement) => void;
  onOpenStep: OpenStep;
}

const NONE: readonly RoadSurprise[] = [];
const GLYPH: Record<RoadSurprise['kind'], string> = {
  dropped: 'M-4 0H4',
  added: 'M-4 0H4M0-4V4',
  moved: 'M-5 0H5M1.5-3.5L5 0L1.5 3.5',
  rewritten: 'M-4.5-2.5H4.5M-4.5 2.5H1',
  chose: 'M0 5V1M0 1L-4-4M0 1L4-4',
};

/** An answered one keeps its shape in the story and gives up the colour that asks for a look. */
const TONE = {
  open: { line: 'stroke-state-ai', on: 'fill-state-ai', word: 'fill-state-ai' },
  settled: { line: 'stroke-muted-foreground', on: 'fill-muted-foreground', word: 'fill-muted-foreground' },
};

function BendMark({ x, surprises, selected, tone }: { x: number; surprises: readonly RoadSurprise[]; selected: boolean; tone: (typeof TONE)['open'] }) {
  const n = surprises.length;
  return (
    <g transform={`translate(${x} ${-BEND.height})`} className="road-mark">
      <circle r="11" strokeWidth="2.5" className={cn(tone.line, selected ? tone.on : 'fill-background')} />
      {n > 1
        ? <text y="4.5" textAnchor="middle" className={cn('text-xs font-semibold', selected ? 'fill-background' : tone.word)}>{n}</text>
        : <path d={GLYPH[surprises[0]!.kind]} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={cn('fill-none', selected ? 'stroke-background' : tone.line)} />}
    </g>
  );
}

/** The dropped steps of a bend stand on the plan's own line. */
const droppedAt = (bend: Bend) => bend.surprises.filter((s) => s.kind === 'dropped').slice(0, 1).flatMap((s) => {
  const n = Math.min(s.items.length, 3);
  return Array.from({ length: n }, (_, i) => bend.x + (i - (n - 1) / 2) * 15);
});

function Dot({ dot }: { dot: RoadDot }) {
  // More steps in one place make a bigger mark, up to a size that still reads as one place on the road.
  const r = Math.min(3.5 + (dot.n - 1) * 0.6, 6.5);
  return dot.kind === 'asked'
    ? <><path d={`M${dot.x} 0v-11`} strokeWidth="2" className="stroke-foreground" /><circle cx={dot.x} cy={-11 - r / 2} r={r} className="fill-foreground" /></>
    : <circle cx={dot.x} r={r} strokeWidth="2" className="fill-background stroke-foreground" />;
}

/** A mark with only what the story has told. */
function soFar(bend: Bend, told: (s: RoadSurprise) => boolean): Bend {
  const surprises = bend.surprises.filter(told);
  return { x: bend.x, surprises, ids: surprises.map((s) => s.id) };
}

/**
 * What stands ahead, in order, and how many steps are left beyond that. A question stands for the step it is about, and behind the step
 * an agent is on, because that goes on meanwhile.
 */
function aheadOf(goal: RoadGoal, held: RoadHeld | undefined): { next: Array<RoadNext | RoadHeld>; loose: number } {
  if (!held) return goal;
  const [first, ...rest] = goal.next.filter((n) => n.agents || !held.asks.some((ask) => ask.id === n.id));
  return { next: !first ? [held] : first.agents ? [first, held] : [held, first], loose: goal.loose + rest.length };
}

/** Loose steps have no order, so they are not on the line. */
const LOOSE = [[0, -8], [13, 2], [26, -11], [7, 10], [21, 12], [34, 1]] as const;

export const RoadLane = memo(function RoadLane({ goal, big = NONE, small = NONE, held, scale, room, merged, selected, leaving, until, settled, onSelect, onOpenGoal, onOpenStep }: RoadLaneProps) {
  const surprises = useMemo(() => [...big, ...small], [big, small]);
  const shape = useMemo(() => roadShape({ goal, surprises, scale, merged }), [goal, surprises, scale, merged]);
  const areas = useMemo(() => dotAreas(shape.dots), [shape.dots]);
  const places = useMemo(() => labelPlaces(shape.bends, scale.left, scale.right), [shape.bends, scale]);
  const told = until === null ? shape.bends : shape.bends.map((bend) => soFar(bend, (s) => bendEnd(Date.parse(s.at), scale) <= until));
  const toldBumps = until === null ? shape.bumps : shape.bumps.map((bump) => soFar(bump, (s) => scale.x(Date.parse(s.at)) <= until));
  const past = until === null ? goal.finished : goal.finished.filter((s) => scale.x(Date.parse(s.at)) <= until);
  const finished = past.length;
  const { wide, width, names } = room;
  const now = scale.right;
  const bent = shape.bends.length > 0;
  const head = wide ? 0 : 28;
  const base = head + (bent ? 76 : wide ? 50 : 22);
  const { next: ahead, loose } = aheadOf(goal, held);
  const next = wide ? ahead : [];
  const later = !wide ? goal.next[0] : undefined;
  const below = later !== undefined || (!wide && held !== undefined);
  const height = base + (below ? (bent ? 58 : 44) : wide ? 34 : bent ? 38 : 24);
  const beyond = width - now;
  const slot = (i: number) => Math.round(now + beyond * (i ? 0.52 : 0.1));
  const agents = [...new Set(goal.next.flatMap((n) => n.agents ?? []))];
  const gone = (bend: Bend) => leaving !== null && bend.ids.every((id) => leaving.has(id));
  const who = goalWho(goal);
  const surprising = told.reduce((n, bend) => n + bend.ids.length, 0);
  const status = goalStatus(goal, surprising, finished);
  const planEnd = !wide || shape.ended ? shape.ended ? shape.end : now : next.length ? (loose ? now + beyond * 0.88 : slot(next.length - 1) + 40) : now;

  return (
    <li data-board-node="" data-id={goalArea(goal.id)} data-testid="road-lane" className="relative border-t border-border/60 first:border-t-0" style={{ height }}>
      <div className={cn('absolute flex min-w-0', wide ? 'left-0 flex-col items-start' : 'inset-x-0 top-1 items-baseline gap-2')} style={wide ? { top: base - 38, width: names - 16 } : undefined}>
        {!opens(goal)
          ? <span className={cn('text-sm font-semibold text-muted-foreground', goal.gone && 'line-through', wide ? 'line-clamp-2' : 'truncate')}>{shortTitle(goal.title) || 'A goal'}</span>
          : <button
              type="button"
              data-card-main=""
              title={goal.title}
              onClick={(event) => onOpenGoal(goal.id, event.currentTarget)}
              className={cn('min-h-6 rounded-sm text-left text-sm leading-5 font-semibold text-foreground outline-none hover:text-primary focus-visible:ring-2 focus-visible:ring-ring', wide ? 'line-clamp-2' : 'min-w-0 truncate')}
            >{shortTitle(goal.title)}</button>}
        <span className={cn('flex shrink-0 items-center gap-x-3 text-xs text-muted-foreground', !wide && 'ml-auto')}>
          {status && <span className={cn(surprising > 0 && 'font-medium text-state-ai')}>{status}</span>}
          {finished > 0 && (
            <button
              type="button"
              aria-pressed={selected === `done:${goal.id}`}
              onClick={() => onSelect(selected === `done:${goal.id}` ? null : `done:${goal.id}`)}
              className="-mx-1 min-h-6 rounded-sm px-1 underline decoration-border-hover underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:text-foreground"
            >{finished} finished</button>
          )}
          {who && until === null && <span className="sr-only">{who}</span>}
        </span>
      </div>

      <svg width={width} height={height} aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-visible">
        <path d={wide ? `M${now} 0V${height}` : `M${now} ${head + 2}V${base + 14}`} strokeWidth="1.5" className="road-moves road-now stroke-state-ai" />
        <g transform={`translate(0 ${base})`}>
          <path d={`M${scale.left} 0H${planEnd}`} strokeWidth="2" strokeDasharray="6 5" className="stroke-border-hover" />
          {/* While the roads are played, the plan still shows the steps the line has not come to. */}
          {until !== null && [...shape.dots.filter((dot) => dot.kind === 'plan').map((dot) => dot.x), ...shape.bends.flatMap(droppedAt)].map((x, i) => <circle key={i} cx={x} r="4" strokeWidth="1.5" className="fill-background stroke-border-hover" />)}
          <g className="road-ahead">
            {next.map((n, i) => ('asks' in n
              ? <path key={n.id} d={`M${slot(i) + 3} -10V10M${slot(i) + 11} -10V10`} strokeWidth="4" className="stroke-state-needs" />
              : n.agents ? null : n.yours
              ? <rect key={n.id} x={slot(i)} y="-7" width="14" height="14" rx="3" strokeWidth="2.5" className="fill-background stroke-state-needs" />
              : <circle key={n.id} cx={slot(i) + 7} r="6.5" strokeWidth="2" className="fill-background stroke-muted-foreground" />))}
            {wide && loose > 0 && LOOSE.slice(0, loose).map(([x, y]) => <circle key={x} cx={now + beyond * 0.9 + x} cy={y} r="3.5" strokeWidth="1.5" className="fill-background stroke-border-hover" />)}
          </g>
        </g>
      </svg>
      {/* What has happened is a picture of its own, so that playing the roads only uncovers it. */}
      <svg width={width} height={height} aria-hidden="true" className="road-moves road-past pointer-events-none absolute inset-0 overflow-visible">
        <g transform={`translate(0 ${base})`}>
          {shape.ground.map((g) => (g.kind === 'merged'
            ? <rect key={`${g.x}m`} x={g.x} y="7" width={g.width} height="6" rx="1" className="fill-border-hover" />
            : <rect key={`${g.x}u`} x={g.x + 0.75} y="7" width={Math.max(1, g.width - 1.5)} height="7" rx="1" strokeWidth="1.5" strokeDasharray="4 3" className="fill-background stroke-state-needs" />))}
          {shape.bends.flatMap((bend) => (gone(bend) ? [] : droppedAt(bend).map((x) => (
            <g key={x}><circle cx={x} r="4.5" strokeWidth="1.5" className="fill-background stroke-muted-foreground" /><path d={`m${x - 5} -5 10 10m0-10-10 10`} strokeWidth="1.5" className="stroke-muted-foreground" /></g>
          ))))}
          <path d={shape.straights.map(([from, to]) => `M${from} 0H${to}`).join('')} strokeWidth="4" className="stroke-foreground" />
          {[...shape.bends, ...shape.bumps].map((bend, i) => {
            const bump = i >= shape.bends.length;
            const tone = settled !== null && bend.ids.every((id) => settled.has(id)) ? TONE.settled : TONE.open;
            return (
              <g key={bend.ids[0]} className="road-bend" data-flat={gone(bend) || undefined}>
                <path d={bendPath(bend.x, bump)} vectorEffect="non-scaling-stroke" strokeWidth={bump ? 3 : 4} className={cn('fill-none', tone.line)} />
                {!bump && <BendMark x={bend.x} surprises={told[i]!.surprises.length ? told[i]!.surprises : bend.surprises.slice(0, 1)} selected={selected !== null && bend.ids.includes(selected)} tone={tone} />}
              </g>
            );
          })}
          {shape.dots.map((dot) => <Dot key={`${dot.kind}${dot.x}`} dot={dot} />)}
          {shape.ended && shape.start !== null && <path d={`M${shape.end} -7V7`} strokeWidth="4" className="stroke-foreground" />}
        </g>
      </svg>

      {told.map((bend, i) => {
        if (!bend.surprises.length) return null;
        const place = places[i]!;
        const label = bendLabel(bend.surprises);
        const on = selected !== null && bend.ids.includes(selected);
        const note = bendNote(bend.surprises);
        const step = bend.surprises.length === 1 && bend.surprises[0]!.kind === 'chose' ? goal.finished.find((f) => f.id === bend.surprises[0]!.items[0]?.id) : undefined;
        return (
          <div key={bend.ids[0]} className={cn('transition-opacity duration-200 motion-reduce:transition-none', gone(bend) && 'opacity-0')}>
            <button
              type="button"
              data-surprise={bend.ids[0]}
              aria-pressed={on}
              title={label}
              onClick={() => onSelect(!on ? bend.ids[0]! : bend.ids[bend.ids.indexOf(selected!) + 1] ?? null)}
              className={cn('group absolute flex scroll-mt-8 scroll-mb-6 items-start outline-none', place.right && 'justify-end text-right')}
              style={{ left: place.left, width: place.width, top: base - 70, height: 70 }}
            >
              <span className={cn('line-clamp-2 rounded-sm text-xs leading-4 font-semibold decoration-2 underline-offset-2 group-hover:underline group-focus-visible:ring-2 group-focus-visible:ring-ring', on && 'underline')}>{label}</span>
            </button>
            {(note || step?.notTried) && (
              <span className={cn('pointer-events-none absolute truncate text-xs leading-4 text-muted-foreground', place.right && 'text-right')} style={{ left: place.left, width: place.width, top: base + 16 }}>
                {note}{step?.notTried && <span className="text-state-needs">{note ? ', ' : ''}not tried for real</span>}
              </span>
            )}
          </div>
        );
      })}
      {areas.map((area) => {
        const steps = past.filter((s) => area.ids.includes(s.id));
        if (!steps.length) return null;
        const what = `steps:${steps.map((s) => s.id).join()}`;
        const names = steps.map((s) => shortTitle(s.title));
        const on = selected === what;
        return (
          <button
            key={`${area.high}${area.ids[0]}`}
            type="button"
            data-surprise={what}
            aria-pressed={on}
            aria-label={`${steps.length === 1 ? 'Finished' : `${steps.length} steps finished`}: ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}`}
            title={[...names.slice(0, 6), ...(names.length > 6 ? [`and ${names.length - 6} more`] : [])].join('\n')}
            onClick={() => onSelect(on ? null : what)}
            className="absolute h-6 scroll-mt-12 scroll-mb-6 rounded-md outline-none hover:bg-foreground/15 focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-state-ai/30"
            style={{ left: area.left, width: area.width, top: base - (area.high ? 25 : 12) }}
          />
        );
      })}
      {toldBumps.map((bump) => bump.surprises.length > 0 && (
        <button
          key={bump.ids[0]}
          type="button"
          data-surprise={bump.ids[0]}
          aria-pressed={selected === 'small'}
          aria-label={`${bendLabel(bump.surprises)}, small`}
          title={bump.surprises.flatMap((s) => s.items.map((item) => shortTitle(item.title))).slice(0, 6).join('\n')}
          onClick={() => onSelect(selected === 'small' ? null : 'small')}
          className={cn('absolute size-6 rounded-sm outline-none hover:bg-state-ai/10 focus-visible:ring-2 focus-visible:ring-ring', leaving !== null && bump.ids.every((id) => leaving.has(id)) && 'opacity-0')}
          style={{ left: bump.x - 12, top: base - 24 }}
        />
      ))}

      <div className="road-ahead contents">
        {wide && next.map((n, i) => {
          const place = { left: 'agents' in n && n.agents ? now + 12 : slot(i), width: Math.max(96, beyond * (i ? 0.36 : 0.4)), top: base - 46, height: 34 };
          return 'asks' in n
            ? <Ahead key={n.id} title={heldQuestion(n, shortTitle)} held={n.id} on={selected === `held:${n.id}`} yours style={place} onOpen={() => onSelect(selected === `held:${n.id}` ? null : `held:${n.id}`)} />
            : <Ahead key={n.id} title={`${n.yours ? 'Your turn: ' : ''}${shortTitle(n.title)}`} full={fullTitle(n.title)} yours={n.yours} now={Boolean(n.agents)} style={place} onOpen={(from) => onOpenStep(goal.id, n.id, from)} />;
        })}
        {agents.length > 0 && (
          <span className="absolute flex h-6 -translate-y-1/2 items-center gap-1 rounded-md border border-border bg-card px-1 text-xs font-medium" style={wide ? { left: now, top: base } : { right: 0, top: base }}>
            {agents.map((agent) => <AgentSign key={agent} agent={agent} />)}
            {agents.length === 1 ? whoName(agents[0]) : plural(agents.length, 'agent', 'agents')}
          </span>
        )}
        {wide && loose > 0 && (opens(goal)
          ? <button type="button" aria-label={`${loose} more in ${shortTitle(goal.title)}`} onClick={(event) => onOpenGoal(goal.id, event.currentTarget)} className="absolute right-0 flex items-end justify-end rounded-sm text-xs whitespace-nowrap text-muted-foreground outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring" style={{ top: base - 16, height: 50, width: Math.round(beyond * 0.1) + 8 }}>{loose} more</button>
          : <span className="absolute right-0 text-xs whitespace-nowrap text-muted-foreground" style={{ top: base + 16 }}>{loose} more</span>)}
        {!wide && held ? (
          <button type="button" data-surprise={`held:${held.id}`} aria-pressed={selected === `held:${held.id}`} onClick={() => onSelect(selected === `held:${held.id}` ? null : `held:${held.id}`)} className="absolute left-0 min-h-6 max-w-full truncate rounded-sm text-left text-xs font-medium text-state-needs outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring aria-pressed:underline" style={{ top: base + (bent ? 32 : 16) }}>
            Your turn: {heldQuestion(held, shortTitle)}
          </button>
        ) : later && (
          <button type="button" data-now={later.agents ? '' : undefined} title={fullTitle(later.title)} onClick={(event) => onOpenStep(goal.id, later.id, event.currentTarget)} className={cn('absolute left-0 min-h-6 max-w-full truncate rounded-sm text-left text-xs outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring', later.yours ? 'text-state-needs' : 'text-muted-foreground')} style={{ top: base + (bent ? 32 : 16) }}>
            {later.yours ? 'Your turn: ' : later.agents ? 'Now: ' : 'Next: '}{shortTitle(later.title)}
          </button>
        )}
      </div>
    </li>
  );
});

/** What stands at the road ahead: the next step, or a question to answer. */
function Ahead({ title, full = title, yours, now, held, on, style, onOpen }: { title: string; full?: string; yours?: boolean; now?: boolean; held?: string; on?: boolean; style: CSSProperties; onOpen: (from: HTMLElement) => void }) {
  return (
    <button
      type="button"
      title={full}
      data-now={now ? '' : undefined}
      data-surprise={held && `held:${held}`}
      aria-pressed={on}
      onClick={(event) => onOpen(event.currentTarget)}
      className={cn('absolute flex items-end rounded-sm text-left text-xs leading-4 outline-none focus-visible:ring-2 focus-visible:ring-ring', yours ? 'font-medium text-state-needs' : 'text-muted-foreground', held ? 'decoration-2 underline-offset-2 hover:underline aria-pressed:underline' : 'hover:text-foreground')}
      style={style}
    >
      <span className="line-clamp-2">{title}</span>
    </button>
  );
}
