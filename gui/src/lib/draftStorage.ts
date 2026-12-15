export type DraftKind = 'conversation' | 'line-note';
export const MAX_DRAFT_LENGTH = 100_000;
export const DRAFT_LENGTH_MESSAGE = 'Drafts can be up to 100,000 characters.';

type Drafts<T> = Record<string, T>;
type Changes<T> = Record<string, T | null>;
type Recoveries = Record<string, string>;

const RECOVERY_PREFIX = 'draft-recovery:';
export const isDraftRecovery = (key: string) => key.startsWith(RECOVERY_PREFIX);

interface DraftState<T> {
  drafts: Drafts<T>;
  saved: boolean;
}

export function workspaceDraftKeys(workspace: { workspacePath: string; branchName: string; createdAt: string }) {
  const legacy = workspace.workspacePath || workspace.branchName;
  return { current: JSON.stringify([legacy, workspace.createdAt]), legacy };
}

function readCollection<T>(raw: string | null): Record<string, T> {
  if (raw === null) return {};
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid drafts');
  return parsed;
}

function applyChanges<T>(drafts: Drafts<T>, changes: Changes<T>): Drafts<T> {
  const next = { ...drafts, ...changes } as Drafts<T>;
  for (const key of Object.keys(changes)) if (changes[key] === null) delete next[key];
  return next;
}

