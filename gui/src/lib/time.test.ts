import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { agoText, clockText, dateTimeText, dayText, daysBefore, formatElapsed, formatIn, fullTimeText, setTimeFormat, shortAge, weekdayText } from './time.js';

const at = new Date(2026, 11, 30, 14, 32, 5);
const plain = (text: string) => text.replace(/\s/g, ' ');
afterEach(() => setTimeFormat({ clock: 'auto', date: 'auto' }));

describe('the chosen format', () => {
  it('writes the Swedish way', () => {
    setTimeFormat({ clock: '24', date: 'iso' });
    expect(clockText(at)).toBe('14:32');
    expect(clockText(at, { seconds: true })).toBe('14:32:05');
    expect(clockText(new Date(2026, 0, 1, 0, 5))).toBe('00:05');
    expect(fullTimeText(at)).toBe('2026-12-30 14:32');
    expect(dateTimeText(at)).toBe('30 Dec, 14:32');
    expect(dateTimeText(at, { year: true, weekday: 'long' })).toBe('Wednesday 2026-12-30 14:32');
  });
  it('writes the British and the American way', () => {
    setTimeFormat({ clock: '24', date: 'dmy' });
    expect(fullTimeText(at)).toBe('30 Dec 2026, 14:32');
    setTimeFormat({ clock: '12', date: 'mdy' });
    expect(plain(fullTimeText(at))).toBe('Dec 30, 2026, 2:32 PM');
    expect(plain(clockText(new Date(2026, 0, 1, 0, 5)))).toBe('12:05 AM');
    expect(dayText(at)).toBe('Dec 30');
    expect(weekdayText(at)).toBe('Wed');
  });
  it('follows the computer until the person chooses', () => {
    expect(clockText(at)).toBe(at.toLocaleTimeString(undefined, { timeStyle: 'short' }));
    expect(dayText(at)).toBe(at.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }));
  });
  it('keeps the day of a date without a time, and says nothing for a time it cannot read', () => {
    setTimeFormat({ date: 'iso' });
    expect(dayText('2026-12-30', { year: true, utc: true })).toBe('2026-12-30');
    expect([clockText('?'), dayText('?'), dateTimeText('?'), weekdayText('?'), agoText('?'), agoText(undefined), agoText(0)]).toEqual(['', '', '', '', '', '', '']);
  });
});

it('says ages one way', () => {
  setTimeFormat({ date: 'dmy' });
  const ago = (minutes: number) => agoText(at.getTime() - minutes * 60_000, at);
  expect([0.5, 1.5, 59, 180, 26 * 60, 4 * 1440, 20 * 1440].map(ago)).toEqual(['just now', '2 min ago', '59 min ago', '3 h ago', 'yesterday', '4 days ago', '10 Dec']);
  expect(agoText(new Date(2025, 11, 30, 14, 32).getTime(), at)).toBe('30 Dec 2025');
  setTimeFormat({ date: 'iso' });
  expect(agoText(new Date(2025, 11, 30, 14, 32).getTime(), at)).toBe('2025-12-30');
  expect(shortAge(at.getTime() - 3 * 3_600_000, at.getTime())).toEqual({ short: '3 h', long: '3 hours ago' });
});

it('counts days by the calendar, and durations', () => {
  expect(daysBefore(new Date(2026, 11, 29, 23, 59), new Date(2026, 11, 30, 0, 1))).toBe(1);
  expect(daysBefore(at, at)).toBe(0);
  expect([formatElapsed(12), formatElapsed(65)]).toEqual(['12s', '1m 05s']);
  expect([formatIn(38 * 60_000, 0), formatIn(72 * 60_000, 0)]).toEqual(['38m', '1h 12m']);
});

it('is the only place that formats a date or a time', () => {
  const src = fileURLToPath(new URL('..', import.meta.url));
  const own = /toLocale(?:Time|Date)String\(|Intl\.(?:DateTime|RelativeTime)Format\((?!\)\.resolvedOptions\()|new Date\([^)]*\)\.toLocaleString\(|\.toLocaleString\([^)]*(?:dateStyle|timeStyle|hour|minute|month|weekday|year)|\b(?:date|when|started|latest|ended|created|updated|at)\.toLocaleString\(|\} (?:min|h|days?|d) ago/;
  const found = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file) && !/lib[\\/]time\.ts$/.test(file))
    .filter((file) => own.test(readFileSync(`${src}/${file}`, 'utf8')));
  expect(found, 'Use clockText, dayText, dateTimeText, fullTimeText or agoText of lib/time.ts').toEqual([]);
});
