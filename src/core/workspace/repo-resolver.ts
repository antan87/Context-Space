/**
 * @module core/workspace/repo-resolver
 * Resolves repository arguments passed as absolute paths, relative paths, or bare names
 * (matched under `devDir` or via scanned repositories), validating each target is a real
 * Git repository root and deduplicating symlink / case aliases.
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { scanForRepos } from './scanner.js';
import { assertPathWithin } from '../../utils/fs-safety.js';
import type { Feature, RepoInfo } from '../../types.js';
import { assertGitRepoRoot, canonicalizePath, pathIdentityKey } from '../../utils/git.js';

async function isDirectory(target: string): Promise<boolean> {
  try {
    return (await fs.stat(target)).isDirectory();
  } catch {
    return false;
  }
}

function isExplicitRelative(spec: string): boolean {
  return spec === '.'
    || spec === '..'
    || spec.startsWith('./')
    || spec.startsWith('../')
    || spec.startsWith('.\\')
    || spec.startsWith('..\\');
}

function repoNameKey(repoPath: string): string {
  return path.basename(repoPath).toLowerCase();
}

export interface ResolveRepoSpecOptions {
  devDir: string;
  scanDepth?: number;
  cwd?: string;
  /** Optional pre-scanned repos list to avoid repeated directory walks. */
  scannedRepos?: RepoInfo[];
  /** Whether to check `<cwd>/<spec>` for bare names (true for CLI, false for MCP). */
  allowCwdFallback?: boolean;
}

/**
 * Resolves a user-supplied repository path or name to a validated canonical Git repository root.
 * Order for non-absolute specs:
 * 1. Explicit relative path (`./foo`, `../bar`, `.`) against `cwd` (allows external paths)
 * 2. Direct child/subpath contained inside `devDir` (`<devDir>/<spec>`)
 * 3. Git repository root at `<cwd>/<spec>` (when `allowCwdFallback !== false`)
 * 4. Unique match by directory name (or `devDir`-relative path) among scanned repos in `devDir`
 */
export async function resolveRepoSpec(
  rawSpec: string,
  options: ResolveRepoSpecOptions,
): Promise<{ path: string; scannedRepos?: RepoInfo[] }> {
  if (!rawSpec || !rawSpec.trim()) {
    throw new Error('Repository name or path cannot be empty.');
  }

  const cwd = options.cwd ?? process.cwd();
  // Preserve exact absolute paths (including trailing spaces, which are valid POSIX directory names).
  if (path.isAbsolute(rawSpec)) {
    const canonical = await assertGitRepoRoot(rawSpec);
    return { path: canonical, scannedRepos: options.scannedRepos };
  }

  const spec = rawSpec.trim();
  if (path.isAbsolute(spec)) {
    const canonical = await assertGitRepoRoot(spec);
    return { path: canonical, scannedRepos: options.scannedRepos };
  }

  if (isExplicitRelative(spec)) {
    const resolved = path.resolve(cwd, spec);
    const canonical = await assertGitRepoRoot(resolved);
    return { path: canonical, scannedRepos: options.scannedRepos };
  }

  const resolvedDevDir = path.resolve(options.devDir);
  const canonicalDevDir = await canonicalizePath(resolvedDevDir);
  const underDevDir = assertPathWithin(resolvedDevDir, path.resolve(resolvedDevDir, spec));

  let devDirValidationError: Error | null = null;
  if (await isDirectory(underDevDir)) {
    let canonical: string | null = null;
    try {
      canonical = await assertGitRepoRoot(underDevDir);
    } catch (error) {
      devDirValidationError = error instanceof Error ? error : new Error(String(error));
    }
    if (canonical !== null) {
      assertPathWithin(canonicalDevDir, canonical);
      return { path: canonical, scannedRepos: options.scannedRepos };
    }
  }

  if (options.allowCwdFallback !== false) {
    const underCwd = path.resolve(cwd, spec);
    if (await isDirectory(underCwd)) {
      try {
        const canonical = await assertGitRepoRoot(underCwd);
        return { path: canonical, scannedRepos: options.scannedRepos };
      } catch {
        // Not a git repo root at cwd/<spec>; continue searching devDir.
      }
    }
  }

  const scanned = options.scannedRepos ?? await scanForRepos(options.devDir, options.scanDepth ?? 2);
  const normalizedSpec = spec.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const exact = scanned.filter((repo) => {
    if (repo.name === spec) return true;
    const rel = path.relative(resolvedDevDir, path.resolve(repo.path)).replace(/\\/g, '/');
    return rel === normalizedSpec;
  });
  const matches = exact.length > 0
    ? exact
    : scanned.filter((repo) => {
        if (repo.name.toLowerCase() === spec.toLowerCase()) return true;
        const rel = path.relative(resolvedDevDir, path.resolve(repo.path)).replace(/\\/g, '/');
        return rel.toLowerCase() === normalizedSpec.toLowerCase();
      });

  if (matches.length === 1) {
    const canonical = await assertGitRepoRoot(matches[0]!.path);
    assertPathWithin(canonicalDevDir, canonical);
    return { path: canonical, scannedRepos: scanned };
  }
  if (matches.length > 1) {
    const listed = matches.map((m) => `  - ${m.path}`).join('\n');
    throw new Error(`Multiple repositories match "${spec}". Pass the full path instead:\n${listed}`);
  }

  if (devDirValidationError) {
    throw devDirValidationError;
  }

  throw new Error(
    `Repository "${spec}" was not found in ${options.devDir}. Pass a full path or a repository name from your repos folder.`,
  );
}

