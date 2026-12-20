/**
 * @module http/pull-request-routes
 * Read-only routes for the app's Pull requests view: the pull requests of each workspace repository's branch
 * (`GET /api/workspace/:id/pull-requests`) and one of them in full (`GET /api/workspace/:id/pull-requests/:repo/:number`).
 */

import type { Hono, Context, Handler } from 'hono';
import { z } from 'zod';
import { listPullRequests, readPullRequest, PullRequestViewError } from '../core/pull-request-view.js';

/** Mounted behind the server's existing local-origin boundary. */
export function registerPullRequestRoutes(app: Hono, resolveWorkspace: (id: string) => Promise<string | null>) {
  const handle = (action: (workspacePath: string, c: Context) => Promise<object>): Handler => async (c) => {
    try {
      const root = await resolveWorkspace(z.string().trim().min(1).parse(c.req.param('id')));
      if (!root) return c.json({ error: 'Workspace not found.' }, 404);
      return c.json(await action(root, c));
    } catch (error) {
      if (error instanceof z.ZodError) return c.json({ error: error.issues[0]?.message ?? 'Invalid request.' }, 400);
      if (error instanceof PullRequestViewError) return c.json({ error: error.message }, error.status);
      return c.json({ error: error instanceof Error ? error.message : String(error) }, 400);
    }
  };

  app.get('/api/workspace/:id/pull-requests', handle(async (root, c) => {
    const refresh = c.req.query('refresh');
    return listPullRequests(root, { refresh: refresh === '1' || refresh === 'true' });
  }));

  app.get('/api/workspace/:id/pull-requests/:repo/:number', handle(async (root, c) => {
    const repo = z.string().trim().min(1).max(200).parse(c.req.param('repo'));
    const number = z.coerce.number().int().positive().parse(c.req.param('number'));
    return readPullRequest(root, repo, number);
  }));
}
