import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execa } from 'execa';
import { getStorageProvider, setActiveStorageProvider } from '../adapters/registry.js';
import { createWorkspace } from '../../workspaces/create.js';
import { migrateWorkspace, restoreWorkspace } from '../migration/plan-migrate.js';
import { readSwitch } from '../workspace-db-switch.js';
import { applyPlanBatch, planDbText } from '../plan/plan-db-command.js';
import { addToPlan } from '../../shared/plan-file.js';
import { changePlanFile, readPlanFile } from '../plan/plan-file-store.js';
import { changePlanFileForApp } from '../plan/plan-file-app.js';
import { changeBoard, readBoard } from '../board/board.js';
import { boardHistoryForApp, undoBoardChange } from '../board/board-db-app.js';
import { closeAppDb, restoreBackupForApp } from '../database/workspace-db-app.js';
import { whatsNew } from '../board/whats-new.js';
import { backupsDir, dbFilePath, listBackups, maybeBackup, openWorkspaceDb, readDbId } from '../workspace-db/index.js';
import { planShow } from '../../commands/plan.js';
import type { Feature, RepoInfo } from '../../types.js';

// A new workspace starts on the workspace database. Real files, real Git (a scratch source repository), no mocks.
let tmp: string;
let source: string;
const previous = getStorageProvider('local');

const noOlderWriters = { findOlderWriters: async () => [] };

