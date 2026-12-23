import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execa } from 'execa';

import { addRepoToWorkspace } from '../../workspaces/create.js';
import { PRIMARY_MANIFEST_FILE } from '../../utils/constants.js';
import * as generators from '../../generators/index.js';
import type { Feature } from '../../types.js';

describe('addRepoToWorkspace real git index rollback', () => {
  let root: string;
  let workspacePath: string;
  let repoPath: string;

  async function git(cwd: string, ...args: string[]): Promise<string> {
    const res = await execa('git', args, { cwd });
    return res.stdout.trim();
  }

  beforeEach(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cs-addrepo-idx-')));
    workspacePath = path.join(root, 'ws');
    repoPath = path.join(root, 'ledger-sdk');
    await fs.mkdir(workspacePath, { recursive: true });
    await fs.mkdir(repoPath, { recursive: true });

    // Real git repo to attach
    await git(repoPath, 'init', '-b', 'main');
    await git(repoPath, 'config', 'user.name', 'Test User');
    await git(repoPath, 'config', 'user.email', 'test@example.com');
    await fs.writeFile(path.join(repoPath, 'README.md'), '# sdk\n', 'utf8');
    await git(repoPath, 'add', 'README.md');
    await git(repoPath, 'commit', '-m', 'init');

    // Real git-initialized workspace with an initial committed manifest + AGENTS.md + lock
    await git(workspacePath, 'init', '-b', 'main');
    await git(workspacePath, 'config', 'user.name', 'Test User');
    await git(workspacePath, 'config', 'user.email', 'test@example.com');
    const manifest: Feature = {
      id: 'ws',
      mode: 'in-place',
      branchName: 'ws',
      description: 'real git index test',
      repos: [],
      originalRepos: [],
      assistants: ['claude'],
      workspacePath,
      createdAt: '2026-12-06T00:00:00.000Z',
    };
    await fs.writeFile(path.join(workspacePath, PRIMARY_MANIFEST_FILE), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    await fs.writeFile(path.join(workspacePath, 'AGENTS.md'), '# Original AGENTS\n', 'utf8');
    await fs.writeFile(path.join(workspacePath, 'contextspace.lock'), '{"version":1,"orig":true}\n', 'utf8');
    await git(workspacePath, 'add', PRIMARY_MANIFEST_FILE, 'AGENTS.md', 'contextspace.lock');
    await git(workspacePath, 'commit', '-m', 'initial workspace');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(root, { recursive: true, force: true });
  });

  it('restores the real git staging index and working files when artifact commit fails after staging', async () => {
    vi.spyOn(generators, 'generateContextFiles').mockImplementationOnce(async () => {
      await fs.writeFile(path.join(workspacePath, 'AGENTS.md'), '# New AGENTS with ledger-sdk\n', 'utf8');
      await fs.writeFile(path.join(workspacePath, 'contextspace.lock'), '{"version":1,"orig":false}\n', 'utf8');
      // Stage the updated files just like commitWorkspaceArtifacts does right before git commit fails.
      await git(workspacePath, 'add', PRIMARY_MANIFEST_FILE, 'AGENTS.md', 'contextspace.lock');
      throw new Error('commit hook rejected commit');
    });

    await expect(addRepoToWorkspace(workspacePath, repoPath)).rejects.toThrow(/commit hook rejected commit/);

    // Working tree files restored
    expect(await fs.readFile(path.join(workspacePath, 'AGENTS.md'), 'utf8')).toBe('# Original AGENTS\n');
    expect(await fs.readFile(path.join(workspacePath, 'contextspace.lock'), 'utf8')).toBe('{"version":1,"orig":true}\n');
    const restoredManifest = JSON.parse(await fs.readFile(path.join(workspacePath, PRIMARY_MANIFEST_FILE), 'utf8'));
    expect(restoredManifest.repos).toEqual([]);
    expect(restoredManifest.originalRepos).toEqual([]);

    // Real git index is completely clean — none of the failed add's staged artifacts remain staged!
    const stagedFiles = await git(workspacePath, 'diff', '--cached', '--name-only');
    expect(stagedFiles).toBe('');
  });
});
