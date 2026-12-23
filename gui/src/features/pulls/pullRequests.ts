/**
 * The workspace's pull requests, read from GitHub by the server, for the Pull requests view beside the chat. The shapes
 * follow `src/core/pull-request-view.ts`.
 */
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { apiFetch } from '../../lib/api/client.js';
import { readWhileShown } from '../../lib/api/hiddenQuery.js';

export const hostLabel = (host?: 'github' | 'azure') => host === 'azure' ? 'Azure DevOps' : 'GitHub';

export type PullRequestState = 'OPEN' | 'MERGED' | 'CLOSED';

export interface PullRequestListItem { host?: 'github' | 'azure'; repo: string; number: number; title: string; state: PullRequestState; url: string; /** Its branch, when the repository has moved on to another since. */ earlierBranch?: string }
export interface PullRequestList {
  pullRequests: PullRequestListItem[];
  notes: Array<{ repo: string; note: string }>;
  pending: boolean;
  hosts?: Array<'github' | 'azure'>;
  /** The repositories whose list GitHub gave, with when (ISO); `whole` when it left none out. */
  seen?: Array<{ repo: string; at: string; whole: boolean }>;
}

export interface DiffLine { kind: ' ' | '+' | '-'; text: string; old?: number; new?: number }
export interface DiffHunk { header: string; lines: DiffLine[] }
export interface DiffFile { path: string; from?: string; binary: boolean; hunks: DiffHunk[]; more: number }
export interface PullRequestFile { path: string; additions: number; deletions: number; change: string; diff?: DiffFile }
export interface PullRequestComment { author: string; body: string; at: string; url: string }
export interface PullRequestThread { path: string; line: number | null; side: 'LEFT' | 'RIGHT'; resolved: boolean; resolution?: string; outdated: boolean; comments: PullRequestComment[] }
export type CheckState = 'success' | 'failure' | 'pending' | 'skipped' | 'neutral' | 'cancelled';
export interface PullRequestCheck { group: string; name: string; state: CheckState; url?: string }
export interface PullRequestReview { author: string; state: string; body: string; at: string; url: string }

export interface PullRequestView {
  host?: 'github' | 'azure';
  repo: string;
  /** False when the repository is a read-only reference in this workspace: nothing is merged from it. */
  editable?: boolean;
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
  mergeMethod: 'merge' | 'squash' | 'rebase';
  /** Azure DevOps only: exactly how Azure will merge. */
  azureStrategy?: 'noFastForward' | 'squash' | 'rebase' | 'rebaseMerge';
  files: PullRequestFile[];
  filesMore: number;
  threads: PullRequestThread[];
  threadsMore: number;
  reviews: PullRequestReview[];
  issueComments?: PullRequestComment[];
  checks: PullRequestCheck[];
  checksMore: number;
  at: string;
}

const base = (workspace: string) => `/api/workspace/${encodeURIComponent(workspace)}/pull-requests`;

export const pullRequestsKey = (workspace: string) => ['pull-requests', workspace] as const;
export const pullRequestKey = (workspace: string, repo: string, number: number) => ['pull-requests', workspace, repo, number] as const;

/** The pull requests of each repository's branch, then of its earlier branches. Asks again while GitHub is still answering. */
export function usePullRequests(workspace: string, enabled = true) {
  return useQuery({
    queryKey: pullRequestsKey(workspace),
    queryFn: ({ signal }) => apiFetch<PullRequestList>(base(workspace), { signal }),
    enabled,
    ...readWhileShown(enabled),
    staleTime: 60_000,
    // A missing or signed-out gh does not mend itself: say so at once, with Try again.
    retry: false,
    // While GitHub is still answering, soon; while the current branch has none, now and then, so one an agent opens shows up.
    refetchInterval: (query) => query.state.data?.pending ? 3000 : query.state.data?.pullRequests.every((pr) => pr.earlierBranch) ? 60_000 : false,
  });
}

/** Read again, asking GitHub at once instead of the server's few minutes of cache; then the open pull request too. */
export function readPullRequestsAgain(queryClient: QueryClient, workspace: string): void {
  void queryClient.fetchQuery({
    queryKey: pullRequestsKey(workspace),
    queryFn: ({ signal }) => apiFetch<PullRequestList>(`${base(workspace)}?refresh=1`, { signal }),
    staleTime: 0,
  }).catch(() => undefined).finally(() => queryClient.invalidateQueries({
    queryKey: pullRequestsKey(workspace),
    predicate: (query) => query.queryKey.length > pullRequestsKey(workspace).length,
  }));
}

/** One pull request in full. Read again every minute while it is open, since checks and comments come in. */
/** One pull request's query, shared by the Pull requests view and Go to file (which reads every open one). */
export function pullRequestQuery(workspace: string, pr: Pick<PullRequestListItem, 'repo' | 'number' | 'state'> | null, enabled = true) {
  return {
    queryKey: pullRequestKey(workspace, pr?.repo ?? '', pr?.number ?? 0),
    queryFn: ({ signal }: { signal: AbortSignal }) => apiFetch<PullRequestView>(`${base(workspace)}/${encodeURIComponent(pr!.repo)}/${pr!.number}`, { signal }),
    enabled: enabled && pr !== null,
    staleTime: 30_000,
    retry: false,
    refetchInterval: enabled && pr?.state === 'OPEN' ? 60_000 : (false as const),
  };
}

