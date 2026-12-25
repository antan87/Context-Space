/**
 * @module http/workspace-list-routes
 * The list of workspaces, and the state of each at a glance.
 */

import type { Hono } from 'hono';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';

import { loadConfig } from '../core/workspace/config.js';
import { resolveFeatureRepoPath } from '../utils/feature.js';
import { listWorkspaces } from '../core/workspace/workspace.js';
import { loadWorkspaceState } from '../core/workspace/workspace-state.js';
import { findActiveAssistants } from '../core/sessions/session-finder.js';
import { getRepoStatus } from '../utils/multi-git.js';
import { createConcurrencyLimiter, mapWithConcurrency } from '../utils/concurrency.js';
import { loadRunningState, readPm2List, type Pm2Process } from '../orchestration/index.js';
import type { Feature, SyncStatus, RepoSyncState, WorkspaceStatus } from '../types.js';
import { errorResponse } from './request.js';

/** Maximum workspaces inspected concurrently per `/api/workspaces/status` call. */
export const STATUS_WORKSPACE_CONCURRENCY = 24;

/** Maximum distinct repositories running `git status` concurrently per scan. */
export const STATUS_REPO_CONCURRENCY = 24;

// Severity ranking for picking the worst per-repo sync outcome in a workspace.
const SYNC_SEVERITY: Record<SyncStatus, number> = {
  conflict: 4,
  'stash-conflict': 3,
  error: 2,
  rebased: 1,
  'up-to-date': 0,
};

/** Returns the most severe recorded sync status across a workspace's repos. */
function worstSyncStatus(states: RepoSyncState[]): SyncStatus | 'unknown' {
  let worst: SyncStatus | 'unknown' = 'unknown';
  let worstSeverity = -1;
  for (const s of states) {
    if (!s.lastSyncStatus) continue;
    const severity = SYNC_SEVERITY[s.lastSyncStatus];
    if (severity > worstSeverity) {
      worstSeverity = severity;
      worst = s.lastSyncStatus;
    }
  }
  return worst;
}

// A paged status scan keeps one stable catalog and PM2 snapshot across requests.
// The small bounded cache avoids rescanning every manifest for each page.
// Many workspaces use the same repository in place, so one scan also runs
// `git status` once per distinct repository and shares it across its pages;
// the next scan (a new snapshot) reads fresh status.
const STATUS_SNAPSHOT_TTL_MS = 5 * 60 * 1000;

type RepoStatusMemo = Map<string, ReturnType<typeof getRepoStatus>>;

const statusSnapshots = new Map<string, {
  workspacesDir: string;
  workspaces: Feature[];
  pm2List: Promise<Pm2Process[] | null>;
  repoStatus: RepoStatusMemo;
  runRepoStatus: ReturnType<typeof createConcurrencyLimiter>;
  expiresAt: number;
}>();

function memoizedRepoStatus(
  memo: RepoStatusMemo,
  runRepoStatus: ReturnType<typeof createConcurrencyLimiter>,
  repoPath: string,
): ReturnType<typeof getRepoStatus> {
  const key = path.resolve(repoPath);
  let status = memo.get(key);
  if (!status) {
    status = runRepoStatus(() => getRepoStatus(key, { readOnly: true }));
    memo.set(key, status);
  }
  return status;
}

