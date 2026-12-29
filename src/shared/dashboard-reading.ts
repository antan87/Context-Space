/**
 * @module shared/dashboard-reading
 * What a widget says: its values, and one plain sentence about them. Simple arithmetic that the screens, the agents' tools and the
 * daily readings share. It never says why something changed.
 */
import { compileFormula, fieldExpression } from './dashboard-formula.js';
import type { Cell, DayReading, WidgetDrawing, WidgetRow } from './dashboard.js';

/** Keep missing or undefined points as gaps so that the chart retains the original labels and order. */
export function chartValues(draw: WidgetDrawing, rows: WidgetRow[]): { values?: (number | null)[]; reason?: string; error?: string } {
  if (draw.kind === 'table' || draw.kind === 'code') return { values: [] };
  try {
    const evaluate = compileFormula(draw.formula?.trim() || fieldExpression(draw.value ?? ''));
    let reason = '';
    const values = rows.map((row) => {
      try {
        return evaluate(row);
      } catch (error) {
        reason = (error as Error).message;
        return null;
      }
    });
    if (reason && values.every((value) => value === null)) return { error: reason };
    return { values, reason };
  } catch (error) {
    return { error: (error as Error).message };
  }
}

const TIME = /^\d{4}-\d\d-\d\d(T|$)/;
const isTime = (value: Cell | undefined): value is string => typeof value === 'string' && TIME.test(value) && !Number.isNaN(Date.parse(value));

/** Many vendors answer with the newest first. A line runs from old to new, and its last point is the current value. */
export function inTimeOrder(draw: WidgetDrawing, rows: WidgetRow[]): WidgetRow[] {
  const { kind, label } = draw;
  if ((kind !== 'line' && kind !== 'number') || !label || rows.length < 2 || !rows.every((row) => isTime(row[label]))) return rows;
  return [...rows].sort((a, b) => Date.parse(a[label] as string) - Date.parse(b[label] as string));
}

/** Whether the time range the person picks changes what the query asks for. Without these words the source decides it itself. */
export const followsRange = (query: string): boolean => /\$(since|until)(_ms)?\b/.test(query);

export interface Finding {
  text: string;
  /** The latest value is far outside the earlier ones. */
  unusual?: boolean;
  /** `unusual`, and in the direction that is bad for this widget. */
  bad?: boolean;
  /** What most earlier values lie between. */
  usual?: [number, number];
  /** The latest value is of a day that is not over yet. */
  soFar?: boolean;
}

const DAY = 86_400_000;
const average = (list: number[]) => list.reduce((sum, value) => sum + value, 0) / list.length;
const total = (list: number[]) => list.reduce((sum, value) => sum + value, 0);
const number = new Intl.NumberFormat('en', { maximumSignificantDigits: 4 });
const millions = new Intl.NumberFormat('en', { notation: 'compact', maximumSignificantDigits: 4 });
/** From a million on in short, such as 44.82M: written out it does not fit, and its last digits were rounded away anyway. */
export const sayNumber = (value: number, unit = ''): string => (Math.abs(value) >= 1e6 ? millions : number).format(value) + (unit && (/^[%°]/.test(unit) ? unit : ` ${unit}`));

/** A day that is not over yet is left out of comparisons: its number is still growing. */
function wholeDays(labels: string[], values: number[], now: number): number[] | null {
  if (labels.length < 2 || !labels.every((label) => isTime(label))) return null;
  const at = labels.map((label) => Date.parse(label));
  if (at.some((time, i) => i > 0 && Math.abs(time - at[i - 1]! - DAY) > DAY / 12)) return null;
  return now - at.at(-1)! < DAY ? values.slice(0, -1) : values;
}

