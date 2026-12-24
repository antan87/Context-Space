/**
 * @module core/commits/pull-request-view
 * A workspace's pull requests, read from GitHub with the `gh` CLI, for the app's Pull requests view beside the chat:
 * where each one is (checks, comments, what it waits for), its files with their diff, its review comments with the
 * replies, and its checks; and Merge now, tied to the head commit that was shown. `toPullRequestView` is
 * pure and unit-tested; `listPullRequests` and `readPullRequest` shell out to `gh` and `git`.
 */

import { azureClient, readAzureList, type AzureMergeStrategy } from '../forges/azure-devops.js';
import { execa } from 'execa';
import { getWorkspaceRepoPaths } from '../../utils/multi-git.js';
import { detectGh } from '../../utils/pr.js';
import { resolveRepoBranchContext } from '../board/whats-new.js';
import { loadFeatureConfig, loadWorkspaceManifest } from '../workspace/workspace.js';
import { referenceRepoMessage, referenceRepoNames } from '../workspace/edit-policy.js';
import { earlierBranches, pushedBranches, type PushedBranches } from './earlier-branches.js';
import { forgetBranchPullRequests, listBranchPullRequestsState, sortPullRequestsForDisplay, BRANCH_PR_LIST_LIMIT, type PullRequestState } from './merge-detection.js';
import {
  chooseMergeMethod,
  PullRequestViewError,
  parseUnifiedDiff,
  plainCommentBody,
  type PullRequestListItem,
  type PullRequestRepoNote,
  type PullRequestList,
  type DiffFile,
  type CheckState,
  type PullRequestView,
  type MergeMethod,
  type MergeTarget,
  type GqlRepositorySettings,
} from './pull-request-shape.js';

export * from './pull-request-shape.js';

const GH_TIMEOUT_MS = 30_000;
const LIST_WAIT_MS = 4000;

const ghEnv = () => ({ ...process.env, GH_PROMPT_DISABLED: '1', GIT_TERMINAL_PROMPT: '0' });

/* The answer of the one GraphQL query, as far as this module reads it. */
interface GqlActor { login?: string | null }
interface GqlComment { author?: GqlActor | null; viewerDidAuthor?: boolean; body?: string; createdAt?: string; url?: string; pullRequestReview?: { url?: string } | null }
interface GqlThread {
  id?: string; isResolved?: boolean; isOutdated?: boolean; path: string; line?: number | null; diffSide?: string | null;
  comments?: { nodes?: GqlComment[] }; latest?: { nodes?: GqlComment[] };
}
interface GqlContext {
  __typename?: string;
  name?: string; status?: string; conclusion?: string | null; detailsUrl?: string | null;
  checkSuite?: { workflowRun?: { workflow?: { name?: string } | null } | null } | null;
  context?: string; state?: string; targetUrl?: string | null;
}
export interface GqlPullRequest {
  number: number; title: string; url: string; state: string; isDraft: boolean;
  mergeable?: string; mergeStateStatus?: string; reviewDecision?: string | null;
  headRefName: string; baseRefName: string; headRefOid: string;
  additions: number; deletions: number; mergedAt?: string | null;
  commits?: { totalCount?: number };
  files?: { totalCount?: number; nodes?: Array<{ path: string; additions: number; deletions: number; changeType?: string }> };
  reviewThreads?: { totalCount?: number; nodes?: GqlThread[] };
  newestThreads?: { nodes?: GqlThread[] };
  reviews?: { nodes?: Array<GqlComment & { state?: string; submittedAt?: string }> };
  comments?: { nodes?: GqlComment[] };
  last?: { nodes?: Array<{ commit?: { statusCheckRollup?: { contexts?: { totalCount?: number; nodes?: GqlContext[] } } | null } }> };
}

