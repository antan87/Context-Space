/**
 * @module http/lifecycle-routes
 * How far the work in a workspace is: its steps, its checks, and the questions that were answered.
 */

import type { Hono } from 'hono';

import { loadConfig } from '../core/workspace/config.js';
import { serverEventBus } from '../core/app/event-bus.js';
import { loadWorkspaceState } from '../core/workspace/workspace-state.js';
import { acknowledgeInputRequests } from '../core/questions/attention.js';
import { answerChatQuestionsInPlan } from '../core/plan/plan-questions.js';
import { getWorkspaceRepoPaths } from '../utils/multi-git.js';
import { errorResponse, resolveWorkspacePath } from './request.js';

/** Mounted behind the server's guards. */
export function registerLifecycleRoutes(app: Hono): void {
  // Get active workspace lifecycle and sister branch fleet
  app.get('/api/workspace/:id/lifecycle', async (c) => {
    try {
      const id = c.req.param('id');
      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, id);
      const { loadWorkspaceLifecycle, renderLifecyclePlan } = await import('../core/plan/lifecycle.js');
      // ?fleet=1 adds the other branches of this work. They cost several git processes per repository, and only the
      // Plan tab's checks show them, so the page that reads the steps on every switch leaves them out.
      const lifecycle = await loadWorkspaceLifecycle(workspacePath, { includeFleet: c.req.query('fleet') === '1' });
      const state = await loadWorkspaceState(workspacePath);
      const report = state?.lastVerification ?? null;
      // A rerun may target one repo. The most recent workspace report then contains only that repo.
      const perRepo = new Map((report?.repos ?? []).map(proof => [proof.repoName, proof]));
      for (const repo of Object.values(state?.repos ?? {})) {
        if (repo?.lastVerification) perRepo.set(repo.repoName, repo.lastVerification);
      }
      const { describeRepoVerification } = await import('../core/board/progress-facts.js');
      const repos = perRepo.size ? await getWorkspaceRepoPaths(workspacePath).catch(() => []) : [];
      const repoPaths = new Map(repos.map(repo => [repo.name, repo.path]));
      const repoVerifications = await Promise.all([...perRepo.values()].map(async proof => {
        const { repoName, status, command, exitCode, dirtyFiles, deletedFiles, verifiedAt } = proof;
        const freshness = await describeRepoVerification(proof, repoPaths.get(repoName));
        return { repoName, status, command, exitCode, dirtyFiles, deletedFiles, verifiedAt, ...freshness };
      }));
      return c.json({ lifecycle, report, repoVerifications, plan: renderLifecyclePlan(lifecycle) });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Transition or advance a lifecycle step
  app.post('/api/workspace/:id/lifecycle/step', async (c) => {
    try {
      const id = c.req.param('id');
      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, id);
      const body = (await c.req.json().catch(() => ({}))) as {
        stepId?: string;
        action?: 'start' | 'verify' | 'complete';
      };
      if (!body.stepId || !body.action) {
        return c.json({ error: 'stepId and action (start|verify|complete) are required.' }, 400);
      }
      const { advanceLifecycleStep } = await import('../core/plan/lifecycle.js');
      const lifecycle = await advanceLifecycleStep(workspacePath, body.stepId, body.action, { by: 'user' });
      serverEventBus.emitAppEventCoalesced('plan', id, 75);
      return c.json({ lifecycle });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Whether the notes a person wrote in this workspace would survive losing this computer.
  // Read-only on purpose. There is deliberately no route that adds a remote or pushes: this server
  // has no login, so such a route would let any local program send the workspace's notes to a
  // repository of its choosing. Setting a remote and pushing stay with `ctxspace remote add|push`.
  app.get('/api/workspace/:id/backup', async (c) => {
    try {
      const id = c.req.param('id');
      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, id);
      const { describeWorkspaceBackup } = await import('../core/health/workspace-backup.js');
      return c.json({ backup: await describeWorkspaceBackup(workspacePath) });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Checkable progress facts: milestones (with reopened work), open questions,
  // changed files and the last verification. Cheap enough to poll: no remote queries.
  app.get('/api/workspace/:id/progress-facts', async (c) => {
    try {
      const id = c.req.param('id');
      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, id);
      const { getProgressFacts } = await import('../core/board/progress-facts.js');
      return c.json({ facts: await getProgressFacts(workspacePath) });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Send a finished milestone back for rework. This route is the user's own
  // action, so the reopen is recorded as theirs.
  app.post('/api/workspace/:id/lifecycle/reopen', async (c) => {
    try {
      const id = c.req.param('id');
      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, id);
      const body = (await c.req.json().catch(() => ({}))) as { stepId?: unknown; reason?: unknown };
      if (typeof body.stepId !== 'string' || !body.stepId || typeof body.reason !== 'string') {
        return c.json({ error: 'stepId and reason are required.' }, 400);
      }
      const { reopenLifecycleStep, LifecycleStepError } = await import('../core/plan/lifecycle.js');
      try {
        const lifecycle = await reopenLifecycleStep(workspacePath, body.stepId, { reason: body.reason, by: 'user' });
        serverEventBus.emitAppEventCoalesced('plan', id, 75);
        return c.json({ lifecycle });
      } catch (error) {
        if (error instanceof LifecycleStepError) {
          return c.json({ error: error.message, code: error.code }, error.code === 'not_found' ? 404 : 409);
        }
        // A rejected reason (empty or too long) is the caller's mistake, not a server fault.
        if (error instanceof Error && error.name === 'ZodError') {
          const issues = (error as Error & { issues?: Array<{ message?: string }> }).issues;
          return c.json({ error: issues?.[0]?.message ?? 'The reason is not valid.' }, 400);
        }
        throw error;
      }
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Mark every question the AI has asked so far as answered. Replies typed into
  // the chat terminal never reach the ledger, so the app records this explicitly. The same
  // questions in the plan are answered too; a plan that cannot be changed keeps the answer.
  app.post('/api/workspace/:id/input-requests/acknowledge', async (c) => {
    try {
      const id = c.req.param('id');
      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, id);
      const { acknowledged, timestamp, requests } = await acknowledgeInputRequests(workspacePath);
      const planAnswered = await answerChatQuestionsInPlan(workspacePath, requests.map((request) => request.message)).catch(() => []);
      serverEventBus.notifyWorkspace(workspacePath, 'answered', id);
      return c.json({ acknowledged, timestamp, planAnswered });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Run mechanical verification gate for workspace
  app.post('/api/workspace/:id/verify', async (c) => {
    try {
      const id = c.req.param('id');
      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, id);
      const body = (await c.req.json().catch(() => ({}))) as {
        repoName?: string;
        filter?: string;
        command?: string;
        allowDirty?: boolean;
      };
      const { verifyWorkspace } = await import('../core/workspace/verify.js');
      const report = await verifyWorkspace(workspacePath, {
        repoName: body.repoName,
        filter: body.filter,
        command: body.command,
        allowDirty: body.allowDirty,
      });
      return c.json({ report });
    } catch (error) {
      return errorResponse(c, error);
    }
  });
}