/** Mounted behind the server's guards. */
export function registerWorkspaceListRoutes(app: Hono): void {
  // List existing workspaces (ordered by newest creation date first)
  app.get('/api/workspaces', async (c) => {
    try {
      const config = await loadConfig();
      const workspaces = await listWorkspaces(config.workspacesDir);
      workspaces.sort((a, b) => {
        const aTime = new Date(a.createdAt || 0).getTime();
        const bTime = new Date(b.createdAt || 0).getTime();
        return bTime - aTime;
      });
      return c.json(workspaces);
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Aggregate at-a-glance status for every workspace (for the listing overview).
  // Git status is read-only; never fetch/rebase here.
  app.get('/api/workspaces/status', async (c) => {
    try {
      const config = await loadConfig();
      const offsetParam = c.req.query('offset');
      const limitParam = c.req.query('limit');
      const snapshotParam = c.req.query('snapshot');
      const paged = offsetParam !== undefined || limitParam !== undefined || snapshotParam !== undefined;
      if (paged && (!/^(0|[1-9]\d*)$/.test(offsetParam ?? '') || !/^[1-9]\d*$/.test(limitParam ?? ''))) {
        return c.json({ error: 'offset and limit must be non-negative and positive integers' }, 400);
      }
      const offset = Number(offsetParam ?? 0);
      const limit = Number(limitParam ?? 0);
      if (paged && (!Number.isSafeInteger(offset) || !Number.isSafeInteger(limit) || limit > 24)) {
        return c.json({ error: 'limit must be at most 24' }, 400);
      }
      if (paged && offset > 0 && !snapshotParam) {
        return c.json({ error: 'snapshot is required after the first page' }, 400);
      }
      const now = Date.now();
      for (const [key, snapshot] of statusSnapshots) {
        if (snapshot.expiresAt < now) statusSnapshots.delete(key);
      }
      let snapshotId = snapshotParam;
      let snapshot = snapshotParam ? statusSnapshots.get(snapshotParam) : undefined;
      if (snapshotParam && (!snapshot || snapshot.workspacesDir !== config.workspacesDir)) {
        return c.json({ error: 'Status snapshot expired; restart from the first page' }, 410);
      }
      if (paged && !snapshot) {
        const workspaces = await listWorkspaces(config.workspacesDir);
        workspaces.sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
        snapshot = {
          workspacesDir: config.workspacesDir,
          workspaces,
          pm2List: workspaces.length ? readPm2List() : Promise.resolve([]),
          repoStatus: new Map(),
          runRepoStatus: createConcurrencyLimiter(STATUS_REPO_CONCURRENCY),
          expiresAt: now + STATUS_SNAPSHOT_TTL_MS,
        };
        snapshotId = randomUUID();
        statusSnapshots.set(snapshotId, snapshot);
        while (statusSnapshots.size > 16) statusSnapshots.delete(statusSnapshots.keys().next().value!);
      }
      const workspaces = snapshot?.workspaces ?? await listWorkspaces(config.workspacesDir);
      const repoStatusMemo: RepoStatusMemo = snapshot?.repoStatus ?? new Map();
      const runRepoStatus = snapshot?.runRepoStatus ?? createConcurrencyLimiter(STATUS_REPO_CONCURRENCY);
      const selected = paged ? workspaces.slice(offset, offset + limit) : workspaces;

      // Fetch the PM2 process list once for the whole overview instead of
      // spawning `npx pm2 jlist` per workspace (slow, especially on Windows).
      const pm2List = selected.length ? await (snapshot?.pm2List ?? readPm2List()) : [];

      const entries = await mapWithConcurrency(
        selected,
        STATUS_WORKSPACE_CONCURRENCY,
        async (ws) => {
          const workspacePath =
            ws.workspacePath || path.join(config.workspacesDir, ws.branchName);
          const status: WorkspaceStatus = {
            id: ws.id,
            branchName: ws.branchName,
            changedFiles: 0,
            dirtyRepos: 0,
            runningServices: 0,
            syncStatus: 'unknown' as SyncStatus | 'unknown',
            pendingValidation: false,
            activeAssistants: [],
          };

          // An archived workspace has no worktrees of its own; its references'
          // changes belong to the user's checkouts, not to this workspace.
          if (ws.archivedAt) return status;

          try {
            const [repoResults, runningState, wsState, activeAssistants] = await Promise.all([
              // Uncommitted changes across the workspace's repos: worktrees inside
              // the workspace dir, or the source repos themselves for in-place.
              Promise.allSettled(ws.repos.map(async (repoPath) =>
                memoizedRepoStatus(repoStatusMemo, runRepoStatus, resolveFeatureRepoPath(ws, workspacePath, repoPath)),
              )),
              // Running services (cached running-state, PM2-verified — same source as
              // the Services tab; only workspaces that ever started services touch PM2).
              (async () => { try { return await loadRunningState(workspacePath, pm2List); } catch { return null; } })(),
              // Sync state: worst-case classification + any repo pending validation.
              (async () => { try { return await loadWorkspaceState(workspacePath); } catch { return null; } })(),
              // Active AI assistant sessions
              (async () => { try { return await findActiveAssistants(workspacePath, ws.repos); } catch { return []; } })(),
            ]);

            for (const result of repoResults) {
              if (result.status === 'fulfilled' && result.value.hasChanges) {
                status.dirtyRepos += 1;
                status.changedFiles += result.value.changedFiles.length;
              }
            }

            status.runningServices =
              (runningState?.services?.length ?? 0) + (runningState?.orchestrators?.length ?? 0);

            if (wsState?.repos) {
              const repoStates = Object.values(wsState.repos);
              status.syncStatus = worstSyncStatus(repoStates);
              status.pendingValidation = repoStates.some((r) => r.pendingValidation);
            }

            status.activeAssistants = activeAssistants;
          } catch {
            // Leave defaults on any per-workspace failure so one bad workspace
            // (e.g. missing repos) doesn't fail the whole response.
          }

          return status;
        },
      );

      // Keyed by branchName to match how the GUI looks up a workspace.
      const byWorkspace: Record<string, (typeof entries)[number]> = {};
      for (const entry of entries) byWorkspace[entry.branchName] = entry;
      return c.json(paged ? {
        statuses: byWorkspace,
        total: workspaces.length,
        nextOffset: offset + selected.length < workspaces.length ? offset + selected.length : null,
        snapshot: snapshotId,
      } : byWorkspace);
    } catch (error) {
      return errorResponse(c, error);
    }
  });
}
