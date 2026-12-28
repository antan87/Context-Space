/**
 * @module core/plan/roads
 * Turns the plan's history into roads. Two pure steps, so both are cheap to test and the first never has to run twice:
 *
 * - {@link foldChanges} reads recorded changes in order into a {@link RoadLog}. It only appends, so a log that has read up to change
 *   N takes the changes after N and nothing else, however long the history is.
 * - {@link roadsView} answers what the person should see now, from the log, the plan as it stands and what they already know.
 *
 * The log keeps what happened; whether it is a surprise depends on when the person last knew the plan, so that is decided in the view.
 */

import type { StepActorInfo } from '../../shared/goal.js';
import type { AskFirstKind, RoadGoal, RoadHeld, RoadNext, RoadStep, RoadSurprise, RoadsView, SurpriseItem } from '../../shared/roads.js';
import { ASK_FIRST, SAID_ON_BOARD, SITTING_MS, needsAsking, saysTheSame, stepMarks, type ChangedRow, type HeldChange } from '../workspace-db/index.js';

const DAY = 86_400_000;
/** Without a word from the person, the roads start a week back. */
export const FIRST_LOOK_MS = 7 * DAY;
/** This many steps to another goal in one go change the plan; fewer is tidying. */
const MANY_MOVED = 3;
const NEXT_SHOWN = 2;

/** One recorded change, as `changes` keeps it. */
export interface LoggedChange { seq: number; at: string; by: string; kind: string; rows: string }

type Row = Record<string, unknown>;

interface Life {
  addedAt: string;
  addedBy: string;
  /** The change that added it, to tell steps that came together. */
  addedIn: number;
  goal: string | null;
  finishedAt?: string;
  finishedBy?: string;
  /** The last change in which the person themselves set its words, or its goal: whatever an agent did to that before is settled. */
  worded?: number;
  placed?: number;
}

/** What was said with a change. */
type Said = Pick<ChangedRow, 'why' | 'agreed'>;
type Event =
  | { kind: 'dropped'; seq: number; at: string; by: string; goal: string; goalTitle?: string; items: Array<SurpriseItem & { decision?: true }>; instead: SurpriseItem[] } & Said
  | { kind: 'rewritten'; seq: number; at: string; by: string; goal: string; item: string; before: string; after: string } & Said
  | { kind: 'moved'; seq: number; at: string; by: string; goal: string; item: string; to: string } & Said;

type EventOf<K extends Event['kind']> = Extract<Event, { kind: K }>;

export interface RoadLog {
  seq: number;
  lives: Map<string, Life>;
  events: Event[];
  /** When work on a goal was first seen: a step finished, or an agent said it is on one. */
  started: Map<string, string>;
  /** Each agent's last word on what it works on. The plan keeps one "now"; its history keeps everyone's. */
  now: Map<string, { item: string; at: string }>;
  /** Changes a person who wants to be asked first would have been asked about. */
  asks: Array<{ at: string; kinds: AskFirstKind[] }>;
}

export const emptyLog = (): RoadLog => ({ seq: 0, lives: new Map(), events: [], started: new Map(), now: new Map(), asks: [] });

const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const isOpen = (row: Row) => Number(row.done ?? 0) !== 1;

/** Reads changes into the log. Changes it has read already are passed over, so two readers that raced cannot count one twice. */
export function foldChanges(log: RoadLog, changes: readonly LoggedChange[]): RoadLog {
  for (const change of changes) {
    if (change.seq <= log.seq) continue;
    log.seq = change.seq;
    // An import or a restore rewrites the document; nobody did something to the plan.
    if (change.kind !== 'batch' && change.kind !== 'undo') continue;
    let rows: ChangedRow[];
    try { rows = JSON.parse(change.rows) as ChangedRow[]; } catch { continue; }
    foldOne(log, change, rows);
  }
  return log;
}

