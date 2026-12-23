/**
 * @module core/workspace
 * Creates and manages NexusFlow workspaces — directories that group
 * worktrees for a multi-repo feature together with a `nexusflow.json`
 * manifest.
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { execa } from 'execa';

import type { Feature, RepoInfo, RepoSelection, WorkspaceContext } from '../types.js';
import { isInPlace, normalizeFeature } from '../utils/feature.js';
import { createWorktree, removeWorktree } from './worktree.js';
import { syncWorkspaceWorktreeSkills } from './worktree-skills.js';
import {
  assertGitRepoRoot,
  canonicalizePath,
  detectDefaultBranch,
  MAX_WORKSPACE_ID_SEGMENTS,
  pathIdentityKey,
} from '../utils/git.js';
import { fastForwardRepos } from '../utils/repo-freshness.js';
import { analyzeAllRepos } from '../analyzers/index.js';
import { generateContextFiles } from '../generators/index.js';
import {
  baseFileExists,
  deleteWorkspaceFile,
  deleteWorkspaceFiles,
  readWorkspaceFile,
  writeWorkspaceFile,
} from './storage.js';
import { GENERATION_LOCK_FILE } from './generation-lock.js';
import { PRIMARY_MANIFEST_FILE, LEGACY_MANIFEST_FILE, PRIMARY_KNOWLEDGE_FILE, BRAND_CONFIG, CLI_NAME } from '../utils/constants.js';
import {
  assertNoLinkedPathComponents,
  assertPathWithin,
  atomicWriteFile,
} from '../utils/fs-safety.js';
import { assertWorkspaceActive } from './archive-guard.js';
import { acquireLock } from '../utils/locks.js';
import { HARNESSES } from '../harnesses/registry.js';
import { migrateWorkspace, type MigrateOptions } from './plan-migrate.js';
import { readSwitch } from './workspace-db-switch.js';

/** Name of the per-workspace manifest file. */
const MANIFEST_FILE = PRIMARY_MANIFEST_FILE;

/** Exclusive claim file held inside a workspace directory while it is being created or rolled back. */
const CREATION_LOCK_FILE = '.contextspace-creating.lock';

/** Cross-process mutex filename coordinating overlapping workspace creation claims under a root. */
const ROOT_CREATE_MUTEX_FILE = '.contextspace-create.lock';

/**
 * Thrown when workspace creation is rejected BEFORE claiming or mutating the target directory
 * (occupied folder, nested under an existing/in-progress workspace, linked path, or concurrent claim).
 */
export class WorkspaceTargetConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkspaceTargetConflictError';
  }
}

async function hasWorkspaceManifest(dirPath: string): Promise<boolean> {
  for (const file of [PRIMARY_MANIFEST_FILE, LEGACY_MANIFEST_FILE]) {
    try {
      const stat = await fs.lstat(path.join(dirPath, file));
      if (stat.isFile()) return true;
    } catch {
      // Missing manifest is normal for non-workspace directories.
    }
  }
  return false;
}

async function hasWorkspaceCreationClaim(dirPath: string): Promise<boolean> {
  try {
    const stat = await fs.lstat(path.join(dirPath, CREATION_LOCK_FILE));
    return stat.isFile();
  } catch {
    return false;
  }
}

