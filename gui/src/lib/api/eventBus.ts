/**
 * Multiplexed client for the server EventBus SSE stream (`GET /api/events`).
 *
 * One connection shared across all same-origin browser tabs (via `navigator.locks`
 * leader election + `BroadcastChannel`) replaces high-frequency polling timers
 * across conversations, terminals, services, line notes, test turns, workspaces,
 * workrooms, and attention state without exhausting the browser's per-origin
 * HTTP/1.1 connection pool.
 *
 * When disconnected (for example in mocked tests or during a server restart),
 * `connected` flips to `false` so reactive hooks fall back smoothly to polling;
 * on reconnect (including after a failed initial connection attempt), active
 * queries refresh once.
 *
 * Respects `document.hidden`: while hidden, non-alert invalidations mark
 * queries stale (`refetchType: 'none'`) and flush when the tab becomes visible,
 * so background tabs never poll or spawn git processes (`perf/rules.mjs` R1).
 */

import type { Query, QueryClient } from '@tanstack/react-query';
import { APP_EVENT_KINDS, type AppEvent, type AppEventKind } from '../../../../src/shared/events.js';
import { API_BASE } from '../apiBase.js';

export interface EventSourceLike {
  readonly readyState: number;
  addEventListener(type: string, listener: (event: MessageEvent) => void): void;
  close(): void;
}

export type BusWireMessage =
  | { kind: 'hello' }
  | { kind: 'status'; connected: boolean; reconnected?: boolean }
  | { kind: 'event'; event: AppEvent };

export interface BroadcastChannelLike {
  postMessage(message: BusWireMessage): void;
  addEventListener(type: 'message', listener: (event: MessageEvent<BusWireMessage>) => void): void;
  close(): void;
}

export type LeaderLockRequester = (
  name: string,
  options: { signal: AbortSignal },
  callback: () => Promise<void>,
) => Promise<void>;

const CLOSED = 2;
const DEFAULT_COALESCE_MS = 150;
const DEFAULT_RETRY_MS = 2_000;
const BUS_CHANNEL_NAME = 'contextspace:app-event-bus:v1';
const BUS_LOCK_NAME = 'contextspace:app-event-bus:leader';

export type AppEventListener = (event: AppEvent) => void;

const APP_EVENT_KIND_SET: ReadonlySet<string> = new Set(APP_EVENT_KINDS);

export function parseAppEvent(data: unknown): AppEvent | null {
  if (typeof data !== 'string') return null;
  let raw: unknown;
  try { raw = JSON.parse(data); } catch { return null; }
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.type !== 'string' || !APP_EVENT_KIND_SET.has(obj.type)) return null;
  if (typeof obj.seq !== 'number' || !Number.isInteger(obj.seq) || obj.seq < 0) return null;
  if (typeof obj.timestamp !== 'string' || !obj.timestamp) return null;
  const workspace = typeof obj.workspace === 'string' && obj.workspace.length > 0 ? obj.workspace : undefined;
  return {
    type: obj.type as AppEventKind,
    ...(workspace ? { workspace } : {}),
    seq: obj.seq,
    timestamp: obj.timestamp,
  };
}

/** Query keys invalidated when an app-wide SSE event arrives. */
export function queryKeysForAppEvent(event: AppEvent): readonly (readonly unknown[])[] {
  const ws = event.workspace;
  switch (event.type) {
    case 'conversations':
      return [
        ['waiting-conversations'],
        ['workspace-summaries'],
        ws ? ['workspace-conversations', ws] : ['workspace-conversations'],
        ws ? ['workspace-menu-conversation', ws] : ['workspace-menu-conversation'],
        ws ? ['agent-messages', ws] : ['agent-messages'],
        ws ? ['plan-file', ws, 'actors'] : ['plan-file'],
      ];
    case 'terminals':
      return [
        ['running-terminals'],
        ['workspace-summaries'],
        ws ? ['terminal-status', ws] : ['terminal-status'],
      ];
    case 'workspaces':
      return [['workspaces'], ['workspaces-status']];
    case 'attention':
      return [
        ['input-requests'],
        ['needs-you'],
        ws ? ['workspace-waiting-questions', ws] : ['workspace-waiting-questions'],
      ];
    case 'services':
      return [
        ws ? ['workspace-services', ws] : ['workspace-services'],
        ['workspaces-status'],
      ];
    case 'line-notes':
      return [ws ? ['line-notes', ws] : ['line-notes']];
    case 'test-turn':
      return [ws ? ['test-turn', ws] : ['test-turn']];
    case 'plan':
      return [
        ['needs-you'],
        ws ? ['plan-file', ws] : ['plan-file'],
        ws ? ['workspace-work', ws] : ['workspace-work'],
      ];
    case 'board':
      return [ws ? ['board', ws] : ['board']];
    case 'files':
      return [
        ws ? ['workspace-files', ws] : ['workspace-files'],
        ws ? ['workspace-questions', ws] : ['workspace-questions'],
      ];
    case 'commits':
      return [
        ws ? ['recent-commits', ws] : ['recent-commits'],
        ws ? ['workspace-lifecycle', ws] : ['workspace-lifecycle'],
      ];
    case 'workrooms':
      return [];
  }
}

