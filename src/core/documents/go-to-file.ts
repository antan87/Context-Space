/**
 * @module core/documents/go-to-file
 * Go to file (Ctrl P), as in VS Code, with what ContextSpace knows about each file: every file of the workspace's
 * repositories (tracked, and new ones Git does not ignore), and, for the few rows on screen, the last commit that
 * touched each one and how many lines it has.
 */

import { constants as fsConstants } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { execa } from 'execa';
import { getWorkspaceRepoPaths } from '../../utils/multi-git.js';

export interface RepoFile { repo: string; path: string }
export interface RepoFileList { files: RepoFile[]; truncated: boolean; problems: Array<{ repo: string; problem: string }> }
export interface FileFacts {
  path: string;
  /** The last commit that touched it; absent for a file Git does not track yet. */
  commit?: { sha: string; at: string; subject: string };
  /** Lines in the file as it is on disk; absent for a large or binary file. */
  lines?: number;
}

export class GoToFileError extends Error {
  constructor(message: string, readonly status: 400 | 404 = 400) {
    super(message);
  }
}

/** Most files listed for one workspace: past this the list says it is cut. */
export const MAX_FILES = 50_000;
/** Most files whose facts are read at once: about one screen of the list. */
export const MAX_FACTS = 20;
const COUNT_LIMIT_BYTES = 2_000_000;
const GIT_TIMEOUT_MS = 15_000;

/** Splits `git ls-files -z` output. */
export function parseLsFiles(stdout: string): string[] {
  return stdout.split('\0').filter(Boolean);
}

/** Every file of every repository in the workspace, repository by repository. */
export async function listRepoFiles(workspacePath: string, limit = MAX_FILES): Promise<RepoFileList> {
  const repos = await getWorkspaceRepoPaths(workspacePath);
  const files: RepoFile[] = [];
  const problems: RepoFileList['problems'] = [];
  let truncated = false;
  for (const repo of repos) {
    const listed = await execa('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--deduplicate'], {
      cwd: repo.path, reject: false, timeout: GIT_TIMEOUT_MS, stdin: 'ignore', stripFinalNewline: false,
    }).catch((error: unknown) => ({ exitCode: -1, stdout: '', stderr: error instanceof Error ? error.message : String(error) }));
    if (listed.exitCode !== 0) {
      problems.push({ repo: repo.name, problem: `${listed.stderr ?? ''}`.trim().split('\n')[0] || 'Its files could not be listed.' });
      continue;
    }
    for (const file of parseLsFiles(listed.stdout)) {
      if (files.length >= limit) { truncated = true; break; }
      files.push({ repo: repo.name, path: file });
    }
    if (truncated) break;
  }
  return { files, truncated, problems };
}

/** Parses `git log -1 --format=%h%x1f%cI%x1f%s`. */
export function parseLastCommit(stdout: string): FileFacts['commit'] | undefined {
  const [sha, at, ...subject] = stdout.trim().split('\x1f');
  return sha && at ? { sha, at, subject: subject.join('\x1f') } : undefined;
}

/** Counts lines as an editor shows them: a last line without a newline still counts; a file with a NUL byte is binary. */
export function countLines(content: Buffer): number | undefined {
  if (content.includes(0)) return undefined;
  if (content.length === 0) return 0;
  let n = 0;
  for (const byte of content) if (byte === 10) n++;
  return content[content.length - 1] === 10 ? n : n + 1;
}

/** The file's bytes for counting lines, only when it really is a file inside the repository (a linked folder that leads out is not). */
async function readInside(realRoot: string, full: string): Promise<Buffer | null> {
  let handle: fs.FileHandle | undefined;
  try {
    const real = await fs.realpath(full);
    if (!real.startsWith(realRoot + path.sep)) return null;
    // What it is, its size and its bytes all come from the one opened file, so one swapped or grown meanwhile is still
    // judged and bounded as it is. Opened without waiting (a pipe would wait for a writer) and without following a link
    // put there since the check above.
    handle = await fs.open(real, fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0) | (fsConstants.O_NOFOLLOW ?? 0));
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > COUNT_LIMIT_BYTES) return null;
    const bytes = Buffer.alloc(stat.size + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    return bytesRead > stat.size ? null : bytes.subarray(0, bytesRead);
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

/** The last commit and the line count of a few files of one repository. */
export async function readFileFacts(workspacePath: string, repoName: string, paths: string[]): Promise<FileFacts[]> {
  if (paths.length > MAX_FACTS) throw new GoToFileError(`Ask for at most ${MAX_FACTS} files at once.`);
  const repo = (await getWorkspaceRepoPaths(workspacePath)).find((r) => r.name === repoName);
  if (!repo) throw new GoToFileError(`This workspace has no repository called ${repoName}.`, 404);
  const root = path.resolve(repo.path);
  const realRoot = await fs.realpath(root).catch(() => root);
  return Promise.all(paths.map(async (file): Promise<FileFacts> => {
    const full = path.resolve(root, file);
    // Only files inside the repository, named as Git names them.
    if (path.isAbsolute(file) || full === root || !full.startsWith(root + path.sep)) throw new GoToFileError(`${file} is not a file of ${repoName}.`);
    const [log, content] = await Promise.all([
      // Literal: a name such as [a].ts is that file, not a pattern that matches a.ts.
      execa('git', ['--literal-pathspecs', 'log', '-1', '--format=%h%x1f%cI%x1f%s', '--', file], { cwd: root, reject: false, timeout: GIT_TIMEOUT_MS, stdin: 'ignore' })
        .catch(() => null),
      readInside(realRoot, full),
    ]);
    const commit = log && log.exitCode === 0 ? parseLastCommit(log.stdout) : undefined;
    const lines = content ? countLines(content) : undefined;
    return { path: file, ...(commit ? { commit } : {}), ...(lines !== undefined ? { lines } : {}) };
  }));
}
