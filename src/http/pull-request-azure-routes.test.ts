import { Hono } from 'hono';
import { beforeEach, expect, it, vi } from 'vitest';
import { registerPullRequestRoutes } from './pull-request-routes.js';
import { azureClient } from '../core/forges/azure-devops.js';

const feature = vi.hoisted(() => ({ mode: null as 'worktree' | 'in-place' | null }));

vi.mock('../utils/multi-git.js', () => ({
  getWorkspaceRepoPaths: async () => [{ name: 'Azure', path: '/mock/azure' }],
}));
vi.mock('../core/workspace/workspace.js', () => {
  const read = () => (feature.mode ? { name: 'work', branchName: 'feature', repos: ['/src/Azure'], mode: feature.mode } : null);
  return {
    loadFeatureConfig: async () => read(),
    loadWorkspaceManifest: async () => read(),
  };
});
vi.mock('../core/commits/branch-context.js', () => ({
  resolveRepoBranchContext: async () => ({
    branch: 'feature', remoteName: 'origin', remoteKind: 'azure', remoteRepo: 'org/project/repo',
    parsedRemote: { kind: 'azure', host: 'dev.azure.com', owner: 'org', project: 'project', repo: 'repo' },
    sortedPrs: [], prsPending: false,
  }),
}));

beforeEach(() => { feature.mode = null; });

it('routes Azure list and detail to the Azure client', async () => {
  const item = { host: 'azure' as const, repo: 'Azure', number: 42, title: 'Update service', state: 'OPEN' as const, url: 'https://dev.azure.com/org/project/_git/repo/pullrequest/42' };
  const list = vi.spyOn(azureClient, 'list').mockResolvedValue([item]);
  const detail = vi.spyOn(azureClient, 'detail').mockResolvedValue(item as Awaited<ReturnType<typeof azureClient.detail>>);
  try {
    const app = new Hono();
    registerPullRequestRoutes(app, async () => '/mock');
    const response = await app.request('/api/workspace/work/pull-requests');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ pullRequests: [item], pending: false, seen: [{ repo: 'Azure', whole: true }] });
    const read = await app.request('/api/workspace/work/pull-requests/Azure/42');
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual(item);
    expect(list).toHaveBeenCalledOnce();
    expect(detail).toHaveBeenCalledOnce();
  } finally { list.mockRestore(); detail.mockRestore(); }
});

it('merges an Azure pull request through the Azure client and refuses a reference repository', async () => {
  const merge = vi.spyOn(azureClient, 'merge').mockResolvedValue({ merged: true });
  try {
    const app = new Hono();
    registerPullRequestRoutes(app, async () => '/mock');
    const post = (hostRepo = 'org/project/repo') => app.request('/api/workspace/work/pull-requests/Azure/42/merge', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ headSha: 'a'.repeat(40), method: 'merge', base: 'main', hostRepo }),
    });

    // Reference repository is refused before calling Azure.
    feature.mode = 'in-place';
    const refused = await post();
    expect(refused.status).toBe(400);
    expect((await refused.json()).error).toContain('read-only reference');
    expect(merge).not.toHaveBeenCalled();

    // Isolated worktree merges through the Azure client (including project names with spaces).
    feature.mode = 'worktree';
    const ok = await post('org/My Project/repo');
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ merged: true });
    expect(merge).toHaveBeenCalledOnce();

    // Rejects malformed Azure hostRepo values (whitespace-only segments, traversal, wrong depth).
    for (const bad of ['org/   /repo', 'org/../repo', 'org/a/b/c']) {
      const res = await post(bad);
      expect(res.status).toBe(400);
    }
  } finally { merge.mockRestore(); }
});