async function assertNoAncestorWorkspaceOrClaim(
  workspacePath: string,
  workspacesDir?: string,
): Promise<void> {
  const stopDir = workspacesDir ? path.resolve(workspacesDir) : null;
  let current = path.dirname(path.resolve(workspacePath));
  for (let depth = 0; depth < MAX_WORKSPACE_ID_SEGMENTS; depth++) {
    if (stopDir && pathIdentityKey(current) === pathIdentityKey(stopDir)) {
      break;
    }
    if (await hasWorkspaceCreationClaim(current)) {
      throw new WorkspaceTargetConflictError(
        `Cannot create workspace inside "${current}" because a parent workspace is currently being created there. Choose another name.`,
      );
    }
    if (await hasWorkspaceManifest(current)) {
      throw new WorkspaceTargetConflictError(
        `Cannot create workspace inside existing workspace "${current}" (workspaces cannot be nested). Choose another name.`,
      );
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
}

/**
 * Verifies that a target workspace path is strictly inside `workspacesDir`, contains no
 * symlink/junction path components below `workspacesDir`, and is not nested inside an
 * existing or in-progress workspace.
 */
export async function assertSafeWorkspaceTarget(
  workspacesDir: string,
  workspacePath: string,
): Promise<string> {
  const root = path.resolve(workspacesDir);
  const target = assertPathWithin(root, workspacePath);
  if (pathIdentityKey(target) === pathIdentityKey(root)) {
    throw new WorkspaceTargetConflictError(
      `Workspace path "${workspacePath}" cannot be the workspaces root itself.`,
    );
  }
  try {
    await fs.lstat(root);
    await assertNoLinkedPathComponents(root, target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      throw error;
    }
  }
  await assertNoAncestorWorkspaceOrClaim(target, root);
  return target;
}

/**
 * Coordinates cross-process creation claims for overlapping paths (identical targets and
 * parent/child pairs like `team` vs `team/task`) and atomically claims `workspacePath`
 * with an exclusive lock file held through completion or rollback.
 */
async function claimWorkspaceDir(
  feature: Feature,
  workspacesDir?: string,
): Promise<{ lockPath: string; lockRoot: string }> {
  const workspacePath = path.resolve(feature.workspacePath);
  const lockRoot = workspacesDir ? path.resolve(workspacesDir) : path.dirname(workspacePath);
  try {
    await fs.mkdir(lockRoot, { recursive: true });
  } catch (error) {
    throw new WorkspaceTargetConflictError(error instanceof Error ? error.message : String(error));
  }

  let releaseRootMutex: () => Promise<void>;
  try {
    releaseRootMutex = await acquireLock(path.join(lockRoot, ROOT_CREATE_MUTEX_FILE), {
      staleMs: 60_000,
      timeoutMs: 30_000,
      timeoutMessage: 'Another workspace creation is currently claiming a target path.',
    });
  } catch (error) {
    throw new WorkspaceTargetConflictError(error instanceof Error ? error.message : String(error));
  }

  try {
    if (workspacesDir) {
      await assertSafeWorkspaceTarget(workspacesDir, workspacePath);
    } else {
      await assertNoAncestorWorkspaceOrClaim(workspacePath);
    }

    await fs.mkdir(path.dirname(workspacePath), { recursive: true });
    if (workspacesDir) {
      await assertNoLinkedPathComponents(path.resolve(workspacesDir), workspacePath);
    }

    try {
      await fs.mkdir(workspacePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST') {
        throw error;
      }
      const stat = await fs.lstat(workspacePath);
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw new WorkspaceTargetConflictError(
          `Workspace path already exists and is not a regular directory: ${workspacePath}.`,
        );
      }
      const existing = await fs.readdir(workspacePath);
      if (existing.length > 0) {
        if (await hasWorkspaceCreationClaim(workspacePath)) {
          throw new WorkspaceTargetConflictError(
            `Workspace directory is already being created: ${workspacePath}.`,
          );
        }
        if (await hasWorkspaceManifest(workspacePath)) {
          throw new WorkspaceTargetConflictError(
            `Workspace directory already exists and is not empty: ${workspacePath}. ` +
              `Remove it first (e.g. '${CLI_NAME} remove ${feature.id}') or choose another name.`,
          );
        }
        throw new WorkspaceTargetConflictError(
          `Workspace directory already exists and is not empty: ${workspacePath}. ` +
            `Choose another name (this folder may contain other files or nested workspaces).`,
        );
      }
    }

    const lockPath = path.join(workspacePath, CREATION_LOCK_FILE);
    let openedLock = false;
    try {
      const handle = await fs.open(lockPath, 'wx');
      openedLock = true;
      await handle.close();
    } catch (error) {
      if (openedLock) {
        await fs.unlink(lockPath).catch(() => {});
      }
      if ((error as NodeJS.ErrnoException)?.code === 'EEXIST') {
        throw new WorkspaceTargetConflictError(
          `Workspace directory is already being created: ${workspacePath}.`,
        );
      }
      throw error;
    }

    return { lockPath, lockRoot };
  } catch (error) {
    if (error instanceof WorkspaceTargetConflictError) throw error;
    throw new WorkspaceTargetConflictError(error instanceof Error ? error.message : String(error));
  } finally {
    await releaseRootMutex();
  }
}

/**
 * Derives the workspace directory path for a given branch name.
 *
 * @param workspacesDir - The root workspaces directory (e.g. ~/dev/workspaces).
 * @param branchName    - The feature branch name used as the workspace folder.
 * @returns Absolute path to the workspace directory.
 */
export function getWorkspacePath(
  workspacesDir: string,
  branchName: string,
): string {
  return path.join(workspacesDir, branchName);
}

/** A worktree created during {@link createWorkspace}, tracked for rollback. */
interface WorktreeRollbackAction {
  repoPath: string;
  worktreePath: string;
  /** The branch materialized in this worktree (feature branch or a per-repo override). */
  branchName: string;
  createdBranch: boolean;
}

/**
 * Best-effort rollback of a single worktree action: removes the worktree
 * (pruning on failure), and deletes the branch if this action created it.
 * Rollback failures are warned, never thrown.
 */
async function rollbackWorktreeAction(action: WorktreeRollbackAction): Promise<void> {
  try {
    await removeWorktree(action.repoPath, action.worktreePath, true);
  } catch (error) {
    console.warn(`Warning: rollback failed to remove worktree ${action.worktreePath}:`, error);
    try {
      await execa('git', ['worktree', 'prune'], { cwd: action.repoPath });
    } catch {
      // Best-effort prune.
    }
  }
  // Only delete a branch this run created — never a pre-existing one.
  if (action.createdBranch) {
    try {
      await execa('git', ['branch', '-D', action.branchName], { cwd: action.repoPath });
    } catch {
      // The branch may already be gone with its worktree; ignore.
    }
  }
}

/**
 * Best-effort rollback of a partially-created workspace: removes each worktree
 * this run added (pruning on failure), deletes only branches this run created,
 * and removes the workspace directory. Rollback failures are warned, never
 * thrown, so the caller can rethrow the original error.
 */
async function rollbackWorkspace(
  workspacePath: string,
  actions: WorktreeRollbackAction[],
  lockRoot?: string,
): Promise<void> {
  for (const action of [...actions].reverse()) {
    await rollbackWorktreeAction(action);
  }

  const removeDir = async () => {
    try {
      await fs.rm(workspacePath, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (error) {
      console.warn(
        `Warning: rollback could not fully remove ${workspacePath} — remove it manually:`,
        error,
      );
    }
  };

  if (lockRoot) {
    let release: (() => Promise<void>) | null = null;
    try {
      release = await acquireLock(path.join(lockRoot, ROOT_CREATE_MUTEX_FILE), {
        staleMs: 60_000,
        timeoutMs: 30_000,
        timeoutMessage: 'Another workspace creation is currently claiming a target path.',
      });
      await removeDir();
    } catch {
      await removeDir();
    } finally {
      await release?.();
    }
  } else {
    await removeDir();
  }
}

/**
 * Prepares the workspace directory itself: guard against clobbering, mkdir,
 * git init at the root (prevents AI assistants climbing to parent repos),
 * `.gitignore` (worktree mode only — it lists the repo subdirs), the
 * `.code-workspace` file, `.vscode/settings.json` and `.cursor/mcp.json`.
 * No git worktrees are touched here.
 */
async function scaffoldWorkspaceDir(
  feature: Feature,
  repos: RepoSelection[],
): Promise<void> {
  const workspacePath = feature.workspacePath;
  const inPlace = isInPlace(feature);

  // Initialize git repository at workspace root to prevent AI assistants (like Claude)
  // from climbing up to parent git repositories (main/master).
  try {
    await execa('git', ['init'], { cwd: workspacePath });

    // Track durable artifacts while excluding nested worktrees and ephemeral
    // analysis/runtime state from the workspace artifact repository.
    const gitignoreLines = [
      ...(!inPlace ? repos.map((repo) => `/${repo.name}/`) : []),
      '/.contextspace/state.json',
      '/.contextspace/workspace-state.json',
      '/.contextspace/running.json',
      '/.contextspace/analysis-cache.json',
      '/.contextspace/*.lock',
      '/.contextspace/line-notes.json*',
      '/.contextspace/artifact-authors.json*',
      '/.contextspace-state.json',
      '/.contextspace-running.json',
      '/.contextspace-analysis-cache.json',
      '/.contextspace-*.lock',
      '/.contextspace/resource-staging-*',
      '/.contextspace/logs/',
      '/.nexusflow/state.json',
      '/.nexusflow/workspace-state.json',
      '/.nexusflow/running.json',
      '/.nexusflow/analysis-cache.json',
      '/.nexusflow/*.lock',
      '/.nexusflow-state.json',
      '/.nexusflow-running.json',
      '/.nexusflow-analysis-cache.json',
      '/.nexusflow-*.lock',
      '/.nexusflow/resource-staging-*',
      '/.nexusflow/logs/',
    ];
    await fs.writeFile(path.join(workspacePath, '.gitignore'), gitignoreLines.join('\n') + '\n', 'utf-8');
  } catch (error) {
    // Silently ignore or log warning if git init fails
    console.warn('Warning: Failed to initialize git repository at workspace root:', error);
  }

  // Generate a .code-workspace file so VS Code opens each repo as a top-level workspace
  // folder with its own SCM provider. Without this, VS Code's git scanner respects the
  // root .gitignore (which lists every repo dir) and never discovers the worktrees.
  // In-place repos live outside the workspace, so their folders use absolute paths.
  try {
    const workspaceName = path.basename(workspacePath);
    const codeWorkspace = {
      folders: [
        { path: '.', name: `${workspaceName} (workspace)` },
        ...repos.map((repo) => ({ path: inPlace ? repo.path : repo.name, name: repo.name })),
      ],
      settings: {
        'search.useIgnoreFiles': false,
      },
    };
    await fs.writeFile(
      path.join(workspacePath, `${workspaceName}.code-workspace`),
      JSON.stringify(codeWorkspace, null, 2) + '\n',
      'utf-8',
    );
  } catch (error) {
    console.warn('Warning: Failed to create .code-workspace file:', error);
  }

  // Create .vscode/settings.json for editors that don't use the .code-workspace file
  try {
    const vscodeDir = path.join(workspacePath, '.vscode');
    await fs.mkdir(vscodeDir, { recursive: true });
    const settings = {
      'search.useIgnoreFiles': false,
    };
    await fs.writeFile(
      path.join(vscodeDir, 'settings.json'),
      JSON.stringify(settings, null, 2) + '\n',
      'utf-8',
    );
  } catch (error) {
    console.warn('Warning: Failed to create .vscode/settings.json:', error);
  }
}

/** Options for {@link createWorkspace}. */
export interface CreateWorkspaceOptions {
  /**
   * Fast-forward the source repositories' clean base branches to their remote
   * tracking commits. Off unless explicitly `true`, because it changes the
   * user's own checkouts.
   */
  autoUpdateBase?: boolean;
  /** Configured workspaces root; enables canonical containment & symlink-escape checks. */
  workspacesDir?: string;
  /** Told, in one line, when the new workspace could not start on the database and stays on files. */
  onNote?: (note: string) => void;
  /** Passed to the move (tests: its own seams, such as `findOlderWriters`). */
  move?: Partial<MigrateOptions>;
}

/** The plan a new workspace starts with: its name, what it is for, and an empty Checkpoints heading. */
function starterPlan(feature: Feature): string {
  // The description is prose: a line that would read as a heading or a plan item gets a backslash in front.
  const rawDescription = typeof feature.description === 'string' ? feature.description.trim() : '';
  const description = rawDescription.replace(/^([ \t]*)(#|[-*+][ \t]*\[)/gm, '$1\\$2');
  const title = typeof feature.name === 'string' && feature.name.trim() ? feature.name.trim() : feature.id;
  return `# ${title}\n\n${description ? `${description}\n\n` : ''}## Checkpoints\n`;
}

/**
 * A new workspace starts on the workspace database: a starter plan, then the same checked move as
 * `ctxspace plan migrate` (so the workspace has the usual archive). When the move cannot happen the workspace stays
 * on files with its starter plan, and the reason comes back as a note; creating never fails because of it.
 */
async function startOnDatabase(feature: Feature, options?: CreateWorkspaceOptions): Promise<string | undefined> {
  const root = feature.workspacePath;
  const planPath = path.join(root, 'PLAN.md');
  const starter = starterPlan(feature);
  const later = 'Run `ctxspace plan migrate` to move it later.';
  try {
    await fs.writeFile(planPath, starter, { flag: 'wx' });
    await migrateWorkspace(root, { by: 'contextspace', ...options?.move });
    return undefined;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // A move that stopped half-way is not ours to clean up: its own message says how to finish or undo it.
    try {
      if (readSwitch(root)?.state === 'moving') return message;
    } catch { /* nothing to remove */ }
    // The starter PLAN.md stays, so `ctxspace plan migrate` works later.
    const why = message.split('\n')[0]!.replace(/\s*Nothing was changed[.;:]?\s*/g, ' ').trim().replace(/\.$/, '');
    return `This new workspace stays on files (${why}). ${later}`;
  }
}

/**
 * Creates a git worktree inside the workspace for every repo, recording a
 * rollback action per worktree into `rollbackActions` as it goes (so the
 * caller can roll back exactly what was created when a later step fails).
 */
async function materializeWorktrees(
  feature: Feature,
  repos: RepoSelection[],
  rollbackActions: WorktreeRollbackAction[],
  onProgress?: (repoName: string, index: number, total: number) => void,
  options?: CreateWorkspaceOptions,
): Promise<void> {
  const workspacePath = feature.workspacePath;
  for (let i = 0; i < repos.length; i++) {
    const repo = repos[i]!;
    onProgress?.(repo.name, i, repos.length);
    const worktreeTarget = path.join(workspacePath, repo.name);
    const branchName = repo.existingBranch ?? feature.branchName;
    const { createdBranch } = await createWorktree(
      repo.path,
      worktreeTarget,
      branchName,
      repo.defaultBranch,
      // An explicitly chosen branch must exist — silently creating a fresh
      // one would defeat the point of picking it.
      {
        mustExist: repo.existingBranch !== undefined,
        autoUpdateBase: options?.autoUpdateBase,
      },
    );
    rollbackActions.push({ repoPath: repo.path, worktreePath: worktreeTarget, branchName, createdBranch });
    if (createdBranch) feature.createdBranches = { ...feature.createdBranches, [repo.name]: branchName };
  }
}

/**
 * Final bookkeeping: persists the feature manifest and, for worktree mode,
 * excludes NexusFlow-generated files from each checkout's git status.
 * In-place features skip the exclusion — the generated files live only in the
 * workspace dir, and mutating the user's source repos' .git/info/exclude
 * would silently hide any CLAUDE.md/.vscode files they later author there.
 */
async function finalizeWorkspace(feature: Feature): Promise<void> {
  await saveFeatureConfig(feature.workspacePath, feature);
  if (!isInPlace(feature)) {
    await excludeNexusFlowFiles(feature.workspacePath, feature);
    await syncWorkspaceWorktreeSkills(feature.workspacePath, feature);
  }
}

/**
 * Creates a full workspace for a feature:
 * 1. Scaffolds the workspace directory (git init, editor/MCP config files).
 * 2. Worktree mode: creates a git worktree for every repo in the feature.
 *    In-place mode: skips this — the feature points at the source repos.
 * 3. Saves the feature manifest (`nexusflow.json`).
 *
 * If any step fails, the partially-created workspace is rolled back
 * automatically (worktrees removed, run-created branches deleted, directory
 * removed) and the original error is rethrown, so a failed `create` never
 * leaves debris behind.
 *
 * @param feature    - The feature definition.
 * @param repos      - Resolved repo metadata for every repo in the feature. A
 *                     repo with `existingBranch` set checks out that branch
 *                     (which must exist) instead of the feature branch.
 * @param onProgress - Optional per-repo progress callback (repo name, index, total).
 * @param options    - See {@link CreateWorkspaceOptions}.
 * @returns The absolute path to the newly created workspace.
 */
export async function createWorkspace(
  feature: Feature,
  repos: RepoSelection[],
  onProgress?: (repoName: string, index: number, total: number) => void,
  options?: CreateWorkspaceOptions,
): Promise<string> {
  const workspacePath = feature.workspacePath;

  // Reject duplicate repository names before touching the filesystem or git worktrees.
  const seenRepoNames = new Map<string, string>();
  for (const repo of repos) {
    const nameKey = (repo.name || path.basename(repo.path)).toLowerCase();
    const existing = seenRepoNames.get(nameKey);
    if (existing) {
      throw new WorkspaceTargetConflictError(
        `Duplicate repository name "${repo.name}": "${existing}" and "${repo.path}" cannot both be added to the same workspace.`,
      );
    }
    seenRepoNames.set(nameKey, repo.path);
  }

  // Atomically claim the workspace target before any mutation or fetch.
  const { lockPath, lockRoot } = await claimWorkspaceDir(feature, options?.workspacesDir);

  const rollbackActions: WorktreeRollbackAction[] = [];
  try {
    // In-place repos are the user's own checkouts: fast-forward them only on an
    // explicit request, never as a side effect of creating a workspace.
    if (isInPlace(feature) && options?.autoUpdateBase === true && repos.length > 0) {
      try {
        await fastForwardRepos(
          repos.map((r) => ({
            path: r.path,
            branch: r.existingBranch ?? r.defaultBranch,
          })),
        );
      } catch {
        // Best-effort update
      }
    }

    await scaffoldWorkspaceDir(feature, repos);

    if (!isInPlace(feature)) {
      await materializeWorktrees(feature, repos, rollbackActions, onProgress, options);
    }
    // Publish the manifest and retire the creation claim under the same root mutex
    // that child creators hold when checking ancestors, eliminating any transition gap.
    const releaseFinalizeMutex = await acquireLock(path.join(lockRoot, ROOT_CREATE_MUTEX_FILE), {
      staleMs: 60_000,
      timeoutMs: 30_000,
      timeoutMessage: 'Another workspace creation is currently updating target locks.',
    });
    try {
      await finalizeWorkspace(feature);
      await fs.unlink(lockPath).catch(() => {});
    } finally {
      await releaseFinalizeMutex();
    }
  } catch (error) {
    // In-place mode has no worktrees to roll back; this just removes the dir we claimed.
    await rollbackWorkspace(workspacePath, rollbackActions, lockRoot);
    throw error;
  }

  const note = await startOnDatabase(feature, options);
  if (note) options?.onNote?.(note);
  return workspacePath;
}

/**
 * Lists all existing workspaces by reading `nexusflow.json` manifests from
 * each subdirectory of {@link workspacesDir}.
 *
 * Directories that do not contain a valid manifest are silently skipped.
 *
 * @param workspacesDir - The root workspaces directory.
 * @returns An array of {@link Feature} objects for each discovered workspace.
 */
export async function listWorkspaces(
  workspacesDir: string,
): Promise<Feature[]> {
  const features: Feature[] = [];

  async function scan(dir: string, depth: number) {
    if (depth > MAX_WORKSPACE_ID_SEGMENTS + 1) return;

    let entries: import('node:fs').Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }

    // Check if current directory contains a contextspace.json or legacy nexusflow.json manifest
    const hasManifest = entries.some(
      (e) => e.isFile() && (e.name === PRIMARY_MANIFEST_FILE || e.name === LEGACY_MANIFEST_FILE),
    );
    if (hasManifest) {
      const loaded = await loadFeatureConfig(dir);
      if (loaded) {
        features.push(loaded);
        return; // Workspaces do not nest.
      }
    }

    // Otherwise, recursively scan subdirectories
    for (const entry of entries) {
      if (entry.isDirectory()) {
        await scan(path.join(dir, entry.name), depth + 1);
      }
    }
  }

  await scan(workspacesDir, 1);
  return features;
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

/**
 * Deletes a workspace cleanly, removing all associated git worktrees first,
 * then deleting the directory from disk.
 *
 * @param workspacePath - Absolute path to the workspace directory.
 */
export async function deleteWorkspace(
  workspacePath: string,
): Promise<void> {
  // Refuse to delete the workspace the caller is currently inside — on Windows
  // the directory removal would fail with EBUSY and leave it half-removed.
  const rel = path.relative(workspacePath, process.cwd());
  const cwdInside = rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  if (cwdInside) {
    throw new Error(
      `Refusing to delete the workspace you are currently inside (${process.cwd()}). ` +
        `cd out of it first, then retry.`,
    );
  }

  const feature = await loadFeatureConfig(workspacePath);
  if (feature?.projectId) {
    const { loadWorkGuidance } = await import('./work-guidance.js');
    const guidance = await loadWorkGuidance(workspacePath);
    if (guidance.documents.some((doc) => doc.scope.project && doc.status !== 'superseded')) {
      throw new Error('This workspace owns active project documents shared with other workspaces. Keep it as the project source workspace, or copy the sources to another workspace and supersede the originals before deleting it.');
    }
  }
  if (feature) {
    // Merge this workspace's base knowledge into the shared store first, so a
    // workspace nobody opened since the store existed does not take it along.
    // Best-effort: failing to merge never blocks the delete the user asked for.
    for (const repo of feature.repos) {
      try {
        await baseFileExists(workspacePath, path.basename(repo), PRIMARY_KNOWLEDGE_FILE);
      } catch {
        // Keep deleting.
      }
    }
    try {
      await deleteWorkspaceFiles(workspacePath, feature.id);
    } catch (error) {
      console.warn(`Warning: failed to delete workspace context files from storage:`, error);
    }
  }

  // In-place: feature.repos are the user's source repositories — they must
  // never be touched. If specific repos were dynamically isolated into
  // dedicated worktrees, those isolated worktrees are safely removed here.
  if (feature && !isInPlace(feature)) {
    const origRepos = feature.originalRepos || [];
    for (let i = 0; i < feature.repos.length; i++) {
      const worktreePath = feature.repos[i]!;
      const originalPath = origRepos[i] || worktreePath;
      const repoName = path.basename(worktreePath);
      try {
        await removeWorktree(originalPath, worktreePath, true);
      } catch (error) {
        console.warn(`Warning: failed to remove worktree for ${repoName} in ${originalPath}:`, error);
        try {
          await execa('git', ['worktree', 'prune'], { cwd: originalPath });
        } catch (pruneError) {
          console.warn(`Warning: failed to prune worktrees in ${originalPath}:`, pruneError);
        }
      }
    }
  } else if (feature && isInPlace(feature) && feature.isolatedRepos) {
    const origRepos = feature.originalRepos || feature.repos;
    for (const [repoName, isolated] of Object.entries(feature.isolatedRepos)) {
      const matchedSource =
        origRepos.find((r) => path.basename(r).toLowerCase() === repoName.toLowerCase()) ||
        origRepos[0] ||
        path.join(workspacePath, repoName);
      try {
        await removeWorktree(matchedSource, isolated.worktreePath, true);
      } catch (error) {
        console.warn(`Warning: failed to remove isolated worktree for ${repoName} in ${matchedSource}:`, error);
      }
    }
  } else if (!feature) {
    // Manifest is missing. Try to detect worktrees by scanning subdirectories
    try {
      const entries = await fs.readdir(workspacePath, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory()) {
          const subPath = path.join(workspacePath, entry.name);
          const gitFilePath = path.join(subPath, '.git');
          try {
            const content = await fs.readFile(gitFilePath, 'utf-8');
            const match = content.match(/gitdir:\s*(.+)[/\\]\.git[/\\]worktrees/i);
            if (match && match[1]) {
              const mainRepoPath = path.resolve(match[1].trim());
              await removeWorktree(mainRepoPath, subPath, true);
            }
          } catch {}
        }
      }
    } catch {}
  }

  // Delete the directory itself. Retries help on Windows, where a lingering
  // file handle (editor, terminal, just-exited git) yields a transient EBUSY.
  try {
    await fs.rm(workspacePath, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch (error) {
    console.error(`Failed to delete workspace directory ${workspacePath}:`, error);
    throw error;
  }

  // Post-deletion prune across source repos to ensure clean git state
  const sourceReposToPrune = feature?.originalRepos || feature?.repos || [];
  for (const repoPath of sourceReposToPrune) {
    try {
      await execa('git', ['worktree', 'prune'], { cwd: repoPath });
    } catch {}
  }
}

/**
 * Adds a repository to an existing workspace.
 *
 * @param workspacePath - Absolute path to the workspace directory.
 * @param repoPath - Absolute path to the repository to add.
 */
async function inferOriginalRepoPath(repoEntry: string, inPlace: boolean): Promise<string> {
  if (inPlace) return repoEntry;
  try {
    const content = await fs.readFile(path.join(repoEntry, '.git'), 'utf-8');
    const match = content.match(/^gitdir:[ \t]*(.+)[/\\]\.git[/\\]worktrees(?:[/\\]|$)/im);
    if (match?.[1]) {
      return path.resolve(repoEntry, match[1]);
    }
  } catch {
    // Fall back to the recorded repo path when not a linked worktree file.
  }
  return repoEntry;
}

function generatedInstructionFiles(): string[] {
  const files = new Set<string>(['AGENTS.md']);
  for (const harness of Object.values(HARNESSES)) {
    if (harness.instructions?.outputFile) {
      files.add(harness.instructions.outputFile);
    }
  }
  return [...files];
}

type FileSnapshot =
  | { state: 'present'; content: string }
  | { state: 'missing' };

async function snapshotLocalFile(filePath: string): Promise<FileSnapshot> {
  try {
    return { state: 'present', content: await fs.readFile(filePath, 'utf-8') };
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return { state: 'missing' };
    }
    throw new Error(
      `Cannot read ${path.basename(filePath)} for safe rollback: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

async function snapshotWorkspaceFile(
  workspacePath: string,
  featureId: string,
  relPath: string,
): Promise<FileSnapshot> {
  try {
    const content = await readWorkspaceFile(workspacePath, featureId, relPath);
    if (typeof content !== 'string') {
      throw new Error(`Unexpected non-string content reading ${relPath}`);
    }
    return { state: 'present', content };
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return { state: 'missing' };
    }
    throw new Error(
      `Cannot read ${relPath} for safe rollback: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

async function captureGitIndexTree(workspacePath: string): Promise<string | null> {
  try {
    await fs.lstat(path.join(workspacePath, '.git'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return null;
    }
    throw new Error(
      `Cannot inspect workspace .git directory for safe rollback: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const res = await execa('git', ['write-tree'], {
    cwd: workspacePath,
    reject: false,
    stdin: 'ignore',
  });
  const sha = res.stdout.trim();
  if (res.exitCode !== 0 || !/^[0-9a-f]{40,64}$/i.test(sha)) {
    throw new Error(
      `Cannot safely add repository while workspace git index is unmerged or unreadable (${res.stderr || 'git write-tree failed'}). Resolve workspace git state first.`,
    );
  }
  return sha;
}

async function alignOriginalRepos(
  existingRepos: string[],
  existingOriginalRepos: string[] | undefined,
  inPlace: boolean,
): Promise<string[]> {
  // In-place workspaces point directly at the source checkouts, so canonical identity
  // is authoritative even if two legacy entries share a directory basename.
  if (inPlace) {
    return Promise.all(existingRepos.map((repoEntry) => inferOriginalRepoPath(repoEntry, true)));
  }

  // Worktree mode: validate every pairing by canonical identity (via worktree .git pointer
  // or basename) so both shifted and equal-length reordered legacy arrays are repaired.
  const inferred = await Promise.all(existingRepos.map((repoEntry) => inferOriginalRepoPath(repoEntry, false)));
  if (existingOriginalRepos && existingOriginalRepos.length === existingRepos.length) {
    let allAligned = true;
    for (let i = 0; i < existingRepos.length; i++) {
      const repoEntry = existingRepos[i]!;
      const origEntry = existingOriginalRepos[i]!;
      const inferredEntry = inferred[i]!;
      const sameIdentity = inferredEntry !== repoEntry
        ? pathIdentityKey(await canonicalizePath(origEntry)) === pathIdentityKey(await canonicalizePath(inferredEntry))
        : (
            path.basename(origEntry).toLowerCase() === path.basename(repoEntry).toLowerCase()
            || pathIdentityKey(await canonicalizePath(origEntry)) === pathIdentityKey(await canonicalizePath(repoEntry))
          );
      if (!sameIdentity) {
        allAligned = false;
        break;
      }
    }
    if (allAligned) return [...existingOriginalRepos];
  }

  const pool = [...(existingOriginalRepos ?? [])];
  const used = new Set<number>();
  const aligned: string[] = [];

  for (let idx = 0; idx < existingRepos.length; idx++) {
    const repoEntry = existingRepos[idx]!;
    const inferredEntry = inferred[idx]!;
    const expectedKey = pathIdentityKey(await canonicalizePath(inferredEntry));
    const entryName = path.basename(repoEntry).toLowerCase();
    let matchedIdx = -1;

    for (let i = 0; i < pool.length; i++) {
      if (used.has(i)) continue;
      const cand = pool[i]!;
      const candKey = pathIdentityKey(await canonicalizePath(cand));
      if (candKey === expectedKey || (inferredEntry === repoEntry && path.basename(cand).toLowerCase() === entryName)) {
        matchedIdx = i;
        break;
      }
    }

    if (matchedIdx >= 0) {
      used.add(matchedIdx);
      aligned.push(pool[matchedIdx]!);
    } else {
      aligned.push(inferredEntry);
    }
  }
  return aligned;
}

/**
 * Adds a repository to an existing workspace.
 * Serialized per workspace root so concurrent `add-repo` invocations (including from
 * subdirectories) cannot lose attachments or overwrite each other's manifests on rollback.
 *
 * @param workspacePath - Path to the workspace root (or a directory inside it unless `exactRoot` is true).
 * @param repoPath - Absolute path to the repository to add.
 */
export async function addRepoToWorkspace(
  workspacePath: string,
  repoPath: string,
  options: { exactRoot?: boolean } = {},
): Promise<void> {
  const canonicalRepoPath = await assertGitRepoRoot(repoPath);
  const resolvedRoot = options.exactRoot
    ? path.resolve(workspacePath)
    : ((await findWorkspaceRoot(workspacePath)) ?? path.resolve(workspacePath));
  const initialFeature = await loadWorkspaceManifest(resolvedRoot);
  if (!initialFeature) {
    throw new Error(`Workspace manifest not found at ${workspacePath}`);
  }
  const targetWorkspacePath = path.resolve(resolvedRoot);

  const lockDir = path.join(targetWorkspacePath, '.contextspace');
  await fs.mkdir(lockDir, { recursive: true });
  const releaseLock = await acquireLock(path.join(lockDir, 'workspace-add-repo.lock'), {
    staleMs: 60_000,
    timeoutMs: 30_000,
    timeoutMessage: 'Another add-repo operation is in progress for this workspace.',
  });

  try {
    const feature = await loadWorkspaceManifest(targetWorkspacePath);
    if (!feature) {
      throw new Error(`Workspace manifest not found at ${targetWorkspacePath}`);
    }
    assertWorkspaceActive(feature, 'add repositories');

    const newRepoInfo = await resolveRepoInfo(canonicalRepoPath);
    const inPlace = isInPlace(feature);
    // In-place workspaces reference the source repo directly; worktree
    // workspaces get a checkout inside the workspace dir.
    const repoEntry = inPlace ? newRepoInfo.path : path.join(targetWorkspacePath, newRepoInfo.name);

    // Reject both canonical path duplicates and colliding directory basenames:
    // worktrees are checked out as sibling subdirectories, and the changes/diff
    // views address repos by name — a second "api" from another dir would collide.
    const newRepoKey = pathIdentityKey(canonicalRepoPath);
    const existingPaths = [...feature.repos, ...(feature.originalRepos ?? [])];
    for (const existing of existingPaths) {
      if (path.basename(existing).toLowerCase() === newRepoInfo.name.toLowerCase()) {
        throw new Error(`A repository named "${newRepoInfo.name}" is already in the workspace`);
      }
      const existingCanonical = await canonicalizePath(existing);
      if (pathIdentityKey(existingCanonical) === newRepoKey) {
        throw new Error(`Repository "${newRepoInfo.name}" is already in the workspace`);
      }
    }

    const originalRepos = [...feature.repos];
    const originalOriginalRepos = feature.originalRepos ? [...feature.originalRepos] : undefined;
    const originalCreatedBranches = feature.createdBranches ? { ...feature.createdBranches } : undefined;
    const gitignorePath = path.join(targetWorkspacePath, '.gitignore');
    const workspaceName = path.basename(targetWorkspacePath);
    const codeWorkspacePath = path.join(targetWorkspacePath, `${workspaceName}.code-workspace`);
    const generationLockPath = path.join(targetWorkspacePath, GENERATION_LOCK_FILE);
    const originalGitignore = await snapshotLocalFile(gitignorePath);
    const originalCodeWorkspace = await snapshotLocalFile(codeWorkspacePath);
    const originalGenerationLock = await snapshotLocalFile(generationLockPath);
    const originalGitIndexTree = await captureGitIndexTree(targetWorkspacePath);
    const instructionSnapshots = new Map<string, FileSnapshot>();
    for (const relPath of generatedInstructionFiles()) {
      instructionSnapshots.set(relPath, await snapshotWorkspaceFile(targetWorkspacePath, feature.id, relPath));
    }
    let gitignoreTouched = false;
    let codeWorkspaceTouched = false;
    let generationStarted = false;
    let rollbackAction: WorktreeRollbackAction | null = null;
    try {
      // 1. Create the worktree (worktree mode only)
      if (!inPlace) {
        const { createdBranch } = await createWorktree(
          newRepoInfo.path,
          repoEntry,
          feature.branchName,
          newRepoInfo.defaultBranch,
        );
        rollbackAction = {
          repoPath: newRepoInfo.path,
          worktreePath: repoEntry,
          branchName: feature.branchName,
          createdBranch,
        };
      }

      // 2. Update manifest — rebuild alignment by repo identity for missing or previously shifted legacy arrays
      if (rollbackAction?.createdBranch) {
        feature.createdBranches = { ...feature.createdBranches, [newRepoInfo.name]: feature.branchName };
      }
      const alignedOriginalRepos = await alignOriginalRepos(originalRepos, feature.originalRepos, inPlace);
      feature.repos.push(repoEntry);
      alignedOriginalRepos.push(canonicalRepoPath);
      feature.originalRepos = alignedOriginalRepos;
      await saveFeatureConfig(targetWorkspacePath, feature);

      // 3. Keep editor config in step: worktree mode ignores the new subdir in the
      // root .gitignore; in both modes, .code-workspace includes the new repo folder.
      if (!inPlace) {
        try {
          let gitignoreContent = originalGitignore.state === 'present' ? originalGitignore.content : '';
          const entry = `/${newRepoInfo.name}/`;
          if (!gitignoreContent.includes(entry)) {
            gitignoreContent = (gitignoreContent ? gitignoreContent.trim() + '\n' : '') + entry + '\n';
            gitignoreTouched = true;
            await fs.writeFile(gitignorePath, gitignoreContent, 'utf-8');
          }
        } catch (error) {
          console.warn('Warning: Failed to update .gitignore:', error);
        }
      }

      try {
        interface CodeWorkspaceFolder {
          path: string;
          name?: string;
        }
        interface CodeWorkspaceFile {
          folders?: CodeWorkspaceFolder[];
          settings?: Record<string, unknown>;
          [key: string]: unknown;
        }
        let codeWorkspace: CodeWorkspaceFile;
        try {
          codeWorkspace = originalCodeWorkspace.state === 'present'
            ? JSON.parse(originalCodeWorkspace.content)
            : {
                folders: [{ path: '.', name: `${workspaceName} (workspace)` }],
                settings: { 'search.useIgnoreFiles': false },
              };
        } catch {
          codeWorkspace = {
            folders: [{ path: '.', name: `${workspaceName} (workspace)` }],
            settings: { 'search.useIgnoreFiles': false },
          };
        }
        const folderPath = inPlace ? newRepoInfo.path : newRepoInfo.name;
        const existingFolders = codeWorkspace.folders ?? [];
        if (!existingFolders.some((f) => f.name === newRepoInfo.name || f.path === folderPath)) {
          codeWorkspace.folders = [
            ...existingFolders,
            { path: folderPath, name: newRepoInfo.name },
          ];
          codeWorkspaceTouched = true;
          await fs.writeFile(codeWorkspacePath, JSON.stringify(codeWorkspace, null, 2) + '\n', 'utf-8');
        }
      } catch (error) {
        console.warn('Warning: Failed to update .code-workspace file:', error);
      }

      // 4. Re-run analysis, update configs, and repack workspace
      const allRepos = await Promise.all(feature.repos.map(resolveRepoInfo));
      const workspaceRepos = inPlace
        ? allRepos
        : allRepos.map((repo) => ({
            ...repo,
            path: path.join(targetWorkspacePath, repo.name),
          }));
      const analysis = await analyzeAllRepos(workspaceRepos);
      const ctx: WorkspaceContext = {
        feature,
        repos: workspaceRepos,
        analysis,
      };

      generationStarted = true;
      await generateContextFiles(ctx, feature.assistants, targetWorkspacePath);
      if (!inPlace) {
        await excludeNexusFlowFiles(targetWorkspacePath, feature);
      }
    } catch (error) {
      if (rollbackAction) {
        await rollbackWorktreeAction(rollbackAction);
      }
      // Revert manifest and workspace config files back to their pre-add state.
      feature.repos = originalRepos;
      if (originalOriginalRepos !== undefined) {
        feature.originalRepos = originalOriginalRepos;
      } else {
        delete feature.originalRepos;
      }
      if (originalCreatedBranches !== undefined) {
        feature.createdBranches = originalCreatedBranches;
      } else {
        delete feature.createdBranches;
      }
      try {
        await saveFeatureConfig(targetWorkspacePath, feature);
      } catch (saveError) {
        console.warn('Warning: rollback failed to revert workspace manifest:', saveError);
      }
      if (gitignoreTouched) {
        try {
          if (originalGitignore.state === 'present') {
            await fs.writeFile(gitignorePath, originalGitignore.content, 'utf-8');
          } else if (originalGitignore.state === 'missing') {
            await fs.unlink(gitignorePath).catch(() => {});
          }
        } catch (gitignoreError) {
          console.warn('Warning: rollback failed to revert .gitignore:', gitignoreError);
        }
      }
      if (codeWorkspaceTouched) {
        try {
          if (originalCodeWorkspace.state === 'present') {
            await fs.writeFile(codeWorkspacePath, originalCodeWorkspace.content, 'utf-8');
          } else if (originalCodeWorkspace.state === 'missing') {
            await fs.unlink(codeWorkspacePath).catch(() => {});
          }
        } catch (cwError) {
          console.warn('Warning: rollback failed to revert .code-workspace:', cwError);
        }
      }
      if (generationStarted) {
        for (const [relPath, snap] of instructionSnapshots) {
          try {
            if (snap.state === 'present') {
              await writeWorkspaceFile(targetWorkspacePath, feature.id, relPath, snap.content);
            } else if (snap.state === 'missing') {
              await deleteWorkspaceFile(targetWorkspacePath, feature.id, relPath).catch(() => {});
            }
          } catch (instError) {
            console.warn(`Warning: rollback failed to revert ${relPath}:`, instError);
          }
        }
        try {
          if (originalGenerationLock.state === 'present') {
            await fs.writeFile(generationLockPath, originalGenerationLock.content, 'utf-8');
          } else if (originalGenerationLock.state === 'missing') {
            await fs.unlink(generationLockPath).catch(() => {});
          }
        } catch (lockError) {
          console.warn(`Warning: rollback failed to revert ${GENERATION_LOCK_FILE}:`, lockError);
        }
        // Restore the git index to its exact pre-add tree so staged files from a failed commit are rolled back.
        if (originalGitIndexTree) {
          try {
            await execa('git', ['read-tree', originalGitIndexTree], {
              cwd: targetWorkspacePath,
              stdin: 'ignore',
            });
          } catch (indexError) {
            console.warn('Warning: rollback failed to restore git index:', indexError);
          }
        } else {
          // No .git existed before generation; if commitWorkspaceArtifacts initialized .git before failing, clear its staged entries.
          const createdGit = await fs.lstat(path.join(targetWorkspacePath, '.git')).then(() => true, () => false);
          if (createdGit) {
            await execa('git', ['read-tree', '--empty'], {
              cwd: targetWorkspacePath,
              reject: false,
              stdin: 'ignore',
            }).catch(() => {});
          }
        }
      }
      throw error;
    }
  } finally {
    await releaseLock();
  }
}

/**
 * Automatically adds NexusFlow workspace context and config files to git's local
 * exclude list for each repository so they never show up in `git status` or get committed.
 */
export async function excludeNexusFlowFiles(workspacePath: string, feature: Feature): Promise<void> {
  const excludeEntries = [
    'CLAUDE.md',
    'AGENTS.md',
    BRAND_CONFIG.files.knowledge.primary,
    BRAND_CONFIG.files.knowledge.legacy,
    BRAND_CONFIG.files.plan.primary,
    BRAND_CONFIG.files.plan.legacy,
    'contextspace-conventions-*.md',
    'nexusflow-conventions-*.md',
    'contextspace-map-*.md',
    'nexusflow-map-*.md',
    'contextspace-diff-context.md',
    'nexusflow-diff-context.md',
    '.cursor/rules/',
    '.vscode/settings.json'
  ];

  for (const repoPath of feature.repos) {
    try {
      const gitDir = path.join(repoPath, '.git');
      let worktreeGitDir = gitDir;
      try {
        const fileContent = await fs.readFile(gitDir, 'utf8');
        const match = fileContent.match(/gitdir:\s*(.+)/);
        if (match) {
          worktreeGitDir = match[1].trim();
        }
      } catch {}

      // git reads info/exclude from the *common* git dir, not the per-worktree
      // gitdir. For a worktree the per-worktree gitdir has a `commondir` pointer
      // to it; resolve that so the excludes actually take effect.
      let commonGitDir = worktreeGitDir;
      try {
        const commonRel = (await fs.readFile(path.join(worktreeGitDir, 'commondir'), 'utf8')).trim();
        if (commonRel) {
          commonGitDir = path.resolve(worktreeGitDir, commonRel);
        }
      } catch {}

      const excludeFilePath = path.join(commonGitDir, 'info', 'exclude');
      await fs.mkdir(path.dirname(excludeFilePath), { recursive: true });
      
      let excludeContent = '';
      try {
        excludeContent = await fs.readFile(excludeFilePath, 'utf8');
      } catch {}

      let updated = false;
      for (const entry of excludeEntries) {
        if (!excludeContent.includes(entry)) {
          excludeContent = excludeContent.trim() + '\n' + entry + '\n';
          updated = true;
        }
      }
      
      if (updated) {
        await fs.writeFile(excludeFilePath, excludeContent.trim() + '\n', 'utf8');
      }
    } catch {
      // Ignore if not a git repo or directory missing
    }
  }
}

export { isolateWorkspaceRepo, type IsolateRepoOptions, type IsolateRepoResult } from './isolate.js';