function foldOne(log: RoadLog, change: LoggedChange, rows: readonly ChangedRow[]): void {
  const { seq, at, by } = change;
  const mine = by === 'user';
  const dropped = new Map<string, EventOf<'dropped'>>();
  const added = new Map<string, SurpriseItem[]>();
  const asks = new Set(needsAsking(rows, { by, at, started: (goal) => log.started.has(goal) }).map((one) => one.kind));
  if (asks.size) log.asks.push({ at, kinds: [...asks] });
  const start = (goal: string | null) => { if (goal && !log.started.has(goal)) log.started.set(goal, at); };
  /** What one change took out of a goal is one happening; what the person had agreed to is apart from what they had not. */
  const dropOf = (goal: string, said: Said): EventOf<'dropped'> => {
    const key = `${goal}${said.agreed ? ' agreed' : ''}`;
    const event = dropped.get(key) ?? { kind: 'dropped' as const, seq, at, by, goal, items: [], instead: [] };
    dropped.set(key, Object.assign(event, said));
    return event;
  };

  for (const { table, id, before, after, why, agreed } of rows) {
    const said: Said = { ...(why ? { why } : {}), ...(agreed ? { agreed } : {}) };
    if (table === 'now') {
      const item = str(after?.item_id);
      if (!item) continue;
      const agent = str(after?.by) || by;
      log.now.set(agent, { item, at });
      start(log.lives.get(item)?.goal ?? null);
      continue;
    }
    if (table !== 'blocks') continue;
    const row = after ?? before;
    const key = String(id);
    const kind = row?.kind;

    if (kind === 'checkpoint') {
      if (!after && before && isOpen(before) && !mine) {
        dropOf(key, said).goalTitle = str(before.name);
      }
      continue;
    }
    if (kind !== 'step' && kind !== 'decision') continue;
    const goal = str(row!.checkpoint_id) || null;
    const title = str(row!.name);

    if (!before) {
      // An item that comes back (an undo) keeps the life it had.
      const known = log.lives.get(key);
      if (known) known.goal = goal;
      else log.lives.set(key, { addedAt: str(after!.created_at) || at, addedBy: str(after!.created_by) || by, addedIn: seq, goal });
      if (goal && kind === 'step') added.set(goal, [...(added.get(goal) ?? []), { id: key, title }]);
    }
    const life = log.lives.get(key) ?? { addedAt: str(before?.created_at) || at, addedBy: str(before?.created_by) || by, addedIn: 0, goal };
    log.lives.set(key, life);

    if (!after) {
      if (isOpen(before!) && !mine) {
        dropOf(goal ?? '', said).items.push({ id: key, title, ...(kind === 'decision' ? { decision: true as const } : {}) });
      }
      continue;
    }

    const done = !isOpen(after);
    if (kind === 'step') {
      if (done && (!before || isOpen(before))) { life.finishedAt = at; life.finishedBy = by; start(goal); }
      else if (!done && before && !isOpen(before)) { delete life.finishedAt; delete life.finishedBy; }
    }
    life.goal = goal;
    if (!before || kind !== 'step') continue;
    const was = str(before.name);
    const from = str(before.checkpoint_id) || null;
    if (mine) {
      if (was !== title) life.worded = seq;
      if (from !== goal) life.placed = seq;
      continue;
    }
    if (done) continue;
    if (was && was !== title) {
      log.events.push({ kind: 'rewritten', seq, at, by, goal: goal ?? '', item: key, before: was, after: title, ...said });
    }
    if (from && goal && from !== goal) log.events.push({ kind: 'moved', seq, at, by, goal: from, item: key, to: goal, ...said });
  }

  for (const event of dropped.values()) event.instead = added.get(event.goal) ?? [];
  log.events.push(...dropped.values());
}

/** An item of the plan as it stands, in plan order. */
export interface RoadBlock {
  id: string;
  kind: 'checkpoint' | 'step' | 'decision';
  parentId: string | null;
  goal: string | null;
  name: string;
  detail: string;
  done: boolean;
  createdAt: string;
  createdBy: string;
  updatedAt: string;
}

