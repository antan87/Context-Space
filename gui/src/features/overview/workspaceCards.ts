import { harnessName } from '../../components/icons/harnessNames.js';
import type { LiveSessions } from '../chat/liveSessions.js';
import type { Feature } from '../../types.js';
import { focusOf } from '../plan/focus.js';
import { PLAN_READ_ERROR, planFocusLine, workspacePlanProgress, type PlanProgressInput } from '../plan/planLabels.js';
import type { PlanFileView } from '../plan/planFile.js';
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

export function workspaceHappening(plan: Pick<PlanFileView, 'checkpoints' | 'steps' | 'now' | 'changes'>, clock?: number) {
  return planFocusLine(plan, focusOf(plan, undefined, clock));
}

export function workspaceChips(questions: number): Array<{ tone: 'info'; text: string }> {
  return questions > 0 ? [{ tone: 'info', text: `${questions} ${questions === 1 ? 'question' : 'questions'} for you` }] : [];
}

export function workspaceStatusLine(plan: PlanProgressInput | undefined, { error, questions, question, live, chatOpen, inlineWorkingProgress = true }: {
  error?: boolean;
  questions?: number;
  question?: string;
  live?: LiveSessions;
  chatOpen?: boolean;
  inlineWorkingProgress?: boolean;
} = {}): string {
  const progress = plan && workspacePlanProgress(plan);
  if (questions === 1 && question) return `Waiting for you: ${question}`;
  if (questions || live?.state === 'waiting') {
    return questions ? `Waiting for you · ${questions} ${questions === 1 ? 'question' : 'questions'}` : 'Waiting for you';
  }
  if (live?.state === 'working') {
    const who = live.targets.map(target => target === 'claude' ? 'Claude' : harnessName(target)).join(' and ') || 'AI';
    return inlineWorkingProgress && progress && progress.total > 0
      ? `${who} working · ${progress.text}`
      : `${who} working`;
  }
  if (error) return PLAN_READ_ERROR;
  if (live?.state === 'idle') return 'Chat open';
  if (live?.state === 'closing') return 'Session closing';
  if (chatOpen && !progress?.total) return 'Chat open';
  return progress?.text ?? 'No plan yet';
}
