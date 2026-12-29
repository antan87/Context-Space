/**
 * @module core/dashboard/boards
 * The dashboards of the whole app. Each one is a folder in the ContextSpace home that holds widgets the way a workspace does, so the
 * same rules for keys and permission hold. On top of that it has a name, an order, one saved number a day, and what agents ask for.
 */
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { z } from 'zod';
import { chartValues, followsRange } from '../../shared/dashboard-reading.js';
import {
  WIDGET_SIZES, type Board, type BoardItem, type BoardView, type Connection, type ConnectionInput, type DashboardRange, type DayReading, type QueryPreview,
  type SourceRequest, type Vendor, type Widget, type WidgetResult,
} from '../../shared/dashboard.js';
import { atomicWriteJson } from '../../utils/fs-safety.js';
import { DashboardError, type Dashboards } from './index.js';
import { idSchema, readJsonFile, readVendor, sha256, whatIsWrong } from './vendors.js';

/** About three years. */
const MAX_DAYS = 1100;
/** A number that changes all day is written at most this often. */
const WRITE_EVERY_MS = 3_600_000;
const MAX_REQUESTS = 20;
const MAX_BOARDS = 100;
/** The range a saved number is always read with, so that the days can be compared. */
const DAILY_RANGE: DashboardRange = 24;

const nameSchema = z.string().trim().min(1, 'give it a name').max(80);
const layoutSchema = z.array(z.strictObject({ widget: idSchema, size: z.enum(WIDGET_SIZES) })).max(500);
const boardFile = z.object({ version: z.literal(1), name: nameSchema, made: z.string(), layout: layoutSchema });
const changeSchema = z.strictObject({ name: nameSchema.optional(), layout: layoutSchema.optional() });
const readingSchema = z.object({ day: z.string(), value: z.number(), changed: z.literal(true).optional() });
const readingsFile = z.object({ version: z.literal(1), widgets: z.record(z.string(), z.object({ counts: z.string(), days: z.array(readingSchema) })) });
type Readings = z.infer<typeof readingsFile>;
const requestSchema = z.object({
  id: idSchema, board: idSchema, workspace: z.string().nullable(), why: z.string(), vendor: idSchema,
  /** The agent's own description of the vendor, when this computer has none. */
  description: z.unknown().optional(),
});
type SavedRequest = z.infer<typeof requestSchema>;
const requestsFile = z.object({ version: z.literal(1), requests: z.array(requestSchema) });

export class Boards {
  /** Widget to when its number was last written. */
  private readonly written = new Map<string, number>();

  constructor(readonly dashboards: Dashboards, private readonly now: () => number = Date.now) {}

  private get folder(): string { return path.join(this.dashboards.home, 'boards'); }
  private get requestsPath(): string { return path.join(this.dashboards.home, 'requests.json'); }

  /** The folder of a dashboard, or null when there is none. */
  async root(id: string): Promise<string | null> {
    if (!idSchema.safeParse(id).success) return null;
    const root = path.join(this.folder, id);
    return (await readJsonFile(path.join(root, 'board.json')).catch(() => ({}))) === undefined ? null : root;
  }

