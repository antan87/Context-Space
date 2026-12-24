/**
 * @module core/workspace/worktree-skills
 * Copies a workspace's skill folders into its linked Git worktrees, hiding each
 * copy with its own `.gitignore` (`*`) and verifying ownership via content hash
 * and `git ls-files`. Never reads or writes `info/exclude`.
 */

import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { execa } from 'execa';

import { workspaceSkillFolders } from '../../harnesses/registry.js';
import { getIsolatedRepo, isInPlace, resolveFeatureRepoPath } from '../../utils/feature.js';
import { readRegularFile } from '../../utils/fs-safety.js';
import { acquireLock } from '../../utils/locks.js';
import type { Feature } from '../../types.js';

export const WORKTREE_SKILL_COPY_MARKER = '.contextspace-copy';
const GITIGNORE_FILE = '.gitignore';
const GITIGNORE_CONTENT = '*\n';
const STAGING_DIR_NAME = '.contextspace-staging';
const SYNC_LOCK_FILE = 'contextspace-skill-sync.lock';
const HASH_PREFIX = 'worktree-skill-v2\0';
const GIT_OVERRIDE_ENV_VARS = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_COMMON_DIR',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_LITERAL_PATHSPECS',
  'GIT_GLOB_PATHSPECS',
  'GIT_NOGLOB_PATHSPECS',
  'GIT_ICASE_PATHSPECS',
] as const;

export interface WorktreeSkillCopyMarker { source: string; hash: string }
export interface WorktreeSkillSyncOptions { rename?: typeof fs.rename }
export interface WorktreeSkillSyncResult {
  copied: string[];
  updated: string[];
  unchanged: string[];
  skipped: string[];
  removed: string[];
  warnings: string[];
}

type WalkEntry =
  | { kind: 'dir'; rel: string }
  | { kind: 'other'; rel: string }
  | { kind: 'file'; rel: string; bytes: Uint8Array; mode: number };

type Ownership =
  | { kind: 'none' }
  | { kind: 'owned'; marker: WorktreeSkillCopyMarker }
  | { kind: 'unowned'; reason: string };

const norm = (p: string): string => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
const nameKey = (n: string): string => (process.platform === 'win32' ? n.toLowerCase() : n);
const sameName = (a: string, b: string): boolean => nameKey(a) === nameKey(b);
const tryRealpath = (p: string): Promise<string | null> => fs.realpath(p).catch(() => null);
const isDir = (p: string): Promise<boolean> => fs.stat(p).then((s) => s.isDirectory(), () => false);
const isRealDir = (p: string): Promise<boolean> => fs.lstat(p).then((s) => s.isDirectory(), () => false);

function cleanGitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of GIT_OVERRIDE_ENV_VARS) delete env[key];
  return env;
}

function runGit(cwd: string, args: readonly string[]) {
  return execa('git', [...args], { cwd, reject: false, extendEnv: false, env: cleanGitEnv() });
}

function isWithin(root: string, target: string): boolean {
  const rel = path.relative(norm(root), norm(target));
  return Boolean(rel) && rel !== '.' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

async function renameWithRetry(src: string, dst: string, renameFn: typeof fs.rename = fs.rename): Promise<void> {
  for (let attempt = 1; attempt <= 8; attempt++) {
    try { return await renameFn(src, dst); } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if ((code === 'EPERM' || code === 'EACCES' || code === 'EBUSY') && attempt < 8) {
        await new Promise((r) => setTimeout(r, attempt * 15));
      } else throw error;
    }
  }
}

