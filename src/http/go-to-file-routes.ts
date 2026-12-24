/**
 * @module http/go-to-file-routes
 * Read-only routes for Go to file (Ctrl P): every file of the workspace's repositories
 * (`GET /api/workspace/:id/go-to-file`), and the last commit and line count of a few of them
 * (`GET /api/workspace/:id/go-to-file/facts?repo=<name>&path=<file>&path=<file>…`).
 */

import type { Hono, Context, Handler } from 'hono';
import { z } from 'zod';
import { GoToFileError, MAX_FACTS, listRepoFiles, readFileFacts } from '../core/documents/go-to-file.js';

/** Mounted behind the server's existing local-origin boundary. */
export function registerGoToFileRoutes(app: Hono, resolveWorkspace: (id: string) => Promise<string | null>) {
  const handle = (action: (workspacePath: string, c: Context) => Promise<object>): Handler => async (c) => {
    try {
      const root = await resolveWorkspace(z.string().trim().min(1).parse(c.req.param('id')));
      if (!root) return c.json({ error: 'Workspace not found.' }, 404);
      return c.json(await action(root, c));
    } catch (error) {
      if (error instanceof z.ZodError) return c.json({ error: error.issues[0]?.message ?? 'Invalid request.' }, 400);
      if (error instanceof GoToFileError) return c.json({ error: error.message }, error.status);
      return c.json({ error: error instanceof Error ? error.message : String(error) }, 500);
    }
  };

  app.get('/api/workspace/:id/go-to-file', handle(async (root) => listRepoFiles(root)));

  app.get('/api/workspace/:id/go-to-file/facts', handle(async (root, c) => {
    const repo = z.string().min(1).max(200).parse(c.req.query('repo'));
    const paths = z.array(z.string().min(1).max(1000)).min(1).max(MAX_FACTS, `Ask for at most ${MAX_FACTS} files at once.`).parse(c.req.queries('path') ?? []);
    return { facts: await readFileFacts(root, repo, paths) };
  }));
}
