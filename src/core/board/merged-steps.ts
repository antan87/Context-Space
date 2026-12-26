/**
 * @module core/board/merged-steps
 * Which steps of the plan have their work in the main branch, by the `Plan-Step:` lines of the commits there. Asked of git directly:
 * the list of recent commits is cut at its newest, and names the pull request a commit came with instead of the branch it reached.
 */

import { detectDefaultBranch } from '../../utils/git.js';
import { askGit as git, gitStateFingerprint, reuseWhileGitStateIs } from '../../utils/git-state.js';
import { parsePlanStepTrailers } from '../commits/commit-log-format.js';

/** Longer than the roads look back, so a step is not lost at the edge. */
const SINCE = '45 days ago';
const NAMES_STEP = ['--extended-regexp', '--regexp-ignore-case', '--grep=^plan-step:', '--format=%x00%b'];

interface RepoSteps { merged: string[]; ahead: string[] }

async function stepsIn(repoPath: string, range: string[]): Promise<string[]> {
  const log = await git(repoPath, ['log', ...NAMES_STEP, ...range, '--']);
  // Thrown, so that no answer is not remembered as none
  if (!log.ok) throw new Error(log.reason);
  return [...new Set(log.stdout.split('\x00').flatMap(parsePlanStepTrailers))];
}

/** The main branch as the remote has it. Only a repository without one has nothing but its own. */
async function mainRef(repoPath: string): Promise<string | null> {
  const branch = await detectDefaultBranch(repoPath).catch(() => null);
  if (!branch) return null;
  for (const ref of [`refs/remotes/origin/${branch}`, `refs/heads/${branch}`]) {
    if ((await git(repoPath, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).ok) return ref;
  }
  return null;
}

async function repoSteps(repoPath: string): Promise<RepoSteps> {
  return reuseWhileGitStateIs(repoPath, 'merged-steps', await gitStateFingerprint(repoPath), async () => {
    const main = await mainRef(repoPath);
    if (!main) return { merged: [], ahead: [] };
    const [merged, ahead] = await Promise.all([stepsIn(repoPath, [`--since=${SINCE}`, main]), stepsIn(repoPath, ['--max-count=500', `${main}..HEAD`])]);
    return { merged, ahead };
  });
}

/** Sorted, so the same steps are the same answer. A step with work that is still on its way in any repository is not merged. */
export async function mergedSteps(repoPaths: readonly string[]): Promise<string[]> {
  const repos = await Promise.all(repoPaths.map((repo) => repoSteps(repo).catch((): RepoSteps => ({ merged: [], ahead: [] }))));
  const ahead = new Set(repos.flatMap((repo) => repo.ahead));
  return [...new Set(repos.flatMap((repo) => repo.merged))].filter((step) => !ahead.has(step)).sort();
}