/** Returns the worktree's own `<git-dir>` iff `repoPath` is a real linked Git worktree root. */
async function resolveLinkedWorktreeGitDir(repoPath: string): Promise<string | null> {
  const absRepo = path.resolve(repoPath);
  if (!(await isRealDir(absRepo))) return null;
  const [realRepo, realParent] = await Promise.all([tryRealpath(absRepo), tryRealpath(path.dirname(absRepo))]);
  if (!realRepo || !realParent || norm(realRepo) !== norm(path.join(realParent, path.basename(absRepo)))) return null;

  const { exitCode, stdout } = await runGit(realRepo, ['rev-parse', '--git-dir', '--git-common-dir', '--show-toplevel']);
  const lines = exitCode === 0 ? stdout.trim().split(/\r?\n/) : [];
  if (lines.length < 3) return null;

  const [realGitDir, realCommonDir, realTop] = await Promise.all(
    lines.slice(0, 3).map((line) => tryRealpath(path.resolve(realRepo, line.trim()))),
  );
  if (!realGitDir || !realCommonDir || !realTop) return null;
  if (norm(realGitDir) === norm(realCommonDir) || norm(realTop) !== norm(realRepo)) return null;

  // Verify Git's back-pointer `<git-dir>/gitdir` points to this exact worktree root.
  const backPointer = (await fs.readFile(path.join(realGitDir, 'gitdir'), 'utf8').catch(() => '')).trim();
  const backRoot = backPointer ? await tryRealpath(path.dirname(path.resolve(realGitDir, backPointer))) : null;
  return backRoot && norm(backRoot) === norm(realRepo) ? realGitDir : null;
}

/** What Git tracks under a top folder such as `.agents`, separated by NUL, or null when Git cannot say. */
type TrackedPaths = (topFolder: string) => Promise<string | null>;

const askTrackedPaths = (repoPath: string): TrackedPaths => async (topFolder) => {
  const { exitCode, stdout } = await runGit(repoPath, ['ls-files', '-z', '--', `:(literal,icase)${topFolder}`]);
  return exitCode === 0 ? stdout : null;
};

/**
 * Asks Git once per top folder. The answer may be a moment old, so use it only to decide what to leave alone:
 * `verifyBackupUnchanged` asks Git again for every copy that is about to be replaced or removed.
 */
function rememberTrackedPaths(ask: TrackedPaths): TrackedPaths {
  const answers = new Map<string, Promise<string | null>>();
  return (topFolder) => {
    const answer = answers.get(topFolder) ?? ask(topFolder);
    answers.set(topFolder, answer);
    return answer;
  };
}

async function hasTrackedConflict(tracked: TrackedPaths, relPosix: string): Promise<boolean> {
  const segments = relPosix.split('/').filter(Boolean);
  if (segments.length === 0) return true;
  const stdout = await tracked(segments[0]!);
  if (stdout === null) return true;
  if (!stdout) return false;

  const targetLower = relPosix.toLowerCase();
  const ancestorsLower = new Set<string>();
  for (let i = 1; i < segments.length; i++) {
    ancestorsLower.add(segments.slice(0, i).join('/').toLowerCase());
  }

  for (const rawEntry of stdout.split('\0')) {
    if (!rawEntry) continue;
    const entryLower = rawEntry.toLowerCase();
    if (ancestorsLower.has(entryLower) || entryLower === targetLower || entryLower.startsWith(`${targetLower}/`)) {
      return true;
    }
  }
  return false;
}

async function inspectTargetFolder(repoPath: string, segments: readonly string[]): Promise<'dir' | 'missing' | 'blocked'> {
  let cur = repoPath;
  for (const seg of segments) {
    cur = path.join(cur, seg);
    try { if (!(await fs.lstat(cur)).isDirectory()) return 'blocked'; }
    catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'blocked'; }
  }
  return 'dir';
}

