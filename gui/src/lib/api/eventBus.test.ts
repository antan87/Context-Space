import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { conversationSummaryQuery } from '../../app/useConversationMenuState.js';
import { workSummariesRefetchInterval } from '../../app/useWorkSummaries.js';
import { lineNotesRefetchInterval } from '../../features/board/lineNotes.js';
import { conversationListQuery } from '../../features/chat/conversationList.js';
import { runningTerminalsRefetchInterval } from '../../features/chat/useRunningTerminals.js';
import { planFileEnabled } from '../../features/plan/planFile.js';
import { workspaceServicesRefetchInterval } from '../../features/services/serviceRequests.js';
import {
  createAppEventBus,
  parseAppEvent,
  queryKeysForAppEvent,
  RECONNECT_KEYS,
  type BroadcastChannelLike,
  type BusWireMessage,
  type EventSourceLike,
  type LeaderLockRequester,
} from './eventBus.js';

class FakeEventSource implements EventSourceLike {
  readyState = 1;
  closed = false;
  private listeners = new Map<string, Set<(event: MessageEvent) => void>>();

  addEventListener(type: string, listener: (event: MessageEvent) => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }

  emit(type: string, data?: unknown): void {
    const event = { data: typeof data === 'string' ? data : JSON.stringify(data) } as MessageEvent;
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
  }

  fail(closed = true): void {
    if (closed) this.readyState = 2;
    this.emit('error', '');
  }

  close(): void {
    this.closed = true;
    this.readyState = 2;
  }
}

function createFakeCrossTabMesh() {
  const peers = new Set<{ listeners: Set<(event: MessageEvent<BusWireMessage>) => void>; closed: boolean }>();
  const createChannel = (): BroadcastChannelLike => {
    const peer = { listeners: new Set<(event: MessageEvent<BusWireMessage>) => void>(), closed: false };
    peers.add(peer);
    return {
      postMessage(message) {
        if (peer.closed) return;
        for (const other of [...peers]) {
          if (other === peer || other.closed) continue;
          for (const listener of [...other.listeners]) {
            listener({ data: message } as MessageEvent<BusWireMessage>);
          }
        }
      },
      addEventListener(_type, listener) {
        peer.listeners.add(listener);
      },
      close() {
        peer.closed = true;
        peers.delete(peer);
      },
    };
  };

  let locked = false;
  const waiters: Array<() => void> = [];
  const requestLeaderLock: LeaderLockRequester = (_name, { signal }, callback) => new Promise<void>((resolve, reject) => {
    const run = () => {
      if (signal.aborted) {
        reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
        return;
      }
      locked = true;
      Promise.resolve(callback()).finally(() => {
        locked = false;
        const next = waiters.shift();
        if (next) next();
      }).then(resolve, reject);
    };
    if (!locked) {
      run();
    } else {
      waiters.push(run);
      signal.addEventListener('abort', () => {
        const idx = waiters.indexOf(run);
        if (idx >= 0) waiters.splice(idx, 1);
        reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      }, { once: true });
    }
  });

  return { createChannel, requestLeaderLock };
}

describe('parseAppEvent', () => {
  it('accepts valid events and rejects malformed payloads', () => {
    expect(parseAppEvent(JSON.stringify({ type: 'conversations', workspace: 'demo', seq: 3, timestamp: '2026-12-29T00:00:00.000Z' })))
      .toEqual({ type: 'conversations', workspace: 'demo', seq: 3, timestamp: '2026-12-29T00:00:00.000Z' });
    expect(parseAppEvent(JSON.stringify({ type: 'workspaces', seq: 4, timestamp: '2026-12-29T00:00:00.000Z' })))
      .toEqual({ type: 'workspaces', seq: 4, timestamp: '2026-12-29T00:00:00.000Z' });

    for (const bad of [
      null,
      'not json',
      JSON.stringify({ type: 'unknown', seq: 1, timestamp: '2026-12-29T00:00:00.000Z' }),
      JSON.stringify({ type: 'plan', seq: -1, timestamp: '2026-12-29T00:00:00.000Z' }),
      JSON.stringify({ type: 'plan', seq: 1 }),
    ]) {
      expect(parseAppEvent(bad)).toBeNull();
    }
  });
});

