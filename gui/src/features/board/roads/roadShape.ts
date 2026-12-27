/**
 * One goal's road as shapes: where it bends, where its marks stand, and what lies under it. Pure numbers and path strings, so how a road
 * looks is tested without drawing it, and any number of happenings ends up readable: what would overlap becomes one mark that says how many.
 */

import type { RoadGoal, RoadSurprise } from '../../../../../src/shared/roads.js';
import type { RoadScale } from './roadScale.js';

/** Half of a bend's foot, half of its top, and how far it leaves the plan. */
export const BEND = { half: 30, flat: 12, height: 26 };
const BUMP = { half: 9, height: 9 };
const BEND_APART = 72;
const BUMP_APART = 20;
const DOT_APART = 11;

export interface Bend { x: number; ids: string[]; surprises: RoadSurprise[] }
export interface RoadDot { x: number; n: number; kind: 'plan' | 'asked' | 'added'; /** The steps it stands for. */ ids: string[] }
/** Where finished steps are pressed: `high` for the flags of what the person asked for, which stand above the road. */
export interface DotArea { left: number; width: number; high: boolean; ids: string[] }
export interface RoadGround { x: number; width: number; kind: 'merged' | 'untried' }
export interface RoadShape {
  /** Where the solid road begins; null when nothing is finished on it yet. */
  start: number | null;
  end: number;
  /** The goal is reached: the road stops there. */
  ended: boolean;
  bends: Bend[];
  bumps: Bend[];
  /** The straight pieces between the bends. */
  straights: Array<[from: number, to: number]>;
  dots: RoadDot[];
  ground: RoadGround[];
}

export interface RoadShapeInput {
  goal: RoadGoal;
  /** Not answered yet, for this goal. */
  surprises: readonly RoadSurprise[];
  scale: RoadScale;
  /** Finished steps whose work is in the main branch. */
  merged: ReadonlySet<string>;
}

const ms = (iso: string) => Date.parse(iso);
/** Keeps a mark of this half width on the road between its ends. */
const within = (x: number, half: number, { left, right }: RoadScale) => Math.min(Math.max(x, left + half + 4), right - half - 6);
/** Where a big surprise of this time is told in full: the far foot of its bend. */
export const bendEnd = (at: number, scale: RoadScale) => within(scale.x(at), BEND.half, scale) + BEND.half;

function cluster(items: ReadonlyArray<{ x: number; surprise: RoadSurprise }>, apart: number): Bend[] {
  const out: Array<Bend & { last: number }> = [];
  for (const { x, surprise } of [...items].sort((a, b) => a.x - b.x)) {
    const near = out[out.length - 1];
    if (near && x - near.last < apart) { near.ids.push(surprise.id); near.surprises.push(surprise); }
    else out.push({ x, last: x, ids: [surprise.id], surprises: [surprise] });
  }
  return out.map(({ x, ids, surprises }) => ({ x, ids, surprises }));
}

