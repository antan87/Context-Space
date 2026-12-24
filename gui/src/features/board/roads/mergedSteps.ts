import type { RecentCommits } from '../../plan/whatsNew.js';

/** The ids of the plan's steps whose commits are in the main branch, in one order and as one string, so it compares by value. */
export function mergedSteps(recent: RecentCommits | undefined): string {
  const ids = new Set<string>();
  for (const repo of recent?.commits ?? []) for (const commit of repo.commits) if (commit.onBase) for (const step of commit.steps ?? []) ids.add(step);
  return [...ids].sort().join(' ');
}
