/** What waits outside a chat, on a phone, with a plan that is really in the workspace database. */
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { getStorageProvider, setActiveStorageProvider } from '../core/adapters/registry.js';
import { closeAppDb } from '../core/database/workspace-db-app.js';
import { migrateWorkspace } from '../core/migration/plan-migrate.js';
import { askFirst, roadsForApp } from '../core/plan/roads-app.js';
import { workspaceNeeds } from '../core/questions/needs-you.js';
import { applyBatch, exportPlanMarkdown, openWorkspaceDb, readDbId, readRevision, stripExport, type Op } from '../core/workspace-db/index.js';
import { PhoneWaits } from '../mobile/waits.js';
import type { PhoneWorkspaces } from '../shared/phone-access.js';
import type { PhoneWaitList } from '../shared/phone-waits.js';
import { decideInPlan } from './phone-plans.js';

const PLAN = `# Export

## Checkpoints

- [ ] Reports export to CSV
  - [ ] Write the CSV writer
  - [ ] Write a guide
  - [ ] Decide: Should archived reports be exported?
    Suggested: Yes · No
    If no answer: no
`;

let root: string;
let may: { use: PhoneWorkspaces; gone?: boolean };
let side: PhoneWaits;
const needs = vi.fn(workspaceNeeds);
const ask = (name: string, body?: object, phone = 'pixel') => side.handle({ id: phone }, { id: 1, ask: name, with: body } as never);
const waits = async (phone?: string) => (await ask('waits', undefined, phone) as PhoneWaitList).waits;

async function withDb<T>(run: (db: ReturnType<typeof openWorkspaceDb>) => T | Promise<T>): Promise<T> {
  const db = openWorkspaceDb(root, { busy: 'cli', backups: false });
  try { return await run(db); } finally { db.close(); }
}
const plan = () => withDb((db) => stripExport(exportPlanMarkdown(db)));
const row = (name: string) => withDb((db) => db.sqlite.prepare('SELECT id, rev FROM blocks WHERE name = ?').get(name) as { id: string; rev: number });
const claude = (op: Op) => withDb((db) => applyBatch(db, { ops: [op], ifRevision: readRevision(db.sqlite), dbId: readDbId(db.sqlite) }, { by: 'claude' }));

beforeEach(async () => {
  setActiveStorageProvider(getStorageProvider('local'));
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'phone-waits-')));
  await fs.writeFile(path.join(root, 'contextspace.json'), JSON.stringify({ id: 'csv', name: 'CSV', branchName: 'feat/csv', description: '', repos: [], assistants: [] }));
  await fs.writeFile(path.join(root, 'PLAN.md'), PLAN);
  await migrateWorkspace(root, { by: 'user', findOlderWriters: async () => [], backup: false });
  may = { use: ['csv'] };
  needs.mockReset().mockImplementation(workspaceNeeds);
  const here = { id: 'csv', name: 'feat/csv', cwd: root };
  side = new PhoneWaits({
    workspacesOf: () => may.use, everyWorkspace: async () => [here, { id: 'secret', name: 'Secret', cwd: `${root}/none` }],
    workspace: async () => may.gone ? null : here, needs, decide: decideInPlan,
  });
});
afterEach(async () => {
  await closeAppDb();
  await fs.rm(root, { recursive: true, force: true });
});

it('shows a question of the plan and saves its answer once', async () => {
  const [question, ...more] = await waits();
  expect(more).toEqual([]);
  expect(question).toMatchObject({
    workspaceName: 'feat/csv', kind: 'question', text: 'Should archived reports be exported?', holdsUp: ['Reports export to CSV'], suggested: ['Yes', 'No'], about: "If you don't answer: no",
  });
  expect(needs.mock.calls.map(([id]) => id)).toEqual(['csv']);
  const answer = { wait: question!.wait, requestId: 'r1', answer: 'Only of this year' };
  expect(await Promise.all([ask('decide', answer), ask('decide', answer)])).toEqual([{ outcome: 'accepted' }, { outcome: 'accepted' }]);
  expect(await ask('decide', { ...answer, answer: 'No' })).toEqual({ outcome: 'invalid' });
  expect(await plan()).toContain('Only of this year');
  expect(await waits()).toEqual([]);
  // Another tap, from a screen that still shows it.
  expect(await ask('decide', { ...answer, requestId: 'r2' })).toEqual({ outcome: 'stale' });
});

