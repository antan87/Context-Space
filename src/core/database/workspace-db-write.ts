/** Database writes shared by the app, CLI and MCP. The compiled runtime hands SQLite writes to a worker. */
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { findPackageRoot } from '../../utils/package-root.js';
import { withAppDbWriteLock, writeAppDb } from './workspace-db-app.js';
import { PlanFileError } from '../../shared/plan-file.js';
import { publishExports } from './workspace-db-exports.js';
import {
  applyBatch, finishCheckRun, getRevision, openWorkspaceDbAsync, readWithRetry, startCheckRun, undo, WorkspaceDbError,
  type BatchResult, type CheckRun, type Op, type UndoResult, type WorkspaceDb, type WorkspaceDbErrorCode,
} from '../workspace-db/index.js';
import { doDraftAction, type DraftAction, type DraftResults } from './workspace-db-drafts.js';
import { serverEventBus } from '../app/event-bus.js';

export interface DbBatchOptions {
  by: string;
  ifRevision?: number;
  dbId?: string;
  requestId?: string;
  strictRevision?: boolean;
  /** The translator read this revision to resolve inputs, so it cannot authorize replacing content. */
  implicitRevision?: boolean;
  requestSource?: string;
}

/** Reference to an exported handler under `dist/core/` so the compiled worker thread can load it safely. */
export interface CoreModuleHandler {
  /** POSIX path relative to `dist/core/`, e.g. `plan/roads-app.js`. */
  module: string;
  /** Exported function name on that module. */
  exportName: string;
}

export interface CustomDbWriter<TInput, TResult> {
  /** Runs directly on the held connection in `.ts` source mode (tests). */
  run: (db: WorkspaceDb, input: TInput) => TResult | Promise<TResult>;
  /** Where the compiled worker thread loads the same function. */
  worker: CoreModuleHandler;
  /** Whether completing this write notifies the workspace EventBus (`db`). */
  mutates?: boolean;
  /** When `'on-ok'`, committed exports publish if the returned object has `ok === true`. */
  publishExports?: 'never' | 'on-ok';
}

export interface BatchCaptureHandler<TView> {
  /** Captures a post-commit view inside the transaction in `.ts` source mode (tests). */
  capture: (snapshot: WorkspaceDb, saved: Extract<BatchResult, { ok: true }>) => TView;
  /** Where the compiled worker thread loads the same capture function. */
  worker: CoreModuleHandler;
}

type BatchWrite = { ops: Op[]; options: DbBatchOptions };
type Write = DraftAction
  | ({ type: 'batch' } & BatchWrite)
  | { type: 'undo'; seq: number; options: { by: string; dbId: string } }
  | { type: 'check-start'; id: string; options: Parameters<typeof startCheckRun>[2] }
  | { type: 'check-finish'; id: number; outcome: Parameters<typeof finishCheckRun>[2] };

type WorkerOnlyWrite =
  | ({ type: 'batch-capture'; capture: CoreModuleHandler } & BatchWrite)
  | { type: 'custom'; worker: CoreModuleHandler; input: unknown; publishExports: 'never' | 'on-ok' };

type WireWrite = Write | WorkerOnlyWrite;

type Results = DraftResults & {
  batch: BatchResult;
  undo: UndoResult;
  'check-start': CheckRun;
  'check-finish': CheckRun;
};
type Reply = { result: unknown } | { error: string; name?: string; code?: WorkspaceDbErrorCode; planCode?: PlanFileError['code'] };

const CORE_DIST_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function isOkResult(value: unknown): boolean {
  return typeof value === 'object' && value !== null && 'ok' in value && (value as { ok?: unknown }).ok === true;
}

/** Loads a validated exported handler strictly inside `dist/core/` for worker-thread writes. */
export async function loadCoreHandler<T extends (...args: never[]) => unknown>(handler: CoreModuleHandler): Promise<T> {
  if (!handler.module.endsWith('.js') || path.isAbsolute(handler.module) || handler.module.includes('\\')) {
    throw new Error(`Invalid database worker handler path: "${handler.module}".`);
  }
  const resolved = path.resolve(CORE_DIST_DIR, handler.module);
  if (!resolved.startsWith(`${CORE_DIST_DIR}${path.sep}`)) {
    throw new Error(`Database worker handler escapes core directory: "${handler.module}".`);
  }
  const mod = await import(pathToFileURL(resolved).href) as Record<string, unknown>;
  const fn = mod[handler.exportName];
  if (typeof fn !== 'function') {
    throw new Error(`Database worker handler "${handler.exportName}" was not found in "${handler.module}".`);
  }
  return fn as T;
}

async function publishCommittedExports(root: string, db: WorkspaceDb): Promise<void> {
  await publishExports(root, db).catch((error: unknown) => {
    process.stderr.write(`PLAN.md and contextspace-data.json were not written: ${error instanceof Error ? error.message : String(error)}\n`);
  });
}

