import type { Hono } from 'hono';
import { listWorkspaceFiles, readWorkspaceFile } from '../core/documents/workspace-files.js';
import { workspaceRoute, type WorkspaceResolver } from './workspace-middleware.js';

/** Mounted behind the server's local-origin boundary; roots come only from the exact trusted resolver. */
export function registerWorkspaceFileRoutes(app: Hono, resolveWorkspace: WorkspaceResolver) {
  app.get('/api/workspace/:id/files', workspaceRoute(resolveWorkspace, (root) => listWorkspaceFiles(root), { fallbackStatus: 400 }));
  app.get('/api/workspace/:id/files/read', workspaceRoute(resolveWorkspace, (root, c) => readWorkspaceFile(root, c.req.query('file') ?? ''), { fallbackStatus: 400 }));
}