it('does not save an answer to a question that changed, or from a phone that may not', async () => {
  const [question] = await waits();
  const answer = (requestId: string, more: object = {}) => ask('decide', { wait: question!.wait, requestId, answer: 'Yes', ...more });
  expect(await ask('decide', { wait: question!.wait, requestId: 'r0', answer: '  ' })).toEqual({ outcome: 'invalid' });
  expect(await ask('decide', { wait: question!.wait, requestId: 'r0', yes: true })).toEqual({ outcome: 'invalid' });
  expect((await waits('tablet'))[0]!.wait).not.toBe(question!.wait);
  expect(await ask('decide', { wait: question!.wait, requestId: 'r1', answer: 'Yes' }, 'tablet')).toEqual({ outcome: 'stale' });
  may.use = [];
  expect(await waits()).toEqual([]);
  expect(await answer('r2')).toEqual({ outcome: 'stale' });
  may.use = ['csv'];
  may.gone = true;
  expect(await answer('r3')).toEqual({ outcome: 'unavailable' });
  may.gone = false;
  needs.mockRejectedValueOnce(new Error('busy'));
  expect(await answer('r4')).toEqual({ outcome: 'unavailable' });
  const { id, rev } = await row('Should archived reports be exported?');
  await claude({ op: 'reword', id, rev, text: 'Should deleted reports be exported?' });
  expect(await answer('r5')).toEqual({ outcome: 'stale' });
  expect(await plan()).not.toContain('Answer:');
});

it('shows all of a change that needs a yes, and makes it or leaves it', async () => {
  const { dbId } = (await roadsForApp(root));
  await askFirst(root, { dbId, kinds: ['dropped'] });
  const drop = async (name: string) => { const { id, rev } = await row(name); return claude({ op: 'remove', id, rev, why: 'A library does it' }); };
  await drop('Write the CSV writer');
  const change = (await waits()).find(({ kind }) => kind === 'change')!;
  expect(change).toMatchObject({ from: 'Claude', text: 'Claude wants to drop a step', about: 'A library does it', changes: [{ does: 'Drop', text: 'Write the CSV writer' }], yes: 'Yes, drop it', no: 'No, keep it' });
  expect(await ask('decide', { wait: change.wait, requestId: 'c1', answer: 'Yes' })).toEqual({ outcome: 'invalid' });
  expect(await ask('decide', { wait: change.wait, requestId: 'c2', yes: false })).toEqual({ outcome: 'accepted' });
  expect(await plan()).toContain('Write the CSV writer');
  expect(await ask('decide', { wait: change.wait, requestId: 'c3', yes: true })).toEqual({ outcome: 'stale' });
  await drop('Write a guide');
  const again = (await waits()).find(({ kind }) => kind === 'change')!;
  expect(await ask('decide', { wait: again.wait, requestId: 'c4', yes: true })).toEqual({ outcome: 'accepted' });
  expect(await plan()).not.toContain('Write a guide');
});

it('only shows a question of a terminal, and never lets a phone answer what it cannot show whole', async () => {
  const at = '2027-01-02T10:00:00.000Z';
  needs.mockResolvedValue({
    workspaceId: 'csv', proposals: [], failedChecks: [], closedByAi: [], chatQuestion: { message: 'Push now?', harness: 'codex', timestamp: at },
    questions: [{ id: 'long', title: 'Long?', detail: 'x'.repeat(9_000), holdsUp: ['A'], at }, { id: 'later', title: 'Nobody waits for this', holdsUp: [], at }],
  });
  const all = await waits();
  expect(all.map(({ text }) => text)).toEqual(['Long?', 'Push now?'].map((text) => expect.stringContaining(text.slice(0, 4))));
  expect(all).toMatchObject([{ long: true }, { kind: 'terminal', from: 'Codex' }]);
  for (const { wait } of all) expect(await ask('decide', { wait, requestId: `t-${wait}`, answer: 'Yes' })).toEqual({ outcome: 'invalid' });
});

it('tells when a workspace could not be read', async () => {
  needs.mockRejectedValue(new Error('busy'));
  expect(await ask('waits')).toMatchObject({ waits: [], more: true });
});
