/** The roads worked out from real history: every test changes a real plan database and reads its `changes` back. */
import { afterEach, describe, expect, it } from 'vitest';

import { apply, cleanTemp, idOf, seeded, undo } from '../workspace-db/testing.js';
import type { Op, WorkspaceDb } from '../workspace-db/index.js';
import { SAID_ON_BOARD, SITTING_MS, saysTheSame } from '../workspace-db/index.js';
import { emptyLog, foldChanges, roadsView, stepActors, type LoggedChange, type RoadBlock, type RoadsRecord } from './roads.js';

afterEach(cleanTemp);

const PLAN = `# Export

## Checkpoints

- [ ] Reports export to CSV
  - [ ] Write the CSV writer
  - [ ] Add the Export button
  - [ ] Ask before a file is overwritten
    Show the file name in the question.
  - [ ] Decide: Should archived reports be exported?
    Suggested: Yes · No
- [ ] Reports print well
  - [ ] Choose the page size
- [ ] Docs
`;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const changesOf = (db: WorkspaceDb) => db.sqlite.prepare('SELECT seq, at, by, kind, rows FROM changes WHERE rows IS NOT NULL ORDER BY seq').all() as unknown as LoggedChange[];
const blocksOf = (db: WorkspaceDb): RoadBlock[] => (db.sqlite.prepare(`SELECT id, kind, parent_id AS parentId, checkpoint_id AS goal, name, detail, done, created_at AS createdAt,
  created_by AS createdBy, updated_at AS updatedAt FROM blocks WHERE kind IN ('checkpoint', 'step', 'decision') ORDER BY ord, id`).all() as any[]).map((b) => ({ ...b, done: b.done === 1 }));
const look = (db: WorkspaceDb, record: RoadsRecord = {}, now = Date.now()) =>
  roadsView({ dbId: 'x', revision: 1, log: foldChanges(emptyLog(), changesOf(db)), blocks: blocksOf(db), record, now });
/** An agent's batch, with the `rev` it would have read. */
const claude = (db: WorkspaceDb, ...ops: Op[]) => apply(db, ops.map((op) => (['reword', 'remove', 'move'].includes(op.op) ? { rev: revOf(db, String(op.id)), ...op } : op)), 'claude');
const revOf = (db: WorkspaceDb, id: string) => (db.sqlite.prepare('SELECT rev FROM blocks WHERE id = ?').get(id) as { rev: number }).rev;
const goal = (view: ReturnType<typeof look>, title: string) => view.goals.find((g) => g.title === title)!;

describe('who did each step', () => {
  it('covers every goal, also the ones the roads leave out, and forgets who is on a step after a day', async () => {
    const { db } = await seeded(PLAN);
    const [writer, size] = [idOf(db, 'Write the CSV writer'), idOf(db, 'Choose the page size')];
    await apply(db, [{ op: 'tick', id: size }], 'user');
    await apply(db, [{ op: 'now', id: writer }], 'codex');
    const actors = (now: number) => stepActors(foldChanges(emptyLog(), changesOf(db)), blocksOf(db), now);
    expect(actors(Date.now())).toEqual({ [writer]: { agents: ['codex'] }, [size]: { doneBy: 'user', doneAt: expect.any(String) } });
    expect(actors(Date.now() + DAY + HOUR)).toEqual({ [size]: { doneBy: 'user', doneAt: expect.any(String) } });
  });
});

