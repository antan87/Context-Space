/** What the Dashboards page asks the server, and how a widget's answer becomes what it shows. No screen code here. */
import { createContext } from 'react';
import { chartValues, finding, pastOf, sayNumber } from '../../../../src/shared/dashboard-reading.js';
import type {
  Board, BoardExample, BoardExport, BoardFilePreview, BoardItem, BoardView, Connection, ConnectionInput, DashboardRange, DayReading, FoundSource, QueryPreview, Vendor, Widget, WidgetContent, WidgetDrawing,
  WidgetResult, WidgetRow, WidgetSize, WidgetView,
} from '../../../../src/shared/dashboard.js';
import { apiFetch } from '../../lib/api/client.js';

const send = <T>(path: string, value: unknown, method = 'POST') => apiFetch<T>(path, { method, body: JSON.stringify(value) });
export const boardPath = (id: string) => '/api/dashboards/' + encodeURIComponent(id);
const widgetPath = (board: string, id: string) => boardPath(board) + '/widgets/' + encodeURIComponent(id);

export type Connected = { connection: Connection | null; test: QueryPreview; /** Widgets that came along, as the card said. */ added?: Widget[] };

export const boardApi = {
  examples: () => apiFetch<{ examples: BoardExample[] }>('/api/dashboards/examples'),
  startExample: (id: string, connections: string[]) => send<Board>('/api/dashboards/examples/' + encodeURIComponent(id) + '/start', { connections }),
  readFile: (file: unknown) => send<BoardFilePreview>('/api/dashboards/import/preview', file),
  import: (file: unknown) => send<Board>('/api/dashboards/import', file),
  export: (id: string) => apiFetch<BoardExport>(boardPath(id) + '/export'),
  list: () => apiFetch<{ boards: Board[]; broken: { file: string; message: string }[] }>('/api/dashboards'),
  view: (id: string) => apiFetch<BoardView>(boardPath(id)),
  found: () => apiFetch<{ found: FoundSource[] }>('/api/dashboards/found'),
  sources: async () => {
    const [{ vendors }, { connections }] = await Promise.all([
      apiFetch<{ vendors: Vendor[] }>('/api/dashboard/vendors'), apiFetch<{ connections: Connection[] }>('/api/dashboard/connections'),
    ]);
    return { vendors, connections };
  },
  create: (name: string) => send<Board>('/api/dashboards', { name }),
  change: (id: string, change: { name?: string; layout?: BoardItem[] }) => send<BoardView>(boardPath(id), change, 'PUT'),
  remove: (id: string) => apiFetch(boardPath(id), { method: 'DELETE' }),
  connect: (input: ConnectionInput) => send<Connected>('/api/dashboard/connections', input),
  disconnect: (id: string) => apiFetch('/api/dashboard/connections/' + encodeURIComponent(id), { method: 'DELETE' }),
  agents: (board: string, connection: string, on: boolean) => send<BoardView>(boardPath(board) + '/agents', { connection, on }, 'PUT'),
  answer: (request: string, connection: Omit<ConnectionInput, 'id' | 'vendor'>, agentsMayRead: boolean) =>
    send<Connected>('/api/dashboards/requests/' + encodeURIComponent(request), { connection, agentsMayRead }),
  decline: (request: string) => apiFetch('/api/dashboards/requests/' + encodeURIComponent(request), { method: 'DELETE' }),
  starters: (board: string, connection: string, only?: string[]) => send<{ widgets: Widget[] }>(boardPath(board) + '/starters', { connection, only }),
  preview: (board: string, connection: string, widget: WidgetContent, range: DashboardRange) => send<QueryPreview>(boardPath(board) + '/preview', { connection, widget, range }),
  /** Saves what the person made. With `allowWith` they also agree to its query, because they wrote it or saw it just now. */
  save: async (board: string, content: WidgetContent, id?: string, allowWith?: string | null) => {
    const saved = await send<WidgetView>(id ? widgetPath(board, id) : boardPath(board) + '/widgets', content, id ? 'PUT' : 'POST');
    if (allowWith && !(saved.allowed && saved.connection === allowWith)) await boardApi.allow(board, saved, allowWith);
    return saved;
  },
  allow: (board: string, view: WidgetView, connection: string) => send(widgetPath(board, view.widget.id) + '/allow', { digest: view.digest, connection }),
  removeWidget: (board: string, id: string) => apiFetch(widgetPath(board, id), { method: 'DELETE' }),
  data: (board: string, id: string, range: DashboardRange, fresh: boolean, signal?: AbortSignal) =>
    apiFetch<WidgetResult>(widgetPath(board, id) + '/data?range=' + range + '&fresh=' + (fresh ? 1 : 0), { signal }),
};

/** What the person sends an agent to get help with a source. It never holds an error text, which could contain what they typed. */
export const helpText = (vendor: Vendor, failed: boolean, dashboard: string) =>
  `Help me connect ${vendor.name}${failed ? '. I tried, and it did not work' : ''}. Look at it with dashboard_sources (vendor "${vendor.id}"), tell me in simple steps where I find each thing, and open the card with dashboard_ask_source on dashboard "${dashboard}" with what you know filled in. I give the key in the card, not here.`;

