import { useId, useRef, useState, type ReactNode } from 'react';
import { Check, ChevronDown, TriangleAlert } from 'lucide-react';
import { InlinePlanMarkdown } from '../../components/InlinePlanMarkdown.js';
import { harnessName } from '../../components/icons/harnessNames.js';
import { Button, Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle, Textarea } from '../../design/index.js';
import { useClockTick } from '../../lib/useClockTick.js';
import { cn } from '../../lib/utils.js';
import type { UseQueryResult } from '@tanstack/react-query';
import type { AISession, Feature, WorkspaceRepository } from '../../types.js';
import { floatingChatStore } from '../chat/floatingChatStore.js';
import { useLiveSessions } from '../chat/useLiveSessions.js';
import { useRunningTerminals } from '../chat/useRunningTerminals.js';
import { useAnswerDecision, usePlanFile, usePlanReadFailed, type PlanFileDecision, type PlanFileView } from '../plan/planFile.js';
import { useRecentCommits } from '../plan/whatsNew.js';
import { openCodeWindow } from '../workspace-shell/openRequests.js';
import { deriveWorkspaceSummary, summarySource, summaryTime, type RepoTest, type SummaryInput, type SummarySource } from './workspaceSummaryModel.js';
import { useRerunWorkspaceTests, useSummarySessions, useWaitingQuestions } from './useWorkspaceSummary.js';
import './workspace-summary.css';

const muted = 'text-xs text-muted-foreground';
const surface = 'min-w-0 overflow-hidden rounded-card border border-border bg-card';
const countFiles = (n: number) => `${n} ${n === 1 ? 'file' : 'files'}`;

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  const id = useId();
  return <section aria-labelledby={id} className={surface}>
    <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
      <h3 id={id} className="text-sm font-semibold">{title}</h3>
      {action}
    </div>
    <div className="divide-y divide-border/60 border-t border-border/60">{children}</div>
  </section>;
}