/** What the person said about the roads: kept in the `seen` table under {@link ROADS_READER}, which older versions pass over. */
export interface RoadsRecord {
  /** The first time they answered here: nothing before it is asked about. */
  since?: string;
  /** When nothing was left to answer: the plan they know. */
  levelAt?: string;
  /** Surprises they said are fine, and when. */
  known?: Record<string, string>;
  /** Their latest "Fine by me", so it can be taken back: what it was about, and the `levelAt` it took the place of. */
  last?: { ids: string[]; levelAt?: string };
}
export const ROADS_READER = '#roads';

const ms = (iso: string) => Date.parse(iso);

export interface RoadsInput { dbId: string; revision: number; log: RoadLog; blocks: readonly RoadBlock[]; record: RoadsRecord; askFirst?: readonly AskFirstKind[]; held?: readonly HeldChange[]; now: number }

export function roadsView({ dbId, revision, log, blocks, record, askFirst = [], held = [], now }: RoadsInput): RoadsView {
  const known = record.known ?? {};
  const floor = record.since ? ms(record.since) : now - FIRST_LOOK_MS;
  const levelAt = record.levelAt ? ms(record.levelAt) : null;
  // The plan they knew: once a sitting is over, the moment nothing was left; until then what they are answering from.
  // A plan younger than that starts where it was written: an empty week before it tells nothing.
  const written = blocks.reduce((first, b) => Math.min(first, ms(b.createdAt)), now);
  const base = Math.max(floor, now - FIRST_LOOK_MS, written, levelAt !== null && now - levelAt > SITTING_MS ? levelAt : 0);

  const byId = new Map(blocks.map((b) => [b.id, b]));
  const parents = new Set(blocks.flatMap((b) => (b.kind === 'step' && b.parentId ? [b.parentId] : [])));
  const goals = blocks.filter((b) => b.kind === 'checkpoint');
  const inGoal = new Map<string, RoadBlock[]>(goals.map((g) => [g.id, []]));
  for (const b of blocks) if (b.kind !== 'checkpoint' && b.goal) inGoal.get(b.goal)?.push(b);

  const all = [
    ...eventsOf(log, 'dropped').flatMap((event) => droppedOf(event, log, byId, floor)),
    ...rewrites(log, byId, floor, known),
    ...moves(log, byId, floor, known),
    ...choices(blocks, log, floor),
    ...additions(goals, inGoal, log, floor),
  ].sort((a, b) => ms(a.at) - ms(b.at) || a.id.localeCompare(b.id));
  const isKnown = (s: RoadSurprise) => s.agreed !== undefined || Object.hasOwn(known, s.id);
  const surprises = all.filter((s) => !isKnown(s));

  // An unanswered surprise is never scrolled away by time passing.
  const from = Math.min(base, ...surprises.map((s) => ms(s.at) - 1));

  const goneTitles = new Map(log.events.flatMap((e) => (e.kind === 'dropped' && e.goalTitle !== undefined ? [[e.goal, e.goalTitle] as const] : [])));
  const shown: RoadGoal[] = [];
  const quiet = { open: 0, done: 0 };
  const agents = agentsAt(log, byId, now);
  const asking = new Set(held.map((one) => heldForApp(one).goal));

  const outside = { id: '', name: 'Outside the goals', done: false };
  for (const goal of [...goals, outside]) {
    const items = goal === outside ? blocks.filter((b) => b.kind !== 'checkpoint' && !b.goal) : inGoal.get(goal.id)!;
    const steps = items.filter((b) => b.kind === 'step' && !parents.has(b.id));
    const finished: RoadStep[] = [];
    let finishedBefore = 0;
    for (const step of steps) {
      if (!step.done) continue;
      const life = log.lives.get(step.id);
      if (!life?.finishedAt || ms(life.finishedAt) < from) { finishedBefore += 1; continue; }
      const marks = stepMarks(step.detail);
      finished.push({
        id: step.id, title: step.name, at: life.finishedAt, by: life.finishedBy ?? 'user', origin: originOf(step, goal.id, log, base),
        ...(marks.askedFor === SAID_ON_BOARD ? { agreed: true as const } : marks.askedFor ? { askedFor: marks.askedFor } : {}), ...(marks.notTried ? { notTried: marks.notTried } : {}),
      });
    }
    finished.sort((a, b) => ms(a.at) - ms(b.at));
    const open: RoadNext[] = items.filter((b) => !b.done && (b.kind === 'decision' || !parents.has(b.id))).map((b) => ({
      id: b.id, title: b.name, ...(agents.get(b.id) ? { agents: agents.get(b.id)! } : {}), ...(b.kind === 'decision' ? { yours: true as const } : {}),
    }));
    const next = pickNext(open);
    const busy = finished.length > 0 || asking.has(goal.id || null) || next.some((n) => n.agents || n.yours) || all.some((s) => s.goal === goal.id && ms(s.at) >= from);
    if (!busy) { if (goal !== outside) quiet[goal.done ? 'done' : 'open'] += 1; continue; }
    shown.push({ id: goal.id, title: goal.name, done: goal.done, finished, finishedBefore, next, loose: open.length - next.length, ...(goal === outside ? { outside: true as const } : {}) });
  }
  const ids = new Set(goals.map((g) => g.id));
  for (const goalId of new Set(all.filter((s) => s.goal && !ids.has(s.goal) && ms(s.at) >= from).map((s) => s.goal))) {
    shown.push({ id: goalId, title: goneTitles.get(goalId) ?? '', done: false, finished: [], finishedBefore: 0, next: [], loose: 0, gone: true });
  }

  return {
    dbId, revision, from: new Date(from).toISOString(), to: new Date(now).toISOString(), goals: shown, quiet, surprises,
    known: all.filter((s) => isKnown(s) && ms(s.at) >= from), held: held.map(heldForApp),
    askFirst: { on: [...askFirst], week: askedInWeek(log, now) },
  };
}

