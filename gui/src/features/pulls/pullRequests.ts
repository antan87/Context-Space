/**
 * The workspace's pull requests, read from GitHub by the server, for the Pull requests view beside the chat. The shapes
 * follow `src/core/pull-request-view.ts`.
 */
import { useQuery } from '@tanstack/react-query';
import { apiFetch } from '../../lib/api/client.js';

export type PullRequestState = 'OPEN' | 'MERGED' | 'CLOSED';

export interface PullRequestListItem { repo: string; number: number; title: string; state: PullRequestState; url: string }
export interface PullRequestList { pullRequests: PullRequestListItem[]; notes: Array<{ repo: string; note: string }>; pending: boolean }

export interface DiffLine { kind: ' ' | '+' | '-'; text: string; old?: number; new?: number }
export interface DiffHunk { header: string; lines: DiffLine[] }
export interface DiffFile { path: string; from?: string; binary: boolean; hunks: DiffHunk[]; more: number }
export interface PullRequestFile { path: string; additions: number; deletions: number; change: string; diff?: DiffFile }
export interface PullRequestComment { author: string; body: string; at: string; url: string }
export interface PullRequestThread { path: string; line: number | null; resolved: boolean; outdated: boolean; comments: PullRequestComment[] }
export type CheckState = 'success' | 'failure' | 'pending' | 'skipped' | 'neutral' | 'cancelled';
export interface PullRequestCheck { group: string; name: string; state: CheckState; url?: string }
export interface PullRequestReview { author: string; state: string; body: string; at: string; url: string }

export interface PullRequestView {
  repo: string;
  hostRepo: string;
  number: number;
  title: string;
  url: string;
  state: PullRequestState;
  draft: boolean;
  head: string;
  base: string;
  headSha: string;
  commits: number;
  additions: number;
  deletions: number;
  mergedAt: string | null;
  mergeable: string;
  mergeState: string;
  reviewDecision: string | null;
  files: PullRequestFile[];
  filesMore: number;
  threads: PullRequestThread[];
  threadsMore: number;
  reviews: PullRequestReview[];
  checks: PullRequestCheck[];
  checksMore: number;
  at: string;
}

const base = (workspace: string) => `/api/workspace/${encodeURIComponent(workspace)}/pull-requests`;

export const pullRequestsKey = (workspace: string) => ['pull-requests', workspace] as const;
export const pullRequestKey = (workspace: string, repo: string, number: number) => ['pull-requests', workspace, repo, number] as const;

/** The pull requests of each repository's branch. Asks again while GitHub is still answering. */
export function usePullRequests(workspace: string, enabled = true) {
  return useQuery({
    queryKey: pullRequestsKey(workspace),
    queryFn: ({ signal }) => apiFetch<PullRequestList>(base(workspace), { signal }),
    enabled,
    staleTime: 60_000,
    // A missing or signed-out gh does not mend itself: say so at once, with Try again.
    retry: false,
    refetchInterval: (query) => query.state.data?.pending ? 3000 : false,
  });
}

/** One pull request in full. Read again every minute while it is open, since checks and comments come in. */
export function usePullRequest(workspace: string, pr: Pick<PullRequestListItem, 'repo' | 'number' | 'state'> | null, enabled = true) {
  return useQuery({
    queryKey: pullRequestKey(workspace, pr?.repo ?? '', pr?.number ?? 0),
    queryFn: ({ signal }) => apiFetch<PullRequestView>(`${base(workspace)}/${encodeURIComponent(pr!.repo)}/${pr!.number}`, { signal }),
    enabled: enabled && pr !== null,
    staleTime: 30_000,
    retry: false,
    refetchInterval: enabled && pr?.state === 'OPEN' ? 60_000 : false,
  });
}

export interface CheckCounts { passed: number; failed: number; running: number; skipped: number }

export function countChecks(checks: PullRequestCheck[]): CheckCounts {
  const counts: CheckCounts = { passed: 0, failed: 0, running: 0, skipped: 0 };
  for (const c of checks) {
    if (c.state === 'success' || c.state === 'neutral') counts.passed++;
    else if (c.state === 'failure') counts.failed++;
    else if (c.state === 'pending') counts.running++;
    else counts.skipped++;
  }
  return counts;
}

/** What the pull request waits for, in a few words; empty when nothing holds it. */
export function waitsFor(pr: PullRequestView, counts: CheckCounts): string {
  if (pr.state !== 'OPEN') return '';
  if (pr.draft) return 'It is a draft.';
  if (pr.mergeable === 'CONFLICTING' || pr.mergeState === 'DIRTY') return `It has conflicts with ${pr.base}.`;
  if (counts.failed > 0) return 'A check failed.';
  if (counts.running > 0) return 'Checks are running.';
  if (pr.reviewDecision === 'CHANGES_REQUESTED') return 'A reviewer asked for changes.';
  if (pr.reviewDecision === 'REVIEW_REQUIRED') return 'It needs an approving review.';
  if (pr.mergeState === 'BEHIND') return `It is behind ${pr.base}.`;
  if (pr.mergeState === 'BLOCKED') return 'GitHub holds it: a rule of the branch is not met.';
  if (pr.mergeState === 'CLEAN' || pr.mergeState === 'HAS_HOOKS' || pr.mergeState === 'UNSTABLE') return 'Ready to merge.';
  return '';
}

/** Comments that open a conversation and are not resolved. */
export function openThreads(pr: PullRequestView): number {
  return pr.threads.filter((t) => !t.resolved).length;
}