async function walkTree(root: string, followSafeSymlinks: boolean, onEntry: (e: WalkEntry) => Promise<void> | void): Promise<void> {
  const rootReal = await tryRealpath(root);
  const ancestors = new Set<string>(rootReal ? [norm(rootReal)] : []);

  const visitDir = async (dir: string, rel: string, real: string | null): Promise<void> => {
    const key = real ? norm(real) : null;
    if (key && ancestors.has(key)) return;
    await onEntry({ kind: 'dir', rel });
    if (key) ancestors.add(key);
    try { await walk(dir, rel); } finally { if (key) ancestors.delete(key); }
  };

  const walk = async (dir: string, prefix: string): Promise<void> => {
    const entries = (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (rel === WORKTREE_SKILL_COPY_MARKER || rel === GITIGNORE_FILE) continue;
      const full = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        await visitDir(full, rel, await tryRealpath(full));
      } else if (entry.isFile()) {
        const file = await readRegularFile(full);
        if (!file) throw new Error(`"${full}" changed while it was read.`);
        await onEntry({ kind: 'file', rel, bytes: file.bytes, mode: file.mode & 0o777 });
      } else if (followSafeSymlinks && entry.isSymbolicLink()) {
        const [stat, real] = await Promise.all([fs.stat(full).catch(() => null), tryRealpath(full)]);
        if (!stat || !rootReal || !real || !isWithin(rootReal, real)) continue;
        if (stat.isDirectory()) { await visitDir(full, rel, real); continue; }
        const file = await readRegularFile(real);
        if (file) await onEntry({ kind: 'file', rel, bytes: file.bytes, mode: file.mode & 0o777 });
      } else if (!followSafeSymlinks) {
        await onEntry({ kind: 'other', rel });
      }
    }
  };
  await walk(root, '');
}

function feedHash(hash: ReturnType<typeof createHash>, e: WalkEntry): void {
  if (e.kind === 'dir') hash.update(`D\0${e.rel}\0`);
  else if (e.kind === 'other') hash.update(`X\0${e.rel}\0`);
  else {
    const exec = process.platform === 'win32' ? '' : (e.mode & 0o111) ? '1' : '0';
    hash.update(`F\0${e.rel}\0${exec}\0${e.bytes.byteLength}\0`).update(e.bytes).update('\0');
  }
}

async function hashTree(root: string, isSource: boolean): Promise<string> {
  const hash = createHash('sha256').update(HASH_PREFIX);
  await walkTree(root, isSource, (e) => feedHash(hash, e));
  if (isSource) return hash.update(`G\0${GITIGNORE_CONTENT}\0`).digest('hex');

  const ignore = await readRegularFile(path.join(root, GITIGNORE_FILE));
  if (ignore) hash.update('G\0').update(ignore.bytes).update('\0');
  else hash.update('G_MISSING\0');
  return hash.digest('hex');
}

/** What the marker of a copy says, or why it says nothing. */
async function readMarker(copyDir: string): Promise<WorktreeSkillCopyMarker | 'missing' | 'not a regular file' | 'invalid JSON'> {
  const markerPath = path.join(copyDir, WORKTREE_SKILL_COPY_MARKER);
  try {
    const file = await readRegularFile(markerPath);
    if (!file) return (await fs.lstat(markerPath).catch(() => null)) ? 'not a regular file' : 'missing';
    const parsed = JSON.parse(file.bytes.toString('utf8')) as { source?: unknown; hash?: unknown } | null;
    return {
      source: typeof parsed?.source === 'string' ? parsed.source.trim() : '',
      hash: typeof parsed?.hash === 'string' ? parsed.hash.trim() : '',
    };
  } catch {
    return 'invalid JSON';
  }
}

async function inspectOwnership(
  copyDir: string,
  tracked: TrackedPaths,
  relPosix: string,
  skillName: string,
  variants: readonly string[],
): Promise<Ownership> {
  const marker = await readMarker(copyDir);
  if (marker === 'missing') return { kind: 'none' };
  if (typeof marker === 'string') return { kind: 'unowned', reason: `marker is ${marker}` };
  const { source, hash } = marker;
  const isChildOfVariant = (v: string): boolean => isWithin(v, source) && !path.relative(norm(v), norm(source)).includes(path.sep);
  if (!source || !hash || !path.isAbsolute(source) || !sameName(path.basename(source), skillName) || !variants.some(isChildOfVariant)) {
    return { kind: 'unowned', reason: 'marker does not belong to this workspace skill' };
  }
  if (await hasTrackedConflict(tracked, relPosix)) return { kind: 'unowned', reason: 'folder or parent path is tracked by Git' };
  if ((await hashTree(copyDir, false)) !== hash) return { kind: 'unowned', reason: 'contents do not match marker hash' };
  return { kind: 'owned', marker };
}

