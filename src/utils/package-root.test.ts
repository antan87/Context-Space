import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { findPackageRoot } from './package-root.js';
import { resourcePathCandidates } from './resources.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe('findPackageRoot', () => {
  it('resolves the same repository root from src/, dist/ nested files, and a top-level dist/ bundle', () => {
    const fromSrc = findPackageRoot(import.meta.url);
    const fromNestedDist = findPackageRoot(pathToFileURL(path.join(fromSrc, 'dist', 'core', 'app', 'workspace-tools.js')).href);
    const fromBundle = findPackageRoot(pathToFileURL(path.join(fromSrc, 'dist', 'desktop-server.bundle.js')).href);

    expect(fromNestedDist).toBe(fromSrc);
    expect(fromBundle).toBe(fromSrc);
  });

  it('falls back to fallbackUpLevels when no package.json exists within 6 parent directories', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'pkg-root-test-'));
    tempDirs.push(tmp);
    const deep = path.join(tmp, 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'mod.js');
    expect(findPackageRoot(pathToFileURL(deep).href, 2)).toBe(path.resolve(path.dirname(deep), '..', '..'));
  });
});

describe('resourcePathCandidates', () => {
  it('includes package resources and static-resources candidates for a top-level dist/ bundle', () => {
    const repoRoot = findPackageRoot(import.meta.url);
    const distDir = path.join(repoRoot, 'dist');
    const candidates = resourcePathCandidates(distDir, 'skills');

    expect(candidates).toContain(path.join(repoRoot, 'resources', 'skills'));
    expect(candidates).toContain(path.join(distDir, 'static-resources', 'skills'));
  });
});
