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
  WIDGET_SIZES, type Board, type BoardExample, type BoardExport, type BoardFile, type BoardFilePreview, type BoardFileSource, type BoardItem, type BoardView, type Connection, type ConnectionInput, type DashboardRange, type DayReading, type QueryPreview,
  type DashboardProblem, type SourceFilled, type SourceRequest, type Vendor, type Widget, type WidgetResult,
} from '../../shared/dashboard.js';
import { atomicWriteJson } from '../../utils/fs-safety.js';
import { DashboardError, type Dashboards } from './index.js';
import { boardNameSchema as nameSchema, loadExamples, MAX_BOARD_FILE, plainDescription, readBoardFile } from './share.js';
import { cleanOrigin, idSchema, readJsonFile, readVendor, sha256, whatIsWrong, type LoadedVendor } from './vendors.js';

/** About three years. */
const MAX_DAYS = 1100;
/** A number that changes all day is written at most this often. */
const WRITE_EVERY_MS = 3_600_000;
const MAX_REQUESTS = 20;
const MAX_BOARDS = 100;
/** The range a saved number is always read with, so that the days can be compared. */
const DAILY_RANGE: DashboardRange = 24;

const layoutSchema = z.array(z.strictObject({ widget: idSchema, size: z.enum(WIDGET_SIZES) })).max(500);
const boardFile = z.object({ version: z.literal(1), name: nameSchema, made: z.string(), layout: layoutSchema });
const changeSchema = z.strictObject({ name: nameSchema.optional(), layout: layoutSchema.optional() });
/** `connection`: what the number was read with. It decides which agents may see it, and one without it is only for the person. */
const readingSchema = z.object({ day: z.string(), value: z.number(), connection: z.string().optional(), changed: z.literal(true).optional() });
const readingsFile = z.object({ version: z.literal(1), widgets: z.record(z.string(), z.object({ counts: z.string(), days: z.array(readingSchema) })) });
type Readings = z.infer<typeof readingsFile>;
const requestSchema = z.object({
  id: idSchema, board: idSchema, workspace: z.string().nullable(), why: z.string(), vendor: idSchema,
  /** The agent's own description of the vendor, when this computer has none. */
  description: z.unknown().optional(),
  from: z.literal('file').optional(),
  filled: z.object({ origin: z.string().optional(), fields: z.record(z.string(), z.string()).optional() }).optional(),
  readyMade: z.array(z.string()).optional(),
  problem: z.string().optional(),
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
      readings: Object.fromEntries(there.flatMap((w) => (readings.widgets[w.id] ? [[w.id, readings.widgets[w.id]!.days.map(({ connection: _connection, ...reading }) => reading as DayReading)]] : []))),
    };
  }

  /** The saved numbers that agents may see: only those read with a connection they may read with now, whatever the widget reads with today. */
  async readingsForAgents(id: string): Promise<Record<string, DayReading[]>> {
    const [{ agents }, readings] = await Promise.all([this.dashboards.view(path.join(this.folder, id)), this.readReadings(id)]);
    return Object.fromEntries(Object.entries(readings.widgets).flatMap(([widget, { days }]) => {
      const seen = days.filter((reading) => reading.connection !== undefined && agents.includes(reading.connection));
      return seen.length ? [[widget, seen.map(({ connection: _connection, ...reading }) => reading as DayReading)]] : [];
    }));
  }

  // ---- As a file

  /** The dashboard for someone else. Refuses when one of the person's keys is written in a widget. */
  async export(id: string): Promise<BoardExport> {
    const { name, layout, widgets, broken } = await this.view(id);
    if (!widgets.length) throw new DashboardError('There is nothing to share yet. Add a widget first.');
    if (widgets.length > 100) throw new DashboardError('A file can hold 100 widgets. Remove some, or split the dashboard.');
    const notes = broken.map(({ file }) => `${path.basename(file)} is damaged and was left out.`);
    const vendors: unknown[] = [];
    for (const { description, view } of await this.dashboards.ownDescriptions([...new Set(widgets.map(({ widget }) => widget.vendor))])) {
      const plain = plainDescription(description);
      try {
        this.proposal(plain);
        vendors.push(plain);
        notes.push(`It tells how to reach ${view.name}: ${view.addresses.map((address) => address.origin).join(', ')}.`);
      } catch { notes.push(`It does not tell how to reach ${view.name}, so the other person must add that source first.`); }
    }
    const file: BoardFile = {
      dashboard: 1, name, vendors,
      widgets: layout.map(({ widget: at, size }) => {
        const { id: _id, ...content } = widgets.find(({ widget }) => widget.id === at)!.widget;
        return { size, ...content };
      }),
    };
    if (Buffer.byteLength(JSON.stringify(file, null, 2)) > MAX_BOARD_FILE) throw new DashboardError('This dashboard is too large for one file, which can hold 1 MB. Split it, or shorten the code in its widgets.');
    const { key, filledIn } = await this.dashboards.privateIn(JSON.stringify(file));
    if (key) throw new DashboardError(`The key of “${key}” is written in one of the widgets, so this cannot be shared. Take it out of the query or the code.`);
    return { file, notes: [...notes, ...filledIn.map(({ connection, value }) => `It mentions “${value}” from your connection “${connection}”.`)] };
  }

  /** What is in a file. Saves nothing and asks no vendor. */
  async readFile(value: unknown): Promise<BoardFilePreview> {
    const { file, sources } = await this.open(value);
    return {
      name: file.name, ...(file.about ? { about: file.about } : {}), sources,
      widgets: file.widgets.map(({ title, about, vendor, query, draw }) => ({ title, ...(about ? { about } : {}), vendor, query, kind: draw.kind })),
    };
  }

  /**
   * Makes a new dashboard from a file. None of its queries runs before the person allows it, and a source that only the file describes
   * becomes a question to the person, as when an agent asks for one.
   */
  async import(value: unknown): Promise<Board> {
    const { file, described } = await this.open(value);
    return this.fill(file, async (board) => {
      if (!described.length) return;
      await this.changeRequests((requests) => {
        if (requests.length + described.length > MAX_REQUESTS) throw new DashboardError('You have many open questions about sources. Answer or decline some first.');
        return [...requests, ...described.map((vendor): SavedRequest => ({
          id: `r-${randomUUID()}`, board: board.id, workspace: null, why: file.name, vendor: vendor.view.id, description: vendor.description, from: 'file',
        }))];
      });
    });
  }

  async examples(): Promise<BoardExample[]> {
    return (await loadExamples()).map(({ file: _file, ...example }) => example);
  }

  /** Makes a dashboard from an example. Its queries come with the app, so they run with the connections that the person picks. */
  async startExample(id: string, connections: string[]): Promise<Board> {
    const example = (await loadExamples()).find((entry) => entry.id === id);
    if (!example) throw new DashboardError('There is no such example.', 'missing');
    const mine = (await this.dashboards.connections()).filter((connection) => connections.includes(connection.id) && !connection.outdated);
    if (mine.length !== new Set(connections).size) throw new DashboardError('That connection is gone, or must be made again.', 'missing');
    return this.fill(example.file, async (_board, root) => {
      for (const { widget, digest } of (await this.dashboards.view(root)).widgets) {
        const connection = mine.find((entry) => entry.vendor === widget.vendor);
        if (connection) await this.dashboards.allow(root, widget.id, digest, connection.id);
      }
    });
  }

  private async open(value: unknown): Promise<{ file: BoardFile; described: LoadedVendor[]; sources: BoardFileSource[] }> {
    const file = this.asked(() => readBoardFile(value));
    const [{ vendors }, connections] = await Promise.all([this.dashboards.vendors(), this.dashboards.connections()]);
    const given = new Map(file.vendors.map((entry) => {
      const vendor = this.asked(() => readVendor(plainDescription(entry), false));
      this.proposal(vendor.description);
      return [vendor.view.id, vendor] as const;
    }));
    const wanted = [...new Set(file.widgets.map((widget) => widget.vendor))];
    const own = new Map((await this.dashboards.ownDescriptions(wanted)).map((vendor) => [vendor.view.id, sha256(plainDescription(vendor.description))]));
    const described = wanted.flatMap((id) => (given.has(id) && !vendors.some((vendor) => vendor.id === id) ? [given.get(id)!] : []));
    await this.dashboards.checkShared(file.widgets.map(({ size: _size, ...widget }) => widget), described);
    const sources = wanted.map((id): BoardFileSource => {
      const known = vendors.find((vendor) => vendor.id === id), theirs = given.get(id), view = known ?? theirs?.view;
      if (!view) return { vendor: id, name: id, origins: [], state: 'missing' };
      const ready = connections.some((connection) => connection.vendor === id && !connection.outdated);
      const differs = known && theirs && own.get(id) !== sha256(plainDescription(theirs.description));
      return { vendor: id, name: view.name, origins: view.addresses.map((address) => address.origin), state: ready ? 'connected' : known ? 'known' : 'new', ...(differs ? { differs } : {}) };
    });
    return { file, described, sources };
  }

  /** Makes the dashboard with its widgets, or nothing at all when a step fails. */
  private async fill(file: BoardFile, finish: (board: Board, root: string) => Promise<void>): Promise<Board> {
    const board = await this.create(file.name), root = path.join(this.folder, board.id);
    try {
      // A folder of this name may have been deleted by hand, with its permissions still there.
      await this.dashboards.forget(root);
      const layout: BoardItem[] = [];
      for (const { size, ...widget } of file.widgets) layout.push({ widget: (await this.dashboards.saveShared(root, widget)).id, size });
      await this.change(board.id, { layout });
      await finish(board, root);
      return board;
    } catch (error) {
      await this.remove(board.id).catch(() => { /* The first error says more. */ });
      throw error;
    }
  }

  // ---- One number a day

  /** Runs a widget and keeps today's number. */
  async run(id: string, widgetId: string, range: DashboardRange, fresh = false): Promise<WidgetResult> {
    const key = `${id}\n${widgetId}\n${this.today()}`;
    const due = this.now() - (this.written.get(key) ?? -Infinity) >= WRITE_EVERY_MS;
    const before = due ? await this.counted(id, widgetId).catch(() => null) : null;
    const result = await this.dashboards.run(path.join(this.folder, id), widgetId, range, fresh);
    if (before && !result.problem && result.rows?.length) await this.keepToday(id, before, range, result, key).catch(() => { /* The number is on the screen. It is kept next time. */ });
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

  /** A widget that shows one number, and the connection it may read with. */
  private async counted(id: string, widgetId: string): Promise<{ widget: Widget; connection: string } | null> {
    const found = (await this.dashboards.view(path.join(this.folder, id))).widgets.find((entry) => entry.widget.id === widgetId);
    return found?.allowed && found.connection && isCounted(found.widget) ? { widget: found.widget, connection: found.connection } : null;
  }

  private async keepToday(id: string, read: { widget: Widget; connection: string }, range: DashboardRange, result: WidgetResult, key: string): Promise<void> {
    const { widget, connection } = read, widgetId = widget.id;
    if (result.rows!.length !== 1 || (range !== DAILY_RANGE && followsRange(widget.query))) return;
    // Changed while it was read: nobody knows which of the two gave this number.
    if (sha256(await this.counted(id, widgetId)) !== sha256(read)) return;
    const value = chartValues(widget.draw, result.rows!).values?.at(-1);
    if (typeof value !== 'number') return;
    await this.dashboards.oneAtATime(async () => {
      if (!await this.root(id)) return;
      const readings = await this.readReadings(id), day = this.today();
      const { value: column, formula, unit } = widget.draw;
      const counts = sha256([connection, widget.vendor, widget.query, widget.shape, column, formula, unit]);
      const before = readings.widgets[widgetId], earlier = (before?.days ?? []).filter((reading) => reading.day !== day);
      const same = before?.days.find((reading) => reading.day === day);
      const changed = (before && before.counts !== counts && earlier.length > 0) || (same?.changed && before?.counts === counts);
      readings.widgets[widgetId] = { counts, days: [...earlier, { day, value, connection, ...(changed ? { changed: true as const } : {}) }].slice(-MAX_DAYS) };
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
  async askForSource(board: string, workspace: string | null, ask: ({ why: string; vendor: string } | { why: string; description: unknown }) & { filled?: SourceFilled; readyMade?: string[] }): Promise<SourceRequest> {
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
      saved = { board, workspace, why: ask.why, vendor: vendor.id, description: plainDescription(ask.description) };
    }
    const filled = ask.filled && this.checkFilled(vendor, ask.filled);
    if (filled) saved.filled = filled;
    const readyMade = [...new Set(ask.readyMade)];
    const unknown = readyMade.find((name) => !vendor.starters.some((starter) => starter.id === name));
    if (unknown !== undefined) throw new DashboardError(`${vendor.name} has no ready-made widget "${unknown}". It has: ${vendor.starters.map((starter) => starter.id).join(', ') || 'none'}.`);
    if (readyMade.length) saved.readyMade = readyMade;
    const id = `r-${randomUUID()}`;
    await this.changeRequests((requests) => {
      const others = requests.filter((request) => !(request.board === board && request.vendor === saved.vendor));
      if (others.length >= MAX_REQUESTS) throw new DashboardError('The person has many open questions already. Wait for their answers.');
      return [...others, { ...saved, id }];
    });
    return { id, board, workspace, why: ask.why, vendor, proposed: !('vendor' in ask), ...(filled ? { filled } : {}), ...(readyMade.length ? { readyMade } : {}) };
  }

  /** The person agrees: the vendor is saved only after the connection works, and agents may read with it if they said so. */
  async answerRequest(id: string, input: Omit<ConnectionInput, 'id' | 'vendor'>, agentsMayRead: boolean): Promise<{ connection: Connection | null; test: QueryPreview; added?: Widget[] }> {
    const request = (await this.readRequests()).find((entry) => entry.id === id);
    if (!request) throw new DashboardError('That question is gone.', 'missing');
    const candidate = request.description !== undefined ? plainDescription(request.description) : undefined;
    const saved = await this.dashboards.saveConnection({ ...input, vendor: request.vendor }, candidate);
    if (!saved.connection) {
      const problem = saved.test.problem?.kind;
      if (problem) await this.changeRequests((requests) => requests.map((entry) => (entry.id === id ? { ...entry, problem } : entry)));
      return saved;
    }
    if (agentsMayRead) await this.dashboards.letAgentsRead(path.join(this.folder, request.board), saved.connection.id, true);
    await this.dropRequest(id);
    const added = await this.addAsked(request, saved.connection.id);
    return added.length ? { ...saved, added } : saved;
  }

  /** The ready-made widgets that the card named, without those that are there already. The source stays connected when this fails. */
  private async addAsked({ board, vendor: id, readyMade = [] }: SavedRequest, connection: string): Promise<Widget[]> {
    if (!readyMade.length) return [];
    try {
      const root = path.join(this.folder, board);
      const [{ vendors }, { widgets }] = await Promise.all([this.dashboards.vendors(), this.dashboards.view(root)]);
      const wanted = (vendors.find((vendor) => vendor.id === id)?.starters ?? []).filter((starter) => readyMade.includes(starter.id)
        && !widgets.some(({ widget }) => widget.vendor === id && widget.title === starter.title && widget.query === starter.query));
      return wanted.length ? await this.dashboards.addStarters(root, connection, wanted.map((starter) => starter.id)) : [];
    } catch { return []; }
  }

  async dropRequest(id: string): Promise<void> {
    await this.changeRequests((requests) => requests.filter((request) => request.id !== id));
  }

  /** The questions of a dashboard that wait for the person. */
  async openRequests(board: string): Promise<SourceRequest[]> {
    await this.need(board);
    return this.requests(board);
  }

  /** What an agent filled in must fit the vendor, so that the person only has to check it and give the key. */
  private checkFilled(vendor: Vendor, { origin, fields = {} }: SourceFilled): SourceFilled {
    const filled: SourceFilled = {};
    if (origin !== undefined) {
      const clean = cleanOrigin(origin);
      if (!clean) throw new DashboardError('Write only the start of the address, such as https://api.example.com.');
      if (vendor.addresses.length && !vendor.addresses.some((address) => address.origin === clean)) {
        throw new DashboardError(`That is not an address of ${vendor.name}. It has: ${vendor.addresses.map((address) => address.origin).join(', ')}.`);
      }
      filled.origin = clean;
    }
    for (const [id, value] of Object.entries(fields)) {
      const field = vendor.fields.find((entry) => entry.id === id);
      if (!field) throw new DashboardError(`${vendor.name} has no field "${id}". It has: ${vendor.fields.map((entry) => entry.id).join(', ') || 'none'}. Never send a key.`);
      if (field.as === 'number' && !/^\d{1,15}$/.test(value)) throw new DashboardError(`${field.label} is a number.`);
      filled.fields = { ...filled.fields, [id]: value };
    }
    return filled;
  }

  /** The agent's description, checked. Its links and advice are left out: a person would trust them as the app's own. */
  private proposal(description: unknown): Vendor {
    const { description: clean, view } = this.asked(() => readVendor(plainDescription(description), false));
    if (clean.language === 'text') throw new DashboardError('A new source needs the language "path" or "graphql", so that the app can check that every query only reads.');
    if (!clean.addresses.length) throw new DashboardError('Give the address in "addresses", so that the person sees where their key goes.');
    return view;
  }

  private async requests(board: string): Promise<SourceRequest[]> {
    const [requests, { vendors }] = await Promise.all([this.readRequests(), this.dashboards.vendors()]);
    return requests.filter((request) => request.board === board).flatMap(({ id, workspace, why, vendor: wanted, description, from, filled, readyMade, problem }) => {
      const known = vendors.find((vendor) => vendor.id === wanted);
      try { return [{ id, board, workspace, why, vendor: known ?? this.proposal(description), proposed: !known, ...(from ? { from } : {}), ...(filled ? { filled } : {}), ...(readyMade ? { readyMade } : {}), ...(problem ? { problem: problem as DashboardProblem } : {}) }]; } catch { return []; }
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

/** Only a single-number widget is saved once a day. Lines already bring their own history. */
const isCounted = (widget: Widget): boolean => widget.draw.kind === 'number';
