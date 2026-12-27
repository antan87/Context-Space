/**
 * @module http/update-routes
 * Newer versions of the app and of the assistants on this computer.
 */

import * as path from 'node:path';
import { rm } from 'node:fs/promises';
import type { Hono } from 'hono';
import { execa } from 'execa';

import { ENGINE_ID, LEGACY_ENGINE_ID } from '../utils/constants.js';
import { checkForUpdates, getToolsStatus } from '../core/app/update-check.js';
import { getCurrentVersion } from '../utils/version.js';
import { installDesktop, launchPreparedWindowsInstaller } from '../core/app/desktop-install.js';
import { errorResponse } from './request.js';

export interface UpdateBusyAgent {
  cwd: string;
  roomId: string;
  agent: string;
  alias: string;
  status: string;
}

export interface UpdateRouteOptions {
  busyAgents?: (agent?: string) => readonly UpdateBusyAgent[];
  subscribeActivity?: (listener: () => void) => () => void;
  installDesktopImpl?: typeof installDesktop;
  launchWindowsInstallerImpl?: typeof launchPreparedWindowsInstaller;
  execaImpl?: typeof execa;
}

export interface PendingToolUpdate {
  toolId: string;
  status: 'downloading' | 'waiting-for-idle' | 'installing' | 'completed' | 'failed';
  message: string;
  output?: string;
  error?: string;
  prefetched?: boolean;
  assetName?: string;
  updatedAt: number;
}

interface TrackedToolJob extends PendingToolUpdate {
  installerPath?: string;
  unsubscribe?: () => void;
  launching?: boolean;
}

const FINISHED_JOB_TTL_MS = 5 * 60_000;
const CLI_TOOLS = [
  { id: 'antigravity', cmd: 'agy', args: ['update'] },
  { id: 'claude', cmd: 'npm', args: ['install', '-g', '@anthropic-ai/claude-code'], prefetchArgs: ['cache', 'add', '@anthropic-ai/claude-code'] },
] as const;

function publicJob(job: TrackedToolJob): PendingToolUpdate {
  return {
    toolId: job.toolId,
    status: job.status,
    message: job.message,
    ...(job.output !== undefined ? { output: job.output } : {}),
    ...(job.error !== undefined ? { error: job.error } : {}),
    ...(job.prefetched !== undefined ? { prefetched: job.prefetched } : {}),
    ...(job.assetName !== undefined ? { assetName: job.assetName } : {}),
    updatedAt: job.updatedAt,
  };
}

