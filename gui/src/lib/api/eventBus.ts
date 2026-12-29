/**
 * Multiplexed client for the server EventBus SSE stream (`GET /api/events`).
 *
 * One connection per browser tab replaces high-frequency polling timers across
 * conversations, terminals, services, line notes, test turns, workspaces,
 * workrooms, and attention state. When disconnected (for example in mocked
 * tests or during a server restart), `connected` flips to `false` so hooks fall
 * back smoothly to polling; on reconnect, active queries refresh once.
 *
 * Respects `document.hidden`: while hidden, non-alert invalidations mark
 * queries stale (`refetchType: 'none'`) and flush when the tab becomes visible,
 * so background tabs never poll or spawn git processes (`perf/rules.mjs` R1).
 */

import type { QueryClient } from '@tanstack/react-query';
import { APP_EVENT_KINDS, type AppEvent, type AppEventKind } from '../../../../src/shared/events.js';
import { API_BASE } from '../apiBase.js';

export interface EventSourceLike {
  readonly readyState: number;
  addEventListener(type: string, listener: (event: MessageEvent) => void): void;
  close(): void;
}

const CLOSED = 2;
const DEFAULT_COALESCE_MS = 150;
const DEFAULT_RETRY_MS = 2_000;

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

const RECONNECT_KEYS: readonly (readonly unknown[])[] = [
  ['waiting-conversations'],
  ['workspace-summaries'],
  ['workspace-conversations'],
  ['running-terminals'],
  ['terminal-status'],
  ['needs-you'],
  ['workspace-services'],
  ['workspace-files'],
  ['workspace-questions'],
  ['line-notes'],
  ['test-turn'],
];

export interface AppEventBusOptions {
  url?: string;
  createSource?: (url: string) => EventSourceLike;
  retryMs?: number;
  coalesceMs?: number;
  isHidden?: () => boolean;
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
  let hasConnectedOnce = false;
  let activeClients = 0;
  let currentQueryClient: QueryClient | null = null;
  let source: EventSourceLike | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let visibilityCleanup: (() => void) | undefined;
  const connectedListeners = new Set<() => void>();
  const eventListeners = new Map<AppEventKind, Set<AppEventListener>>();
  const pendingCoalesce = new Map<string, { timer: ReturnType<typeof setTimeout>; event: AppEvent }>();
  const deferredKeys = new Map<string, readonly unknown[]>();

  const setConnected = (next: boolean) => {
    if (connected === next) return;
    connected = next;
    for (const listener of [...connectedListeners]) listener();
  };

  const invalidateKey = (queryClient: QueryClient, queryKey: readonly unknown[], allowWhileHidden = false) => {
    if (isHidden() && !allowWhileHidden) {
      deferredKeys.set(JSON.stringify(queryKey), queryKey);
      void queryClient.invalidateQueries({ queryKey, refetchType: 'none' });
      return;
    }
    void queryClient.invalidateQueries({ queryKey, refetchType: 'active' });
  };

  const flushDeferred = () => {
    if (!currentQueryClient || isHidden() || deferredKeys.size === 0) return;
    const keys = [...deferredKeys.values()];
    deferredKeys.clear();
    for (const queryKey of keys) {
      void currentQueryClient.invalidateQueries({ queryKey, refetchType: 'active' });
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

  const open = () => {
    if (activeClients === 0 || typeof EventSource === 'undefined' && !options.createSource) return;
    let current: EventSourceLike;
    try {
      current = createSource(url);
    } catch {
      setConnected(false);
      return;
    }
    source = current;
    const live = () => activeClients > 0 && source === current;

    current.addEventListener('ready', () => {
      if (!live()) return;
      const reconnecting = hasConnectedOnce && !connected;
      hasConnectedOnce = true;
      setConnected(true);
      if (reconnecting && currentQueryClient) {
        for (const queryKey of RECONNECT_KEYS) {
          invalidateKey(currentQueryClient, queryKey);
        }
      }
    });

    for (const kind of APP_EVENT_KINDS) {
      current.addEventListener(kind, (message) => {
        if (!live()) return;
        const parsed = parseAppEvent(message.data);
        if (!parsed) return;
        scheduleEvent(parsed);
      });
    }

    current.addEventListener('error', () => {
      if (!live()) return;
      setConnected(false);
      if (current.readyState === CLOSED) {
        current.close();
        source = null;
        clearTimeout(retryTimer);
        retryTimer = setTimeout(open, retryMs);
      }
    });
  };

  const stopConnection = () => {
    clearTimeout(retryTimer);
    retryTimer = undefined;
    for (const entry of pendingCoalesce.values()) clearTimeout(entry.timer);
    pendingCoalesce.clear();
    deferredKeys.clear();
    source?.close();
    source = null;
    visibilityCleanup?.();
    visibilityCleanup = undefined;
    hasConnectedOnce = false;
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
        open();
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
