/**
 * @module core/dashboard
 * Dashboards: a person's connections to vendors, the widgets in a workspace, and running a widget's query. Three rules hold here,
 * whatever the screens or an agent ask for:
 * - a key is only sent to the address it was given for, and never handed out;
 * - a widget's query runs only after this person allowed exactly that query with that connection, or let this workspace's agents
 *   read with that connection and one of them wrote it;
 * - a widget file names a vendor, never a connection, so it can be shared.
 */
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { z } from 'zod';
import { inTimeOrder } from '../../shared/dashboard-reading.js';
import type {
  Cell, Connection, ConnectionInput, DashboardProblem, DashboardRange, DashboardView, FoundSource, QueryPreview, Vendor, Widget, WidgetContent, WidgetResult,
  WidgetDrawing, WidgetRow, WidgetShape,
} from '../../shared/dashboard.js';
import { resolveBrandHomeDir } from '../../utils/brand-config.js';
import { assertNoLinkedPathComponents, atomicWriteFile, atomicWriteJson } from '../../utils/fs-safety.js';
import { acquireLock } from '../../utils/locks.js';
import { findSources } from './found.js';
import { suggestShape } from './suggest.js';
import { AddressBlockedError, sendRequest, type SendRequest, type VendorAnswer } from './request.js';
import {
  buildRequest, cleanOrigin, idSchema, listJson, loadVendors, MAX_FILE, queryProblem, readJsonFile, readVendor, savedSize, sha256, whatIsWrong, widgetSchema, writeVendor,
  type LoadedVendor,
} from './vendors.js';

/** A request the person can put right. Its message is made to be shown. */
export class DashboardError extends Error {
  constructor(message: string, readonly kind: 'invalid' | 'missing' | 'changed' = 'invalid') { super(message); }
}

const MAX_ROWS = 500;
const KEPT_ANSWERS = 200;
/** Together, in characters. The oldest go first. */
const KEPT_SIZE = 32 * 1024 * 1024;
/** The permissions of every workspace are in one file. */
const MAX_PERMISSIONS = 4 * 1024 * 1024;
/** How much of an answer an agent gets to see at once. */
const AGENT_SAMPLE = 12_000;
const AGENT_ROWS = 100;

const keySchema = z.discriminatedUnion('from', [
  z.strictObject({ from: z.literal('none') }),
  z.strictObject({ from: z.literal('saved'), value: z.string().trim().min(1).max(8192).regex(/^[\x21-\x7e]+$/, 'the key has a space or a character that no key has') }),
  z.strictObject({ from: z.literal('env'), name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/, 'that is not the name of an environment variable') }),
]);
const inputSchema = z.strictObject({
  id: idSchema.optional(), vendor: idSchema, name: z.string().trim().min(1).max(80), origin: z.string().max(300),
  fields: z.record(z.string(), z.string().trim().max(300)), key: keySchema.optional(), allowPrivate: z.boolean().optional(),
  test: z.string().trim().min(1).max(5000).optional(),
});
const savedSchema = z.object({
  id: idSchema, vendor: idSchema, vendorDigest: z.string(), name: z.string(), origin: z.string(), fields: z.record(z.string(), z.string()),
  key: keySchema, allowPrivate: z.boolean(), stamp: z.string(),
});
type SavedConnection = z.infer<typeof savedSchema>;
const connectionsFile = z.object({ version: z.literal(1), connections: z.array(savedSchema) });
/** `agent`: an agent wrote the query, so it only runs while the person lets agents read with that connection. */
const allowedEntry = z.object({ digest: z.string(), connection: z.string(), at: z.string(), agent: z.boolean().optional() });
const allowedFile = z.object({
  version: z.literal(1), allowed: z.record(z.string(), allowedEntry),
  /** Workspace folder to the connections its agents may read with. */
  agents: z.record(z.string(), z.array(z.string())).default({}),
});
type Permissions = z.infer<typeof allowedFile>;

interface Answer { data: unknown; at: number; size: number }
interface Remembered { answer?: Answer; problem?: WidgetResult['problem']; nextAt: number; running?: Promise<void> }

/** Follows a path such as `data.items.0.name`. Only what the answer itself holds, nothing every object has. */
export function readPath(value: unknown, at: string): unknown {
  let here = value;
  for (const part of at ? at.split('.') : []) {
    if (!here || typeof here !== 'object' || !Object.hasOwn(here, part)) return undefined;
    here = (here as Record<string, unknown>)[part];
  }
  return here;
}

function toCell(value: unknown): Cell {
  if (value === undefined || value === null) return null;
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  return (typeof value === 'string' ? value : JSON.stringify(value)).slice(0, 500);
}

export function shapeRows(data: unknown, shape: WidgetShape, draw?: WidgetDrawing): { rows: WidgetRow[]; cut?: boolean } {
  const found = readPath(data, shape.rows);
  const list = Array.isArray(found) ? found : found === undefined || found === null ? [] : [found];
  const rows = list.slice(0, MAX_ROWS).map((row) => Object.fromEntries(Object.entries(shape.columns).map(([name, at]) => [name, toCell(readPath(row, at))])));
  const ordered = draw ? inTimeOrder(draw, rows) : rows;
  return list.length > MAX_ROWS ? { rows: ordered, cut: true } : { rows: ordered };
}