  async list(): Promise<{ boards: Board[]; broken: { file: string; message: string }[] }> {
    const names = await fs.readdir(this.folder).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return [] as string[]; throw error; });
    const found: (Board & { made: string })[] = [], broken: { file: string; message: string }[] = [];
    await Promise.all(names.filter((name) => idSchema.safeParse(name).success).map(async (id) => {
      try {
        const file = await this.read(id);
        if (file) found.push({ id, name: file.name, made: file.made });
      } catch (error) { broken.push({ file: path.join(this.folder, id, 'board.json'), message: whatIsWrong(error) }); }
    }));
    return { boards: found.sort((a, b) => a.made.localeCompare(b.made) || a.id.localeCompare(b.id)).map(({ id, name }) => ({ id, name })), broken };
  }

  async create(value: unknown): Promise<Board> {
    const name = this.asked(() => nameSchema.parse(value));
    return this.dashboards.oneAtATime(async () => {
      if ((await this.list()).boards.length >= MAX_BOARDS) throw new DashboardError(`There can be ${MAX_BOARDS} dashboards. Delete one first.`);
      const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'dashboard';
      const taken = await fs.stat(path.join(this.folder, slug)).then(() => true, () => false);
      const id = taken ? `${slug}-${randomUUID().slice(0, 8)}` : slug;
      await fs.mkdir(path.join(this.folder, id), { recursive: true });
      await atomicWriteJson(path.join(this.folder, id, 'board.json'), { version: 1, name, made: new Date(this.now()).toISOString(), layout: [] });
      return { id, name };
    });
  }

  /** Renames a dashboard, or saves the order and sizes of its widgets. */
  async change(id: string, value: unknown): Promise<void> {
    const change = this.asked(() => changeSchema.parse(value));
    await this.dashboards.oneAtATime(async () => {
      await atomicWriteJson(path.join(this.folder, id, 'board.json'), { ...await this.need(id), ...change });
    });
  }

  /** Deletes a dashboard with its widgets and its saved numbers. Connections stay. */
  async remove(id: string): Promise<void> {
    await this.need(id);
    const root = path.join(this.folder, id);
    await this.dashboards.oneAtATime(() => fs.rm(root, { recursive: true, force: true }));
    await this.dashboards.forget(root);
    await this.changeRequests((requests) => requests.filter((request) => request.board !== id));
  }

  async view(id: string): Promise<BoardView> {
    const root = path.join(this.folder, id);
    const [file, dashboard, readings, requests] = await Promise.all([this.need(id), this.dashboards.view(root), this.readReadings(id), this.requests(id)]);
    const there = dashboard.widgets.map(({ widget }) => widget);
    const placed = file.layout.filter((item, i, all) => there.some((w) => w.id === item.widget) && all.findIndex((other) => other.widget === item.widget) === i);
    const fresh = there.filter((w) => !placed.some((item) => item.widget === w.id)).map((w): BoardItem => ({ widget: w.id, size: w.draw.kind === 'number' ? 'S' : 'M' }));
    return {
      ...dashboard, id, name: file.name, layout: [...placed, ...fresh], requests,
      readings: Object.fromEntries(there.flatMap((w) => (readings.widgets[w.id] ? [[w.id, readings.widgets[w.id]!.days as DayReading[]]] : []))),
    };
  }

  // ---- One number a day

  /** Runs a widget and keeps today's number. */
  async run(id: string, widgetId: string, range: DashboardRange, fresh = false): Promise<WidgetResult> {
    const result = await this.dashboards.run(path.join(this.folder, id), widgetId, range, fresh);
    if (!result.problem && result.rows?.length) await this.keepToday(id, widgetId, range, result).catch(() => { /* The number is on the screen. It is kept next time. */ });
    return result;
  }

  /** Reads the widgets that have no number for today yet, one after another. The server calls this while no dashboard is open. */
  async readToday(): Promise<void> {
    const today = this.today();
    for (const { id } of (await this.list()).boards) {
      const { widgets, readings } = await this.view(id);
      for (const { widget, allowed } of widgets) {
        if (allowed && isCounted(widget) && readings[widget.id]?.at(-1)?.day !== today) await this.run(id, widget.id, DAILY_RANGE);
      }
    }
  }

  private async keepToday(id: string, widgetId: string, range: DashboardRange, result: WidgetResult): Promise<void> {
    const key = `${id}\n${widgetId}\n${this.today()}`;
    if (this.now() - (this.written.get(key) ?? -Infinity) < WRITE_EVERY_MS) return;
    const widget = (await this.dashboards.view(path.join(this.folder, id))).widgets.find((entry) => entry.widget.id === widgetId)?.widget;
    if (!widget || !isCounted(widget) || (range !== DAILY_RANGE && followsRange(widget.query))) return;
    const value = chartValues(widget.draw, result.rows!).values?.at(-1);
    if (typeof value !== 'number') return;
    await this.dashboards.oneAtATime(async () => {
      if (!await this.root(id)) return;
      const readings = await this.readReadings(id), day = this.today();
      const { value: column, formula, unit } = widget.draw;
      const counts = sha256([widget.vendor, widget.query, widget.shape, column, formula, unit]);
      const before = readings.widgets[widgetId], earlier = (before?.days ?? []).filter((reading) => reading.day !== day);
      const same = before?.days.find((reading) => reading.day === day);
      const changed = (before && before.counts !== counts && earlier.length > 0) || (same?.changed && before?.counts === counts);
      readings.widgets[widgetId] = { counts, days: [...earlier, { day, value, ...(changed ? { changed: true as const } : {}) }].slice(-MAX_DAYS) };
      await atomicWriteJson(this.readingsPath(id), readings);
    });
    if (this.written.size > 5000) this.written.clear();
    this.written.set(key, this.now());
  }

  /** The day on this computer's calendar. */
  private today(): string {
    const at = new Date(this.now());
    return [at.getFullYear(), at.getMonth() + 1, at.getDate()].map((part) => String(part).padStart(2, '0')).join('-');
  }

  // ---- What agents ask for

  /** An agent asks the person for a source. It saves only the question. */
  async askForSource(board: string, workspace: string | null, ask: { why: string; vendor: string } | { why: string; description: unknown }): Promise<SourceRequest> {
    await this.need(board);
    const known = new Map((await this.dashboards.vendors()).vendors.map((vendor) => [vendor.id, vendor]));
    let saved: Omit<SavedRequest, 'id'>, vendor: Vendor;
    if ('vendor' in ask) {
      const found = known.get(ask.vendor);
      if (!found) throw new DashboardError(`There is no vendor "${ask.vendor}" here. Describe it with "description" instead. Known: ${[...known.keys()].join(', ')}.`);
      [saved, vendor] = [{ board, workspace, why: ask.why, vendor: found.id }, found];
    } else {
      vendor = this.proposal(ask.description);
      if (known.has(vendor.id)) throw new DashboardError(`"${vendor.id}" is already known. Ask for it with "vendor".`);
      saved = { board, workspace, why: ask.why, vendor: vendor.id, description: ask.description };
    }
    const id = `r-${randomUUID()}`;
    await this.changeRequests((requests) => {
      const others = requests.filter((request) => !(request.board === board && request.vendor === saved.vendor));
      if (others.length >= MAX_REQUESTS) throw new DashboardError('The person has many open questions already. Wait for their answers.');
      return [...others, { ...saved, id }];
    });
    return { id, board, workspace, why: ask.why, vendor, proposed: !('vendor' in ask) };
  }

  /** The person agrees: the vendor is saved when it is new, the connection is tried, and agents may read with it if they said so. */
  async answerRequest(id: string, input: Omit<ConnectionInput, 'id' | 'vendor'>, agentsMayRead: boolean): Promise<{ connection: Connection | null; test: QueryPreview }> {
    const request = (await this.readRequests()).find((entry) => entry.id === id);
    if (!request) throw new DashboardError('That question is gone.', 'missing');
    if (request.description !== undefined && !(await this.dashboards.vendors()).vendors.some((vendor) => vendor.id === request.vendor)) {
      await this.dashboards.saveVendor(withoutLinks(request.description));
    }
    const saved = await this.dashboards.saveConnection({ ...input, vendor: request.vendor });
    if (!saved.connection) return saved;
    if (agentsMayRead) await this.dashboards.letAgentsRead(path.join(this.folder, request.board), saved.connection.id, true);
    await this.dropRequest(id);
    return saved;
  }

  async dropRequest(id: string): Promise<void> {
    await this.changeRequests((requests) => requests.filter((request) => request.id !== id));
  }

  /** The agent's description, checked. Its links and advice are left out: a person would trust them as the app's own. */
  private proposal(description: unknown): Vendor {
    const { description: clean, view } = this.asked(() => readVendor(withoutLinks(description), false));
    if (clean.language === 'text') throw new DashboardError('A new source needs the language "path" or "graphql", so that the app can check that every query only reads.');
    if (!clean.addresses.length) throw new DashboardError('Give the address in "addresses", so that the person sees where their key goes.');
    return view;
  }

  private async requests(board: string): Promise<SourceRequest[]> {
    const [requests, { vendors }] = await Promise.all([this.readRequests(), this.dashboards.vendors()]);
    return requests.filter((request) => request.board === board).flatMap(({ id, workspace, why, vendor: wanted, description }) => {
      const known = vendors.find((vendor) => vendor.id === wanted);
      try { return [{ id, board, workspace, why, vendor: known ?? this.proposal(description), proposed: !known }]; } catch { return []; }
    });
  }

  // ---- Files

  private asked<T>(read: () => T): T { try { return read(); } catch (error) { throw error instanceof DashboardError ? error : new DashboardError(whatIsWrong(error)); } }

  private async read(id: string): Promise<z.infer<typeof boardFile> | null> {
    const value = await readJsonFile(path.join(this.folder, id, 'board.json'));
    return value === undefined ? null : boardFile.parse(value);
  }
  private async need(id: string): Promise<z.infer<typeof boardFile>> {
    const file = idSchema.safeParse(id).success ? await this.read(id) : null;
    if (!file) throw new DashboardError('That dashboard is gone.', 'missing');
    return file;
  }
  private readingsPath(id: string): string { return path.join(this.folder, id, 'readings.json'); }
  private async readReadings(id: string): Promise<Readings> {
    const value = await readJsonFile(this.readingsPath(id), 16 * 1024 * 1024);
    return value === undefined ? { version: 1, widgets: {} } : readingsFile.parse(value);
  }
  private async readRequests(): Promise<SavedRequest[]> {
    const value = await readJsonFile(this.requestsPath, 4 * 1024 * 1024);
    return value === undefined ? [] : requestsFile.parse(value).requests;
  }
  private async changeRequests(change: (requests: SavedRequest[]) => SavedRequest[]): Promise<void> {
    await this.dashboards.oneAtATime(async () => {
      const before = await this.readRequests(), after = change(before);
      if (before.length || after.length) await atomicWriteJson(this.requestsPath, { version: 1, requests: after });
    });
  }
}

/** Only a number that means the same thing every day is kept. A ranking has no single number. */
const isCounted = (widget: Widget): boolean => widget.draw.kind === 'number' || widget.draw.kind === 'line';

function withoutLinks(description: unknown): unknown {
  const signIn = (description as { signIn?: Record<string, unknown> } | null)?.signIn;
  if (!signIn || typeof signIn !== 'object') return description;
  const { createUrl: _createUrl, help: _help, ...rest } = signIn;
  return { ...(description as object), signIn: rest };
}