function Row({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return <div className="workspace-summary-row">
    <div className="min-w-0">{children}</div>
    {action && <div className="min-w-0">{action}</div>}
  </div>;
}

function staleTestDetail(test: Extract<RepoTest, { state: 'stale' }>, showFile = false) {
  const passed = `${test.proof.command} passed on ${summaryTime(test.proof.verifiedAt)}`;
  if (test.reason !== 'files') return test.reason === 'undone' ? 'the tested changes were undone' : `new commits since ${passed}`;
  const changed = showFile && test.changed.length === 1 ? test.changed[0] : countFiles(test.changed.length);
  return `${changed} changed after ${passed}`;
}

function TestLine({ test }: { test: RepoTest }) {
  switch (test.state) {
    case 'stale': return <div className="flex items-start gap-1 text-warning-foreground">
      <TriangleAlert size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
      <span>Tests need a rerun: {staleTestDetail(test)}</span>
    </div>;
    case 'passed': return <div className="flex items-start gap-1 text-muted-foreground">
      <Check size={13} className="mt-0.5 shrink-0 text-[var(--state-done)]" aria-hidden="true" />
      <span>{test.proof.command} passed {summaryTime(test.proof.verifiedAt)}</span>
    </div>;
    case 'loading': return <div>Loading…</div>;
    case 'error':
    case 'unknown': return <div>Couldn’t check whether tests are up to date.</div>;
    case 'failed': return <div className="text-warning-foreground">{test.proof.status === 'timeout' ? 'Tests timed out' : 'Tests failed'}{test.proof.verifiedAt ? ` on ${summaryTime(test.proof.verifiedAt)}` : ''}</div>;
    default: return <div>Not tested yet</div>;
  }
}

const errors = {
  plan: 'Couldn’t read the plan.',
  questions: 'Couldn’t read the waiting questions.',
  changes: 'Couldn’t read the repos’ changes.',
  verification: 'Couldn’t read the test results.',
  commits: 'Couldn’t read all the repos’ commit information.',
  sessions: 'Couldn’t read the recent chats.',
};

function SourceIssue({ issue }: { issue: ReturnType<typeof deriveWorkspaceSummary>['issues'][number] }) {
  return <Row><p className={muted}>{issue.state === 'loading' ? 'Loading…' : errors[issue.source]}</p></Row>;
}

const actionClass = 'h-auto min-h-7 max-w-full whitespace-normal text-left shadow-none';
const flowLabel: Record<NonNullable<Feature['flowType']>, string> = {
  feature: 'Feature (plan, build, verify)', quick: 'Quick', 'quick-fix': 'Quick fix', epic: 'Epic',
};

interface WorkspaceSummaryProps {
  workspace: Feature;
  changes: SummaryInput['changes'];
  verification: SummaryInput['verification'];
  repositories: UseQueryResult<WorkspaceRepository[]>;
  addRepo: ReactNode;
  settings: ReactNode;
  skills: SummarySource<string[]>;
  onBoard: () => void;
  onChat: () => void;
  onConfigureSkills: () => void;
}

export function WorkspaceSummary({
  workspace, changes, verification, repositories, addRepo, settings, skills, onBoard, onChat, onConfigureSkills,
}: WorkspaceSummaryProps) {
  const id = workspace.branchName;
  const plan = usePlanFile(id);
  const planError = usePlanReadFailed(id, plan);
  const commits = useRecentCommits(id);
  const sessions = useSummarySessions(id);
  const questions = useWaitingQuestions(id);
  const live = useLiveSessions().assistants.get(id);
  const running = useRunningTerminals().data ?? [];
  const now = useClockTick();
  const rerun = useRerunWorkspaceTests(id);
  const rerunInFlight = useRef(false);

  const runTests = async (repoName: string) => {
    if (rerunInFlight.current) return;
    rerunInFlight.current = true;
    try {
      await rerun.mutateAsync({ repoName });
    } catch {
      // The mutation's error is rendered beside the rerun button.
    } finally {
      rerunInFlight.current = false;
    }
  };
  const [answering, setAnswering] = useState<{ decision: PlanFileDecision; dbId?: string } | null>(null);
  const view = deriveWorkspaceSummary({
    description: workspace.description, repos: workspace.repos,
    plan: summarySource({ ...plan, isError: planError }),
    changes, verification, commits: summarySource({ ...commits, data: commits.data?.commits }),
    sessions: summarySource(sessions), questions: summarySource(questions), now, live,
  });
  const planIssue = view.issues.find(issue => issue.source === 'plan');
  const activityIssues = view.issues.filter(issue => ['plan', 'commits', 'sessions'].includes(issue.source));
  const progress = view.progress;
  const branches = summarySource(repositories);

  const showChat = (assistant?: string, session?: AISession) => {
    const terminal = running.find(term => term.workspace === id && term.state === 'running'
      && term.target === assistant && (!session || term.sessionId === session.id));
    if (terminal) floatingChatStore.showTerminal(id, terminal.id, terminal.target);
    else if (session) floatingChatStore.openTerminal(id, session.assistant, session.id, session.recordedCwd ?? session.workspacePath);
    else floatingChatStore.openConversation(id);
    onChat();
  };

  const answerPlan = (key: string) => {
    const snapshot = plan.data;
    const decision = findDecision(snapshot, key);
    if (decision) setAnswering({ decision, dbId: snapshot?.dbId });
  };

  return <div className="workspace-summary-pane" data-testid="workspace-summary">
    <div className="workspace-summary-content">
      <section className={cn(surface, 'space-y-2.5 p-4')}>
        <h3 className="text-base font-semibold leading-snug">{view.goal ? <InlinePlanMarkdown content={view.goal} /> : 'No goal recorded yet.'}</h3>
        {progress && progress.total > 0 && <div role="progressbar" aria-label="Plan progress" aria-valuetext={progress.text}
          aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done}
          className="h-1.5 overflow-hidden rounded-full bg-muted">
          <div className={cn('h-full rounded-full', view.complete ? 'bg-[var(--state-done)]' : 'bg-primary')} style={{ width: `${100 * progress.done / progress.total}%` }} />
        </div>}
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <p>
            {planIssue ? <span className={muted}>{planIssue.state === 'loading' ? 'Loading…' : errors.plan}</span> : <>
              {progress && progress.total > 0 && <><strong className="font-semibold">{progress.text}</strong>{view.focus && ' · '}</>}
              {view.focus && <InlinePlanMarkdown content={view.focus} />}
            </>}
          </p>
          <Button size="sm" variant="link" className="ml-auto min-h-6 h-auto p-0" onClick={onBoard}>Open the Board</Button>
        </div>
        {view.status && <p className={cn('rounded-md bg-muted px-2.5 py-1.5 text-xs font-medium',
          view.status.startsWith('Waiting') ? 'bg-[color-mix(in_srgb,var(--state-needs)_10%,var(--card))] text-[var(--state-needs)]' : 'text-muted-foreground')}>
          {view.status}
        </p>}
      </section>
      <div className="workspace-summary-columns" data-testid="workspace-summary-columns">
        <div className="min-w-0 space-y-4">
          <Section title="What's left">
            {view.remaining.map(row => {
              switch (row.kind) {
                case 'questions': return <Row key={row.kind}
                  action={view.questions[0]?.kind === 'chat'
                    ? <Button size="sm" onClick={() => {
                      const first = view.questions[0];
                      if (first?.kind === 'chat') showChat(first.question.harness);
                    }}>Answer</Button>
                    : <Button size="sm" onClick={() => {
                      const first = view.questions[0];
                      if (first?.kind === 'plan') answerPlan(first.question.id);
                    }}>Answer</Button>}>
                  <p className="font-semibold text-[var(--state-needs)]">{row.count} {row.count === 1 ? 'question' : 'questions'} waiting for you</p>
                  <ul className={cn(muted, 'space-y-1')}>
                    {view.questions.map(item => <li key={`${item.kind}:${item.question.id}`} className="flex flex-wrap items-center gap-x-2">
                      <span>{item.kind === 'chat'
                        ? `“${item.question.message}” · ${item.question.harness === 'claude' ? 'Claude' : harnessName(item.question.harness)} · asked ${summaryTime(item.question.timestamp)}`
                        : `“${item.question.title}” · ${item.question.context}`}</span>
                      {item.kind === 'plan' && item !== view.questions[0] &&
                        <Button size="sm" variant="link" className="h-auto min-h-6 px-0" onClick={() => answerPlan(item.question.id)}>Answer this question</Button>}
                    </li>)}
                  </ul>
                </Row>;
                case 'files': return <Row key={row.kind} action={<Button size="sm" variant="outline" className={actionClass} onClick={(event) => openCodeWindow(id, { opener: event.currentTarget })}>Review changes</Button>}>
                  <p>{countFiles(row.count)} to review</p>
                  <p className={cn(muted, 'workspace-summary-facts')}>
                    <span>Not committed yet</span>{row.repos.map(repo => <span key={repo.name}>{repo.name}: {repo.count}</span>)}
                  </p>
                </Row>;
                case 'tests': {
                  const { proof } = row.test;
                  const active = rerun.variables?.repoName === row.name && rerun.isPending;
                  return <Row key={row.name} action={<Button size="sm" variant="outline" className={actionClass} disabled={rerun.isPending} onClick={() => void runTests(row.name)}>
                    {active ? 'Running…' : `Run ${proof.command} in ${row.name}`}
                  </Button>}>
                    <p>{row.test.state === 'stale' ? 'Tests need a rerun' : proof.status === 'timeout' ? 'Tests timed out' : 'Tests failed'} in {row.name}</p>
                    {row.test.state === 'stale' && <p className={muted}>
                      {staleTestDetail(row.test, true)}
                    </p>}
                    {rerun.isError && rerun.variables?.repoName === row.name && <p role="alert" className="text-xs text-warning-foreground">Couldn’t run the tests.</p>}
                  </Row>;
                }
                case 'push': return <Row key={row.kind}>Not pushed: {row.count} {row.count === 1 ? 'commit' : 'commits'} on this branch</Row>;
              }
            })}
            {view.remainingIssues.some(issue => issue.state === 'loading') && <Row><p className={muted}>Loading…</p></Row>}
            {view.remainingIssues.filter(issue => issue.state === 'error').map(issue => <SourceIssue key={issue.source} issue={issue} />)}
            {!view.remaining.length && !view.remainingIssues.length && <Row><p className={muted}>Nothing left to do here.</p></Row>}
          </Section>
          <Section title="Recent activity">
            {view.activity.map(activity => {
              const awaitingReply = activity.kind === 'chat' && view.questions.some(item =>
                item.kind === 'chat' && item.question.harness === activity.session.assistant);
              return <Row key={activity.kind} action={activity.kind === 'chat' &&
                <Button size="sm" variant="outline" className={actionClass}
                  onClick={() => awaitingReply ? showChat() : showChat(activity.session.assistant, activity.session)}>
                  {awaitingReply ? 'Open chat' : 'Resume'}
                </Button>}>
                <p>{activity.title}</p>
                {activity.detail && <p className={muted}>{activity.detail}</p>}
              </Row>;
            })}
            {activityIssues.map(issue => <SourceIssue key={issue.source} issue={issue} />)}
            {!view.activity.length && !activityIssues.length && <Row><p className={muted}>No recent activity.</p></Row>}
          </Section>
        </div>
        <div className="min-w-0 space-y-4">
          <Section title={`Repos (${view.repos.length})`} action={addRepo}>
            {!view.repos.length && <Row><p className={muted}>No repos attached yet.</p></Row>}
            {view.repos.map(repo => {
              const repository = branches.state === 'ready' ? branches.data.find(item => item.name === repo.name) : undefined;
              return <RepoRow key={repo.path} repo={repo}
                branch={repository ? repository.branch ?? 'Detached HEAD' : branches.state === 'loading' ? 'Loading…' : 'Couldn’t read the branch'}
                path={repository?.path ?? repo.path} />;
            })}
          </Section>
          <details className={cn(surface, 'group/settings')}>
            <summary className="flex min-h-10 cursor-pointer list-none items-center gap-2 px-4 py-2.5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
              <span className="flex flex-1 flex-wrap items-baseline gap-x-2">
                <span className="text-sm font-semibold">Workspace settings</span>
                <span className={muted}>Folders, flow, skills, domain context</span>
              </span>
              <ChevronDown size={14} aria-hidden="true" className="shrink-0 group-open/settings:rotate-180" />
            </summary>
            <div className="divide-y divide-border/60 border-t border-border/60">
              <Row>{workspace.mode === 'in-place' ? 'Use the existing repo folders (in place)' : 'Each repo has its own copy (worktree)'}
                <p className={muted}>{workspace.mode === 'in-place' ? 'Changes here are made in your existing checkout.' : 'Changes here stay in your workspace copy of each repo.'}</p>
              </Row>
              <Row>Flow: {flowLabel[workspace.flowType ?? 'feature']}</Row>
              <Row action={<Button size="sm" variant="outline" className={actionClass} onClick={onConfigureSkills}>Configure</Button>}>
                Skills: {skills.state === 'loading' ? 'Loading…' : skills.state === 'error' ? 'Couldn’t read the skills' : skills.data.length ? skills.data.join(', ') : 'None attached'}
              </Row>
              {settings}
            </div>
          </details>
        </div>
      </div>
    </div>
    {answering && <AnswerDialog workspace={id} {...answering} close={() => setAnswering(null)} />}
  </div>;
}

