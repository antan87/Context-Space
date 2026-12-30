/**
 * @module core/plan/roads-app
 * The roads for the app: read from the workspace database, and answered by the person.
 *
 * Each workspace keeps its {@link RoadLog} in memory with the last change it has read, so a read after a change parses that change and
 * not the history again. The log holds nothing the database does not: it is dropped when another database takes its place.
 */

import { answerHeld, beginImmediate, commitTransaction, getRevision, readAskFirst, readDbId, readHeld, writeAskFirst, WorkspaceDbError, type AskFirst, type BatchResult, type ChangedRow, type HeldChange, type Op, type WorkspaceDb } from '../workspace-db/index.js';
import { readAppDb, storeOf } from '../database/workspace-db-app.js';
import { runCustomDbWrite, runDbWrite, type CustomDbWriter } from '../database/workspace-db-write.js';
import { PlanDbChangeError } from './plan-db-app.js';
import { ROADS_READER, emptyLog, foldChanges, roadsView, stepActors, type LoggedChange, type RoadBlock, type RoadLog, type RoadsRecord } from './roads.js';
import type { PlanStepActorsResponse } from '../../shared/goal.js';
import type { RoadSurprise, RoadsView } from '../../shared/roads.js';

const DAY = 86_400_000;
/** A little more than the history keeps in full, so an answer is never forgotten while its change is still there. */
const KNOWN_DAYS = 60;
const LOGS_KEPT = 12;

const logs = new Map<string, { dbId: string; log: RoadLog }>();

function logOf(root: string, dbId: string): RoadLog {
  const held = logs.get(root);
  const entry = held?.dbId === dbId ? held : { dbId, log: emptyLog() };
  logs.delete(root);
  logs.set(root, entry);
  if (logs.size > LOGS_KEPT) logs.delete(logs.keys().next().value!);
  return entry.log;
}

function readRecord(view: WorkspaceDb): RoadsRecord {
  const row = view.sqlite.prepare('SELECT seen FROM seen WHERE reader = ?').get(ROADS_READER) as { seen: string } | undefined;
  if (!row) return {};
  try {
    const value = JSON.parse(row.seen) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value) ? value as RoadsRecord : {};
  } catch { return {}; }
}

interface Read { dbId: string; revision: number; log: RoadLog; record: RoadsRecord; askFirst: AskFirst[]; held: HeldChange[]; blocks: RoadBlock[]; changes: LoggedChange[] }

function read(view: WorkspaceDb, root: string): Read {
  const { dbId, revision } = getRevision(view);
  // The log these changes go on from. It goes along with them: by the time the read has ended, the map may hold another one.
  const log = logOf(root, dbId);
  // Only changes that touched the plan's items or Now are parsed; moving cards around the Board leaves no road.
  const changes = view.sqlite.prepare(`SELECT seq, at, by, kind, rows FROM changes
    WHERE seq > ? AND kind IN ('batch', 'undo') AND (instr(rows, '"table":"blocks"') > 0 OR instr(rows, '"table":"now"') > 0) ORDER BY seq`)
    .all(log.seq) as unknown as LoggedChange[];
  const blocks = view.sqlite.prepare(`SELECT id, kind, parent_id AS parentId, checkpoint_id AS goal, name, detail, done, created_at AS createdAt,
    created_by AS createdBy, updated_at AS updatedAt FROM blocks WHERE kind IN ('checkpoint', 'step', 'decision') ORDER BY ord, id`)
    .all() as unknown as Array<Omit<RoadBlock, 'done' | 'name'> & { done: number; name: string | null }>;
  return { dbId, revision, log, record: readRecord(view), askFirst: readAskFirst(view.sqlite), held: readHeld(view.sqlite), changes, blocks: blocks.map((b) => ({ ...b, name: b.name ?? '', done: b.done === 1 })) };
}

async function readRoads(root: string): Promise<Read> {
  const got = await readAppDb(root, (view) => read(view, root));
  // Folded after the read has ended: a read that has to start over must not leave half a change in the log.
  foldChanges(got.log, got.changes);
  return got;
}

async function viewOf(root: string, now: number): Promise<{ view: RoadsView; read: Read }> {
  const got = await readRoads(root);
  return { view: roadsView({ ...got, now }), read: got };
}

/** Who did each step, in every goal. A plan that is still a file keeps no such history. */
export async function stepActorsForApp(root: string, now = Date.now()): Promise<PlanStepActorsResponse> {
  if (storeOf(root) !== 'database') return { steps: {} };
  const { log, blocks } = await readRoads(root);
  return { steps: stepActors(log, blocks, now) };
}

export const roadsForApp = async (root: string, now = Date.now()): Promise<RoadsView> => (await viewOf(root, now)).view;

