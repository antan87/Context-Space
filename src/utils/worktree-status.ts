/**
 * @module utils/worktree-status
 * `git status` of a working tree, run once for everyone who asks in the same moment. Opening a workspace asks for its
 * changes, its repositories and its progress at once, and each of those needs the same status of the same folder.
 */

import * as path from 'node:path';
import { execa } from 'execa';

/** How long the first reader waits for others before git starts. */
const GATHER_MS = 20;

interface Gathering { mayRefreshIndex: boolean; output: Promise<string> }
const gathering = new Map<string, Gathering>();

/**
 * The NUL-separated porcelain v1 status, with every untracked file. Readers share a run only while it has not started, so
 * the answer is never older than the question: what was on disk when you asked is in it, also right before a commit.
 *
 * @param options.readOnly - Never rewrite the index or take index.lock, as a poller must not while the user runs git.
 *   A run shared with a reader that may do so, does: that reader would have done it at the same moment anyway.
 */
export function readWorktreeStatus(repoPath: string, options: { readOnly?: boolean } = {}): Promise<string> {
  const key = path.resolve(repoPath);
  const joined = gathering.get(key);
  if (joined) {
    joined.mayRefreshIndex ||= !options.readOnly;
    return joined.output;
  }
  const run: Gathering = {
    mayRefreshIndex: !options.readOnly,
    output: new Promise<void>((resolve) => { setTimeout(resolve, GATHER_MS); }).then(async () => {
      gathering.delete(key);
      const args = [...(run.mayRefreshIndex ? [] : ['--no-optional-locks']), 'status', '--porcelain=v1', '-z', '--untracked-files=all'];
      return (await execa('git', args, { cwd: repoPath, stripFinalNewline: false })).stdout;
    }),
  };
  gathering.set(key, run);
  return run.output;
}