export const RECONNECT_KEYS: readonly (readonly unknown[])[] = [
  ['waiting-conversations'],
  ['workspace-summaries'],
  ['workspace-conversations'],
  ['workspace-menu-conversation'],
  ['agent-messages'],
  ['running-terminals'],
  ['terminal-status'],
  ['workspaces'],
  ['workspaces-status'],
  ['input-requests'],
  ['needs-you'],
  ['workspace-waiting-questions'],
  ['workspace-services'],
  ['line-notes'],
  ['test-turn'],
  ['plan-file'],
  ['workspace-work'],
  ['board'],
  ['workspace-files'],
  ['workspace-questions'],
  ['recent-commits'],
  ['workspace-lifecycle'],
];

export interface AppEventBusOptions {
  url?: string;
  createSource?: (url: string) => EventSourceLike;
  retryMs?: number;
  coalesceMs?: number;
  isHidden?: () => boolean;
  /** Inject a BroadcastChannel factory in tests; pass `null` to disable cross-tab sharing. */
  createChannel?: ((name: string) => BroadcastChannelLike) | null;
  /** Inject a `navigator.locks.request`-compatible leader lock in tests. */
  requestLeaderLock?: LeaderLockRequester;
}

export interface AppEventBus {
  readonly connected: boolean;
  start(queryClient: QueryClient): () => void;
  subscribeConnected(listener: () => void): () => void;
  subscribeEvent(kind: AppEventKind, listener: AppEventListener): () => void;
}