function RepoRow({ repo, branch, path }: {
  repo: ReturnType<typeof deriveWorkspaceSummary>['repos'][number]; branch: string; path: string;
}) {
  const [shown, setShown] = useState(false);
  const pathId = useId();
  return <div>
    <Row action={<Button variant="outline" size="sm" className={actionClass} aria-expanded={shown} aria-controls={pathId}
      aria-label={`${shown ? 'Hide' : 'Show'} path for ${repo.name}`} onClick={() => setShown(!shown)}>
      {shown ? 'Hide path' : 'Show path'} <ChevronDown size={12} aria-hidden="true" className={shown ? 'rotate-180' : undefined} />
    </Button>}>
      <p className="font-semibold">{repo.name}</p>
      <div className={cn(muted, 'workspace-summary-facts')}>
        <span>{branch}</span>
        <span>{repo.changes === 'loading' ? 'Loading…' : repo.count === null ? 'Couldn’t read the changes' : repo.count > 0 ? `${countFiles(repo.count)} not committed` : 'Nothing to commit'}</span>
      </div>
      <div className={muted}><TestLine test={repo.test} /></div>
    </Row>
    <p id={pathId} hidden={!shown} className="px-4 pb-2.5 font-mono text-xs text-muted-foreground">{path}</p>
  </div>;
}