type SwapOutcome = { status: 'done' } | { status: 'skipped'; reason: string };

/**
 * Clear only what a sync left behind: unfinished `new-*` copies, which are
 * always rebuilt from the workspace. `old-*` backups (which can hold a
 * person's edit) and any other file stay. The folder goes only when empty.
 */
const OWN_NEW_COPY = /^new-.+-[0-9a-f]{8}$/;

/** The staging .gitignore counts as ours only when it is a plain file holding exactly what a sync writes. */
async function isOwnIgnore(ignorePath: string): Promise<boolean> {
  return (await readRegularFile(ignorePath).catch(() => null))?.bytes.toString('utf8') === GITIGNORE_CONTENT;
}

async function clearOwnStaging(stagingRoot: string): Promise<string[]> {
  const entries = await fs.readdir(stagingRoot).catch(() => [] as string[]);
  const kept: string[] = [];
  for (const name of entries) {
    const entryPath = path.join(stagingRoot, name);
    // Only the exact shape a sync makes: new-<skill>-<8 hex>, a real folder.
    const ours = OWN_NEW_COPY.test(name) && (await fs.lstat(entryPath).catch(() => null))?.isDirectory();
    if (ours) await fs.rm(entryPath, { recursive: true, force: true });
    else if (name !== GITIGNORE_FILE || !(await isOwnIgnore(entryPath))) kept.push(name);
  }
  if (kept.length === 0) await fs.rm(stagingRoot, { recursive: true, force: true }).catch(() => {});
  return kept;
}

