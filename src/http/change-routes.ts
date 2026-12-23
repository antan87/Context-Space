/**
 * @module http/change-routes
 * What changed in the repositories of a workspace: the files, their differences and symbols, and undoing changes.
 */

import type { Hono } from 'hono';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { execa } from 'execa';
import { createHash } from 'node:crypto';

import { listRepositoryChangesWithFingerprint, parseGitStatus } from '../core/commits/repository-changes.js';
import { resolveFileReference } from '../core/documents/file-reference-resolve.js';
import { extractAstSymbols, type ExtractedSymbol } from '../services/symbolService.js';
import {
  looksBinary,
  MAX_VIEWABLE_FILE_BYTES,
  readRepositoryFileForView,
  RepositoryFileAccessError,
  type OmittedReason,
} from '../services/repository-file.js';
import { loadConfig } from '../core/workspace/config.js';
import { toErrorMessage, getErrorCode } from '../utils/errors.js';
import { isInPlace, resolveFeatureRepoPath } from '../utils/feature.js';
import { loadFeatureConfig } from '../core/workspace/workspace.js';
import { describeEditBoundaries, referenceRepoMessage } from '../core/workspace/edit-policy.js';
import { PathAccessError, assertWithin, errorResponse, hasTrustedLocalOrigin, resolveRepoPath, resolveWorkspacePath } from './request.js';

// A patch is allowed to be a few times the largest file shown in full: it holds both sides.
const MAX_DIFF_BYTES = MAX_VIEWABLE_FILE_BYTES * 4;

