/**
 * @module core/workspace/workspace
 * Finds a workspace, and reads and saves the file that describes it (`contextspace.json`). Nearly every part needs this,
 * so it uses little itself: making, changing and removing workspaces is in `src/workspaces`.
 */

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import type { Feature, RepoInfo } from '../../types.js';
import { assertWorkspaceActive } from './archive-guard.js';
import { normalizeFeature } from '../../utils/feature.js';
import { detectDefaultBranch, MAX_WORKSPACE_ID_SEGMENTS } from '../../utils/git.js';
import { LEGACY_MANIFEST_FILE, PRIMARY_MANIFEST_FILE } from '../../utils/constants.js';
import { createConcurrencyLimiter } from '../../utils/concurrency.js';
import { atomicWriteFile } from '../../utils/fs-safety.js';

/** Name of the per-workspace manifest file. */
const MANIFEST_FILE = PRIMARY_MANIFEST_FILE;

/** Maximum directories scanned concurrently while discovering workspaces. */
export const LIST_WORKSPACES_CONCURRENCY = 16;

/**
 * Lists all existing workspaces by reading `nexusflow.json` manifests from
 * each subdirectory of {@link workspacesDir}, preserving depth-first folder order.
 *
 * Directories that do not contain a valid manifest are silently skipped.
 *
 * @param workspacesDir - The root workspaces directory.
 * @returns An array of {@link Feature} objects for each discovered workspace.
 */
export async function listWorkspaces(
  workspacesDir: string,
): Promise<Feature[]> {
  const limit = createConcurrencyLimiter(LIST_WORKSPACES_CONCURRENCY);

  async function scan(dir: string, depth: number): Promise<Feature[]> {
    if (depth > MAX_WORKSPACE_ID_SEGMENTS + 1) return [];

    // Release the concurrency slot before recursing so nested folders can never deadlock.
    const step = await limit(async () => {
      let entries: import('node:fs').Dirent[];
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return { feature: null as Feature | null, subdirs: [] as string[] };
      }

      // Check if current directory contains a contextspace.json or legacy nexusflow.json manifest
      const hasManifest = entries.some(
        (e) => e.isFile() && (e.name === PRIMARY_MANIFEST_FILE || e.name === LEGACY_MANIFEST_FILE),
      );
      if (hasManifest) {
        const loaded = await loadFeatureConfig(dir);
        if (loaded) {
          return { feature: loaded, subdirs: [] as string[] }; // Workspaces do not nest.
        }
      }

      if (depth > MAX_WORKSPACE_ID_SEGMENTS) return { feature: null as Feature | null, subdirs: [] as string[] };
      const subdirs: string[] = [];
      for (const entry of entries) {
        if (entry.isDirectory()) subdirs.push(path.join(dir, entry.name));
      }
      return { feature: null as Feature | null, subdirs };
    });

    if (step.feature) return [step.feature];
    if (step.subdirs.length === 0) return [];
    const nested = await Promise.all(step.subdirs.map((subdir) => scan(subdir, depth + 1)));
    return nested.flat();
  }

  return scan(workspacesDir, 1);
}

/**
 * Saves a {@link Feature} as `contextspace.json` inside the given workspace.
 *
 * @param workspacePath - Absolute path to the workspace directory.
 * @param feature       - The feature definition to persist.
 */
export async function saveFeatureConfig(
  workspacePath: string,
  feature: Feature,
): Promise<void> {
  const data = JSON.stringify(feature, null, 2) + '\n';
  // The manifest is workspace-structural: it must live at the workspace root
  // (where listWorkspaces scans and the git-worktree container lives),
  // independent of the storage adapter. Routing it through an adapter would
  // send it to a vault, invisible to the scan.
  // Atomic: an interrupted write (archive, isolate) must not leave a torn manifest.
  await atomicWriteFile(path.join(workspacePath, MANIFEST_FILE), data);
}

/**
 * Loads a {@link Feature} from the manifest inside a workspace directory.
 *
 * @param workspacePath - Absolute path to the workspace directory.
 * @returns The loaded feature, or `null` if the manifest doesn't exist or is
 *          invalid.
 */
