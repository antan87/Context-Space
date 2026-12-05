import { harnessName } from '../../components/icons/harnessNames.js';
import type { LiveSessions } from '../chat/liveSessions.js';
import type { Feature } from '../../types.js';
import { stepsDone, type PlanFileStep } from '../plan/planFile.js';
import type { WorkspacePlaces } from '../workspace-shell/workspacePlaces.js';

const MAX_CARDS = 6;

export function overviewWorkspaces<T extends Pick<Feature, 'branchName' | 'createdAt'>>(workspaces: readonly T[], places: WorkspacePlaces): T[] {
  const byBranch = new Map(workspaces.map((workspace) => [workspace.branchName, workspace]));
  const recent = [...places].sort((a, b) => b[1].openedAt - a[1].openedAt).flatMap(([branch]) => {
    const workspace = byBranch.get(branch);
    return workspace ? [workspace] : [];
  });
  const unvisited = workspaces.filter(({ branchName }) => !places.has(branchName))
    .sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
  return [...recent, ...unvisited].slice(0, MAX_CARDS);
}

export function overviewGreeting(hour: number): string {
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

export function lastOpenedText(openedAt: number, now: number): string {
  const opened = new Date(openedAt);
  const today = new Date(Math.max(now, openedAt));
  if (opened.toDateString() === today.toDateString()) {
    return `Last opened ${opened.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}`;
  }
  today.setDate(today.getDate() - 1);
  if (opened.toDateString() === today.toDateString()) return 'Last opened yesterday';
  return `Last opened ${opened.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`;
}

type PlanSteps = { checkpoints: readonly { steps: PlanFileStep[] }[]; steps: PlanFileStep[] };

export function workspacePlanSteps(plan: PlanSteps): PlanFileStep[] {
  return [...plan.checkpoints.flatMap(({ steps }) => steps), ...plan.steps];
}

export function workspacePlanProgress(plan: PlanSteps) {
  const { done, total } = stepsDone({ steps: workspacePlanSteps(plan) });
  const checkpoints = plan.checkpoints.length;
  const text = total ? `${done} of ${total} ${total === 1 ? 'step' : 'steps'} done`
    // A plan of checkpoints without steps yet is still a plan.
    : checkpoints ? `${checkpoints} ${checkpoints === 1 ? 'checkpoint' : 'checkpoints'}, no steps yet` : 'No plan yet';
  return { done, total, text };
}

export function workspaceHappening(steps: readonly PlanFileStep[], nowKey?: string) {
  const current = steps.find((step) => !step.done && step.key === nowKey);
  if (current) return { label: 'Now', step: current.text };
  const next = steps.find((step) => !step.done);
  return next ? { label: 'Next up', step: next.text } : undefined;
}

/** "All N checkpoints done" only when nothing in the plan is still open, so it never sits beside an open step. */
export function workspaceChips(questions: number, checkpoints: readonly { done: boolean }[], openSteps: number) {
  const chips: Array<{ tone: 'info' | 'success'; text: string }> = [];
  if (questions > 0) chips.push({ tone: 'info', text: `${questions} ${questions === 1 ? 'question' : 'questions'} for you` });
  if (openSteps === 0 && checkpoints.length > 0 && checkpoints.every(({ done }) => done)) {
    chips.push({ tone: 'success', text: checkpoints.length === 1 ? '1 checkpoint done' : `All ${checkpoints.length} checkpoints done` });
  }
  return chips;
}

export function workspaceStatusLine(plan: PlanSteps | undefined, { error, questions, question, live, chatOpen }: {
  error?: boolean;
  questions?: number;
  question?: string;
  live?: LiveSessions;
  chatOpen?: boolean;
} = {}): string {
  const progress = plan && workspacePlanProgress(plan);
  if (questions === 1 && question) return `Waiting for you: ${question}`;
  if (questions || live?.state === 'waiting') {
    return questions ? `Waiting for you · ${questions} ${questions === 1 ? 'question' : 'questions'}` : 'Waiting for you';
  }
  if (live?.state === 'working') {
    const who = live.targets.map(target => target === 'claude' ? 'Claude' : harnessName(target)).join(' and ') || 'AI';
    return progress?.total
      ? `${who} working · ${progress.done} of ${progress.total} ${progress.total === 1 ? 'step' : 'steps'}`
      : `${who} working`;
  }
  if (error) return 'Could not read the plan';
  if (live?.state === 'idle') return 'Chat open';
  if (live?.state === 'closing') return 'Session closing';
  if (chatOpen && (!progress || (!progress.total && !plan?.checkpoints.length))) return 'Chat open';
  return progress?.text ?? 'No plan yet';
}