describe('what counts as a surprise', () => {
  it('a plan that went as written has straight roads', async () => {
    const { db } = await seeded(PLAN);
    await claude(db, { op: 'now', id: idOf(db, 'Write the CSV writer') });
    await claude(db, { op: 'tick', id: idOf(db, 'Write the CSV writer') });
    const view = look(db);
    expect(view.surprises).toEqual([]);
    expect(goal(view, 'Reports export to CSV').finished).toMatchObject([{ title: 'Write the CSV writer', by: 'claude', origin: 'plan' }]);
    expect(view.quiet).toEqual({ open: 2, done: 0 });
  });

  it('dropped steps are one surprise per goal, with the reason and what came instead', async () => {
    const { db } = await seeded(PLAN);
    const cp = idOf(db, 'Reports export to CSV');
    await claude(db,
      { op: 'remove', id: idOf(db, 'Ask before a file is overwritten'), why: 'The browser asks already' },
      { op: 'remove', id: idOf(db, 'Add the Export button') },
      { op: 'add', kind: 'step', text: 'Export from the menu', under: cp });
    expect(look(db).surprises).toMatchObject([{
      kind: 'dropped', size: 'big', goal: cp, by: 'claude', why: 'The browser asks already', back: 'restore',
      items: [{ title: 'Ask before a file is overwritten' }, { title: 'Add the Export button' }], instead: [{ title: 'Export from the menu' }],
    }]);
  });

  it('what the person does to their own plan never surprises them', async () => {
    const { db } = await seeded(PLAN);
    await apply(db, [{ op: 'remove', id: idOf(db, 'Add the Export button'), rev: 1 }, { op: 'reword', id: idOf(db, 'Write the CSV writer'), rev: 1, text: 'Buy a library for it' }]);
    await apply(db, [{ op: 'move', id: idOf(db, 'Ask before a file is overwritten'), under: idOf(db, 'Docs') }]);
    expect(look(db).surprises).toEqual([]);
  });

  it('removing a finished step, or one the agent added itself since the last look, drops nothing', async () => {
    const { db } = await seeded(PLAN);
    const since = new Date().toISOString();
    const writer = idOf(db, 'Write the CSV writer');
    await claude(db, { op: 'tick', id: writer });
    await claude(db, { op: 'remove', id: writer });
    await claude(db, { op: 'add', kind: 'step', text: 'Own idea', under: idOf(db, 'Docs') });
    await claude(db, { op: 'remove', id: idOf(db, 'Own idea') });
    expect(look(db, { since }).surprises).toEqual([]);
  });

  it('a step an agent wrote counts as the plan once work began with it in place, or it stood for a sitting', async () => {
    const { db } = await seeded(PLAN);
    const docs = idOf(db, 'Docs');
    await claude(db, { op: 'add', kind: 'step', text: 'Write the guide', under: docs }, { op: 'add', kind: 'step', text: 'Record a video', under: docs });
    const early = new Date(Date.now() - HOUR).toISOString();
    db.sqlite.prepare("UPDATE changes SET rows = replace(rows, (SELECT created_at FROM blocks WHERE name = 'Record a video'), ?)").run(early);
    await claude(db, { op: 'tick', id: idOf(db, 'Write the guide') });
    await claude(db, { op: 'remove', id: idOf(db, 'Record a video') });
    expect(look(db).surprises).toMatchObject([{ kind: 'dropped', items: [{ title: 'Record a video' }] }]);
  });

  it('an undone removal is no surprise any more', async () => {
    const { db } = await seeded(PLAN);
    const { seq } = await claude(db, { op: 'remove', id: idOf(db, 'Add the Export button') });
    expect(look(db).surprises).toHaveLength(1);
    expect((await undo(db, seq, { by: 'user' })).ok).toBe(true);
    expect(look(db).surprises).toEqual([]);
  });

  it('a removed goal keeps a road that says it is gone', async () => {
    const { db } = await seeded(PLAN);
    await claude(db, { op: 'remove', id: idOf(db, 'Reports print well'), cascade: true, why: 'Nobody prints' });
    const view = look(db);
    expect(view.surprises).toMatchObject([{ kind: 'dropped', back: null, why: 'Nobody prints', items: [{ title: 'Choose the page size' }] }]);
    expect(goal(view, 'Reports print well')).toMatchObject({ gone: true, next: [] });
  });

  it('a step that says something else is a surprise; better words for the same step are not', async () => {
    const { db } = await seeded(PLAN);
    const id = idOf(db, 'Ask before a file is overwritten');
    await claude(db, { op: 'reword', id, text: 'Ask before an existing file is overwritten' });
    expect(look(db).surprises).toEqual([]);
    await claude(db, { op: 'reword', id, text: 'Overwrite files without a question', why: 'Fewer clicks' });
    expect(look(db).surprises).toMatchObject([{ kind: 'rewritten', before: 'Ask before a file is overwritten', after: 'Overwrite files without a question', why: 'Fewer clicks', back: 'reword' }]);
  });

  it('a step that drifts a few words at a time is caught, from the words the person knew', async () => {
    const { db } = await seeded(PLAN);
    const id = idOf(db, 'Ask before a file is overwritten');
    for (const text of ['Ask before a big file is overwritten', 'Warn after a big file is overwritten', 'Warn after a big export']) await claude(db, { op: 'reword', id, text });
    expect(look(db).surprises).toMatchObject([{ before: 'Ask before a file is overwritten', after: 'Warn after a big export' }]);
  });

  it('two rewrites are one surprise from the words the person knew, and none when the old words are back', async () => {
    const { db } = await seeded(PLAN);
    const id = idOf(db, 'Add the Export button');
    await claude(db, { op: 'reword', id, text: 'Put sharing in a menu' });
    await claude(db, { op: 'reword', id, text: 'Send everything by mail' });
    expect(look(db).surprises).toMatchObject([{ kind: 'rewritten', before: 'Add the Export button', after: 'Send everything by mail' }]);
    await claude(db, { op: 'reword', id, text: 'Add the Export button' });
    expect(look(db).surprises).toEqual([]);
  });

  it('a few moved steps are small, many are big, and moved back is nothing', async () => {
    const { db } = await seeded(PLAN);
    const docs = idOf(db, 'Docs');
    const cp = idOf(db, 'Reports export to CSV');
    const steps = ['Write the CSV writer', 'Add the Export button', 'Ask before a file is overwritten'].map((name) => idOf(db, name));
    await claude(db, { op: 'move', id: steps[0]!, under: docs });
    expect(look(db).surprises).toMatchObject([{ kind: 'moved', size: 'small', goal: cp, items: [{ id: steps[0], to: docs }], back: 'move' }]);
    await claude(db, { op: 'move', id: steps[0]!, under: cp });
    expect(look(db).surprises).toEqual([]);
    await claude(db, ...steps.map((id) => ({ op: 'move', id, under: docs, why: 'Docs come first' })));
    expect(look(db).surprises).toMatchObject([{ kind: 'moved', size: 'big', why: 'Docs come first' }]);
  });

  it('a choice made for the person is a surprise only when an agent finished the step with it', async () => {
    const { db } = await seeded(PLAN);
    await claude(db, { op: 'tick', id: idOf(db, 'Write the CSV writer'), chose: 'Semicolons, because Excel here wants them', notTried: 'Files over 1 GB' });
    const view = look(db);
    expect(view.surprises).toMatchObject([{ kind: 'chose', size: 'big', after: 'Semicolons, because Excel here wants them', back: null }]);
    expect(goal(view, 'Reports export to CSV').finished[0]).toMatchObject({ notTried: 'Files over 1 GB' });
  });

  it('steps added before work starts are the plan; later ones are small surprises, together, unless someone asked for them', async () => {
    const { db } = await seeded(PLAN);
    const cp = idOf(db, 'Reports export to CSV');
    await claude(db, { op: 'add', kind: 'step', text: 'Planned up front', under: cp });
    expect(look(db).surprises).toEqual([]);
    await claude(db, { op: 'tick', id: idOf(db, 'Write the CSV writer') });
    const late = new Date(Date.now() + HOUR).toISOString();
    await claude(db, { op: 'add', kind: 'step', text: 'Late one', under: cp }, { op: 'add', kind: 'step', text: 'Late two', under: cp });
    await claude(db, { op: 'add', kind: 'step', text: 'Asked one', under: cp, askedFor: 'please also do this' });
    db.sqlite.prepare("UPDATE blocks SET created_at = ? WHERE name LIKE 'Late%' OR name LIKE 'Asked%'").run(late);
    const view = look(db, {}, Date.now() + 2 * HOUR);
    expect(view.surprises).toMatchObject([{ kind: 'added', size: 'small', items: [{ title: 'Late one' }, { title: 'Late two' }] }]);
  });
});

