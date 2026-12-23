/**
 * @module analyzers/analysis-cache
 * Persists per-repo analysis results in `.nexusflow-analysis-cache.json` at the
 * workspace root, keyed by this package's version plus a git content fingerprint
 * (HEAD SHA plus a signature of dirty files). Lets refresh/sync re-analyze only
 * repos whose content actually changed, while still re-running everything after
 * an upgrade so the generators never read stale analysis.
 */

import { createHash } from 'node:crypto';
import { constants, existsSync, readFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execa } from 'execa';

import type { ProjectAnalysis, RepoState } from '../types.js';
import { HEAD_AND_STATUS_ARGS, parseHeadAndStatus } from '../utils/multi-git.js';
import { resolveWorkspaceFilePath, resolveWorkspaceFilePathSync, BRAND_CONFIG, BRAND_NAME, CLI_NAME } from '../utils/constants.js';

/** Memoised own version; resolved once per process. */
let generatorVersion: string | undefined;

/**
 * This package's version, used as part of every repo fingerprint.
 *
 * Read locally rather than via `core/app/update-check`, which drags config loading
 * and the network update check into `core/`.
 */
export function getGeneratorVersion(): string {
  if (generatorVersion !== undefined) return generatorVersion;

  let resolved: string | undefined;
  try {
    let dir = path.dirname(fileURLToPath(import.meta.url));
    for (let i = 0; i < 5; i++) {
      const manifest = path.join(dir, 'package.json');
      if (existsSync(manifest)) {
        resolved = (JSON.parse(readFileSync(manifest, 'utf-8')) as { version?: string }).version;
        break;
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  } catch {
    // Fall through to the warning below.
  }

  if (!resolved) {
    // Say so rather than degrade quietly. A constant prefix keeps cache hits
    // correct within one installed copy, but it stops an upgrade from
    // invalidating anything — which is the whole reason the version is in the
    // key, so a silent fallback would restore the bug it was added to fix.
    console.warn(
      `  ⚠ Could not read ${BRAND_NAME}'s own version, so cached analysis will not be ` +
      `invalidated by an upgrade. Run \`${CLI_NAME} refresh --force\` after upgrading.`,
    );
    resolved = 'unknown';
  }

  generatorVersion = resolved;
  return resolved;
}

/** A cached analysis result for a single repo. */
export interface AnalysisCacheEntry {
  /** Directory name of the repo. */
  repoName: string;
  /** Content fingerprint of the repo when the analysis ran. */
  fingerprint: string;
  /** ISO timestamp of when the analysis ran. */
  analyzedAt: string;
  /** The cached analysis result. */
  analysis: ProjectAnalysis;
}

/** On-disk shape of the analysis cache. */
export interface AnalysisCache {
  version: 1;
  /** Entries keyed by repo name. */
  repos: Record<string, AnalysisCacheEntry>;
}

/**
 * Returns the path to the analysis cache file for a workspace.
 */
export function getAnalysisCachePath(workspacePath: string): string {
  return resolveWorkspaceFilePathSync(workspacePath, 'analysisCache').path;
}

/**
 * Loads the analysis cache, returning an empty skeleton when the file does
 * not exist or cannot be parsed.
 *
 * @param workspacePath - Absolute path to the workspace root.
 */
export async function loadAnalysisCache(
  workspacePath: string,
): Promise<AnalysisCache> {
  try {
    const resolved = await resolveWorkspaceFilePath(workspacePath, 'analysisCache');
    const raw = await fs.readFile(resolved.path, 'utf-8');
    const cache = JSON.parse(raw) as AnalysisCache;
    if (!cache.repos || typeof cache.repos !== 'object') {
      cache.repos = {};
    }
    return cache;
  } catch {
    return { version: 1, repos: {} };
  }
}

/**
 * Saves the analysis cache, pruning entries for repos that are no longer in
 * the given list of current repo names.
 *
 * @param workspacePath    - Absolute path to the workspace root.
 * @param cache            - The cache to persist.
 * @param currentRepoNames - Names of repos currently in the workspace; when
 *                           provided, entries for other repos are dropped.
 */
export async function saveAnalysisCache(
  workspacePath: string,
  cache: AnalysisCache,
  currentRepoNames?: string[],
): Promise<void> {
  if (currentRepoNames) {
    for (const name of Object.keys(cache.repos)) {
      if (!currentRepoNames.includes(name)) {
        delete cache.repos[name];
      }
    }
  }
  const primaryPath = path.join(workspacePath, BRAND_CONFIG.files.analysisCache.primary);
  await fs.mkdir(path.dirname(primaryPath), { recursive: true });
  const data = JSON.stringify(cache, null, 2) + '\n';
  await fs.writeFile(primaryPath, data, 'utf-8');
  const legacyFiles = [
    BRAND_CONFIG.files.analysisCache.legacy,
    ...(BRAND_CONFIG.files.analysisCache.fallbacks ?? []),
  ];
  for (const file of legacyFiles) {
    const candidatePath = path.join(workspacePath, file);
    if (candidatePath !== primaryPath) {
      try {
        await fs.unlink(candidatePath);
      } catch {}
    }
  }
}

export interface RepoStateOptions {
  /** Test seam: pretend the platform does (true) or does not (false) have a no-follow open flag. */
  hasNoFollow?: boolean;
}

/**
 * The fingerprint a cached analysis is stored under, or null when the repo has to be analyzed again: Git failed, or the
 * bytes of an uncommitted file cannot be read safely.
 *
 * It starts with this package's version, so that upgrading re-runs the
 * analysis the generators read from. Keyed on repo content alone, an upgrade that
 * improved them reached no existing workspace until someone happened to run
 * `refresh --force`. Including the version costs one local re-analysis per
 * upgrade — file IO, no tokens — and makes stale context impossible to serve by
 * default.
 */
export function analysisCacheKey(state: RepoState | null | undefined): string | null {
  return state?.coversContent ? state.fingerprint : null;
}

/**
 * Reads which commit a repo is on, and a fingerprint of its content: this package's version, the HEAD
 * commit SHA, and a hash of each dirty path plus its actual bytes (or symlink
 * target) when the tree is not clean. Editing, adding, or deleting an
 * uncommitted file therefore changes the fingerprint even when its size and
 * directory metadata stay unchanged.
 *
 * Where the platform cannot open a file without following links, the fingerprint is built from each
 * uncommitted file's size and timestamps instead. Reading metadata with `lstat` opens no
 * file and follows no link, so a link swapped in meanwhile leads nowhere. It is weaker than hashing the bytes
 * (an edit that keeps both the size and the timestamps goes unseen), which is acceptable for
 * "has this changed since the context was generated?" but not for reusing a cached analysis; `coversContent` tells
 * the two apart, and `analysisCacheKey` refuses the weaker one.
 *
 * It all comes from one `git status`. Starting a process is most of the cost of a small Git command, above all on
 * Windows, and a refresh reads this for every repo.
 *
 * @throws When Git cannot name the commit: not a repository, or no commit yet.
 */
export async function readRepoState(repoPath: string, options: RepoStateOptions = {}): Promise<RepoState> {
  const prefix = `nf${getGeneratorVersion()}:`;

  // `-uall` is essential: plain porcelain collapses an untracked directory to
  // `?? newdir/`, so editing a file inside it leaves the directory metadata
  // unchanged and used to produce a false cache hit / false "fresh" result.
  const status = await execa('git', [...HEAD_AND_STATUS_ARGS], { cwd: repoPath, reject: false });
  const { sha, files: entries } = parseHeadAndStatus(status.exitCode === 0 ? status.stdout : '');
  if (!sha) {
    // A broken index stops `status`, not reading the commit. With no commit at all, Git's own message is the error.
    const { stdout } = await execa('git', ['rev-parse', 'HEAD'], { cwd: repoPath });
    return { sha: stdout.trim(), dirty: false, fingerprint: null, coversContent: false };
  }
  if (entries.length === 0) {
    return { sha, dirty: false, fingerprint: `${prefix}${sha}`, coversContent: true };
  }

  const canReadSafely = options.hasNoFollow ?? typeof constants.O_NOFOLLOW === 'number';
  let coversContent = true;
  const dirty = createHash('sha256');
  for (const entry of entries.sort((a, b) => a.path.localeCompare(b.path))) {
    dirty.update(entry.code).update('\0').update(entry.path).update('\0');
    const filePath = path.join(repoPath, entry.path);
    try {
      // Reading the link itself never follows it. For ordinary files, the
      // no-follow flag closes the lstat/read race where an untrusted worktree
      // could swap a checked file for a symlink before its bytes were read.
      const target = await fs.readlink(filePath);
      dirty.update('symlink\0').update(target);
    } catch {
      if (!canReadSafely) {
        // Windows does not expose O_NOFOLLOW. An ordinary read after the
        // failed readlink probe would reintroduce a symlink-swap race.
        coversContent = false;
        try {
          const stat = await fs.lstat(filePath);
          dirty.update('meta\0').update(`${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.ino}`);
        } catch {
          dirty.update('missing\0');
        }
      } else {
        try {
          const flags = constants.O_RDONLY | constants.O_NOFOLLOW;
          dirty.update('file\0').update(await fs.readFile(filePath, { flag: flags }));
        } catch {
          // Deletions have no bytes to read; their status and path above are the
          // complete retained state that must invalidate the snapshot.
          dirty.update('missing\0');
        }
      }
    }
    dirty.update('\0');
  }

  const dirtyHash = dirty.digest('hex').slice(0, 12);
  return { sha, dirty: true, fingerprint: `${prefix}${sha}+${dirtyHash}`, coversContent };
}
