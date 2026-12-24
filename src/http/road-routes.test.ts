/** The roads through the app's routes, on a workspace really moved to its database. What is refused comes first. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { Hono } from 'hono';

import { registerRoadRoutes } from './road-routes.js';
import { getStorageProvider, setActiveStorageProvider } from '../core/adapters/registry.js';
import { migrateWorkspace } from '../core/database/plan-migrate.js';
import { closeAppDb } from '../core/database/workspace-db-app.js';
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
