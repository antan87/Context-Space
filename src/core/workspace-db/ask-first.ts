/**
 * @module core/workspace-db/ask-first
 * "Ask me first": the kinds of change to the plan the person wants to be asked about. The app holds them, not the agent's memory: a
 * batch that makes one is refused in the transaction it would be saved in, and the ops that make it are kept beside the plan as a
 * question. On a yes the app runs those ops itself, so the yes is a fact and not the agent's word for it; the rest of the batch does not
 * have to wait. A yes in the chat comes back on the op, in the person's words.
 *
 * {@link needsAsking} judges the rows a change records. The same rows are what the history keeps, so how often a rule would have asked
 * last week is counted by the rule itself.
 */

import type { DatabaseSync } from 'node:sqlite';

import { getMeta, setMeta } from './connection.js';
import { REF_KEYS, type Op } from './ops.js';
import { stepMarks } from './plan-text.js';
import type { ChangedRow } from './store.js';

export const ASK_FIRST = ['dropped', 'rewritten', 'moved', 'added'] as const;
export type AskFirst = (typeof ASK_FIRST)[number];
const KEY = 'ask_first';

export function readAskFirst(db: DatabaseSync): AskFirst[] {
  try {
    const value: unknown = JSON.parse(getMeta(db, KEY) ?? '[]');
    return Array.isArray(value) ? ASK_FIRST.filter((kind) => value.includes(kind)) : [];
  } catch { return []; }
}

export function writeAskFirst(db: DatabaseSync, kinds: readonly AskFirst[]): void {
  setMeta(db, KEY, JSON.stringify(ASK_FIRST.filter((kind) => kinds.includes(kind))));
  setMeta(db, SAID_KEY, readAsksSeq(db) + 1);
}

/** The person's yes on the Board has no words of its own. */
export const SAID_ON_BOARD = 'Yes, on the Board';
/** A step an agent wrote is its own to change for as long as a sitting. After that the person may count on it. */
export const SITTING_MS = 8 * 3_600_000;
/** Under this share of the old words left, a step says something else. */
const SAME_WORDS = 0.5;

const wordsIn = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
/** Whether a step still says what it said: enough of its words are left. */
export function saysTheSame(before: string, after: string): boolean {
  if (before === after) return true;
  const was = wordsIn(before);
  if (!was.size) return true;
  const is = wordsIn(after);
  let kept = 0;
  for (const word of was) if (is.has(word)) kept += 1;
  return kept / was.size >= SAME_WORDS;
}

/** One thing to ask about. `after` is what a step would say, or the goal it would go to: its id here, its name in a question that is kept. */
export interface ToAsk { kind: AskFirst; id: string; title: string; goal: string | null; after?: string; why?: string }
type Row = Record<string, unknown>;
const open = (row: Row) => Number(row.done ?? 0) !== 1;
const NOT_AGENTS = new Set(['user', 'import']);

/** What in these rows the person could want to be asked about. `started` says whether work on a goal has begun. */
export function needsAsking(rows: readonly ChangedRow[], { by, at, started }: { by: string; at: string; started: (goal: string) => boolean }): ToAsk[] {
  if (NOT_AGENTS.has(by)) return [];
  const out: ToAsk[] = [];
  const countedOn = (row: Row) => NOT_AGENTS.has(String(row.created_by ?? 'user')) || Date.parse(at) - Date.parse(String(row.created_at)) >= SITTING_MS;
  for (const { table, id, before, after, agreed, why } of rows) {
    if (table !== 'blocks' || agreed) continue;
    const row = (before ?? after)!;
    const isStep = row.kind === 'step';
    if (!isStep && row.kind !== 'decision' && row.kind !== 'checkpoint') continue;
    const title = String(row.name ?? '');
    const goal = row.kind === 'checkpoint' ? String(id) : row.checkpoint_id ? String(row.checkpoint_id) : null;
    const ask = (kind: AskFirst, to?: unknown) => out.push({ kind, id: String(id), title, goal, ...(to === undefined ? {} : { after: String(to) }), ...(why ? { why } : {}) });
    if (!before) {
      if (isStep && goal && started(goal) && !stepMarks(String(after!.detail ?? '')).askedFor) ask('added');
      continue;
    }
    if (!open(before)) continue;
    const reworded = after && isStep && open(after) && !saysTheSame(title, String(after.name ?? ''));
    const moved = after && isStep && open(after) && goal && after.checkpoint_id && after.checkpoint_id !== goal;
    if ((after && !reworded && !moved) || !countedOn(before)) continue;
    if (!after) ask('dropped');
    if (reworded) ask('rewritten', after.name);
    if (moved) ask('moved', after.checkpoint_id);
  }
  return out;
}