async function repoInfo(): Promise<RepoInfo> {
  source = path.join(tmp, 'src', 'api');
  await fs.mkdir(source, { recursive: true });
  const git = (...args: string[]) => execa('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: source });
  await git('init', '-b', 'main');
  await fs.writeFile(path.join(source, 'a.txt'), 'a');
  await git('add', '.');
  await git('commit', '-m', 'first');
  return { name: 'api', path: source, defaultBranch: 'main' };
}

function feature(id: string, repo: RepoInfo, mode: 'worktree' | 'in-place', over: Partial<Feature> = {}): Feature {
  const workspacePath = path.join(tmp, 'ws', id);
  return {
    id, branchName: id, mode, name: 'Export reports', description: 'Customers export their reports.',
    repos: mode === 'in-place' ? [repo.path] : [path.join(workspacePath, repo.name)],
    originalRepos: [repo.path], assistants: ['claude'], workspacePath, createdAt: '2026-11-28T00:00:00.000Z', ...over,
  };
}

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'nexusflow-newdb-')));
  await fs.mkdir(path.join(tmp, 'ws'), { recursive: true });
  setActiveStorageProvider(getStorageProvider('local'));
});
afterEach(async () => {
  await closeAppDb();
  setActiveStorageProvider(previous);
  await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('a new workspace starts on the database', () => {
  for (const mode of ['worktree', 'in-place'] as const) {
    it(`${mode} mode: the switch is on, the plan has the title, the description and Checkpoints, and the archive restores`, async () => {
      const repo = await repoInfo();
      const f = feature(`new-${mode}`, repo, mode);
      const notes: string[] = [];
      await createWorkspace(f, [repo], undefined, { onNote: (n) => notes.push(n), move: noOlderWriters });
      expect(notes).toEqual([]);
      const record = readSwitch(f.workspacePath);
      expect(record?.state).toBe('on');
      const view = await planDbText(f.workspacePath, { all: true });
      expect(view).toContain('Export reports');
      expect(view).toContain('Checkpoints');
      expect(await fs.readFile(path.join(f.workspacePath, 'PLAN.md'), 'utf8')).toContain('Customers export their reports.'); // the export of the database plan
      await closeAppDb(f.workspacePath);
      const restored = await restoreWorkspace(f.workspacePath, record!.archive!, { by: 'test' });
      expect(restored.state).not.toBe('moving');
      expect(readSwitch(f.workspacePath)).toBeNull();
      expect(await fs.readFile(path.join(f.workspacePath, 'PLAN.md'), 'utf8')).toContain('## Checkpoints');
    });
  }

  it('an AI can add the first checkpoint with an op, and the plan hint goes away', async () => {
    const repo = await repoInfo();
    const f = feature('first-checkpoint', repo, 'in-place', { name: undefined, description: '' });
    await createWorkspace(f, [repo], undefined, { move: noOlderWriters });
    expect(await planDbText(f.workspacePath)).toContain('No checkpoint yet. Add the first one with {"op":"add","kind":"checkpoint"');
    await applyPlanBatch(f.workspacePath, { ops: [{ op: 'add', kind: 'checkpoint', text: 'A first outcome' }] }, 'claude');
    const after = await planDbText(f.workspacePath);
    expect(after).toContain('A first outcome');
    expect(after).not.toContain('No checkpoint yet');
    expect(after).toContain('first-checkpoint'); // no name: the title is the id
  });

  it('a refused move leaves a files workspace with no PLAN.md, a note naming `ctxspace plan migrate`, and creation succeeds', async () => {
    const repo = await repoInfo();
    const f = feature('refused', repo, 'in-place');
    const notes: string[] = [];
    const older = [{ what: 'an older ContextSpace is running', found: 'pid 1', stop: 'stop it' }];
    await expect(createWorkspace(f, [repo], undefined, { onNote: (n) => notes.push(n), move: { findOlderWriters: async () => older } })).resolves.toBe(f.workspacePath);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toBe('This new workspace stays on files (The move was not started: a ContextSpace that does not know the workspace database could still write this workspace\'s old files, and what they wrote would be lost). Run `ctxspace plan migrate` to move it later.');
    expect(readSwitch(f.workspacePath)).toBeNull();
    // The starter plan stays, so the note's advice works: run the move again with nothing refusing it.
    expect(await fs.readFile(path.join(f.workspacePath, 'PLAN.md'), 'utf8')).toBe('# Export reports\n\nCustomers export their reports.\n\n## Checkpoints\n');
    await migrateWorkspace(f.workspacePath, { by: 'test', ...noOlderWriters });
    expect(readSwitch(f.workspacePath)?.state).toBe('on');
    expect(existsSync(path.join(f.workspacePath, 'nexusflow.json')) || existsSync(path.join(f.workspacePath, 'contextspace.json'))).toBe(true);
  });

  it('another storage adapter keeps the workspace on files, says why, and still creates it', async () => {
    const repo = await repoInfo();
    const f = feature('adapter', repo, 'in-place');
    const notes: string[] = [];
    setActiveStorageProvider(Object.create(getStorageProvider('local')));
    await createWorkspace(f, [repo], undefined, { onNote: (n) => notes.push(n), move: noOlderWriters });
    expect(notes[0]).toMatch(/^This new workspace stays on files \(.*storage adapter.*\)\. Run `ctxspace plan migrate`/);
    expect(notes[0]).not.toContain('Nothing was changed');
    expect(existsSync(path.join(f.workspacePath, 'PLAN.md'))).toBe(true);
  });

  it('a description cannot add plan structure', async () => {
    const repo = await repoInfo();
    const f = feature('desc', repo, 'in-place', { description: 'Intro\n## Checkpoints\n- [ ] step\n# Title\n  * [x] done' });
    await createWorkspace(f, [repo], undefined, { move: noOlderWriters });
    const view = await planDbText(f.workspacePath, { all: true });
    expect(view).toContain('0 open of 0 items');
    expect(view.match(/## Checkpoints/g)).toHaveLength(1);
    expect(view.match(/^\S+ # /gm)).toHaveLength(1);
    expect(await fs.readFile(path.join(f.workspacePath, 'PLAN.md'), 'utf8')).toContain('\\## Checkpoints');
    await applyPlanBatch(f.workspacePath, { ops: [{ op: 'add', kind: 'checkpoint', text: 'First' }] }, 'claude');
    expect(await planDbText(f.workspacePath)).toContain('First');
  });

  it('the hint is for a database plan only: a files workspace prints what it printed before', async () => {
    const repo = await repoInfo();
    const f = feature('files-only', repo, 'in-place');
    await createWorkspace(f, [repo], undefined, { move: { findOlderWriters: async () => [{ what: 'x', found: 'y', stop: 'z' }] } });
    await fs.writeFile(path.join(f.workspacePath, 'PLAN.md'), '# Files\n\n## Checkpoints\n');
    const printed: string[] = [];
    await planShow({ workspacePath: f.workspacePath, by: 'claude', json: false, print: (t) => printed.push(t), now: new Date() });
    expect(printed.join('\n')).not.toContain('No checkpoint yet');
  });

  it('covers new DB, legacy file-backed, migrated, daily-backup restored, and archive-restored states cleanly', async () => {
    const repo = await repoInfo();

    // 1. New DB workspace
    const fresh = feature('state-new-db', repo, 'in-place');
    await createWorkspace(fresh, [repo], undefined, { move: noOlderWriters });
    expect(readSwitch(fresh.workspacePath)?.state).toBe('on');
    expect(existsSync(dbFilePath(fresh.workspacePath))).toBe(true);
    const createdAdd = await applyPlanBatch(fresh.workspacePath, {
      ops: [{ op: 'add', kind: 'checkpoint', text: 'Ship database cleanup' }],
    }, 'claude');
    expect(createdAdd.ok).toBe(true);
    expect(await fs.readFile(path.join(fresh.workspacePath, 'PLAN.md'), 'utf8')).toContain('Ship database cleanup');
    const freshSnapshot = JSON.parse(await fs.readFile(path.join(fresh.workspacePath, 'contextspace-data.json'), 'utf8')) as {
      format: string; version: number; blocks: Array<{ text?: string }>;
    };
    expect(freshSnapshot).toMatchObject({ format: 'contextspace-data', version: 1 });
    expect(freshSnapshot.blocks.some((b) => b.text?.includes('Ship database cleanup'))).toBe(true);
    const freshHistory = await boardHistoryForApp(fresh.workspacePath);
    expect(freshHistory.store).toBe('database');
    if (freshHistory.store !== 'database') throw new Error('Expected database history');
    const addEntry = freshHistory.entries.find((e) => e.summary.includes('Ship database cleanup'));
    expect(addEntry).toMatchObject({ by: 'claude', reversible: true, undoneBy: null });
    const undone = await undoBoardChange(fresh.workspacePath, { seq: addEntry!.seq, dbId: freshHistory.dbId, by: 'user' });
    expect(undone.ok).toBe(true);
    expect(await planDbText(fresh.workspacePath, { all: true })).not.toContain('Ship database cleanup');
    expect(await fs.readFile(path.join(fresh.workspacePath, 'PLAN.md'), 'utf8')).not.toContain('Ship database cleanup');

    // 2. Legacy file-backed workspace stays writable via file stores, history, and news
    const legacy = feature('state-legacy', repo, 'in-place');
    await createWorkspace(legacy, [repo], undefined, { move: { findOlderWriters: async () => [{ what: 'older', found: 'pid 1', stop: 'stop' }] } });
    expect(readSwitch(legacy.workspacePath)).toBeNull();
    await fs.writeFile(path.join(legacy.workspacePath, 'PLAN.md'), '# Legacy\n\n## Checkpoints\n\n- [ ] Legacy outcome\n  - [ ] First step\n');
    await changePlanFileForApp(legacy.workspacePath, { type: 'tick', key: 'first-step', done: true, expected: 'First step' });
    await changePlanFile(legacy.workspacePath, (text) => addToPlan(text, { step: 'Agent legacy step' }, { checkpoint: 'legacy-outcome' }).text, { by: 'claude' });
    await changeBoard(legacy.workspacePath, [{ op: 'add_card', kind: 'note', title: 'Legacy card', body: 'Kept on files' }], { by: 'user' });
    expect((await readPlanFile(legacy.workspacePath)).plan.checkpoints[0]?.steps[0]?.done).toBe(true);
    expect((await readBoard(legacy.workspacePath)).cards.map((c) => c.title)).toEqual(['Legacy card']);
    const legacyHistory = await boardHistoryForApp(legacy.workspacePath);
    expect(legacyHistory.store).toBe('file');
    expect(legacyHistory.entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'plan', by: 'user', summary: 'Finished First step', reversible: false }),
      expect.objectContaining({ kind: 'plan', by: 'claude', summary: 'Added Agent legacy step', reversible: false }),
      expect.objectContaining({ kind: 'board', by: 'user', summary: 'Added card Legacy card', reversible: false }),
    ]));
    const legacyNews = await whatsNew(legacy.workspacePath, 'user', { mark: true, database: true });
    expect(legacyNews.plan.items).toEqual([
      expect.objectContaining({ by: 'claude', action: 'added', text: 'Agent legacy step' }),
    ]);
    expect(existsSync(path.join(legacy.workspacePath, '.contextspace', 'seen.json'))).toBe(true);
    expect(JSON.parse(await fs.readFile(path.join(legacy.workspacePath, '.contextspace', 'seen.json'), 'utf8')).readers.user).toBeTruthy();
    expect(existsSync(dbFilePath(legacy.workspacePath))).toBe(false);

    // 3. Migrated workspace + daily backup
    const preMigratePlanBytes = await fs.readFile(path.join(legacy.workspacePath, 'PLAN.md'));
    const preMigrateBoardBytes = await fs.readFile(path.join(legacy.workspacePath, 'contextspace-board.json'));
    const moved = await migrateWorkspace(legacy.workspacePath, { by: 'test', ...noOlderWriters });
    expect(readSwitch(legacy.workspacePath)?.state).toBe('on');
    expect(existsSync(path.join(legacy.workspacePath, moved.archive, 'manifest.json'))).toBe(true);
    expect(await planDbText(legacy.workspacePath, { all: true })).toContain('Legacy outcome');
    const migratedSnapshot = JSON.parse(await fs.readFile(path.join(legacy.workspacePath, 'contextspace-data.json'), 'utf8')) as {
      format: string; version: number; blocks: Array<{ text?: string; name?: string }>; cards: Array<{ title?: string }>;
    };
    expect(migratedSnapshot).toMatchObject({ format: 'contextspace-data', version: 1 });
    expect(migratedSnapshot.blocks.some((b) => b.name === 'Legacy outcome')).toBe(true);
    expect(migratedSnapshot.blocks.some((b) => b.name === 'Agent legacy step')).toBe(true);
    expect(migratedSnapshot.cards.some((c) => c.title === 'Legacy card')).toBe(true);
    const daily = await maybeBackup(legacy.workspacePath);
    expect(['made', 'exists']).toContain(daily.status);
    const backupName = daily.file ?? listBackups(legacy.workspacePath)[0]!;
    expect(listBackups(legacy.workspacePath)).toContain(backupName);

    // Capture pre-edit dbId & state, make a post-backup DB edit, then restore daily backup
    const db = openWorkspaceDb(legacy.workspacePath, { busy: 'cli', readOnly: true });
    let beforeRestoreDbId: string;
    try {
      beforeRestoreDbId = readDbId(db.sqlite);
    } finally {
      db.close();
    }
    const postBackup = await applyPlanBatch(legacy.workspacePath, {
      ops: [{ op: 'add', kind: 'checkpoint', text: 'Temporary post-backup item' }],
    }, 'claude');
    expect(postBackup.ok).toBe(true);
    expect(await planDbText(legacy.workspacePath, { all: true })).toContain('Temporary post-backup item');

    // 4a. Daily backup restore rolls back post-backup item, rotates dbId, rejects stale dbId
    const backupRestore = await restoreBackupForApp(legacy.workspacePath, path.join(backupsDir(legacy.workspacePath), backupName));
    expect(backupRestore.dbId).not.toBe(beforeRestoreDbId);
    const afterBackupRestore = await planDbText(legacy.workspacePath, { all: true });
    expect(afterBackupRestore).toContain('Legacy outcome');
    expect(afterBackupRestore).not.toContain('Temporary post-backup item');
    const staleReject = await applyPlanBatch(legacy.workspacePath, {
      ifRevision: 1,
      dbId: beforeRestoreDbId,
      ops: [{ op: 'add', kind: 'checkpoint', text: 'Should be rejected' }],
    }, 'claude');
    expect(staleReject.ok).toBe(false);
    expect(JSON.stringify(staleReject)).toContain('restored');

    // 4b. Archive restore (`ctxspace plan restore <archive>`) puts legacy files back and resumes file stores
    await closeAppDb(legacy.workspacePath);
    const restored = await restoreWorkspace(legacy.workspacePath, moved.archive, { by: 'user' });
    expect(restored.state).toBe('put back as it was');
    expect(readSwitch(legacy.workspacePath)).toBeNull();
    expect(existsSync(path.join(legacy.workspacePath, 'contextspace-board.json'))).toBe(true);
    expect(await fs.readFile(path.join(legacy.workspacePath, 'PLAN.md'))).toEqual(preMigratePlanBytes);
    expect(await fs.readFile(path.join(legacy.workspacePath, 'contextspace-board.json'))).toEqual(preMigrateBoardBytes);
    expect((await readBoard(legacy.workspacePath)).cards.map((c) => c.title)).toEqual(['Legacy card']);
    await changePlanFileForApp(legacy.workspacePath, { type: 'add', step: 'Back on legacy files', checkpoint: 'legacy-outcome' });
    expect(await fs.readFile(path.join(legacy.workspacePath, 'PLAN.md'), 'utf8')).toContain('Back on legacy files');
    expect(existsSync(path.join(legacy.workspacePath, moved.archive, 'database', 'workspace.db'))).toBe(true);
  });
});