/**
 * Whether the person can have known an item when something happened to it. An agent that writes a step and takes it back a minute later
 * is thinking, not leaving a plan. The step is part of the plan once it was there at the last look, the person made it, work on its goal
 * began with it in place, or it stood for as long as a sitting. An item the history never saw arrive was always there.
 */
function wasKnown(id: string, event: { at: string; goal: string }, log: RoadLog, floor: number): boolean {
  const life = log.lives.get(id);
  if (!life || life.addedIn === 0 || life.addedBy === 'user') return true;
  const added = ms(life.addedAt);
  const started = log.started.get(event.goal);
  return added <= floor || ms(event.at) - added >= SITTING_MS || (started !== undefined && added < ms(started) && started <= event.at);
}

function droppedOf(event: EventOf<'dropped'>, log: RoadLog, byId: Map<string, RoadBlock>, floor: number): RoadSurprise[] {
  if (ms(event.at) < floor) return [];
  // What came back is not gone.
  const items = event.items.filter((item) => !byId.has(item.id) && wasKnown(item.id, event, log, floor));
  if (byId.has(event.goal) ? !items.length : event.goalTitle === undefined && !items.length) return [];
  return [{
    id: `${event.seq}:dropped:${event.goal}${event.agreed ? ':agreed' : ''}`, kind: 'dropped', size: 'big', goal: event.goal, at: event.at, by: event.by,
    items: items.map(({ id, title }) => ({ id, title })), ...saidOf([event]),
    ...(event.instead.length ? { instead: event.instead } : {}), back: byId.has(event.goal) && !event.agreed ? 'restore' : null,
  }];
}

/** One step's changes of a kind, from what the person knew to where it stands: it ends at each one they said is fine. */
interface Stretch<E> { item: string; id: string; events: E[]; settled: boolean }