export async function loadFeatureConfig(
  workspacePath: string,
): Promise<Feature | null> {
  const localFeature = await loadWorkspaceManifest(workspacePath);
  if (localFeature) return localFeature;

  const featureId = path.basename(workspacePath);

  // 2. Legacy fallback: manifests written into the central vault before the
  //    manifest was pinned to the workspace root.
  const vaultManifest = path.join(os.homedir(), '.contextspace', 'vault', featureId, MANIFEST_FILE);
  try {
    const raw = await fs.readFile(vaultManifest, 'utf-8');
    return normalizeFeature(JSON.parse(raw) as Feature);
  } catch {}

  const legacyVaultManifest = path.join(os.homedir(), '.nexusflow', 'vault', featureId, LEGACY_MANIFEST_FILE);
  try {
    const raw = await fs.readFile(legacyVaultManifest, 'utf-8');
    return normalizeFeature(JSON.parse(raw) as Feature);
  } catch {}

  // 3. Traverse parent directories
  const rootDir = await findWorkspaceRoot(workspacePath);
  if (rootDir && rootDir !== workspacePath) {
    return loadFeatureConfig(rootDir);
  }

  return null;
}

/**
 * Load only the manifest stored directly in the supplied workspace root.
 * Unlike loadFeatureConfig, this never searches a vault or parent directory,
 * so it is suitable for boundaries that can launch local processes.
 */
export async function loadWorkspaceManifest(
  workspacePath: string,
): Promise<Feature | null> {
  let manifestPath = path.join(workspacePath, PRIMARY_MANIFEST_FILE);
  let raw: string | null = null;
  try {
    raw = await fs.readFile(manifestPath, 'utf-8');
  } catch {
    manifestPath = path.join(workspacePath, LEGACY_MANIFEST_FILE);
    try {
      raw = await fs.readFile(manifestPath, 'utf-8');
    } catch {
      return null;
    }
  }

  try {
    const feature = JSON.parse(raw) as Feature;
    if (!feature.createdAt) {
      try {
        const st = await fs.stat(manifestPath);
        feature.createdAt = (st.birthtime && st.birthtime.getTime() > 0 ? st.birthtime : st.mtime).toISOString();
      } catch {
        feature.createdAt = new Date(0).toISOString();
      }
    }
    return normalizeFeature(feature);
  } catch {
    return null;
  }
}

/**
 * Traverses up parent directories to find a directory containing `contextspace.json` or `nexusflow.json`.
 *
 * @param startPath - Path to start searching from.
 * @returns Absolute path to the workspace root directory, or null if not found.
 */
export async function findWorkspaceRoot(startPath: string): Promise<string | null> {
  let current = path.resolve(startPath);
  while (true) {
    const primary = path.join(current, PRIMARY_MANIFEST_FILE);
    const legacy = path.join(current, LEGACY_MANIFEST_FILE);
    try {
      await fs.access(primary);
      return current;
    } catch {
      try {
        await fs.access(legacy);
        return current;
      } catch {
        const parent = path.dirname(current);
        if (parent === current) {
          break; // Reached root directory
        }
        current = parent;
      }
    }
  }
  return null;
}

/**
 * Resolves a repo path to a full RepoInfo object.
 *
 * @param repoPath - Absolute path to the original repository.
 */
export async function resolveRepoInfo(repoPath: string): Promise<RepoInfo> {
  const defaultBranch = await detectDefaultBranch(repoPath);
  return {
    name: path.basename(repoPath),
    path: repoPath,
    defaultBranch,
  };
}

/**
 * Resolves a list of repo paths to RepoInfo objects, detecting each repo's
 * real default branch. Prefer this over hardcoding `main`, which breaks diff
 * context generation for `master`-based repos.
 */
export async function resolveRepoInfos(repoPaths: string[]): Promise<RepoInfo[]> {
  return Promise.all(repoPaths.map((r) => resolveRepoInfo(r)));
}

/** Loads the manifest and applies {@link assertWorkspaceActive}. A missing manifest is left to the caller. */
export async function assertWorkspacePathActive(workspacePath: string, operation: string): Promise<void> {
  assertWorkspaceActive(await loadFeatureConfig(workspacePath), operation);
}
