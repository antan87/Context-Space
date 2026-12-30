/** The logs the roads keep in memory, when many workspaces are read at the same time. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { getStorageProvider, setActiveStorageProvider } from '../adapters/registry.js';
import { migrateWorkspace } from '../migration/plan-migrate.js';
import { closeAppDb } from '../database/workspace-db-app.js';
import { applyBatch, openWorkspaceDb, readDbId, readRevision, type Op } from '../workspace-db/index.js';
import { roadsForApp } from './roads-app.js';

/** Runs when a read of the database has ended, before its answer is used. */
const afterRead = vi.hoisted(() => ({ run: null as (() => Promise<void>) | null }));
vi.mock('../database/workspace-db-app.js', async (importActual) => {
  const actual = await importActual<typeof import('../database/workspace-db-app.js')>();
  return {
    ...actual,
    readAppDb: async (...args: Parameters<typeof actual.readAppDb>) => {
      const read = await actual.readAppDb(...args);
      const run = afterRead.run;
      afterRead.run = null;
      await run?.();
      return read;
    },
  };
});

const PLAN = '# Export\n\n## Checkpoints\n\n- [ ] Reports export to CSV\n  - [ ] Write the CSV writer\n  - [ ] Add the Export button\n';
let scratch: string;
let root: string;

const claude = async (make: (id: (name: string) => string) => Op) => {
  const db = openWorkspaceDb(root, { busy: 'cli', backups: false });
  try {
    const row = (name: string) => db.sqlite.prepare('SELECT id, rev FROM blocks WHERE name = ?').get(name) as { id: string; rev: number };
    const op = make((name) => row(name).id);
    const { rev } = db.sqlite.prepare('SELECT rev FROM blocks WHERE id = ?').get(String(op.id)) as { rev: number };
    expect(await applyBatch(db, { ops: [{ ...op, rev }], ifRevision: readRevision(db.sqlite), dbId: readDbId(db.sqlite) }, { by: 'claude' })).toMatchObject({ ok: true });
  } finally { db.close(); }
};

beforeEach(async () => {
  setActiveStorageProvider(getStorageProvider('local'));
  scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'roads-app-')));
  root = path.join(scratch, 'ws');
  await fs.mkdir(root);
  await fs.writeFile(path.join(root, 'contextspace.json'), JSON.stringify({ id: 'csv', name: 'CSV export', branchName: 'csv', description: '', repos: [], assistants: [] }));
  await fs.writeFile(path.join(root, 'PLAN.md'), PLAN);
  await migrateWorkspace(root, { by: 'user', findOlderWriters: async () => [], backup: false });
});
afterEach(async () => {
  await closeAppDb();
  await fs.rm(scratch, { recursive: true, force: true });
});

it('keep the whole history when a workspace is pushed out while it is read', async () => {
  await claude((id) => ({ op: 'remove', id: id('Write the CSV writer') }));
  expect((await roadsForApp(root)).surprises).toHaveLength(1);
  await claude((id) => ({ op: 'remove', id: id('Add the Export button') }));

  // The same workspace under other names: enough to push out the log this read goes on from
  const others = await Promise.all(Array.from({ length: 12 }, async (_, i) => {
    const link = path.join(scratch, `link-${i}`);
    await fs.symlink(root, link, 'junction');
    return link;
  }));
  afterRead.run = async () => { for (const link of others) await roadsForApp(link); };
  expect((await roadsForApp(root)).surprises).toHaveLength(2);
  expect((await roadsForApp(root)).surprises).toHaveLength(2);
});
