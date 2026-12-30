/** The roads through the app's routes, on a workspace really moved to its database. What is refused comes first. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { Hono } from 'hono';

import { registerPlanFileRoutes } from './plan-file-routes.js';
import { registerRoadRoutes } from './road-routes.js';
import { getStorageProvider, setActiveStorageProvider } from '../core/adapters/registry.js';
import { migrateWorkspace } from '../core/migration/plan-migrate.js';
import { dbPollToken } from '../core/board/screen-events.js';
import { closeAppDb } from '../core/database/workspace-db-app.js';
import { workspaceNeeds } from '../core/questions/needs-you.js';
import { applyBatch, exportPlanMarkdown, openWorkspaceDb, readDbId, readRevision, stripExport, type Op } from '../core/workspace-db/index.js';
import type { RoadsView } from '../shared/roads.js';

const PLAN = `# Export

## Checkpoints

- [ ] Reports export to CSV
  - [ ] Write the CSV writer
  - [ ] Ask before a file is overwritten
    Show the file name.
    - [ ] Also for folders
  - [ ] Decide: Should archived reports be exported?
    Suggested: Yes · No
    If no answer: no
- [ ] Docs
`;

let root: string;
let app: Hono;

async function call(method: 'GET' | 'POST', url: string, body?: unknown): Promise<{ status: number; body: { roads: RoadsView; error?: string; code?: string } }> {
  const response = await app.request(url, { method, ...(body !== undefined ? { headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) } : {}) });
  return { status: response.status, body: await response.json() as never };
}
const roads = async () => (await call('GET', '/api/workspace/csv/roads')).body.roads;
const known = (dbId: string, ids: string[]) => call('POST', '/api/workspace/csv/roads/known', { dbId, ids });
const unknown = (dbId: string, ids: string[]) => call('POST', '/api/workspace/csv/roads/unknown', { dbId, ids });
const back = (dbId: string, id: string) => call('POST', '/api/workspace/csv/roads/back', { dbId, id });

/** Another process with the same database, as an agent's CLI is. */
async function withDb<T>(run: (db: ReturnType<typeof openWorkspaceDb>) => T | Promise<T>): Promise<T> {
  const db = openWorkspaceDb(root, { busy: 'cli', backups: false });
  try { return await run(db); } finally { db.close(); }
}
const id = (name: string) => withDb((db) => (db.sqlite.prepare('SELECT id FROM blocks WHERE name = ? ORDER BY ord').get(name) as { id: string }).id);
const plan = () => withDb((db) => stripExport(exportPlanMarkdown(db)));
const claude = (...ops: Op[]) => withDb(async (db) => {
  const withRev = ops.map((op) => (op.op === 'remove' || op.op === 'reword' ? { ...op, rev: (db.sqlite.prepare('SELECT rev FROM blocks WHERE id = ?').get(op.id as string) as { rev: number }).rev } : op));
  const result = await applyBatch(db, { ops: withRev, ifRevision: readRevision(db.sqlite), dbId: readDbId(db.sqlite) }, { by: 'claude' });
  expect(result.ok, JSON.stringify(result)).toBe(true);
});

beforeEach(async () => {
  setActiveStorageProvider(getStorageProvider('local'));
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'road-routes-')));
  await fs.writeFile(path.join(root, 'contextspace.json'), JSON.stringify({ id: 'csv', name: 'CSV export', branchName: 'feat/csv', description: 'Add CSV export', repos: [], assistants: [] }));
  await fs.writeFile(path.join(root, 'PLAN.md'), PLAN);
  app = new Hono();
  registerRoadRoutes(app, async (name) => (name === 'csv' ? root : null));
  registerPlanFileRoutes(app, async (name) => (name === 'csv' ? root : null));
});
const move = () => migrateWorkspace(root, { by: 'user', findOlderWriters: async () => [], backup: false });

afterEach(async () => {
  await closeAppDb();
  await fs.rm(root, { recursive: true, force: true });
});