/** Mounted behind the server's guards. */
export function registerChangeRoutes(app: Hono): void {
  // Get git changes in workspace sub-repositories
  app.get('/api/workspace/:id/changes', async (c) => {
    try {
      const id = c.req.param('id');
      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, id);

      // Load feature config to get repo paths
      const feature = await loadFeatureConfig(workspacePath);
      if (!feature) {
        return c.json({ error: 'Workspace configuration not found.' }, 404);
      }

      const results: Array<{
        repoName: string;
        repoPath: string;
        files: Awaited<ReturnType<typeof listRepositoryChangesWithFingerprint>>['files'];
        error?: string;
      }> = [];
      const fingerprints: string[] = [];

      // Check git status in each repo (worktree, or source repo for in-place)
      for (const repoPath of feature.repos) {
        const repoName = path.basename(repoPath);
        const worktreePath = resolveFeatureRepoPath(feature, workspacePath, repoPath);

        try {
          const listing = await listRepositoryChangesWithFingerprint(worktreePath, c.req.query('include') === 'all');
          fingerprints.push(listing.fingerprint);

          results.push({
            repoName,
            repoPath: worktreePath,
            files: listing.files,
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          fingerprints.push(`error:${message}`);
          results.push({
            repoName,
            repoPath: worktreePath,
            files: [],
            error: message,
          });
        }
      }

      // A poller that already holds this state gets a small reply instead of
      // the full listing (100k entries for a large repository in Files mode).
      const token = createHash('sha1').update(JSON.stringify([id, feature.repos, fingerprints])).digest('hex');
      if (c.req.query('known') === token) return c.json({ unchanged: true, token });
      return c.json({ changes: results, token });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Get git diff for a specific file in workspace sub-repositories
  app.get('/api/workspace/:id/changes/diff', async (c) => {
    try {
      const id = c.req.param('id');
      const repoName = c.req.query('repo');
      const filePath = c.req.query('file');

      if (!repoName || !filePath) {
        return c.json({ error: 'Missing repo or file query parameter.' }, 400);
      }

      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, id);
      // Resolve by mode, manifest first: an in-place repo name may only resolve
      // to an exact manifest entry (its repos live outside the workspace), and
      // must never be shadowed by a stray same-named subdirectory inside the
      // workspace dir. Worktree mode keeps the path-containment guard.
      const feature = await loadFeatureConfig(workspacePath);
      let worktreePath: string;
      if (feature && isInPlace(feature)) {
        const matches = feature.repos.filter((r) => path.basename(r) === repoName);
        if (matches.length === 0) {
          return c.json({ error: `Unknown repo "${repoName}" in this workspace.` }, 404);
        }
        if (matches.length > 1) {
          return c.json({ error: `Repo name "${repoName}" is ambiguous in this workspace.` }, 400);
        }
        worktreePath = resolveFeatureRepoPath(feature, workspacePath, matches[0]!);
      } else {
        worktreePath = resolveRepoPath(workspacePath, repoName);
      }

      assertWithin(worktreePath, path.resolve(worktreePath, filePath));
      const normalizedFile = filePath.replace(/\\/g, '/');

      // Run git diff, disk file read, and git show HEAD in parallel
      const [diffResult, fileResult, originalResult] = await Promise.allSettled([
        execa('git', ['diff', 'HEAD', '--', filePath], { cwd: worktreePath, reject: false, maxBuffer: MAX_DIFF_BYTES }),
        readRepositoryFileForView(worktreePath, filePath),
        // Capped like the working copy: an oversized original reports isMaxBuffer instead of filling memory.
        execa('git', ['show', `HEAD:${normalizedFile}`], { cwd: worktreePath, reject: false, stripFinalNewline: false, maxBuffer: MAX_VIEWABLE_FILE_BYTES }),
      ]);

      let diff = '';
      // An enormous patch is as costly to send and to parse as an enormous file, so it is not sent.
      let diffOmitted = false;
      if (diffResult.status === 'fulfilled') {
        if (diffResult.value.isMaxBuffer) diffOmitted = true;
        else diff = diffResult.value.stdout || diffResult.value.stderr || '';
      }
      if (fileResult.status === 'rejected') {
        if (fileResult.reason instanceof RepositoryFileAccessError) throw new PathAccessError(fileResult.reason.message);
        throw fileResult.reason;
      }
      let fileContent = fileResult.value.content;
      let originalContent = '';
      // Why the full text was not loaded, if it was not. The viewer then shows the patch hunks only.
      let contentOmitted: OmittedReason | undefined = fileResult.value.omitted;
      let trackedAtHead = false;
      if (originalResult.status === 'fulfilled') {
        const original = originalResult.value;
        trackedAtHead = original.exitCode === 0 || Boolean(original.isMaxBuffer);
        if (original.isMaxBuffer) contentOmitted ??= 'too-large';
        else if (looksBinary(original.stdout || '')) contentOmitted ??= 'binary';
        else originalContent = original.stdout || '';
      }
      // Both sides or neither: a diff view of one real side against an empty one would mislead.
      if (contentOmitted) {
        fileContent = '';
        originalContent = '';
      }

      // Handle untracked new files if diff is empty but file exists on disk
      if (!diff && !diffOmitted && (fileContent || fileResult.value.omitted) && !trackedAtHead) {
        try {
          const untrackedDiff = await execa('git', ['diff', '--no-index', '--', '/dev/null', filePath], {
            cwd: worktreePath,
            reject: false,
            maxBuffer: MAX_DIFF_BYTES,
          });
          if (untrackedDiff.isMaxBuffer) diffOmitted = true;
          else diff = untrackedDiff.stdout || untrackedDiff.stderr || '';
        } catch {
          diff = '';
        }
      }
      // A diff too large to send means the file is too large to show in full as well.
      if (diffOmitted) {
        contentOmitted ??= 'too-large';
        fileContent = '';
        originalContent = '';
      }

      let symbols: ExtractedSymbol[] = [];
      if (fileContent) {
        try {
          symbols = await extractAstSymbols(filePath, fileContent);
        } catch {
          symbols = [];
        }
      }

      return c.json({ diff, fileContent, originalContent, symbols, ...(contentOmitted ? { contentOmitted } : {}), ...(diffOmitted ? { diffOmitted: true } : {}) });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Which repository file a path printed in a terminal or a document names.
  // The code view asks this instead of downloading the whole listing and matching it itself, and
  // the answer covers ignored files and paths relative to the directory the session runs in.
  app.get('/api/workspace/:id/files/resolve', async (c) => {
    try {
      const id = c.req.param('id');
      const reference = c.req.query('path');
      if (!reference) return c.json({ error: 'Missing path query parameter.' }, 400);
      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, id);
      const feature = await loadFeatureConfig(workspacePath);
      if (!feature) return c.json({ error: 'Workspace configuration not found.' }, 404);
      const repos = feature.repos.map((repoPath) => ({
        repoName: path.basename(repoPath),
        repoPath: resolveFeatureRepoPath(feature, workspacePath, repoPath),
        // Paths an assistant printed against the original checkout still name the same files in the workspace's copy.
        sourcePath: repoPath,
      }));
      return c.json(await resolveFileReference(reference, {
        repos,
        workspacePath,
        cwd: c.req.query('cwd') || undefined,
        listFiles: async (repo) => (await listRepositoryChangesWithFingerprint(repo.repoPath, true)).files.map((file) => file.file),
      }));
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Fast batch symbol extraction across all modified files in workspace
  app.get('/api/workspace/:id/changes/symbols', async (c) => {
    try {
      const id = c.req.param('id');
      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, id);
      const feature = await loadFeatureConfig(workspacePath);
      if (!feature) {
        return c.json({ error: 'Workspace configuration not found.' }, 404);
      }

      const allSymbols: Array<ExtractedSymbol & { repoName: string; repoPath: string; filePath: string }> = [];

      // Concurrently scan modified files across repositories in feature
      await Promise.all(
        feature.repos.map(async (repoPath) => {
          const repoName = path.basename(repoPath);
          const worktreePath = resolveFeatureRepoPath(feature, workspacePath, repoPath);

          try {
            // -z with --untracked-files=all keeps renames, files in new directories
            // and paths with spaces intact; plain porcelain quotes or folds them.
            const { stdout } = await execa(
              'git',
              ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '--untracked-files=all'],
              { cwd: worktreePath, stripFinalNewline: false },
            );

            const readPromises = parseGitStatus(stdout).map(async ({ file, type }) => {
              if (type === 'deleted') return; // Deleted files have no symbols on disk

              const ext = file.split('.').pop()?.toLowerCase();
              if (!ext || !['cs', 'ts', 'tsx', 'js', 'jsx', 'py', 'go', 'rs'].includes(ext)) {
                return;
              }

              try {
                const { content, omitted } = await readRepositoryFileForView(worktreePath, file);
                if (omitted) return; // too large or binary: not worth a synchronous parse
                const extracted = await extractAstSymbols(file, content);
                if (extracted && extracted.length > 0) {
                  for (const s of extracted) {
                    allSymbols.push({
                      ...s,
                      repoName,
                      repoPath: worktreePath,
                      filePath: file.replace(/\\/g, '/'),
                    });
                  }
                }
              } catch {
                // Ignore unreadable or missing files
              }
            });

            await Promise.all(readPromises);
          } catch {
            // Ignore repo git status errors
          }
        })
      );

      return c.json({ symbols: allSymbols });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Revert changes to specific files in workspace sub-repositories
  app.post('/api/workspace/:id/changes/revert', async (c) => {
    if (!hasTrustedLocalOrigin(c.req.header('origin'))) {
      return c.json({ error: 'A local browser origin is required.' }, 403);
    }

    try {
      const id = c.req.param('id');
      const body = await c.req.json().catch(() => null) as { repo?: string; files?: string[] } | null;
      const files = Array.isArray(body?.files) ? body.files.filter((f): f is string => typeof f === 'string' && f.trim().length > 0) : [];
      if (files.length === 0) {
        return c.json({ error: 'Missing files array in request body.' }, 400);
      }

      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, id);
      const feature = await loadFeatureConfig(workspacePath);

      const repoName = typeof body?.repo === 'string' && body.repo ? body.repo : (feature?.repos[0] ? path.basename(feature.repos[0]) : null);

      let worktreePath: string;
      if (feature && isInPlace(feature)) {
        const matches = repoName ? feature.repos.filter((r) => path.basename(r) === repoName) : feature.repos;
        if (matches.length === 0) {
          return c.json({ error: `Unknown repo in this workspace.` }, 404);
        }
        if (matches.length > 1) {
          return c.json({ error: `Ambiguous repository '${repoName}' in this workspace. Multiple repositories match this name.` }, 400);
        }
        const boundary = describeEditBoundaries(feature, workspacePath).find((b) => b.name === path.basename(matches[0]!));
        if (boundary && !boundary.editable) {
          return c.json({ error: referenceRepoMessage(boundary.name), code: 'REFERENCE_REPO' }, 409);
        }
        worktreePath = resolveFeatureRepoPath(feature, workspacePath, matches[0]!);
      } else {
        worktreePath = repoName ? resolveRepoPath(workspacePath, repoName) : workspacePath;
      }

      // Snapshot git index so staged changes can be restored with 100% fidelity on rollback
      let indexPath: string | null = null;
      let originalIndexBuf: Buffer | null = null;
      try {
        const { stdout: gitPathOut } = await execa('git', ['rev-parse', '--git-path', 'index'], { cwd: worktreePath });
        const relIndexPath = gitPathOut.trim();
        if (relIndexPath) {
          indexPath = path.resolve(worktreePath, relIndexPath);
          try {
            originalIndexBuf = await fs.readFile(indexPath);
          } catch (readErr) {
            if (getErrorCode(readErr) !== 'ENOENT') {
              return c.json({
                error: `Failed to snapshot Git index before revert: ${toErrorMessage(readErr)}`,
              }, 500);
            }
            originalIndexBuf = null;
          }
        }
      } catch (gitErr) {
        return c.json({
          error: `Failed to resolve Git index path before revert: ${toErrorMessage(gitErr)}`,
        }, 500);
      }

      // Preflight: inspect all paths, statuses, and take snapshots for rollback
      interface PreflightItem {
        resolvedFile: string;
        relFile: string;
        isUntracked: boolean;
        exists: boolean;
        originalContent?: Buffer;
        originalMode?: number;
      }

      const preflightItems: PreflightItem[] = [];
      for (const file of files) {
        const resolvedFile = assertWithin(worktreePath, path.join(worktreePath, file));
        const relFile = path.relative(worktreePath, resolvedFile);

        const { stdout: statusOut } = await execa('git', ['status', '--porcelain', '--', relFile], { cwd: worktreePath });
        const statusLine = statusOut.trim();
        if (!statusLine) {
          continue;
        }

        // Preflight unsupported statuses: conflicts (U, AA, DD), submodules (S), typechanges (T)
        const code = statusLine.slice(0, 2);
        if (code.includes('U') || code === 'AA' || code === 'DD') {
          return c.json({
            error: `Cannot revert '${relFile}': file has unmerged git conflicts ('${statusLine}'). Resolve conflicts first.`,
          }, 400);
        }
        if (code.includes('S') || code.includes('T')) {
          return c.json({
            error: `Cannot revert '${relFile}': file has unsupported git status ('${statusLine}').`,
          }, 400);
        }

        const isUntracked = statusLine.startsWith('??');
        let exists = false;
        let originalContent: Buffer | undefined;
        let originalMode: number | undefined;

        try {
          let handle: fs.FileHandle | null = null;
          try {
            if (typeof fs.open === 'function') {
              handle = await fs.open(resolvedFile, 'r');
            }
            if (handle && typeof handle.readFile === 'function') {
              const [content, stat] = await Promise.all([
                handle.readFile(),
                typeof handle.stat === 'function' ? handle.stat() : Promise.resolve(undefined),
              ]);
              originalContent = content;
              originalMode = stat?.mode;
              exists = true;
            } else {
              originalContent = await fs.readFile(resolvedFile);
              exists = true;
            }
          } finally {
            if (handle && typeof handle.close === 'function') {
              await handle.close();
            }
          }
        } catch (err) {
          if (getErrorCode(err) !== 'ENOENT') {
            throw err;
          }
          exists = false;
        }

        preflightItems.push({
          resolvedFile,
          relFile,
          isUntracked,
          exists,
          originalContent,
          originalMode,
        });
      }

      // Execution with rollback protection: if any operation fails, restore previous state
      const executedReverts: PreflightItem[] = [];
      try {
        for (const item of preflightItems) {
          if (item.isUntracked) {
            if (item.exists) {
              await fs.unlink(item.resolvedFile);
            }
          } else {
            await execa('git', ['checkout', 'HEAD', '--', item.relFile], { cwd: worktreePath });
          }
          executedReverts.push(item);
        }
      } catch (revertErr) {
        const rollbackErrors: string[] = [];

        // 1. Restore the Git index first if it was snapshotted
        if (indexPath && originalIndexBuf) {
          try {
            await fs.writeFile(indexPath, originalIndexBuf);
          } catch (indexErr) {
            rollbackErrors.push(`Failed to restore git index: ${toErrorMessage(indexErr)}`);
          }
        }

        // 2. Restore modified working tree files and metadata
        for (const item of executedReverts) {
          try {
            if (item.isUntracked) {
              if (item.exists && item.originalContent) {
                await fs.writeFile(item.resolvedFile, item.originalContent);
                if (item.originalMode !== undefined && typeof fs.chmod === 'function') {
                  try {
                    await fs.chmod(item.resolvedFile, item.originalMode);
                  } catch (chmodErr) {
                    rollbackErrors.push(`Failed to restore mode on ${item.relFile}: ${toErrorMessage(chmodErr)}`);
                  }
                }
              }
            } else {
              if (item.exists && item.originalContent) {
                await fs.writeFile(item.resolvedFile, item.originalContent);
                if (item.originalMode !== undefined && typeof fs.chmod === 'function') {
                  try {
                    await fs.chmod(item.resolvedFile, item.originalMode);
                  } catch (chmodErr) {
                    rollbackErrors.push(`Failed to restore mode on ${item.relFile}: ${toErrorMessage(chmodErr)}`);
                  }
                }
              } else if (!item.exists) {
                try {
                  await fs.unlink(item.resolvedFile);
                } catch (unlinkErr) {
                  if (getErrorCode(unlinkErr) !== 'ENOENT') {
                    rollbackErrors.push(`Failed to remove checked-out file ${item.relFile}: ${toErrorMessage(unlinkErr)}`);
                  }
                }
              }
            }
          } catch (restoreErr) {
            rollbackErrors.push(`Failed to restore ${item.relFile}: ${toErrorMessage(restoreErr)}`);
          }
        }

        if (rollbackErrors.length > 0) {
          return c.json({
            error: `Failed to revert files: ${toErrorMessage(revertErr)}. Warning: Rollback could not fully restore state: ${rollbackErrors.join('; ')}`,
          }, 500);
        }

        return c.json({
          error: `Failed to revert files: ${toErrorMessage(revertErr)}. Any modified files were rolled back.`,
        }, 500);
      }

      const reverted = preflightItems.map((item) => item.relFile);
      return c.json({ success: true, reverted });
    } catch (error) {
      return errorResponse(c, error);
    }
  });
}
