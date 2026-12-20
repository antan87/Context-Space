import { beforeEach, describe, expect, it, vi } from 'vitest';

const branch = vi.hoisted(() => ({ prs: [] as unknown[], pending: false, kind: 'github' as string | null }));
const gh = vi.hoisted(() => ({ installed: true, authenticated: true }));
const manifest = vi.hoisted(() => ({ broken: false }));

vi.mock('../utils/multi-git.js', () => ({
  getWorkspaceRepoPaths: async () => {
    if (manifest.broken) throw new Error('EACCES: permission denied, open contextspace.json');
    return [{ name: 'NexusFlow', path: '/ws/NexusFlow' }];
  },
}));
vi.mock('./workspace.js', () => ({ loadFeatureConfig: async () => null }));
vi.mock('./whats-new.js', () => ({
  resolveRepoBranchContext: async () => ({
    branch: 'feat/x', remoteName: 'origin', remoteRepo: branch.kind ? 'o/r' : null, remoteKind: branch.kind,
    sortedPrs: branch.prs, prsPending: branch.pending, prsStale: false, hasCached: false, base: 'main',
  }),
}));
vi.mock('../utils/pr.js', () => ({ detectGh: async () => ({ ...gh }) }));

const { listPullRequests, mergePullRequest, PullRequestViewError } = await import('./pull-request-view.js');

describe('listPullRequests', () => {
  beforeEach(() => {
    Object.assign(branch, { prs: [], pending: false, kind: 'github' });
    Object.assign(gh, { installed: true, authenticated: true });
    manifest.broken = false;
  });

  it('fails when the workspace’s repositories cannot be read, rather than saying there is no pull request', async () => {
    manifest.broken = true;
    await expect(listPullRequests('/ws')).rejects.toThrow('EACCES');
  });

  it('merges only a pull request of the branch', async () => {
    branch.prs = [{ number: 562, title: 'Answer page', state: 'OPEN', url: 'u' }];
    await expect(mergePullRequest('/ws', 'NexusFlow', 999, 'a'.repeat(40), 'merge')).rejects.toMatchObject({
      message: '#999 is not a pull request of this work’s branch, so it is not merged from here.', status: 400,
    });
    branch.prs = [];
    branch.pending = true;
    await expect(mergePullRequest('/ws', 'NexusFlow', 562, 'a'.repeat(40), 'merge')).rejects.toMatchObject({ status: 502 });
  });

  it('lists the branch’s pull requests', async () => {
    branch.prs = [{ number: 562, title: 'Answer page', state: 'OPEN', url: 'u' }];
    expect(await listPullRequests('/ws')).toEqual({ pullRequests: [{ repo: 'NexusFlow', number: 562, title: 'Answer page', state: 'OPEN', url: 'u' }], notes: [], pending: false });
  });

  it('says there is none yet only when gh could have found one', async () => {
    expect((await listPullRequests('/ws')).notes).toEqual([{ repo: 'NexusFlow', note: 'No pull request for feat/x yet.' }]);
    gh.authenticated = false;
    await expect(listPullRequests('/ws')).rejects.toThrow('The GitHub CLI is not signed in. Run gh auth login, then try again.');
    await expect(listPullRequests('/ws')).rejects.toBeInstanceOf(PullRequestViewError);
    gh.installed = false;
    await expect(listPullRequests('/ws')).rejects.toThrow('The GitHub CLI (gh) is not installed');
  });

  it('does not ask gh about a repository on another host', async () => {
    branch.kind = 'gitlab';
    gh.installed = false;
    expect((await listPullRequests('/ws')).notes).toEqual([{ repo: 'NexusFlow', note: 'Only GitHub pull requests show here for now.' }]);
  });
});
