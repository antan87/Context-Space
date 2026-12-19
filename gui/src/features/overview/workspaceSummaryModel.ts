import { harnessName } from '../../components/icons/harnessNames.js';
import { repoName } from '../../lib/status.js';
import type { AISession, OpenQuestion, RepoChangeListing, WorkspaceRepoVerification, WorkspaceVerificationReport } from '../../types.js';
import type { LiveSessions } from '../chat/liveSessions.js';
import { changeLine, type PlanFileView } from '../plan/planFile.js';
import { workspacePlanProgress } from '../plan/planLabels.js';
import type { NewsRepo } from '../plan/whatsNew.js';
import { workspaceHappening, workspaceStatusLine } from './workspaceCards.js';

export type SummarySource<T> = { state: 'ready'; data: T } | { state: 'loading' } | { state: 'error' };
type RepoProof = WorkspaceVerificationReport['repos'][number] & Partial<Pick<WorkspaceRepoVerification, 'freshness' | 'freshnessReason'>>;
type PassingProof = RepoProof & { verifiedAt: string };
export type RepoTest =
  | { state: 'loading' | 'error' | 'untested' | 'unknown' }
  | { state: 'failed'; proof: RepoProof }
  | { state: 'passed'; proof: PassingProof }
  | ({ state: 'stale'; proof: PassingProof } & ({ reason: 'commits' | 'undone' } | { reason: 'files'; changed: string[] }));

type Remaining =
  | { kind: 'files'; count: number; repos: { name: string; count: number }[] }
  | { kind: 'tests'; name: string; test: Extract<RepoTest, { state: 'stale' | 'failed' }> }
  | { kind: 'push'; count: number };

type Activity = { title: string; at: string; detail?: string } & (
  | { kind: 'chat'; session: AISession }
  | { kind: 'plan' | 'commit' }
);

export interface SummaryInput {
  description: string;
  repos: readonly string[];
  plan: SummarySource<PlanFileView>;
  changes: SummarySource<readonly RepoChangeListing[]>;
  verification: SummarySource<readonly RepoProof[]>;
  questions: SummarySource<readonly OpenQuestion[]>;
  commits: SummarySource<readonly NewsRepo[]>;
  sessions: SummarySource<readonly AISession[]>;
  live?: LiveSessions;
  now: number;
}

const dataOf = <T>(source: SummarySource<T>) => source.state === 'ready' ? source.data : undefined;
const newestFirst = (left: string, right: string) => (Date.parse(right) || 0) - (Date.parse(left) || 0);

const activityDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
const activityTime = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

export function summaryTime(at: string, timeOnly = false) {
  const instant = Date.parse(at);
  if (!Number.isFinite(instant) || instant <= 0) return '';
  const time = activityTime.format(instant);
  return timeOnly ? time : `${activityDate.format(instant)}, ${time}`;
}

export function summarySource<T>(query: {
  data: T | undefined; isError: boolean; isPending: boolean;
}): SummarySource<T> {
  if (query.isError) return { state: 'error' };
  if (query.isPending) return { state: 'loading' };
  return query.data === undefined ? { state: 'error' } : { state: 'ready', data: query.data };
}

function repoTest(proof: RepoProof | undefined, changes: SummarySource<readonly RepoChangeListing['files'][number][]>): RepoTest {
  if (!proof || proof.status === 'no-tests' || proof.status === 'skipped') return { state: 'untested' };
  if (proof.status !== 'pass' && proof.status !== 'pass_dirty') return { state: 'failed', proof };
  const verifiedAt = Date.parse(proof.verifiedAt ?? '');
  if (!proof.verifiedAt || !Number.isFinite(verifiedAt) || proof.freshness === 'unknown') return { state: 'unknown' };
  const pass = { ...proof, verifiedAt: proof.verifiedAt };
  if (proof.freshness === 'stale' && (proof.freshnessReason === 'commits' || proof.freshnessReason === 'undone')) {
    return { state: 'stale', proof: pass, reason: proof.freshnessReason };
  }
  if (changes.state !== 'ready') return { state: changes.state };

  const alreadyDirty = new Set(proof.dirtyFiles);
  const alreadyDeleted = proof.deletedFiles && new Set(proof.deletedFiles);
  const changed = changes.data.filter(file => file.type === 'deleted'
    ? alreadyDeleted && !alreadyDeleted.has(file.file)
    : !alreadyDirty.has(file.file) || (file.mtimeMs !== undefined && file.mtimeMs > verifiedAt));
  if (changed.length) return { state: 'stale', proof: pass, reason: 'files', changed: changed.map(file => file.file) };
  if (proof.freshness !== 'fresh' || changes.data.some(file => file.type === 'deleted'
    ? !alreadyDeleted : !Number.isFinite(file.mtimeMs))) return { state: 'unknown' };
  return { state: 'passed', proof: pass };
}

