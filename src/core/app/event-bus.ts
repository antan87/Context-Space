/**
 * @module core/app/event-bus
 * In-process server EventBus powering both the multiplexed `GET /api/events` SSE stream
 * and instant wakeups for per-workspace `watchLiveEvents` streams.
 *
 * Intentionally depends only on `node:path` and `src/shared/events.ts` so every backend
 * layer (`core`, `agent`, `terminal`, `workspaces`, `workrooms`, `http`, `server`) can
 * publish without introducing dependency cycles.
 */

import { closeSync, fstatSync, openSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import type { AppEvent, AppEventKind, WorkspaceWakeKind } from '../../shared/events.js';

const workspaceIdCache = new Map<string, { manifest: string; mtimeMs: number; id: string | undefined }>();

/**
 * Resolves the full workspace ID (including hierarchical IDs such as `user/alice/work`)
 * from the workspace's manifest, mtime-cached to avoid repeated reads. Returns `undefined`
 * when no manifest is present so callers fall back to unscoped invalidation rather than a
 * truncated `path.basename` that would miss hierarchical keys.
 */
export function resolveWorkspaceId(workspaceRoot: string): string | undefined {
  const key = path.resolve(workspaceRoot);
  for (const manifestName of ['contextspace.json', 'nexusflow.json']) {
    const manifestPath = path.join(key, manifestName);
    let fd: number | undefined;
    try {
      fd = openSync(manifestPath, 'r');
      const stat = fstatSync(fd);
      const cached = workspaceIdCache.get(key);
      if (cached && cached.manifest === manifestName && cached.mtimeMs === stat.mtimeMs) return cached.id;
      const parsed = JSON.parse(readFileSync(fd, 'utf8')) as { branchName?: unknown; id?: unknown };
      const id = typeof parsed.branchName === 'string' && parsed.branchName.length > 0
        ? parsed.branchName
        : (typeof parsed.id === 'string' && parsed.id.length > 0 ? parsed.id : undefined);
      if (workspaceIdCache.size >= 512) workspaceIdCache.delete(workspaceIdCache.keys().next().value!);
      workspaceIdCache.set(key, { manifest: manifestName, mtimeMs: stat.mtimeMs, id });
      return id;
    } catch {
      // Manifest missing or unreadable; try the next candidate.
    } finally {
      if (fd !== undefined) {
        try { closeSync(fd); } catch { /* Ignore close errors. */ }
      }
    }
  }
  workspaceIdCache.delete(key);
  return undefined;
}

export type AppEventListener = (event: AppEvent) => void;
export type WorkspaceWakeListener = (kind?: WorkspaceWakeKind) => void;

export interface ServerEventBus {
  /** Current monotonic sequence number (0 before any event is emitted). */
  readonly seq: number;
  /** Number of active global SSE / app event subscribers. */
  listenerCount(): number;
  /** Subscribe to all app-wide events. Returns an unsubscribe callback. */
  subscribeAppEvents(listener: AppEventListener): () => void;
  /** Emit an app-wide event immediately to all subscribers. */
  emitAppEvent(type: AppEventKind, workspace?: string): AppEvent;
  /**
   * Coalesce rapid emissions of the same `(type, workspace)` within `windowMs` into one frame.
   * Uses an unref'd timer so pending bursts never keep short-lived CLI or test processes alive.
   */
  emitAppEventCoalesced(type: AppEventKind, workspace?: string, windowMs?: number): void;
  /** Subscribe to instant wakeups for a specific workspace directory. */
  subscribeWorkspace(workspaceRoot: string, listener: WorkspaceWakeListener): () => void;
  /** Wake active watchers for a workspace directory and optionally bridge to app-wide events. */
  notifyWorkspace(workspaceRoot: string, kind?: WorkspaceWakeKind, workspaceId?: string): void;
  /** Subscribe to bus disposal (used by SSE routes to close cleanly on server shutdown). */
  subscribeDispose(listener: () => void): () => void;
  /** Clear pending coalescing timers and notify dispose listeners. */
  dispose(): void;
}

const WORKSPACE_TO_APP_EVENT: Partial<Record<WorkspaceWakeKind, AppEventKind>> = {
  board: 'board',
  plan: 'plan',
  commits: 'commits',
  files: 'files',
  question: 'attention',
  answered: 'attention',
  'line-notes': 'line-notes',
  'test-turn': 'test-turn',
  services: 'services',
};

export function createServerEventBus(): ServerEventBus {
  let seq = 0;
  const appListeners = new Set<AppEventListener>();
  const disposeListeners = new Set<() => void>();
  const workspaceListeners = new Map<string, Set<WorkspaceWakeListener>>();
  const coalesced = new Map<string, { timer: ReturnType<typeof setTimeout>; type: AppEventKind; workspace?: string }>();

  const emitAppEvent = (type: AppEventKind, workspace?: string): AppEvent => {
    seq += 1;
    const event: AppEvent = {
      type,
      ...(workspace ? { workspace } : {}),
      seq,
      timestamp: new Date().toISOString(),
    };
    for (const listener of [...appListeners]) {
      try {
        listener(event);
      } catch {
        // One faulty subscriber must never block other listeners or the caller.
      }
    }
    return event;
  };

  const emitAppEventCoalesced = (type: AppEventKind, workspace?: string, windowMs = 150): void => {
    const key = `${type}:${workspace ?? ''}`;
    if (coalesced.has(key)) return;
    const timer = setTimeout(() => {
      const entry = coalesced.get(key);
      coalesced.delete(key);
      if (entry) emitAppEvent(entry.type, entry.workspace);
    }, Math.max(0, windowMs));
    timer.unref?.();
    coalesced.set(key, { timer, type, workspace });
  };

  const subscribeAppEvents = (listener: AppEventListener): (() => void) => {
    appListeners.add(listener);
    return () => {
      appListeners.delete(listener);
    };
  };

  const subscribeWorkspace = (workspaceRoot: string, listener: WorkspaceWakeListener): (() => void) => {
    const key = path.resolve(workspaceRoot);
    let listeners = workspaceListeners.get(key);
    if (!listeners) {
      listeners = new Set();
      workspaceListeners.set(key, listeners);
    }
    listeners.add(listener);
    return () => {
      const current = workspaceListeners.get(key);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) workspaceListeners.delete(key);
    };
  };

  const notifyWorkspace = (workspaceRoot: string, kind?: WorkspaceWakeKind, workspaceId?: string): void => {
    const key = path.resolve(workspaceRoot);
    const listeners = workspaceListeners.get(key);
    if (listeners) {
      for (const listener of [...listeners]) {
        try {
          listener(kind);
        } catch {
          // Ignore individual listener errors.
        }
      }
    }
    if (kind) {
      const wsId = workspaceId ?? resolveWorkspaceId(key);
      if (kind === 'db') {
        emitAppEventCoalesced('plan', wsId, 75);
        emitAppEventCoalesced('board', wsId, 75);
      } else {
        const mapped = WORKSPACE_TO_APP_EVENT[kind];
        if (mapped) emitAppEventCoalesced(mapped, wsId, 75);
      }
    }
  };

  const subscribeDispose = (listener: () => void): (() => void) => {
    disposeListeners.add(listener);
    return () => {
      disposeListeners.delete(listener);
    };
  };

  const dispose = (): void => {
    for (const entry of coalesced.values()) clearTimeout(entry.timer);
    coalesced.clear();
    for (const listener of [...disposeListeners]) {
      try {
        listener();
      } catch {
        // Ignore individual listener errors during shutdown.
      }
    }
  };

  return {
    get seq() { return seq; },
    listenerCount: () => appListeners.size,
    subscribeAppEvents,
    emitAppEvent,
    emitAppEventCoalesced,
    subscribeWorkspace,
    notifyWorkspace,
    subscribeDispose,
    dispose,
  };
}

/** Shared singleton EventBus for the ContextSpace server process. */
export const serverEventBus: ServerEventBus = createServerEventBus();