export const contentOf = ({ title, about, vendor, query, everyMinutes, shape, draw }: Widget): WidgetContent => ({ title, about, vendor, query, everyMinutes, shape, draw });
export const nextSize = (size: WidgetSize): WidgetSize => ({ S: 'M', M: 'L', L: 'S' } as const)[size];

/** The day on this computer's calendar, as the server saves it. */
export function dayOf(time: number): string {
  const at = new Date(time);
  return [at.getFullYear(), at.getMonth() + 1, at.getDate()].map((part) => String(part).padStart(2, '0')).join('-');
}

/** A single number gets a line from its saved days, which ends in the number just read. */
export function withPast(draw: WidgetDrawing, rows: WidgetRow[], readings: DayReading[] | undefined, range: DashboardRange, now = Date.now()): { draw: WidgetDrawing; rows: WidgetRow[] } {
  if (draw.kind !== 'number' || rows.length !== 1 || !readings?.length) return { draw, rows };
  const value = chartValues(draw, rows).values?.[0];
  if (typeof value !== 'number') return { draw, rows };
  const today = dayOf(now), first = dayOf(now - Math.max(range / 24, 7) * 86_400_000);
  const past = pastOf(readings).filter((row) => row.day !== today && String(row.day) > first);
  if (!past.length) return { draw, rows };
  return { draw: { kind: 'line', label: 'day', value: 'value', unit: draw.unit, good: draw.good }, rows: [...past, { day: today, value }] };
}

/**
 * The part of a line that lies in the chosen period, when its source always sends more. A line of days keeps at least a week, because
 * one point says nothing. What the widget says about the line still rests on everything the source sent.
 */
export function inPeriod(draw: WidgetDrawing, rows: WidgetRow[], range: DashboardRange): WidgetRow[] {
  const times = rows.map((row) => timeOf(draw.label && row[draw.label]));
  const end = times.at(-1);
  if (draw.kind !== 'line' || rows.length < 3 || end === null || end === undefined || times.includes(null)) return rows;
  const step = (end - times[0]!) / (rows.length - 1);
  const kept = rows.filter((_, i) => end - times[i]! < (step > 43_200_000 ? Math.max(range, 168) : range) * 3_600_000);
  return kept.length > 1 ? kept : rows;
}

const DAY_ONLY = /^\d{4}-\d\d-\d\d$/;
const TIME = /^\d{4}-\d\d-\d\d(T|$)/;
export const timeOf = (label: unknown): number | null => (typeof label === 'string' && TIME.test(label) && !Number.isNaN(Date.parse(label)) ? Date.parse(label) : null);

/** A label as short as it can be. A day without a time is that day everywhere. */
export function shortLabel(label: unknown): string {
  const time = timeOf(label);
  if (time === null) return String(label ?? '');
  const dayOnly = DAY_ONLY.test(String(label)) || /T00:00:00(\.0+)?Z$/.test(String(label));
  return new Date(time).toLocaleString(undefined, dayOnly ? { day: 'numeric', month: 'short', timeZone: 'UTC' } : { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

/** The point of a line that belongs to a moment in another widget, or -1. */
export function pointAt(times: (number | null)[], moment: number): number {
  let best = -1, away = Infinity;
  times.forEach((time, i) => { if (time !== null && Math.abs(time - moment) < away) { away = Math.abs(time - moment); best = i; } });
  const step = times.length > 1 && times[0] !== null && times.at(-1) !== null ? Math.abs(times.at(-1)! - times[0]!) / (times.length - 1) : 0;
  return away <= step / 2 ? best : -1;
}

/** Where the person points: a moment that every widget knows, or one point of one widget. */
export interface Pointed { widget: string; index: number; time: number | null }
export function createPointer() {
  let now: Pointed | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => now,
    set: (next: Pointed | null) => { now = next; for (const listener of listeners) listener(); },
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}
export const PointerContext = createContext(createPointer());

const MOST_ROWS = 60;
/** What goes into the chat for a widget: the data itself, not a picture of it. */
export function inWords(widget: Widget, source: string, draw: WidgetDrawing, rows: WidgetRow[], at: string | null, all = rows): string {
  // Judged on everything the source sent, so the chat reads the same sentence as the widget shows.
  const says = finding(draw, all).text;
  const values = draw.kind === 'line' || draw.kind === 'bars' ? chartValues(draw, rows).values : undefined;
  const lines = rows.map((row, i) => (values ? `${String((draw.label && row[draw.label]) ?? i + 1)}: ${values[i] === null ? 'no value' : sayNumber(values[i]!, draw.unit)}` : JSON.stringify(row)));
  // The newest rows of a line are the ones that matter.
  const kept = draw.kind === 'line' ? lines.slice(-MOST_ROWS) : lines.slice(0, MOST_ROWS);
  return [`${widget.title} (${source}${at ? `, read ${at}` : ''})`, widget.about, says, ...kept, lines.length > kept.length ? `${lines.length - kept.length} more rows are left out.` : ''].filter(Boolean).join('\n');
}
