/**
 * Every date, time, age and duration a person reads comes from here, so they follow one setting and one wording.
 * `time.test.ts` refuses a screen that formats its own.
 */
import { createStore, useStore } from './smallStore.js';

export const CLOCKS = ['auto', '24', '12'] as const;
export const DATES = ['auto', 'iso', 'dmy', 'mdy'] as const;
export interface TimeFormat { clock: typeof CLOCKS[number]; date: typeof DATES[number] }
/** What a time is given as: milliseconds, text such as an ISO time, or a Date. */
export type When = number | string | Date;

export const TIME_FORMAT_KEY = 'ctxspace_time_format_v1';
const AUTO: TimeFormat = { clock: 'auto', date: 'auto' };

function readFormat(text: string | null): TimeFormat {
  try {
    const saved = JSON.parse(text ?? '{}') as Partial<TimeFormat> | null;
    return { clock: CLOCKS.find((clock) => clock === saved?.clock) ?? 'auto', date: DATES.find((date) => date === saved?.date) ?? 'auto' };
  } catch {
    return AUTO;
  }
}
function savedFormat(): TimeFormat {
  try { return readFormat(localStorage.getItem(TIME_FORMAT_KEY)); } catch { return AUTO; }
}

const store = createStore<TimeFormat>(savedFormat());
// Another window of the app changed it.
if (typeof window !== 'undefined') window.addEventListener?.('storage', (event) => {
  if (event.key === TIME_FORMAT_KEY) store.patch(readFormat(event.newValue));
});

export function setTimeFormat(change: Partial<TimeFormat>): void {
  store.patch(change);
  try { localStorage.setItem(TIME_FORMAT_KEY, JSON.stringify(store.get())); } catch { /* It still holds until the app closes. */ }
}
/** Draws again when the person picks another format. For what stays on screen beside the settings. */
export const useTimeFormat = () => useStore(store);

const formatters = new Map<string, Intl.DateTimeFormat>();
function format(at: Date, locale: string | undefined, options: Intl.DateTimeFormatOptions): string {
  const key = `${locale}${JSON.stringify(options)}`;
  let formatter = formatters.get(key);
  if (!formatter) formatters.set(key, formatter = new Intl.DateTimeFormat(locale, options));
  return formatter.format(at);
}
function read(at: When | undefined): Date | undefined {
  const date = at === undefined ? undefined : new Date(at);
  return date && Number.isFinite(date.getTime()) ? date : undefined;
}

/** "14:32", or "2:32 PM". */
export function clockText(at: When, { seconds = false } = {}, { clock } = store.get()): string {
  const date = read(at);
  if (!date) return '';
  const parts: Intl.DateTimeFormatOptions = { minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}) };
  if (clock === '24') return format(date, 'en-GB', { ...parts, hour: '2-digit', hourCycle: 'h23' });
  if (clock === '12') return format(date, 'en-US', { ...parts, hour: 'numeric', hourCycle: 'h12' });
  return format(date, undefined, { timeStyle: seconds ? 'medium' : 'short' });
}

export interface DayParts {
  year?: boolean;
  weekday?: 'short' | 'long';
  /** The day in UTC, for a date that has no time of its own. */
  utc?: boolean;
}

/** "30 Dec" or "Dec 30"; with the year also "2026-12-30". The app is in English, so a chosen format has English months. */
export function dayText(at: When, { year = false, weekday, utc = false }: DayParts = {}, { date: order } = store.get()): string {
  const date = read(at);
  if (!date) return '';
  const zone: Intl.DateTimeFormatOptions = utc ? { timeZone: 'UTC' } : {};
  const locale = order === 'auto' ? undefined : order === 'mdy' ? 'en-US' : 'en-GB';
  if (order === 'iso' && year) {
    const day = format(date, 'sv-SE', { year: 'numeric', month: '2-digit', day: '2-digit', ...zone });
    return weekday ? `${format(date, locale, { weekday, ...zone })} ${day}` : day;
  }
  return format(date, locale, { month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}), ...(weekday ? { weekday } : {}), ...zone });
}

/** "Wed". */
export const weekdayText = (at: When, { date: order } = store.get()): string => {
  const date = read(at);
  return date ? format(date, order === 'auto' ? undefined : 'en-GB', { weekday: 'short' }) : '';
};

/** "30 Dec, 14:32"; with the year "2026-12-30 14:32" or "Dec 30, 2026, 2:32 PM". */
export function dateTimeText(at: When, parts: DayParts & { seconds?: boolean } = {}, chosen = store.get()): string {
  if (!read(at)) return '';
  const { seconds, ...day } = parts;
  return `${dayText(at, day, chosen)}${chosen.date === 'iso' && day.year ? ' ' : ', '}${clockText(at, { seconds }, chosen)}`;
}

/** The whole date and time, for a tooltip or a record: "2026-12-30 14:32". */
export const fullTimeText = (at: When, chosen = store.get()): string => dateTimeText(at, { year: true }, chosen);

/** Its day is this many days before the day of `now`, by the calendar: 0 today, 1 yesterday. */
export function daysBefore(at: When, now: When): number {
  const day = (time: When) => new Date(time).setHours(0, 0, 0, 0);
  // Rounded, since a day on which the clocks change has 23 or 25 hours.
  return Math.round((day(now) - day(at)) / 86_400_000);
}

/** "just now", "2 min ago", "3 h ago", "yesterday", "4 days ago", then the date. Empty when the time is unknown, never an invented date. */
export function agoText(at: When | undefined, now: When = Date.now(), chosen = store.get()): string {
  const then = read(at)?.getTime();
  // The epoch stands in for a time that was never recorded; showing it would say "Jan 1".
  if (then === undefined || then <= 0) return '';
  const passed = new Date(now).getTime() - then;
  if (passed < 60_000) return 'just now';
  const minutes = Math.round(passed / 60_000);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return days === 1 ? 'yesterday' : `${days} days ago`;
  const sameYear = new Date(then).getFullYear() === new Date(now).getFullYear();
  return dayText(then, { year: !sameYear }, chosen);
}

const STEPS = [[60, 'min', 'minute'], [24, 'h', 'hour'], [7, 'd', 'day'], [Infinity, 'w', 'week']] as const;

/** An age where there is little room, for the end of a row ("5 min", "3 h", "2 d"), and in full for its tooltip ("3 hours ago"). */
export function shortAge(since: number, now: number): { short: string; long: string } {
  let count = Math.floor(Math.max(0, now - since) / 60_000);
  if (count < 1) return { short: 'now', long: 'just now' };
  for (const [size, short, long] of STEPS) {
    if (count < size) return { short: `${count} ${short}`, long: `${count} ${long}${count === 1 ? '' : 's'} ago` };
    count = Math.floor(count / size);
  }
  return { short: '', long: '' };
}

/** "12s", "1m 05s": how long something ran. */
export function formatElapsed(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${String(seconds % 60).padStart(2, '0')}s`;
}

/** "38m", "1h 12m", "2d 17h": how long until then, rounded up to the minute, so it never promises a reset too early. */
export function formatIn(at: number, now = Date.now()): string {
  const minutes = Math.max(1, Math.ceil((at - now) / 60_000));
  if (minutes > 1440) {
    const allHours = Math.ceil(minutes / 60);
    const [days, hours] = [Math.floor(allHours / 24), allHours % 24];
    return hours ? `${days}d ${hours}h` : `${days}d`;
  }
  const [hours, rest] = [Math.floor(minutes / 60), minutes % 60];
  if (hours) return rest ? `${hours}h ${rest}m` : `${hours}h`;
  return `${rest}m`;
}
