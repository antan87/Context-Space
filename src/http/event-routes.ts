/**
 * @module http/event-routes
 * Multiplexed server EventBus SSE stream (`GET /api/events`).
 * Carries lightweight, typed invalidation events for the whole app over one
 * persistent connection per browser tab, replacing high-frequency polling timers.
 */

import type { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';

import { serverEventBus, type ServerEventBus } from '../core/app/event-bus.js';

const DEFAULT_HEARTBEAT_MS = 25_000;

export interface EventRouteOptions {
  bus?: ServerEventBus;
  heartbeatMs?: number;
}

/** Mounted behind the server's guards. */
export function registerEventRoutes(app: Hono, options: EventRouteOptions = {}): void {
  const bus = options.bus ?? serverEventBus;
  const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;

  app.get('/api/events', (c) => {
    c.header('Content-Type', 'text/event-stream');
    c.header('Cache-Control', 'no-cache');
    c.header('Connection', 'keep-alive');

    return streamSSE(c, async (stream) => {
      let closed = false;
      let finish!: () => void;
      const done = new Promise<void>((resolve) => { finish = resolve; });
      const close = () => {
        if (closed) return;
        closed = true;
        finish();
      };
      stream.onAbort(close);

      // Serialize SSE writes so concurrent EventBus emissions never interleave chunks.
      let writeChain: Promise<void> = Promise.resolve();
      const enqueue = (frame: { event: string; id?: string; data: string }) => {
        if (closed) return;
        writeChain = writeChain.then(async () => {
          if (closed) return;
          try {
            await stream.writeSSE(frame);
          } catch {
            close();
          }
        });
      };

      const unsubscribe = bus.subscribeAppEvents((event) => {
        enqueue({
          event: event.type,
          id: String(event.seq),
          data: JSON.stringify(event),
        });
      });
      const unsubscribeDispose = bus.subscribeDispose(close);

      const heartbeat = setInterval(() => {
        enqueue({ event: 'ping', data: '{}' });
      }, heartbeatMs);
      heartbeat.unref?.();

      try {
        // Confirm the stream is live immediately so the client switches out of fallback polling.
        enqueue({
          event: 'ready',
          id: String(bus.seq),
          data: JSON.stringify({ seq: bus.seq, timestamp: new Date().toISOString() }),
        });
        await writeChain;
        await done;
      } finally {
        clearInterval(heartbeat);
        unsubscribeDispose();
        unsubscribe();
      }
    });
  });
}