describe('queryKeysForAppEvent and reactive fallback intervals', () => {
  it('maps workspace-scoped and global events to expected query keys', () => {
    expect(queryKeysForAppEvent({ type: 'terminals', workspace: 'demo', seq: 1, timestamp: 't' })).toEqual([
      ['running-terminals'],
      ['workspace-summaries'],
      ['terminal-status', 'demo'],
    ]);
    expect(queryKeysForAppEvent({ type: 'line-notes', workspace: 'demo', seq: 2, timestamp: 't' })).toEqual([
      ['line-notes', 'demo'],
    ]);
    expect(queryKeysForAppEvent({ type: 'files', workspace: 'demo', seq: 3, timestamp: 't' })).toEqual([
      ['workspace-files', 'demo'],
      ['workspace-questions', 'demo'],
    ]);
  });

  it('restarts fallback polling reactively when EventBus disconnects and keeps safety polls for CLI summaries and services', () => {
    expect(conversationSummaryQuery('demo', true).refetchInterval).toBe(false);
    expect(conversationSummaryQuery('demo', false).refetchInterval).toBe(20_000);
    expect(conversationListQuery('demo', true).refetchInterval).toBe(false);
    expect(conversationListQuery('demo', false).refetchInterval).toBe(5_000);
    expect(runningTerminalsRefetchInterval(true, 0)).toBe(false);
    expect(runningTerminalsRefetchInterval(true, 2)).toBe(4000);
    expect(runningTerminalsRefetchInterval(false, 0)).toBe(4000);
    // CLI work/prompt timestamps keep a 30 s safety poll while connected.
    expect(workSummariesRefetchInterval(true)).toBe(30_000);
    expect(workSummariesRefetchInterval(false)).toBe(10_000);
    // Services keep an idle safety poll while connected so CLI-started services appear.
    expect(workspaceServicesRefetchInterval(true, undefined)).toBe(20_000);
    expect(workspaceServicesRefetchInterval(true, { runningState: [], runningOrchestrators: [] })).toBe(20_000);
    expect(workspaceServicesRefetchInterval(true, { runningState: [{} as never], runningOrchestrators: [] })).toBe(15_000);
    expect(workspaceServicesRefetchInterval(false, { runningState: [], runningOrchestrators: [] })).toBe(3000);
    // Line notes keep a 20 s safety poll when active + connected in case no workspace live feed is open.
    expect(lineNotesRefetchInterval(true, true)).toBe(20_000);
    expect(lineNotesRefetchInterval(true, false)).toBe(5000);
    expect(lineNotesRefetchInterval(false, true)).toBe(false);
    expect(lineNotesRefetchInterval(false, false)).toBe(false);
  });

  it('includes plan, waiting questions, agent messages, and workspace rows in RECONNECT_KEYS', () => {
    const names = RECONNECT_KEYS.map((key) => key[0]);
    for (const required of ['plan-file', 'workspace-waiting-questions', 'agent-messages', 'workspaces', 'workspaces-status', 'workspace-menu-conversation']) {
      expect(names).toContain(required);
    }
  });
});