describe('what the person already knows', () => {
  it('an answered surprise leaves the list but stays in the story, until the next sitting starts from there', async () => {
    const { db } = await seeded(PLAN);
    await claude(db, { op: 'remove', id: idOf(db, 'Add the Export button') });
    const [surprise] = look(db).surprises;
    // Answered after it happened, also when the clock has not moved on between the two
    const at = new Date(Date.parse(surprise!.at) + 1).toISOString();
    const record: RoadsRecord = { since: new Date(Date.now() - DAY).toISOString(), levelAt: at, known: { [surprise!.id]: at } };
    expect(look(db, record)).toMatchObject({ surprises: [], known: [{ id: surprise!.id }] });
    const later = look(db, record, Date.now() + SITTING_MS + HOUR);
    expect(later.known).toEqual([]);
    expect(later.from).toBe(at);
  });

  it('a plan younger than a week starts where it was written, and its first steps are the plan whoever wrote them', async () => {
    const { db } = await seeded(PLAN);
    await apply(db, [{ op: 'add', kind: 'step', text: 'My own first step', under: idOf(db, 'Docs') }]);
    await claude(db, { op: 'tick', id: idOf(db, 'My own first step') });
    const view = look(db, {}, Date.now() + HOUR);
    expect(Date.parse(view.to) - Date.parse(view.from)).toBeLessThan(2 * HOUR);
    expect(goal(view, 'Docs').finished).toMatchObject([{ origin: 'plan' }]);
  });

  it('an unanswered surprise never scrolls away', async () => {
    const { db } = await seeded(PLAN);
    const since = new Date(Date.now() - HOUR).toISOString();
    await claude(db, { op: 'remove', id: idOf(db, 'Add the Export button') });
    const view = look(db, { since }, Date.now() + 20 * DAY);
    expect(view.surprises).toHaveLength(1);
    expect(Date.parse(view.from)).toBeLessThan(Date.parse(view.surprises[0]!.at));
  });
});