/** A connection as an agent sees it: no key, and what to write queries in. */
export interface AgentConnection {
  id: string; name: string; vendor: string; vendorName: string; origin: string; language: Vendor['language'];
  /** Words that a query can use as `$word`. */
  words: string[];
  /** `readyMade` is the name to add one by. */
  examples: { readyMade: string; title: string; query: string; rows: string; columns: Record<string, string> }[];
}
export interface AgentWidget { widget: Widget; result: WidgetResult }

export interface DashboardOptions { home?: string; send?: SendRequest; now?: () => number; env?: NodeJS.ProcessEnv }

export class Dashboards {
  /** Everything of this computer: connections, permissions, vendors, and the app's own dashboards. */
  readonly home: string;
  private readonly send: SendRequest;
  private readonly now: () => number;
  private readonly env: NodeJS.ProcessEnv;
  private readonly answers = new Map<string, Remembered>();
  /** Connections whose vendor allows no more requests until then. All widgets on one share its limit. */
  private readonly paused = new Map<string, number>();
  private writing: Promise<unknown> = Promise.resolve();

  constructor(options: DashboardOptions = {}) {
    this.home = path.join(options.home ?? resolveBrandHomeDir(), 'dashboard');
    this.send = options.send ?? sendRequest;
    this.now = options.now ?? Date.now;
    this.env = options.env ?? process.env;
  }

  // ---- Vendors

  async vendors(): Promise<{ vendors: Vendor[]; broken: { file: string; message: string }[] }> {
    const { vendors, broken } = await this.loadVendors();
    return { vendors: [...vendors.values()].map((v) => v.view).sort((a, b) => a.name.localeCompare(b.name)), broken };
  }

  /** The vendors that the given projects already use. Reads file names and Git addresses on this computer, and asks no vendor. */
  async found(projects: string[]): Promise<FoundSource[]> {
    return findSources([...(await this.loadVendors()).vendors.values()].map((v) => v.description), projects);
  }

  /** Adds or changes one of the person's own vendors. Connections made for the earlier description stop until they connect again. */
  async saveVendor(value: unknown): Promise<Vendor> {
    return this.oneAtATime(async () => (await this.asked(() => writeVendor(this.vendorFolder, value))).view);
  }

  // ---- Connections

  async connections(): Promise<Connection[]> {
    const [{ vendors }, saved] = await Promise.all([this.loadVendors(), this.readConnections()]);
    return saved.map((c) => ({
      id: c.id, vendor: c.vendor, name: c.name, origin: c.origin, fields: c.fields, allowPrivate: c.allowPrivate,
      key: c.key.from === 'saved' ? { from: 'saved' } : c.key, outdated: vendors.get(c.vendor)?.view.digest !== c.vendorDigest,
    }));
  }

  /** Tries what the person filled in with the vendor's test query. Saves nothing. */
  async testConnection(input: unknown): Promise<QueryPreview> {
    const { connection, vendor, test: query } = await this.readInput(input);
    return shown(await this.once(vendor, connection, query, 3, { rows: '', columns: {} }));
  }

  /** Tests, and saves only when the test went well. */
  async saveConnection(input: unknown, candidateVendor?: unknown): Promise<{ connection: Connection | null; test: QueryPreview }> {
    const { connection, vendor, test: query, saveVendor } = await this.readInput(input, candidateVendor);
    const test = shown(await this.once(vendor, connection, query, 3, { rows: '', columns: {} }));
    if (test.problem) return { connection: null, test };
    await this.oneAtATime(async () => {
      if (saveVendor && !(await this.loadVendors()).vendors.has(vendor.view.id)) {
        await this.asked(() => writeVendor(this.vendorFolder, saveVendor));
      }
      const others = (await this.readConnections()).filter((c) => c.id !== connection.id);
      await this.writeConnections([...others, connection]);
    });
    return { connection: (await this.connections()).find((c) => c.id === connection.id) ?? null, test };
  }

  /** Forgets a connection and its key on this computer. The key still works at the vendor until it is removed there. */
  async removeConnection(id: string): Promise<void> {
    await this.oneAtATime(async () => {
      const saved = await this.readConnections();
      if (!saved.some((c) => c.id === id)) throw new DashboardError('That connection is already gone.', 'missing');
      await this.writeConnections(saved.filter((c) => c.id !== id));
    });
  }

  // ---- Agents

  /** The person lets this workspace's agents read with a connection, or stops them. No agent tool may call this. */
  async letAgentsRead(workspace: string, connection: string, on: boolean): Promise<void> {
    await this.oneAtATime(async () => {
      if (on) this.mayWriteQueries(await this.usableConnection(connection));
      const permissions = await this.readPermissions();
      const others = this.agentsOf(permissions, workspace).filter((id) => id !== connection);
      permissions.agents[this.agentsKey(workspace)] = on ? [...others, connection] : others;
      await this.writePermissions(permissions);
    });
  }