/** What the person says about the roads: that they know these surprises, what they want to be asked about first, or their answer to that. */
export type RoadsChange =
  | { say: 'known'; dbId: string; at: string; since: string; known: string[]; level: boolean; /** "Fine by me" can be taken back; what was put back in the plan cannot. */ undoable: boolean }
  | { say: 'unknown'; dbId: string; at: string; ids: string[] }
  | { say: 'ask-first'; dbId: string; kinds: AskFirst[] }
  | { say: 'answer'; dbId: string; id: string; yes: boolean };

/** Saves what the person said, in one transaction. Only a yes changes the plan, and says so in what it returns. */
export async function writeRoadsInDb(db: WorkspaceDb, change: RoadsChange): Promise<BatchResult | null> {
  if (change.say === 'answer') return answerHeld(db, change);
  await db.serialize(async () => {
    await beginImmediate(db);
    try {
      if (change.dbId !== readDbId(db.sqlite)) throw new WorkspaceDbError('replaced', 'The plan was replaced since you read it. Look at the Board again.');
      if (change.say === 'ask-first') writeAskFirst(db.sqlite, change.kinds);
      else if (change.say === 'unknown') takeBack(db, change);
      else saveRecord(db, change);
      await commitTransaction(db);
    } catch (error) {
      try { db.sqlite.exec('ROLLBACK'); } catch { /* already ended */ }
      throw error;
    }
  });
  return null;
}

function saveRecord(db: WorkspaceDb, change: Extract<RoadsChange, { say: 'known' }>): void {
  const record = readRecord(db);
  const cutoff = Date.parse(change.at) - KNOWN_DAYS * DAY;
  const known = Object.fromEntries(Object.entries(record.known ?? {}).filter(([, at]) => Date.parse(at) >= cutoff));
  for (const id of change.known) known[id] = change.at;
  const next: RoadsRecord = { since: record.since ?? change.since, known, ...(change.level ? { levelAt: change.at } : record.levelAt ? { levelAt: record.levelAt } : {}),
    ...(change.undoable ? { last: { ids: change.known, ...(record.levelAt ? { levelAt: record.levelAt } : {}) } } : {}) };
  writeRecord(db, change.at, next);
}

/** Takes the latest "Fine by me" back, with the plan it said they know. An older one stays: later answers were given on top of it. */
function takeBack(db: WorkspaceDb, change: Extract<RoadsChange, { say: 'unknown' }>): void {
  const { last, levelAt: _levelled, ...record } = readRecord(db);
  if (!last || !last.ids.every((id) => change.ids.includes(id))) {
    throw new WorkspaceDbError('rev_conflict', 'Something else was answered since, so this can no longer be undone.');
  }
  const gone = new Set(last.ids);
  const known = Object.fromEntries(Object.entries(record.known ?? {}).filter(([id]) => !gone.has(id)));
  writeRecord(db, change.at, { ...record, known, ...(last.levelAt ? { levelAt: last.levelAt } : {}) });
}

function writeRecord(db: WorkspaceDb, at: string, record: RoadsRecord): void {
  db.sqlite.prepare(`INSERT INTO seen(reader, at, seen, pending) VALUES (?, ?, ?, '[]')
    ON CONFLICT(reader) DO UPDATE SET at = excluded.at, seen = excluded.seen`).run(ROADS_READER, at, JSON.stringify(record));
}

const ROADS_DB_WRITER: CustomDbWriter<RoadsChange, BatchResult | null> = {
  run: writeRoadsInDb,
  worker: { module: 'plan/roads-app.js', exportName: 'writeRoadsInDb' },
  mutates: true,
  publishExports: 'on-ok',
};

async function saveKnown(root: string, view: RoadsView, ids: string[], now: number, undoable: boolean): Promise<RoadsView> {
  const left = view.surprises.filter((s) => !ids.includes(s.id));
  await runCustomDbWrite(root, ROADS_DB_WRITER, { say: 'known', dbId: view.dbId, at: new Date(now).toISOString(), since: view.from, known: ids, level: left.length === 0, undoable });
  return roadsForApp(root, now);
}

const changedMeanwhile = (what: string) => new PlanDbChangeError(what, 409, 'db_changed');

/** "Fine by me": the person knows these now. An id that is not there any more is passed over, so a double press is harmless. */
export async function knowSurprises(root: string, input: { dbId: string; ids: string[] }, now = Date.now()): Promise<RoadsView> {
  const { view } = await viewOf(root, now);
  if (view.dbId !== input.dbId) throw changedMeanwhile('The plan was replaced since you read it. Look at the Board again.');
  const open = new Set(view.surprises.map((s) => s.id));
  const ids = input.ids.filter((id) => open.has(id));
  return ids.length ? saveKnown(root, view, ids, now, true) : view;
}