function stretches<E extends EventOf<'rewritten' | 'moved'>>(events: readonly E[], log: RoadLog, floor: number, known: Record<string, string>): Array<Stretch<E>> {
  const out: Array<Stretch<E>> = [];
  const open = new Map<string, Stretch<E>>();
  for (const event of events) {
    const { item, kind } = event;
    const life = log.lives.get(item);
    const settledIn = kind === 'moved' ? life?.placed : life?.worded;
    if (ms(event.at) < floor || event.seq <= (settledIn ?? 0) || !wasKnown(item, event, log, floor)) continue;
    let one = open.get(item);
    if (!one) { one = { item, id: '', events: [], settled: false }; open.set(item, one); out.push(one); }
    one.events.push(event);
    one.id = `${event.seq}:${kind}:${kind === 'moved' ? one.events[0]!.goal : item}${event.agreed ? ':agreed' : ''}`;
    if (event.agreed || Object.hasOwn(known, one.id)) { one.settled = true; open.delete(item); }
  }
  return out;
}

const eventsOf = <K extends Event['kind']>(log: RoadLog, kind: K) => log.events.filter((e): e is EventOf<K> => e.kind === kind);
/** The last reason given, and what the person had said to the last change of them. */
function saidOf(events: readonly Said[]): Said {
  const why = [...events].reverse().find((e) => e.why)?.why;
  const agreed = events[events.length - 1]?.agreed;
  return { ...(why ? { why } : {}), ...(agreed ? { agreed } : {}) };
}

/** A step rewritten twice is one surprise: from the words the person knew to the words it has now. */
function rewrites(log: RoadLog, byId: Map<string, RoadBlock>, floor: number, known: Record<string, string>): RoadSurprise[] {
  return stretches(eventsOf(log, 'rewritten'), log, floor, known).flatMap(({ item, id, events, settled }): RoadSurprise[] => {
    const now = byId.get(item);
    const last = events[events.length - 1]!;
    const { before } = events[0]!;
    const after = settled ? last.after : now?.name ?? '';
    if (!now || saysTheSame(before, after)) return [];
    return [{
      id, kind: 'rewritten', size: 'big', goal: now.goal ?? '', at: last.at, by: last.by, items: [{ id: item, title: after }], before, after,
      ...saidOf(events), back: now.done || settled ? null : 'reword',
    }];
  });
}

/** Steps that left a goal together are one surprise, and one that came home is none. */
function moves(log: RoadLog, byId: Map<string, RoadBlock>, floor: number, known: Record<string, string>): RoadSurprise[] {
  const out = new Map<string, RoadSurprise>();
  for (const { item, id, events, settled } of stretches(eventsOf(log, 'moved'), log, floor, known)) {
    const now = byId.get(item);
    const last = events[events.length - 1]!;
    const home = events[0]!.goal;
    if (!now || last.to === home || (!settled && now.goal !== last.to)) continue;
    const one = out.get(id) ?? { id, kind: 'moved' as const, size: 'small' as const, goal: home, at: last.at, by: last.by, items: [], ...saidOf(events), back: byId.has(home) && !settled ? 'move' as const : null };
    one.items.push({ id: item, title: now.name, to: last.to });
    if (one.items.length >= MANY_MOVED) one.size = 'big';
    out.set(id, one);
  }
  return [...out.values()];
}

function choices(blocks: readonly RoadBlock[], log: RoadLog, floor: number): RoadSurprise[] {
  return blocks.flatMap((step): RoadSurprise[] => {
    if (step.kind !== 'step' || !step.done) return [];
    const { chose } = stepMarks(step.detail);
    const life = log.lives.get(step.id);
    if (!chose || !life?.finishedAt || life.finishedBy === 'user' || ms(life.finishedAt) < floor) return [];
    return [{
      id: `${step.id}:chose:${life.finishedAt}`, kind: 'chose', size: 'big', goal: step.goal ?? '', at: life.finishedAt, by: life.finishedBy ?? 'user',
      items: [{ id: step.id, title: step.name }], after: chose, back: null,
    }];
  });
}