/** One sentence about a list of names with numbers. */
function aboutRanking(draw: WidgetDrawing, labels: string[], values: number[]): Finding {
  const top = values.indexOf(Math.max(...values)), all = total(values);
  if (values.length < 2 || values.some((value) => value < 0) || all === 0) return { text: '' };
  // Shares of a percentage or a computed value mean nothing.
  if (draw.formula || draw.unit === '%') return { text: `Highest: ${labels[top]}` };
  return { text: `${labels[top]} is ${Math.round((values[top]! / all) * 100)}% of what is shown` };
}

export function finding(draw: WidgetDrawing, rows: WidgetRow[], now = Date.now()): Finding {
  if (draw.kind === 'table') return { text: '' };
  if (draw.kind === 'code') return { text: '' };
  const { label, unit = '' } = draw;
  const points = (chartValues(draw, rows).values ?? []).map((value, i) => ({ value, label: String((label && rows[i]?.[label]) ?? i + 1) }))
    .filter((point): point is { value: number; label: string } => point.value !== null);
  const values = points.map((point) => point.value), labels = points.map((point) => point.label);
  if (!values.length) return { text: '' };
  if (draw.kind === 'bars' && !labels.every((name) => isTime(name))) return aboutRanking(draw, labels, values);
  if (values.length < 3) return { text: draw.kind === 'number' && values.length === 1 ? '' : 'Too early to see a pattern' };

  const last = values.at(-1)!, before = values.slice(0, -1);
  const days = wholeDays(labels, values, now);
  const unfinished = days !== null && days.length < values.length;
  const result: Finding = unfinished ? { text: '', soFar: true } : { text: '' };
  if (before.length >= 8) {
    const sorted = [...before].sort((a, b) => a - b), at = (share: number) => sorted[Math.round(share * (sorted.length - 1))]!;
    result.usual = [at(0.1), at(0.9)];
    const middle = average(before), spread = Math.sqrt(average(before.map((value) => (value - middle) ** 2)));
    const high = last > middle;
    const extreme = spread > 0 ? Math.abs(last - middle) > 2.5 * spread : last !== middle;
    if (extreme && !(unfinished && !high)) {
      const normally = sorted[0] === sorted.at(-1) ? sayNumber(sorted[0]!, unit) : `${sayNumber(sorted[0]!)} to ${sayNumber(sorted.at(-1)!, unit)}`;
      return { ...result, unusual: true, bad: draw.good !== undefined && (draw.good === 'low') === high, text: `Unusual. Normally ${normally}` };
    }
  }
  if (days && days.length >= 14) {
    const now7 = days.slice(-7), then7 = days.slice(-14, -7);
    const difference = total(now7) - total(then7), base = total(then7);
    if ([...now7, ...then7].some((value) => value < 0) || unit.startsWith('°')) {
      const step = average(now7) - average(then7);
      return { ...result, text: Number(step.toPrecision(2)) === 0 ? 'The same as the week before' : `${sayNumber(Math.abs(Number(step.toPrecision(2))), unit)} ${step > 0 ? 'higher' : 'lower'} than the week before` };
    }
    // A percentage of a small count sounds like more than it is.
    if (!unit && base < 50 && days.every(Number.isInteger)) return { ...result, text: difference ? `${Math.abs(difference)} ${difference > 0 ? 'more' : 'fewer'} than the week before` : 'The same as the week before' };
    const change = Math.round((difference / base) * 100);
    return { ...result, text: !Number.isFinite(change) || Math.abs(change) < 5 ? 'About the same as the week before' : `${change > 0 ? 'Up' : 'Down'} ${Math.abs(change)}% on the week before` };
  }
  const low = Math.min(...values), high = Math.max(...values);
  return { ...result, text: low === high ? 'No change in this period' : `Between ${sayNumber(low)} and ${sayNumber(high, unit)} in this period` };
}

/** A single number has no past of its own. The saved daily readings give it one, from the last change of its calculation on. */
export function pastOf(readings: DayReading[]): WidgetRow[] {
  const start = readings.map((reading) => reading.changed === true).lastIndexOf(true);
  return readings.slice(Math.max(0, start)).map(({ day, value }) => ({ day, value }));
}