/** Undo of the latest "Fine by me": the person is asked about these again. */
export async function unknowSurprises(root: string, input: { dbId: string; ids: string[] }, now = Date.now()): Promise<RoadsView> {
  await runCustomDbWrite(root, ROADS_DB_WRITER, { say: 'unknown', at: new Date(now).toISOString(), ...input });
  return roadsForApp(root, now);
}

/** "Ask me first": from now on the app holds these kinds of change until an agent has the person's answer. */
export async function askFirst(root: string, input: { dbId: string; kinds: AskFirst[] }, now = Date.now()): Promise<RoadsView> {
  await runCustomDbWrite(root, ROADS_DB_WRITER, { say: 'ask-first', ...input });
  return roadsForApp(root, now);
}

/** The answer to a change that waits. One that was answered already, in another window say, is passed over. */
export async function answerChange(root: string, input: { dbId: string; id: string; yes: boolean }, now = Date.now()): Promise<RoadsView> {
  const result = await runCustomDbWrite(root, ROADS_DB_WRITER, { say: 'answer', ...input });
  if (result && !result.ok) throw changedMeanwhile('The plan has changed since this was asked, so nothing was done. The agent has to ask again if it still wants it.');
  return roadsForApp(root, now);
}

/** Puts back what an agent changed, as the person: dropped steps return, a rewritten step gets its words again, moved steps go home. */
export async function putBack(root: string, input: { dbId: string; id: string }, now = Date.now()): Promise<RoadsView> {
  const { view, read: got } = await viewOf(root, now);
  if (view.dbId !== input.dbId) throw changedMeanwhile('The plan was replaced since you read it. Look at the Board again.');
  const surprise = view.surprises.find((s) => s.id === input.id);
  if (!surprise) throw changedMeanwhile('This was already answered, or the plan moved on. The roads show what is there now.');
  const ops = await backOps(root, surprise, got.blocks);
  if (!ops.length) throw changedMeanwhile('There is nothing to put back: the plan moved on.');
  const result = await runDbWrite(root, { type: 'batch', ops, options: { by: 'user', ifRevision: got.revision, dbId: got.dbId, requestId: `roads-back:${surprise.id}`.slice(0, 100) } });
  if (!result.ok) throw changedMeanwhile(result.errors[0]?.message ?? 'The plan moved on. Look at the Board again.');
  return saveKnown(root, (await viewOf(root, now)).view, [surprise.id], now, false);
}

async function backOps(root: string, surprise: RoadSurprise, blocks: readonly RoadBlock[]): Promise<Op[]> {
  const here = new Set(blocks.map((b) => b.id));
  if (surprise.back === 'reword') return [{ op: 'reword', id: surprise.items[0]!.id, text: surprise.before!, rev: await revOf(root, surprise.items[0]!.id) }];
  if (surprise.back === 'move') return surprise.items.filter((item) => here.has(item.id)).map((item) => ({ op: 'move', id: item.id, under: surprise.goal }));
  if (surprise.back !== 'restore') return [];
  const seq = Number(surprise.id.split(':')[0]);
  const rows = await readAppDb(root, (view) => (view.sqlite.prepare('SELECT rows FROM changes WHERE seq = ?').get(seq) as { rows: string } | undefined)?.rows);
  if (!rows) return [];
  const gone = (JSON.parse(rows) as ChangedRow[]).filter((r) => r.table === 'blocks' && r.before && !r.after && surprise.items.some((item) => item.id === r.id));
  const back = new Set(gone.map((r) => String(r.id)));
  // The items come back in their order, inside each other as they were, as new items: an id is never used twice.
  return gone.sort((a, b) => Number(a.before!.ord) - Number(b.before!.ord)).map(({ id, before }) => {
    const parent = String(before!.parent_id);
    return {
      op: 'add', kind: before!.kind, text: String(before!.name), as: `back_${String(id)}`, under: back.has(parent) ? `$back_${parent}` : here.has(parent) ? parent : surprise.goal,
      ...(before!.detail ? { detail: dedent(String(before!.detail)) } : {}),
    };
  });
}

const revOf = (root: string, id: string) => readAppDb(root, (view) => Number((view.sqlite.prepare('SELECT rev FROM blocks WHERE id = ?').get(id) as { rev: number } | undefined)?.rev ?? 0));

function dedent(text: string): string {
  const lines = text.split('\n');
  const common = Math.min(...lines.filter((l) => l.trim()).map((l) => /^\s*/.exec(l)![0].length));
  return lines.map((l) => l.slice(common)).join('\n');
}
