import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { refreshCommand } from './refresh.js';
import { refreshWorkspace } from '../workspaces/refresh.js';
import { loadFeatureConfig } from '../core/workspace/workspace.js';
import { reconcileWorkspaceResources } from '../resources/materializer.js';

vi.mock('../workspaces/refresh.js', () => ({ refreshWorkspace: vi.fn() }));
vi.mock('../core/workspace/workspace.js', () => ({ loadFeatureConfig: vi.fn() }));

describe('refresh command exit status', () => {
  let workspace: string;
  const originalExitCode = process.exitCode;

  beforeEach(async () => {
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'refresh-command-'));
    vi.mocked(loadFeatureConfig).mockResolvedValue({
      id: 'test', branchName: 'test', description: 'Refresh test', repos: [],
      assistants: ['claude'], workspacePath: workspace, createdAt: new Date().toISOString(),
    });
    process.exitCode = undefined;
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(async () => {
    process.exitCode = originalExitCode;
    vi.restoreAllMocks();
    await fs.rm(workspace, { recursive: true, force: true });
  });

  it('sets a failing exit code when refresh throws', async () => {
    vi.mocked(refreshWorkspace).mockRejectedValueOnce(new Error('Cannot write the workspace.'));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    await refreshCommand({}, workspace);

    expect(error).toHaveBeenCalledWith(expect.stringContaining('Failed to refresh: Cannot write the workspace.'));
    expect(process.exitCode).toBe(1);
  });

  it('keeps a successful exit code when the only selected skill is skipped', async () => {
    const sourcePath = path.join(workspace, 'source');
    await fs.mkdir(sourcePath);
    await fs.writeFile(path.join(sourcePath, 'SKILL.md'), '---\nname: stray\ndescription: Test skill\n---\n# Skill\n');
    await fs.writeFile(path.join(sourcePath, 'README.md'), '# Move me');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(refreshWorkspace).mockImplementationOnce(async (workspacePath) => {
      await reconcileWorkspaceResources(workspacePath, ['claude'], [{
        id: 'stray', name: 'stray', category: 'general', description: 'Test skill',
        content: '# Skill', custom: true, sourcePath,
      }], []);
      return { workspacePath, analyzedRepos: [], reusedRepos: [], refreshedHandoff: false };
    });

    await refreshCommand({}, workspace);

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Skipped skill "stray"'));
    expect(process.exitCode ?? 0).toBe(0);
  });
});