async function ensureStagingDir(stagingRoot: string): Promise<void> {
  await fs.mkdir(stagingRoot, { recursive: true });
  const ignorePath = path.join(stagingRoot, GITIGNORE_FILE);
  try {
    // 'wx' never follows or replaces something that is there.
    await fs.writeFile(ignorePath, GITIGNORE_CONTENT, { encoding: 'utf8', flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    if (!(await isOwnIgnore(ignorePath))) throw new Error(`"${ignorePath}" is not the staging .gitignore a sync writes; left it alone.`);
  }
}

async function verifyBackupUnchanged(
  backupDir: string,
  repoPath: string,
  relPosix: string,
  expectedMarker: WorktreeSkillCopyMarker,
): Promise<boolean> {
  const marker = await readMarker(backupDir);
  if (typeof marker === 'string' || marker.source !== expectedMarker.source || marker.hash !== expectedMarker.hash) return false;
  if (await hasTrackedConflict(askTrackedPaths(repoPath), relPosix)) return false;
  return (await hashTree(backupDir, false)) === expectedMarker.hash;
}

async function installSkillCopy(
  sourceRoot: string,
  stagingRoot: string,
  repoPath: string,
  relPosix: string,
  targetPath: string,
  skillName: string,
  desiredSource: string,
  expectedMarker: WorktreeSkillCopyMarker | null,
  renameFn: typeof fs.rename,
): Promise<SwapOutcome> {
  const token = randomUUID().slice(0, 8);
  const stagedDir = path.join(stagingRoot, `new-${skillName}-${token}`);
  const backupDir = expectedMarker ? path.join(stagingRoot, `old-${skillName}-${token}`) : null;
  let movedOld = false;

  try {
    await ensureStagingDir(stagingRoot);
    await fs.mkdir(stagedDir, { recursive: true });
    await walkTree(sourceRoot, true, async (e) => {
      if (e.kind === 'other') return;
      const dst = path.join(stagedDir, ...e.rel.split('/'));
      if (e.kind === 'dir') { await fs.mkdir(dst, { recursive: true }); return; }
      await fs.mkdir(path.dirname(dst), { recursive: true });
      await fs.writeFile(dst, e.bytes);
      if (process.platform !== 'win32') await fs.chmod(dst, e.mode).catch(() => {});
    });
    await fs.writeFile(path.join(stagedDir, GITIGNORE_FILE), GITIGNORE_CONTENT, 'utf8');
    const marker: WorktreeSkillCopyMarker = { source: desiredSource, hash: await hashTree(stagedDir, false) };
    await fs.writeFile(path.join(stagedDir, WORKTREE_SKILL_COPY_MARKER), `${JSON.stringify(marker, null, 2)}\n`, 'utf8');

    if (backupDir && expectedMarker) {
      await renameWithRetry(targetPath, backupDir, renameFn);
      movedOld = true;
      if (!(await verifyBackupUnchanged(backupDir, repoPath, relPosix, expectedMarker))) {
        await renameWithRetry(backupDir, targetPath, renameFn);
        movedOld = false;
        await fs.rm(stagedDir, { recursive: true, force: true }).catch(() => {});
        return { status: 'skipped', reason: 'contents changed during sync' };
      }
    }

    await renameWithRetry(stagedDir, targetPath, renameFn);
  } catch (error) {
    if (movedOld && backupDir) await renameWithRetry(backupDir, targetPath, renameFn).catch(() => {});
    await fs.rm(stagedDir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
  if (backupDir) await fs.rm(backupDir, { recursive: true, force: true }).catch(() => {});
  return { status: 'done' };
}

async function removeSkillCopy(
  targetPath: string,
  stagingRoot: string,
  repoPath: string,
  relPosix: string,
  skillName: string,
  expectedMarker: WorktreeSkillCopyMarker,
  renameFn: typeof fs.rename,
): Promise<SwapOutcome> {
  const token = randomUUID().slice(0, 8);
  const backupDir = path.join(stagingRoot, `old-${skillName}-${token}`);
  let movedOld = false;

  try {
    await ensureStagingDir(stagingRoot);
    await renameWithRetry(targetPath, backupDir, renameFn);
    movedOld = true;
    if (!(await verifyBackupUnchanged(backupDir, repoPath, relPosix, expectedMarker))) {
      await renameWithRetry(backupDir, targetPath, renameFn);
      return { status: 'skipped', reason: 'contents changed during sync' };
    }
    await fs.rm(backupDir, { recursive: true, force: true });
    return { status: 'done' };
  } catch (error) {
    if (movedOld) await renameWithRetry(backupDir, targetPath, renameFn).catch(() => {});
    throw error;
  }
}

/** Syncs workspace skill copies into a single linked Git worktree. */
export async function syncWorktreeSkills(
  workspacePath: string,
  repoPath: string,
  options: WorktreeSkillSyncOptions = {},
): Promise<WorktreeSkillSyncResult> {
  const absRepo = path.resolve(repoPath);
  const renameFn = options.rename ?? fs.rename;
  const result: WorktreeSkillSyncResult = { copied: [], updated: [], unchanged: [], skipped: [], removed: [], warnings: [] };

  if (!(await isDir(workspacePath))) return result;
  const gitDir = await resolveLinkedWorktreeGitDir(absRepo);
  if (!gitDir) return result;

  const [realWorkspace, realRepo] = await Promise.all([tryRealpath(workspacePath), tryRealpath(absRepo)]);
  if (norm(realWorkspace ?? workspacePath) === norm(realRepo ?? absRepo)) return result;

  const releaseLock = await acquireLock(path.join(gitDir, SYNC_LOCK_FILE), {
    staleMs: 30_000,
    timeoutMs: 15_000,
    timeoutMessage: `Timed out waiting to sync worktree skills for ${absRepo}`,
  });

  const askNow = askTrackedPaths(absRepo);
  const tracked = rememberTrackedPaths(askNow);
  try {
    for (const folder of workspaceSkillFolders()) {
      const segments = folder.split('/');
      const sourceFolder = path.resolve(workspacePath, ...segments);
      const preferredBase = path.resolve(realWorkspace ?? workspacePath, ...segments);
      const variants = [...new Set([sourceFolder, preferredBase, await tryRealpath(sourceFolder)].filter(Boolean) as string[])];

      const folderState = await inspectTargetFolder(absRepo, segments);
      if (folderState === 'blocked') continue;

      const targetFolder = path.join(absRepo, ...segments);
      const stagingParent = path.dirname(targetFolder);
      const stagingRoot = path.join(stagingParent, STAGING_DIR_NAME);
      const stagingRelPosix = [...segments.slice(0, -1), STAGING_DIR_NAME].join('/');

      let stagingBlocked = false;
      if (await isRealDir(stagingParent)) {
        const stagingStat = await fs.lstat(stagingRoot).catch((e) => ((e as NodeJS.ErrnoException).code === 'ENOENT' ? null : Promise.reject(e)));
        if (stagingStat) {
          if (!stagingStat.isDirectory() || await hasTrackedConflict(askNow, stagingRelPosix)) {
            stagingBlocked = true;
          } else {
            const kept = await clearOwnStaging(stagingRoot);
            if (kept.length > 0) result.warnings.push(`Kept ${kept.length} item(s) in "${stagingRelPosix}" that a sync did not finish or did not make: check them by hand.`);
          }
        }
      }
      if (!stagingBlocked && await hasTrackedConflict(tracked, stagingRelPosix)) stagingBlocked = true;

      try {
        const sourceEntries = await fs.readdir(sourceFolder, { withFileTypes: true }).catch(() => []);
        const skillNames: string[] = [];
        for (const entry of sourceEntries) {
          if (!entry.name.startsWith('.') && (entry.isDirectory() || (entry.isSymbolicLink() && await isDir(path.join(sourceFolder, entry.name))))) {
            skillNames.push(entry.name);
          }
        }
        skillNames.sort();
        const skillSet = new Set(skillNames.map(nameKey));

        if (folderState === 'dir') {
          for (const entry of await fs.readdir(targetFolder, { withFileTypes: true }).catch(() => [])) {
            if (entry.name.startsWith('.') || skillSet.has(nameKey(entry.name))) continue;
            const entryPath = path.join(targetFolder, entry.name);
            if (!(await isRealDir(entryPath))) continue;
            const relPosix = `${folder}/${entry.name}`;
            try {
              const own = await inspectOwnership(entryPath, tracked, relPosix, entry.name, variants);
              if (own.kind === 'owned') {
                if (stagingBlocked) { result.warnings.push(`Left "${relPosix}" untouched (staging path is blocked or tracked by Git).`); continue; }
                const outcome = await removeSkillCopy(entryPath, stagingRoot, absRepo, relPosix, entry.name, own.marker, renameFn);
                if (outcome.status === 'done') result.removed.push(relPosix);
                else result.warnings.push(`Left "${relPosix}" untouched (${outcome.reason}).`);
              } else if (own.kind === 'unowned') {
                result.warnings.push(`Left "${relPosix}" untouched (${own.reason}).`);
              }
            } catch (error) {
              result.warnings.push(`Failed to remove "${relPosix}": ${error instanceof Error ? error.message : String(error)}`);
            }
          }
        }

        let ensuredDir = folderState === 'dir';
        for (const skillName of skillNames) {
          const relPosix = `${folder}/${skillName}`;
          const targetPath = path.join(targetFolder, skillName);
          const sourceSkill = path.join(sourceFolder, skillName);
          const desiredSource = path.join(preferredBase, skillName);
          try {
            const stat = await fs.lstat(targetPath).catch((e) => ((e as NodeJS.ErrnoException).code === 'ENOENT' ? null : Promise.reject(e)));

            if (!stat) {
              if (await hasTrackedConflict(askNow, relPosix)) {
                result.warnings.push(`Left "${relPosix}" untouched (path or parent is tracked by Git).`);
                result.skipped.push(relPosix);
                continue;
              }
              if (stagingBlocked) {
                result.warnings.push(`Left "${relPosix}" untouched (staging path is blocked or tracked by Git).`);
                result.skipped.push(relPosix);
                continue;
              }
              if (!ensuredDir) { await fs.mkdir(targetFolder, { recursive: true }); ensuredDir = true; }
              await installSkillCopy(sourceSkill, stagingRoot, absRepo, relPosix, targetPath, skillName, desiredSource, null, renameFn);
              result.copied.push(relPosix);
              continue;
            }
            if (stat.isDirectory()) {
              const own = await inspectOwnership(targetPath, tracked, relPosix, skillName, variants);
              if (own.kind === 'owned') {
                if (own.marker.hash === (await hashTree(sourceSkill, true)) && norm(own.marker.source) === norm(desiredSource)) {
                  result.unchanged.push(relPosix);
                } else if (stagingBlocked) {
                  result.warnings.push(`Left "${relPosix}" untouched (staging path is blocked or tracked by Git).`);
                  result.skipped.push(relPosix);
                } else {
                  const outcome = await installSkillCopy(sourceSkill, stagingRoot, absRepo, relPosix, targetPath, skillName, desiredSource, own.marker, renameFn);
                  if (outcome.status === 'done') result.updated.push(relPosix);
                  else {
                    result.warnings.push(`Left "${relPosix}" untouched (${outcome.reason}).`);
                    result.skipped.push(relPosix);
                  }
                }
                continue;
              }
              if (own.kind === 'unowned') result.warnings.push(`Left "${relPosix}" untouched (${own.reason}).`);
            }
            result.skipped.push(relPosix);
          } catch (error) {
            result.warnings.push(`Failed to sync "${relPosix}": ${error instanceof Error ? error.message : String(error)}`);
            result.skipped.push(relPosix);
          }
        }
      } finally {
        if (!stagingBlocked) {
          await clearOwnStaging(stagingRoot).catch(() => {});
        }
      }
    }
  } finally {
    await releaseLock().catch(() => {});
  }
  return result;
}

async function resolveWorkspaceWorktreePaths(workspacePath: string, feature: Feature): Promise<string[]> {
  const realWorkspace = await tryRealpath(workspacePath);
  if (!realWorkspace) return [];

  const protectedKeys = new Set<string>();
  for (const src of isInPlace(feature) ? [...(feature.repos ?? []), ...(feature.originalRepos ?? [])] : [...(feature.originalRepos ?? [])]) {
    protectedKeys.add(norm(src));
    const real = await tryRealpath(src);
    if (real) protectedKeys.add(norm(real));
  }

  const recorded = !isInPlace(feature)
    ? (feature.repos ?? []).map((r) => resolveFeatureRepoPath(feature, workspacePath, r))
    : (feature.repos ?? []).map((r) => getIsolatedRepo(feature, r)?.worktreePath).filter((p): p is string => Boolean(p));

  const resolvedWs = path.resolve(workspacePath);
  const deduped = new Map<string, string>();
  for (const raw of recorded) {
    const candidate = path.resolve(raw);
    const rel = isWithin(resolvedWs, candidate) ? path.relative(resolvedWs, candidate)
      : isWithin(realWorkspace, candidate) ? path.relative(realWorkspace, candidate) : null;
    if (!rel || !(await isRealDir(candidate))) continue;
    const real = await tryRealpath(candidate);
    if (!real || norm(real) !== norm(path.resolve(realWorkspace, rel))) continue;
    if (protectedKeys.has(norm(candidate)) || protectedKeys.has(norm(real))) continue;
    if (!deduped.has(norm(real))) deduped.set(norm(real), candidate);
  }
  return [...deduped.values()];
}

/** Syncs workspace skills into every linked Git worktree ContextSpace recorded for `feature`. */
export async function syncWorkspaceWorktreeSkills(workspacePath: string, feature: Feature): Promise<void> {
  for (const repoPath of await resolveWorkspaceWorktreePaths(workspacePath, feature)) {
    try {
      const res = await syncWorktreeSkills(workspacePath, repoPath);
      for (const warning of res.warnings) console.warn(`[worktree-skills] ${repoPath}: ${warning}`);
    } catch (error) {
      console.warn(`[worktree-skills] ${repoPath}: failed to sync skills (${error instanceof Error ? error.message : String(error)})`);
    }
  }
}
