/**
 * @module http/pull-request-routes
 * Read-only routes for the app's Pull requests view: the pull requests of each workspace repository's branch
 * (`GET /api/workspace/:id/pull-requests`), one of them in full (`GET /api/workspace/:id/pull-requests/:repo/:number`), and
 * Merge now (`POST …/:repo/:number/merge`, only while its head is the commit the person saw).
 */

import type { Hono, Context, Handler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { listPullRequests, mergePullRequest, readPullRequest, PullRequestViewError } from '../core/commits/pull-request-view.js';

function isValidHostRepo(value: string): boolean {
  if (/^[\w.-]+\/[\w.-]+$/.test(value)) return true;
  const parts = value.split('/');
  return parts.length === 3 && parts.every((s) => s.trim().length > 0 && s !== '.' && s !== '..' && !/[\x00-\x1f\x7f\\]/.test(s));
}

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
      if (error instanceof SyntaxError) return c.json({ error: 'Send the request as JSON.' }, 400);
      return c.json({ error: error instanceof Error ? error.message : String(error) }, 500);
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

  app.post('/api/workspace/:id/pull-requests/:repo/:number/merge', bodyLimit({ maxSize: 2_000 }), handle(async (root, c) => {
    const repo = z.string().trim().min(1).max(200).parse(c.req.param('repo'));
    const number = z.coerce.number().int().positive().parse(c.req.param('number'));
    const body = z.object({
      headSha: z.string().regex(/^[0-9a-f]{40}$/, 'Give the full commit id of the head that was shown.'),
      method: z.enum(['merge', 'squash', 'rebase']),
      // Azure DevOps: the exact strategy the confirmation stood for.
      strategy: z.enum(['noFastForward', 'squash', 'rebase', 'rebaseMerge']).optional(),
      base: z.string().min(1).max(255),
      hostRepo: z.string().max(500).refine(isValidHostRepo, 'Give the repository that was shown, as owner/name or org/project/repo.'),
    }).strict().parse(await c.req.json());
    return mergePullRequest(root, repo, number, { hostRepo: body.hostRepo, base: body.base, headSha: body.headSha }, body.method, body.strategy);
  }));
}