async function applyTrackedBatch<TView>(
  root: string,
  db: WorkspaceDb,
  ops: Op[],
  options: DbBatchOptions,
  capture?: (snapshot: WorkspaceDb, saved: Extract<BatchResult, { ok: true }>) => TView,
): Promise<{ result: BatchResult; view?: TView }> {
  const live = options.ifRevision === undefined || options.dbId === undefined
    ? await readWithRetry(db, () => getRevision(db)) : null;
  if (options.dbId === undefined && (options.ifRevision !== undefined || ops.some((op) => op?.rev !== undefined))) {
    const result: BatchResult = { ok: false, revision: live!.revision, errors: [{
      op: null, code: 'db_changed', dbId: live!.dbId, message: 'Send the dbId from the same read as ifRevision or rev. Read the workspace again.',
    }] };
    return { result };
  }
  let view: TView | undefined;
  const snapshot: WorkspaceDb = { ...db, snapshot: true };
  const result = await applyBatch(db, {
    ops, ifRevision: options.ifRevision ?? live!.revision, dbId: options.dbId ?? live!.dbId, requestId: options.requestId,
  }, {
    by: options.by, strictRevision: options.strictRevision, implicitRevision: options.implicitRevision ?? options.ifRevision === undefined,
    requestSource: options.requestSource,
    capture: capture ? (saved) => { view = capture(snapshot, saved); } : undefined,
  });
  if (result.ok) await publishCommittedExports(root, db);
  return { result, view };
}

async function performWrite(root: string, db: WorkspaceDb, write: WireWrite): Promise<unknown> {
  switch (write.type) {
    case 'draft-refresh':
    case 'draft-capture-git':
    case 'draft-list':
    case 'draft-preview':
    case 'draft-import':
    case 'draft-discard':
      return doDraftAction(root, db, write);
    case 'check-start': return startCheckRun(db, write.id, write.options);
    case 'check-finish': return finishCheckRun(db, write.id, write.outcome);
    case 'custom': {
      const fn = await loadCoreHandler<(db: WorkspaceDb, input: unknown) => unknown>(write.worker);
      const result = await fn(db, write.input);
      if (write.publishExports === 'on-ok' && isOkResult(result)) await publishCommittedExports(root, db);
      return result;
    }
    case 'undo': {
      const result = await undo(db, write.seq, write.options);
      if (result.ok) await publishCommittedExports(root, db);
      return result;
    }
    case 'batch':
      return (await applyTrackedBatch(root, db, write.ops, write.options)).result;
    case 'batch-capture': {
      const capture = await loadCoreHandler<(snapshot: WorkspaceDb, saved: Extract<BatchResult, { ok: true }>) => unknown>(write.capture);
      return applyTrackedBatch(root, db, write.ops, write.options, capture);
    }
  }
}

const pendingWrites = new Set<Promise<unknown>>();
let stopping = false;
const WORKER_TIMEOUT_MS = 15_000;

/** Called on server shutdown. New writes refuse while all previously accepted writes settle. */
export async function drainDbWrites(): Promise<void> {
  stopping = true;
  await Promise.allSettled([...pendingWrites]);
}

const MUTATING_DB_WRITES = new Set<Write['type']>([
  'batch', 'undo', 'check-start', 'check-finish', 'draft-import', 'draft-discard',
]);

async function trackPendingWrite<T>(root: string, mutates: boolean, run: () => Promise<T>): Promise<T> {
  if (stopping) throw new Error('The workspace server is shutting down. Try again when it is running.');
  const pending = run();
  pendingWrites.add(pending);
  try {
    const result = await pending;
    if (mutates) serverEventBus.notifyWorkspace(root, 'db');
    return result;
  } finally {
    pendingWrites.delete(pending);
  }
}

export async function runDbWrite<W extends Write>(root: string, write: W): Promise<Results[W['type']]> {
  return trackPendingWrite(root, MUTATING_DB_WRITES.has(write.type), () => dispatch(root, write) as Promise<Results[W['type']]>);
}

/** Runs a caller-supplied database write (in-process in `.ts` tests, via worker in compiled runtime). */
export async function runCustomDbWrite<TInput, TResult>(
  root: string,
  writer: CustomDbWriter<TInput, TResult>,
  input: TInput,
): Promise<TResult> {
  return trackPendingWrite(root, Boolean(writer.mutates), () => {
    if (import.meta.url.endsWith('.ts')) {
      return writeAppDb(root, async (db) => {
        const result = await writer.run(db, input);
        if (writer.publishExports === 'on-ok' && isOkResult(result)) await publishCommittedExports(root, db);
        return result;
      }, { retry: false });
    }
    return dispatchWorker(root, {
      type: 'custom',
      worker: writer.worker,
      input,
      publishExports: writer.publishExports ?? 'never',
    }) as Promise<TResult>;
  });
}