describe('what the routes refuse', () => {
  it('a plan in a file has no roads, and nothing to answer', async () => {
    expect(await call('GET', '/api/workspace/csv/roads')).toEqual({ status: 200, body: { roads: null } });
    expect((await known('x', ['1:dropped:a'])).status).toBe(409);
    expect((await call('GET', '/api/workspace/other/roads')).status).toBe(404);
  });

  it('a request that is not one, an answer for another database, and an answer to nothing', async () => {
    await move();
    const { dbId } = await roads();
    expect((await call('POST', '/api/workspace/csv/roads/known', '{')).status).toBe(400);
    expect((await known(dbId, [])).status).toBe(400);
    expect((await known('0000000000000000', ['1:dropped:a'])).status).toBe(409);
    expect((await back(dbId, '1:dropped:a')).status).toBe(409);
    expect((await known(dbId, ['1:dropped:a'])).status).toBe(200);
  });
});

describe('who did each step', () => {
  const actors = async () => (await call('GET', '/api/workspace/csv/plan/actors')).body as unknown as { steps: Record<string, unknown> };

  it('a plan in a file does not say, and a workspace that is not there is not found', async () => {
    expect(await actors()).toEqual({ steps: {} });
    expect((await call('GET', '/api/workspace/other/plan/actors')).status).toBe(404);
  });

  it('names who ticked a step and who is on one, also after the app started again', async () => {
    await move();
    const [writer, ask, folders] = [await id('Write the CSV writer'), await id('Ask before a file is overwritten'), await id('Also for folders')];
    expect(await actors()).toEqual({ steps: {} });
    await claude({ op: 'tick', id: writer }, { op: 'now', id: folders });
    const expected = { steps: { [writer]: { doneBy: 'claude', doneAt: expect.any(String) }, [folders]: { agents: ['claude'] } } };
    expect(await actors()).toEqual(expected);
    // Reading the roads goes on from the same history.
    await roads();
    expect(await actors()).toEqual(expected);
    await closeAppDb();
    expect(await actors()).toEqual(expected);

    // A step that is opened again was not done by anyone, and a finished one is not worked on.
    await claude({ op: 'untick', id: writer }, { op: 'tick', id: folders }, { op: 'tick', id: ask });
    expect(await actors()).toEqual({ steps: { [ask]: { doneBy: 'claude', doneAt: expect.any(String) }, [folders]: { doneBy: 'claude', doneAt: expect.any(String) } } });
  });
});