/** Desktop IPC is synchronous, so switching workspaces never has an in-flight draft read. */
export function createDraftStore<T extends { text: string }>(kind: DraftKind) {
  const keyFor = (workspace: string) => `contextspace:${kind}-drafts:${workspace}`;
  const pendingKeyFor = (workspace: string) => `contextspace:${kind}-draft-changes:${workspace}`;
  const workspaces = new Map<string, {
    snapshot: DraftState<T>;
    pending: Changes<T>;
    recoveries: Recoveries;
    readFailed: boolean;
    retry?: number;
    retired?: boolean;
  }>();
  const listeners = new Set<() => void>();
  const notify = () => { for (const listener of listeners) listener(); };

  function bridge() {
    return typeof window === 'undefined' ? undefined : window.contextspaceBridge;
  }

  function load(workspace: string): DraftState<T> {
    const desktop = bridge()?.drafts;
    if (!desktop) return {
      drafts: readCollection<T>(sessionStorage.getItem(keyFor(workspace))),
      saved: true,
    };
    const session = sessionStorageValue(keyFor(workspace));

    const raw = desktop.read(kind, workspace);
    if (raw === false) throw new Error('Desktop draft read failed');
    // Old releases could leave a fallback snapshot here. It is read only in
    // the legacy namespace and offered as recovery alongside the desktop data.
    const unsaved = raw !== null && typeof raw === 'object';
    return {
      drafts: { ...readCollection<T>(unsaved ? raw.unsaved : raw), ...readCollection<T>(session) },
      saved: !unsaved,
    };
  }

  function sessionStorageValue(key: string) {
    try { return sessionStorage.getItem(key); } catch { return null; }
  }

  function journal(workspace: string, changes: Changes<T>, recoveries: Recoveries) {
    try { sessionStorage.setItem(pendingKeyFor(workspace), JSON.stringify({ version: 1, changes, recoveries })); }
    catch { /* Keep the pending edits in memory. */ }
  }

  function save(workspace: string, pending: Changes<T>, recoveries: Recoveries, drafts: Drafts<T>): boolean {
    const desktop = bridge()?.drafts;
    const key = keyFor(workspace);
    const pendingKey = pendingKeyFor(workspace);
    try {
      if (desktop) {
        if (!desktop.write(kind, workspace, pending, recoveries)) throw new Error('Desktop draft write failed');
        // If a legacy fallback exists, also apply deletions there.
        const old = sessionStorageValue(key);
        if (old !== null) {
          const remaining = applyChanges<T>(readCollection<T>(old),
            Object.fromEntries(Object.keys(pending).map((id) => [id, null])));
          if (Object.keys(remaining).length) sessionStorage.setItem(key, JSON.stringify(remaining));
          else sessionStorage.removeItem(key);
        }
        try { sessionStorage.removeItem(pendingKey); } catch { /* Saved to disk. */ }
      } else {
        if (Object.keys(drafts).length) sessionStorage.setItem(key, JSON.stringify(drafts));
        else sessionStorage.removeItem(key);
        try { sessionStorage.removeItem(pendingKey); } catch { /* Already saved. */ }
      }
      return true;
    } catch {
      journal(workspace, pending, recoveries);
      return false;
    }
  }

  function flush(workspace: string, record: NonNullable<ReturnType<typeof workspaces.get>>) {
    if (record.retired) return;
    const desktop = bridge()?.drafts;
    if (!desktop && record.readFailed) {
      try {
        const loaded = load(workspace);
        for (const [key, id] of Object.entries(record.recoveries)) {
          const previous = loaded.drafts[key];
          if (previous && !Object.hasOwn(loaded.drafts, id) &&
            JSON.stringify(previous) !== JSON.stringify(record.pending[key])) loaded.drafts[id] = previous;
        }
        record.snapshot = { drafts: applyChanges(loaded.drafts, record.pending), saved: false };
        record.readFailed = false;
      } catch { /* Keep the in-memory edits and retry without replacing unread drafts. */ }
    }
    const hasPending = Object.keys(record.pending).length > 0;
    const saved = !hasPending || ((!record.readFailed || Boolean(desktop)) &&
      save(workspace, record.pending, record.recoveries, record.snapshot.drafts));
    if (saved) {
      record.pending = {};
      record.recoveries = {};
    } else if (!desktop && record.readFailed) {
      journal(workspace, record.pending, record.recoveries);
    }
    if (desktop && record.readFailed) {
      try {
        const loaded = load(workspace);
        record.snapshot = { drafts: applyChanges(loaded.drafts, record.pending), saved: false };
        record.readFailed = !loaded.saved || !saved;
      } catch { /* The edit is in memory or on disk. Keep trying to load the collection. */ }
    }
    record.snapshot = { ...record.snapshot, saved: saved && !record.readFailed };
    if (!record.snapshot.saved && record.retry === undefined && typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
      record.retry = window.setTimeout(() => {
        record.retry = undefined;
        flush(workspace, record);
        notify();
      }, 2000);
    }
  }

  function get(workspace: string) {
    let record = workspaces.get(workspace);
    if (!record) {
      let pending: Changes<T> = {};
      let recoveries: Recoveries = {};
      try {
        const stored = readCollection<unknown>(sessionStorageValue(pendingKeyFor(workspace)));
        if (stored.version === 1) {
          pending = stored.changes as Changes<T>;
          recoveries = stored.recoveries as Recoveries;
        } else {
          pending = stored as Changes<T>;
        }
      } catch { /* Leave an unreadable journal untouched. */ }
      record = { snapshot: { drafts: applyChanges({}, pending), saved: false }, pending, recoveries, readFailed: true };
      workspaces.set(workspace, record);
      flush(workspace, record);
    }
    return record;
  }

  return {
    state: (workspace: string) => get(workspace).snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    update(workspace: string, change: (drafts: Drafts<T>) => Drafts<T>) {
      const record = get(workspace);
      if (record.retired) return false;
      const current = record.snapshot.drafts;
      const next = change(current);
      if (next === current) return record.snapshot.saved;
      for (const [key, draft] of Object.entries(next)) {
        if (draft !== current[key] && draft.text.length > MAX_DRAFT_LENGTH) return false;
      }
      const changes: Changes<T> = Object.create(null);
      for (const key of Object.keys(current)) if (!Object.hasOwn(next, key)) changes[key] = null;
      for (const [key, value] of Object.entries(next)) if (current[key] !== value) changes[key] = value;
      if (!Object.keys(changes).length) return record.snapshot.saved;
      if (record.readFailed) {
        for (const key of Object.keys(changes)) {
          if (!isDraftRecovery(key) && !Object.hasOwn(record.pending, key)) {
            record.recoveries[key] = RECOVERY_PREFIX + crypto.randomUUID();
          }
        }
      }
      record.pending = { ...record.pending, ...changes };
      record.snapshot = { drafts: next, saved: false };
      flush(workspace, record);
      notify();
      return record.snapshot.saved;
    },
    drop(workspace: string) {
      const record = workspaces.get(workspace);
      if (record?.retry !== undefined) window.clearTimeout(record.retry);
      workspaces.set(workspace, { snapshot: { drafts: {}, saved: true }, pending: {}, recoveries: {}, readFailed: false, retired: true });
      const desktop = bridge()?.drafts;
      let removed: boolean;
      try {
        removed = desktop?.drop(kind, workspace) ?? true;
        sessionStorage.removeItem(keyFor(workspace));
        sessionStorage.removeItem(pendingKeyFor(workspace));
      } catch { removed = false; }
      notify();
      return removed;
    },
  };
}

export function withoutDraft<T>(drafts: Drafts<T>, key: string, expected = drafts[key]): Drafts<T> {
  if (expected === undefined || drafts[key] !== expected) return drafts;
  const next = { ...drafts };
  delete next[key];
  return next;
}