function findDecision(plan: PlanFileView | undefined, key: string) {
  return plan && [...plan.decisions, ...plan.checkpoints.flatMap(checkpoint => checkpoint.decisions)].find(item => item.key === key);
}

function AnswerDialog({ workspace, decision, dbId, close }: { workspace: string; decision: PlanFileDecision; dbId?: string; close: () => void }) {
  const [answer, setAnswer] = useState('');
  const mutation = useAnswerDecision(workspace);
  const field = useId();
  return <Dialog open onOpenChange={open => { if (!open && !mutation.isPending) close(); }}>
    <DialogPopup>
      <DialogHeader>
        <DialogTitle>Answer a plan question</DialogTitle>
        <DialogDescription>{decision.question}</DialogDescription>
      </DialogHeader>
      <form onSubmit={event => {
        event.preventDefault();
        if (!answer.trim() || mutation.isPending) return;
        mutation.mutate({ key: decision.key, answer: answer.trim(), expected: decision.question, rev: decision.rev, dbId, optimistic: false }, { onSuccess: close });
      }}>
        <DialogPanel className="space-y-2">
          {decision.detail && <p className="text-sm">{decision.detail}</p>}
          <div className="flex flex-wrap gap-2">
            {decision.suggested.map(option => <Button key={option} variant="outline" size="sm" onClick={() => setAnswer(option)}>{option}</Button>)}
          </div>
          <label htmlFor={field} className="text-sm">Your answer</label>
          <Textarea id={field} value={answer} onChange={event => setAnswer(event.target.value)} />
          {mutation.isError && <p role="alert" className="text-xs text-warning-foreground">{mutation.error.message}</p>}
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={close} disabled={mutation.isPending}>Cancel</Button>
          <Button type="submit" disabled={!answer.trim() || mutation.isPending}>Save answer</Button>
        </DialogFooter>
      </form>
    </DialogPopup>
  </Dialog>;
}