/** The repository rows and the header check read the same evidence. */
export function summaryRepositories(input: Pick<SummaryInput, 'repos' | 'changes' | 'verification'>) {
  const lists = new Map(dataOf(input.changes)?.map(repo => [repo.repoName, repo]));
  const proofs = new Map(dataOf(input.verification)?.map(proof => [proof.repoName, proof]));
  const repos = input.repos.map(path => {
    const name = repoName(path);
    const listing = lists.get(name);
    const files: SummarySource<RepoChangeListing['files']> = input.changes.state !== 'ready' ? input.changes
      : !listing || listing.error ? { state: 'error' }
        : { state: 'ready', data: listing.files.filter(file => file.type !== 'unchanged') };
    const test: RepoTest = input.verification.state === 'ready'
      ? repoTest(proofs.get(name), files) : { state: input.verification.state };
    return { name, path, count: dataOf(files)?.length ?? null, changes: files.state, test };
  });
  const verification = repos.some(repo => repo.test.state === 'failed') ? 'fail'
    : repos.some(repo => repo.test.state === 'stale') ? 'stale'
      : input.verification.state === 'error' || repos.some(repo => repo.test.state === 'error' || repo.test.state === 'unknown') ? 'unknown'
        : input.verification.state === 'loading' || repos.some(repo => repo.test.state === 'loading') ? 'loading'
          : repos.length === 0 || repos.some(repo => repo.test.state === 'untested') ? 'idle'
            : 'pass';
  return { repos, verification } as const;
}

function unpushedCount(repo: NewsRepo): number {
  if (repo.unpushedBranchCommits !== undefined) return repo.unpushedBranchCommits ?? 0;
  // Older backends only send the recent list. Use those facts where a distinct base is known.
  if (!repo.branch || !repo.base || repo.branch === repo.base) return 0;
  return repo.commits.filter(commit => commit.pushed === false && !commit.onBase).length;
}