/**
 * Validates that every path is a real Git repository root, collapses symlink / case aliases
 * pointing to the same repository, and rejects distinct repositories that share a basename.
 */
export async function validateAndDedupeRepoPaths(repoPaths: string[]): Promise<string[]> {
  const uniquePaths: string[] = [];
  const seenIdentity = new Set<string>();
  const seenNames = new Map<string, string>();

  for (const rawPath of repoPaths) {
    const canonical = await assertGitRepoRoot(rawPath);
    const idKey = pathIdentityKey(canonical);
    if (seenIdentity.has(idKey)) continue;

    const nameKey = repoNameKey(canonical);
    const existingForName = seenNames.get(nameKey);
    if (existingForName) {
      throw new Error(
        `Duplicate repository name "${path.basename(canonical)}": "${existingForName}" and "${canonical}" cannot both be added to the same workspace.`,
      );
    }

    seenIdentity.add(idKey);
    seenNames.set(nameKey, canonical);
    uniquePaths.push(canonical);
  }

  return uniquePaths;
}

/**
 * Resolves a list of repo names/paths using {@link resolveRepoSpec}, collapses canonical
 * duplicates (including symlink and case aliases), and rejects distinct repos with the same name.
 */
export async function resolveAndDedupeRepoSpecs(
  specs: string[],
  options: ResolveRepoSpecOptions,
): Promise<{ paths: string[]; scannedRepos?: RepoInfo[] }> {
  const uniquePaths: string[] = [];
  const seenIdentity = new Set<string>();
  const seenNames = new Map<string, string>();
  let scannedCache = options.scannedRepos;

  for (const spec of specs) {
    const resolved = await resolveRepoSpec(spec, {
      ...options,
      scannedRepos: scannedCache,
    });
    scannedCache = resolved.scannedRepos;

    const idKey = pathIdentityKey(resolved.path);
    if (seenIdentity.has(idKey)) continue;

    const nameKey = repoNameKey(resolved.path);
    const existingForName = seenNames.get(nameKey);
    if (existingForName) {
      throw new Error(
        `Duplicate repository name "${path.basename(resolved.path)}": "${existingForName}" and "${resolved.path}" cannot both be added to the same workspace.`,
      );
    }

    seenIdentity.add(idKey);
    seenNames.set(nameKey, resolved.path);
    uniquePaths.push(resolved.path);
  }

  return { paths: uniquePaths, scannedRepos: scannedCache };
}

/**
 * Returns scanned repos that `addRepoToWorkspace` can actually attach to `feature`:
 * excludes repos matching any attached repo by canonical path (including symlinks,
 * case aliases, and legacy manifests without `originalRepos`) OR colliding by basename.
 */
export async function filterEligibleRepos<T extends Pick<RepoInfo, 'path'>>(
  scanned: T[],
  feature: Pick<Feature, 'repos' | 'originalRepos'>,
): Promise<T[]> {
  const existingPaths = [...(feature.originalRepos ?? []), ...(feature.repos ?? [])];
  const existingKeys = new Set<string>();
  const existingNames = new Set<string>();

  for (const p of existingPaths) {
    existingNames.add(path.basename(p).toLowerCase());
    existingKeys.add(pathIdentityKey(await canonicalizePath(p)));
  }

  const eligible: T[] = [];
  for (const repo of scanned) {
    if (existingNames.has(path.basename(repo.path).toLowerCase())) continue;
    const key = pathIdentityKey(await canonicalizePath(repo.path));
    if (existingKeys.has(key)) continue;
    eligible.push(repo);
  }
  return eligible;
}
