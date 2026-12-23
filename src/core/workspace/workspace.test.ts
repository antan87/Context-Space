import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import { saveFeatureConfig, loadFeatureConfig, loadWorkspaceManifest } from './workspace.js';
import type { Feature } from '../../types.js';

vi.mock('node:fs/promises');

import { PRIMARY_MANIFEST_FILE, LEGACY_MANIFEST_FILE } from '../../utils/constants.js';

describe('feature manifest persistence (A1.6)', () => {
  const workspacePath = path.resolve('/mock/workspaces/feat');
  const manifestPath = path.join(workspacePath, PRIMARY_MANIFEST_FILE);
  const legacyManifestPath = path.join(workspacePath, LEGACY_MANIFEST_FILE);

  const feature: Feature = {
    id: 'feat',
    flowType: 'epic',
    branchName: 'feat',
    description: 'test',
    repos: [path.join(workspacePath, 'repo-1')],
    originalRepos: [path.resolve('/dev/repo-1')],
    assistants: ['claude'],
    workspacePath,
  } as any;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('writes the manifest directly to the workspace root, not via an adapter, atomically', async () => {
    vi.mocked(fs.mkdir).mockResolvedValue(undefined as any);
    vi.mocked(fs.writeFile).mockResolvedValue(undefined);
    vi.mocked(fs.rename).mockResolvedValue(undefined);

    await saveFeatureConfig(workspacePath, feature);

    expect(fs.writeFile).toHaveBeenCalledTimes(1);
    const [writtenPath, contents] = vi.mocked(fs.writeFile).mock.calls[0]!;
    // Written beside the manifest, then renamed over it: never a torn file.
    expect(String(writtenPath).startsWith(`${manifestPath}.tmp-`)).toBe(true);
    expect(fs.rename).toHaveBeenCalledWith(writtenPath, manifestPath);
    // Plain JSON — no YAML frontmatter that would break JSON.parse.
    expect(String(contents).trimStart().startsWith('{')).toBe(true);
    expect(JSON.parse(String(contents)).id).toBe('feat');
    expect(JSON.parse(String(contents)).flowType).toBe('epic');
  });

  it('loads the manifest from the workspace root', async () => {
    vi.mocked(fs.readFile).mockImplementation(async (p: any) => {
      if (p === manifestPath) return JSON.stringify(feature);
      throw new Error('ENOENT');
    });

    const loaded = await loadFeatureConfig(workspacePath);
    expect(loaded?.id).toBe('feat');
    expect(loaded?.flowType).toBe('epic');
  });

  it('loads legacy nexusflow.json when contextspace.json is absent', async () => {
    vi.mocked(fs.readFile).mockImplementation(async (p: any) => {
      if (p === legacyManifestPath) return JSON.stringify(feature);
      throw new Error('ENOENT');
    });

    const loaded = await loadWorkspaceManifest(workspacePath);
    expect(loaded?.id).toBe('feat');
  });

  it('loads an exact workspace manifest without searching parent directories', async () => {
    vi.mocked(fs.readFile).mockImplementation(async (p: any) => {
      if (p === path.join(path.dirname(workspacePath), PRIMARY_MANIFEST_FILE)) {
        return JSON.stringify({ ...feature, workspacePath: path.dirname(workspacePath) });
      }
      throw new Error('ENOENT');
    });

    await expect(loadWorkspaceManifest(workspacePath)).resolves.toBeNull();
    expect(fs.readFile).toHaveBeenCalledWith(manifestPath, 'utf-8');
  });
});
