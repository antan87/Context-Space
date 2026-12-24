import { execa } from 'execa';
import type { Feature } from '../../types.js';
import { getIsolatedRepo } from '../../utils/feature.js';
import { detectDefaultBranch } from '../../utils/git.js';
import { referenceRepoNames } from '../workspace/edit-policy.js';

/** Each branch costs a question to GitHub, so only the latest ones are looked up. */
const EARLIER_BRANCH_LIMIT = 8;
const PUSHED_BRANCH_LIMIT = 4;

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

export interface PushedBranches {
  branches: PushedBranch[];
  /** False when some were left out: more than are looked up, or a record of Git that could not be read. */
  whole: boolean;
}

export interface PushedBranch {
  name: string;
  /** The commit was made on the branch this copy is on now, so the pull request is the work of now. */
  current: boolean;
}

/** How Git's record names an entry that made a commit here, rather than moved to one that was there already. */
const MADE_HERE = /^(commit\b|am\b|cherry-pick\b(?!: fast-forward)|revert\b|(rebase|pull)\b.*\((pick|merge|reword|edit|squash|fixup|continue)\)|(merge|pull)\b.*: Merge made by)/;

/**
 * The remote's branches that a commit made in this copy was pushed to, the latest commit first: an agent can push to
 * a pull request from a branch with another name. Git records every push on the remote branch, for all copies of the
 * repository together, so only the commits this copy made itself count. Never the main or base branch, and none for a
 * read-only reference.
 */
export async function pushedBranches(
  workspacePath: string,
  repo: { name: string; path: string },
  feature: Feature | null,
  current: string | null,
  remoteName: string | null,
): Promise<PushedBranches> {
  if (!feature || !remoteName || referenceRepoNames(feature, workspacePath).includes(repo.name)) return { branches: [], whole: true };
  let whole = true;
  const record = async (...args: string[]) => {
    const log = await execa('git', ['log', '-g', ...args, '--'], { cwd: repo.path, reject: false, timeout: 10_000, stdin: 'ignore' }).catch(() => null);
    if (log?.exitCode === 0) return log.stdout.split(/\r?\n/).filter(Boolean);
    whole = false;
    return [];
  };
  const remote = `refs/remotes/${remoteName}/`;
  const [made, onCurrent, pushes, main, remoteMain] = await Promise.all([
    record('-n', '1000', '--format=%H %gs', 'HEAD'),
    current ? record('-n', '1000', '--format=%H %gs', `refs/heads/${current}`) : [],
    record('--grep-reflog=^update by push', '--format=%H %gD', `--remotes=${remoteName}`),
    detectDefaultBranch(repo.path).catch(() => null),
    // This remote's own main branch: the one above is origin's.
    execa('git', ['symbolic-ref', '-q', `${remote}HEAD`], { cwd: repo.path, reject: false, timeout: 10_000, stdin: 'ignore' })
      .then(({ stdout }) => stdout.trim().slice(remote.length), () => ''),
  ]);
  const isolated = getIsolatedRepo(feature, repo.name) ?? getIsolatedRepo(feature, repo.path);
  const skip = new Set([current, main, remoteMain, isolated?.baseBranch?.trim(), 'HEAD']);
  const pushedTo = new Map<string, string[]>();
  for (const line of pushes) {
    const [sha, ref] = splitOnce(line);
    if (!ref.startsWith(remote)) continue;
    const name = ref.slice(remote.length).replace(/@\{[^}]*\}$/, '');
    if (!skip.has(name)) pushedTo.set(sha, [...(pushedTo.get(sha) ?? []), name]);
  }
  // Where the branch started, or was moved to, was made on another one. A rebase is recorded here only by its end.
  const here = new Set(onCurrent.map(splitOnce).filter(([, how]) => MADE_HERE.test(how) || /^(rebase|pull)\b.*\(finish\)/.test(how)).map(([sha]) => sha));
  const found = new Map<string, boolean>();
  for (const line of made) {
    const [sha, how] = splitOnce(line);
    if (!MADE_HERE.test(how)) continue;
    for (const name of pushedTo.get(sha) ?? []) found.set(name, found.get(name) || here.has(sha));
  }
  const branches = [...found].map(([name, isCurrent]) => ({ name, current: isCurrent }))
    .sort((a, b) => Number(b.current) - Number(a.current));
  return { branches: branches.slice(0, PUSHED_BRANCH_LIMIT), whole: whole && branches.length <= PUSHED_BRANCH_LIMIT };
}

function splitOnce(line: string): [string, string] {
  const at = line.indexOf(' ');
  return at < 0 ? [line, ''] : [line.slice(0, at), line.slice(at + 1)];
}
