import { Hono } from 'hono';
import * as path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Feature } from '../types.js';

const loadConfigMock = vi.fn();
const listWorkspacesMock = vi.fn();
const getRepoStatusMock = vi.fn();
const loadRunningStateMock = vi.fn();
const readPm2ListMock = vi.fn();
const loadWorkspaceStateMock = vi.fn();
const findActiveAssistantsMock = vi.fn();

vi.mock('../core/workspace/config.js', () => ({
  loadConfig: (...args: unknown[]) => loadConfigMock(...args),
}));
vi.mock('../core/workspace/workspace.js', () => ({
  listWorkspaces: (...args: unknown[]) => listWorkspacesMock(...args),
}));
vi.mock('../utils/multi-git.js', () => ({
  getRepoStatus: (...args: unknown[]) => getRepoStatusMock(...args),
}));
vi.mock('../orchestration/index.js', () => ({
  loadRunningState: (...args: unknown[]) => loadRunningStateMock(...args),
  readPm2List: (...args: unknown[]) => readPm2ListMock(...args),
}));
vi.mock('../core/workspace/workspace-state.js', () => ({
  loadWorkspaceState: (...args: unknown[]) => loadWorkspaceStateMock(...args),
}));
vi.mock('../core/sessions/session-finder.js', () => ({
  findActiveAssistants: (...args: unknown[]) => findActiveAssistantsMock(...args),
}));

import {
  STATUS_REPO_CONCURRENCY,
  STATUS_WORKSPACE_CONCURRENCY,
  registerWorkspaceListRoutes,
} from './workspace-list-routes.js';

function makeWorkspace(index: number, repos: string[]): Feature {
  const id = `ws-${String(index).padStart(2, '0')}`;
  return {
    id,
    branchName: id,
    description: id,
    workspacePath: `/workspaces/${id}`,
    repos,
    assistants: [],
    mode: 'in-place',
    createdAt: new Date(Date.UTC(2026, 0, index + 1)).toISOString(),
  };
}

function makeApp() {
  const app = new Hono();
  registerWorkspaceListRoutes(app);
  return app;
}