// ─── The questions that wait ─────────────────────────────────────────────────

/** The part of a refused batch that makes the change to ask about. */
export interface HeldChange {
  id: string;
  by: string;
  at: string;
  asks: ToAsk[];
  ops: Op[];
  /** Every item it takes out of the plan. */
  takes: string[];
  /** How many of the ops are not what is asked about, but cannot go ahead without it. */
  also: number;
  answer?: { yes: boolean; at: string };
}

const HELD_KEY = 'held_changes';
/** Goes up with every question and answer, so the live feed sees them without reading them. */
const SAID_KEY = 'asks_seq';
const HELD_MS = 7 * 86_400_000;
const TELL_YES_MS = 86_400_000;
const HELD_KEPT = 20;
/** More than this is not kept: the agent asks in the chat then. */
const HELD_SIZE = 20_000;

/** Two asks for the same thing. A new step has another id at every try. */
const itemOf = (ask: ToAsk) => `${ask.kind}:${ask.kind === 'added' ? `${ask.goal}:${ask.title}` : ask.id}`;
const keyOf = (ask: ToAsk) => `${itemOf(ask)}:${ask.after ?? ''}`;

function allHeld(db: DatabaseSync, now: number): HeldChange[] {
  const value = getMeta(db, HELD_KEY);
  if (!value) return [];
  try {
    const held: unknown = JSON.parse(value);
    return Array.isArray(held) ? (held as HeldChange[]).filter((one) => Array.isArray(one?.asks) && Array.isArray(one.ops) && Array.isArray(one.takes) && now - Date.parse(one.answer?.at ?? one.at) < HELD_MS) : [];
  } catch { return []; }
}

function saveHeld(db: DatabaseSync, held: readonly HeldChange[]): void {
  setMeta(db, HELD_KEY, JSON.stringify(held.slice(-HELD_KEPT)));
  setMeta(db, SAID_KEY, readAsksSeq(db) + 1);
}
export const readAsksSeq = (db: DatabaseSync): number => Number(getMeta(db, SAID_KEY) ?? 0);

/** Whether a question still asks what it asked: the item is there, open, in its goal and says the same. */
function stillAsks(db: DatabaseSync, held: HeldChange): boolean {
  const item = db.prepare('SELECT kind, name, done, checkpoint_id AS goal FROM blocks WHERE id = ?');
  const twin = db.prepare("SELECT 1 FROM blocks WHERE checkpoint_id = ? AND kind = 'step' AND name = ?");
  return held.asks.every((ask) => {
    const row = item.get(ask.kind === 'added' ? ask.goal : ask.id) as { kind: string; name: string | null; done: number; goal: string | null } | undefined;
    if (!row || row.done === 1) return false;
    return ask.kind === 'added' ? twin.get(ask.goal, ask.title) === undefined : row.name === ask.title && (row.kind === 'checkpoint' || row.goal === ask.goal);
  });
}

/** The questions that wait for the person, oldest first. */
export const readHeld = (db: DatabaseSync, now = Date.now()): HeldChange[] => allHeld(db, now).filter((one) => !one.answer && stillAsks(db, one));

/**
 * Keeps a question. A newer one from the same agent about the same item takes the older one's place, so an agent that tries again asks
 * once. What the person said no to is not asked again for a week.
 */
