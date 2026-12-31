import { clockText, dayText, type TimeFormat } from '../../../lib/time.js';
/**
 * Time to place on the roads. The days are in order and none is left out, but a day gets width by how much happened in it: a busy
 * evening has room for its marks, and a quiet weekend does not push them off the screen. Within a day time runs evenly.
 */

export interface RoadTick { x: number; at: number; label: string }
export interface RoadScale {
  /** Left edge (the plan the person knew) and right edge (now), in pixels. */
  left: number;
  right: number;
  x: (ms: number) => number;
  at: (x: number) => number;
  ticks: RoadTick[];
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Room for "24 Dec" or "14:00" and some air. */
const LABEL_WIDTH = 58;
/** A part of the time with nothing in it is still seen to pass. */
const QUIET = 0.35;

const dayLabel = (at: Date, chosen?: TimeFormat) => dayText(at, {}, chosen);
type Unit = { ms: number; floor: (at: Date) => void; next: (at: Date) => void; label: (at: Date, chosen?: TimeFormat) => string };
const hours = (n: number): Unit => ({
  ms: n * HOUR,
  floor: (at) => at.setHours(at.getHours() - (at.getHours() % n), 0, 0, 0),
  next: (at) => at.setHours(at.getHours() + n),
  // Midnight says which day begins, so hours over several days stay in their day.
  label: (at, chosen) => (at.getHours() ? clockText(at, {}, chosen) : dayLabel(at, chosen)),
});
const days = (n: number): Unit => ({
  ms: n * DAY,
  floor: (at) => at.setHours(0, 0, 0, 0),
  // By the calendar and not by 24 hours, so the days of a clock change stay whole.
  next: (at) => at.setDate(at.getDate() + n),
  label: dayLabel,
});
const UNITS = [hours(1), hours(3), hours(6), days(1), days(2), days(7)];

export function roadScale({ from, to, events, left, right, timeFormat }: { from: number; to: number; events: readonly number[]; left: number; right: number; timeFormat?: TimeFormat }): RoadScale {
  const end = Math.max(to, from + 60_000);
  const unit = UNITS.find((u) => (end - from) / u.ms <= 12) ?? UNITS[UNITS.length - 1]!;
  const knots = [from];
  const cursor = new Date(from);
  unit.floor(cursor);
  for (unit.next(cursor); cursor.getTime() < end; unit.next(cursor)) if (cursor.getTime() > from) knots.push(cursor.getTime());
  knots.push(end);

  const count = new Array<number>(knots.length - 1).fill(0);
  for (const at of events) if (at >= from && at <= end) count[segmentOf(knots, at)]! += 1;
  const weights = count.map((n, i) => Math.max(QUIET, (knots[i + 1]! - knots[i]!) / unit.ms) * (n ? 1 : QUIET) + Math.sqrt(n) * 0.8);
  const total = weights.reduce((sum, w) => sum + w, 0);
  const places = [left];
  for (const w of weights) places.push(places[places.length - 1]! + (w / total) * (right - left));

  const between = (value: number, keys: number[], values: number[]) => {
    if (value <= keys[0]!) return values[0]!;
    if (value >= keys[keys.length - 1]!) return values[values.length - 1]!;
    const i = segmentOf(keys, value);
    return values[i]! + ((value - keys[i]!) / (keys[i + 1]! - keys[i]!)) * (values[i + 1]! - values[i]!);
  };

  const ticks: RoadTick[] = [];
  const marks = knots.slice(1, -1).map((at, i) => ({ at: new Date(at), x: places[i + 1]! })).filter(({ x }) => right - x >= LABEL_WIDTH * 0.75);
  // The days first, then the hours that fit between them.
  for (const { at, x } of [...marks.filter((m) => !m.at.getHours()), ...marks.filter((m) => m.at.getHours())]) {
    if (ticks.every((tick) => Math.abs(tick.x - x) >= LABEL_WIDTH)) ticks.push({ x, at: at.getTime(), label: unit.label(at, timeFormat) });
  }
  ticks.sort((a, b) => a.x - b.x);
  return { left, right, x: (ms) => between(ms, knots, places), at: (x) => between(x, places, knots), ticks };
}

/** The part of `keys` a value is in: the last key at or before it. */
function segmentOf(keys: readonly number[], value: number): number {
  let low = 0;
  let high = keys.length - 2;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (keys[mid]! <= value) low = mid;
    else high = mid - 1;
  }
  return low;
}