const THREAD_COMMENT = '{nodes{author{login} viewerDidAuthor body createdAt url pullRequestReview{url}}}';
const THREAD = `id isResolved isOutdated path line diffSide comments(first:50)${THREAD_COMMENT} latest:comments(last:50)${THREAD_COMMENT}`;
const PR_QUERY = `query($owner:String!,$repo:String!,$n:Int!){repository(owner:$owner,name:$repo){
viewerDefaultMergeMethod mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed
pullRequest(number:$n){
number title url state isDraft mergeable mergeStateStatus reviewDecision headRefName baseRefName headRefOid additions deletions mergedAt
commits{totalCount}
files(first:100){totalCount nodes{path additions deletions changeType}}
reviewThreads(first:100){totalCount nodes{${THREAD}}}
newestThreads:reviewThreads(last:50){nodes{${THREAD}}}
reviews(last:30){nodes{author{login} viewerDidAuthor state body submittedAt url}}
comments(last:30){nodes{author{login} viewerDidAuthor body createdAt url}}
last:commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100){totalCount nodes{__typename
... on CheckRun{name status conclusion detailsUrl checkSuite{workflowRun{workflow{name}}}}
... on StatusContext{context state targetUrl}}}}}}}
}}}`;

function checkState(c: GqlContext): CheckState {
  if (c.__typename === 'StatusContext') {
    const s = (c.state ?? '').toUpperCase();
    return s === 'SUCCESS' ? 'success' : s === 'PENDING' || s === 'EXPECTED' ? 'pending' : 'failure';
  }
  if ((c.status ?? '').toUpperCase() !== 'COMPLETED') return 'pending';
  switch ((c.conclusion ?? '').toUpperCase()) {
    case 'SUCCESS': return 'success';
    case 'SKIPPED': return 'skipped';
    case 'NEUTRAL': return 'neutral';
    case 'CANCELLED': return 'cancelled';
    default: return 'failure';
  }
}

const mine = (c: GqlComment) => (c.viewerDidAuthor ? { mine: true } : {});
const login = (a?: GqlActor | null) => (a?.login ?? 'ghost').replace(/\[bot\]$/, '');

/** The first ones and the newest ones of a list, each once. */
const bothEnds = <T extends { id?: string; url?: string }>(first?: { nodes?: T[] }, newest?: { nodes?: T[] }): T[] =>
  [...new Map([...(first?.nodes ?? []), ...(newest?.nodes ?? [])].map((one) => [one.id ?? one.url ?? one, one])).values()];

