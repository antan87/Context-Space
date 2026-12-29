import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';
import { createWorkspaceDb, getRevision, importPlanText } from '../workspace-db/index.js';
import { switchPath } from '../workspace-db-switch.js';
import { closeAppDb, readAppDb } from './workspace-db-app.js';
import {
  loadCoreHandler,
  runBatchWithCapture,
  runCustomDbWrite,
  type BatchCaptureHandler,
  type CustomDbWriter,
} from './workspace-db-write.js';

const tempDirs: string[] = [];

async function makeWorkspace(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cs-db-write-'));
  tempDirs.push(dir);
  const db = createWorkspaceDb(dir, { title: 'Test plan' });
  await importPlanText(db, '# Test plan\n\n## Checkpoints\n', { by: 'tester' });
  db.close();
  await db.idle();
  await fs.mkdir(path.dirname(switchPath(dir)), { recursive: true });
  await fs.writeFile(switchPath(dir), JSON.stringify({ state: 'on' }), 'utf8');
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await closeAppDb(dir).catch(() => undefined);
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('workspace-db-write injected handlers', () => {
  it('rejects worker handler paths outside dist/core or with invalid extensions', async () => {
    await expect(loadCoreHandler({ module: '../server.js', exportName: 'x' })).rejects.toThrow(/escapes core directory/i);
    await expect(loadCoreHandler({ module: '/tmp/evil.js', exportName: 'x' })).rejects.toThrow(/Invalid database worker handler path/i);
    await expect(loadCoreHandler({ module: 'plan\\roads-app.js', exportName: 'x' })).rejects.toThrow(/Invalid database worker handler path/i);
    await expect(loadCoreHandler({ module: 'plan/roads-app.ts', exportName: 'x' })).rejects.toThrow(/Invalid database worker handler path/i);
  });

  it('runs caller-supplied custom writers and batch captures in-process', async () => {
    const root = await makeWorkspace();
    const before = await readAppDb(root, (db) => getRevision(db));

    const captureHandler: BatchCaptureHandler<{ revision: number; ids: string[] }> = {
      capture: (snapshot, saved) => ({ revision: getRevision(snapshot).revision, ids: [...saved.newIds] }),
      worker: { module: 'plan/plan-db-app.js', exportName: 'readPlanView' },
    };
    const batch = await runBatchWithCapture(
      root,
      [{ op: 'add', kind: 'checkpoint', text: 'First checkpoint' }],
      { by: 'tester', dbId: before.dbId, ifRevision: before.revision },
      captureHandler,
    );
    expect(batch.result.ok).toBe(true);
    expect(batch.view?.ids).toHaveLength(1);
    expect(batch.view?.revision).toBe(before.revision + 1);

    const customWriter: CustomDbWriter<{ key: string }, number> = {
      run: (db, input) => {
        expect(input.key).toBe('probe');
        return getRevision(db).revision;
      },
      worker: { module: 'board/whats-new.js', exportName: 'writeSeenInDb' },
      mutates: false,
      publishExports: 'never',
    };
    const revision = await runCustomDbWrite(root, customWriter, { key: 'probe' });
    expect(revision).toBe(before.revision + 1);
  });

  it('loads and executes injected core handlers inside the compiled worker thread when dist is built', async () => {
    const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
    const workerPath = path.join(pkgRoot, 'dist', 'core', 'database', 'workspace-db-write.js');
    try {
      await fs.access(workerPath);
    } catch {
      return;
    }

    const root = await makeWorkspace();
    const before = await readAppDb(root, (db) => getRevision(db));
    await closeAppDb(root);

    const runWorker = (write: unknown) => new Promise<Record<string, unknown>>((resolve, reject) => {
      const worker = new Worker(pathToFileURL(workerPath), { workerData: { root, write }, execArgv: [] });
      worker.once('message', (reply: Record<string, unknown>) => resolve(reply));
      worker.once('error', reject);
      worker.once('exit', (code) => { if (code !== 0) reject(new Error(`worker exit ${code}`)); });
    });

    const planReply = await runWorker({
      type: 'batch-capture',
      ops: [{ op: 'add', kind: 'checkpoint', text: 'Worker checkpoint' }],
      options: { by: 'tester', dbId: before.dbId, ifRevision: before.revision },
      capture: { module: 'plan/plan-db-app.js', exportName: 'readPlanView' },
    });
    expect(planReply.error).toBeUndefined();
    const planResult = planReply.result as { result: { ok: boolean; revision: number }; view?: { checkpoints?: unknown[] } };
    expect(planResult.result.ok).toBe(true);
    expect(planResult.view?.checkpoints).toHaveLength(1);

    const seenReply = await runWorker({
      type: 'custom',
      worker: { module: 'board/whats-new.js', exportName: 'writeSeenInDb' },
      input: {
        type: 'mark',
        reader: 'tester',
        dbId: before.dbId,
        record: { at: '2026-12-29T00:00:00.000Z', commits: {}, plan: {}, board: {} },
      },
      publishExports: 'never',
    });
    expect(seenReply.error).toBeUndefined();

    const boardReply = await runWorker({
      type: 'batch-capture',
      ops: [{ op: 'card.add', kind: 'note', title: 'Worker note', body: '' }],
      options: { by: 'tester', dbId: before.dbId, ifRevision: planResult.result.revision },
      capture: { module: 'board/board-db-app.js', exportName: 'readBoardBatch' },
    });
    expect(boardReply.error).toBeUndefined();
    const boardResult = boardReply.result as { result: { ok: boolean }; view?: { board?: { cards?: unknown[] } } };
    expect(boardResult.result.ok).toBe(true);
    expect(boardResult.view?.board?.cards).toHaveLength(1);

    const roadsReply = await runWorker({
      type: 'custom',
      worker: { module: 'plan/roads-app.js', exportName: 'writeRoadsInDb' },
      input: { say: 'ask-first', dbId: before.dbId, kinds: ['drop'] },
      publishExports: 'on-ok',
    });
    expect(roadsReply.error).toBeUndefined();
  });
});