describe('GET /api/workspaces/status concurrency', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    loadConfigMock.mockResolvedValue({ workspacesDir: '/workspaces' });
    readPm2ListMock.mockResolvedValue([]);
    loadRunningStateMock.mockResolvedValue({ services: [], orchestrators: [] });
    loadWorkspaceStateMock.mockResolvedValue({ repos: {} });
    findActiveAssistantsMock.mockResolvedValue([]);
  });

  it('checks multi-repo workspaces concurrently while capping distinct repo status runs', async () => {
    const repos = Array.from({ length: 30 }, (_, i) => `/repos/r-${String(i).padStart(2, '0')}`);
    listWorkspacesMock.mockResolvedValue([makeWorkspace(0, repos)]);

    let active = 0;
    let peak = 0;
    getRepoStatusMock.mockImplementation(async (repoPath: string) => {
      active += 1;
      peak = Math.max(peak, active);
      try {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return {
          repoPath,
          hasChanges: repoPath.endsWith('0'),
          changedFiles: repoPath.endsWith('0') ? ['a.ts'] : [],
        };
      } finally {
        active -= 1;
      }
    });

    const response = await makeApp().request('/api/workspaces/status');
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, { dirtyRepos: number; changedFiles: number }>;
    expect(body['ws-00']).toMatchObject({ dirtyRepos: 3, changedFiles: 3 });
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(STATUS_REPO_CONCURRENCY);
    expect(getRepoStatusMock).toHaveBeenCalledTimes(30);
  });

  it('runs shared repos only once per scan and caps concurrent workspaces on unpaged scans', async () => {
    const workspaces = Array.from({ length: 32 }, (_, i) =>
      makeWorkspace(i, ['/repos/shared', `/repos/unique-${i}`]),
    );
    listWorkspacesMock.mockResolvedValue(workspaces);

    let wsActive = 0;
    let wsPeak = 0;
    let repoActive = 0;
    let repoPeak = 0;
    findActiveAssistantsMock.mockImplementation(async (wsPath: string) => {
      wsActive += 1;
      wsPeak = Math.max(wsPeak, wsActive);
      try {
        await new Promise((resolve) => setTimeout(resolve, 10));
        if (wsPath.endsWith('ws-03')) throw new Error('boom');
        return ['claude'];
      } finally {
        wsActive -= 1;
      }
    });
    getRepoStatusMock.mockImplementation(async () => {
      repoActive += 1;
      repoPeak = Math.max(repoPeak, repoActive);
      try {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return { hasChanges: true, changedFiles: ['file.ts'] };
      } finally {
        repoActive -= 1;
      }
    });

    const response = await makeApp().request('/api/workspaces/status');
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, { dirtyRepos: number; changedFiles: number; activeAssistants: string[] }>;

    expect(Object.keys(body)).toHaveLength(32);
    expect(wsPeak).toBeGreaterThan(1);
    expect(wsPeak).toBeLessThanOrEqual(STATUS_WORKSPACE_CONCURRENCY);
    expect(repoPeak).toBeGreaterThan(1);
    expect(repoPeak).toBeLessThanOrEqual(STATUS_REPO_CONCURRENCY);
    // 1 shared repo + 32 unique repos
    expect(getRepoStatusMock).toHaveBeenCalledTimes(33);
    // Failing findActiveAssistants must leave uncommitted changes reported.
    expect(body['ws-03']).toMatchObject({ dirtyRepos: 2, changedFiles: 2, activeAssistants: [] });
    expect(body['ws-00']).toMatchObject({ dirtyRepos: 2, changedFiles: 2, activeAssistants: ['claude'] });
  });

  it('keeps uncommitted changes when another status check or sibling repo rejects', async () => {
    listWorkspacesMock.mockResolvedValue([
      makeWorkspace(0, ['/repos/a']),
      makeWorkspace(1, ['/repos/b']),
      makeWorkspace(2, ['/repos/broken', '/repos/dirty']),
    ]);

    getRepoStatusMock.mockImplementation(async (repoPath: string) => {
      if (repoPath === path.resolve('/repos/broken')) throw new Error('git failed');
      return { repoPath, hasChanges: true, changedFiles: ['changed.ts'] };
    });
    loadRunningStateMock.mockImplementation(async (wsPath: string) => {
      if (wsPath.endsWith('ws-01')) throw new Error('pm2 failed');
      return { services: [{ name: 'web' }], orchestrators: [] };
    });
    loadWorkspaceStateMock.mockResolvedValue({
      repos: { r: { lastSyncStatus: 'up-to-date', pendingValidation: true } },
    });
    findActiveAssistantsMock.mockImplementation(async (wsPath: string) => {
      if (wsPath.endsWith('ws-00')) throw new Error('sessions failed');
      return ['claude'];
    });

    const response = await makeApp().request('/api/workspaces/status');
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, {
      dirtyRepos: number;
      changedFiles: number;
      runningServices: number;
      syncStatus: string;
      pendingValidation: boolean;
      activeAssistants: string[];
    }>;

    // ws-00: findActiveAssistants failed -> git changes, services, sync stay intact.
    expect(body['ws-00']).toMatchObject({
      dirtyRepos: 1,
      changedFiles: 1,
      runningServices: 1,
      syncStatus: 'up-to-date',
      pendingValidation: true,
      activeAssistants: [],
    });
    // ws-01: loadRunningState failed -> git changes, sync, assistants stay intact.
    expect(body['ws-01']).toMatchObject({
      dirtyRepos: 1,
      changedFiles: 1,
      runningServices: 0,
      syncStatus: 'up-to-date',
      pendingValidation: true,
      activeAssistants: ['claude'],
    });
    // ws-02: one repo status failed -> sibling repo's changes and other fields stay intact.
    expect(body['ws-02']).toMatchObject({
      dirtyRepos: 1,
      changedFiles: 1,
      runningServices: 1,
      syncStatus: 'up-to-date',
      pendingValidation: true,
      activeAssistants: ['claude'],
    });
  });

  it('returns defaults for a workspace with missing repos without failing healthy siblings', async () => {
    listWorkspacesMock.mockResolvedValue([
      { ...makeWorkspace(0, []), repos: undefined as unknown as string[] },
      makeWorkspace(1, ['/repos/dirty']),
    ]);

    getRepoStatusMock.mockResolvedValue({
      repoPath: '/repos/dirty',
      hasChanges: true,
      changedFiles: ['a.ts', 'b.ts'],
    });
    loadRunningStateMock.mockResolvedValue({ services: [{ name: 'web' }], orchestrators: [] });
    loadWorkspaceStateMock.mockResolvedValue({
      repos: { r: { lastSyncStatus: 'up-to-date', pendingValidation: false } },
    });
    findActiveAssistantsMock.mockResolvedValue(['claude']);

    const response = await makeApp().request('/api/workspaces/status');
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, {
      dirtyRepos: number;
      changedFiles: number;
      runningServices: number;
      syncStatus: string;
      pendingValidation: boolean;
      activeAssistants: string[];
    }>;

    expect(body['ws-00']).toMatchObject({
      dirtyRepos: 0,
      changedFiles: 0,
      runningServices: 0,
      syncStatus: 'unknown',
      pendingValidation: false,
      activeAssistants: [],
    });
    expect(body['ws-01']).toMatchObject({
      dirtyRepos: 1,
      changedFiles: 2,
      runningServices: 1,
      syncStatus: 'up-to-date',
      pendingValidation: false,
      activeAssistants: ['claude'],
    });
  });
});