  /** What an agent can read here, and how many connections it could ask the person for. */
  async forAgents(workspace: string): Promise<{ connections: AgentConnection[]; notShared: { name: string; vendor: string }[] }> {
    const [{ vendors }, saved, permissions] = await Promise.all([this.loadVendors(), this.connections(), this.readPermissions()]);
    const may = this.agentsOf(permissions, workspace);
    const usable = saved.filter((c) => !c.outdated);
    return {
      connections: usable.filter((c) => may.includes(c.id)).map((c) => {
        const { view } = vendors.get(c.vendor)!;
        return {
          id: c.id, name: c.name, vendor: c.vendor, vendorName: view.name, origin: c.origin, language: view.language,
          words: [...(view.language === 'path' ? view.fields.map((f) => f.id) : []), ...(view.language === 'graphql' ? [] : ['since', 'until', 'since_ms', 'until_ms'])],
          examples: view.starters.map((s) => ({ readyMade: s.id, title: s.title, query: s.query, rows: s.shape.rows, columns: s.shape.columns })),
        };
      }),
      notShared: usable.filter((c) => !may.includes(c.id)).map((c) => ({ name: c.name, vendor: c.vendor })),
    };
  }

  /** An agent tries a query. Without `shape` it gets the start of the answer as it came. */
  async agentQuery(workspace: string, connectionId: string, query: string, range: DashboardRange, shape?: WidgetShape): Promise<QueryPreview> {
    const { vendor, connection } = await this.agentConnection(workspace, connectionId);
    const result = await this.once(vendor, connection, query, range, shape ?? { rows: '', columns: {} }, AGENT_SAMPLE);
    if (!shape) {
      const suggested = result.problem ? undefined : suggestShape(result.data);
      const { data: _data, ...said } = result;
      return { ...said, rows: null, ...(suggested ? { suggested } : {}) };
    }
    const { data: _data, ...rest } = result;
    const cut = result.cut || (result.rows?.length ?? 0) > AGENT_ROWS;
    return { ...rest, rows: result.rows?.slice(0, AGENT_ROWS) ?? null, ...(cut ? { cut } : {}), sample: result.rows?.length ? null : result.sample };
  }

  /** An agent adds or changes a widget. Its query is tried first, so that no broken widget lands on the person's dashboard. */
  async agentSaveWidget(workspace: string, connectionId: string, value: Omit<WidgetContent, 'vendor'>, id?: string): Promise<AgentWidget> {
    const { vendor, connection } = await this.agentConnection(workspace, connectionId);
    const content = await this.checkWidget({ ...value, vendor: vendor.view.id });
    if (id !== undefined) await this.readWidget(workspace, id);
    const { sample: _sample, data: _data, ...tried } = await this.once(vendor, connection, content.query, 24, content.shape, 4000, content.draw);
    if (tried.problem) throw new DashboardError(`Nothing was saved. ${tried.problem.message}`);
    if (tried.rows?.length && tried.rows.every((row) => Object.values(row).every((cell) => cell === null))) {
      throw new DashboardError('Nothing was saved. The columns found nothing in the answer: check "rows" and "columns" with dashboard_query.');
    }
    const widget = await this.saveWidget(workspace, content, id);
    await this.oneAtATime(async () => {
      const permissions = await this.readPermissions();
      if (!this.agentsOf(permissions, workspace).includes(connectionId)) return;
      permissions.allowed[allowedKey(workspace, widget.id)] = { digest: widgetDigest(vendor, widget), connection: connectionId, at: new Date(this.now()).toISOString(), agent: true };
      await this.writePermissions(permissions);
    });
    return { widget, result: { ...tried, rows: tried.rows?.slice(0, 20) ?? null } };
  }

  /** The widgets with their numbers. A widget on a connection that is not shared with agents says so instead. */
  async agentWidgets(workspace: string, range: DashboardRange, only?: string): Promise<AgentWidget[]> {
    const [{ widgets }, permissions] = await Promise.all([this.view(workspace), this.readPermissions()]);
    const may = this.agentsOf(permissions, workspace);
    if (only !== undefined && !widgets.some((w) => w.widget.id === only)) throw new DashboardError('That widget is gone.', 'missing');
    return Promise.all(widgets.filter((w) => only === undefined || w.widget.id === only).map(async ({ widget, allowed, connection }) => {
      if (!connection || !may.includes(connection)) return { widget, result: problem('not-allowed', 'The person has not let agents read with this connection.') };
      if (!allowed) return { widget, result: problem('not-allowed', 'The person has not allowed this query yet.') };
      const result = await this.run(workspace, widget.id, range);
      return (result.rows?.length ?? 0) > AGENT_ROWS ? { widget, result: { ...result, rows: result.rows!.slice(0, AGENT_ROWS), cut: true } } : { widget, result };
    }));
  }

  // ---- Widgets

  async view(workspace: string): Promise<DashboardView> {
    const folder = await this.widgetFolder(workspace);
    const [{ vendors }, connections, permissions, names] = await Promise.all([this.loadVendors(), this.connections(), this.readPermissions(), listJson(folder)]);
    const view: DashboardView = { widgets: [], agents: this.agentsOf(permissions, workspace), broken: [] };
    for (const name of names) {
      try {
        const widget = await this.readWidget(workspace, name.slice(0, -'.json'.length));
        const digest = widgetDigest(vendors.get(widget.vendor), widget);
        const mine = connections.filter((c) => c.vendor === widget.vendor && !c.outdated);
        const given = this.standing(permissions, workspace, widget.id);
        const usable = given?.digest === digest && mine.some((c) => c.id === given.connection);
        view.widgets.push({ widget, digest, allowed: usable, connection: usable ? given.connection : mine.length === 1 ? mine[0]!.id : null });
      } catch (error) { view.broken.push({ file: `dashboard/widgets/${name}`, message: whatIsWrong(error) }); }
    }
    return view;
  }