/** Shapes GitHub's answer and the diff into the view the app draws. */
export function toPullRequestView(repo: string, hostRepo: string, pr: GqlPullRequest, diff: DiffFile[], at: Date, settings?: GqlRepositorySettings | null): PullRequestView {
  const byPath = new Map(diff.map((f) => [f.path, f]));
  const files = (pr.files?.nodes ?? []).map((f) => ({
    path: f.path,
    additions: f.additions,
    deletions: f.deletions,
    change: (f.changeType ?? 'MODIFIED').toLowerCase(),
    ...(byPath.has(f.path) ? { diff: byPath.get(f.path) } : {}),
  }));
  const threads = bothEnds(pr.reviewThreads, pr.newestThreads).map((t) => ({
    path: t.path,
    line: t.line ?? null,
    side: t.diffSide === 'LEFT' ? 'LEFT' as const : 'RIGHT' as const,
    resolved: t.isResolved === true,
    outdated: t.isOutdated === true,
    comments: bothEnds(t.comments, t.latest).map((c) => ({
      author: login(c.author), body: plainCommentBody(c.body ?? ''), at: c.createdAt ?? '', url: c.url ?? '', ...mine(c),
      ...(c.pullRequestReview?.url ? { review: c.pullRequestReview.url } : {}),
    })),
  }));
  const reviews = (pr.reviews?.nodes ?? []).flatMap((r) => {
    const body = plainCommentBody(r.body ?? '');
    return body ? [{ author: login(r.author), state: (r.state ?? '').toLowerCase(), body, at: r.submittedAt ?? '', url: r.url ?? '', ...mine(r) }] : [];
  });
  const issueComments = (pr.comments?.nodes ?? []).flatMap((c) => {
    const body = plainCommentBody(c.body ?? '');
    return body ? [{ author: login(c.author), body, at: c.createdAt ?? '', url: c.url ?? '', ...mine(c) }] : [];
  });
  const contexts = pr.last?.nodes?.[0]?.commit?.statusCheckRollup?.contexts;
  const checks = (contexts?.nodes ?? []).map((c) => ({
    group: c.__typename === 'StatusContext' ? 'Other' : c.checkSuite?.workflowRun?.workflow?.name ?? 'Other',
    name: c.__typename === 'StatusContext' ? c.context ?? 'Status' : c.name ?? 'Check',
    state: checkState(c),
    ...((c.detailsUrl ?? c.targetUrl) ? { url: (c.detailsUrl ?? c.targetUrl)! } : {}),
  }));
  const state = pr.state === 'MERGED' || pr.state === 'CLOSED' ? pr.state : 'OPEN';
  return {
    repo, hostRepo, host: 'github',
    number: pr.number, title: pr.title, url: pr.url, state, draft: pr.isDraft,
    head: pr.headRefName, base: pr.baseRefName, headSha: pr.headRefOid,
    commits: pr.commits?.totalCount ?? 0, additions: pr.additions, deletions: pr.deletions,
    mergedAt: pr.mergedAt ?? null,
    mergeable: pr.mergeable ?? 'UNKNOWN', mergeState: pr.mergeStateStatus ?? 'UNKNOWN', reviewDecision: pr.reviewDecision ?? null,
    mergeMethod: chooseMergeMethod(settings),
    files, filesMore: Math.max(0, (pr.files?.totalCount ?? files.length) - files.length),
    threads, threadsMore: Math.max(0, (pr.reviewThreads?.totalCount ?? threads.length) - threads.length),
    reviews,
    ...(issueComments.length > 0 ? { issueComments } : {}),
    checks, checksMore: Math.max(0, (contexts?.totalCount ?? checks.length) - checks.length),
    at: at.toISOString(),
  };
}

async function gh(args: string[], cwd: string, failure = 'GitHub did not answer'): Promise<string> {
  const result = await execa('gh', args, { cwd, reject: false, timeout: GH_TIMEOUT_MS, stdin: 'ignore', env: ghEnv() })
    .catch((error: unknown) => ({ exitCode: -1, stdout: '', stderr: error instanceof Error ? error.message : String(error) }));
  if (result.exitCode === 0) return result.stdout;
  const why = `${result.stderr ?? ''}`.trim();
  if (/ENOENT|not found|command not found/i.test(why) && result.exitCode === -1) throw new PullRequestViewError('The GitHub CLI (gh) is not installed, so pull requests can’t be read here.', 502);
  if (/auth login|not logged|authentication/i.test(why)) throw new PullRequestViewError('The GitHub CLI is not signed in. Run gh auth login, then try again.', 502);
  throw new PullRequestViewError(`${failure}: ${why.split('\n').find((l) => l.trim()) || `gh exited with ${result.exitCode}`}`, 502);
}

interface EarlierPullRequests { items: PullRequestListItem[]; pending: boolean; at?: number; whole: boolean }

/** This work's branches besides the one its copy is on: those it pushed to under another name, then those it was on before. */
async function otherBranches(
  workspacePath: string,
  repo: { name: string; path: string },
  feature: Awaited<ReturnType<typeof loadFeatureConfig>> | null,
  ctx: Pick<Awaited<ReturnType<typeof resolveRepoBranchContext>>, 'branch' | 'remoteName'>,
): Promise<PushedBranches> {
  const [{ branches: pushed, whole }, earlier] = await Promise.all([
    pushedBranches(workspacePath, repo, feature, ctx.branch, ctx.remoteName).catch(() => ({ branches: [], whole: false })),
    earlierBranches(workspacePath, repo, feature, ctx.branch).catch(() => []),
  ]);
  const now = pushed.filter(({ current }) => current);
  const before = [...new Set([...earlier, ...pushed.map(({ name }) => name)])].filter((name) => !now.some((each) => each.name === name));
  return { branches: [...now, ...before.map((name) => ({ name, current: false }))], whole };
}