export function keepHeld(db: DatabaseSync, change: Omit<HeldChange, 'id' | 'answer'>): { outcome: 'asked' | 'too big' } | { outcome: 'said no'; asks: ToAsk[] } {
  const held = allHeld(db, Date.parse(change.at));
  const refused = new Set(held.filter((one) => one.answer?.yes === false).flatMap((one) => one.asks.map(keyOf)));
  const no = change.asks.filter((ask) => refused.has(keyOf(ask)));
  if (no.length) return { outcome: 'said no', asks: no };
  if (JSON.stringify(change.ops).length > HELD_SIZE) return { outcome: 'too big' };
  const about = new Set(change.asks.map(itemOf));
  const older = held.filter((one) => !one.answer && one.by === change.by && one.asks.some((ask) => about.has(itemOf(ask))));
  const keys = change.asks.map(keyOf).sort().join('\n');
  const id = older.find((one) => one.asks.map(keyOf).sort().join('\n') === keys)?.id ?? `h${readAsksSeq(db) + 1}`;
  saveHeld(db, [...held.filter((one) => !older.includes(one)), { ...change, id }]);
  return { outcome: 'asked' };
}

/** Notes the person's answer, or forgets a question that cannot be answered any more. */
export function closeHeld(db: DatabaseSync, id: string, how: 'yes' | 'no' | 'gone', at: string): void {
  const held = allHeld(db, Date.parse(at));
  saveHeld(db, how === 'gone' ? held.filter((one) => one.id !== id) : held.map((one) => (one.id === id ? { ...one, ops: [], answer: { yes: how === 'yes', at } } : one)));
}

/** They replace all of an item's text, so a note that was written meanwhile would be lost without a word. */
const REPLACES = new Set(['detail', 'block.set', 'section.set']);
/** The ops as they are sent on a yes. It holds for what they do, which {@link doesOnly} checks, and not for the rev the item had then. */
export function opsNow(db: DatabaseSync, held: HeldChange): Op[] {
  const rev = db.prepare('SELECT rev FROM blocks WHERE id = ?');
  return held.ops.map((op) => (op.rev === undefined || REPLACES.has(op.op) ? op : { ...op, rev: (rev.get(String(op.id)) as { rev: number } | undefined)?.rev ?? op.rev }));
}

/** Whether a change does what the person said yes to, and nothing more they should have been asked about. */
export function doesOnly(held: HeldChange, asks: readonly ToAsk[], rows: readonly ChangedRow[]): boolean {
  const keys = new Set(held.asks.map(keyOf));
  const takes = new Set(held.takes);
  return asks.every((ask) => keys.has(keyOf(ask))) && rows.every((row) => row.table !== 'blocks' || row.after !== null || takes.has(String(row.id)));
}

const refsIn = (op: Op) => REF_KEYS.flatMap((key) => (typeof op[key] === 'string' ? [...(op[key] as string).matchAll(/\$([A-Za-z0-9_]+)/g)].map((m) => m[1]!) : []));

/**
 * Which ops of a batch make the changes to ask about, with every op they need or that works on the same item: those cannot go ahead on
 * their own. `above` lists what an item is nested under before the batch, and `madeBy` says which op made a new item.
 */
export function opsThatAsk(ops: readonly Op[], asks: readonly ToAsk[], above: (id: string) => readonly string[], madeBy: ReadonlyMap<string, number>): { waits: number[]; also: number } {
  const takesAlong = (op: Op, id: string) => op.id === id || (typeof op.id === 'string' && above(id).includes(op.id));
  const makes: Record<AskFirst, (op: Op, ask: ToAsk) => boolean> = {
    dropped: (op, ask) => op.op === 'remove' && takesAlong(op, ask.id),
    moved: (op, ask) => op.op === 'move' && takesAlong(op, ask.id),
    rewritten: (op, ask) => (op.op === 'reword' || op.op === 'edit') && op.id === ask.id,
    added: () => false,
  };
  const inside = new Set<number>();
  for (const ask of asks) {
    if (ask.kind === 'added') inside.add(madeBy.get(ask.id)!);
    else ops.forEach((op, i) => { if (makes[ask.kind](op, ask)) inside.add(i); });
  }
  const linked = (a: Op, b: Op) => (typeof a.id === 'string' && a.id === b.id)
    || (typeof a.as === 'string' && refsIn(b).includes(a.as)) || (typeof b.as === 'string' && refsIn(a).includes(b.as))
    || (typeof a.id === 'string' && typeof b.id === 'string' && ((takesIt(a) && above(b.id).includes(a.id)) || (takesIt(b) && above(a.id).includes(b.id))));
  const takesIt = (op: Op) => op.op === 'remove' || op.op === 'move';
  const asking = inside.size;
  for (let grew = true; grew;) {
    grew = false;
    ops.forEach((op, i) => {
      if (!inside.has(i) && [...inside].some((j) => linked(op, ops[j]!))) { inside.add(i); grew = true; }
    });
  }
  return { waits: [...inside].sort((a, b) => a - b), also: inside.size - asking };
}