describe('createAppEventBus', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('tracks ready connection state, coalesces bursts, and invalidates active queries on reconnect and after failed initial connect', () => {
    vi.useFakeTimers();
    const sources: FakeEventSource[] = [];
    const invalidated: Array<{ queryKey: readonly unknown[]; refetchType?: string }> = [];
    const queryClient = {
      invalidateQueries: vi.fn(async (opts: { queryKey: readonly unknown[]; refetchType?: string }) => {
        invalidated.push(opts);
      }),
    } as unknown as QueryClient;

    const bus = createAppEventBus({
      url: '/api/events',
      coalesceMs: 100,
      retryMs: 500,
      isHidden: () => false,
      createChannel: null,
      createSource: () => {
        const s = new FakeEventSource();
        sources.push(s);
        return s;
      },
    });

    const connectedChanges: boolean[] = [];
    const unsubConn = bus.subscribeConnected(() => connectedChanges.push(bus.connected));
    const workroomEvents: number[] = [];
    const unsubWorkrooms = bus.subscribeEvent('workrooms', (ev) => workroomEvents.push(ev.seq));

    const stop = bus.start(queryClient);
    expect(sources).toHaveLength(1);
    expect(bus.connected).toBe(false);

    // If the initial connection fails before ever reaching ready, the eventual ready must still catch up.
    sources[0]!.fail(true);
    vi.advanceTimersByTime(500);
    expect(sources).toHaveLength(2);
    sources[1]!.emit('ready', { seq: 0, timestamp: '2026-12-29T00:00:00.000Z' });
    expect(bus.connected).toBe(true);
    expect(connectedChanges).toEqual([true]);
    expect(invalidated.some((entry) => entry.queryKey[0] === 'plan-file')).toBe(true);
    expect(invalidated.some((entry) => entry.queryKey[0] === 'workspaces')).toBe(true);

    // Rapid burst coalesces into a single invalidation batch.
    invalidated.length = 0;
    for (let seq = 1; seq <= 5; seq++) {
      sources[1]!.emit('terminals', { type: 'terminals', workspace: 'alpha', seq, timestamp: '2026-12-29T00:00:01.000Z' });
    }
    sources[1]!.emit('workrooms', { type: 'workrooms', seq: 6, timestamp: '2026-12-29T00:00:01.000Z' });
    expect(invalidated).toHaveLength(0);

    vi.advanceTimersByTime(100);
    expect(invalidated).toEqual([
      { queryKey: ['running-terminals'], refetchType: 'active' },
      { queryKey: ['workspace-summaries'], refetchType: 'active' },
      { queryKey: ['terminal-status', 'alpha'], refetchType: 'active' },
    ]);
    expect(workroomEvents).toEqual([6]);

    // Reconnect after mid-session drop refreshes live keys once.
    invalidated.length = 0;
    sources[1]!.fail(true);
    expect(bus.connected).toBe(false);
    vi.advanceTimersByTime(500);
    expect(sources).toHaveLength(3);
    sources[2]!.emit('ready', { seq: 6, timestamp: '2026-12-29T00:00:05.000Z' });
    expect(bus.connected).toBe(true);
    expect(invalidated.length).toBeGreaterThan(0);

    unsubConn();
    unsubWorkrooms();
    stop();
    expect(sources[2]!.closed).toBe(true);
    expect(bus.connected).toBe(false);
  });

  it('shares a single EventSource across tabs via BroadcastChannel + leader lock and fails over cleanly', async () => {
    vi.useFakeTimers();
    const mesh = createFakeCrossTabMesh();
    const sources: FakeEventSource[] = [];
    const makeClient = () => {
      const invalidated: Array<{ queryKey: readonly unknown[]; refetchType?: string }> = [];
      const client = {
        invalidateQueries: vi.fn(async (opts: { queryKey: readonly unknown[]; refetchType?: string }) => {
          invalidated.push(opts);
        }),
      } as unknown as QueryClient;
      return { client, invalidated };
    };
    const tab1Client = makeClient();
    const tab2Client = makeClient();

    const makeBus = () => createAppEventBus({
      url: '/api/events',
      coalesceMs: 50,
      isHidden: () => false,
      createChannel: mesh.createChannel,
      requestLeaderLock: mesh.requestLeaderLock,
      createSource: () => {
        const s = new FakeEventSource();
        sources.push(s);
        return s;
      },
    });

    const tab1 = makeBus();
    const tab2 = makeBus();
    const stop1 = tab1.start(tab1Client.client);
    const stop2 = tab2.start(tab2Client.client);

    // Only the leader tab opens an EventSource (1 HTTP connection for both tabs).
    expect(sources).toHaveLength(1);
    sources[0]!.emit('ready', { seq: 0, timestamp: '2026-12-29T00:00:00.000Z' });
    expect(tab1.connected).toBe(true);
    expect(tab2.connected).toBe(true);

    // An event arriving on tab 1's SSE stream invalidates both tabs.
    sources[0]!.emit('terminals', { type: 'terminals', workspace: 'alpha', seq: 1, timestamp: '2026-12-29T00:00:01.000Z' });
    vi.advanceTimersByTime(50);
    expect(tab1Client.invalidated).toContainEqual({ queryKey: ['running-terminals'], refetchType: 'active' });
    expect(tab2Client.invalidated).toContainEqual({ queryKey: ['running-terminals'], refetchType: 'active' });

    // Closing tab 1 releases the lock and tab 2 seamlessly takes over as leader.
    // While the replacement leader's stream is still connecting, connected flips false until ready arrives.
    stop1();
    await Promise.resolve();
    expect(sources).toHaveLength(2);
    expect(tab2.connected).toBe(false);
    tab2Client.invalidated.length = 0;
    sources[1]!.emit('ready', { seq: 1, timestamp: '2026-12-29T00:00:02.000Z' });
    expect(tab2.connected).toBe(true);
    expect(tab2Client.invalidated.some((entry) => entry.queryKey[0] === 'plan-file')).toBe(true);

    stop2();
    expect(sources[1]!.closed).toBe(true);
  });

  it('does not starve a cold first load under steady events and runs exactly one follow-up fetch after an event during cold load', async () => {
    vi.useFakeTimers();

    // 1. Steady events arriving faster than the initial fetch must still let the first load complete with data.
    {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const sources: FakeEventSource[] = [];
      let fetches = 0;
      let aborted = 0;
      const bus = createAppEventBus({
        url: '/api/events',
        coalesceMs: 20,
        isHidden: () => false,
        createChannel: null,
        createSource: () => {
          const s = new FakeEventSource();
          sources.push(s);
          return s;
        },
      });
      const stop = bus.start(queryClient);
      sources[0]!.emit('ready', { seq: 0, timestamp: '2026-12-29T00:00:00.000Z' });

      const observer = new QueryObserver<string>(queryClient, {
        queryKey: ['plan-file', 'alpha'],
        queryFn: ({ signal }) => new Promise<string>((resolve, reject) => {
          const n = ++fetches;
          const timer = setTimeout(() => resolve(`v${n}`), 400);
          signal.addEventListener('abort', () => {
            aborted += 1;
            clearTimeout(timer);
            reject(new DOMException('Aborted', 'AbortError'));
          }, { once: true });
        }),
      });
      const unsub = observer.subscribe(() => {});

      // Emit an event every 150 ms while the cold fetch takes 400 ms.
      await vi.advanceTimersByTimeAsync(150);
      sources[0]!.emit('plan', { type: 'plan', workspace: 'alpha', seq: 1, timestamp: '2026-12-29T00:00:01.000Z' });
      await vi.advanceTimersByTimeAsync(150);
      sources[0]!.emit('plan', { type: 'plan', workspace: 'alpha', seq: 2, timestamp: '2026-12-29T00:00:02.000Z' });
      // At 400 ms the first load must have succeeded without ever aborting.
      await vi.advanceTimersByTimeAsync(120);

      expect(aborted).toBe(0);
      expect(observer.getCurrentResult().data).toBe('v1');

      unsub();
      stop();
      queryClient.clear();
    }

    // 2. One event arriving during a cold fetch must cause exactly one follow-up fetch after the cold load finishes.
    {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const sources: FakeEventSource[] = [];
      let fetches = 0;
      const bus = createAppEventBus({
        url: '/api/events',
        coalesceMs: 20,
        isHidden: () => false,
        createChannel: null,
        createSource: () => {
          const s = new FakeEventSource();
          sources.push(s);
          return s;
        },
      });
      const stop = bus.start(queryClient);
      sources[0]!.emit('ready', { seq: 0, timestamp: '2026-12-29T00:00:00.000Z' });

      const observer = new QueryObserver<string>(queryClient, {
        queryKey: ['plan-file', 'beta'],
        queryFn: () => new Promise<string>((resolve) => {
          const n = ++fetches;
          setTimeout(() => resolve(`snapshot-${n}`), 200);
        }),
      });
      const unsub = observer.subscribe(() => {});

      // One event arrives mid-way through the cold fetch.
      await vi.advanceTimersByTimeAsync(80);
      sources[0]!.emit('plan', { type: 'plan', workspace: 'beta', seq: 1, timestamp: '2026-12-29T00:00:01.000Z' });
      await vi.advanceTimersByTimeAsync(20);
      expect(fetches).toBe(1);

      // Cold fetch finishes at 200 ms -> schedules exactly one follow-up fetch (fetches becomes 2).
      await vi.advanceTimersByTimeAsync(120);
      expect(observer.getCurrentResult().data).toBe('snapshot-1');
      expect(fetches).toBe(2);

      // Follow-up fetch finishes and does not loop further.
      await vi.advanceTimersByTimeAsync(250);
      expect(observer.getCurrentResult().data).toBe('snapshot-2');
      expect(fetches).toBe(2);

      unsub();
      stop();
      queryClient.clear();
    }

    // 3. A passive 'first-show' plan card disables itself right after its cold load resolves,
    // yet an event arriving during that cold load must still trigger exactly one follow-up fetch
    // while mounted (and zero follow-up fetches if unmounted before the cold load finishes).
    {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const sources: FakeEventSource[] = [];
      let fetches = 0;
      let aborted = 0;
      const bus = createAppEventBus({
        url: '/api/events',
        coalesceMs: 20,
        isHidden: () => false,
        createChannel: null,
        createSource: () => {
          const s = new FakeEventSource();
          sources.push(s);
          return s;
        },
      });
      const stop = bus.start(queryClient);
      sources[0]!.emit('ready', { seq: 0, timestamp: '2026-12-29T00:00:00.000Z' });

      const observer = new QueryObserver<string>(queryClient, {
        queryKey: ['plan-file', 'gamma'],
        enabled: (q) => planFileEnabled('gamma', 'first-show', q.state.status),
        queryFn: ({ signal }) => new Promise<string>((resolve, reject) => {
          const n = ++fetches;
          const timer = setTimeout(() => resolve(`plan-v${n}`), 200);
          signal.addEventListener('abort', () => {
            aborted += 1;
            clearTimeout(timer);
            reject(new DOMException('Aborted', 'AbortError'));
          }, { once: true });
        }),
      });
      const unsub = observer.subscribe(() => {});

      await vi.advanceTimersByTimeAsync(80);
      sources[0]!.emit('plan', { type: 'plan', workspace: 'gamma', seq: 1, timestamp: '2026-12-29T00:00:01.000Z' });
      await vi.advanceTimersByTimeAsync(20);
      expect(fetches).toBe(1);

      // Cold load settles at 200 ms -> enabled flips false, yet one follow-up fetch starts.
      await vi.advanceTimersByTimeAsync(120);
      expect(aborted).toBe(0);
      expect(observer.getCurrentResult().data).toBe('plan-v1');
      expect(fetches).toBe(2);

      // Follow-up fetch finishes with the fresh plan and stops (no further fetches).
      await vi.advanceTimersByTimeAsync(250);
      expect(observer.getCurrentResult().data).toBe('plan-v2');
      expect(fetches).toBe(2);

      unsub();

      // Unmounted cold observer must NOT fire a follow-up fetch when its cold load settles.
      let unmountedFetches = 0;
      const observer2 = new QueryObserver<string>(queryClient, {
        queryKey: ['plan-file', 'delta'],
        enabled: (q) => planFileEnabled('delta', 'first-show', q.state.status),
        queryFn: () => new Promise<string>((resolve) => {
          const n = ++unmountedFetches;
          setTimeout(() => resolve(`delta-v${n}`), 200);
        }),
      });
      const unsub2 = observer2.subscribe(() => {});
      await vi.advanceTimersByTimeAsync(80);
      sources[0]!.emit('plan', { type: 'plan', workspace: 'delta', seq: 2, timestamp: '2026-12-29T00:00:02.000Z' });
      await vi.advanceTimersByTimeAsync(20);
      unsub2();
      await vi.advanceTimersByTimeAsync(300);
      expect(unmountedFetches).toBe(1);

      stop();
      queryClient.clear();
    }
  });

  it('defers non-attention refetches while hidden so background tabs make zero non-alert requests (R1)', () => {
    vi.useFakeTimers();
    let hidden = true;
    const sources: FakeEventSource[] = [];
    const invalidated: Array<{ queryKey: readonly unknown[]; refetchType?: string }> = [];
    const queryClient = {
      invalidateQueries: vi.fn(async (opts: { queryKey: readonly unknown[]; refetchType?: string }) => {
        invalidated.push(opts);
      }),
    } as unknown as QueryClient;

    const bus = createAppEventBus({
      url: '/api/events',
      coalesceMs: 50,
      isHidden: () => hidden,
      createChannel: null,
      createSource: () => {
        const s = new FakeEventSource();
        sources.push(s);
        return s;
      },
    });

    const stop = bus.start(queryClient);
    sources[0]!.emit('ready', { seq: 0, timestamp: '2026-12-29T00:00:00.000Z' });
    sources[0]!.emit('conversations', { type: 'conversations', workspace: 'alpha', seq: 1, timestamp: '2026-12-29T00:00:01.000Z' });
    sources[0]!.emit('attention', { type: 'attention', workspace: 'alpha', seq: 2, timestamp: '2026-12-29T00:00:01.000Z' });

    vi.advanceTimersByTime(50);

    const activeWhileHidden = invalidated.filter((entry) => entry.refetchType === 'active');
    expect(activeWhileHidden).toEqual([{ queryKey: ['input-requests'], refetchType: 'active' }]);
    const deferredWhileHidden = invalidated.filter((entry) => entry.refetchType === 'none');
    expect(deferredWhileHidden.some((entry) => entry.queryKey[0] === 'waiting-conversations')).toBe(true);
    expect(deferredWhileHidden.some((entry) => entry.queryKey[0] === 'needs-you')).toBe(true);

    hidden = false;
    stop();
  });
});