/**
 * The pull requests of this work's other branches. Those it pushed to from the branch it is on now are the work of
 * now; the rest keep their branch as `earlierBranch`: starting the next piece of work must not hide them.
 */
async function readEarlier(
  workspacePath: string,
  repo: { name: string; path: string },
  feature: Awaited<ReturnType<typeof loadFeatureConfig>> | null,
  ctx: Awaited<ReturnType<typeof resolveRepoBranchContext>>,
  options: { refresh?: boolean; waitMs?: number },
): Promise<EarlierPullRequests> {
  const { remoteUrl, parsedRemote } = ctx;
  if (!remoteUrl || !parsedRemote || (ctx.remoteKind !== 'github' && ctx.remoteKind !== 'azure')) return { items: [], pending: false, whole: true };
  const waitMs = options.waitMs ?? LIST_WAIT_MS;
  const { branches, whole: allBranches } = await otherBranches(workspacePath, repo, feature, ctx);
  const reads = await Promise.all(branches.map(async ({ name: branch, current }): Promise<EarlierPullRequests> => {
    const from = current ? {} : { earlierBranch: branch };
    if (ctx.remoteKind === 'azure') {
      const { items, pending, at } = await readAzureList(repo, parsedRemote, branch, { ...options, waitMs });
      return { items: items.map((item) => ({ ...item, ...from })), pending, at, whole: at !== undefined && items.length < 50 };
    }
    const { prs, pending, seenAt } = await listBranchPullRequestsState(repo.path, branch, remoteUrl, { refresh: options.refresh, waitMs });
    return {
      items: sortPullRequestsForDisplay(prs).map(({ number, title, state, url }) => ({ host: 'github', repo: repo.name, number, title, state, url, ...from })),
      pending, at: seenAt, whole: seenAt !== undefined && prs.length < BRANCH_PR_LIST_LIMIT,
    };
  }));
  const times = reads.flatMap(({ at }) => (at === undefined ? [] : [at]));
  return {
    items: reads.flatMap(({ items }) => items),
    pending: reads.some(({ pending }) => pending),
    whole: allBranches && reads.every(({ whole }) => whole),
    ...(times.length ? { at: Math.min(...times) } : {}),
  };
}

/** The view opens on the first one, so a merged one must not come before one that is still open. */
const openFirst = (items: readonly PullRequestListItem[]) => [...items].sort((a, b) => Number(b.state === 'OPEN') - Number(a.state === 'OPEN'));