describe('settling a change more than once', () => {
  it('compares a later rewrite with the words the person said are fine, not with the first ones', async () => {
    const { db } = await seeded(PLAN);
    const id = idOf(db, 'Add the Export button');
    await claude(db, { op: 'reword', id, text: 'Put sharing in a menu' });
    const [first] = look(db).surprises;
    const record: RoadsRecord = { since: new Date(Date.now() - DAY).toISOString(), known: { [first!.id]: new Date().toISOString() } };
    expect(look(db, record).surprises).toEqual([]);
    await claude(db, { op: 'reword', id, text: 'Send everything by mail' });
    const view = look(db, record);
    expect(view.surprises).toMatchObject([{ before: 'Put sharing in a menu', after: 'Send everything by mail' }]);
    expect(view.known).toMatchObject([{ id: first!.id, before: 'Add the Export button', after: 'Put sharing in a menu', back: null }]);
  });

  it('the person changing the step themselves settles what an agent did to it', async () => {
    const { db } = await seeded(PLAN);
    const id = idOf(db, 'Add the Export button');
    await claude(db, { op: 'reword', id, text: 'Put sharing in a menu' }, { op: 'move', id: idOf(db, 'Write the CSV writer'), under: idOf(db, 'Docs') });
    expect(look(db).surprises).toHaveLength(2);
    await apply(db, [{ op: 'reword', id, rev: revOf(db, id), text: 'Something of my own' }, { op: 'move', id: idOf(db, 'Write the CSV writer'), under: idOf(db, 'Reports print well') }]);
    expect(look(db).surprises).toEqual([]);
  });
});

