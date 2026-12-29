import type { QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppEventBus, parseAppEvent, queryKeysForAppEvent, type EventSourceLike } from './eventBus.js';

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

describe('queryKeysForAppEvent', () => {
  it('maps workspace-scoped and global events to expected query keys', () => {
    expect(queryKeysForAppEvent({ type: 'terminals', workspace: 'demo', seq: 1, timestamp: 't' })).toEqual([
      ['running-terminals'],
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
});

describe('createAppEventBus', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('tracks ready connection state, coalesces bursts, and invalidates active queries', () => {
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

    sources[0]!.emit('ready', { seq: 0, timestamp: '2026-12-29T00:00:00.000Z' });
    expect(bus.connected).toBe(true);
    expect(connectedChanges).toEqual([true]);

    // Rapid burst coalesces into a single invalidation batch.
    for (let seq = 1; seq <= 5; seq++) {
      sources[0]!.emit('terminals', { type: 'terminals', workspace: 'alpha', seq, timestamp: '2026-12-29T00:00:01.000Z' });
    }
    sources[0]!.emit('workrooms', { type: 'workrooms', seq: 6, timestamp: '2026-12-29T00:00:01.000Z' });
    expect(invalidated).toHaveLength(0);

    vi.advanceTimersByTime(100);
    expect(invalidated).toEqual([
      { queryKey: ['running-terminals'], refetchType: 'active' },
      { queryKey: ['terminal-status', 'alpha'], refetchType: 'active' },
    ]);
    expect(workroomEvents).toEqual([6]);

    // Reconnect after drop refreshes live keys once.
    invalidated.length = 0;
    sources[0]!.fail(true);
    expect(bus.connected).toBe(false);
    vi.advanceTimersByTime(500);
    expect(sources).toHaveLength(2);
    sources[1]!.emit('ready', { seq: 6, timestamp: '2026-12-29T00:00:05.000Z' });
    expect(bus.connected).toBe(true);
    expect(invalidated.length).toBeGreaterThan(0);

    unsubConn();
    unsubWorkrooms();
    stop();
    expect(sources[1]!.closed).toBe(true);
    expect(bus.connected).toBe(false);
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
