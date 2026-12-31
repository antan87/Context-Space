import { describe, expect, it } from 'vitest';
import type { Widget, WidgetDrawing } from '../../../../src/shared/dashboard.js';
import { dayOf, inPeriod, inWords, pointAt, shortLabel, withPast } from './boardData.js';

const line: WidgetDrawing = { kind: 'line', label: 'day', value: 'n' };
const days = (count: number) => Array.from({ length: count }, (_, i) => ({ day: new Date(Date.UTC(2026, 11, 1 + i)).toISOString().slice(0, 10), n: i }));

describe('what a dashboard shows of an answer', () => {
  it('gives a single number its saved days, ending in the number just read', () => {
    const now = new Date(2026, 11, 10, 12).getTime(), today = dayOf(now);
    const readings = [{ day: '2026-11-01', value: 1 }, { day: '2026-12-08', value: 4 }, { day: '2026-12-09', value: 5 }, { day: today, value: 6 }];
    const number: WidgetDrawing = { kind: 'number', value: 'open', unit: 'ms' };
    expect(withPast(number, [{ open: 7 }], readings, 168, now)).toEqual({
      draw: { kind: 'line', label: 'day', value: 'value', unit: 'ms', good: undefined }, rows: [{ day: '2026-12-08', value: 4 }, { day: '2026-12-09', value: 5 }, { day: today, value: 7 }],
    });
    expect(withPast(number, [{ open: 7 }], [], 168, now).draw).toBe(number);
  });
  it('keeps the chosen period of a line, and at least a week of days', () => {
    expect(inPeriod(line, days(28), 168)).toHaveLength(7);
    expect(inPeriod(line, days(28), 24)).toHaveLength(7);
    expect(inPeriod(line, days(28), 672)).toHaveLength(28);
    const hours = Array.from({ length: 48 }, (_, i) => ({ day: new Date(Date.UTC(2026, 11, 1, i)).toISOString(), n: i }));
    expect(inPeriod(line, hours, 24)).toHaveLength(24);
    const named = [{ day: 'a', n: 1 }, { day: 'b', n: 2 }, { day: 'c', n: 3 }];
    expect(inPeriod(line, named, 24)).toBe(named);
  });
  it('finds the same moment in another line, and none outside it', () => {
    const times = days(5).map((row) => Date.parse(row.day));
    expect(pointAt(times, Date.UTC(2026, 11, 3, 10))).toBe(2);
    expect(pointAt(times, Date.UTC(2026, 11, 9))).toBe(-1);
    expect(pointAt([null, null], 5)).toBe(-1);
  });
  it('does not move a day to the day before in another time zone', () => {
    expect(shortLabel('2026-12-03')).toContain('3');
    expect(shortLabel('2026-12-03T00:00:00Z')).toBe(shortLabel('2026-12-03'));
    expect(shortLabel('v2.75')).toBe('v2.75');
  });
  it('puts the newest rows of a long line in the chat, and says what it left out', () => {
    const widget = { title: 'Visits', about: 'Per day.' } as Widget;
    const words = inWords(widget, 'GitHub', line, days(70), null);
    expect(words).toContain('Visits (GitHub)\nPer day.');
    expect(words).toContain(': 69');
    expect(words).not.toContain('2026-12-01: 0');
    expect(words).toContain('10 more rows are left out.');
  });
});
