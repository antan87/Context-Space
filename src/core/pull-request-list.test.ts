import { beforeEach, describe, expect, it, vi } from 'vitest';

const branch = vi.hoisted(() => ({ prs: [] as unknown[], pending: false, kind: 'github' as string | null, seenAt: undefined as number | undefined, failed: false }));
const gh = vi.hoisted(() => ({ installed: true, authenticated: true }));
const manifest = vi.hoisted(() => ({ broken: false, moveAfterReads: Infinity }));
const ghCalls = vi.hoisted(() => ({ answers: [] as Array<{ exitCode: number; stdout: string; stderr: string }> }));

vi.mock('execa', () => ({
  execa: async () => ghCalls.answers.shift() ?? { exitCode: 1, stdout: '', stderr: 'no answer prepared' },
}));

vi.mock('../utils/multi-git.js', () => ({
  getWorkspaceRepoPaths: async () => {
    if (manifest.broken) throw new Error('EACCES: permission denied, open contextspace.json');
    const moved = manifest.moveAfterReads-- <= 0;
    return [{ name: 'NexusFlow', path: moved ? '/src/NexusFlow' : '/ws/NexusFlow' }];
  },
}));
const feature = vi.hoisted(() => ({
  mode: 'worktree' as 'worktree' | 'in-place' | null, cleared: [] as string[][],
  // After this many reads the manifest changes: archived, or restored with its repositories as read-only references.
  changeAfterReads: Infinity, change: 'archived' as 'archived' | 'reference' | 'none',
  // Only an older copy outside the workspace (the vault) can be read.
  vaultOnly: false,
}));
vi.mock('./workspace.js', () => {
  const read = () => {
    if (!feature.mode) return null;
    const changed = feature.changeAfterReads-- <= 0;
    const mode = changed && feature.change === 'reference' ? 'in-place' : feature.mode;
    return { name: 'w', branchName: 'feat/x', repos: ['/src/NexusFlow'], mode, ...(changed && feature.change === 'archived' ? { archivedAt: '2026-12-20T17:00:00Z' } : {}) };
  };
  return {
    loadFeatureConfig: async () => read(),
    loadWorkspaceManifest: async () => (feature.vaultOnly && feature.changeAfterReads <= 0 ? null : read()),
  };
});
vi.mock('./merge-detection.js', async (original) => ({
  ...(await original<typeof import('./merge-detection.js')>()),
  forgetBranchPullRequests: (paths: string[]) => { feature.cleared.push(paths); },
}));
vi.mock('./whats-new.js', () => ({
  resolveRepoBranchContext: async () => ({
    branch: 'feat/x', remoteName: 'origin', remoteRepo: branch.kind === 'azure' ? 'org/project/repo' : branch.kind ? 'o/r' : null, remoteKind: branch.kind,
    ...(branch.kind === 'azure' ? { parsedRemote: { kind: 'azure', host: 'dev.azure.com', owner: 'org', project: 'project', repo: 'repo' } } : {}),
    sortedPrs: branch.prs, prsPending: branch.pending, prsStale: false, hasCached: false, base: 'main',
    ...(branch.seenAt !== undefined ? { prsSeenAt: branch.seenAt } : {}),
    ...(branch.failed ? { prsFailed: true } : {}),
  }),
}));
vi.mock('../utils/pr.js', () => ({ detectGh: async () => ({ ...gh }) }));

const { listPullRequests, mergePullRequest, readPullRequest, PullRequestViewError } = await import('./pull-request-view.js');
const { azureClient } = await import('./forges/azure-devops.js');

