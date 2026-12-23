import { beforeEach, describe, expect, it, vi } from 'vitest';
import { recentCommits } from './whats-new.js';

const git = vi.hoisted(() => vi.fn());
const baseBranch = vi.hoisted(() => vi.fn());
vi.mock('execa', () => ({ execa: git }));
vi.mock('../../utils/git.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../utils/git.js')>(),
  isGitRepo: async () => true,
  detectDefaultBranch: baseBranch,
}));
vi.mock('../../utils/multi-git.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../utils/multi-git.js')>(),
  getWorkspaceRepoPaths: async () => [{ name: 'sdk', path: '/lab/sdk' }],
}));
vi.mock('../workspace/workspace.js', async importOriginal => ({
  ...await importOriginal<typeof import('../workspace/workspace.js')>(),
  loadFeatureConfig: async () => null,
}));

const head = 'a'.repeat(40);
const range = ['rev-list', '--count', `refs/heads/main..${head}`, '--not', '--remotes', '--'];
const success = (stdout = '') => ({ exitCode: 0, stdout });
const failure = { exitCode: 128, stdout: '', stderr: 'Git failed' };

describe('recent commits branch count', () => {
  let branch: string;
  let logFails: boolean;
  let baseAvailable: boolean;
  let count: ReturnType<typeof success>;
  beforeEach(() => {
    git.mockReset();
    baseBranch.mockResolvedValue('main');
    branch = 'feat/invoice-currency';
    logFails = false;
    baseAvailable = true;
    count = success('64');
    git.mockImplementation(async (_command, [, cmd, ...args]: string[]) => {
      if (cmd === 'symbolic-ref') return branch ? success(branch) : failure;
      if (cmd === 'log' && logFails) return failure;
      if (cmd === 'rev-parse' && args.at(-1) === 'HEAD') return success(head);
      if (cmd === 'rev-parse' && args.at(-1)?.startsWith('refs/heads/main')) return baseAvailable ? success(head) : failure;
      if (cmd === 'rev-list' && args[0] === '--count') return count;
      return success();
    });
  });

  it('counts exactly off base and off the remotes even when the recent list is empty', async () => {
    const result = await recentCommits(process.cwd());
    expect(result.commits[0]).toMatchObject({ repo: 'sdk', commits: [], unpushedBranchCommits: 64 });
    expect(git).toHaveBeenCalledWith('git', ['--no-optional-locks', ...range], expect.anything());
  });

  it('does not count branch work when already on the default branch', async () => {
    branch = 'main';
    expect((await recentCommits(process.cwd())).commits[0]?.unpushedBranchCommits).toBe(0);
    expect(git).not.toHaveBeenCalledWith('git', ['--no-optional-locks', ...range], expect.anything());
  });

  it('returns an unknown count for detached HEAD', async () => {
    branch = '';
    expect((await recentCommits(process.cwd())).commits[0]?.unpushedBranchCommits).toBeNull();
    expect(git).not.toHaveBeenCalledWith('git', ['--no-optional-locks', ...range], expect.anything());
  });

  it('skips the branch count when the commit log fails', async () => {
    logFails = true;
    expect((await recentCommits(process.cwd())).commits[0]).toMatchObject({ problem: 'Git failed' });
    expect(git).not.toHaveBeenCalledWith('git', ['--no-optional-locks', ...range], expect.anything());
  });

  it('distinguishes a missing base or failed count from zero', async () => {
    baseAvailable = false;
    expect((await recentCommits(process.cwd())).commits[0]?.unpushedBranchCommits).toBeNull();
    baseAvailable = true;
    count = failure;
    expect((await recentCommits(process.cwd())).commits[0]?.unpushedBranchCommits).toBeNull();
    count = success('0');
    expect((await recentCommits(process.cwd())).commits[0]?.unpushedBranchCommits).toBe(0);
  });
});
