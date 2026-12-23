import { execa } from 'execa';
import type { Feature } from '../../types.js';
import { getIsolatedRepo } from '../../utils/feature.js';
import { detectDefaultBranch } from '../../utils/git.js';
import { referenceRepoNames } from '../workspace/edit-policy.js';

/** Each branch costs a question to GitHub, so only the latest ones are looked up. */
const EARLIER_BRANCH_LIMIT = 8;

/** Branch names in Git's own record of a checkout's switches (`git log -g --format=%gs`), the latest first. */
export function branchesInReflog(subjects: string): string[] {
  const names = subjects.split(/\r?\n/).flatMap((line) => {
    const move = /^checkout: moving from (\S+) to (\S+)$/.exec(line);
    return move ? [move[2]!, move[1]!] : [];
  });
  // A bare commit id is a look at an old commit, not a branch.
  return [...new Set(names)].filter((name) => name !== 'HEAD' && !/^[0-9a-f]{7,64}$/.test(name));
}

/**
 * The branches this work's own copy of a repository was on before the current one, the latest first. Git keeps that
 * record per worktree, so nothing is stored for it. None for a read-only reference: its record is the person's own.
 */
export async function earlierBranches(
  workspacePath: string,
  repo: { name: string; path: string },
  feature: Feature | null,
  current: string | null,
): Promise<string[]> {
  if (!feature || referenceRepoNames(feature, workspacePath).includes(repo.name)) return [];
  const [log, main] = await Promise.all([
    execa('git', ['log', '-g', '--grep-reflog=^checkout: moving', '-n', '200', '--format=%gs', 'HEAD', '--'], { cwd: repo.path, reject: false, timeout: 10_000, stdin: 'ignore' }).catch(() => null),
    detectDefaultBranch(repo.path).catch(() => null),
  ]);
  if (!log || log.exitCode !== 0) return [];
  const isolated = getIsolatedRepo(feature, repo.name) ?? getIsolatedRepo(feature, repo.path);
  const skip = new Set([current, main, isolated?.baseBranch?.trim()]);
  return branchesInReflog(log.stdout).filter((name) => !skip.has(name)).slice(0, EARLIER_BRANCH_LIMIT);
}
