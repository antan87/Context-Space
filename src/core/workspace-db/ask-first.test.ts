/** "Ask me first": what an agent may not do to the plan until it has the person's answer, and everything that stays free. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { answerHeld, exportPlanMarkdown, planView, readAskFirst, readAsksSeq, readHeld, writeAskFirst, type AskFirst, type ChangedRow, type Op, type WorkspaceDb } from './index.js';
import { closeHeld } from './ask-first.js';
import { apply, applyBatch, cleanTemp, idOf, openTest, rev, seeded, undo } from './testing.js';

const PLAN = `# Export

## Checkpoints

- [ ] Reports export to CSV
  - [x] Agree on the columns
  - [ ] Write the CSV writer
  - [ ] Add the Export button
  - [ ] Decide: Should archived reports be exported?
    Suggested: Yes · No
- [ ] Docs
  - [ ] Write a guide
`;
const HOUR = 3_600_000;
let db: WorkspaceDb;
let workspace: string;
const revOf = (id: string) => (db.sqlite.prepare('SELECT rev FROM blocks WHERE id = ?').get(id) as { rev: number }).rev;
const send = (ops: Op[], by = 'claude') => applyBatch(db, { ifRevision: rev(db), ops: ops.map((op) => (['reword', 'remove', 'detail'].includes(op.op) && !('rev' in op) ? { rev: revOf(String(op.id)), ...op } : op)) }, { by });
const refused = async (ops: Op[], by?: string) => {
  const before = exportPlanMarkdown(db);
  const result = await send(ops, by);
  if (result.ok) throw new Error('expected a refusal');
  expect(exportPlanMarkdown(db)).toBe(before);
  expect(result.errors).toHaveLength(1);
  expect(result.errors[0]!.code).toBe('ask_first');
  return result.errors[0]!.message;
};
const goes = async (ops: Op[], by?: string) => expect(await send(ops, by)).toMatchObject({ ok: true });
const hold = (...kinds: AskFirst[]) => writeAskFirst(db.sqlite, kinds);
const id = (name: string) => idOf(db, name);

beforeEach(async () => { ({ db, ws: workspace } = await seeded(PLAN)); });
afterEach(async () => { vi.useRealTimers(); await cleanTemp(); });

describe('a change the person wants to be asked about', () => {
  it('is refused as a whole, says what to ask and how to send the answer, and goes through with it', async () => {
    hold('dropped');
    const drop: Op = { op: 'remove', id: id('Add the Export button'), why: 'The menu has it' };
    const message = await refused([{ op: 'tick', id: id('Write the CSV writer') }, drop]);
    expect(message).toContain('drop an open item from the plan');
    expect(message).toContain('"Add the Export button"');
    expect(message).toContain('with their words in "agreed"');
    await goes([{ ...drop, agreed: 'Yes, drop it' }]);
    const { rows } = db.sqlite.prepare('SELECT rows FROM changes ORDER BY seq DESC LIMIT 1').get() as { rows: string };
    expect((JSON.parse(rows) as ChangedRow[]).find((row) => row.table === 'blocks' && !row.after)).toMatchObject({ why: 'The menu has it', agreed: 'Yes, drop it' });
  });

  it('is each of the four kinds, and only the ones that are on', async () => {
    const [writer, docs, cp] = [id('Write the CSV writer'), id('Docs'), id('Reports export to CSV')];
    const tries: Record<AskFirst, Op> = {
      dropped: { op: 'remove', id: cp, cascade: true },
      rewritten: { op: 'reword', id: writer, text: 'Buy a library that does it' },
      moved: { op: 'move', id: writer, under: docs },
      added: { op: 'add', kind: 'step', text: 'Support Excel too', under: cp },
    };
    for (const kind of Object.keys(tries) as AskFirst[]) {
      hold(kind);
      await refused([tries[kind]]);
      for (const other of (Object.keys(tries) as AskFirst[]).filter((k) => k !== kind && k !== 'dropped')) {
        const done = await send([tries[other]]);
        expect(done.ok, `${other} while ${kind} is held`).toBe(true);
        if (done.ok) await undo(db, done.seq, { by: 'claude' });
      }
    }
  });

  it('needs a yes for every item, so one yes does not carry another item with it', async () => {
    hold('dropped');
    const message = await refused([{ op: 'remove', id: id('Add the Export button'), agreed: 'Yes' }, { op: 'remove', id: id('Write a guide') }]);
    expect(message).toContain('Write a guide');
    expect(message).not.toContain('Add the Export button');
    await goes([{ op: 'remove', id: id('Reports export to CSV'), cascade: true, agreed: 'Drop the whole export' }]);
  });

  it('a yes without words is no yes', async () => {
    hold('dropped');
    const result = await send([{ op: 'remove', id: id('Add the Export button'), agreed: '  ' }]);
    expect(result).toMatchObject({ ok: false, errors: [{ code: 'invalid' }] });
  });

  it('holds also when it was switched on after the agent read the plan', async () => {
    const read = rev(db);
    const button = id('Add the Export button');
    const other = openTest(workspace);
    writeAskFirst(other.sqlite, ['dropped']);
    const result = await applyBatch(db, { ifRevision: read, ops: [{ op: 'remove', id: button, rev: revOf(button) }] }, { by: 'codex' });
    expect(result).toMatchObject({ ok: false, errors: [{ code: 'ask_first' }] });
  });

  it('can be sent again under the same request id once there is an answer', async () => {
    hold('dropped');
    const drop = { op: 'remove', id: id('Add the Export button'), rev: 1 };
    const batch = { ifRevision: rev(db), requestId: 'drop-1' };
    expect((await applyBatch(db, { ...batch, ops: [drop] }, { by: 'claude' })).ok).toBe(false);
    expect((await applyBatch(db, { ...batch, ops: [{ ...drop, agreed: 'Yes' }] }, { by: 'claude' })).ok).toBe(true);
  });
});

const DROP = (name: string, extra: object = {}): Op => ({ op: 'remove', id: id(name), why: 'The menu has it', ...extra });
const answer = (yes: boolean, which = readHeld(db.sqlite)[0]!.id) => answerHeld(db, { dbId: dbIdOf(), id: which, yes });
const dbIdOf = () => (db.sqlite.prepare("SELECT value FROM meta WHERE key = 'db_id'").get() as { value: string }).value;
const has = (name: string) => exportPlanMarkdown(db).includes(name);
const lastRows = () => JSON.parse((db.sqlite.prepare('SELECT rows FROM changes ORDER BY seq DESC LIMIT 1').get() as { rows: string }).rows) as ChangedRow[];
const lastBy = () => (db.sqlite.prepare('SELECT by FROM changes ORDER BY seq DESC LIMIT 1').get() as { by: string }).by;

describe('the question a refused change leaves', () => {
  beforeEach(() => { hold('dropped', 'rewritten', 'moved', 'added'); });

  it('waits for the person, and their yes does it as the agent asked, also after the rest of the work went on', async () => {
    const writer = id('Write the CSV writer');
    const message = await refused([{ op: 'tick', id: writer }, DROP('Add the Export button')]);
    expect(message).toContain('Op 1 waits on their Board now');
    expect(message).toContain('Send the others again without it.');
    expect(readHeld(db.sqlite)).toMatchObject([{ by: 'claude', asks: [{ kind: 'dropped', title: 'Add the Export button', why: 'The menu has it' }], ops: [{ op: 'remove' }] }]);
    await goes([{ op: 'tick', id: writer }]);
    await goes([{ op: 'detail', id: id('Add the Export button'), text: 'Asked whether it can go' }]);
    expect(await answer(true)).toMatchObject({ ok: true });
    expect(has('Add the Export button')).toBe(false);
    expect(lastBy()).toBe('claude');
    expect(lastRows().find((row) => row.table === 'blocks' && !row.after)).toMatchObject({ why: 'The menu has it', agreed: 'Yes, on the Board' });
    expect(readHeld(db.sqlite)).toEqual([]);
    expect(planView(db)).toContain('They said yes on the Board, and it is done: drop an open item from the plan');
  });

  it('is answered once, whoever presses and however often', async () => {
    await refused([DROP('Add the Export button')]);
    const which = readHeld(db.sqlite)[0]!.id;
    const other = openTest(workspace);
    const answers = await Promise.allSettled([answer(true, which), answer(true, which), answerHeld(other, { dbId: dbIdOf(), id: which, yes: true })]);
    // Another process may also find the database busy; then it did nothing.
    expect(answers.filter((one) => one.status === 'fulfilled' && one.value?.ok)).toHaveLength(1);
    expect(await answer(false, which)).toBeNull();
    expect(planView(db)).not.toContain('They said no');
  });

  it('keeps the first answer when a second one was on its way, whatever they were', async () => {
    for (const [first, said] of [['no', 'They said no to this'], ['yes', 'They said yes on the Board']] as const) {
      await refused([DROP(first === 'no' ? 'Add the Export button' : 'Write a guide')]);
      const which = readHeld(db.sqlite)[0]!.id;
      const other = openTest(workspace, 'server');
      const tries = vi.spyOn(other.sqlite, 'exec');
      db.sqlite.exec('BEGIN IMMEDIATE');
      closeHeld(db.sqlite, which, first, new Date().toISOString());
      const late = answerHeld(other, { dbId: dbIdOf(), id: which, yes: true });
      await vi.waitFor(() => expect(tries).toHaveBeenCalledWith('BEGIN IMMEDIATE'));
      db.sqlite.exec('COMMIT');
      expect(await late).toBeNull();
      expect(planView(db)).toContain(said);
    }
  });

  it('is not taken for a question of another database', async () => {
    await refused([DROP('Add the Export button')]);
    for (const yes of [true, false]) await expect(answerHeld(db, { dbId: 'another', id: readHeld(db.sqlite)[0]!.id, yes })).rejects.toMatchObject({ code: 'replaced' });
    expect(readHeld(db.sqlite)).toHaveLength(1);
  });

  it('adds a step, moves one and rewrites one the same way, with the ops they need', async () => {
    const [writer, button, export_] = [id('Write the CSV writer'), id('Add the Export button'), id('Reports export to CSV')];
    expect(await refused([
      { op: 'add', kind: 'step', text: 'Write a second guide', under: id('Docs') },
      { op: 'add', kind: 'checkpoint', text: 'Reports print', as: 'print' },
      { op: 'move', id: writer, under: '$print' },
      { op: 'reword', id: button, text: 'Buy a library that does it' },
      { op: 'detail', id: button, text: 'It is cheap' },
      { op: 'add', kind: 'step', text: 'Support Excel too', under: export_ },
    ])).toContain('Ops 1, 2, 3, 4 and 5 wait on their Board now');
    expect(readHeld(db.sqlite)[0]).toMatchObject({ also: 2 });
    expect(readHeld(db.sqlite)[0]!.asks).toMatchObject([
      { kind: 'rewritten', after: 'Buy a library that does it' }, { kind: 'moved', after: 'Reports print' }, { kind: 'added', title: 'Support Excel too' },
    ]);
    expect(await answer(true)).toMatchObject({ ok: true });
    const text = exportPlanMarkdown(db);
    for (const words of ['Reports print', 'Buy a library that does it', 'It is cheap', 'Support Excel too', 'Yes, on the Board']) expect(text).toContain(words);
    expect(text).not.toContain('Write a second guide');
  });

  it('stays one question when the agent tries again, now with its reason', async () => {
    expect(await refused([DROP('Add the Export button', { why: undefined })].map(({ why: _, ...op }) => op as Op))).toContain('They see no reason yet');
    const [first] = readHeld(db.sqlite);
    expect(await refused([DROP('Add the Export button')])).not.toContain('They see no reason yet');
    expect(readHeld(db.sqlite)).toMatchObject([{ id: first!.id, asks: [{ why: 'The menu has it' }] }]);
    await refused([DROP('Add the Export button'), DROP('Write a guide')]);
    expect(readHeld(db.sqlite)).toHaveLength(1);
    await refused([DROP('Add the Export button')], 'codex');
    expect(readHeld(db.sqlite).map((one) => one.by)).toEqual(['claude', 'codex']);
  });

  it('a no holds: the same thing is not asked again, by anyone, and can still be agreed in the chat', async () => {
    await refused([DROP('Add the Export button')]);
    expect(await answer(false)).toBeNull();
    expect(has('Add the Export button')).toBe(true);
    expect(planView(db)).toContain('They said no to this, so leave it: drop an open item from the plan');
    const message = await refused([DROP('Add the Export button'), DROP('Write a guide')], 'codex');
    expect(message).toContain('The person said no');
    expect(message).not.toContain('Write a guide');
    expect(readHeld(db.sqlite)).toEqual([]);
    await goes([DROP('Add the Export button', { agreed: 'Fine, drop it after all' })]);
    expect(planView(db)).not.toContain('They said no');
  });

  it('is gone when the plan answered it: the item was finished, renamed by the person, or removed by them', async () => {
    const button = id('Add the Export button');
    for (const settle of [{ op: 'tick', id: button }, { op: 'reword', id: button, text: 'Add an Export button to the menu' }, { op: 'remove', id: button }] as Op[]) {
      await refused([{ op: 'remove', id: button }]);
      const done = await send([settle], 'user');
      expect(readHeld(db.sqlite), settle.op).toEqual([]);
      expect(planView(db)).not.toContain('Waiting for their answer');
      if (done.ok) await undo(db, done.seq, { by: 'user' });
    }
  });

  it('does nothing when it would now do more than was shown, and does not stay to be pressed again', async () => {
    const goal = id('Docs');
    await refused([{ op: 'remove', id: goal, cascade: true }]);
    await goes([{ op: 'add', kind: 'step', text: 'Film the tour', under: goal }], 'user');
    const before = exportPlanMarkdown(db);
    expect(await answer(true)).toMatchObject({ ok: false, errors: [{ code: 'stale_revision' }] });
    expect(exportPlanMarkdown(db)).toBe(before);
    expect(readHeld(db.sqlite)).toEqual([]);
  });

  it('does not write over a note that came after it was asked', async () => {
    const button = id('Add the Export button');
    await refused([{ op: 'reword', id: button, text: 'Buy a library that does it' }, { op: 'detail', id: button, text: 'It is cheap' }]);
    await goes([{ op: 'detail', id: button, text: 'Ask Dana first' }], 'user');
    expect(await answer(true)).toMatchObject({ ok: false });
    expect(has('Ask Dana first')).toBe(true);
    expect(has('Add the Export button')).toBe(true);
  });

  it('leaves after a week, and what cannot be read asks nothing', async () => {
    await refused([DROP('Add the Export button')]);
    expect(readHeld(db.sqlite, Date.now() + 6 * 24 * HOUR)).toHaveLength(1);
    expect(readHeld(db.sqlite, Date.now() + 8 * 24 * HOUR)).toEqual([]);
    for (const value of ['not json', '{}', '[null, {"id":"h1"}]']) {
      db.sqlite.prepare("UPDATE meta SET value = ? WHERE key = 'held_changes'").run(value);
      expect(readHeld(db.sqlite)).toEqual([]);
      expect(planView(db)).not.toContain('Waiting');
    }
    await refused([DROP('Add the Export button')]);
    expect(readHeld(db.sqlite)).toHaveLength(1);
  });

  it('a change too big to keep is asked about in the chat', async () => {
    expect(await refused([...Array.from({ length: 12 }, (_, i) => ({ op: 'detail', id: id('Add the Export button'), text: `${i} ${'long '.repeat(380)}` })), DROP('Add the Export button')])).toContain('Ask them in the chat');
    expect(readHeld(db.sqlite)).toEqual([]);
  });

  it('says that something was asked or answered without moving the plan', async () => {
    const [revision, seq] = [rev(db), readAsksSeq(db.sqlite)];
    await refused([DROP('Add the Export button')]);
    const asked = readAsksSeq(db.sqlite);
    expect(asked).toBeGreaterThan(seq);
    await answer(false);
    expect(readAsksSeq(db.sqlite)).toBeGreaterThan(asked);
    expect(rev(db)).toBe(revision);
  });
});

describe('what stays free', () => {
  beforeEach(() => { hold('dropped', 'rewritten', 'moved', 'added'); });

  it('everything the person does themselves', async () => {
    await goes([{ op: 'remove', id: id('Add the Export button') }, { op: 'reword', id: id('Write the CSV writer'), text: 'Buy a library that does it' }, { op: 'add', kind: 'step', text: 'Support Excel too', under: id('Reports export to CSV') }], 'user');
  });

  it('the work: ticking, notes, better words for the same thing, another order, a new goal with its steps', async () => {
    const writer = id('Write the CSV writer');
    await goes([
      { op: 'reword', id: writer, text: 'Write the CSV writer, streaming' },
      { op: 'move', id: writer, after: id('Add the Export button') },
      { op: 'add', kind: 'checkpoint', text: 'Reports print', as: 'cp' }, { op: 'add', kind: 'step', text: 'Choose the page size', under: '$cp' },
      { op: 'add', kind: 'step', text: 'Write a second guide', under: id('Docs') },
      { op: 'now', id: writer },
    ]);
    await goes([{ op: 'tick', id: writer, chose: 'Semicolons' }]);
    await goes([{ op: 'remove', id: writer }]);
  });

  it('a step the person asked for', async () => {
    await goes([{ op: 'add', kind: 'step', text: 'Support Excel too', under: id('Reports export to CSV'), askedFor: 'also Excel please' }]);
  });

  it('a step an agent wrote today, until it has stood long enough to count on', async () => {
    const guide = 'Draw the flow';
    await apply(db, [{ op: 'add', kind: 'step', text: guide, under: id('Docs') }], 'claude');
    await goes([{ op: 'reword', id: id(guide), text: 'Record a short film' }], 'codex');
    vi.useFakeTimers({ now: Date.now() + 9 * HOUR, toFake: ['Date'] });
    await refused([{ op: 'remove', id: id('Record a short film') }]);
  });

  it('taking a change back', async () => {
    const done = await send([{ op: 'add', kind: 'step', text: 'Write a second guide', under: id('Docs') }]);
    if (!done.ok) throw new Error('not applied');
    expect((await undo(db, done.seq, { by: 'claude' })).ok).toBe(true);
  });
});

describe('the setting', () => {
  it('is told with the plan while something is held, and costs nothing otherwise', () => {
    expect(planView(db)).not.toContain('Ask the person');
    hold('moved', 'dropped');
    expect(readAskFirst(db.sqlite)).toEqual(['dropped', 'moved']);
    expect(planView(db)).toContain('Ask the person before you drop an open item from the plan, or move a step to another goal, and send their words with the op.');
  });

  it('that cannot be read, or names something unknown, holds nothing and breaks nothing', async () => {
    for (const value of ['not json', '{"dropped":true}', '["sold"]', 'null']) {
      db.sqlite.prepare("INSERT INTO meta(key, value) VALUES ('ask_first', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(value);
      expect(readAskFirst(db.sqlite)).toEqual([]);
    }
    await goes([{ op: 'remove', id: id('Add the Export button') }]);
  });
});