describe('what comes next', () => {
  it('shows every agent on its own step, and a decision as waiting for the person', async () => {
    const { db } = await seeded(PLAN);
    await claude(db, { op: 'now', id: idOf(db, 'Add the Export button') });
    await apply(db, [{ op: 'now', id: idOf(db, 'Choose the page size') }], 'codex');
    const view = look(db);
    expect(goal(view, 'Reports export to CSV').next).toMatchObject([{ title: 'Add the Export button', agents: ['claude'] }, { yours: true }]);
    expect(goal(view, 'Reports print well').next).toMatchObject([{ title: 'Choose the page size', agents: ['codex'] }]);
    expect(goal(look(db, {}, Date.now() + 2 * DAY), 'Reports print well')).toBeUndefined();
  });
});

describe('steps that belong to no goal', () => {
  const LOOSE = `${PLAN}
## Loose ends

- [ ] Tell the support team
- [ ] Rename the menu entry
`;
  it('have a road of their own once something happened to them, and only then', async () => {
    const { db } = await seeded(LOOSE);
    expect(look(db).goals.some((g) => g.outside)).toBe(false);
    await claude(db, { op: 'tick', id: idOf(db, 'Tell the support team') });
    await claude(db, { op: 'remove', id: idOf(db, 'Rename the menu entry'), why: 'It is fine' });
    const view = look(db);
    expect(view.goals.slice(1)).toMatchObject([{ id: '', title: 'Outside the goals', outside: true, finished: [{ title: 'Tell the support team', origin: 'plan' }] }]);
    expect(view.surprises).toMatchObject([{ kind: 'dropped', goal: '', why: 'It is fine' }]);
    expect(view.quiet).toEqual({ open: 2, done: 0 });
  });
});

it('a step the person only said yes to is not one they asked for', async () => {
  const { db } = await seeded(PLAN);
  const under = idOf(db, 'Reports export to CSV');
  await claude(db, { op: 'tick', id: idOf(db, 'Write the CSV writer') });
  await claude(db, { op: 'add', kind: 'step', text: 'Support Excel too', under, askedFor: SAID_ON_BOARD }, { op: 'add', kind: 'step', text: 'Name the file', under, askedFor: 'Use the report name' });
  db.sqlite.prepare("UPDATE blocks SET created_at = ? WHERE name IN ('Support Excel too', 'Name the file')").run(new Date(Date.now() + HOUR).toISOString());
  await claude(db, { op: 'tick', id: idOf(db, 'Support Excel too') }, { op: 'tick', id: idOf(db, 'Name the file') });
  const [, yes, asked] = goal(look(db, {}, Date.now() + 2 * HOUR), 'Reports export to CSV').finished;
  expect(yes).toMatchObject({ title: 'Support Excel too', origin: 'added', agreed: true });
  expect(yes).not.toHaveProperty('askedFor');
  expect(asked).toMatchObject({ origin: 'asked', askedFor: 'Use the report name' });
});

describe('reading only what is new', () => {
  it('a log fed change by change, with repeats, is the log fed at once', async () => {
    const { db } = await seeded(PLAN);
    const cp = idOf(db, 'Reports export to CSV');
    await claude(db, { op: 'now', id: idOf(db, 'Write the CSV writer') });
    await claude(db, { op: 'tick', id: idOf(db, 'Write the CSV writer') });
    await claude(db, { op: 'reword', id: idOf(db, 'Add the Export button'), text: 'Mail it' });
    await claude(db, { op: 'remove', id: idOf(db, 'Ask before a file is overwritten') }, { op: 'add', kind: 'step', text: 'Other', under: cp });
    const changes = changesOf(db);
    const steady = emptyLog();
    for (let i = 0; i < changes.length; i += 1) foldChanges(steady, changes.slice(Math.max(0, i - 1), i + 1));
    expect(steady).toEqual(foldChanges(emptyLog(), changes));
  });

  it('a change it cannot read costs that change only', () => {
    const log = foldChanges(emptyLog(), [{ seq: 1, at: 'x', by: 'claude', kind: 'batch', rows: '{broken' }, { seq: 2, at: 'x', by: 'claude', kind: 'import', rows: '[]' }]);
    expect(log.seq).toBe(2);
    expect(log.events).toEqual([]);
  });

  it('compares words, not letters or order', () => {
    expect(saysTheSame('Add the Export button', 'Button: add the export')).toBe(true);
    expect(saysTheSame('Show what a file change will do before you allow it', 'Chat accepts file edits inside the workspace without asking')).toBe(false);
    expect(saysTheSame('Lägg till knappen', 'Lägg till knappen för export')).toBe(true);
    expect(saysTheSame('', 'Anything')).toBe(true);
  });
});