describe('answering', () => {
  beforeEach(move);

  it('"Fine by me" is remembered by the database, without moving the plan', async () => {
    await claude({ op: 'remove', id: await id('Write the CSV writer') });
    const before = await roads();
    expect(before.surprises).toHaveLength(1);
    const answer = (await known(before.dbId, [before.surprises[0]!.id])).body.roads;
    expect(answer).toMatchObject({ surprises: [], known: [{ kind: 'dropped' }], revision: before.revision });
    await closeAppDb();
    expect((await roads()).surprises).toEqual([]);
    expect(await withDb((db) => (db.sqlite.prepare("SELECT count(*) AS n FROM seen WHERE reader = '#roads'").get() as { n: number }).n)).toBe(1);
  });

  it('answering one leaves the other, and only the last answer levels the roads', async () => {
    await claude({ op: 'remove', id: await id('Write the CSV writer') }, { op: 'reword', id: await id('Ask before a file is overwritten'), text: 'Never warn anyone' });
    const view = await roads();
    expect(view.surprises.map((s) => s.kind).sort()).toEqual(['dropped', 'rewritten']);
    const record = () => withDb((db) => JSON.parse((db.sqlite.prepare("SELECT seen FROM seen WHERE reader = '#roads'").get() as { seen: string }).seen) as { levelAt?: string });
    await known(view.dbId, [view.surprises[0]!.id]);
    expect((await record()).levelAt).toBeUndefined();
    await known(view.dbId, [view.surprises[1]!.id]);
    expect((await record()).levelAt).toBeDefined();
  });

  it('"Fine by me" can be taken back once, and with it the plan it said they know', async () => {
    const record = () => withDb((db) => JSON.parse((db.sqlite.prepare("SELECT seen FROM seen WHERE reader = '#roads'").get() as { seen: string }).seen) as { levelAt?: string; known: object });
    await claude({ op: 'remove', id: await id('Docs') });
    const first = await roads();
    await known(first.dbId, [first.surprises[0]!.id]);
    const levelled = (await record()).levelAt;
    expect(levelled).toBeDefined();
    await claude({ op: 'reword', id: await id('Ask before a file is overwritten'), text: 'Never warn anyone' });
    const second = await roads();
    const ids = second.surprises.map((s) => s.id);
    await known(second.dbId, ids);

    const undone = await unknown(second.dbId, ids);
    expect(undone.status, JSON.stringify(undone.body)).toBe(200);
    expect(undone.body.roads.surprises).toEqual(second.surprises);
    expect(undone.body.roads.revision).toBe(second.revision);
    expect(await record()).toMatchObject({ levelAt: levelled, known: { [first.surprises[0]!.id]: expect.any(String) } });
    expect((await unknown(second.dbId, ids)).status).toBe(409);
  });

  it('an answer is not taken back over a later one, over a step put back, or in another database', async () => {
    await claude({ op: 'remove', id: await id('Write the CSV writer') }, { op: 'reword', id: await id('Ask before a file is overwritten'), text: 'Never warn anyone' });
    const view = await roads();
    const [one, two] = view.surprises.map((s) => s.id);
    await known(view.dbId, [one!]);
    expect((await unknown('0000000000000000', [one!])).status).toBe(409);
    expect((await unknown(view.dbId, [two!])).status).toBe(409);
    expect((await back(view.dbId, two!)).status).toBe(200);
    expect(await unknown(view.dbId, [one!])).toMatchObject({ status: 409, body: { error: expect.stringContaining('answered since') } });
    expect((await roads()).surprises).toEqual([]);
  });

  it('dropped steps come back in their place in the tree, with their words and lines, and a second press changes nothing', async () => {
    await claude({ op: 'remove', id: await id('Ask before a file is overwritten'), cascade: true }, { op: 'remove', id: await id('Should archived reports be exported?') });
    const view = await roads();
    const answer = await back(view.dbId, view.surprises[0]!.id);
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(answer.body.roads.surprises).toEqual([]);
    const text = await plan();
    expect(text).toContain('  - [ ] Ask before a file is overwritten\n    Show the file name.\n    - [ ] Also for folders\n  - [ ] Decide: Should archived reports be exported?\n    Suggested: Yes · No\n    If no answer: no\n');
    expect((await back(view.dbId, view.surprises[0]!.id)).status).toBe(409);
    expect(await plan()).toBe(text);
  });

  it('a rewritten step gets its words again, and moved steps go home', async () => {
    await claude({ op: 'reword', id: await id('Ask before a file is overwritten'), text: 'Never warn anyone' }, { op: 'move', id: await id('Write the CSV writer'), under: await id('Docs') });
    let view = await roads();
    for (const kind of ['rewritten', 'moved']) {
      const answer = await back(view.dbId, view.surprises.find((s) => s.kind === kind)!.id);
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
      view = answer.body.roads;
    }
    expect(view.surprises).toEqual([]);
    const text = await plan();
    expect(text).toContain('Ask before a file is overwritten');
    expect(text.indexOf('Write the CSV writer')).toBeLessThan(text.indexOf('Docs'));
  });

  it('reads each change once: history it has read can go, and the roads stay', async () => {
    await claude({ op: 'remove', id: await id('Write the CSV writer') });
    const before = await roads();
    await withDb((db) => { db.sqlite.prepare("UPDATE changes SET rows = '{broken'").run(); });
    expect((await roads()).surprises).toEqual(before.surprises);
  });

  it('sees an agent\'s change made between two reads', async () => {
    expect((await roads()).surprises).toEqual([]);
    await claude({ op: 'remove', id: await id('Write the CSV writer'), why: 'A library does it' });
    expect((await roads()).surprises).toMatchObject([{ kind: 'dropped', why: 'A library does it' }]);
  });
});

