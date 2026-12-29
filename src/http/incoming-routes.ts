/**
 * @module http/incoming-routes
 * Read-only route returning commits pushed by others to each workspace
 * repository's remote branch (`GET /api/workspace/:id/incoming`).
 */

import type { Hono } from 'hono';
import {
  incomingCommits,
  type IncomingClock,
  type IncomingCommitsReport,
  type IncomingRepo,
  type IncomingState,
} from '../core/commits/incoming-commits.js';
import { workspaceRoute, type WorkspaceResolver } from './workspace-middleware.js';

export type { IncomingCommitsReport, IncomingRepo, IncomingState };

export interface IncomingRoutesOptions {
  /** Injectable time source for tests. */
  now?: IncomingClock;
  /** Fetch timeout override for tests. */
  fetchTimeoutMs?: number;
}

/** Mounted behind the server's existing local-origin boundary. */
export function registerIncomingRoutes(
  app: Hono,
  resolveWorkspace: WorkspaceResolver,
  options: IncomingRoutesOptions = {},
) {
  app.get(
    '/api/workspace/:id/incoming',
    workspaceRoute(
      resolveWorkspace,
      async (root, c): Promise<IncomingCommitsReport> => {
        const refreshParam = c.req.query('refresh');
        const refresh = refreshParam === '1' || refreshParam === 'true';
        return incomingCommits(root, {
          refresh,
          now: options.now,
          fetchTimeoutMs: options.fetchTimeoutMs,
        });
      },
      { fallbackStatus: 400 },
    ),
  );
}
