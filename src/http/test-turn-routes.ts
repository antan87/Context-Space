/**
 * @module http/test-turn-routes
 * The test runs of a workspace that wait for another workspace's tests, and "Run now" for one of them.
 */
import type { Context, Handler, Hono } from 'hono';
import { z } from 'zod';
import { serverEventBus } from '../core/app/event-bus.js';
import { runTestsNow, testTurnHolder, waitingTestRuns } from '../core/workspace/test-turn.js';
import { errorResponse } from './request.js';

/** Mounted behind the server's existing local-origin boundary. */
export function registerTestTurnRoutes(app: Hono, resolveWorkspace: (id: string) => Promise<string | null>) {
  const handle = (action: (root: string, c: Context) => Promise<Response>): Handler => async (c) => {
    try {
      const root = await resolveWorkspace(c.req.param('id') ?? '');
      return root ? await action(root, c) : c.json({ error: 'Workspace not found.' }, 404);
    } catch (error) {
      return errorResponse(c, error);
    }
  };

  app.get('/api/workspace/:id/test-turn', handle(async (root, c) => {
    const waiting = await waitingTestRuns(root);
    return c.json({ waiting, holder: waiting.length ? await testTurnHolder() : null });
  }));

  app.post('/api/workspace/:id/test-turn/:run/run-now', handle(async (root, c) => {
    const run = z.uuid().safeParse(c.req.param('run'));
    if (!run.success) return c.json({ error: 'Unknown test run.' }, 400);
    const requested = await runTestsNow(root, run.data);
    serverEventBus.notifyWorkspace(root, 'test-turn', c.req.param('id'));
    return c.json({ requested });
  }));
}
