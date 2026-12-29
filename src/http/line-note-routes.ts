import type { Hono } from 'hono';
import { readLineNotes, finishLineNote } from '../core/commits/line-notes.js';
import { serverEventBus } from '../core/app/event-bus.js';
import { workspaceRoute, type WorkspaceResolver } from './workspace-middleware.js';

/** Uses the same workspace resolver and local-origin boundary as the other workspace routes. */
export function registerLineNoteRoutes(app: Hono, resolveWorkspace: WorkspaceResolver) {
  app.get(
    '/api/workspace/:id/line-notes',
    workspaceRoute(resolveWorkspace, async (root) => ({ notes: (await readLineNotes(root)).filter(n => !n.doneAt) }), { fallbackStatus: 400 }),
  );
  app.post(
    '/api/workspace/:id/line-notes/:noteId/done',
    workspaceRoute(resolveWorkspace, async (root, c) => {
      const note = await finishLineNote(root, c.req.param('noteId') ?? '');
      serverEventBus.notifyWorkspace(root, 'line-notes', c.req.param('id'));
      return { note };
    }, { fallbackStatus: 400 }),
  );
}
