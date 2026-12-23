/**
 * @module http/knowledge-routes
 * What a workspace has learned: its decisions and gotchas.
 */

import type { Hono } from 'hono';
import * as path from 'node:path';

import { loadConfig } from '../core/workspace/config.js';
import { loadFeatureConfig } from '../core/workspace/workspace.js';
import { writeWorkspaceFile } from '../core/workspace/storage.js';
import { readWorkspaceKnowledge, addWorkspaceKnowledge, addBaseKnowledge, type KnowledgeEntryType } from '../core/knowledge/knowledge.js';
import { errorResponse, resolveWorkspacePath } from './request.js';

/** Mounted behind the server's guards. */
export function registerKnowledgeRoutes(app: Hono): void {
  // Get workspace knowledge (nexusflow-knowledge.md)
  // Routed through the active storage adapter so the GUI edits the same file the
  // generators write, whichever backend is active.
  app.get('/api/workspace/:id/knowledge', async (c) => {
    try {
      const id = c.req.param('id');
      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, id);

      const content = (await readWorkspaceKnowledge(workspacePath)) ?? '# Workspace Knowledge\n\nNo knowledge file yet.';
      return c.json({ content });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Update workspace knowledge (nexusflow-knowledge.md)
  app.put('/api/workspace/:id/knowledge', async (c) => {
    try {
      const id = c.req.param('id');
      const { content } = await c.req.json() as { content: string };
      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, id);

      const feature = await loadFeatureConfig(workspacePath);
      const featureId = feature?.id ?? path.basename(workspacePath);
      const { PRIMARY_KNOWLEDGE_FILE, LEGACY_KNOWLEDGE_FILE } = await import('../utils/constants.js');
      const { workspaceFileExists } = await import('../core/workspace/storage.js');
      const filename = (await workspaceFileExists(workspacePath, featureId, PRIMARY_KNOWLEDGE_FILE))
        ? PRIMARY_KNOWLEDGE_FILE
        : (await workspaceFileExists(workspacePath, featureId, LEGACY_KNOWLEDGE_FILE))
          ? LEGACY_KNOWLEDGE_FILE
          : PRIMARY_KNOWLEDGE_FILE;
      await writeWorkspaceFile(workspacePath, featureId, filename, content);
      return c.json({ success: true });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Append a single structured learning (used for a GUI quick-add).
  app.post('/api/workspace/:id/knowledge/entry', async (c) => {
    try {
      const id = c.req.param('id');
      const body = (await c.req.json()) as {
        type: KnowledgeEntryType;
        message: string;
        title: string;
        scope?: string;
        evidence?: string;
        repo?: string;
      };
      if (!body.title?.trim()) {
        return c.json({ error: 'A short knowledge title is required.' }, 400);
      }
      if (!body.message?.trim()) {
        return c.json({ error: 'A knowledge message is required.' }, 400);
      }
      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, id);

      const result = body.repo
        ? await addBaseKnowledge(workspacePath, body.repo, {
            type: body.type,
            message: body.message,
            title: body.title,
            scope: body.scope,
            evidence: body.evidence,
          })
        : await addWorkspaceKnowledge(workspacePath, {
            type: body.type,
            message: body.message,
            title: body.title,
            scope: body.scope,
            evidence: body.evidence,
          });

      return c.json({ success: true, ...result });
    } catch (error) {
      return errorResponse(c, error);
    }
  });
}
