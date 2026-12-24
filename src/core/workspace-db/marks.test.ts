/** What an agent can say with a plan change: why, what it chose, what nobody tried, and who asked. */
import { afterEach, describe, expect, it } from 'vitest';

import { exportPlanMarkdown, stepMarks, stripExport, type ChangedRow } from './index.js';
import { apply, applyBatch, cleanTemp, idOf, rev, seeded, undo } from './testing.js';

afterEach(cleanTemp);

type Db = Awaited<ReturnType<typeof seeded>>['db'];
const PLAN = `# Export\n\n## Checkpoints\n\n- [ ] Reports export to CSV\n  - [ ] Write the CSV writer\n    Keep it small.\n  - [ ] Add the Export button\n- [ ] Docs\n`;
const detailOf = (db: Db, name: string) => (db.sqlite.prepare('SELECT detail FROM blocks WHERE name = ?').get(name) as { detail: string }).detail;
const rowsOf = (db: Db, seq: number) => JSON.parse((db.sqlite.prepare('SELECT rows FROM changes WHERE seq = ?').get(seq) as { rows: string }).rows) as ChangedRow[];
const refused = async (db: Db, op: Record<string, unknown> & { op: string }) => {
  const result = await applyBatch(db, { ifRevision: rev(db), ops: [op] }, { by: 'claude' });
  if (result.ok) throw new Error('expected a refusal');
  return result.errors[0]!.message;
};

describe('marks on a step', () => {
  it('are plain detail lines, after what was there, and read back', async () => {
    const { db } = await seeded(PLAN);
    await apply(db, [{ op: 'tick', id: idOf(db, 'Write the CSV writer'), chose: 'Semicolons', notTried: 'Files over 1 GB' }], 'claude');
    expect(stepMarks(detailOf(db, 'Write the CSV writer'))).toEqual({ chose: 'Semicolons', notTried: 'Files over 1 GB' });
    expect(stripExport(exportPlanMarkdown(db))).toContain('  - [x] Write the CSV writer\n    Keep it small.\n    Chose: Semicolons\n    Not tried: Files over 1 GB\n');
  });

  it('replace the mark that was there, also on a step that is done already', async () => {
    const { db } = await seeded(PLAN);
    const id = idOf(db, 'Write the CSV writer');
    await apply(db, [{ op: 'tick', id, notTried: 'Files over 1 GB' }], 'claude');
    await apply(db, [{ op: 'tick', id, notTried: 'Files over 5 GB' }], 'claude');
    expect(detailOf(db, 'Write the CSV writer').match(/Not tried:/g)).toHaveLength(1);
    expect(stepMarks(detailOf(db, 'Write the CSV writer')).notTried).toBe('Files over 5 GB');
  });

  it('go on a new step too, and only on steps', async () => {
    const { db } = await seeded(PLAN);
    const under = idOf(db, 'Docs');
    await apply(db, [{ op: 'add', kind: 'step', text: 'Write a guide', under, askedFor: 'a guide for new people' }], 'claude');
    expect(stepMarks(detailOf(db, 'Write a guide'))).toEqual({ askedFor: 'a guide for new people' });
    expect(await refused(db, { op: 'add', kind: 'checkpoint', text: 'Later', askedFor: 'x' })).toMatch(/step/);
  });

  it('a mark over several lines stays one line, so it cannot add a step', async () => {
    const { db } = await seeded(PLAN);
    await apply(db, [{ op: 'tick', id: idOf(db, 'Write the CSV writer'), chose: 'one\n  - [ ] two' }], 'claude');
    expect(stripExport(exportPlanMarkdown(db))).toContain('    Chose: one - [ ] two\n  - [ ] Add the Export button');
  });

  it('refuses a mark that is empty or too long, and names the field for a near miss', async () => {
    const { db } = await seeded(PLAN);
    const id = idOf(db, 'Write the CSV writer');
    expect(await refused(db, { op: 'tick', id, chose: '  ' })).toMatch(/chose/);
    expect(await refused(db, { op: 'tick', id, chose: 'x'.repeat(401) })).toMatch(/400/);
    expect(await refused(db, { op: 'tick', id, untested: 'x' })).toMatch(/notTried/);
    expect(stripExport(exportPlanMarkdown(db))).toContain('- [ ] Write the CSV writer\n    Keep it small.\n  - [ ] Add');
  });
});

describe('why', () => {
  it('stays with the change and never enters the plan', async () => {
    const { db } = await seeded(PLAN);
    const id = idOf(db, 'Add the Export button');
    const { seq } = await apply(db, [{ op: 'remove', id, rev: 1, why: 'The menu has it' }], 'claude');
    expect(rowsOf(db, seq).find((r) => r.id === id)).toMatchObject({ after: null, why: 'The menu has it' });
    expect(exportPlanMarkdown(db)).not.toContain('The menu has it');
    expect((await undo(db, seq, { by: 'user' })).ok).toBe(true);
    expect(idOf(db, 'Add the Export button')).toBe(id);
  });

  it('is kept for a rewrite, a small edit and a move', async () => {
    const { db } = await seeded(PLAN);
    const id = idOf(db, 'Add the Export button');
    const why = async (op: Record<string, unknown> & { op: string }) => rowsOf(db, (await apply(db, [op], 'claude')).seq).find((r) => r.id === id)?.why;
    expect(await why({ op: 'reword', id, rev: 1, text: 'Put it in the menu', why: 'Room' })).toBe('Room');
    expect(await why({ op: 'edit', id, find: 'menu', replace: 'toolbar', why: 'Seen sooner' })).toBe('Seen sooner');
    expect(await why({ op: 'move', id, under: idOf(db, 'Docs'), why: 'It is only words' })).toBe('It is only words');
  });
});