  async saveWidget(workspace: string, value: unknown, id?: string): Promise<Widget> {
    return this.writeWidget(workspace, await this.checkWidget(value), id);
  }

  /** Checks the widgets of a file from someone else, also for vendors that only the file describes. A query for a vendor nobody describes cannot run. */
  async checkShared(widgets: WidgetContent[], described: LoadedVendor[]): Promise<void> {
    const { vendors } = await this.loadVendors();
    for (const widget of widgets) {
      try {
        await this.readContent(widget);
        const vendor = vendors.get(widget.vendor) ?? described.find((v) => v.view.id === widget.vendor);
        const wrong = vendor && queryProblem(vendor.description, widget.query);
        if (wrong) throw new DashboardError(wrong);
      } catch (error) { throw new DashboardError(`${widget.title}: ${whatIsWrong(error)}`); }
    }
  }

  /** Saves a widget that `checkShared` let through. Nobody has allowed its query, so it does not run before the person looks at it. */
  async saveShared(root: string, widget: WidgetContent): Promise<Widget> {
    return this.writeWidget(root, widget);
  }

  /** The descriptions of the person's own vendors, which someone else does not have. */
  async ownDescriptions(ids: string[]): Promise<LoadedVendor[]> {
    const { vendors } = await this.loadVendors();
    return ids.flatMap((id) => { const vendor = vendors.get(id); return vendor && !vendor.view.builtIn ? [vendor] : []; });
  }

  /** Looks for what belongs to this person in a text that leaves this computer: one of their keys, or what they filled in to connect. */
  async privateIn(text: string): Promise<{ key: string | null; filledIn: { connection: string; value: string }[] }> {
    const holds = (value: string) => value !== '' && [value, encodeURIComponent(value)].some((form) => text.includes(JSON.stringify(form).slice(1, -1)));
    const saved = await this.readConnections();
    const keyOf = ({ key }: SavedConnection) => (key.from === 'saved' ? key.value : key.from === 'env' ? this.env[key.name]?.trim() : undefined) ?? '';
    return {
      key: saved.find((c) => holds(keyOf(c)))?.name ?? null,
      filledIn: saved.flatMap((c) => Object.values(c.fields).filter((value) => value.length >= 6 && holds(value)).map((value) => ({ connection: c.name, value }))),
    };
  }

  private async writeWidget(workspace: string, content: WidgetContent, id?: string): Promise<Widget> {
    return this.oneAtATime(async () => {
      const folder = await this.widgetFolder(workspace);
      const slug = content.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'widget';
      const used = id === undefined ? await listJson(folder) : [];
      const chosen = id === undefined ? (used.includes(`${slug}.json`) ? `${slug}-${randomUUID().slice(0, 8)}` : slug) : this.widgetId(id);
      if (savedSize(content) > MAX_FILE) throw new DashboardError('This widget is too large to save. Shorten its query or its code.');
      await atomicWriteJson(path.join(folder, `${chosen}.json`), content);
      return { ...content, id: chosen };
    });
  }

  /** The person picks ready-made widgets of a source they connected. What each one reads comes with the vendor's description. */
  async addStarters(root: string, connectionId: string, only?: string[]): Promise<Widget[]> {
    const { vendor } = await this.usableConnection(connectionId);
    const made: Widget[] = [];
    for (const starter of this.starters(vendor, only)) {
      const widget = await this.saveWidget(root, starter);
      await this.allow(root, widget.id, widgetDigest(vendor, widget), connectionId);
      made.push(widget);
    }
    return made;
  }

  /** The same for an agent, which may only do it with a connection it can read with. */
  async agentAddStarters(root: string, connectionId: string, only: string[]): Promise<AgentWidget[]> {
    const { vendor } = await this.agentConnection(root, connectionId);
    const made: AgentWidget[] = [];
    for (const { vendor: _vendor, ...starter } of this.starters(vendor, only)) made.push(await this.agentSaveWidget(root, connectionId, starter));
    return made;
  }

  private starters(vendor: LoadedVendor, only?: string[]): WidgetContent[] {
    const { starters, name, id } = vendor.view;
    const missing = only?.find((wanted) => !starters.some((s) => s.id === wanted));
    if (missing !== undefined) throw new DashboardError(`${name} has no ready-made widget "${missing}". It has: ${starters.map((s) => s.id).join(', ') || 'none'}.`);
    return starters.filter((s) => !only || only.includes(s.id)).map(({ id: _id, description: _description, ...content }) => ({ ...content, vendor: id }));
  }

  /** Forgets every permission for the widgets of a dashboard that is gone. */
  async forget(root: string): Promise<void> {
    await this.oneAtATime(async () => {
      const permissions = await this.readPermissions();
      for (const key of Object.keys(permissions.allowed)) if (key.startsWith(allowedKey(root, ''))) delete permissions.allowed[key];
      await this.writePermissions(permissions);
    });
  }

