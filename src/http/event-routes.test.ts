import { Hono } from 'hono';
import { afterEach, describe, expect, it } from 'vitest';
import { createServerEventBus } from '../core/app/event-bus.js';
import { registerEventRoutes } from './event-routes.js';

interface ParsedFrame {
  event: string;
  id?: string;
  data: unknown;
}

async function openSse(res: Response) {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let pending: Promise<ReadableStreamReadResult<Uint8Array>> | undefined;
  const frames: ParsedFrame[] = [];

  const readUntil = async (pred: (items: ParsedFrame[]) => boolean, ms = 2_000) => {
    const deadline = Date.now() + ms;
    while (!pred(frames) && Date.now() < deadline) {
      pending ??= reader.read();
      const chunk = await Promise.race([
        pending,
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 50)),
      ]);
      if (chunk === null) continue;
      pending = undefined;
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      let split: number;
      while ((split = buffer.indexOf('\n\n')) >= 0) {
        const raw = buffer.slice(0, split);
        buffer = buffer.slice(split + 2);
        const frame: ParsedFrame = { event: 'message', data: undefined };
        for (const line of raw.split('\n')) {
          if (line.startsWith('event:')) frame.event = line.slice(6).trim();
          else if (line.startsWith('id:')) frame.id = line.slice(3).trim();
          else if (line.startsWith('data:')) frame.data = JSON.parse(line.slice(5).trim());
        }
        frames.push(frame);
      }
    }
    return frames;
  };

  return { frames, readUntil, close: () => reader.cancel().catch(() => {}) };
}

describe('GET /api/events', () => {
  const buses: Array<ReturnType<typeof createServerEventBus>> = [];

  afterEach(() => {
    for (const bus of buses.splice(0)) bus.dispose();
  });

  it('sends ready immediately, streams emitted AppEvents, sends pings, and unsubscribes on disconnect', async () => {
    const bus = createServerEventBus();
    buses.push(bus);
    const app = new Hono();
    registerEventRoutes(app, { bus, heartbeatMs: 80 });

    const res = await app.request('/api/events');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    expect(res.headers.get('cache-control')).toBe('no-cache');

    const stream = await openSse(res);
    try {
      await stream.readUntil((f) => f.some((item) => item.event === 'ready'));
      expect(bus.listenerCount()).toBe(1);
      expect(stream.frames[0]).toMatchObject({ event: 'ready', id: '0' });

      bus.emitAppEvent('conversations', 'alpha');
      bus.emitAppEvent('terminals', 'beta');
      await stream.readUntil((f) => f.some((item) => item.event === 'terminals') && f.some((item) => item.event === 'ping'));

      const conv = stream.frames.find((f) => f.event === 'conversations')!;
      const term = stream.frames.find((f) => f.event === 'terminals')!;
      expect(conv.id).toBe('1');
      expect(conv.data).toMatchObject({ type: 'conversations', workspace: 'alpha', seq: 1 });
      expect(term.id).toBe('2');
      expect(term.data).toMatchObject({ type: 'terminals', workspace: 'beta', seq: 2 });
      expect(stream.frames.some((f) => f.event === 'ping')).toBe(true);
    } finally {
      await stream.close();
    }

    // Give Hono's onAbort microtask/callback a beat to settle.
    await new Promise((r) => setTimeout(r, 40));
    expect(bus.listenerCount()).toBe(0);
  });

  it('closes open SSE streams cleanly when the EventBus is disposed on shutdown', async () => {
    const bus = createServerEventBus();
    buses.push(bus);
    const app = new Hono();
    registerEventRoutes(app, { bus, heartbeatMs: 60_000 });

    const res = await app.request('/api/events');
    const reader = res.body!.getReader();
    const first = await reader.read();
    expect(first.done).toBe(false);
    expect(bus.listenerCount()).toBe(1);

    bus.dispose();
    const after = await reader.read();
    expect(after.done).toBe(true);
    expect(bus.listenerCount()).toBe(0);
  });

  it('closes a stalled SSE connection when pending writes exceed maxPendingWrites', async () => {
    const bus = createServerEventBus();
    buses.push(bus);
    const app = new Hono();
    registerEventRoutes(app, { bus, heartbeatMs: 60_000, maxPendingWrites: 2 });

    const res = await app.request('/api/events');
    // Intentionally never read from res.body so writes back up, then emit a burst synchronously.
    expect(bus.listenerCount()).toBe(1);
    for (let i = 0; i < 10; i++) {
      bus.emitAppEvent('conversations', `ws-${i}`);
    }
    await new Promise((r) => setTimeout(r, 40));
    expect(bus.listenerCount()).toBe(0);
    await res.body?.cancel().catch(() => {});
  });
});