/** The pull requests of each repository: its current branch's with those this branch was pushed to, then those of its earlier branches; in each, the open ones first. */
export async function listPullRequests(workspacePath: string, options: { refresh?: boolean; waitMs?: number } = {}): Promise<PullRequestList> {
  // A workspace whose repositories cannot be read is an error, not a workspace without pull requests.
  const [repos, feature] = await Promise.all([
    getWorkspaceRepoPaths(workspacePath),
    loadFeatureConfig(workspacePath).catch(() => null),
  ]);
  const read = await Promise.all(repos.map(async (repo) => {
    const ctx = await resolveRepoBranchContext(repo.path, repo.name, feature, options.refresh === true, options.waitMs ?? LIST_WAIT_MS)
      .catch(() => null);
    const azure = ctx?.remoteKind === 'azure' && ctx.parsedRemote && ctx.branch
      ? await readAzureList(repo, ctx.parsedRemote, ctx.branch, options) : null;
    const earlier = ctx ? await readEarlier(workspacePath, repo, feature, ctx, options) : null;
    return { repo, ctx, azure, earlier };
  }));
  const pullRequests: PullRequestListItem[] = [];
  const notes: PullRequestRepoNote[] = [];
  const seen: PullRequestList['seen'] = [];
  let pending = false;
  // The states are as of the oldest answer, and the list is whole only when every branch's is.
  const saw = (repo: string, at: number, whole: boolean, earlier: EarlierPullRequests) => {
    seen.push({ repo, at: new Date(Math.min(at, earlier.at ?? at)).toISOString(), whole: whole && earlier.whole });
  };
  const add = (repo: string, items: readonly PullRequestListItem[]) => {
    for (const item of items) {
      if (!pullRequests.some((each) => each.repo === repo && each.number === item.number)) pullRequests.push(item);
    }
  };
  for (const { repo, ctx, azure, earlier } of read) {
    // The work of now under another branch name: with one of these, its own branch does not lack a pull request.
    const pushed = earlier?.items.filter((item) => !item.earlierBranch) ?? [];
    if (!ctx || !earlier) { notes.push({ repo: repo.name, note: 'Its branch could not be read.' }); continue; }
    if (ctx.prsPending || earlier.pending) pending = true;
    if (!ctx.remoteRepo) { notes.push({ repo: repo.name, note: 'It has no remote to open a pull request on.' }); continue; }
    if (ctx.remoteKind === 'azure' && ctx.parsedRemote) {
      if (!ctx.branch) { notes.push({ repo: repo.name, note: 'It is not on a branch.' }); continue; }
      const result = azure!;
      add(repo.name, openFirst([...result.items, ...pushed]));
      pending ||= result.pending;
      if (result.at) saw(repo.name, result.at, result.items.length < 50, earlier);
      if (result.note) notes.push({ repo: repo.name, note: result.note });
      else if (!result.pending && !result.items.length && !pushed.length) notes.push({ repo: repo.name, note: `No pull request for ${ctx.branch} yet.` });
      continue;
    }
    if (ctx.remoteKind !== 'github') { notes.push({ repo: repo.name, note: 'Only GitHub pull requests show here for now.' }); continue; }
    const own = ctx.sortedPrs.map(({ number, title, state, url }): PullRequestListItem => ({ host: 'github', repo: repo.name, number, title, state, url }));
    add(repo.name, openFirst([...own, ...pushed]));
    // A full page may leave some out, so it is not the whole answer.
    if (ctx.prsSeenAt !== undefined) saw(repo.name, ctx.prsSeenAt, ctx.sortedPrs.length < BRANCH_PR_LIST_LIMIT, earlier);
    if (ctx.prsFailed) { notes.push({ repo: repo.name, note: 'GitHub did not answer for its pull requests. Try again in a moment.' }); continue; }
    if (ctx.sortedPrs.length === 0 && !ctx.prsPending && !pushed.length) notes.push({ repo: repo.name, note: ctx.branch ? `No pull request for ${ctx.branch} yet.` : 'It is not on a branch.' });
  }
  // After every repository's current ones, so the first of the list is still the work of now; then those still open,
  // so a merged one does not hide them.
  for (const item of openFirst(read.flatMap(({ earlier }) => earlier?.items ?? []))) add(item.repo, [item]);
  // gh answers nothing at all when it is missing or signed out: say that, rather than "no pull request yet".
  if (pullRequests.length === 0 && !pending && read.some(({ ctx }) => ctx?.remoteKind === 'github')) {
    const status = await detectGh().catch(() => null);
    if (status && !status.installed) throw new PullRequestViewError('The GitHub CLI (gh) is not installed, so pull requests can’t be read here.', 502);
    if (status && !status.authenticated) throw new PullRequestViewError('The GitHub CLI is not signed in. Run gh auth login, then try again.', 502);
  }
  const hosts = [...new Set(read.flatMap(({ ctx }) => ctx?.remoteKind === 'azure' || ctx?.remoteKind === 'github' ? [ctx.remoteKind] : []))];
  return { pullRequests, notes, pending, seen, ...(hosts.includes('azure') ? { hosts } : {}) };
}