describe('what the person had agreed to', () => {
  it('is no surprise, and is told with their words when the roads are played', async () => {
    const { db } = await seeded(PLAN);
    const button = idOf(db, 'Add the Export button');
    await claude(db, { op: 'remove', id: button, agreed: 'Yes, the menu is enough' }, { op: 'remove', id: idOf(db, 'Ask before a file is overwritten') });
    const view = look(db);
    expect(view.surprises).toMatchObject([{ kind: 'dropped', items: [{ title: 'Ask before a file is overwritten' }] }]);
    expect(view.surprises[0]).not.toHaveProperty('agreed');
    expect(view.known).toMatchObject([{ kind: 'dropped', agreed: 'Yes, the menu is enough', items: [{ id: button }], back: null }]);
    expect(new Set([...view.surprises, ...view.known].map((s) => s.id)).size).toBe(2);
  });

  it('settles the words and the goal of a step, and what an agent does to them afterwards is new', async () => {
    const { db } = await seeded(PLAN);
    const writer = idOf(db, 'Write the CSV writer');
    await claude(db, { op: 'reword', id: writer, text: 'Buy a library that does it', agreed: 'Buy one' });
    await claude(db, { op: 'move', id: writer, under: idOf(db, 'Docs'), agreed: 'Put it there' });
    expect(look(db).surprises).toEqual([]);
    expect(look(db).known.map((s) => [s.kind, s.agreed])).toEqual([['rewritten', 'Buy one'], ['moved', 'Put it there']]);
    await claude(db, { op: 'reword', id: writer, text: 'Ask another team for their exporter' });
    expect(look(db).surprises).toMatchObject([{ kind: 'rewritten', before: 'Buy a library that does it', after: 'Ask another team for their exporter' }]);
  });
});

describe('how often a rule would have asked last week', () => {
  it('counts a change once for each kind, only what the rule would hold, and nothing older than the week', async () => {
    const { db } = await seeded(PLAN);
    const cp = idOf(db, 'Reports export to CSV');
    await claude(db, { op: 'remove', id: idOf(db, 'Add the Export button') }, { op: 'remove', id: idOf(db, 'Ask before a file is overwritten') });
    await claude(db, { op: 'reword', id: idOf(db, 'Write the CSV writer'), text: 'Buy a library that does it' });
    await claude(db, { op: 'add', kind: 'step', text: 'Before the work', under: cp });
    await claude(db, { op: 'tick', id: idOf(db, 'Before the work') });
    await claude(db, { op: 'add', kind: 'step', text: 'On the way', under: cp }, { op: 'add', kind: 'step', text: 'Asked for', under: cp, askedFor: 'that one too' });
    await claude(db, { op: 'remove', id: idOf(db, 'On the way') });
    await claude(db, { op: 'remove', id: idOf(db, 'Choose the page size'), agreed: 'Yes' });
    await apply(db, [{ op: 'remove', id: idOf(db, 'Docs'), rev: 1 }]);
    expect(look(db).askFirst).toEqual({ on: [], week: { dropped: 1, rewritten: 1, moved: 0, added: 1 } });
    expect(look(db, {}, Date.now() + 8 * DAY).askFirst.week).toEqual({ dropped: 0, rewritten: 0, moved: 0, added: 0 });
  });
});
