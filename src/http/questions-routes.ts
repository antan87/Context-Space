import type { Hono } from 'hono';

import { listOpenInputRequests } from '../core/questions/attention.js';
import { readQuestions } from '../core/questions/questions.js';
import { workspaceRoute, type WorkspaceResolver } from './workspace-middleware.js';

/**
 * Registers the read-only endpoint for the answers on the Board (`GET /api/workspace/:id/questions`): the workspace's
 * `explain/*.md` files as parts and cards, with each copied code block checked against the real file. It never writes.
 */
export function registerQuestionsRoutes(app: Hono, resolveWorkspace: WorkspaceResolver): void {
  app.get(
    '/api/workspace/:id/questions',
    workspaceRoute(resolveWorkspace, async (workspacePath, c) => {
      // The summary reads unanswered chat questions without also loading the Board's saved explain/ answers.
      if (c.req.query('waiting') === '1') return { openQuestions: await listOpenInputRequests(workspacePath) };
      return { answers: await readQuestions(workspacePath) };
    }),
  );
}
