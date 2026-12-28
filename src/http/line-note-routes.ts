import type { Hono } from 'hono';
import { readLineNotes, finishLineNote } from '../core/commits/line-notes.js';
import { workspaceRoute, type WorkspaceResolver } from './workspace-middleware.js';

/** Uses the same workspace resolver and local-origin boundary as the other workspace routes. */
export function registerLineNoteRoutes(app: Hono, resolveWorkspace: WorkspaceResolver) {
  app.get(
    '/api/workspace/:id/line-notes',
    workspaceRoute(resolveWorkspace, async (root) => ({ notes: (await readLineNotes(root)).filter(n => !n.doneAt) }), { fallbackStatus: 400 }),
  );
  app.post(
    '/api/workspace/:id/line-notes/:noteId/done',
    workspaceRoute(resolveWorkspace, async (root, c) => ({ note: await finishLineNote(root, c.req.param('noteId') ?? '') }), { fallbackStatus: 400 }),
  );
}