const WHAT: Record<AskFirst, { before: string; field: string }> = {
  dropped: { before: 'drop an open item from the plan', field: '"agreed"' },
  rewritten: { before: 'change what a step is about', field: '"agreed"' },
  moved: { before: 'move a step to another goal', field: '"agreed"' },
  added: { before: 'add a step to a goal that is being worked on', field: '"askedFor"' },
};

const clip = (text: string) => (text.length > 80 ? `${text.slice(0, 79)}…` : text);

const named = (asks: readonly ToAsk[]) => ASK_FIRST.filter((kind) => asks.some((one) => one.kind === kind)).map((kind) => {
  const items = asks.filter((one) => one.kind === kind);
  return `${WHAT[kind].before}: ${items.slice(0, 5).map((one) => `${kind === 'added' ? '' : `${one.id} `}"${clip(one.title)}"`).join(', ')}${items.length > 5 ? ` and ${items.length - 5} more` : ''}`;
});

/** What an agent reads with the plan: what to ask about before it tries, what waits, and what the person answered. Empty when there is nothing. */
export function askFirstNote(db: DatabaseSync, now = Date.now()): string {
  const kinds = readAskFirst(db);
  const held = allHeld(db, now);
  const told = (what: string, list: readonly HeldChange[]) => (list.length ? [`${what} ${list.slice(-5).flatMap((one) => named(one.asks)).join('; ')}.`] : []);
  return [
    ...(kinds.length ? [`Ask the person before you ${kinds.map((kind) => WHAT[kind].before).join(', or ')}, and send their words with the op.`] : []),
    ...told('Waiting for their answer on the Board, so do not send it again:', held.filter((one) => !one.answer && stillAsks(db, one))),
    ...told('They said yes on the Board, and it is done:', held.filter((one) => one.answer?.yes && now - Date.parse(one.answer.at) < TELL_YES_MS)),
    ...told('They said no to this, so leave it:', held.filter((one) => one.answer?.yes === false && stillAsks(db, one))),
  ].join('\n');
}

/** `waits` lists the ops that are kept, `others` says whether the batch had more. */
export function askFirstRefusal(asks: readonly ToAsk[], outcome: 'asked' | 'said no' | 'too big', { waits, others }: { waits: readonly number[]; others: boolean }): string {
  const list = named(asks).map((line) => `- ${line}`).join('\n');
  const ops = waits.length === 1 ? `op ${waits[0]}` : `ops ${waits.slice(0, -1).join(', ')} and ${waits[waits.length - 1]}`;
  const rest = others ? ` Send the others again without ${waits.length === 1 ? 'it' : 'them'}.` : '';
  if (outcome === 'said no') return `The person said no when they were asked whether you may\n${list}\nNothing was applied. Leave ${ops} out.${rest} If it cannot stay as it is, talk with them in the chat.`;
  const fields = [...new Set(asks.map((one) => WHAT[one.kind].field))].join(' or ');
  const chat = `send ${waits.length === 1 ? 'it' : 'them'} with their words in ${fields}. Never write their words for them.`;
  if (outcome === 'too big') return `The person wants to be asked before you\n${list}\nNothing was applied. Ask them in the chat (\`ctxspace ask\`, MCP request_user_input) about ${ops}, then ${chat}${rest}`;
  const why = asks.every((one) => one.why || one.kind === 'added') ? '' : ` They see no reason yet: send only ${ops} once more with "why".`;
  return `The person wants to be asked before you\n${list}\nNothing was applied. ${ops[0]!.toUpperCase()}${ops.slice(1)} ${waits.length === 1 ? 'waits' : 'wait'} on their Board now, and the app does it when they say yes there.${rest}${why} Tell them in the chat that it waits, and go on with what does not depend on it. If they say yes in the chat instead, ${chat}`;
}