/** Mounted behind the server's guards. */
export function registerUpdateRoutes(app: Hono, options: UpdateRouteOptions = {}): void {
  const busyAgents = options.busyAgents ?? (() => []);
  const subscribeActivity = options.subscribeActivity ?? (() => () => {});
  const jobs = new Map<string, TrackedToolJob>();

  const pruneFinishedJobs = () => {
    const cutoff = Date.now() - FINISHED_JOB_TTL_MS;
    for (const [toolId, job] of jobs) {
      if ((job.status === 'completed' || job.status === 'failed') && job.updatedAt < cutoff) {
        jobs.delete(toolId);
      }
    }
  };

  const canonicalToolId = (toolId: string): string =>
    toolId === ENGINE_ID || toolId === LEGACY_ENGINE_ID ? ENGINE_ID : toolId;

  const isInProgress = (job: TrackedToolJob | undefined): boolean =>
    job !== undefined && (job.status === 'downloading' || job.status === 'waiting-for-idle' || job.status === 'installing');

  const scheduleDeferred = (
    toolId: string,
    agentFilter: string | undefined,
    initial: Omit<TrackedToolJob, 'toolId' | 'status' | 'updatedAt' | 'unsubscribe' | 'launching'>,
    runInstall: () => Promise<{ output: string }>,
  ): TrackedToolJob => {
    const job: TrackedToolJob = {
      ...initial,
      toolId,
      status: 'waiting-for-idle',
      updatedAt: Date.now(),
    };
    const checkReady = () => {
      if (job.status !== 'waiting-for-idle' || job.launching) return;
      if (busyAgents(agentFilter).length > 0) return;
      job.launching = true;
      job.unsubscribe?.();
      job.unsubscribe = undefined;
      job.status = 'installing';
      job.message = `Installing ${toolId} update…`;
      job.updatedAt = Date.now();
      void runInstall().then(
        ({ output }) => {
          if (jobs.get(toolId) !== job) return;
          job.status = 'completed';
          job.output = output;
          job.message = `${toolId} updated successfully.`;
          job.installerPath = undefined;
          job.updatedAt = Date.now();
        },
        (error: unknown) => {
          if (jobs.get(toolId) !== job) return;
          const detail = error instanceof Error ? error.message : String(error);
          job.status = 'failed';
          job.error = detail;
          job.message = `Update failed: ${detail}`;
          job.installerPath = undefined;
          job.updatedAt = Date.now();
        },
      );
    };
    job.unsubscribe = subscribeActivity(checkReady);
    jobs.set(toolId, job);
    checkReady();
    return job;
  };

  // Check for NexusFlow updates
  app.get('/api/update-status', async (c) => {
    try {
      const status = await checkForUpdates(false);
      if (!status) {
        const currentVersion = getCurrentVersion();
        return c.json({ currentVersion, latestVersion: currentVersion, updateAvailable: false });
      }
      return c.json(status);
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Check tools updates status
  app.get('/api/updates/tools', async (c) => {
    try {
      const force = c.req.query('force') === 'true';
      const status = await getToolsStatus(force);
      return c.json(status);
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Report active chat work across all workspaces without exposing full filesystem paths
  app.get('/api/updates/active-work', (c) => {
    const active = busyAgents();
    const workspaces = [...new Set(active.map((item) => path.basename(item.cwd)))];
    return c.json({
      busy: active.length > 0,
      count: active.length,
      workspaces,
      agents: active.map((item) => ({
        agent: item.agent,
        alias: item.alias,
        workspace: path.basename(item.cwd),
        status: item.status,
      })),
    });
  });

  // Report deferred/in-progress tool updates
  app.get('/api/updates/pending', (c) => {
    pruneFinishedJobs();
    return c.json([...jobs.values()].map(publicJob));
  });

  // Cancel a deferred update waiting for active agents to finish
  app.post('/api/updates/pending/:toolId/cancel', async (c) => {
    const jobKey = canonicalToolId(c.req.param('toolId'));
    const job = jobs.get(jobKey);
    if (!job || job.status !== 'waiting-for-idle') {
      return c.json({ error: 'No waiting update found for this tool.' }, 404);
    }
    job.unsubscribe?.();
    job.unsubscribe = undefined;
    jobs.delete(jobKey);
    if (job.installerPath) {
      await rm(path.dirname(job.installerPath), { recursive: true, force: true }).catch(() => {});
    }
    return c.json({ success: true, toolId: jobKey });
  });

  // Install updates for a specific tool
  app.post('/api/updates/install', async (c) => {
    try {
      const { toolId } = await c.req.json() as { toolId: string };
      const jobKey = canonicalToolId(toolId);
      pruneFinishedJobs();
      if (isInProgress(jobs.get(jobKey))) {
        return c.json({ error: `An update for ${jobKey} is already in progress.` }, 409);
      }

      // ContextSpace itself is installed from its release; its npm package stopped at 2.39 and is deprecated.
      if (jobKey === ENGINE_ID) {
        const runInstallDesktop = options.installDesktopImpl ?? installDesktop;
        const runLaunchWindows = options.launchWindowsInstallerImpl ?? launchPreparedWindowsInstaller;
        const downloadJob: TrackedToolJob = {
          toolId: jobKey,
          status: 'downloading',
          message: 'Downloading desktop update…',
          updatedAt: Date.now(),
        };
        jobs.set(jobKey, downloadJob);
        try {
          const installed = await runInstallDesktop({
            shouldDeferWindowsLaunch: () => busyAgents().length > 0,
          });
          const output = `Installed ${installed.assetName}${installed.installedPath ? ` at ${installed.installedPath}` : ''}`;
          if (installed.deferred && installed.platform === 'win32') {
            const job = scheduleDeferred(
              jobKey,
              undefined,
              {
                message: `Downloaded ${installed.assetName}. Waiting for active agents to finish before launching the installer.`,
                output,
                assetName: installed.assetName,
                installerPath: installed.installedPath,
              },
              async () => {
                await runLaunchWindows(installed.installedPath);
                return { output: `Launched ${installed.assetName} installer.` };
              },
            );
            if (job.status === 'waiting-for-idle') {
              return c.json({
                success: true,
                deferred: true,
                status: job.status,
                toolId: jobKey,
                message: job.message,
                output,
              }, 202);
            }
            return c.json({ success: true, output });
          }
          return c.json({ success: true, output });
        } finally {
          if (jobs.get(jobKey) === downloadJob) jobs.delete(jobKey);
        }
      }

      const target = CLI_TOOLS.find((t) => t.id === jobKey);
      if (!target) {
        return c.json({ error: 'Tool not found' }, 404);
      }

      const runExeca = options.execaImpl ?? execa;
      const execOptions = {
        reject: false as const,
        shell: process.platform === 'win32',
      };

      const runCliInstall = async () => {
        const result = await runExeca(target.cmd, [...target.args], execOptions);
        if (result.exitCode === 0) return result;
        throw new Error(String(result.stderr || result.stdout || `exit code ${result.exitCode}`));
      };

      const runImmediateCliInstall = async () => {
        const installJob: TrackedToolJob = {
          toolId: jobKey,
          status: 'installing',
          message: `Installing ${jobKey} update…`,
          updatedAt: Date.now(),
        };
        jobs.set(jobKey, installJob);
        try {
          const result = await runExeca(target.cmd, [...target.args], execOptions);
          if (result.exitCode === 0) {
            return c.json({ success: true, output: result.stdout });
          }
          return c.json({ error: `Update failed: ${result.stderr || result.stdout}` }, 500);
        } finally {
          if (jobs.get(jobKey) === installJob) jobs.delete(jobKey);
        }
      };

      if (busyAgents(target.id).length > 0) {
        let prefetched: boolean | undefined;
        if ('prefetchArgs' in target) {
          const prefetchJob: TrackedToolJob = {
            toolId: jobKey,
            status: 'downloading',
            message: `Downloading ${jobKey} update without interrupting active ${jobKey} work…`,
            updatedAt: Date.now(),
          };
          jobs.set(jobKey, prefetchJob);
          try {
            const prefetchResult = await runExeca(target.cmd, [...target.prefetchArgs], execOptions);
            prefetched = prefetchResult.exitCode === 0;
          } finally {
            if (jobs.get(jobKey) === prefetchJob) jobs.delete(jobKey);
          }

          if (busyAgents(target.id).length === 0) {
            return await runImmediateCliInstall();
          }
        }

        const message = prefetched
          ? `Downloaded ${jobKey} update. Waiting for active ${jobKey} work to finish before installing.`
          : `Waiting for active ${jobKey} work to finish before running ${target.cmd} ${target.args.join(' ')}.`;
        const job = scheduleDeferred(
          jobKey,
          target.id,
          { message, ...(prefetched !== undefined ? { prefetched } : {}) },
          async () => {
            const result = await runCliInstall();
            return { output: String(result.stdout ?? '') };
          },
        );
        return c.json({
          success: true,
          deferred: true,
          status: job.status,
          toolId: jobKey,
          ...(prefetched !== undefined ? { prefetched } : {}),
          message: job.message,
        }, 202);
      }

      return await runImmediateCliInstall();
    } catch (error) {
      return errorResponse(c, error);
    }
  });
}
