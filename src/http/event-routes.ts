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
const DEFAULT_MAX_PENDING_WRITES = 64;

export interface EventRouteOptions {
  bus?: ServerEventBus;
  heartbeatMs?: number;
  maxPendingWrites?: number;
}

/** Mounted behind the server's guards. */
export function registerEventRoutes(app: Hono, options: EventRouteOptions = {}): void {
  const bus = options.bus ?? serverEventBus;
  const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
  const maxPendingWrites = options.maxPendingWrites ?? DEFAULT_MAX_PENDING_WRITES;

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

      // Serialize SSE writes and bound backpressure so a stalled reader cannot grow memory unboundedly.
      let writeChain: Promise<void> = Promise.resolve();
      let pendingWrites = 0;
      const enqueue = (frame: { event: string; id?: string; data: string }) => {
        if (closed) return;
        if (frame.event === 'ping' && pendingWrites > 0) return;
        if (pendingWrites >= maxPendingWrites) {
          close();
          return;
        }
        pendingWrites += 1;
        writeChain = writeChain.then(async () => {
          if (closed) return;
          try {
            await stream.writeSSE(frame);
          } catch {
            close();
          } finally {
            pendingWrites = Math.max(0, pendingWrites - 1);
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