  async removeWidget(workspace: string, id: string): Promise<void> {
    await this.oneAtATime(async () => {
      const file = path.join(await this.widgetFolder(workspace), `${this.widgetId(id)}.json`);
      try { await fs.unlink(file); }
      catch (error) { throw (error as NodeJS.ErrnoException).code === 'ENOENT' ? new DashboardError('That widget is already gone.', 'missing') : error; }
      const permissions = await this.readPermissions();
      delete permissions.allowed[allowedKey(workspace, id)];
      await this.writePermissions(permissions);
    });
  }

  /** The person allows the query they were shown (`digest`) with one of their connections. */
  async allow(workspace: string, id: string, digest: string, connection: string): Promise<void> {
    await this.oneAtATime(async () => {
      const [{ vendors }, widget, connections] = await Promise.all([this.loadVendors(), this.readWidget(workspace, id), this.connections()]);
      if (widgetDigest(vendors.get(widget.vendor), widget) !== digest) throw new DashboardError('The widget changed while you were looking at it. Look at its query again.', 'changed');
      if (!connections.some((c) => c.id === connection && c.vendor === widget.vendor && !c.outdated)) throw new DashboardError('Connect the vendor first.');
      const permissions = await this.readPermissions();
      permissions.allowed[allowedKey(workspace, id)] = { digest, connection, at: new Date(this.now()).toISOString() };
      await this.writePermissions(permissions);
    });
  }

  /** Runs a draft because the person pressed Run. For screens only: an agent must never be able to call this. */
  async preview(value: unknown, connectionId: string, range: DashboardRange): Promise<QueryPreview> {
    const content = await this.checkWidget(value);
    const vendor = (await this.loadVendors()).vendors.get(content.vendor)!;
    const connection = (await this.readConnections()).find((c) => c.id === connectionId && c.vendor === content.vendor);
    if (!connection || connection.vendorDigest !== vendor.view.digest) return { ...problem('not-connected', `Connect ${vendor.view.name} first.`), sample: null };
    return shown(await this.once(vendor, connection, content.query, range, content.shape, 4000, content.draw));
  }

  /** A widget's answer: a kept one while it is fresh, else a new one. Widgets with the same query share it. `fresh` is the person's Refresh. */
  async run(workspace: string, id: string, range: DashboardRange, fresh = false): Promise<WidgetResult> {
    let widget: Widget;
    try { widget = await this.readWidget(workspace, id); }
    catch (error) {
      if (error instanceof DashboardError && error.kind === 'missing') throw error;
      return problem('invalid', whatIsWrong(error));
    }
    const [{ vendors }, connections, permissions] = await Promise.all([this.loadVendors(), this.readConnections(), this.readPermissions()]);
    const vendor = vendors.get(widget.vendor);
    if (!vendor) return problem('no-vendor', `This computer has no description of "${widget.vendor}".`);
    const mine = connections.filter((c) => c.vendor === widget.vendor && c.vendorDigest === vendor.view.digest);
    if (!mine.length) return problem('not-connected', `Connect your own ${vendor.view.name} to see this widget.`);
    const given = this.standing(permissions, workspace, id);
    const connection = mine.find((c) => c.id === given?.connection);
    if (!given || !connection || given.digest !== widgetDigest(vendor, widget)) return problem('not-allowed', 'Look at what this widget reads, and allow it.');

    const key = sha256([given.digest, connection.id, connection.stamp, range]);
    const kept: Remembered = this.answers.get(key) ?? { nextAt: 0 };
    this.answers.delete(key);
    this.answers.set(key, kept);
    // After "too many requests" a Refresh waits too: asking again only makes the wait longer.
    const due = this.now() >= kept.nextAt || (fresh && kept.problem?.kind !== 'limited');
    if (due || kept.running) {
      kept.running ??= this.refresh(kept, vendor, connection, widget, range).finally(() => { kept.running = undefined; });
      await kept.running;
    }
    this.forgetOldest(kept);
    return {
      ...(kept.answer ? { ...shapeRows(kept.answer.data, widget.shape, widget.draw), at: new Date(kept.answer.at).toISOString() } : { rows: null, at: null }),
      ...(kept.problem ? { problem: kept.problem } : {}),
    };
  }

  // ---- Inside

  private forgetOldest(keep: Remembered): void {
    let size = 0;
    for (const { answer } of this.answers.values()) size += answer?.size ?? 0;
    for (const [key, entry] of this.answers) {
      if (this.answers.size <= KEPT_ANSWERS && size <= KEPT_SIZE) break;
      if (entry.running || entry === keep) continue;
      size -= entry.answer?.size ?? 0;
      this.answers.delete(key);
    }
  }

  private isBoard(root: string): boolean {
    return path.dirname(path.resolve(root)) === path.resolve(this.home, 'boards');
  }
  /** The app's own dashboards share one switch for each connection. A workspace has its own. */
  private agentsKey(root: string): string {
    const at = path.resolve(root), boards = path.resolve(this.home, 'boards');
    return path.dirname(at) === boards ? boards : at;
  }
  private agentsOf(permissions: Permissions, root: string): string[] { return permissions.agents[this.agentsKey(root)] ?? []; }
  /** The permission for a widget's query. One that an agent's query got ends when the person stops the agents. */
  private standing(permissions: Permissions, root: string, id: string): Permissions['allowed'][string] | undefined {
    const given = permissions.allowed[allowedKey(root, id)];
    return given?.agent && !this.agentsOf(permissions, root).includes(given.connection) ? undefined : given;
  }

