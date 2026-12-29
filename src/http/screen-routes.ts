/**
 * @module http/screen-routes
 * What the AI shows on the person's screen, and what the person lets the AI see of it.
 */

import type { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';

import { loadConfig } from '../core/workspace/config.js';
import { ScreenSharingOffError, getScreenSharing, readScreenContext, saveScreenContext, setScreenSharing } from '../core/board/screen-context.js';
import { watchLiveEvents, type LiveEvent } from '../core/board/screen-events.js';
import { errorResponse, resolveWorkspacePath } from './request.js';

// The live feed for a workspace's screen: what the AI told it to show, the questions the AI
// asked, and when they were answered. A screen that reconnects sends the time of the last event it saw,
// as `since` or as the standard Last-Event-ID header (each event's id is its timestamp).
function liveEventId(live: LiveEvent): string {
  return live.type === 'screen' ? live.event.timestamp : live.type === 'question' ? live.request.timestamp : live.timestamp;
}

/** Mounted behind the server's guards. */
export function registerScreenRoutes(app: Hono): void {
  app.get('/api/workspace/:id/screen-events', async (c) => {
    try {
      const id = c.req.param('id');
      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, id);
      const sinceText = c.req.query('since') ?? c.req.header('last-event-id');
      const parsed = sinceText ? Date.parse(sinceText) : NaN;
      const since = Number.isFinite(parsed) ? parsed : undefined;

      c.header('Content-Type', 'text/event-stream');
      c.header('Cache-Control', 'no-cache');
      c.header('Connection', 'keep-alive');
      return streamSSE(c, async (stream) => {
        const controller = new AbortController();
        stream.onAbort(() => controller.abort());
        // A comment-sized event now and then keeps proxies from closing a quiet connection and lets a dead one be noticed.
        const heartbeat = setInterval(() => {
          stream.writeSSE({ event: 'ping', data: '{}' }).catch(() => controller.abort());
        }, 15_000);
        try {
          for await (const live of watchLiveEvents(workspacePath, { since, signal: controller.signal, workspaceId: id })) {
            await stream.writeSSE({ event: live.type, id: liveEventId(live), data: JSON.stringify(live) });
          }
        } finally {
          clearInterval(heartbeat);
        }
      });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Whether the user shares what they are looking at with the AI. Off until they switch it on;
  // switching it off deletes what was stored.
  app.get('/api/workspace/:id/screen-sharing', async (c) => {
    try {
      const config = await loadConfig();
      return c.json(await getScreenSharing(resolveWorkspacePath(config.workspacesDir, c.req.param('id'))));
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.put('/api/workspace/:id/screen-sharing', async (c) => {
    try {
      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, c.req.param('id'));
      const body = (await c.req.json().catch(() => ({}))) as { enabled?: unknown };
      if (typeof body.enabled !== 'boolean') return c.json({ error: 'enabled (true or false) is required.' }, 400);
      return c.json(await setScreenSharing(workspacePath, body.enabled));
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // What the screen reports it is showing, and what the AI would see if it asked. Reporting is
  // refused while sharing is off, so a screen that has not been told to share cannot leak anything.
  app.get('/api/workspace/:id/screen-context', async (c) => {
    try {
      const config = await loadConfig();
      return c.json(await readScreenContext(resolveWorkspacePath(config.workspacesDir, c.req.param('id'))));
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.put('/api/workspace/:id/screen-context', async (c) => {
    try {
      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, c.req.param('id'));
      const body = await c.req.json().catch(() => undefined);
      try {
        return c.json({ context: await saveScreenContext(workspacePath, body ?? {}) });
      } catch (error) {
        if (error instanceof ScreenSharingOffError) return c.json({ error: error.message, code: 'sharing_off' }, 409);
        throw error;
      }
    } catch (error) {
      return errorResponse(c, error);
    }
  });
}
