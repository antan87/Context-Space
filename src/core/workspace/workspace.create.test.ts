import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execa } from 'execa';
import { listWorkspaces } from './workspace.js';
import { createWorkspace, deleteWorkspace, addRepoToWorkspace } from '../../workspaces/create.js';
import * as worktree from './worktree.js';
import type { Feature, RepoInfo, RepoSelection } from '../../types.js';
import { PRIMARY_MANIFEST_FILE } from '../../utils/constants.js';

vi.mock('execa');
vi.mock('./worktree.js');
vi.mock('./storage.js', () => ({
  deleteWorkspaceFiles: vi.fn().mockResolvedValue(undefined),
  readWorkspaceFile: vi.fn(async (wsPath: string, _featureId: string, filename: string) =>
    fs.readFile(path.join(wsPath, filename), 'utf-8')),
  writeWorkspaceFile: vi.fn(async (wsPath: string, _featureId: string, filename: string, content: string) => {
    const target = path.join(wsPath, filename);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content, 'utf-8');
  }),
  deleteWorkspaceFile: vi.fn(async (wsPath: string, _featureId: string, filename: string) => {
    await fs.unlink(path.join(wsPath, filename)).catch(() => {});
    return true;
  }),
}));
vi.mock('../../generators/index.js', () => ({
  generateContextFiles: vi.fn().mockResolvedValue(undefined),
}));

let workspacePath = '';

function feature(repos: RepoInfo[]): Feature {
  return {
    id: 'feat-branch',
    branchName: 'feat-branch',
    description: 'test',
    repos: repos.map((r) => path.join(workspacePath, r.name)),
    originalRepos: repos.map((r) => r.path),
    assistants: ['claude'],
    workspacePath,
    createdAt: '2026-07-04T00:00:00.000Z',
  };
}

function repoInfos(...names: string[]): RepoInfo[] {
  return names.map((name) => ({ name, path: path.join('/src', name), defaultBranch: 'main' }));
}

/** Args of every recorded `git` execa call. */
function gitCalls(): string[][] {
  return vi.mocked(execa).mock.calls.map((c) => c[1] as string[]);
}