export function usePullRequest(workspace: string, pr: Pick<PullRequestListItem, 'repo' | 'number' | 'state'> | null, enabled = true) {
  return useQuery(pullRequestQuery(workspace, pr, enabled));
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
  // Past the first 100 checks GitHub sends, one could be failing: no readiness is claimed then.
  if (pr.checksMore > 0) return `${hostLabel(pr.host)} sent ${pr.checks.length} of ${pr.checks.length + pr.checksMore} checks; the rest are on ${hostLabel(pr.host)}.`;
  if (pr.reviewDecision === 'CHANGES_REQUESTED') return 'A reviewer asked for changes.';
  if (pr.reviewDecision === 'REVIEW_REQUIRED') return 'It needs an approving review.';
  if (pr.mergeState === 'BEHIND') return `It is behind ${pr.base}.`;
  if (pr.mergeState === 'BLOCKED') return `${hostLabel(pr.host)} holds it: a rule of the branch is not met.`;
  if (pr.mergeState === 'CLEAN' || pr.mergeState === 'HAS_HOOKS' || pr.mergeState === 'UNSTABLE') return 'Ready to merge.';
  return '';
}

/** Comments that open a conversation and are not resolved. */
export function openThreads(pr: PullRequestView): number {
  return pr.threads.filter((t) => !t.resolved).length;
}

/**
 * Merge now: GitHub merges only while the head is still the commit shown (a push in between makes it refuse). Afterwards
 * the pull request is read again, merged or not.
 */
/** What a merge confirmation stands for: if any of it changes, the person is asked again. */
export type MergeTarget = Pick<PullRequestView, 'repo' | 'hostRepo' | 'number' | 'headSha' | 'base' | 'mergeMethod' | 'azureStrategy'>;

export const mergeTargetOf = ({ repo, hostRepo, number, headSha, base, mergeMethod, azureStrategy }: MergeTarget): MergeTarget =>
  ({ repo, hostRepo, number, headSha, base, mergeMethod, ...(azureStrategy ? { azureStrategy } : {}) });

export const sameMergeTarget = (a: MergeTarget | null, b: MergeTarget) =>
  a !== null && a.repo === b.repo && a.hostRepo === b.hostRepo && a.number === b.number && a.headSha === b.headSha && a.base === b.base && a.mergeMethod === b.mergeMethod && a.azureStrategy === b.azureStrategy;

export function useMergePullRequest(workspace: string) {
  const queryClient = useQueryClient();
  return useMutation({
    // Only what was confirmed is sent; the server asks GitHub again and refuses if any of it changed.
    mutationFn: (target: MergeTarget) =>
      apiFetch<{ merged: true }>(`${base(workspace)}/${encodeURIComponent(target.repo)}/${target.number}/merge`, {
        method: 'POST',
        body: JSON.stringify({ headSha: target.headSha, method: target.mergeMethod, base: target.base, hostRepo: target.hostRepo, ...(target.azureStrategy ? { strategy: target.azureStrategy } : {}) }),
      }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: pullRequestsKey(workspace) }),
  });
}

/** What the last Merge now says about this pull request; one merge state serves every pull request shown in its place. */
export function mergeStateFor(merge: ReturnType<typeof useMergePullRequest>, pr: Pick<PullRequestView, 'hostRepo' | 'repo' | 'number'>): { pending: boolean; problem: string | null } {
  const same = merge.variables?.hostRepo === pr.hostRepo && merge.variables.repo === pr.repo && merge.variables.number === pr.number;
  return { pending: same && merge.isPending, problem: same && merge.isError ? merge.error.message : null };
}

const QUOTE_LIMIT = 280;

/**
 * What "Ask about this comment" puts into the chat's draft: where the comment is, who wrote it and its link, and its
 * first lines quoted, so the agent can read the rest on GitHub. The person writes their question after it.
 */
export function askAboutText(pr: Pick<PullRequestView, 'number'>, thread: PullRequestThread): string {
  const first = thread.comments[0];
  const where = `${thread.path || 'conversation'}${thread.line !== null ? ` ${thread.side === 'LEFT' ? 'old line' : 'line'} ${thread.line}` : ''}`;
  const lines: string[] = [];
  let length = 0;
  for (const line of (first?.body ?? '').split('\n').map((l) => l.trim()).filter(Boolean)) {
    if (length + line.length > QUOTE_LIMIT) {
      if (lines.length === 0) lines.push(`${line.slice(0, QUOTE_LIMIT).trimEnd()}…`);
      else lines.push('…');
      break;
    }
    lines.push(line);
    length += line.length;
  }
  const who = first?.author ? `${first.author}’s comment` : 'a comment';
  return `About ${who} on #${pr.number}, ${where}${first?.url ? ` (${first.url})` : ''}:\n${lines.map((l) => `> ${l}`).join('\n')}\n\n`;
}