export function roadShape({ goal, surprises, scale, merged }: RoadShapeInput): RoadShape {
  const { left, right } = scale;
  const at = (iso: string) => scale.x(ms(iso));

  const bends = cluster(surprises.filter((s) => s.size === 'big').map((surprise) => ({ x: within(at(surprise.at), BEND.half, scale), surprise })), BEND_APART);
  /** A small mark never stands on a bend: it goes to the foot it is nearest to. */
  const beside = (x: number, room: number) => {
    const over = bends.find((b) => Math.abs(b.x - x) < BEND.half + room);
    if (!over) return x;
    const before = over.x - BEND.half - room;
    return before > left + 2 && x <= over.x ? before : Math.min(over.x + BEND.half + room, right - 4);
  };
  const bumps = cluster(surprises.filter((s) => s.size === 'small').map((surprise) => ({ x: beside(within(at(surprise.at), BUMP.half, scale), BUMP.half + 2), surprise })), BUMP_APART);

  const dots: RoadDot[] = [];
  for (const step of goal.finished) {
    const x = beside(Math.min(at(step.at), right - 6), 5);
    const near = [...dots].reverse().find((d) => d.kind === step.origin);
    if (near && x - near.x < DOT_APART) { near.n += 1; near.ids.push(step.id); }
    else dots.push({ x, n: 1, kind: step.origin, ids: [step.id] });
  }

  const ground: RoadGround[] = [];
  for (const step of goal.finished) {
    const kind = step.notTried ? 'untried' as const : merged.has(step.id) ? 'merged' as const : null;
    if (!kind) continue;
    const half = kind === 'untried' ? 14 : 8;
    const from = Math.max(left, at(step.at) - half);
    const to = Math.min(right, at(step.at) + half);
    const near = ground[ground.length - 1];
    if (near && near.kind === kind && from - (near.x + near.width) < 3) near.width = Math.max(near.width, to - near.x);
    else ground.push({ x: from, width: to - from, kind });
  }

  const first = goal.finished[0];
  const last = goal.finished[goal.finished.length - 1];
  const begun = goal.finishedBefore > 0 || Boolean(first) || bends.length > 0 || bumps.length > 0;
  const start = !begun ? null : goal.finishedBefore > 0 ? left : Math.min(...[first && at(first.at) - 14, ...bends.map((b) => b.x - BEND.half - 14), ...bumps.map((b) => b.x - BUMP.half - 14)].filter((x): x is number => x !== undefined).map((x) => Math.max(left, x)));
  const ended = goal.done || Boolean(goal.gone);
  const end = ended ? Math.min(right, Math.max(last ? at(last.at) + 10 : left + 10, ...bends.map((b) => b.x + BEND.half + 8), ...bumps.map((b) => b.x + BUMP.half + 8))) : right;

  const straights: Array<[number, number]> = [];
  if (start !== null) {
    let from = start;
    for (const piece of [...bends.map((b) => [b.x, BEND.half] as const), ...bumps.map((b) => [b.x, BUMP.half] as const)].sort((a, b) => a[0] - b[0])) {
      if (piece[0] - piece[1] > from) straights.push([from, piece[0] - piece[1]]);
      from = Math.max(from, piece[0] + piece[1]);
    }
    if (end > from) straights.push([from, end]);
  }
  return { start, end, ended, bends, bumps, straights, dots, ground };
}

/** Marks that lie nearly on each other are pressed as one; neighbours share the room between them, so none lies over another. */
export function dotAreas(dots: readonly RoadDot[]): DotArea[] {
  return [false, true].flatMap((high) => {
    const spots: Array<{ x: number; ids: string[] }> = [];
    for (const dot of dots.filter((d) => (d.kind === 'asked') === high).sort((a, b) => a.x - b.x)) {
      const near = spots[spots.length - 1];
      if (near && dot.x - near.x < DOT_APART) near.ids.push(...dot.ids);
      else spots.push({ x: dot.x, ids: [...dot.ids] });
    }
    const half = (a?: { x: number }, b?: { x: number }) => (a && b ? Math.min(12, (b.x - a.x) / 2) : 12);
    return spots.map((spot, i) => {
      const before = half(spots[i - 1], spot);
      return { left: spot.x - before, width: before + half(spot, spots[i + 1]), high, ids: spot.ids };
    });
  });
}

/** A bend around `x`, drawn from a base line at 0 upwards. Flattened with a transform it is the straight road again. */
export function bendPath(x: number, small = false): string {
  const { half, height } = small ? BUMP : BEND;
  const flat = small ? 0 : BEND.flat;
  const ease = half * 0.35;
  const n = (v: number) => Math.round(v * 10) / 10;
  return `M${n(x - half)} 0C${n(x - half + ease)} 0 ${n(x - flat - ease)} ${-height} ${n(x - flat)} ${-height}H${n(x + flat)}C${n(x + flat + ease)} ${-height} ${n(x + half - ease)} 0 ${n(x + half)} 0`;
}

export interface LabelPlace { left: number; width: number; right: boolean }

const WORDS = { most: 300, readable: 150, short: 110, gap: 10 };

/** Where each bend's words stand: from its foot to the next bend. The last one reads back from its other foot when "now" is too near. */
export function labelPlaces(bends: readonly Bend[], left: number, right: number): LabelPlace[] {
  const foot = (bend: Bend) => bend.x - BEND.half;
  const places = bends.map((bend, i): LabelPlace => ({
    left: foot(bend), width: Math.min(WORDS.most, (bends[i + 1] ? foot(bends[i + 1]!) - WORDS.gap : right - 4) - foot(bend)), right: false,
  }));
  const last = places[places.length - 1];
  if (!last || last.width >= WORDS.readable) return places;
  const before = places[places.length - 2];
  const beforeWidth = before ? Math.min(before.width, WORDS.short) : 0;
  const edge = bends[bends.length - 1]!.x + BEND.half;
  const width = Math.min(WORDS.most, edge - (before ? before.left + beforeWidth + WORDS.gap : left));
  if (width <= last.width) return places;
  if (before) before.width = beforeWidth;
  places[places.length - 1] = { left: edge - width, width, right: true };
  return places;
}
