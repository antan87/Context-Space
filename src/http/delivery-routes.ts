/**
 * @module http/delivery-routes
 * Getting the work of a workspace out: bringing in what is new, committing, pushing and finishing.
 */

import type { Hono } from 'hono';

import { loadConfig } from '../core/workspace/config.js';
import { loadFeatureConfig } from '../core/workspace/workspace.js';
import { loadWorkspaceState } from '../core/workspace/workspace-state.js';
import { syncWorkspace } from '../workspaces/sync.js';
import { commitWorkspace, pushWorkspace } from '../core/commits/commit.js';
import { finishWorkspace } from '../core/commits/finish.js';
import { describeEditBoundaries } from '../core/workspace/edit-policy.js';
import { evaluateProgression } from '../core/plan/progression-policy.js';
import { getWorkspaceStatusReport } from '../core/commits/status.js';
import { errorResponse, resolveWorkspacePath } from './request.js';

/** Mounted behind the server's guards. */
export function registerDeliveryRoutes(app: Hono): void {
  // Sync all repositories in workspace
  app.post('/api/workspace/:id/sync', async (c) => {
    try {
      const id = c.req.param('id');
      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, id);

      const report = await syncWorkspace(workspacePath);
      const results = report.repos.map((repo) => ({
        repoName: repo.name,
        success: repo.status !== 'conflict' && repo.status !== 'error',
        status: repo.status,
        message: repo.message,
        conflict: repo.conflict,
      }));

      return c.json({
        results,
        syncedCount: report.syncedCount,
        conflictCount: report.conflictCount,
        errorCount: report.errorCount,
      });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Commit changes in all repositories in workspace
  app.post('/api/workspace/:id/commit', async (c) => {
    try {
      const id = c.req.param('id');
      const body = await c.req.json().catch(() => null) as { message?: unknown; noPush?: unknown; files?: unknown } | null;
      const message = typeof body?.message === 'string' ? body.message.trim() : '';
      if (!message) return c.json({ error: 'A commit message is required.' }, 400);
      let files: Record<string, string[]> | undefined;
      if (body?.files !== undefined) {
        if (!body.files || typeof body.files !== 'object' || Array.isArray(body.files)) {
          return c.json({ error: '"files" must map repository names to file lists.' }, 400);
        }
        files = {};
        for (const [repo, list] of Object.entries(body.files as Record<string, unknown>)) {
          if (!Array.isArray(list) || list.some((file) => typeof file !== 'string' || !file)) {
            return c.json({ error: `"files.${repo}" must be a list of file paths.` }, 400);
          }
          files[repo] = list as string[];
        }
        if (Object.values(files).every((list) => list.length === 0)) {
          return c.json({ error: 'Select at least one file to commit.' }, 400);
        }
      }
      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, id);

      const report = await commitWorkspace(workspacePath, message, { noPush: body?.noPush === true, files });
      const results = report.repos.map((repo) => ({
        repoName: repo.name,
        success: repo.success,
        committed: repo.committed,
        pushed: repo.pushed,
        pushError: repo.pushError,
        branch: repo.branch,
        commitHash: repo.commitHash,
        filesChanged: repo.filesChanged,
        message: repo.message,
      }));

      return c.json({ results, skipped: report.skipped, conventionWarning: report.conventionWarning });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Push already-committed work (the retry after a failed push).
  app.post('/api/workspace/:id/push', async (c) => {
    try {
      const body = await c.req.json().catch(() => null) as { repos?: unknown } | null;
      const repos = Array.isArray(body?.repos) ? body.repos.filter((r): r is string => typeof r === 'string' && r.length > 0) : [];
      if (repos.length === 0) return c.json({ error: 'Name at least one repository to push.' }, 400);
      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, c.req.param('id'));
      return c.json({ results: await pushWorkspace(workspacePath, repos) });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Live per-repository state: edit boundary, branch, HEAD and changes.
  app.get('/api/workspace/:id/repositories', async (c) => {
    try {
      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, c.req.param('id'));
      const feature = await loadFeatureConfig(workspacePath);
      if (!feature) return c.json({ error: 'Workspace not found.' }, 404);
      const boundaries = new Map(describeEditBoundaries(feature, workspacePath).map((b) => [b.name, b]));
      const status = await getWorkspaceStatusReport(workspacePath);
      return c.json({
        repositories: status.repos.map((repo) => ({
          name: repo.name,
          access: repo.access,
          editable: repo.editable,
          path: repo.path,
          sourcePath: repo.sourcePath,
          branch: repo.branch,
          expectedBranch: repo.editable ? repo.expectedBranch : null,
          onExpectedBranch: repo.onExpectedBranch,
          baseBranch: boundaries.get(repo.name)?.baseBranch ?? repo.defaultBranch,
          headSha: repo.headSha ?? null,
          dirty: repo.dirty,
          changedFiles: repo.changedFiles,
          ahead: repo.ahead,
          behind: repo.behind,
          remoteUrl: repo.remoteUrl,
        })),
      });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // The shared finish policy decision for the current content.
  app.get('/api/workspace/:id/progression', async (c) => {
    try {
      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, c.req.param('id'));
      return c.json(await evaluateProgression(workspacePath));
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Finish: policy check, commit, push and PR links; dry run previews effects.
  app.post('/api/workspace/:id/finish', async (c) => {
    try {
      const body = await c.req.json().catch(() => null) as {
        message?: unknown; skipPush?: unknown; createPrs?: unknown; overrideReason?: unknown; dryRun?: unknown; reviewed?: unknown;
      } | null;
      const reviewed = body?.reviewed;
      if (reviewed !== undefined && (!reviewed || typeof reviewed !== 'object' || Array.isArray(reviewed) || Object.values(reviewed).some((seen) => typeof seen !== 'string'))) {
        return c.json({ error: '"reviewed" must map repository names to what a preview returned.' }, 400);
      }
      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, c.req.param('id'));
      const overrideReason = typeof body?.overrideReason === 'string' ? body.overrideReason : undefined;
      const report = await finishWorkspace(workspacePath, {
        message: typeof body?.message === 'string' ? body.message : undefined,
        skipPush: body?.skipPush === true,
        createPrs: body?.createPrs === true,
        override: overrideReason !== undefined ? { reason: overrideReason } : undefined,
        dryRun: body?.dryRun === true,
        reviewed: reviewed as Record<string, string> | undefined,
      });
      return c.json(report, report.blocked ? 409 : 200);
    } catch (error) {
      if (error instanceof Error && /override needs a reason/.test(error.message)) {
        return c.json({ error: error.message }, 400);
      }
      return errorResponse(c, error);
    }
  });

  // The durable record of the latest finish run, for resuming after a restart.
  app.get('/api/workspace/:id/finish/last', async (c) => {
    try {
      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, c.req.param('id'));
      const state = await loadWorkspaceState(workspacePath);
      return c.json({ lastFinish: state.lastFinish ?? null });
    } catch (error) {
      return errorResponse(c, error);
    }
  });
}