/** One pull request with its files, diff, comments and checks. */
export async function readPullRequest(workspacePath: string, repoName: string, number: number, now?: Date): Promise<PullRequestView> {
  const { path: repoPath, hostRepo, editable, archived, ctx } = await githubRepo(workspacePath, repoName, true);
  if (ctx.parsedRemote?.kind === 'azure') {
    // A missing commit is fetched only into this work's own editable checkout, as the work is just then.
    const mayFetch = async () => {
      if (archived || !editable) return false;
      const latest = await loadWorkspaceManifest(workspacePath).catch(() => null);
      return Boolean(latest) && !latest!.archivedAt && !referenceRepoNames(latest!, workspacePath).includes(repoName);
    };
    return azureClient.detail(ctx.parsedRemote, repoName, repoPath, number, now ?? new Date(), ctx.remoteName ?? 'origin', mayFetch, editable);
  }
  const [owner, name] = hostRepo.split('/');
  // The detail's time is when GitHub is asked, so it compares fairly with a list's (see listPullRequests' `seen`).
  const askedAt = now ?? new Date();
  const answer = await (
    // owner and repo stay strings (-f): -F would turn a name such as 2048 into a number. n is an Int (-F).
    gh(['api', 'graphql', '-f', `owner=${owner}`, '-f', `repo=${name}`, '-F', `n=${number}`, '-f', `query=${PR_QUERY}`], repoPath)
      .catch((error: unknown) => {
        if (error instanceof PullRequestViewError && /Could not resolve to a PullRequest/i.test(error.message)) {
          throw new PullRequestViewError(`${hostRepo} has no pull request #${number}.`, 404);
        }
        throw error;
      }));
  const repository = (JSON.parse(answer) as { data?: { repository?: (GqlRepositorySettings & { pullRequest?: GqlPullRequest | null }) | null } }).data?.repository;
  const pr = repository?.pullRequest;
  if (!pr) throw new PullRequestViewError(`${hostRepo} has no pull request #${number}.`, 404);
  const diffText = await diffAt(repoPath, hostRepo, number, pr.baseRefName, pr.headRefOid, pr.state === 'OPEN');
  return { ...toPullRequestView(repoName, hostRepo, pr, parseUnifiedDiff(diffText), askedAt, repository), editable };
}

/**
 * The pull request's diff at exactly the head the comments were read with, so a push in between cannot put a comment
 * beside other code: GitHub's compare of the base and that commit. If GitHub will not compare them (a very large
 * diff), `gh pr diff`, kept only when the head is still the same commit afterwards; otherwise no diff.
 */
async function diffAt(repoPath: string, hostRepo: string, number: number, base: string, headSha: string, open: boolean): Promise<string> {
  // A merged or closed pull request no longer moves, and its head is in the base already, so its own diff is the one.
  if (!open) return gh(['pr', 'diff', String(number), '--repo', hostRepo], repoPath).catch(() => '');
  const compared = await gh(['api', '-H', 'Accept: application/vnd.github.diff', `repos/${hostRepo}/compare/${base}...${headSha}`], repoPath).catch(() => null);
  if (compared !== null) return compared;
  const diff = await gh(['pr', 'diff', String(number), '--repo', hostRepo], repoPath).catch(() => '');
  const head = await gh(['pr', 'view', String(number), '--repo', hostRepo, '--json', 'headRefOid', '--jq', '.headRefOid'], repoPath).catch(() => '');
  return head.trim() === headSha ? diff : '';
}

/** The GitHub repository (owner/name) of a workspace repository, and its folder. */
async function githubRepo(workspacePath: string, repoName: string, allowAzure = false) {
  // A workspace whose repositories cannot be read is an error, not a missing repository.
  const [repos, feature] = await Promise.all([
    getWorkspaceRepoPaths(workspacePath),
    loadFeatureConfig(workspacePath).catch(() => null),
  ]);
  const repo = repos.find((r) => r.name === repoName);
  if (!repo) throw new PullRequestViewError(`This workspace has no repository called ${repoName}.`, 404);
  const ctx = await resolveRepoBranchContext(repo.path, repo.name, feature, false, 0);
  if (!ctx.remoteRepo || (ctx.remoteKind !== 'github' && !(allowAzure && ctx.remoteKind === 'azure'))) throw new PullRequestViewError('Only GitHub pull requests show here for now.');
  // A read-only reference changes nothing, on GitHub either; unknown (no manifest read) counts as one.
  const editable = feature !== null && !referenceRepoNames(feature, workspacePath).includes(repo.name);
  return { ctx, path: repo.path, hostRepo: ctx.remoteRepo, branch: ctx.branch, feature, archived: Boolean(feature?.archivedAt), editable };
}

