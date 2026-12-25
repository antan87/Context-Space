/**
 * Keeps the artifacts of a new workspace in the browser until they are added, so a reload does not lose them. The files
 * are written once; what changes after that is a small record. A lock for each workspace says which window adds them: it
 * is let go when that window closes or reloads.
 */
import type { StartArtifact, StartArtifactProgress, StartArtifactsJob, StartArtifactsKeep } from './startArtifacts.js';

const DATABASE = 'contextspace-start-artifacts';
interface SavedJob extends Omit<StartArtifactsJob, 'items'> {
  items: (Omit<StartArtifactProgress, 'artifact'> & { artifact: Pick<StartArtifact, 'id' | 'name' | 'url'> })[];
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('jobs', { keyPath: 'workspaceId' });
      request.result.createObjectStore('files');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

const settled = (transaction: IDBTransaction) => new Promise<void>((resolve, reject) => {
  transaction.oncomplete = () => resolve();
  transaction.onabort = () => reject(transaction.error);
});
const result = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
/** The files of one workspace: its id, and that of each artifact. */
const filesOf = (workspaceId: string) => IDBKeyRange.bound([workspaceId], [workspaceId, []]);

export function browserKeep(): StartArtifactsKeep {
  let database: Promise<IDBDatabase> | undefined;
  const held = new Map<string, () => void>();
  const filed = new Set<string>();
  // One thing at a time, in the order it was asked for: an older record never replaces a newer one.
  let last: Promise<unknown> = Promise.resolve();
  function inTurn<T>(work: (db: IDBDatabase) => Promise<T>): Promise<T> {
    const turn = last.then(async () => work(await (database ??= open())));
    last = turn.catch(() => {});
    return turn;
  }

  /** Whether this window is the one that adds them. */
  function hold(workspaceId: string): Promise<boolean> {
    if (held.has(workspaceId)) return Promise.resolve(true);
    return new Promise((resolve, reject) => {
      navigator.locks.request(`${DATABASE}:${workspaceId}`, { ifAvailable: true }, (lock) => {
        if (!lock) return resolve(false);
        return new Promise<void>((letGo) => {
          held.set(workspaceId, letGo);
          resolve(true);
        });
      }).catch(reject);
    });
  }

  return {
    save: (job) => inTurn(async (db) => {
      const { workspaceId } = job;
      if (!await hold(workspaceId)) throw new Error('Another window adds these artifacts.');
      const transaction = db.transaction(['jobs', 'files'], 'readwrite');
      const saved: SavedJob = { ...job, items: job.items.map(({ artifact: { id, name, url }, ...item }) => ({ ...item, artifact: { id, name, url } })) };
      transaction.objectStore('jobs').put(saved);
      if (!filed.has(workspaceId)) {
        const files = transaction.objectStore('files');
        files.delete(filesOf(workspaceId));
        for (const { artifact } of job.items) if (artifact.file) files.put(artifact.file, [workspaceId, artifact.id]);
      }
      await settled(transaction);
      filed.add(workspaceId);
    }),
    forget: (workspaceId) => inTurn(async (db) => {
      if (!held.has(workspaceId)) return;
      const transaction = db.transaction(['jobs', 'files'], 'readwrite');
      transaction.objectStore('jobs').delete(workspaceId);
      transaction.objectStore('files').delete(filesOf(workspaceId));
      try {
        await settled(transaction);
      } finally {
        filed.delete(workspaceId);
        held.get(workspaceId)?.();
        held.delete(workspaceId);
      }
    }),
    load: () => inTurn(async (db) => {
      const ids = await result(db.transaction('jobs').objectStore('jobs').getAllKeys()) as string[];
      const jobs: StartArtifactsJob[] = [];
      for (const workspaceId of ids) {
        if (held.has(workspaceId) || !await hold(workspaceId)) continue;
        const transaction = db.transaction(['jobs', 'files']);
        // Read again under the lock: the window that had it can have finished in between.
        const saved = result(transaction.objectStore('jobs').get(workspaceId) as IDBRequest<SavedJob | undefined>);
        const keys = result(transaction.objectStore('files').getAllKeys(filesOf(workspaceId)));
        const files = result(transaction.objectStore('files').getAll(filesOf(workspaceId)) as IDBRequest<File[]>);
        const [job, names, contents] = await Promise.all([saved, keys, files]);
        if (!job) {
          held.get(workspaceId)?.();
          held.delete(workspaceId);
          continue;
        }
        const byId = new Map(names.map((key, index) => [(key as string[])[1]!, contents[index]!]));
        jobs.push({ ...job, items: job.items.map(({ artifact, ...item }) =>
          ({ ...item, artifact: (artifact.url ? artifact : { ...artifact, file: byId.get(artifact.id) }) as StartArtifact })) });
        filed.add(workspaceId);
      }
      return jobs;
    }),
  };
}
