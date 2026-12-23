/**
 * @module http/repo-routes
 * The repositories in the development folder, and the projects: named groups of them that a workspace starts from.
 */

import type { Hono } from 'hono';

import { loadConfig } from '../core/workspace/config.js';
import { scanForRepos } from '../core/workspace/scanner.js';
import { createNewRepo } from '../core/workspace/new-repo.js';
import { loadProjects, createProject, updateProject, removeProject } from '../core/workspace/projects.js';
import { listBranches } from '../utils/git.js';
import { checkRepoFreshness, checkReposFreshness, fastForwardRepos } from '../utils/repo-freshness.js';
import { assertWithin, errorResponse } from './request.js';

/** Mounted behind the server's guards. */
export function registerRepoRoutes(app: Hono): void {
  // Scan development directory for repositories
  app.get('/api/repos', async (c) => {
    try {
      const config = await loadConfig();
      const repos = await scanForRepos(config.devDir, config.scanDepth);
      return c.json(repos);
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // List local and origin branches of a repository (for existing-branch selection)
  app.get('/api/repos/branches', async (c) => {
    try {
      const repoPath = c.req.query('path');
      if (!repoPath) {
        return c.json({ error: 'Missing "path" query parameter' }, 400);
      }
      const config = await loadConfig();
      // Only repos under devDir are offered by the scanner; refuse anything else.
      const resolved = assertWithin(config.devDir, repoPath);
      const branches = await listBranches(resolved);
      return c.json(branches);
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Base repository freshness inspection
  app.get('/api/repos/freshness', async (c) => {
    try {
      const repoPath = c.req.query('path');
      if (!repoPath) {
        return c.json({ error: 'Missing "path" query parameter' }, 400);
      }
      const branch = c.req.query('branch') || undefined;
      const fetchParam = c.req.query('fetch');
      const config = await loadConfig();
      const resolved = assertWithin(config.devDir, repoPath);
      const freshness = await checkRepoFreshness(resolved, branch, {
        fetch: fetchParam !== 'false' && fetchParam !== '0',
      });
      return c.json(freshness);
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.post('/api/repos/freshness', async (c) => {
    try {
      const body = await c.req.json() as {
        repos?: Array<{ path: string; branch?: string }>;
        fetch?: boolean;
      };
      if (!body.repos || !Array.isArray(body.repos)) {
        return c.json({ error: 'Missing "repos" array in request body' }, 400);
      }
      const config = await loadConfig();
      const validatedRepos = body.repos.map((r) => ({
        path: assertWithin(config.devDir, r.path),
        branch: r.branch,
      }));
      const results = await checkReposFreshness(validatedRepos, {
        fetch: body.fetch !== false,
      });
      return c.json(results);
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Fast-forward base repository branch to remote tracking branch
  app.post('/api/repos/pull', async (c) => {
    try {
      const body = await c.req.json() as {
        path?: string;
        branch?: string;
        repos?: Array<{ path: string; branch?: string }>;
      };
      const config = await loadConfig();
      let reposToUpdate: Array<{ path: string; branch?: string }> = [];
      if (body.repos && Array.isArray(body.repos)) {
        reposToUpdate = body.repos.map((r) => ({
          path: assertWithin(config.devDir, r.path),
          branch: r.branch,
        }));
      } else if (body.path) {
        reposToUpdate = [
          {
            path: assertWithin(config.devDir, body.path),
            branch: body.branch,
          },
        ];
      } else {
        return c.json({ error: 'Missing "path" or "repos" in request body' }, 400);
      }

      const results = await fastForwardRepos(reposToUpdate);
      const allSuccessful = results.every((r) => r.success);
      return c.json({
        success: allSuccessful,
        results,
      });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Scaffold a brand-new local git repository in devDir
  app.post('/api/repos/new', async (c) => {
    try {
      const body = await c.req.json() as { name?: string };
      if (!body.name || typeof body.name !== 'string') {
        return c.json({ error: 'Missing "name" in request body' }, 400);
      }
      const config = await loadConfig();
      const repo = await createNewRepo(config.devDir, body.name);
      return c.json({ success: true, repo });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Project registry — named groups of source repos that features start from.
  app.get('/api/projects', async (c) => {
    try {
      return c.json(await loadProjects({ quiet: true }));
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.post('/api/projects', async (c) => {
    try {
      const body = await c.req.json() as { name?: string; repos?: string[]; description?: string };
      if (!body.name || typeof body.name !== 'string') {
        return c.json({ error: 'Missing "name" in request body' }, 400);
      }
      if (!Array.isArray(body.repos) || body.repos.length === 0) {
        return c.json({ error: 'Missing "repos" in request body' }, 400);
      }
      const config = await loadConfig();
      // Only repos under devDir are offered by the scanner; refuse anything else.
      const repos = body.repos.map((r) => assertWithin(config.devDir, r));
      const project = await createProject(body.name, repos, body.description);
      return c.json(project, 201);
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.put('/api/projects/:id', async (c) => {
    try {
      const body = await c.req.json() as { name?: string; repos?: string[]; description?: string };
      let repoPaths: string[] | undefined;
      if (body.repos !== undefined) {
        if (!Array.isArray(body.repos) || body.repos.length === 0) {
          return c.json({ error: '"repos" must be a non-empty array' }, 400);
        }
        const config = await loadConfig();
        repoPaths = body.repos.map((r) => assertWithin(config.devDir, r));
      }
      const project = await updateProject(c.req.param('id'), {
        name: body.name,
        description: body.description,
        repoPaths,
      });
      return c.json(project);
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('No project')) {
        return c.json({ error: error.message }, 404);
      }
      return errorResponse(c, error);
    }
  });

  // Registry-only delete — never touches repos or workspaces on disk.
  app.delete('/api/projects/:id', async (c) => {
    try {
      const removed = await removeProject(c.req.param('id'));
      if (!removed) {
        return c.json({ error: `No project with id "${c.req.param('id')}"` }, 404);
      }
      return c.json({ success: true });
    } catch (error) {
      return errorResponse(c, error);
    }
  });
}