export function deriveWorkspaceSummary(input: SummaryInput) {
  const plan = dataOf(input.plan);
  // The Overview lists no questions (owner, 19 Dec: "Can we remove them from overview"): they are answered in the chat and
  // the Board's plan. An agent waiting for a reply in the chat still says "Waiting for you", without its words.
  const chatQuestions = dataOf(input.questions) ?? [];
  const { repos, verification } = summaryRepositories(input);
  const needsTests = (test: RepoTest) => Number(test.state === 'stale' || test.state === 'failed');
  repos.sort((a, b) => needsTests(b.test) - needsTests(a.test) || (b.count ?? 0) - (a.count ?? 0));
  const commitRepos = dataOf(input.commits) ?? [];
  const issues: { source: 'plan' | 'questions' | 'changes' | 'verification' | 'commits' | 'sessions'; state: 'loading' | 'error' }[] = [];
  for (const source of ['plan', 'questions', 'changes', 'verification', 'commits', 'sessions'] as const) {
    const { state } = input[source];
    if (state !== 'ready') issues.push({ source, state });
  }
  if (input.changes.state === 'ready' && repos.some(repo => repo.changes === 'error')) issues.push({ source: 'changes', state: 'error' });
  // Without a branch or a known base there is no branch range to show. A read error on a known range still matters.
  if (commitRepos.some(repo => repo.problem || (repo.branch && repo.base && repo.unpushedBranchCommits === null))) {
    issues.push({ source: 'commits', state: 'error' });
  }
  if (input.verification.state === 'ready' && repos.some(repo => repo.test.state === 'unknown')) issues.push({ source: 'verification', state: 'error' });

  const files = repos.flatMap(repo => repo.count ? [{ name: repo.name, count: repo.count }] : []);
  const fileCount = files.reduce((total, repo) => total + repo.count, 0);
  const unpushed = commitRepos.reduce((total, repo) => total + unpushedCount(repo), 0);
  const remaining: Remaining[] = [];
  if (fileCount) remaining.push({ kind: 'files', count: fileCount, repos: files });
  for (const repo of repos) {
    if (repo.test.state === 'stale' || repo.test.state === 'failed') remaining.push({ kind: 'tests', name: repo.name, test: repo.test });
  }
  if (unpushed) remaining.push({ kind: 'push', count: unpushed });

  const progress = plan && workspacePlanProgress(plan);
  const focusLine = plan && workspaceHappening(plan, input.now).label;
  const planDone = Boolean(progress?.total && progress.done === progress.total) || focusLine === 'All done';
  // What's left lists no questions, so a slow or failed read of them is not something left to do
  const remainingIssues = issues.filter(issue => issue.source !== 'sessions' && issue.source !== 'questions');
  const waitingInChat = chatQuestions.length > 0 || input.live?.state === 'waiting';
  // Not done while an AI waits in the chat for a reply, as on Home's card, nor before the read of those waits has succeeded
  const waitKnown = input.questions.state === 'ready';
  // Nor while an AI is still working
  const busy = waitingInChat || input.live?.state === 'working';
  const complete = planDone && remaining.length === 0 && remainingIssues.length === 0 && waitKnown && !busy;
  const unchecked = waitKnown ? remainingIssues : [...remainingIssues, { source: 'questions' as const, state: input.questions.state }];
  let focus = focusLine;
  if (verification === 'fail') {
    focus = 'Checks failed';
  } else if (planDone) {
    const count = remaining.length;
    focus = complete ? 'All done' : count ? `plan done, ${count} ${count === 1 ? 'thing' : 'things'} left below`
      : busy && unchecked.length === 0 ? 'Plan done'
      : unchecked.some(issue => issue.state === 'loading') ? 'plan done · Loading…' : 'plan done · Some work couldn’t be checked';
  }
  const status = waitingInChat || input.live?.state === 'working'
    ? workspaceStatusLine(plan, { live: waitingInChat ? { state: 'waiting', workspace: input.live?.workspace ?? '', targets: [] } : input.live, inlineWorkingProgress: false })
    : undefined;

  const activity: Activity[] = [];
  const session = dataOf(input.sessions)?.filter(session => session.threadKind !== 'subagent')
    .sort((a, b) => newestFirst(a.updatedAt, b.updatedAt))[0];
  const waiting = chatQuestions.find(question => question.harness === session?.assistant);
  if (session) {
    const count = session.messageCount;
    const at = waiting?.timestamp ?? session.updatedAt;
    const started = summaryTime(session.createdAt, true);
    activity.push({
      kind: 'chat', session, at,
      title: [`${session.assistant === 'claude' ? 'Claude' : harnessName(session.assistant)} chat`,
        waiting ? 'waiting for your answer' : `${count} ${count === 1 ? 'message' : 'messages'}`,
        waiting ? `asked ${summaryTime(at, true)}` : summaryTime(at)].filter(Boolean).join(' · '),
      detail: started ? `Started ${started}` : undefined,
    });
  }
  const planChanges = plan?.changes.toSorted((a, b) => newestFirst(a.at, b.at)) ?? [];
  const change = planChanges[0];
  if (change) {
    const also = planChanges.find(other => other !== change && other.action === 'ticked' && other.by === change.by && other.at.slice(0, 16) === change.at.slice(0, 16));
    activity.push({ kind: 'plan', title: [changeLine(change), summaryTime(change.at)].filter(Boolean).join(' · '), at: change.at,
      detail: change.action === 'ticked' && also ? `Also ticked “${also.text}”` : undefined });
  }
  const latest = commitRepos.flatMap(repo => repo.commits.map(commit => ({ repo, commit })))
    .sort((a, b) => newestFirst(a.commit.at, b.commit.at))[0];
  if (latest) {
    const { repo, commit } = latest;
    activity.push({ kind: 'commit', title: [`${commit.author} committed “${commit.subject}”`, summaryTime(commit.at)].filter(Boolean).join(' · '),
      at: commit.at, detail: commit.onBase && repo.base ? `Already on ${repo.base}.` : undefined });
  }

  return {
    goal: plan?.intro.trim() || input.description?.trim() || '',
    progress, focus, complete, status, waitingInChat: chatQuestions, repos, verification, issues, remainingIssues, remaining,
    activity: activity.sort((a, b) => newestFirst(a.at, b.at)),
  };
}
