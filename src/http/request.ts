/**
 * @module http/request
 * What every route needs: finding the folder of a workspace or repository without leaving the folders the app may use,
 * telling the app's own pages from others, and one answer for each kind of error.
 */

import type { Context } from 'hono';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { loadWorkspaceManifest } from '../core/workspace/workspace.js';
import { IsolationConflictError } from '../workspaces/isolate.js';
import { ReferenceRepoError } from '../core/workspace/edit-policy.js';
import { ArchivedWorkspaceError } from '../core/workspace/archive-guard.js';
import { KnowledgeRepositoryError } from '../core/knowledge/knowledge.js';
import { WorkspaceResourceRevisionError } from '../resources/skills-catalog.js';
import { ResourceConflictError } from '../resources/materializer.js';
import { ResourceSelectionError } from '../resources/service.js';
import { WorkroomAuthorizationError, WorkroomRevisionError, WorkroomValidationError } from '../workrooms/contracts.js';

export function hasTrustedLocalOrigin(origin: string | undefined): boolean {
  if (!origin) return false;
  try {
    const { hostname } = new URL(origin);
    return ['localhost', '127.0.0.1', '::1', '[::1]'].includes(hostname);
  } catch {
    return false;
  }
}

// The server exposes state-changing routes keyed by a workspace `:id` taken
// straight from the URL. Without containment checks, `..%2f..` sequences let a
// caller read/write/delete files outside the workspaces root. Every handler
// that turns an id (or repo name) into a filesystem path must go through these.

/** Thrown when a requested path escapes its permitted base directory. */
export class PathAccessError extends Error {
  constructor(message = 'Invalid workspace path') {
    super(message);
    this.name = 'PathAccessError';
  }
}

/** Resolve `target` and assert it stays within `baseDir` (or equals it). */
export function assertWithin(baseDir: string, target: string): string {
  const base = path.resolve(baseDir);
  const resolved = path.resolve(target);
  const isWin = process.platform === 'win32';
  const normBase = isWin ? base.toLowerCase() : base;
  const normResolved = isWin ? resolved.toLowerCase() : resolved;
  const sep = isWin ? path.sep.toLowerCase() : path.sep;

  // Trailing separator prevents a sibling like `feat-secret` from passing the
  // prefix test for base `feat`.
  if (normResolved !== normBase && !normResolved.startsWith(normBase + (normBase.endsWith(sep) ? '' : sep))) {
    throw new PathAccessError();
  }
  return resolved;
}

/** Safe workspace directory for a route `:id`, contained within workspacesDir. */
export function resolveWorkspacePath(workspacesDir: string, id: string): string {
  return assertWithin(workspacesDir, path.join(workspacesDir, id));
}

/**
 * Resolve a launch path through the filesystem and require it to be the exact
 * workspace declared by its manifest. This prevents symlink escapes and stops
 * loadFeatureConfig's parent-directory fallback from authorizing a child path.
 */
export async function resolveExactLaunchWorkspace(
  workspacesDir: string,
  candidatePath: string,
): Promise<string | null> {
  const lexicalPath = assertWithin(workspacesDir, candidatePath);
  const [canonicalRoot, canonicalWorkspace] = await Promise.all([
    fs.realpath(workspacesDir),
    fs.realpath(lexicalPath),
  ]);
  const safeWorkspacePath = assertWithin(canonicalRoot, canonicalWorkspace);
  const feature = await loadWorkspaceManifest(safeWorkspacePath);
  if (!feature || typeof feature.workspacePath !== 'string') return null;

  try {
    const declaredWorkspace = await fs.realpath(path.resolve(feature.workspacePath));
    const isWin = process.platform === 'win32';
    const normDeclared = isWin ? path.resolve(declaredWorkspace).toLowerCase() : path.resolve(declaredWorkspace);
    const normSafe = isWin ? path.resolve(safeWorkspacePath).toLowerCase() : path.resolve(safeWorkspacePath);
    return normDeclared === normSafe
      ? safeWorkspacePath
      : null;
  } catch {
    return null;
  }
}

/**
 * Resolve a launch path under devDir to a source repository: after links are
 * resolved it must stay inside devDir and be a git repository itself. A parent
 * folder, an unrelated project, or a link that leads out of devDir is refused.
 */
export async function resolveSourceRepository(
  devDir: string,
  candidatePath: string,
): Promise<string | null> {
  try {
    const [canonicalRoot, canonicalRepo] = await Promise.all([
      fs.realpath(devDir),
      fs.realpath(candidatePath),
    ]);
    const safeRepoPath = assertWithin(canonicalRoot, canonicalRepo);
    // `.git` is a directory in a clone and a file in a linked worktree.
    await fs.access(path.join(safeRepoPath, '.git'));
    return safeRepoPath;
  } catch {
    return null;
  }
}

/** Safe sub-repo path for a repo name, contained within the workspace. */
export function resolveRepoPath(workspacePath: string, repoName: string): string {
  return assertWithin(workspacePath, path.join(workspacePath, repoName));
}

/** Consistent error response; path-containment violations map to 400. */
export function errorResponse(c: Context, error: unknown) {
  if (error instanceof PathAccessError || error instanceof KnowledgeRepositoryError) {
    return c.json({ error: error.message }, 400);
  }
  if (error instanceof ResourceConflictError || error instanceof WorkspaceResourceRevisionError) {
    return c.json({
      error: error.message,
      conflicts: error instanceof ResourceConflictError ? error.conflicts : undefined,
    }, 409);
  }
  if (error instanceof ResourceSelectionError) {
    return c.json({
      error: error.message,
      missingSkills: error.missingSkills,
      missingAgents: error.missingAgents,
    }, 400);
  }
  if (error instanceof WorkroomAuthorizationError) {
    return c.json({ error: error.message }, 401);
  }
  if (error instanceof WorkroomRevisionError) {
    return c.json({
      error: error.message,
      expectedRevision: error.expected,
      actualRevision: error.actual,
    }, 409);
  }
  if (error instanceof WorkroomValidationError) {
    return c.json({ error: error.message }, 400);
  }
  if (error instanceof ReferenceRepoError) {
    return c.json({ error: error.message, code: error.code, repos: error.repos }, 409);
  }
  if (error instanceof ArchivedWorkspaceError) {
    return c.json({ error: error.message, code: error.code }, 409);
  }
  if (error instanceof IsolationConflictError) {
    return c.json({ error: error.message, code: error.code, plan: error.plan }, 409);
  }
  const msg = error instanceof Error ? error.message : String(error);
  return c.json({ error: msg }, 500);
}

export async function resolveExactWorkspaceById(workspacesDir: string, id: string): Promise<string | null> {
  const candidate = resolveWorkspacePath(workspacesDir, id);
  try {
    return await resolveExactLaunchWorkspace(workspacesDir, candidate);
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String((error as NodeJS.ErrnoException).code)
        : undefined;
    if (code === 'ENOENT') return null;
    throw error;
  }
}

export function hasExactDashboardOrigin(origin: string | undefined, requestUrl: string): boolean {
  if (!origin) return false;
  try {
    const normalizedOrigin = new URL(origin).origin;
    const requestOrigin = new URL(requestUrl).origin;
    const devOrigin = process.env.CONTEXTSPACE_DASHBOARD_ORIGIN || process.env.NEXUSFLOW_DASHBOARD_ORIGIN;
    const configuredDevelopmentOrigin = devOrigin ? new URL(devOrigin).origin : undefined;
    return normalizedOrigin === requestOrigin || normalizedOrigin === configuredDevelopmentOrigin;
  } catch {
    return false;
  }
}