  private async usableConnection(id: string): Promise<{ vendor: LoadedVendor; connection: SavedConnection }> {
    const [{ vendors }, saved] = await Promise.all([this.loadVendors(), this.readConnections()]);
    const connection = saved.find((c) => c.id === id);
    const vendor = connection && vendors.get(connection.vendor);
    if (!connection || !vendor) throw new DashboardError('That connection is gone.', 'missing');
    if (connection.vendorDigest !== vendor.view.digest) throw new DashboardError('That connection must be made again: the description of the vendor changed.');
    return { vendor, connection };
  }

  private mayWriteQueries({ vendor }: { vendor: LoadedVendor }): void {
    if (!vendor.view.agentsMayRead) {
      throw new DashboardError(`The description of ${vendor.view.name} does not say that its queries only read, so agents cannot use it.`);
    }
  }

  private async agentConnection(workspace: string, id: string): Promise<{ vendor: LoadedVendor; connection: SavedConnection }> {
    if (!this.agentsOf(await this.readPermissions(), workspace).includes(id)) {
      throw new DashboardError(
        this.isBoard(workspace)
          ? 'The person has not let agents read with that connection on Dashboards. Ask them to switch it on under Dashboards, Sources, or use dashboard_ask_source.'
          : 'The person has not let agents in this workspace read with that connection. Ask them to switch it on under Insights, Data connections.',
      );
    }
    const found = await this.usableConnection(id);
    this.mayWriteQueries(found);
    return found;
  }

  private async refresh(kept: Remembered, vendor: LoadedVendor, connection: SavedConnection, widget: Widget, range: DashboardRange): Promise<void> {
    const outcome = await this.ask(vendor, connection, widget.query, range);
    const now = this.now();
    if ('data' in outcome) {
      kept.answer = { data: outcome.data, at: now, size: outcome.size };
      kept.problem = undefined;
      kept.nextAt = now + widget.everyMinutes * 60_000;
      return;
    }
    const wait = Math.min(Math.max(outcome.waitMs ?? 60_000, 60_000), 24 * 3_600_000);
    kept.nextAt = now + wait;
    kept.problem = { kind: outcome.kind, message: outcome.message, retryAt: new Date(kept.nextAt).toISOString() };
  }

  private async once(vendor: LoadedVendor, connection: SavedConnection, query: string, range: DashboardRange, shape: WidgetShape, sample = 4000, draw?: WidgetDrawing): Promise<QueryPreview & { data?: unknown }> {
    const outcome = await this.ask(vendor, connection, query, range);
    if (!('data' in outcome)) return { ...problem(outcome.kind, outcome.message), sample: null };
    return { data: outcome.data, ...shapeRows(outcome.data, shape, draw), at: new Date(this.now()).toISOString(), sample: (JSON.stringify(outcome.data, null, 2) ?? '').slice(0, sample) };
  }

  private async ask(vendor: LoadedVendor, connection: SavedConnection, query: string, hours: DashboardRange): Promise<{ data: unknown; size: number } | { kind: DashboardProblem; message: string; waitMs?: number }> {
    const wait = (this.paused.get(connection.stamp) ?? 0) - this.now();
    if (wait > 0) return { kind: 'limited', message: `${vendor.view.name} allows no more requests for now.`, waitMs: wait };
    const { signIn } = vendor.description;
    const headers: Record<string, string> = {};
    const key = connection.key.from === 'saved' ? connection.key.value : connection.key.from === 'env' ? this.env[connection.key.name]?.trim() : undefined;
    if (connection.key.from === 'env' && !key) return { kind: 'key-refused', message: `The environment variable ${connection.key.name} is empty. Set it, and start ContextSpace again.` };
    if (key && signIn.kind === 'bearer') headers.authorization = `Bearer ${key}`;
    if (key && signIn.kind === 'header') headers[signIn.header!.toLowerCase()] = key;
    const clean = (text: string) => (key ? text.split(key).join('•••') : text).replace(/\s+/g, ' ').trim().slice(0, 300);
    const refused = queryProblem(vendor.description, query);
    if (refused) return { kind: 'invalid', message: refused };

    let answer: VendorAnswer;
    try {
      // Whole minutes: widgets that are drawn together ask for the same time.
      const until = new Date(Math.floor(this.now() / 60_000) * 60_000);
      const built = buildRequest(vendor.description, query, connection.fields, { since: new Date(until.getTime() - hours * 3_600_000), until });
      answer = await this.send({ origin: connection.origin, ...built, headers, allowPrivate: connection.allowPrivate });
    } catch (error) {
      if (error instanceof AddressBlockedError) return { kind: 'address-blocked', message: error.message };
      return { kind: 'unreachable', message: clean(`${vendor.view.name} could not be reached. ${error instanceof Error ? error.message : ''}`) };
    }
    const { status, headers: got } = answer;
    if (status === 429 || (status === 403 && (got['x-ratelimit-remaining'] === '0' || got['retry-after']))) {
      const waitMs = this.waitFor(got);
      this.paused.set(connection.stamp, this.now() + Math.min(Math.max(waitMs ?? 60_000, 60_000), 24 * 3_600_000));
      return { kind: 'limited', message: `${vendor.view.name} allows no more requests for now.`, waitMs };
    }
    let data: unknown;
    let readable = true;
    // Some services send back the headers they got. The key must not reach a widget or an agent that way.
    try { data = withoutKey(JSON.parse(answer.text), key); } catch { readable = false; }
    const said = readable ? firstMessage(data, vendor.description.errorsAt) : null;
    if (status === 401 || status === 403) return { kind: 'key-refused', message: clean(`${vendor.view.name} refused the key. ${said ?? 'It may have expired, or may not be allowed to read this.'}`) };
    if (status >= 300 && status < 400) return { kind: 'vendor-error', message: `${vendor.view.name} sends this address on to another one, which is not followed.` };
    if (status === 404) return { kind: 'vendor-error', message: `${vendor.view.name} found nothing there. Check the names you filled in and the query. Something private can also look missing without the right key.` };
    if (status < 200 || status >= 300) return { kind: 'vendor-error', message: clean(`${vendor.view.name} answered with error ${status}. ${said ?? ''}`) };
    if (!readable) return { kind: 'vendor-error', message: `${vendor.view.name} did not answer with JSON.` };
    const errors = vendor.description.errorsAt ? readPath(data, vendor.description.errorsAt) : undefined;
    if (Array.isArray(errors) ? errors.length : errors) return { kind: 'vendor-error', message: clean(`${vendor.view.name} could not answer the query. ${said ?? ''}`) };
    return { data, size: answer.text.length };
  }

