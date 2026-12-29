/**
 * @module http/workspace-routes
 * One workspace as a whole: deleting, archiving and restoring it, adding a repository or making one editable, and
 * bringing its files up to date.
 */

import type { Hono } from 'hono';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';

import { loadConfig } from '../core/workspace/config.js';
import { toErrorMessage } from '../utils/errors.js';
import { assertGitRepoRoot, canonicalizePath } from '../utils/git.js';
import { loadFeatureConfig, loadWorkspaceManifest } from '../core/workspace/workspace.js';
import { deleteWorkspace, addRepoToWorkspace } from '../workspaces/create.js';
import { isolateWorkspaceRepo } from '../workspaces/isolate.js';
import { planRepoIsolation } from '../workspaces/isolate.js';
import { archiveWorkspace, unarchiveWorkspace } from '../workspaces/archive.js';
import { refreshWorkspace } from '../workspaces/refresh.js';
import type { RepoInfo } from '../types.js';
import { suggestWorkflow } from '../utils/workflow-advisor.js';
import type { Conversations } from '../agent/conversations.js';
import type { CliWork } from '../terminal/cli-work.js';
import { assertWithin, errorResponse, resolveWorkspacePath } from './request.js';
import { serverEventBus } from '../core/app/event-bus.js';

/** Mounted behind the server's guards. */
export function registerWorkspaceRoutes(app: Hono, conversations: Conversations, cliTimes: readonly CliWork[] = []): void {
  // Delete workspace
  app.delete('/api/workspace/:id', async (c) => {
    try {
      const id = c.req.param('id');
      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, id);

      const cwd = await fs.realpath(workspacePath).catch(() => workspacePath);
      const deletedWorkspace = await conversations.whileClosingWorkspace(cwd, async () => {
        const feature = await loadWorkspaceManifest(workspacePath);
        await conversations.endWorkspace(cwd);
        await deleteWorkspace(workspacePath);
        await conversations.endWorkspace(cwd, true);
        for (const times of cliTimes) times.forget(cwd);
        return {
          workspacePath: feature?.workspacePath || workspacePath,
          branchName: feature?.branchName || id,
          createdAt: feature?.createdAt,
        };
      });
      serverEventBus.emitAppEvent('workspaces', id);
      return c.json({ success: true, deletedWorkspace });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Archive a workspace: return its worktrees, keep its record.
  app.post('/api/workspace/:id/archive', async (c) => {
    try {
      const id = c.req.param('id');
      const body = await c.req.json().catch(() => ({})) as { park?: unknown; dryRun?: unknown; keepBranches?: unknown; deleteRemoteBranches?: unknown; fetch?: unknown };
      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, id);
      if (!(await loadFeatureConfig(workspacePath))) return c.json({ error: `Workspace "${id}" not found.` }, 404);
      const cwd = await fs.realpath(workspacePath).catch(() => workspacePath);
      const run = () => archiveWorkspace(workspacePath, {
        beforeArchive: () => conversations.endWorkspace(cwd),
        park: body.park === true,
        dryRun: body.dryRun === true,
        keepBranches: body.keepBranches === true,
        deleteRemoteBranches: body.deleteRemoteBranches === true,
        // A preview may skip fetching when the caller fetched moments ago; archive itself always fetches.
        fetch: body.dryRun === true && body.fetch === false ? false : undefined,
      });
      // A preview changes nothing, so it neither ends the conversation nor holds it while the repositories are checked.
      const report = body.dryRun === true ? await run() : await conversations.whileClosingWorkspace(cwd, run);
      if (!report.dryRun && !report.alreadyArchived && !report.ready) return c.json({ ...report, error: report.blockers.join(' ') }, 409);
      if (report.errors.length > 0) return c.json({ ...report, error: report.errors.join(' ') }, 500);
      if (!report.dryRun) serverEventBus.emitAppEvent('workspaces', id);
      return c.json(report);
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Restore an archived workspace as active (repositories stay references).
  app.post('/api/workspace/:id/unarchive', async (c) => {
    try {
      const id = c.req.param('id');
      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, id);
      if (!(await loadFeatureConfig(workspacePath))) return c.json({ error: `Workspace "${id}" not found.` }, 404);
      const restored = await unarchiveWorkspace(workspacePath);
      serverEventBus.emitAppEvent('workspaces', id);
      return c.json(restored);
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Add repo to workspace
  app.post('/api/workspace/:id/repo', async (c) => {
    try {
      const id = c.req.param('id');
      const body = await c.req.json() as { repoPath?: unknown };
      const rawRepoPath = typeof body?.repoPath === 'string' ? body.repoPath : '';
      const repoPath = path.isAbsolute(rawRepoPath) ? rawRepoPath : rawRepoPath.trim();
      if (!repoPath.trim()) {
        return c.json({ error: 'Repository path is required.' }, 400);
      }
      const config = await loadConfig();
      const devDir = config.devDir || path.join(os.homedir(), 'dev');
      assertWithin(devDir, path.resolve(repoPath));
      let canonicalRepoPath: string;
      try {
        canonicalRepoPath = await assertGitRepoRoot(repoPath);
      } catch (repoError) {
        return c.json({ error: toErrorMessage(repoError) }, 400);
      }
      assertWithin(await canonicalizePath(devDir), canonicalRepoPath);
      const workspacePath = resolveWorkspacePath(config.workspacesDir, id);
      // Resolve the exact workspace root at the HTTP boundary so a nonexistent child ID
      // beneath an active workspace cannot walk up and mutate the parent workspace.
      if (!(await loadWorkspaceManifest(workspacePath))) {
        return c.json({ error: `Workspace "${id}" not found.` }, 404);
      }

      await addRepoToWorkspace(workspacePath, canonicalRepoPath, { exactRoot: true });
      return c.json({ success: true });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Isolate repo in in-place workspace
  app.post('/api/workspace/:id/isolate', async (c) => {
    try {
      const id = c.req.param('id');
      const body = await c.req.json().catch(() => ({})) as {
        repo?: unknown;
        branchName?: unknown;
        baseBranch?: unknown;
        dryRun?: unknown;
      };
      const repo = typeof body.repo === 'string' ? body.repo.trim() : '';
      if (!repo) {
        return c.json({ error: 'Missing "repo" parameter in request body' }, 400);
      }
      const branchName = typeof body.branchName === 'string' && body.branchName.trim() ? body.branchName.trim() : undefined;
      const baseBranch = typeof body.baseBranch === 'string' && body.baseBranch.trim() ? body.baseBranch.trim() : undefined;

      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, id);
      // A preview shows path, branch, base and conflicts before anything is created.
      if (body.dryRun === true) {
        return c.json(await planRepoIsolation(workspacePath, repo, { branchName, baseBranch }));
      }
      const result = await isolateWorkspaceRepo(workspacePath, repo, {
        branchName,
        baseBranch,
      });
      return c.json({ success: true, ...result });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Suggest workflow strategy based on feature description & selected repos
  app.post('/api/workspace/suggest-workflow', async (c) => {
    try {
      const { description, repos } = await c.req.json() as {
        description: string;
        repos: RepoInfo[];
      };

      const suggestion = await suggestWorkflow(description, repos);

      return c.json({
        success: true,
        ...suggestion
      });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Check workspace migration status (legacy NexusFlow files detected)
  app.get('/api/workspace/:id/migration-status', async (c) => {
    try {
      const id = c.req.param('id');
      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, id);
      const { isLegacyWorkspace } = await import('../workspaces/migrate.js');
      const isLegacy = await isLegacyWorkspace(workspacePath);
      return c.json({ isLegacy });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Migrate legacy workspace to native ContextSpace
  app.post('/api/workspace/:id/migrate', async (c) => {
    try {
      const id = c.req.param('id');
      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, id);
      const { migrateWorkspace } = await import('../workspaces/migrate.js');
      const report = await migrateWorkspace(workspacePath, { dryRun: false, refresh: true });
      return c.json(report);
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Refresh a workspace's context files on demand (cache-aware)
  app.post('/api/workspace/:id/refresh', async (c) => {
    try {
      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, c.req.param('id'));
      const body = await c.req.json<Record<string, unknown>>().catch((): Record<string, unknown> => ({}));
      const report = await refreshWorkspace(workspacePath, { force: Boolean(body.force), check: Boolean(body.check) });
      return c.json({ report });
    } catch (error) {
      return errorResponse(c, error);
    }
  });
}