describe('createWorkspace rollback', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    workspacePath = await fs.mkdtemp(path.join(os.tmpdir(), 'nexusflow-create-test-'));
    // Non-worktree git calls (init, branch -D, prune) just succeed.
    vi.mocked(execa).mockResolvedValue({ stdout: '' } as any);
    vi.mocked(worktree.removeWorktree).mockResolvedValue(undefined);
  });

  afterEach(async () => {
    await fs.rm(workspacePath, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
  });

  it('creates worktrees for all repos and saves the manifest on success', async () => {
    vi.mocked(worktree.createWorktree).mockResolvedValue({ createdBranch: true });
    const repos = repoInfos('api', 'web');

    await createWorkspace(feature(repos), repos);

    expect(worktree.createWorktree).toHaveBeenCalledTimes(2);
    expect(worktree.removeWorktree).not.toHaveBeenCalled();
    const manifest = await fs.readFile(path.join(workspacePath, PRIMARY_MANIFEST_FILE), 'utf-8');
    expect(JSON.parse(manifest).branchName).toBe('feat-branch');
  });

  it('rolls back created worktrees and branches when a later worktree fails', async () => {
    vi.mocked(worktree.createWorktree)
      .mockResolvedValueOnce({ createdBranch: true }) // api ok
      .mockRejectedValueOnce(new Error('fatal: worktree add failed')); // web fails
    const repos = repoInfos('api', 'web');

    await expect(createWorkspace(feature(repos), repos)).rejects.toThrow(/worktree add failed/);

    // Only the successfully-created worktree (api) is removed.
    expect(worktree.removeWorktree).toHaveBeenCalledTimes(1);
    expect(worktree.removeWorktree).toHaveBeenCalledWith(path.join('/src', 'api'), path.join(workspacePath, 'api'), true);
    // Its run-created branch is deleted.
    expect(gitCalls()).toContainEqual(['branch', '-D', 'feat-branch']);
    // The workspace directory is gone.
    await expect(fs.access(workspacePath)).rejects.toBeTruthy();
  });

  it('prepares repos side by side, at most four at a time, and tells which are ready', async () => {
    const finish = new Map<string, () => void>();
    vi.mocked(worktree.createWorktree).mockImplementation((repoPath) => new Promise((resolve) => {
      finish.set(path.basename(repoPath), () => resolve({ createdBranch: true }));
    }));
    const repos = repoInfos('a', 'b', 'c', 'd', 'e');
    const ready: Array<[string, number, number]> = [];
    const created = createWorkspace(feature(repos), repos, (...args) => ready.push(args));

    await vi.waitFor(() => expect([...finish.keys()]).toEqual(['a', 'b', 'c', 'd']));
    finish.get('c')!();
    await vi.waitFor(() => expect(finish.has('e')).toBe(true));
    for (const name of ['e', 'a', 'b', 'd']) finish.get(name)!();
    await created;

    expect(ready[0]).toEqual(['c', 0, 5]);
    expect(ready.map(([, index]) => index)).toEqual([0, 1, 2, 3, 4]);
    const manifest = JSON.parse(await fs.readFile(path.join(workspacePath, PRIMARY_MANIFEST_FILE), 'utf-8'));
    expect(Object.keys(manifest.createdBranches).sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('waits for the repos under way before rolling back, and starts no new one after a failure', async () => {
    let finishSlow = () => {};
    vi.mocked(worktree.createWorktree).mockImplementation((repoPath) => {
      const name = path.basename(repoPath);
      if (name === 'bad') return Promise.reject(new Error('no such branch'));
      if (name === 'slow') return new Promise((resolve) => { finishSlow = () => resolve({ createdBranch: true }); });
      return Promise.resolve({ createdBranch: true });
    });
    // Same git store for "bad" and "after", so "after" would come next in line.
    vi.mocked(execa).mockImplementation((async (_cmd: string, args: string[], opts: { cwd: string }) => ({
      stdout: args[0] === 'rev-parse' ? (opts.cwd.endsWith('slow') ? '/src/slow/.git' : '/src/shared/.git') : '',
    })) as any);
    const repos = repoInfos('slow', 'bad', 'after');
    let ended = false;
    const created = createWorkspace(feature(repos), repos).finally(() => { ended = true; });
    const outcome = expect(created).rejects.toThrow('no such branch');

    await vi.waitFor(() => expect(worktree.createWorktree).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(ended).toBe(false);
    expect(worktree.removeWorktree).not.toHaveBeenCalled();
    finishSlow();
    await outcome;

    expect(worktree.createWorktree).toHaveBeenCalledTimes(2);
    expect(worktree.removeWorktree).toHaveBeenCalledTimes(1);
    expect(worktree.removeWorktree).toHaveBeenCalledWith(path.join('/src', 'slow'), path.join(workspacePath, 'slow'), true);
    await expect(fs.access(workspacePath)).rejects.toBeTruthy();
  });

  it('lets checkouts of the same clone take turns', async () => {
    let running = 0;
    let most = 0;
    vi.mocked(worktree.createWorktree).mockImplementation(async () => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      return { createdBranch: false };
    });
    vi.mocked(execa).mockResolvedValue({ stdout: '/src/shared/.git' } as any);
    const repos = repoInfos('a', 'b', 'c');

    await createWorkspace(feature(repos), repos);

    expect(worktree.createWorktree).toHaveBeenCalledTimes(3);
    expect(most).toBe(1);
  });

  it('does not delete a branch that already existed (was only checked out)', async () => {
    vi.mocked(worktree.createWorktree)
      .mockResolvedValueOnce({ createdBranch: false }) // api reused an existing branch
      .mockRejectedValueOnce(new Error('boom'));
    const repos = repoInfos('api', 'web');

    await expect(createWorkspace(feature(repos), repos)).rejects.toThrow(/boom/);

    expect(worktree.removeWorktree).toHaveBeenCalledTimes(1);
    expect(gitCalls().some((c) => c[0] === 'branch' && c[1] === '-D')).toBe(false);
  });

  it('fails fast when the workspace directory already exists and is non-empty', async () => {
    await fs.mkdir(workspacePath, { recursive: true });
    await fs.writeFile(path.join(workspacePath, 'existing.txt'), 'x', 'utf-8');
    const repos = repoInfos('api');

    await expect(createWorkspace(feature(repos), repos)).rejects.toThrow(/already exists and is not empty/);
    expect(worktree.createWorktree).not.toHaveBeenCalled();
  });

  it('checks out a per-repo existing branch (mustExist) instead of the feature branch', async () => {
    vi.mocked(worktree.createWorktree).mockResolvedValue({ createdBranch: false });
    const repos: RepoSelection[] = repoInfos('api', 'web');
    repos[0]!.existingBranch = 'legacy/branch';

    await createWorkspace(feature(repos), repos);

    expect(worktree.createWorktree).toHaveBeenCalledWith(
      path.join('/src', 'api'),
      path.join(workspacePath, 'api'),
      'legacy/branch',
      'main',
      { mustExist: true },
    );
    expect(worktree.createWorktree).toHaveBeenCalledWith(
      path.join('/src', 'web'),
      path.join(workspacePath, 'web'),
      'feat-branch',
      'main',
      { mustExist: false },
    );
  });

  it('rollback deletes the per-repo override branch, not the feature branch', async () => {
    // The override branch was remote-only, so a local ref was created for it.
    vi.mocked(worktree.createWorktree)
      .mockResolvedValueOnce({ createdBranch: true }) // api on 'legacy/branch'
      .mockRejectedValueOnce(new Error('boom')); // web fails
    const repos: RepoSelection[] = repoInfos('api', 'web');
    repos[0]!.existingBranch = 'legacy/branch';

    await expect(createWorkspace(feature(repos), repos)).rejects.toThrow(/boom/);

    expect(gitCalls()).toContainEqual(['branch', '-D', 'legacy/branch']);
    expect(gitCalls()).not.toContainEqual(['branch', '-D', 'feat-branch']);
  });

  it('in-place mode creates no worktrees and points the workspace at the source repos', async () => {
    const repos = repoInfos('api', 'web');
    const inPlaceFeature: Feature = {
      ...feature(repos),
      id: 'my-feature',
      branchName: 'my-feature',
      mode: 'in-place',
      repos: repos.map((r) => r.path),
    };

    await createWorkspace(inPlaceFeature, repos);

    // No git worktrees. The artifact repo still ignores ephemeral NexusFlow state,
    // but it must not ignore source repos because in-place repos live elsewhere.
    expect(worktree.createWorktree).not.toHaveBeenCalled();
    const gitignore = await fs.readFile(path.join(workspacePath, '.gitignore'), 'utf-8');
    expect(gitignore).toContain('/.nexusflow-analysis-cache.json');
    expect(gitignore).not.toContain('/api/');

    // The manifest records the mode and the source repo paths.
    const manifest = JSON.parse(await fs.readFile(path.join(workspacePath, PRIMARY_MANIFEST_FILE), 'utf-8'));
    expect(manifest.mode).toBe('in-place');
    expect(manifest.repos).toEqual([path.join('/src', 'api'), path.join('/src', 'web')]);

    // The .code-workspace references the source repos by absolute path.
    const wsName = path.basename(workspacePath);
    const codeWorkspace = JSON.parse(
      await fs.readFile(path.join(workspacePath, `${wsName}.code-workspace`), 'utf-8'),
    );
    expect(codeWorkspace.folders).toContainEqual({ path: path.join('/src', 'api'), name: 'api' });
  });

  it('completes rollback even when removeWorktree fails (prunes and removes the dir)', async () => {
    vi.mocked(worktree.createWorktree)
      .mockResolvedValueOnce({ createdBranch: true })
      .mockRejectedValueOnce(new Error('kaboom'));
    vi.mocked(worktree.removeWorktree).mockRejectedValue(new Error('worktree locked'));
    const repos = repoInfos('api', 'web');

    await expect(createWorkspace(feature(repos), repos)).rejects.toThrow(/kaboom/);

    // Falls back to `git worktree prune` when removal fails.
    expect(gitCalls()).toContainEqual(['worktree', 'prune']);
    await expect(fs.access(workspacePath)).rejects.toBeTruthy();
  });

  it('rejects creating a workspace inside an existing workspace (ancestor manifest check)', async () => {
    await fs.writeFile(
      path.join(workspacePath, PRIMARY_MANIFEST_FILE),
      JSON.stringify(feature([])),
      'utf-8',
    );
    const nestedPath = path.join(workspacePath, 'child-ws');
    const nestedFeature: Feature = {
      ...feature([]),
      id: 'feat-branch/child-ws',
      branchName: 'feat-branch/child-ws',
      workspacePath: nestedPath,
    };

    await expect(
      createWorkspace(nestedFeature, [], undefined, { workspacesDir: path.dirname(workspacePath) }),
    ).rejects.toThrow(/inside existing workspace/i);
  });

  it('rejects creating a workspace through a symlinked group directory outside workspacesDir', async () => {
    if (process.platform === 'win32') return;
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cs-symlink-ws-'));
    const workspacesRoot = path.join(root, 'workspaces');
    const outsideDir = path.join(root, 'outside');
    await fs.mkdir(workspacesRoot, { recursive: true });
    await fs.mkdir(outsideDir, { recursive: true });
    await fs.symlink(outsideDir, path.join(workspacesRoot, 'feat'));

    try {
      const target = path.join(workspacesRoot, 'feat', 'escaped');
      const escapedFeature: Feature = {
        ...feature([]),
        id: 'feat/escaped',
        branchName: 'feat/escaped',
        workspacePath: target,
      };
      await expect(
        createWorkspace(escapedFeature, [], undefined, { workspacesDir: workspacesRoot }),
      ).rejects.toThrow(/Linked path components are not allowed/i);
      expect(await fs.readdir(outsideDir)).toEqual([]);
    } finally {
      await fs.rm(root, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('atomically claims target directory so concurrent creates cannot clobber or delete each other', async () => {
    vi.mocked(worktree.createWorktree).mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
      return { createdBranch: true };
    });
    const repos = repoInfos('api');
    const [first, second] = await Promise.allSettled([
      createWorkspace(feature(repos), repos),
      createWorkspace(feature(repos), repos),
    ]);

    const fulfilled = [first, second].filter((r) => r.status === 'fulfilled');
    const rejected = [first, second].filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    const manifest = await fs.readFile(path.join(workspacePath, PRIMARY_MANIFEST_FILE), 'utf-8');
    expect(JSON.parse(manifest).id).toBe('feat-branch');
  });

  it('prevents overlapping concurrent parent/child creation (team vs team/task) and keeps grouping errors safe', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cs-overlap-ws-'));
    try {
      let releaseParentWorktree!: () => void;
      const parentStarted = new Promise<void>((resolve) => {
        vi.mocked(worktree.createWorktree).mockImplementationOnce(async () => {
          resolve();
          await new Promise<void>((done) => { releaseParentWorktree = done; });
          throw new Error('parent worktree failed');
        });
      });

      const parentPath = path.join(root, 'team');
      const childPath = path.join(root, 'team', 'task');
      const parentFeature: Feature = { ...feature(repoInfos('api')), id: 'team', branchName: 'team', workspacePath: parentPath };
      const childFeature: Feature = { ...feature([]), id: 'team/task', branchName: 'team/task', repos: [], originalRepos: [], workspacePath: childPath };

      const parentPromise = createWorkspace(parentFeature, repoInfos('api'), undefined, { workspacesDir: root });
      await parentStarted;

      // While parent is mid-creation (before manifest is written), child must be rejected.
      await expect(
        createWorkspace(childFeature, [], undefined, { workspacesDir: root }),
      ).rejects.toThrow(/parent workspace is currently being created/i);

      releaseParentWorktree();
      await expect(parentPromise).rejects.toThrow(/parent worktree failed/);

      // Reverse order: create child first, then parent must fail with a grouping-folder error (no `remove` hint).
      await createWorkspace(childFeature, [], undefined, { workspacesDir: root });
      const err = await createWorkspace(parentFeature, [], undefined, { workspacesDir: root }).catch((e) => e);
      expect(err).toBeInstanceOf(Error);
      expect(err.message).toMatch(/already exists and is not empty/i);
      expect(err.message).not.toMatch(/remove team/i);
      // Child workspace survived untouched.
      expect(await fs.access(path.join(childPath, PRIMARY_MANIFEST_FILE)).then(() => true).catch(() => false)).toBe(true);
    } finally {
      await fs.rm(root, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('keeps parent finalize/claim-retirement atomic against a concurrent child creator', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cs-finalize-race-'));
    try {
      const parentPath = path.join(root, 'team');
      const childPath = path.join(root, 'team', 'task');
      const parentFeature: Feature = { ...feature(repoInfos('api')), id: 'team', branchName: 'team', workspacePath: parentPath };
      const childFeature: Feature = { ...feature([]), id: 'team/task', branchName: 'team/task', repos: [], originalRepos: [], workspacePath: childPath };

      let allowParentFinalize!: () => void;
      const parentReadyToFinalize = new Promise<void>((resolve) => {
        vi.mocked(worktree.createWorktree).mockImplementationOnce(async () => {
          resolve();
          await new Promise<void>((done) => { allowParentFinalize = done; });
          return { createdBranch: true };
        });
      });

      const parentPromise = createWorkspace(parentFeature, repoInfos('api'), undefined, { workspacesDir: root });
      await parentReadyToFinalize;

      // Launch child right as parent transitions from claim -> published manifest + claim unlink.
      allowParentFinalize();
      const [parentResult, childResult] = await Promise.allSettled([
        parentPromise,
        createWorkspace(childFeature, [], undefined, { workspacesDir: root }),
      ]);

      expect(parentResult.status).toBe('fulfilled');
      expect(childResult.status).toBe('rejected');
      expect(await fs.access(childPath).then(() => true).catch(() => false)).toBe(false);
      expect((await listWorkspaces(root)).map((w) => w.id)).toEqual(['team']);
    } finally {
      await fs.rm(root, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('discovers 3-segment workspace IDs (user/alice/work) in listWorkspaces', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cs-depth-ws-'));
    try {
      const target = path.join(root, 'user', 'alice', 'work');
      const deepFeature: Feature = {
        ...feature([]),
        id: 'user/alice/work',
        branchName: 'user/alice/work',
        repos: [],
        originalRepos: [],
        workspacePath: target,
      };
      await createWorkspace(deepFeature, [], undefined, { workspacesDir: root });
      const listed = await listWorkspaces(root);
      expect(listed.map((f) => f.id)).toContain('user/alice/work');
    } finally {
      await fs.rm(root, { recursive: true, force: true }).catch(() => {});
    }
  });
});

describe('deleteWorkspace (in-place)', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    workspacePath = await fs.mkdtemp(path.join(os.tmpdir(), 'nexusflow-delete-test-'));
    vi.mocked(execa).mockResolvedValue({ stdout: '' } as any);
  });

  afterEach(async () => {
    await fs.rm(workspacePath, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
  });

  it('removes only the workspace dir and never touches the source repos', async () => {
    // A stand-in source repo that must survive the delete.
    const sourceRepo = await fs.mkdtemp(path.join(os.tmpdir(), 'nexusflow-delete-test-src-'));
    await fs.writeFile(path.join(sourceRepo, 'precious.txt'), 'keep me', 'utf-8');

    try {
      await fs.mkdir(workspacePath, { recursive: true });
      const manifest: Feature = {
        id: 'my-fix',
        mode: 'in-place',
        branchName: 'my-fix',
        description: 'in-place delete test',
        repos: [sourceRepo],
        originalRepos: [sourceRepo],
        assistants: ['claude'],
        workspacePath,
        createdAt: '2026-07-04T00:00:00.000Z',
      };
      await fs.writeFile(path.join(workspacePath, PRIMARY_MANIFEST_FILE), JSON.stringify(manifest), 'utf-8');

      await deleteWorkspace(workspacePath);

      // No worktree removal was attempted against the source repo.
      expect(worktree.removeWorktree).not.toHaveBeenCalled();
      // The source repo and its content are intact.
      expect(await fs.readFile(path.join(sourceRepo, 'precious.txt'), 'utf-8')).toBe('keep me');
      // The workspace dir itself is gone.
      await expect(fs.access(workspacePath)).rejects.toBeTruthy();
    } finally {
      await fs.rm(sourceRepo, { recursive: true, force: true }).catch(() => {});
    }
  });
});

describe('addRepoToWorkspace rollback', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    workspacePath = await fs.mkdtemp(path.join(os.tmpdir(), 'nexusflow-addrepo-test-'));
    vi.mocked(execa).mockResolvedValue({ stdout: '' } as any);
    vi.mocked(worktree.removeWorktree).mockResolvedValue(undefined);
  });

  afterEach(async () => {
    await fs.rm(workspacePath, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
  });

  it('rolls back created worktree, branch, manifest, createdBranches, .gitignore, and .code-workspace if a subsequent step fails', async () => {
    const { generateContextFiles } = await import('../../generators/index.js');
    vi.mocked(generateContextFiles).mockRejectedValueOnce(new Error('Generator failed'));

    const fakeRepoRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cs-addrepo-web-'));
    const webRepoPath = path.join(fakeRepoRoot, 'web');
    await fs.mkdir(webRepoPath, { recursive: true });
    const canonicalWebRepoPath = await fs.realpath(webRepoPath);

    try {
      const savedTreeSha = 'a'.repeat(40);
      await fs.mkdir(path.join(workspacePath, '.git'), { recursive: true });
      vi.mocked(execa).mockImplementation(async (_cmd: any, args: any) => {
        if (Array.isArray(args) && args.includes('--show-toplevel')) {
          return { exitCode: 0, stdout: canonicalWebRepoPath } as any;
        }
        if (Array.isArray(args) && args[0] === 'write-tree') {
          return { exitCode: 0, stdout: savedTreeSha } as any;
        }
        return { exitCode: 0, stdout: '' } as any;
      });

      await fs.mkdir(workspacePath, { recursive: true });
      const initialManifest: Feature = {
        id: 'my-feature',
        mode: 'worktree',
        branchName: 'my-feature',
        description: 'test',
        repos: [path.join(workspacePath, 'api')],
        originalRepos: ['/src/api'],
        assistants: ['claude'],
        workspacePath,
        createdAt: '2026-07-04T00:00:00.000Z',
      };
      await fs.writeFile(path.join(workspacePath, PRIMARY_MANIFEST_FILE), JSON.stringify(initialManifest), 'utf-8');
      const gitignorePath = path.join(workspacePath, '.gitignore');
      await fs.writeFile(gitignorePath, '/api/\n', 'utf-8');
      const wsName = path.basename(workspacePath);
      const codeWorkspacePath = path.join(workspacePath, `${wsName}.code-workspace`);
      const originalCodeWs = JSON.stringify({ folders: [{ path: '.', name: `${wsName} (workspace)` }] }, null, 2) + '\n';
      await fs.writeFile(codeWorkspacePath, originalCodeWs, 'utf-8');
      const agentsPath = path.join(workspacePath, 'AGENTS.md');
      await fs.writeFile(agentsPath, '# Original AGENTS\n', 'utf-8');
      const genLockPath = path.join(workspacePath, 'contextspace.lock');
      await fs.writeFile(genLockPath, '{"version":1,"outputs":["original"]}\n', 'utf-8');

      // First verify that an unreadable existing instruction file aborts BEFORE creating worktrees or mutating files.
      const storage = await import('./storage.js');
      const origReadImpl = vi.mocked(storage.readWorkspaceFile).getMockImplementation()!;
      vi.mocked(storage.readWorkspaceFile).mockImplementation(async (ws, fid, rel) => {
        if (rel === 'CLAUDE.md') {
          throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
        }
        return origReadImpl(ws, fid, rel);
      });
      try {
        await expect(addRepoToWorkspace(workspacePath, webRepoPath)).rejects.toThrow(/Cannot read CLAUDE\.md for safe rollback/);
        expect(worktree.createWorktree).not.toHaveBeenCalled();
      } finally {
        vi.mocked(storage.readWorkspaceFile).mockImplementation(origReadImpl);
      }

      // Simulate a generator that writes AGENTS.md, updates contextspace.lock, stages files, then fails on commit.
      vi.mocked(generateContextFiles).mockReset();
      vi.mocked(generateContextFiles).mockImplementationOnce(async () => {
        await fs.writeFile(agentsPath, '# Partially generated with web\n', 'utf-8');
        await fs.writeFile(genLockPath, '{"version":1,"outputs":["web"]}\n', 'utf-8');
        throw new Error('Generator failed');
      });

      // createWorktree succeeds and creates a branch
      vi.mocked(worktree.createWorktree).mockResolvedValue({ createdBranch: true });

      await expect(addRepoToWorkspace(workspacePath, webRepoPath)).rejects.toThrow(/Generator failed/);

      // Verify rollback was invoked for the created worktree
      expect(worktree.removeWorktree).toHaveBeenCalledWith(canonicalWebRepoPath, path.join(workspacePath, 'web'), true);
      // Verify run-created branch was cleaned up
      expect(gitCalls()).toContainEqual(['branch', '-D', 'my-feature']);
      // Verify git index tree was restored to the pre-add snapshot
      expect(gitCalls()).toContainEqual(['read-tree', savedTreeSha]);
      // Verify workspace directory still exists (not destroyed like in createWorkspace)
      expect(await fs.access(workspacePath).then(() => true).catch(() => false)).toBe(true);

      // Verify manifest, .gitignore, .code-workspace, AGENTS.md, and contextspace.lock were reverted
      const manifestContent = await fs.readFile(path.join(workspacePath, PRIMARY_MANIFEST_FILE), 'utf-8');
      const restoredManifest = JSON.parse(manifestContent);
      expect(restoredManifest.repos).toEqual([path.join(workspacePath, 'api')]);
      expect(restoredManifest.originalRepos).toEqual(['/src/api']);
      expect(restoredManifest.createdBranches).toBeUndefined();
      expect(await fs.readFile(gitignorePath, 'utf-8')).toBe('/api/\n');
      expect(await fs.readFile(codeWorkspacePath, 'utf-8')).toBe(originalCodeWs);
      expect(await fs.readFile(agentsPath, 'utf-8')).toBe('# Original AGENTS\n');
      expect(await fs.readFile(genLockPath, 'utf-8')).toBe('{"version":1,"outputs":["original"]}\n');
    } finally {
      await fs.rm(fakeRepoRoot, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('repairs previously shifted legacy worktree originalRepos by repo identity and locks the workspace root from subdirs', async () => {
    const fakeRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cs-addrepo-shifted-'));
    const apiOrigin = path.join(fakeRoot, 'src', 'api');
    const webOrigin = path.join(fakeRoot, 'src', 'web');
    const sdkDir = path.join(fakeRoot, 'sdk');
    await fs.mkdir(sdkDir, { recursive: true });
    const canonicalSdk = await fs.realpath(sdkDir);
    const apiWorktree = path.join(workspacePath, 'api');
    const nestedSubdir = path.join(workspacePath, 'notes', 'sub');
    await fs.mkdir(apiWorktree, { recursive: true });
    await fs.mkdir(nestedSubdir, { recursive: true });
    await fs.writeFile(
      path.join(apiWorktree, '.git'),
      `gitdir: ${path.join(apiOrigin, '.git', 'worktrees', 'api')}\n`,
      'utf-8',
    );

    try {
      vi.mocked(execa).mockImplementation(async (_cmd: any, args: any, opts: any) => {
        if (Array.isArray(args) && args.includes('--show-toplevel')) {
          return { exitCode: 0, stdout: String(opts?.cwd ?? '') } as any;
        }
        return { exitCode: 0, stdout: '' } as any;
      });
      vi.mocked(worktree.createWorktree).mockResolvedValue({ createdBranch: false });

      // Shifted legacy manifest: repos has [api, web] while originalRepos only has [web] at index 0.
      const shiftedManifest: Feature = {
        id: 'shifted-ws',
        mode: 'worktree',
        branchName: 'shifted-ws',
        description: 'shifted',
        repos: [apiWorktree, path.join(workspacePath, 'web')],
        originalRepos: [webOrigin],
        assistants: ['claude'],
        workspacePath,
        createdAt: '2026-07-04T00:00:00.000Z',
      };
      await fs.writeFile(path.join(workspacePath, PRIMARY_MANIFEST_FILE), JSON.stringify(shiftedManifest), 'utf-8');

      // Invoke from a subdirectory inside the workspace — must resolve & update the workspace root.
      await addRepoToWorkspace(nestedSubdir, sdkDir);

      const repaired = JSON.parse(await fs.readFile(path.join(workspacePath, PRIMARY_MANIFEST_FILE), 'utf-8'));
      expect(repaired.repos).toEqual([apiWorktree, path.join(workspacePath, 'web'), path.join(workspacePath, 'sdk')]);
      expect(repaired.originalRepos).toEqual([apiOrigin, webOrigin, canonicalSdk]);

      // Equal-length but reordered originalRepos must also be repaired by repo identity.
      const reorderedDir = path.join(fakeRoot, 'billing');
      await fs.mkdir(reorderedDir, { recursive: true });
      const canonicalBilling = await fs.realpath(reorderedDir);
      const swappedManifest: Feature = {
        ...repaired,
        repos: [apiWorktree, path.join(workspacePath, 'web')],
        originalRepos: [webOrigin, apiOrigin],
      };
      await fs.writeFile(path.join(workspacePath, PRIMARY_MANIFEST_FILE), JSON.stringify(swappedManifest), 'utf-8');
      await addRepoToWorkspace(workspacePath, reorderedDir);
      const afterSwap = JSON.parse(await fs.readFile(path.join(workspacePath, PRIMARY_MANIFEST_FILE), 'utf-8'));
      expect(afterSwap.originalRepos).toEqual([apiOrigin, webOrigin, canonicalBilling]);

      // In-place legacy manifest with two same-basename repos swapped in originalRepos:
      // canonical identity (repos[i]) must win rather than basename matching.
      const inPlaceExtra = path.join(fakeRoot, 'payments');
      await fs.mkdir(inPlaceExtra, { recursive: true });
      const canonicalPayments = await fs.realpath(inPlaceExtra);
      const inPlaceSwapped: Feature = {
        ...repaired,
        mode: 'in-place',
        repos: ['/src/a/api', '/src/b/api'],
        originalRepos: ['/src/b/api', '/src/a/api'],
      };
      await fs.writeFile(path.join(workspacePath, PRIMARY_MANIFEST_FILE), JSON.stringify(inPlaceSwapped), 'utf-8');
      await addRepoToWorkspace(workspacePath, inPlaceExtra);
      const afterInPlace = JSON.parse(await fs.readFile(path.join(workspacePath, PRIMARY_MANIFEST_FILE), 'utf-8'));
      expect(afterInPlace.originalRepos).toEqual(['/src/a/api', '/src/b/api', canonicalPayments]);
    } finally {
      await fs.rm(fakeRoot, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('serializes concurrent addRepoToWorkspace calls and preserves originalRepos alignment on legacy manifests', async () => {
    const fakeRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cs-addrepo-conc-'));
    const webDir = path.join(fakeRoot, 'web');
    const sdkDir = path.join(fakeRoot, 'sdk');
    await fs.mkdir(webDir, { recursive: true });
    await fs.mkdir(sdkDir, { recursive: true });
    const canonicalWeb = await fs.realpath(webDir);
    const canonicalSdk = await fs.realpath(sdkDir);

    try {
      vi.mocked(execa).mockImplementation(async (_cmd: any, args: any, opts: any) => {
        if (Array.isArray(args) && args.includes('--show-toplevel')) {
          return { exitCode: 0, stdout: String(opts?.cwd ?? '') } as any;
        }
        return { exitCode: 0, stdout: '' } as any;
      });
      vi.mocked(worktree.createWorktree).mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 25));
        return { createdBranch: true };
      });

      // Legacy in-place manifest with no originalRepos field yet.
      const legacyManifest: Feature = {
        id: 'legacy-ws',
        mode: 'in-place',
        branchName: 'legacy-ws',
        description: 'legacy',
        repos: ['/src/api'],
        assistants: ['claude'],
        workspacePath,
        createdAt: '2026-07-04T00:00:00.000Z',
      };
      await fs.writeFile(path.join(workspacePath, PRIMARY_MANIFEST_FILE), JSON.stringify(legacyManifest), 'utf-8');

      await Promise.all([
        addRepoToWorkspace(workspacePath, webDir),
        addRepoToWorkspace(workspacePath, sdkDir),
      ]);

      const finalManifest = JSON.parse(
        await fs.readFile(path.join(workspacePath, PRIMARY_MANIFEST_FILE), 'utf-8'),
      );
      expect(finalManifest.repos).toHaveLength(3);
      expect(finalManifest.originalRepos).toHaveLength(3);
      expect(finalManifest.originalRepos[0]).toBe('/src/api');
      expect(new Set(finalManifest.originalRepos.slice(1))).toEqual(new Set([canonicalWeb, canonicalSdk]));
    } finally {
      await fs.rm(fakeRoot, { recursive: true, force: true }).catch(() => {});
    }
  });
});