describe('listPullRequests', () => {
  beforeEach(() => {
    Object.assign(branch, { prs: [], pending: false, kind: 'github', seenAt: undefined, failed: false });
    Object.assign(gh, { installed: true, authenticated: true });
    Object.assign(manifest, { broken: false, moveAfterReads: Infinity });
    ghCalls.answers = [];
    Object.assign(feature, { mode: 'worktree', cleared: [], changeAfterReads: Infinity, change: 'archived', vaultOnly: false });
  });

  it('fetches a missing Azure commit only into this work’s own editable checkout, as the work is just then', async () => {
    (branch as { kind: string }).kind = 'azure';
    let mayFetch: (() => Promise<boolean>) | undefined;
    const spy = vi.spyOn(azureClient, 'detail').mockImplementation(async (...args) => { mayFetch = args[6]; return {} as never; });
    try {
      await readPullRequest('/ws', 'NexusFlow', 42);
      expect(await mayFetch!()).toBe(true);
      feature.mode = 'in-place';
      await readPullRequest('/ws', 'NexusFlow', 42);
      expect(await mayFetch!()).toBe(false);
      feature.mode = 'worktree';
      await readPullRequest('/ws', 'NexusFlow', 42);
      // Archived while Azure was answering: asked again just before the fetch.
      Object.assign(feature, { changeAfterReads: 0, change: 'archived' });
      expect(await mayFetch!()).toBe(false);
    } finally { spy.mockRestore(); }
  });

  it('fails when the workspace’s repositories cannot be read, rather than saying there is no pull request', async () => {
    manifest.broken = true;
    await expect(listPullRequests('/ws')).rejects.toThrow('EACCES');
  });

  it('does not take a failed read of the workspace’s repositories for a missing repository when merging', async () => {
    manifest.broken = true;
    await expect(mergePullRequest('/ws', 'NexusFlow', 562, { hostRepo: 'o/r', base: 'main', headSha: 'a'.repeat(40) }, 'merge')).rejects.toThrow('EACCES');
  });

  it('does not say merged when GitHub cannot say so afterwards', async () => {
    const headSha = 'a'.repeat(40);
    const open = { data: { repository: { mergeQueue: null, pullRequest: { state: 'OPEN', headRefName: 'feat/x', headRefOid: headSha, baseRefName: 'main', isCrossRepository: false, headRepository: { nameWithOwner: 'o/r' } } } } };
    const shown = { hostRepo: 'o/r', base: 'main', headSha };
    ghCalls.answers = [
      { exitCode: 0, stdout: JSON.stringify(open), stderr: '' },
      { exitCode: 0, stdout: '', stderr: '' },
      { exitCode: 1, stdout: '', stderr: 'HTTP 502' },
    ];
    await expect(mergePullRequest('/ws', 'NexusFlow', 562, shown, 'merge')).rejects.toThrow('did not answer whether it is merged');
    ghCalls.answers = [
      { exitCode: 0, stdout: JSON.stringify(open), stderr: '' },
      { exitCode: 0, stdout: '', stderr: '' },
      { exitCode: 0, stdout: JSON.stringify({ data: { repository: { ...open.data.repository, pullRequest: { ...open.data.repository.pullRequest, state: 'MERGED' } } } }), stderr: '' },
    ];
    await expect(mergePullRequest('/ws', 'NexusFlow', 562, shown, 'merge')).resolves.toEqual({ merged: true });
  });

  it('says merged when gh fails or times out but GitHub merged it, and passes on gh’s refusal when it did not', async () => {
    const headSha = 'b'.repeat(40);
    const pr = { state: 'OPEN', headRefName: 'feat/x', headRefOid: headSha, baseRefName: 'main', isCrossRepository: false, headRepository: { nameWithOwner: 'o/r' } };
    const facts = (state: string) => ({ exitCode: 0, stdout: JSON.stringify({ data: { repository: { mergeQueue: null, pullRequest: { ...pr, state } } } }), stderr: '' });
    const shown = { hostRepo: 'o/r', base: 'main', headSha };
    ghCalls.answers = [facts('OPEN'), { exitCode: 1, stdout: '', stderr: 'timed out' }, facts('MERGED')];
    await expect(mergePullRequest('/ws', 'NexusFlow', 562, shown, 'merge')).resolves.toEqual({ merged: true });
    ghCalls.answers = [facts('OPEN'), { exitCode: 1, stdout: '', stderr: 'Required status check "ci" is expected' }, facts('OPEN')];
    await expect(mergePullRequest('/ws', 'NexusFlow', 562, shown, 'merge')).rejects.toThrow('Required status check');
  });

  it('merges nothing from a read-only reference, or when the workspace cannot be read', async () => {
    const shown = { hostRepo: 'o/r', base: 'main', headSha: 'a'.repeat(40) };
    feature.mode = 'in-place';
    await expect(mergePullRequest('/ws', 'NexusFlow', 562, shown, 'merge')).rejects.toThrow('"NexusFlow" is a read-only reference');
    feature.mode = null;
    await expect(mergePullRequest('/ws', 'NexusFlow', 562, shown, 'merge')).rejects.toThrow('Nothing is merged from here');
    expect(ghCalls.answers).toEqual([]);
  });

  it('merges nothing when the work is archived while GitHub is being asked', async () => {
    const headSha = 'a'.repeat(40);
    const pr = { state: 'OPEN', headRefName: 'feat/x', headRefOid: headSha, baseRefName: 'main', isCrossRepository: false, headRepository: { nameWithOwner: 'o/r' } };
    ghCalls.answers = [{ exitCode: 0, stdout: JSON.stringify({ data: { repository: { mergeQueue: null, pullRequest: pr } } }), stderr: '' }];
    feature.changeAfterReads = 1;
    await expect(mergePullRequest('/ws', 'NexusFlow', 562, { hostRepo: 'o/r', base: 'main', headSha }, 'merge')).rejects.toThrow('This work is archived');
    // Only the facts were asked for: no `gh pr merge`.
    expect(ghCalls.answers).toEqual([]);
  });

  it.each([
    ['restored with its repository as a read-only reference', () => { Object.assign(feature, { changeAfterReads: 1, change: 'reference' }); }, 'Nothing is merged from here'],
    ['readable only from an older copy outside the workspace', () => { Object.assign(feature, { changeAfterReads: 1, change: 'none', vaultOnly: true }); }, 'could not be read just now'],
    ['moved to another folder', () => { manifest.moveAfterReads = 1; }, 'moved to another folder'],
  ])('merges nothing when the work was %s while GitHub was being asked', async (_name, change, refusal) => {
    const headSha = 'a'.repeat(40);
    const pr = { state: 'OPEN', headRefName: 'feat/x', headRefOid: headSha, baseRefName: 'main', isCrossRepository: false, headRepository: { nameWithOwner: 'o/r' } };
    ghCalls.answers = [{ exitCode: 0, stdout: JSON.stringify({ data: { repository: { mergeQueue: null, pullRequest: pr } } }), stderr: '' }];
    change();
    await expect(mergePullRequest('/ws', 'NexusFlow', 562, { hostRepo: 'o/r', base: 'main', headSha }, 'merge')).rejects.toThrow(refusal);
    expect(ghCalls.answers).toEqual([]);
  });

  it('forgets the branch’s pull requests read before a merge, so the list asks GitHub again', async () => {
    const headSha = 'f'.repeat(40);
    const pr = { headRefName: 'feat/x', headRefOid: headSha, baseRefName: 'main', isCrossRepository: false, headRepository: { nameWithOwner: 'o/r' } };
    const facts = (state: string) => ({ exitCode: 0, stdout: JSON.stringify({ data: { repository: { mergeQueue: null, pullRequest: { ...pr, state } } } }), stderr: '' });
    ghCalls.answers = [facts('OPEN'), { exitCode: 0, stdout: '', stderr: '' }, facts('MERGED')];
    await mergePullRequest('/ws', 'NexusFlow', 562, { hostRepo: 'o/r', base: 'main', headSha }, 'merge');
    expect(feature.cleared).toEqual([['/ws/NexusFlow']]);
  });

  it('does not count a full page of pull requests as the whole answer', async () => {
    branch.seenAt = Date.now();
    branch.prs = Array.from({ length: 50 }, (_, i) => ({ number: i + 1, title: 't', state: 'CLOSED', url: 'u' }));
    expect((await listPullRequests('/ws')).seen).toEqual([expect.objectContaining({ repo: 'NexusFlow', whole: false })]);
    branch.prs = branch.prs.slice(1);
    expect((await listPullRequests('/ws')).seen).toEqual([expect.objectContaining({ repo: 'NexusFlow', whole: true })]);
  });

  it('says GitHub did not answer, not that there is no pull request yet', async () => {
    branch.failed = true;
    expect((await listPullRequests('/ws')).notes).toEqual([{ repo: 'NexusFlow', note: 'GitHub did not answer for its pull requests. Try again in a moment.' }]);
  });

  it('says so when the pull request was retargeted just before it merged', async () => {
    const headSha = 'c'.repeat(40);
    const pr = { headRefName: 'feat/x', headRefOid: headSha, isCrossRepository: false, headRepository: { nameWithOwner: 'o/r' } };
    const facts = (state: string, baseRefName: string) => ({ exitCode: 0, stdout: JSON.stringify({ data: { repository: { mergeQueue: null, pullRequest: { ...pr, state, baseRefName } } } }), stderr: '' });
    ghCalls.answers = [facts('OPEN', 'main'), { exitCode: 0, stdout: '', stderr: '' }, facts('MERGED', 'release')];
    await expect(mergePullRequest('/ws', 'NexusFlow', 562, { hostRepo: 'o/r', base: 'main', headSha }, 'merge')).rejects.toThrow('was merged into release, not main');
  });

  it('does not take a merge of newer commits by someone else for this one', async () => {
    const headSha = 'd'.repeat(40);
    const pr = { headRefName: 'feat/x', baseRefName: 'main', isCrossRepository: false, headRepository: { nameWithOwner: 'o/r' } };
    const facts = (state: string, headRefOid: string) => ({ exitCode: 0, stdout: JSON.stringify({ data: { repository: { mergeQueue: null, pullRequest: { ...pr, state, headRefOid } } } }), stderr: '' });
    ghCalls.answers = [facts('OPEN', headSha), { exitCode: 1, stdout: '', stderr: 'Head branch was modified' }, facts('MERGED', 'e'.repeat(40))];
    await expect(mergePullRequest('/ws', 'NexusFlow', 562, { hostRepo: 'o/r', base: 'main', headSha }, 'merge')).rejects.toThrow('newer commits than the ones you saw');
  });

  it('lists the branch’s pull requests', async () => {
    branch.prs = [{ number: 562, title: 'Answer page', state: 'OPEN', url: 'u' }];
    branch.seenAt = Date.parse('2026-12-20T13:00:00Z');
    expect(await listPullRequests('/ws')).toEqual({
      pullRequests: [{ host: 'github', repo: 'NexusFlow', number: 562, title: 'Answer page', state: 'OPEN', url: 'u' }], notes: [], pending: false,
      seen: [{ repo: 'NexusFlow', at: '2026-12-20T13:00:00.000Z', whole: true }],
    });
  });

  it('does not count a repository whose pull requests GitHub has not answered yet as read', async () => {
    branch.pending = true;
    expect(await listPullRequests('/ws')).toMatchObject({ pullRequests: [], pending: true, seen: [] });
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

  it('reuses the workspace guards for Azure DevOps merge and editable flag', async () => {
    branch.kind = 'azure';
    const shown = { hostRepo: 'org/project/repo', base: 'main', headSha: 'a'.repeat(40) };
    const detailSpy = vi.spyOn(azureClient, 'detail').mockImplementation(async (_r, _repo, _cwd, _n, _at, _rn, _mayFetch, editable) => ({ editable } as never));
    const mergeSpy = vi.spyOn(azureClient, 'merge').mockImplementation(async (_r, _cwd, _n, _b, _h, _s, beforeMerge) => {
      await beforeMerge();
      return { merged: true };
    });
    try {
      feature.mode = 'worktree';
      expect((await readPullRequest('/ws', 'NexusFlow', 42)).editable).toBe(true);
      feature.mode = 'in-place';
      expect((await readPullRequest('/ws', 'NexusFlow', 42)).editable).toBe(false);
      await expect(mergePullRequest('/ws', 'NexusFlow', 42, shown, 'merge')).rejects.toThrow('read-only reference');
      expect(mergeSpy).not.toHaveBeenCalled();

      // Archived while Azure is being asked: stopped by the shared recheck callback before PATCH.
      feature.mode = 'worktree';
      feature.changeAfterReads = 1;
      feature.change = 'archived';
      await expect(mergePullRequest('/ws', 'NexusFlow', 42, shown, 'merge')).rejects.toThrow('This work is archived');
      expect(mergeSpy).toHaveBeenCalledOnce();
    } finally { detailSpy.mockRestore(); mergeSpy.mockRestore(); }
  });
});
