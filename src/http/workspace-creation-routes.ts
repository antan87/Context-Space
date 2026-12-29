/**
 * @module http/workspace-creation-routes
 * Creating a workspace, and following how far that is.
 */

import type { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import * as path from 'node:path';
import * as os from 'node:os';
import { createHash } from 'node:crypto';

import { loadConfig } from '../core/workspace/config.js';
import { serverEventBus } from '../core/app/event-bus.js';
import { toErrorMessage } from '../utils/errors.js';
import { isValidProjectName } from '../core/workspace/new-repo.js';
import { slugifyProjectName } from '../core/workspace/projects.js';
import {
  assertGitRepoRoot,
  canonicalizePath,
  detectDefaultBranch,
  isValidBranchName,
  pathIdentityKey,
  validateWorkspaceId,
} from '../utils/git.js';
import { defaultWorkspaceHarnesses, HARNESS_IDS } from '../harnesses/registry.js';
import { assertSafeWorkspaceTarget, createWorkspace } from '../workspaces/create.js';
import { analyzeAllRepos } from '../analyzers/index.js';
import { generateContextFiles } from '../generators/index.js';
import { matchDomainPacks } from '../core/workspace/domain-packs.js';
import { saveWorkspaceSkillsConfig } from '../resources/skills-catalog.js';
import type { CreationStep } from '../shared/setup.js';
import type { Feature, RepoSelection, WorkspaceContext, NexusFlowConfig, SessionAssistant, ResumptionConfig } from '../types.js';
import { assertWithin, errorResponse, resolveWorkspacePath } from './request.js';

export interface WorkspaceCreationPayload {
  mode?: 'worktree' | 'in-place';
  projectId?: string;
  /** Human-readable workspace name; required for in-place mode. */
  name?: string;
  branchName?: string;
  description?: string;
  /** Optional list of repos; omit or pass [] for a repo-less workspace. */
  repos?: RepoSelection[];
  assistants?: SessionAssistant[];
  enabledSkills?: string[];
  enabledAgents?: string[];
  enabledCategories?: string[];
  /** Skills left out of a chosen category. */
  disabledSkills?: string[];
  flowType?: 'quick' | 'feature' | 'epic';
  workType?: Feature['workType'];
  domainPacks?: string[];
  organizationId?: string;
  teamworkInstructions?: string;
  autoUpdateBase?: boolean;
  resumption?: ResumptionConfig;
}

export interface CreationJobProgressData {
  id: string;
  status: 'running' | 'completed' | 'failed';
  progress: number;
  error?: string;
  steps: CreationStep[];
  workspacePath?: string;
  feature?: Feature;
  [key: string]: unknown;
}

export interface CreationJobEvent {
  type: string;
  data: CreationJobProgressData;
}

interface CreationJob {
  id: string;
  status: 'running' | 'completed' | 'failed';
  progress: number;
  error?: string;
  steps: CreationStep[];
  workspacePath?: string;
  feature?: Feature;
  requestFingerprint?: string;
  listeners: Set<(event: CreationJobEvent) => void>;
  cleanupTimer?: ReturnType<typeof setTimeout>;
}

const creationJobs = new Map<string, CreationJob>();

// Keep a finished job around briefly so a late SSE reconnect can still read its
// final state, then drop it so the map doesn't grow unbounded.
const FINISHED_JOB_TTL_MS = 5 * 60 * 1000;

function scheduleJobCleanup(jobId: string) {
  const job = creationJobs.get(jobId);
  if (!job || job.cleanupTimer) return;
  job.cleanupTimer = setTimeout(() => {
    if (creationJobs.get(jobId) === job) creationJobs.delete(jobId);
  }, FINISHED_JOB_TTL_MS);
  job.cleanupTimer.unref?.();
}

function updateJobStep(
  jobId: string,
  stepId: string,
  status: 'running' | 'completed' | 'failed',
  message: string,
  extraData?: Record<string, unknown>
) {
  const job = creationJobs.get(jobId);
  if (!job) return;

  const step = job.steps.find((s) => s.id === stepId);
  if (step) {
    step.status = status;
    step.message = message;
  }

  const isLastStep = job.steps[job.steps.length - 1]?.id === stepId;
  if (isLastStep && status === 'completed') {
    job.status = 'completed';
    job.progress = 100;
    serverEventBus.emitAppEvent('workspaces', job.feature?.branchName);
  } else if (status === 'failed') {
    job.status = 'failed';
    job.error = message;
  } else {
    const completedCount = job.steps.filter((s) => s.status === 'completed').length;
    const runningCount = job.steps.filter((s) => s.status === 'running').length;
    job.progress = Math.round(((completedCount + runningCount * 0.5) / job.steps.length) * 100);
  }

  const eventPayload = {
    type: 'progress',
    data: {
      id: job.id,
      status: job.status,
      progress: job.progress,
      error: job.error,
      steps: job.steps,
      workspacePath: job.workspacePath,
      feature: job.feature,
      ...extraData,
    },
  };

  for (const listener of job.listeners) {
    listener(eventPayload);
  }

  if (job.status === 'completed' || job.status === 'failed') {
    scheduleJobCleanup(jobId);
  }
}

async function runCreationJob(jobId: string, body: WorkspaceCreationPayload, config: NexusFlowConfig) {
  try {
    const inPlace = body.mode === 'in-place';
    // Workspace id doubles as the directory name: the branch for worktree
    // mode, the (slugified) workspace name for in-place mode.
    const workspaceId = inPlace ? jobId : body.branchName!;
    const workspacePath = resolveWorkspacePath(config.workspacesDir, workspaceId);
    const job = creationJobs.get(jobId);
    if (job) {
      job.workspacePath = workspacePath;
    }

    const bodyRepos = Array.isArray(body.repos) ? body.repos : [];
    const bodyAssistants = Array.isArray(body.assistants)
      ? body.assistants
      : (defaultWorkspaceHarnesses() as SessionAssistant[]);
    // Record which repos ride an existing branch instead of the feature branch.
    const repoBranches: Record<string, string> = {};
    for (const r of bodyRepos) {
      if (r.existingBranch) {
        repoBranches[r.name] = r.existingBranch;
      }
    }

    const feature: Feature = {
      id: workspaceId,
      mode: inPlace ? 'in-place' : 'worktree',
      flowType: body.flowType,
      workType: body.workType,
      projectId: body.projectId,
      name: body.name?.trim() || undefined,
      // In-place features never create a branch; keeping branchName populated
      // (= id) avoids breaking every consumer of the non-optional field.
      branchName: inPlace ? workspaceId : body.branchName!,
      description: body.description ?? '',
      repos: inPlace
        ? bodyRepos.map((r) => r.path)
        : bodyRepos.map((r) => path.join(workspacePath, r.name)),
      originalRepos: bodyRepos.map((r) => r.path),
      repoBranches: !inPlace && Object.keys(repoBranches).length > 0 ? repoBranches : undefined,
      assistants: bodyAssistants,
      workspacePath,
      createdAt: new Date().toISOString(),
      resumption: body.resumption,
      teamworkInstructions: body.teamworkInstructions,
      organizationId: body.organizationId,
      domainPacks: Array.isArray(body.domainPacks) && body.domainPacks.length > 0
        ? body.domainPacks
        : matchDomainPacks(body.description || '', bodyRepos.map((r) => r.name)).map((p) => p.id),
    };
    if (job) {
      job.feature = feature;
    }

    // Step 1: Materialize the workspace (worktrees, or just the lightweight
    // dir). One stable step id for both modes — only the wording differs.
    updateJobStep(
      jobId,
      'workspace',
      'running',
      bodyRepos.length === 0
        ? 'Creating workspace...'
        : inPlace
          ? 'Registering workspace...'
          : 'Creating git worktrees...',
    );
    let databaseNote = '';
    await createWorkspace(feature, bodyRepos, (repoName, index, total) => {
      if (total > 1) updateJobStep(jobId, 'workspace', 'running', `${repoName} is ready (${index + 1} of ${total} repositories)`);
    }, {
      workspacesDir: config.workspacesDir,
      autoUpdateBase: body.autoUpdateBase === true,
      onNote: (note) => { databaseNote = ` ${note}`; },
    });

    updateJobStep(
      jobId,
      'workspace',
      'completed',
      `${bodyRepos.length === 0 ? 'Workspace created (no repositories yet).' : inPlace ? 'Workspace registered — working in-place in the source repos.' : 'Git worktrees created successfully.'}${databaseNote}`,
    );

    if (
      Array.isArray(body.enabledSkills)
      || Array.isArray(body.enabledAgents)
      || Array.isArray(body.enabledCategories)
      || Array.isArray(body.disabledSkills)
    ) {
      try {
        await saveWorkspaceSkillsConfig(workspacePath, {
          enabledSkills: Array.isArray(body.enabledSkills) ? body.enabledSkills : [],
          enabledAgents: Array.isArray(body.enabledAgents) ? body.enabledAgents : [],
          enabledCategories: Array.isArray(body.enabledCategories) ? body.enabledCategories : [],
          disabledSkills: Array.isArray(body.disabledSkills) ? body.disabledSkills : [],
        });
      } catch (skillsError) {
        const msg = toErrorMessage(skillsError);
        updateJobStep(
          jobId,
          'context',
          'failed',
          `Workspace was created at ${workspacePath}, but saving skills configuration failed (${msg}). Open the workspace's Skills settings to re-apply your skill selections, then run "ctxspace refresh".`,
        );
        return;
      }
    }

    // Step 2: Analyze repos — against the worktrees, or the source repos in-place.
    updateJobStep(jobId, 'analysis', 'running', 'Analyzing projects and dependencies...');
    const workspaceRepos = inPlace
      ? bodyRepos
      : bodyRepos.map((repo) => ({
          ...repo,
          path: path.join(workspacePath, repo.name),
        }));
    const analysis = await analyzeAllRepos(workspaceRepos);
    updateJobStep(jobId, 'analysis', 'completed', 'Project analysis complete.');

    // Step 3: Generate AI context files
    updateJobStep(jobId, 'context', 'running', 'Generating AI context files...');
    const ctx: WorkspaceContext = {
      feature,
      repos: workspaceRepos,
      analysis,
    };
    await generateContextFiles(ctx, bodyAssistants, workspacePath);
    updateJobStep(jobId, 'context', 'completed', 'AI context files generated.');

    // XML context packing removed.

  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const job = creationJobs.get(jobId);
    if (job) {
      const runningStep = job.steps.find((s) => s.status === 'running');
      const failedStepId = runningStep ? runningStep.id : 'workspace';
      updateJobStep(jobId, failedStepId, 'failed', msg);
    }
  }
}

/** Mounted behind the server's guards. */
export function registerWorkspaceCreationRoutes(app: Hono): void {
  // Create workspace
  app.post('/api/workspace', async (c) => {
    try {
      const rawBody = await c.req.json();
      if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
        return c.json({ error: 'Request body must be a JSON object.' }, 400);
      }
      const body = rawBody as WorkspaceCreationPayload;

      if (body.mode !== undefined && body.mode !== 'worktree' && body.mode !== 'in-place') {
        return c.json({ error: 'mode must be "worktree" or "in-place".' }, 400);
      }
      if (body.description !== undefined && typeof body.description !== 'string') {
        return c.json({ error: '"description" must be a string when provided.' }, 400);
      }
      if (body.name !== undefined && typeof body.name !== 'string') {
        return c.json({ error: '"name" must be a string when provided.' }, 400);
      }
      if (body.workType !== undefined && !['bug', 'feature', 'performance', 'refactor', 'rewrite'].includes(body.workType)) {
        return c.json({ error: 'Choose a valid work type.' }, 400);
      }
      if (body.flowType !== undefined && !['quick', 'feature', 'epic'].includes(body.flowType)) {
        return c.json({ error: 'flowType must be quick, feature, or epic.' }, 400);
      }
      if (body.repos !== undefined && !Array.isArray(body.repos)) {
        return c.json({ error: '"repos" must be an array when provided.' }, 400);
      }
      if (body.assistants !== undefined && !Array.isArray(body.assistants)) {
        return c.json({ error: '"assistants" must be an array when provided.' }, 400);
      }
      const knownAssistants = new Set<string>(HARNESS_IDS);
      const normalizedAssistants: SessionAssistant[] = body.assistants !== undefined
        ? []
        : (defaultWorkspaceHarnesses() as SessionAssistant[]);
      if (Array.isArray(body.assistants)) {
        for (const assistant of body.assistants) {
          if (typeof assistant !== 'string' || !knownAssistants.has(assistant)) {
            return c.json({ error: `Unknown assistant ${JSON.stringify(assistant)}.` }, 400);
          }
          normalizedAssistants.push(assistant as SessionAssistant);
        }
      }

      const inPlace = body.mode === 'in-place';
      if (inPlace && (typeof body.name !== 'string' || !body.name.trim())) {
        return c.json({ error: 'In-place workspaces need a "name"' }, 400);
      }
      if (!inPlace && (typeof body.branchName !== 'string' || !body.branchName.trim())) {
        return c.json({ error: 'Missing "branchName" in request body' }, 400);
      }
      if (!inPlace && !isValidBranchName(body.branchName!)) {
        return c.json({ error: `Invalid branch name "${body.branchName}".` }, 400);
      }

      let jobId: string;
      try {
        // Preserve non-ASCII in-place display names by falling back to a deterministic ASCII id
        // when slugifyProjectName yields empty (while still validating ASCII names like CON via validateWorkspaceId).
        const candidateName = inPlace
          ? (slugifyProjectName(body.name!) || `workspace-${createHash('sha256').update(body.name!.trim()).digest('hex').slice(0, 8)}`)
          : body.branchName!;
        const validated = validateWorkspaceId(
          candidateName,
          inPlace ? 'in-place' : 'worktree',
        );
        jobId = validated.workspaceId;
      } catch (validationError) {
        return c.json({ error: toErrorMessage(validationError) }, 400);
      }

      const config = await loadConfig();
      const devDir = config.devDir || path.join(os.homedir(), 'dev');
      const canonicalDevDir = await canonicalizePath(devDir);
      try {
        await assertSafeWorkspaceTarget(
          config.workspacesDir,
          resolveWorkspacePath(config.workspacesDir, jobId),
        );
      } catch (targetError) {
        return c.json({ error: toErrorMessage(targetError) }, 400);
      }
      const normalizedRepos: RepoSelection[] = [];
      const seenRepoIds = new Set<string>();
      const seenRepoNames = new Set<string>();
      // Validate repo git roots, canonical containment, metadata, and duplicates synchronously.
      for (const r of body.repos ?? []) {
        if (!r || typeof r !== 'object' || Array.isArray(r)) {
          return c.json({ error: 'Each entry in "repos" must be a repository object.' }, 400);
        }
        if (typeof r.path !== 'string' || !r.path.trim()) {
          return c.json({ error: 'Repository path is required.' }, 400);
        }
        assertWithin(devDir, path.resolve(r.path));
        if (r.name !== undefined && (typeof r.name !== 'string' || !isValidProjectName(r.name))) {
          return c.json({ error: `Invalid repository name: ${JSON.stringify(r.name)}` }, 400);
        }
        if (r.existingBranch !== undefined && (typeof r.existingBranch !== 'string' || !isValidBranchName(r.existingBranch))) {
          return c.json({ error: `Invalid existingBranch: ${JSON.stringify(r.existingBranch)}` }, 400);
        }
        if (r.defaultBranch !== undefined && (typeof r.defaultBranch !== 'string' || !isValidBranchName(r.defaultBranch.trim()))) {
          return c.json({ error: `Invalid defaultBranch: ${JSON.stringify(r.defaultBranch)}` }, 400);
        }

        let canonicalRepoPath: string;
        try {
          canonicalRepoPath = await assertGitRepoRoot(r.path);
        } catch (repoError) {
          return c.json({ error: toErrorMessage(repoError) }, 400);
        }
        assertWithin(canonicalDevDir, canonicalRepoPath);

        const canonicalName = path.basename(canonicalRepoPath);
        if (!isValidProjectName(canonicalName)) {
          return c.json({ error: `Invalid repository name: ${JSON.stringify(canonicalName)}` }, 400);
        }
        if (r.name && r.name !== canonicalName) {
          return c.json({ error: `Repository name "${r.name}" does not match folder "${canonicalName}".` }, 400);
        }

        const idKey = pathIdentityKey(canonicalRepoPath);
        if (seenRepoIds.has(idKey)) continue;
        const nameKey = canonicalName.toLowerCase();
        if (seenRepoNames.has(nameKey)) {
          return c.json({ error: `Duplicate repository name "${canonicalName}".` }, 400);
        }
        seenRepoIds.add(idKey);
        seenRepoNames.add(nameKey);

        const defaultBranch = typeof r.defaultBranch === 'string' && r.defaultBranch.trim()
          ? r.defaultBranch.trim()
          : await detectDefaultBranch(canonicalRepoPath);

        normalizedRepos.push({
          ...r,
          name: canonicalName,
          path: canonicalRepoPath,
          defaultBranch,
        });
      }
      const normalizedBody: WorkspaceCreationPayload = {
        ...body,
        branchName: jobId,
        repos: normalizedRepos,
        assistants: normalizedAssistants,
      };

      const requestFingerprint = createHash('sha256')
        .update(JSON.stringify({
          mode: inPlace ? 'in-place' : 'worktree',
          name: body.name ?? '',
          branchName: jobId,
          description: body.description ?? '',
          projectId: body.projectId ?? '',
          workType: body.workType ?? 'feature',
          flowType: body.flowType ?? '',
          autoUpdateBase: body.autoUpdateBase === true,
          resumption: body.resumption ?? null,
          assistants: [...normalizedAssistants].sort(),
          enabledSkills: [...(body.enabledSkills ?? [])].sort(),
          enabledCategories: [...(body.enabledCategories ?? [])].sort(),
          disabledSkills: [...(body.disabledSkills ?? [])].sort(),
          enabledAgents: [...(body.enabledAgents ?? [])].sort(),
          domainPacks: [...(body.domainPacks ?? [])].sort(),
          teamworkInstructions: body.teamworkInstructions ?? '',
          organizationId: body.organizationId ?? '',
          repos: normalizedRepos
            .map((r) => ({
              name: r.name ?? '',
              path: r.path,
              defaultBranch: r.defaultBranch ?? '',
              existingBranch: r.existingBranch ?? '',
            }))
            .sort((a, b) => a.path.localeCompare(b.path) || a.name.localeCompare(b.name) || a.defaultBranch.localeCompare(b.defaultBranch) || a.existingBranch.localeCompare(b.existingBranch)),
        }))
        .digest('hex');

      const existing = creationJobs.get(jobId);
      if (existing?.status === 'running') {
        if (existing.requestFingerprint && existing.requestFingerprint !== requestFingerprint) {
          return c.json(
            { error: `A different workspace named "${jobId}" is already being created. Choose a distinct name.` },
            409,
          );
        }
        return c.json({ success: true, jobId, message: 'Job already running' });
      }

      const steps: CreationStep[] = [
        // Stable id 'workspace' in both modes so progress consumers never need
        // to know the mode; only the display name differs.
        {
          id: 'workspace',
          name: normalizedRepos.length === 0 ? 'Create Workspace' : inPlace ? 'Register Workspace' : 'Create Git Worktrees',
          status: 'pending',
          message: 'Waiting...',
        },
        { id: 'analysis', name: 'Analyze Repositories', status: 'pending', message: 'Waiting...' },
        { id: 'context', name: 'Generate AI Context Files', status: 'pending', message: 'Waiting...' },
      ];
      // XML context packing removed.

      const job: CreationJob = {
        id: jobId,
        status: 'running',
        progress: 0,
        steps,
        requestFingerprint,
        listeners: new Set(),
      };
      if (existing?.cleanupTimer) clearTimeout(existing.cleanupTimer);
      creationJobs.set(jobId, job);

      // Run the job in background
      runCreationJob(jobId, normalizedBody, config);

      return c.json({ success: true, jobId });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Create workspace SSE stream
  app.get('/api/workspace/create-stream/:jobId', async (c) => {
    // Hono decodes route parameters once; decoding again would throw URIError on IDs containing `%`.
    const jobId = c.req.param('jobId');
    const job = creationJobs.get(jobId);
    if (!job) {
      return c.json({ error: 'Job not found' }, 404);
    }

    c.header('Content-Type', 'text/event-stream');
    c.header('Cache-Control', 'no-cache');
    c.header('Connection', 'keep-alive');

    return streamSSE(c, async (stream) => {
      // Send initial state
      await stream.writeSSE({
        event: 'progress',
        data: JSON.stringify({
          id: job.id,
          status: job.status,
          progress: job.progress,
          error: job.error,
          steps: job.steps,
          workspacePath: job.workspacePath,
          feature: job.feature,
        }),
      });

      if (job.status === 'completed' || job.status === 'failed') {
        return;
      }

      // Keep the connection open until the job finishes, driven by job events
      // rather than polling.
      await new Promise<void>((resolve) => {
        const listener = async (event: CreationJobEvent) => {
          try {
            await stream.writeSSE({
              event: event.type,
              data: JSON.stringify(event.data),
            });
          } catch {
            job.listeners.delete(listener);
            resolve();
            return;
          }
          if (event.data.status === 'completed' || event.data.status === 'failed') {
            job.listeners.delete(listener);
            resolve();
          }
        };

        job.listeners.add(listener);

        // Guard against the job finishing between the initial state write and
        // now: the client only saw a 'running' frame, so send the terminal
        // state before closing — silently ending the stream here would leave
        // the client believing the connection dropped mid-run.
        if (job.status === 'completed' || job.status === 'failed') {
          job.listeners.delete(listener);
          stream
            .writeSSE({
              event: 'progress',
              data: JSON.stringify({
                id: job.id,
                status: job.status,
                progress: job.progress,
                error: job.error,
                steps: job.steps,
                workspacePath: job.workspacePath,
                feature: job.feature,
              }),
            })
            .catch(() => {})
            .finally(() => resolve());
        }
      });
    });
  });
}