/** Runs a tracked batch write and captures a caller-supplied view inside the same commit transaction. */
export async function runBatchWithCapture<TView>(
  root: string,
  ops: Op[],
  options: DbBatchOptions,
  handler: BatchCaptureHandler<TView>,
): Promise<{ result: BatchResult; view?: TView }> {
  return trackPendingWrite(root, true, () => {
    if (import.meta.url.endsWith('.ts')) {
      return writeAppDb(root, (db) => applyTrackedBatch(root, db, ops, options, handler.capture), { retry: false });
    }
    return dispatchWorker(root, {
      type: 'batch-capture',
      ops,
      options,
      capture: handler.worker,
    }) as Promise<{ result: BatchResult; view?: TView }>;
  });
}

class WorkerLostError extends Error {}

async function dispatchWorker(root: string, write: WireWrite): Promise<unknown> {
  return withAppDbWriteLock(root, async () => {
    try { return await workerWrite(root, write); }
    catch (error) {
      if (!(error instanceof WorkerLostError)) throw error;
      const requestId = 'ops' in write ? write.options.requestId : undefined;
      if (requestId) {
        // The reply may have been lost after COMMIT. With the fence still held, replay that exact request.
        try { return await workerWrite(root, write); }
        catch { throw new Error(`Could not confirm the database write. Retry with the same requestId "${requestId}".`); }
      }
      throw new Error('Could not confirm the database write. Read the workspace before retrying.');
    }
  });
}

async function dispatch(root: string, write: Write): Promise<unknown> {
  // Source-level tests exercise the same operation on their held connection, including the SQLite and export seams.
  if (import.meta.url.endsWith('.ts')) {
    return writeAppDb(root, (db) => performWrite(root, db, write), { retry: false });
  }
  return dispatchWorker(root, write);
}

/** Reconcile fetched Git data while the caller still owns the normal plan write fence. */
export async function runGitDraftWithWriteLockHeld<W extends Extract<DraftAction, { type: 'draft-refresh' | 'draft-capture-git' }>>(root: string, write: W): Promise<Results[W['type']]> {
  if (!import.meta.url.endsWith('.ts')) {
    return await workerWrite(root, write) as Results[W['type']];
  }
  const db = await openWorkspaceDbAsync(root, { busy: 'server' });
  try { return await performWrite(root, db, write) as Results[W['type']]; }
  finally { db.close(); await db.idle(); }
}

function workerWrite(root: string, write: WireWrite): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const workerUrl = import.meta.url.endsWith('/workspace-db-write.js')
      ? new URL(import.meta.url)
      : pathToFileURL(path.join(findPackageRoot(import.meta.url, 3), 'dist', 'core', 'database', 'workspace-db-write.js'));
    const worker = new Worker(workerUrl, { workerData: { root, write }, execArgv: [] });
    let failure: Error | undefined;
    const deadline = setTimeout(() => {
      failure = new WorkerLostError('Workspace database worker took too long to reply.');
      void worker.terminate().catch(() => undefined);
    }, WORKER_TIMEOUT_MS);
    worker.once('message', (reply: Reply) => {
      if (failure) return;
      clearTimeout(deadline);
      if ('result' in reply) resolve(reply.result);
      else if (reply.planCode) reject(new PlanFileError(reply.error, reply.planCode));
      else if (reply.code) reject(new WorkspaceDbError(reply.code, reply.error));
      else reject(Object.assign(new Error(reply.error), { name: reply.name ?? 'Error' }));
    });
    worker.once('error', (error) => { failure = new WorkerLostError(error instanceof Error ? error.message : String(error)); });
    worker.once('exit', (code) => {
      clearTimeout(deadline);
      reject(failure ?? new WorkerLostError(`Workspace database worker exited without an answer (code ${code}).`));
    });
  });
}

// Loading this module in the app only registers the dispatcher. Each worker owns its database connection.
if (!isMainThread && parentPort && workerData?.write) {
  const port = parentPort;
  const { root, write } = workerData as { root: string; write: WireWrite };
  void (async () => {
    let db: WorkspaceDb | undefined;
    try {
      db = await openWorkspaceDbAsync(root, { busy: 'server' });
      const result = await performWrite(root, db, write);
      db.close();
      port.postMessage({ result } satisfies Reply);
    } catch (error) {
      db?.close();
      port.postMessage({
        error: error instanceof Error ? error.message : String(error),
        name: error instanceof Error ? error.name : undefined,
        ...(error instanceof WorkspaceDbError ? { code: error.code } : {}),
        ...(error instanceof PlanFileError ? { planCode: error.code } : {}),
      } satisfies Reply);
    } finally {
      await db?.idle();
    }
  })();
}
