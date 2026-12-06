import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execa } from 'execa';

import {
  resolveAndDedupeRepoSpecs,
  resolveRepoSpec,
  validateAndDedupeRepoPaths,
} from './repo-resolver.js';

describe('resolveRepoSpec & resolveAndDedupeRepoSpecs', () => {
  let root: string;
  let devDir: string;

  async function initRepo(target: string): Promise<string> {
    await fs.mkdir(target, { recursive: true });
    await execa('git', ['init'], { cwd: target });
    return fs.realpath(target);
  }

  beforeEach(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cs-repo-resolver-')));
    devDir = path.join(root, 'dev');
    await fs.mkdir(devDir, { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('resolves direct devDir child, nested repo by basename, and absolute/relative paths', async () => {
    const direct = await initRepo(path.join(devDir, 'ledger-api'));
    const nested = await initRepo(path.join(devDir, 'team', 'ledger-sdk'));
    const external = await initRepo(path.join(root, 'external-repo'));

    expect((await resolveRepoSpec('ledger-api', { devDir, scanDepth: 2 })).path).toBe(direct);
    expect((await resolveRepoSpec('ledger-sdk', { devDir, scanDepth: 2 })).path).toBe(nested);
    expect((await resolveRepoSpec('team/ledger-sdk', { devDir, scanDepth: 2 })).path).toBe(nested);
    expect((await resolveRepoSpec('LEDGER-SDK', { devDir, scanDepth: 2 })).path).toBe(nested);
    expect((await resolveRepoSpec(external, { devDir, scanDepth: 2 })).path).toBe(external);
    expect((await resolveRepoSpec('./external-repo', { devDir, cwd: root, scanDepth: 2 })).path).toBe(external);

    if (process.platform !== 'win32') {
      const trailingSpace = await initRepo(path.join(devDir, 'repo-trailing '));
      expect((await resolveRepoSpec(trailingSpace, { devDir, scanDepth: 2 })).path).toBe(trailingSpace);
    }
  });

  it('rejects plain non-git directories and subdirectories nested inside a git checkout', async () => {
    const plainDir = path.join(devDir, 'not-a-repo');
    await fs.mkdir(plainDir, { recursive: true });

    const repo = await initRepo(path.join(devDir, 'ledger-api'));
    const subDir = path.join(repo, 'packages', 'core');
    await fs.mkdir(subDir, { recursive: true });

    await expect(resolveRepoSpec('not-a-repo', { devDir, scanDepth: 2 })).rejects.toThrow(/not a git repository/i);
    await expect(resolveRepoSpec(plainDir, { devDir, scanDepth: 2 })).rejects.toThrow(/not a git repository/i);
    await expect(resolveRepoSpec('ledger-api/packages/core', { devDir, scanDepth: 2 })).rejects.toThrow(/inside another git repository/i);
    await expect(resolveRepoSpec(subDir, { devDir, scanDepth: 2 })).rejects.toThrow(/inside another git repository/i);
  });

  it('enforces containment for implicit devDir lookups while still allowing explicit external paths', async () => {
    const external = await initRepo(path.join(root, 'outside-repo'));
    await expect(resolveRepoSpec('foo/../../outside-repo', { devDir, scanDepth: 2 })).rejects.toThrow(/outside the allowed root/i);

    if (process.platform !== 'win32') {
      const linkInsideDev = path.join(devDir, 'linked-outside');
      await fs.symlink(external, linkInsideDev);
      await expect(resolveRepoSpec('linked-outside', { devDir, scanDepth: 2 })).rejects.toThrow(/outside the allowed root/i);
    }

    expect((await resolveRepoSpec('../outside-repo', { devDir, cwd: devDir, scanDepth: 2 })).path).toBe(external);
  });

  it('collapses duplicate specs and symlink aliases, and rejects distinct repos sharing a basename', async () => {
    const apiA = await initRepo(path.join(devDir, 'team-a', 'api'));
    const apiB = await initRepo(path.join(devDir, 'team-b', 'api'));

    const specs = [apiA, apiA];
    if (process.platform !== 'win32') {
      const alias = path.join(root, 'api-alias');
      await fs.symlink(apiA, alias);
      specs.push(alias);
    }

    const deduped = await resolveAndDedupeRepoSpecs(specs, { devDir, scanDepth: 2 });
    expect(deduped.paths).toEqual([apiA]);

    await expect(resolveAndDedupeRepoSpecs([apiA, apiB], { devDir, scanDepth: 2 })).rejects.toThrow(/Duplicate repository name "api"/);
    await expect(validateAndDedupeRepoPaths([apiA, apiB])).rejects.toThrow(/Duplicate repository name "api"/);
  });

  it('reports ambiguity when two scanned repos share a basename and fails clearly when missing', async () => {
    await initRepo(path.join(devDir, 'org-a', 'shared'));
    await initRepo(path.join(devDir, 'org-b', 'shared'));

    await expect(resolveRepoSpec('shared', { devDir, scanDepth: 2 })).rejects.toThrow(/Multiple repositories match "shared"/);
    await expect(resolveRepoSpec('does-not-exist', { devDir, scanDepth: 2 })).rejects.toThrow(/was not found/);
  });
});