/**
 * Merges a pull request on GitHub, only if its head is still the commit the person looked at (`--match-head-commit`):
 * a push in between makes GitHub refuse, so nothing unseen is merged. GitHub's own rules (required checks and reviews)
 * still apply, and its refusal is passed on.
 */

/** The facts GitHub gives just before a merge. */
export interface GqlMergeFacts {
  mergeQueue: { id: string } | null;
  pullRequest: { state: string; headRefName: string; headRefOid: string; baseRefName: string; isCrossRepository: boolean; headRepository: { nameWithOwner: string } | null } | null;
}

/**
 * Why this merge must not go ahead, or null. The pull request must be the one confirmed (same GitHub repository, base
 * and head commit), come from one of this work's own branches in that repository, be open, and its base must not use a merge
 * queue (there `gh pr merge` turns on auto-merge instead of merging now).
 */
export function mergeRefusal(number: number, branches: readonly string[], hostRepo: string, shown: MergeTarget, facts: GqlMergeFacts): string | null {
  const pr = facts.pullRequest;
  if (hostRepo.toLowerCase() !== shown.hostRepo.toLowerCase()) return `This repository’s remote is now ${hostRepo}, not ${shown.hostRepo}. Read it again before merging.`;
  if (!pr) return `${hostRepo} has no pull request #${number}.`;
  if (pr.state !== 'OPEN') return `#${number} is ${pr.state.toLowerCase()} already.`;
  if (pr.isCrossRepository || pr.headRepository?.nameWithOwner.toLowerCase() !== hostRepo.toLowerCase() || !branches.includes(pr.headRefName)) {
    return `#${number} is not a pull request of this work’s branch, so it is not merged from here.`;
  }
  if (pr.baseRefName !== shown.base) return `#${number} now goes into ${pr.baseRefName}, not ${shown.base}. Read it again before merging.`;
  if (pr.headRefOid !== shown.headSha) return `#${number} has new commits since you looked. Read it again before merging.`;
  if (facts.mergeQueue) return `${pr.baseRefName} uses a merge queue, so #${number} is merged on GitHub.`;
  return null;
}

const MERGE_FACTS_QUERY = `query($owner:String!,$repo:String!,$n:Int!,$base:String!){repository(owner:$owner,name:$repo){
mergeQueue(branch:$base){id}
pullRequest(number:$n){state headRefName headRefOid baseRefName isCrossRepository headRepository{nameWithOwner}}}}`;

async function mergeFacts(repoPath: string, hostRepo: string, number: number, base: string): Promise<GqlMergeFacts> {
  const [owner, name] = hostRepo.split('/');
  const answer = await gh(['api', 'graphql', '-f', `owner=${owner}`, '-f', `repo=${name}`, '-F', `n=${number}`, '-f', `base=${base}`, '-f', `query=${MERGE_FACTS_QUERY}`], repoPath)
    .catch((error: unknown) => {
      if (error instanceof PullRequestViewError && /Could not resolve to a PullRequest/i.test(error.message)) return '{"data":{"repository":{"mergeQueue":null,"pullRequest":null}}}';
      throw error;
    });
  const repository = (JSON.parse(answer) as { data?: { repository?: GqlMergeFacts | null } }).data?.repository;
  return repository ?? { mergeQueue: null, pullRequest: null };
}

/**
 * Re-checks the workspace's own manifest and repo paths right before merging: refuses if archived, restored as a
 * reference, moved, or unreadable. Shared by GitHub and Azure DevOps merges.
 */