describe('asked first', () => {
  beforeEach(move);
  const askFirst = (dbId: string, kinds: unknown) => call('POST', '/api/workspace/csv/roads/ask-first', { dbId, kinds });

  it('refuses kinds it does not know and a plan that was replaced, and changes nothing', async () => {
    const { dbId } = await roads();
    expect((await askFirst(dbId, ['sold'])).status).toBe(400);
    expect((await askFirst(dbId, 'dropped')).status).toBe(400);
    expect((await askFirst('0000000000000000', ['dropped'])).status).toBe(409);
    expect((await roads()).askFirst.on).toEqual([]);
  });

  it('holds an agent in another process from the next change on, and lets go when it is taken off', async () => {
    const { dbId, revision } = await roads();
    const set = await askFirst(dbId, ['dropped']);
    expect(set.body.roads).toMatchObject({ revision, askFirst: { on: ['dropped'] }, surprises: [] });
    const drop = { op: 'remove', id: await id('Docs'), rev: 1 };
    const tried = await withDb((db) => applyBatch(db, { ops: [drop], ifRevision: revision, dbId }, { by: 'claude' }));
    expect(tried).toMatchObject({ ok: false, errors: [{ code: 'ask_first' }] });
    expect(await plan()).toContain('- [ ] Docs');
    expect((await askFirst(dbId, [])).body.roads.askFirst.on).toEqual([]);
    await claude(drop);
    expect((await roads()).surprises).toMatchObject([{ kind: 'dropped' }]);
  });

  const answer = (dbId: string, id: string, yes: unknown = true) => call('POST', '/api/workspace/csv/roads/answer', { dbId, id, yes });
  const tryDrop = async (name: string, by = 'claude') => {
    const drop = { op: 'remove', id: await id(name), rev: 1, cascade: true, why: 'Nobody reads them' };
    return withDb((db) => applyBatch(db, { ops: [drop], ifRevision: readRevision(db.sqlite), dbId: readDbId(db.sqlite) }, { by }));
  };

  it('asks the person what the agent wanted, and does it on their yes, once', async () => {
    const { dbId } = await roads();
    await askFirst(dbId, ['dropped']);
    const token = await dbPollToken(root);
    expect((await tryDrop('Ask before a file is overwritten')).ok).toBe(false);
    expect(await dbPollToken(root)).not.toBe(token);
    const asked = await roads();
    const goal = await id('Reports export to CSV');
    expect(asked).toMatchObject({ surprises: [], goals: [{ id: goal }], held: [{ by: 'claude', goal, why: 'Nobody reads them', asks: [{ kind: 'dropped', title: 'Ask before a file is overwritten' }, { title: 'Also for folders' }] }] });
    expect((await workspaceNeeds('csv', root)).proposals).toEqual(asked.held.map((held) => ({ ...held, dbId })));
    expect(JSON.stringify(asked)).not.toContain('"ops"');

    const which = asked.held[0]!.id;
    const [first, second] = await Promise.all([answer(dbId, which), answer(dbId, which)]);
    expect([first.status, second.status]).toEqual([200, 200]);
    const after = await roads();
    expect(after).toMatchObject({ held: [], surprises: [], known: [{ kind: 'dropped', by: 'claude', agreed: 'Yes, on the Board' }] });
    expect(after.revision).toBe(asked.revision + 1);
    expect(await fs.readFile(path.join(root, 'PLAN.md'), 'utf8')).not.toContain('Ask before a file is overwritten');
  });

  it('leaves the plan alone on a no, and when the plan has changed since', async () => {
    const { dbId } = await roads();
    await askFirst(dbId, ['dropped']);
    await tryDrop('Docs');
    const [no] = (await roads()).held;
    expect((await answer(dbId, no!.id, false)).body.roads.held).toEqual([]);
    await tryDrop('Reports export to CSV');
    const [stale] = (await roads()).held;
    await claude({ op: 'add', kind: 'step', text: 'Name the file after the report', under: await id('Reports export to CSV') });
    const before = await plan();
    const refused = await answer(dbId, stale!.id);
    expect(refused).toMatchObject({ status: 409, body: { error: expect.stringContaining('The plan has changed since') } });
    expect(await plan()).toBe(before);
    expect((await roads()).held).toEqual([]);
  });

  it('refuses an answer that says neither yes nor no', async () => {
    const { dbId } = await roads();
    expect((await answer(dbId, 'h1', 'maybe')).status).toBe(400);
    expect((await answer(dbId, '')).status).toBe(400);
    expect((await answer(dbId, 'h1')).status).toBe(200);
    expect((await answer('another', 'h1')).status).toBe(409);
  });

  it('stays when something is answered', async () => {
    const { dbId } = await roads();
    await claude({ op: 'remove', id: await id('Write the CSV writer') });
    await askFirst(dbId, ['moved']);
    const view = await roads();
    expect((await known(dbId, view.surprises.map((s) => s.id))).body.roads).toMatchObject({ surprises: [], askFirst: { on: ['moved'] } });
  });
});