  private waitFor(headers: VendorAnswer['headers']): number | undefined {
    const after = headers['retry-after'];
    if (after) return /^\d+$/.test(after) ? Number(after) * 1000 : Date.parse(after) - this.now() || undefined;
    const reset = Number(headers['x-ratelimit-reset']);
    // Seconds since 1970 at some vendors, seconds from now at others.
    return reset > 0 ? (reset > 1_000_000_000 ? reset * 1000 - this.now() : reset * 1000) : undefined;
  }

  private async readInput(value: unknown, candidateVendor?: unknown): Promise<{ connection: SavedConnection; vendor: LoadedVendor; test: string; saveVendor?: unknown }> {
    const input: ConnectionInput = await this.asked(() => inputSchema.parse(value));
    const existing = (await this.loadVendors()).vendors.get(input.vendor);
    let vendor: LoadedVendor;
    let saveVendor: unknown;
    if (existing) {
      vendor = existing;
    } else if (candidateVendor !== undefined) {
      const candidate = await this.asked(() => readVendor(candidateVendor, false));
      if (candidate.view.id !== input.vendor) throw new DashboardError('There is no such vendor.', 'missing');
      vendor = candidate;
      saveVendor = candidate.description;
    } else {
      throw new DashboardError('There is no such vendor.', 'missing');
    }
    const { addresses, fields: wanted, signIn } = vendor.description;
    const origin = cleanOrigin(input.origin);
    if (!origin) throw new DashboardError('Write only the start of the address, such as https://api.example.com.');
    if (addresses.length && !addresses.some((a) => a.origin === origin)) throw new DashboardError(`That is not an address of ${vendor.view.name}.`);
    const fields: Record<string, string> = {};
    for (const field of wanted) {
      const given = input.fields[field.id];
      if (!given) throw new DashboardError(`Fill in ${field.label}.`);
      if (field.as === 'number' && !/^\d{1,15}$/.test(given)) throw new DashboardError(`${field.label} is a number.`);
      fields[field.id] = given;
    }
    const before = input.id ? (await this.readConnections()).find((c) => c.id === input.id) : undefined;
    if (input.id && before?.vendor !== input.vendor) throw new DashboardError('That connection is gone.', 'missing');
    // A kept key only goes where it went before: a new address or a changed description needs the key again.
    const keeps = before && before.origin === origin && before.vendorDigest === vendor.view.digest;
    if (!input.key && before && !keeps && before.key.from !== 'none') throw new DashboardError('The address or the vendor changed. Give the key again.');
    const key = input.key ?? before?.key ?? { from: 'none' as const };
    if (key.from === 'none' && signIn.kind !== 'none' && !signIn.optional) throw new DashboardError(`Give the ${signIn.label ?? 'key'}.`);
    if (key.from !== 'none' && signIn.kind === 'none') throw new DashboardError(`${vendor.view.name} takes no key.`);
    const parsed = keySchema.parse(key);
    return {
      vendor,
      saveVendor,
      test: input.test ?? vendor.description.test,
      connection: { id: input.id ?? `c-${randomUUID()}`, vendor: input.vendor, vendorDigest: vendor.view.digest, name: input.name, origin, fields, key: parsed, allowPrivate: input.allowPrivate ?? false, stamp: randomUUID() },
    };
  }

  private async checkWidget(value: unknown): Promise<WidgetContent> {
    const content = await this.readContent(value);
    const vendor = (await this.loadVendors()).vendors.get(content.vendor);
    if (!vendor) throw new DashboardError('There is no such vendor on this computer.', 'missing');
    const wrong = queryProblem(vendor.description, content.query);
    if (wrong) throw new DashboardError(wrong);
    return content;
  }