async function recheckWorkspaceBeforeMerge(workspacePath: string, repoName: string, repoPath: string): Promise<void> {
  const [latest, latestRepos] = await Promise.all([
    loadWorkspaceManifest(workspacePath).catch(() => null),
    getWorkspaceRepoPaths(workspacePath).catch(() => null),
  ]);
  if (!latest || !latestRepos) throw new PullRequestViewError('This work’s settings could not be read just now, so nothing was merged. Try again.');
  if (latest.archivedAt) throw new PullRequestViewError('This work is archived, so nothing is merged from it.');
  if (referenceRepoNames(latest, workspacePath).includes(repoName)) {
    throw new PullRequestViewError(`Nothing is merged from here: ${referenceRepoMessage(repoName)}`);
  }
  if (latestRepos.find((r) => r.name === repoName)?.path !== repoPath) {
    throw new PullRequestViewError(`${repoName} moved to another folder just now, so nothing was merged. Try again.`);
  }
}

/**
 * Merges the pull request the person confirmed. The host is asked again just before, so a push, a new base or another
 * remote since the view was read stops it; head-commit binding keeps a push in the last moment out too. Afterwards
 * the host is asked once more, so "merged" is only said when it is.
 */
export async function mergePullRequest(workspacePath: string, repoName: string, number: number, shown: MergeTarget, method: MergeMethod, azureStrategy?: AzureMergeStrategy): Promise<{ merged: true }> {
  const { ctx, path: repoPath, hostRepo, branch, feature, archived, editable } = await githubRepo(workspacePath, repoName, true);
  if (archived) throw new PullRequestViewError('This work is archived, so nothing is merged from it.');
  if (!editable) throw new PullRequestViewError(`Nothing is merged from here: ${referenceRepoMessage(repoName)}`);
  const branches = [...(branch ? [branch] : []), ...(await otherBranches(workspacePath, { name: repoName, path: repoPath }, feature, ctx)).branches.map(({ name }) => name)];
  const recheck = () => recheckWorkspaceBeforeMerge(workspacePath, repoName, repoPath);
  if (ctx.parsedRemote?.kind === 'azure') {
    return azureClient.merge(ctx.parsedRemote, repoPath, number, branches, hostRepo, shown, recheck, method, azureStrategy);
  }
  const refusal = mergeRefusal(number, branches, hostRepo, shown, await mergeFacts(repoPath, hostRepo, number, shown.base));
  if (refusal) throw new PullRequestViewError(refusal);
  // Archived, restored as a reference or moved while GitHub was being asked: nothing is merged from it. Only this
  // work's own manifest counts here (no older copy elsewhere), and one that cannot be read stops it too.
  await recheck();
  // A failed or timed-out merge may still have reached GitHub, so GitHub is asked afterwards either way.
  const mergeError = await gh(['pr', 'merge', String(number), '--repo', hostRepo, `--${method}`, '--match-head-commit', shown.headSha], repoPath, 'GitHub did not merge it')
    .then(() => null, (error: unknown) => error);
  const after = await mergeFacts(repoPath, hostRepo, number, shown.base).catch(() => null);
  // The branch's pull requests read before this merge are out of date now: the next list asks GitHub again.
  forgetBranchPullRequests([repoPath]);
  // Merged with the head that was shown: someone else merging newer commits is not this merge.
  if (after?.pullRequest?.state === 'MERGED' && after.pullRequest.headRefOid !== shown.headSha) {
    throw new PullRequestViewError(`#${number} was merged on GitHub with newer commits than the ones you saw, not from here. Look on GitHub.`, 502);
  }
  if (after?.pullRequest?.state === 'MERGED') {
    // gh cannot bind the base to the merge: if the PR was retargeted in the moment between, say where it went.
    if (after.pullRequest.baseRefName !== shown.base) {
      throw new PullRequestViewError(`#${number} was merged into ${after.pullRequest.baseRefName}, not ${shown.base}: its target changed just before. Look on GitHub.`, 502);
    }
    return { merged: true };
  }
  if (mergeError) throw mergeError;
  if (!after?.pullRequest) {
    throw new PullRequestViewError(`GitHub took the merge of #${number}, but did not answer whether it is merged. Look on GitHub.`, 502);
  }
  throw new PullRequestViewError(`GitHub took the merge of #${number} but has not merged it yet. Look on GitHub.`, 502);
}