function originOf(step: RoadBlock, goal: string, log: RoadLog, base: number): RoadStep['origin'] {
  if (ms(step.createdAt) <= base || !joinedLate(step, goal, log)) return 'plan';
  const { askedFor } = stepMarks(step.detail);
  return step.createdBy === 'user' || (askedFor && askedFor !== SAID_ON_BOARD) ? 'asked' : 'added';
}

/** Steps written before work on a goal begins are the plan. The ones after that joined on the way. */
function joinedLate(step: RoadBlock, goal: string, log: RoadLog): boolean {
  const started = log.started.get(goal);
  return started !== undefined && Boolean(log.lives.get(step.id)?.addedIn) && ms(step.createdAt) > ms(started);
}

function additions(goals: readonly RoadBlock[], inGoal: Map<string, RoadBlock[]>, log: RoadLog, floor: number): RoadSurprise[] {
  const out = new Map<string, RoadSurprise>();
  for (const goal of goals) for (const step of inGoal.get(goal.id)!) {
    if (step.kind !== 'step' || step.createdBy === 'user' || ms(step.createdAt) < floor || stepMarks(step.detail).askedFor || !joinedLate(step, goal.id, log)) continue;
    const id = `${log.lives.get(step.id)!.addedIn}:added:${goal.id}`;
    const one = out.get(id) ?? { id, kind: 'added' as const, size: 'small' as const, goal: goal.id, at: step.createdAt, by: step.createdBy, items: [], back: null };
    one.items.push({ id: step.id, title: step.name });
    out.set(id, one);
  }
  return [...out.values()];
}

const WEEK_MS = 7 * DAY;
/** In how many changes of the last week each kind would have been asked about: one change is one question. */
function askedInWeek(log: RoadLog, now: number): Record<AskFirstKind, number> {
  const recent = log.asks.filter((one) => now - ms(one.at) <= WEEK_MS);
  return Object.fromEntries(ASK_FIRST.map((kind) => [kind, recent.filter((one) => one.kinds.includes(kind)).length])) as Record<AskFirstKind, number>;
}

/** A change that waits for the person, without the ops that make it. */
export function heldForApp({ id, by, at, asks, also }: HeldChange): RoadHeld {
  const why = asks.find((ask) => ask.why)?.why;
  return { id, by, at, goal: asks[0]?.goal ?? null, asks: asks.map(({ kind, id, title, after }) => ({ kind, id, title, ...(after ? { after } : {}) })), ...(why ? { why } : {}), ...(also ? { also } : {}) };
}

/** Who works on what, by each agent's own last word, while the step is open and the word is not old. */
function agentsAt(log: RoadLog, byId: Map<string, RoadBlock>, now: number): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [agent, { item, at }] of log.now) {
    const block = byId.get(item);
    if (agent === 'user' || !block || block.done || now - ms(at) > DAY) continue;
    out.set(item, [...(out.get(item) ?? []), agent]);
  }
  return out;
}

/** For every step of the plan: who finished it, or which agents say they are on it. A step without either is left out. */
export function stepActors(log: RoadLog, blocks: readonly RoadBlock[], now: number): Record<string, StepActorInfo> {
  const onIt = agentsAt(log, new Map(blocks.map((b) => [b.id, b])), now);
  return Object.fromEntries(blocks.flatMap((step): Array<[string, StepActorInfo]> => {
    if (step.kind !== 'step') return [];
    const { finishedBy, finishedAt } = log.lives.get(step.id) ?? {};
    if (step.done) return finishedBy && finishedAt ? [[step.id, { doneBy: finishedBy, doneAt: finishedAt }]] : [];
    const agents = onIt.get(step.id);
    return agents ? [[step.id, { agents }]] : [];
  }));
}

/** What comes next: what an agent is on, then what waits for the person, then plan order. */
function pickNext(open: readonly RoadNext[]): RoadNext[] {
  const rank = (n: RoadNext) => (n.agents ? 0 : n.yours ? 1 : 2);
  return open.map((n, i) => ({ n, i })).sort((a, b) => rank(a.n) - rank(b.n) || a.i - b.i).slice(0, NEXT_SHOWN).map(({ n }) => n);
}