  private async readContent(value: unknown): Promise<WidgetContent> {
    const content = await this.asked(() => widgetSchema.parse(value));
    const { draw, shape } = content;
    for (const name of [draw.label, draw.value]) if (name && !Object.hasOwn(shape.columns, name)) throw new DashboardError(`There is no column "${name}".`);
    if (draw.kind === 'code' && !draw.code) throw new DashboardError('Write the code that draws the widget.');
    if (draw.kind !== 'table' && draw.kind !== 'code' && !draw.value && !draw.formula) throw new DashboardError('Choose the column to show, or write a formula.');
    return content;
  }

  private async readWidget(workspace: string, id: string): Promise<Widget> {
    const file = path.join(await this.widgetFolder(workspace), `${this.widgetId(id)}.json`);
    const value = await readJsonFile(file);
    if (value === undefined) throw new DashboardError('That widget is gone.', 'missing');
    return { ...widgetSchema.parse(value), id };
  }

  private widgetId(id: string): string {
    if (!idSchema.safeParse(id).success) throw new DashboardError('That is not the name of a widget.');
    return id;
  }

  private async widgetFolder(workspace: string): Promise<string> {
    const folder = path.join(workspace, 'dashboard', 'widgets');
    await assertNoLinkedPathComponents(workspace, folder);
    return folder;
  }

  private get vendorFolder(): string { return path.join(this.home, 'vendors'); }
  private get connectionsPath(): string { return path.join(this.home, 'connections.json'); }
  private get allowedPath(): string { return path.join(this.home, 'allowed.json'); }
  private loadVendors() { return loadVendors(this.vendorFolder); }

  /** A damaged file is an error and not an empty list: the next save would otherwise throw every key away. */
  private async readConnections(): Promise<SavedConnection[]> {
    try {
      const value = await readJsonFile(this.connectionsPath);
      return value === undefined ? [] : connectionsFile.parse(value).connections;
    } catch {
      // The reason is left out: a JSON error quotes the file, and the file holds keys.
      throw new Error(`Your saved connections cannot be read. Repair or move this file: ${this.connectionsPath}`);
    }
  }
  private async writeConnections(connections: SavedConnection[]): Promise<void> {
    // A larger file could not be read again, and then no connection could be removed either.
    if (savedSize({ version: 1, connections }) > MAX_FILE) throw new DashboardError('There is no room for this connection. Remove one you no longer use, or keep its key in an environment variable.');
    await fs.mkdir(this.home, { recursive: true, mode: 0o700 });
    await atomicWriteFile(this.connectionsPath, `${JSON.stringify({ version: 1, connections }, null, 2)}\n`, undefined, { mode: 0o600 });
  }
  private async readPermissions(): Promise<Permissions> {
    const value = await readJsonFile(this.allowedPath, MAX_PERMISSIONS);
    return value === undefined ? { version: 1, allowed: {}, agents: {} } : allowedFile.parse(value);
  }

  private async writePermissions(permissions: Permissions): Promise<void> {
    if (savedSize(permissions) > MAX_PERMISSIONS) throw new DashboardError('There is no room for another permission. Remove widgets you no longer use.');
    await atomicWriteJson(this.allowedPath, permissions);
  }

  private async asked<T>(read: () => T | Promise<T>): Promise<T> {
    try { return await read(); } catch (error) { throw new DashboardError(whatIsWrong(error)); }
  }
  /** Also across programs: an agent's tools run beside the app and write the same files. */
  oneAtATime<T>(work: () => Promise<T>): Promise<T> {
    const locked = async () => {
      const release = await acquireLock(path.join(this.home, 'write.lock'), { staleMs: 30_000, timeoutMs: 10_000, timeoutMessage: 'Your dashboard settings are being saved elsewhere. Try again.' });
      try { return await work(); } finally { await release(); }
    };
    const next = this.writing.then(locked, locked);
    this.writing = next.catch(() => {});
    return next;
  }
}

/** What the person allows: this query, sent the way this description says. How it is drawn is not part of it. */
const widgetDigest = (vendor: LoadedVendor | undefined, widget: Widget): string => sha256([vendor?.view.digest ?? null, widget.vendor, widget.query]);
const allowedKey = (workspace: string, id: string): string => `${path.resolve(workspace)}\n${id}`;
/** Without the whole answer, which is only for working out a suggestion. */
const shown = ({ data: _data, ...preview }: QueryPreview & { data?: unknown }): QueryPreview => preview;
const problem = (kind: DashboardProblem, message: string): WidgetResult => ({ rows: null, at: null, problem: { kind, message } });

/** The same answer with the key masked, also in names. */
function withoutKey(value: unknown, key: string | undefined): unknown {
  if (!key) return value;
  if (typeof value === 'string') return value.split(key).join('•••');
  if (Array.isArray(value)) return value.map((item) => withoutKey(item, key));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([name, inner]) => [name.split(key).join('•••'), withoutKey(inner, key)]));
}

/** The first message in an error answer, in the few places vendors put it. */
function firstMessage(data: unknown, errorsAt?: string): string | null {
  for (const at of [errorsAt && `${errorsAt}.0.message`, 'errors.0.message', 'error.message', 'message', 'error']) {
    const found = at ? readPath(data, at) : undefined;
    if (typeof found === 'string' && found) return found;
  }
  return null;
}
