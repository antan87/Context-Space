import { Hono } from 'hono';
import { expect, it, vi } from 'vitest';
import { registerPullRequestRoutes } from './pull-request-routes.js';
import { azureClient } from '../core/forges/azure-devops.js';

vi.mock('../utils/multi-git.js', () => ({
  getWorkspaceRepoPaths: async () => [{ name: 'Azure', path: '/mock/azure' }],
}));
vi.mock('../core/workspace.js', () => ({
  loadFeatureConfig: async () => null,
  loadWorkspaceManifest: async () => null,
}));
vi.mock('../core/whats-new.js', () => ({
  resolveRepoBranchContext: async () => ({
    branch: 'feature', remoteName: 'origin', remoteKind: 'azure', remoteRepo: 'org/project/repo',
    parsedRemote: { kind: 'azure', host: 'dev.azure.com', owner: 'org', project: 'project', repo: 'repo' },
    sortedPrs: [], prsPending: false,
  }),
}));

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