export function createAppEventBus(options: AppEventBusOptions = {}): AppEventBus {
  const url = options.url ?? `${API_BASE}/api/events`;
  const createSource = options.createSource ?? ((u: string) => new EventSource(u) as EventSourceLike);
  const retryMs = options.retryMs ?? DEFAULT_RETRY_MS;
  const coalesceMs = options.coalesceMs ?? DEFAULT_COALESCE_MS;
  const isHidden = options.isHidden ?? (() => typeof document !== 'undefined' && document.hidden);

  let connected = false;
  // Intentionally false on a clean first connect so startup queries are not doubled;
  // any initial connect error, mid-session drop, or leader failover flips this to true.
  let needsCatchup = false;
  let isLeader = false;
  let activeClients = 0;
  let currentQueryClient: QueryClient | null = null;
  let source: EventSourceLike | null = null;
  let channel: BroadcastChannelLike | null = null;
  let lockAbort: AbortController | null = null;
  let releaseLeader: (() => void) | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let visibilityCleanup: (() => void) | undefined;
  const connectedListeners = new Set<() => void>();
  const eventListeners = new Map<AppEventKind, Set<AppEventListener>>();
  const pendingCoalesce = new Map<string, { timer: ReturnType<typeof setTimeout>; event: AppEvent }>();
  const deferredKeys = new Map<string, readonly unknown[]>();
  const deferredColdQueries = new Set<Query>();
  const coldFollowUps = new WeakSet<object>();

  const setConnected = (next: boolean) => {
    if (connected === next) return;
    connected = next;
    for (const listener of [...connectedListeners]) listener();
  };

  const refetchSettledColdQuery = (queryClient: QueryClient, q: Query) => {
    if (q.isActive()) {
      void queryClient.invalidateQueries({ queryKey: q.queryKey, exact: true, refetchType: 'active' });
    } else if (q.getObserversCount() > 0 && q.state.fetchStatus === 'idle') {
      // Passive observers (e.g. usePlanFile 'first-show') disable themselves as soon as the cold
      // load resolves; run one follow-up fetch directly while the observer is still mounted.
      q.invalidate();
      void q.fetch().catch(() => {});
    } else {
      void queryClient.invalidateQueries({ queryKey: q.queryKey, exact: true, refetchType: 'none' });
    }
  };

  const invalidateActive = (queryClient: QueryClient, queryKey: readonly unknown[], allowWhileHidden = false) => {
    const matching = queryClient.getQueryCache?.().findAll({ queryKey, type: 'active' }) ?? [];
    for (const q of matching) {
      if (q.state.fetchStatus !== 'fetching' || q.state.data !== undefined || !q.promise || coldFollowUps.has(q)) continue;
      // Do not cancel a cold in-flight fetch (canceling on steady events would starve first load).
      // Let it settle, then invalidate/refetch that exact query once so the missed event still lands.
      coldFollowUps.add(q);
      const onSettle = () => {
        coldFollowUps.delete(q);
        if (currentQueryClient !== queryClient) return;
        if (isHidden() && !allowWhileHidden) {
          deferredKeys.set(JSON.stringify(q.queryKey), q.queryKey);
          if (!q.isActive() && q.getObserversCount() > 0) deferredColdQueries.add(q);
          void queryClient.invalidateQueries({ queryKey: q.queryKey, exact: true, refetchType: 'none' });
          return;
        }
        refetchSettledColdQuery(queryClient, q);
      };
      void q.promise.then(onSettle, onSettle);
    }
    void queryClient.invalidateQueries({ queryKey, refetchType: 'active' });
  };

  const invalidateKey = (queryClient: QueryClient, queryKey: readonly unknown[], allowWhileHidden = false) => {
    if (isHidden() && !allowWhileHidden) {
      deferredKeys.set(JSON.stringify(queryKey), queryKey);
      void queryClient.invalidateQueries({ queryKey, refetchType: 'none' });
      return;
    }
    invalidateActive(queryClient, queryKey, allowWhileHidden);
  };

  const refreshReconnectKeys = () => {
    if (!currentQueryClient) return;
    for (const queryKey of RECONNECT_KEYS) {
      invalidateKey(currentQueryClient, queryKey);
    }
  };

  const flushDeferred = () => {
    if (!currentQueryClient || isHidden()) return;
    if (deferredColdQueries.size > 0) {
      const cold = [...deferredColdQueries];
      deferredColdQueries.clear();
      for (const q of cold) refetchSettledColdQuery(currentQueryClient, q);
    }
    if (deferredKeys.size === 0) return;
    const keys = [...deferredKeys.values()];
    deferredKeys.clear();
    for (const queryKey of keys) {
      invalidateActive(currentQueryClient, queryKey);
    }
  };

  const dispatchEvent = (event: AppEvent) => {
    const listeners = eventListeners.get(event.type);
    if (listeners) {
      for (const listener of [...listeners]) listener(event);
    }
    if (!currentQueryClient) return;
    const keys = queryKeysForAppEvent(event);
    for (const queryKey of keys) {
      const allowWhileHidden = event.type === 'attention' && queryKey[0] === 'input-requests';
      invalidateKey(currentQueryClient, queryKey, allowWhileHidden);
    }
  };

  const scheduleEvent = (event: AppEvent) => {
    const key = `${event.type}:${event.workspace ?? ''}`;
    const existing = pendingCoalesce.get(key);
    if (existing) {
      existing.event = event;
      return;
    }
    const timer = setTimeout(() => {
      const entry = pendingCoalesce.get(key);
      pendingCoalesce.delete(key);
      if (entry) dispatchEvent(entry.event);
    }, coalesceMs);
    pendingCoalesce.set(key, { timer, event });
  };

  const broadcast = (message: BusWireMessage) => {
    try { channel?.postMessage(message); } catch { /* Channel closed or unavailable. */ }
  };

  const open = () => {
    if (activeClients === 0 || (typeof EventSource === 'undefined' && !options.createSource)) return;
    let current: EventSourceLike;
    try {
      current = createSource(url);
    } catch {
      needsCatchup = true;
      setConnected(false);
      if (isLeader) broadcast({ kind: 'status', connected: false });
      return;
    }
    source = current;
    const live = () => activeClients > 0 && source === current;

    current.addEventListener('ready', () => {
      if (!live()) return;
      const shouldCatchup = needsCatchup;
      needsCatchup = false;
      setConnected(true);
      if (isLeader) broadcast({ kind: 'status', connected: true, reconnected: shouldCatchup });
      if (shouldCatchup) refreshReconnectKeys();
    });

    for (const kind of APP_EVENT_KINDS) {
      current.addEventListener(kind, (message) => {
        if (!live()) return;
        const parsed = parseAppEvent(message.data);
        if (!parsed) return;
        if (isLeader) broadcast({ kind: 'event', event: parsed });
        scheduleEvent(parsed);
      });
    }

    current.addEventListener('error', () => {
      if (!live()) return;
      needsCatchup = true;
      setConnected(false);
      if (isLeader) broadcast({ kind: 'status', connected: false });
      if (current.readyState === CLOSED) {
        current.close();
        source = null;
        clearTimeout(retryTimer);
        retryTimer = setTimeout(open, retryMs);
      }
    });
  };

  const startCrossTabOrDirect = () => {
    const useSharing = options.createChannel !== null && (
      Boolean(options.createChannel && options.requestLeaderLock)
      || (!options.createSource && typeof BroadcastChannel !== 'undefined' && typeof navigator !== 'undefined' && Boolean(navigator.locks))
    );
    if (!useSharing) {
      isLeader = false;
      open();
      return;
    }

    const makeChannel = options.createChannel ?? ((name: string) => new BroadcastChannel(name) as BroadcastChannelLike);
    const requestLock: LeaderLockRequester = options.requestLeaderLock ?? ((name, opts, cb) =>
      navigator.locks.request(name, opts, cb).then(() => undefined));

    const ch = makeChannel(BUS_CHANNEL_NAME);
    channel = ch;
    ch.addEventListener('message', (msg) => {
      if (activeClients === 0 || channel !== ch) return;
      const data = msg.data;
      if (!data || typeof data !== 'object') return;
      if (data.kind === 'hello') {
        if (isLeader) broadcast({ kind: 'status', connected });
        return;
      }
      if (isLeader) return;
      if (data.kind === 'status') {
        if (data.connected) {
          const shouldCatchup = needsCatchup || Boolean(data.reconnected);
          needsCatchup = false;
          setConnected(true);
          if (shouldCatchup) refreshReconnectKeys();
        } else {
          needsCatchup = true;
          setConnected(false);
        }
        return;
      }
      if (data.kind === 'event') {
        scheduleEvent(data.event);
      }
    });

    // Ask any active leader for its current status immediately.
    broadcast({ kind: 'hello' });

    const abort = new AbortController();
    lockAbort = abort;
    void requestLock(BUS_LOCK_NAME, { signal: abort.signal }, () => {
      if (activeClients === 0 || abort.signal.aborted) return Promise.resolve();
      const wasFollower = connected;
      isLeader = true;
      if (wasFollower) {
        needsCatchup = true;
        setConnected(false);
        broadcast({ kind: 'status', connected: false });
      }
      open();
      return new Promise<void>((resolve) => {
        releaseLeader = resolve;
      });
    }).catch((error: unknown) => {
      if (activeClients === 0 || abort.signal.aborted) return;
      if ((error as { name?: string })?.name === 'AbortError') return;
      // If navigator.locks is blocked in this environment, fall back to a direct connection.
      isLeader = false;
      open();
    });
  };

  const stopConnection = () => {
    clearTimeout(retryTimer);
    retryTimer = undefined;
    for (const entry of pendingCoalesce.values()) clearTimeout(entry.timer);
    pendingCoalesce.clear();
    deferredKeys.clear();
    deferredColdQueries.clear();
    if (isLeader) broadcast({ kind: 'status', connected: false });
    isLeader = false;
    lockAbort?.abort();
    lockAbort = null;
    const release = releaseLeader;
    releaseLeader = null;
    release?.();
    channel?.close();
    channel = null;
    source?.close();
    source = null;
    visibilityCleanup?.();
    visibilityCleanup = undefined;
    needsCatchup = false;
    setConnected(false);
  };

  return {
    get connected() { return connected; },
    start(queryClient: QueryClient) {
      activeClients += 1;
      currentQueryClient = queryClient;
      if (activeClients === 1) {
        if (typeof document !== 'undefined') {
          const onVisibility = () => { if (!isHidden()) flushDeferred(); };
          document.addEventListener('visibilitychange', onVisibility);
          visibilityCleanup = () => document.removeEventListener('visibilitychange', onVisibility);
        }
        startCrossTabOrDirect();
      }
      let stopped = false;
      return () => {
        if (stopped) return;
        stopped = true;
        activeClients = Math.max(0, activeClients - 1);
        if (activeClients === 0) {
          currentQueryClient = null;
          stopConnection();
        }
      };
    },
    subscribeConnected(listener) {
      connectedListeners.add(listener);
      return () => { connectedListeners.delete(listener); };
    },
    subscribeEvent(kind, listener) {
      let set = eventListeners.get(kind);
      if (!set) {
        set = new Set();
        eventListeners.set(kind, set);
      }
      set.add(listener);
      return () => {
        const current = eventListeners.get(kind);
        if (!current) return;
        current.delete(listener);
        if (current.size === 0) eventListeners.delete(kind);
      };
    },
  };
}

/** App-wide singleton EventBus client. */
export const appEventBus: AppEventBus = createAppEventBus();

/** Imperative connection check for shared TanStack Query option factories. */
export const isEventBusConnected = (): boolean => appEventBus.connected;
