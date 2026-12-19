import { harnessName } from '../../components/icons/harnessNames.js';
import type { LiveSessions } from '../chat/liveSessions.js';
import type { Feature, WorkspaceStatus } from '../../types.js';
import { focusOf } from '../plan/focus.js';
import { PLAN_READ_ERROR, planFocusLine, workspacePlanProgress, type PlanFocusLine, type PlanProgressInput } from '../plan/planLabels.js';
import type { PlanFileView } from '../plan/planFile.js';
import type { WorkspacePlace, WorkspacePlaces } from '../workspace-shell/workspacePlaces.js';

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

export interface WorkspaceRecency {
  text: string;
  iso: string;
}

/** Prefer the remembered local visit; otherwise show relative age from createdAt. */
export function workspaceRecency(
  place: Pick<WorkspacePlace, 'openedAt'> | undefined,
  createdAt: string | undefined,
  now: number,
): WorkspaceRecency | null {
  if (place && Number.isFinite(place.openedAt) && place.openedAt > 0) {
    return { text: lastOpenedText(place.openedAt, now), iso: new Date(place.openedAt).toISOString() };
  }
  const createdMs = createdAt ? Date.parse(createdAt) : NaN;
  if (!Number.isFinite(createdMs) || createdMs <= 0) return null;
  const minutes = Math.round(Math.max(0, now - createdMs) / 60_000);
  let text: string;
  if (minutes < 1) text = 'just now';
  else if (minutes < 60) text = `${minutes} min ago`;
  else {
    const hours = Math.round(minutes / 60);
    if (hours < 24) text = `${hours} h ago`;
    else {
      const days = Math.round(hours / 24);
      if (days < 7) text = days === 1 ? 'yesterday' : `${days} days ago`;
      else text = new Date(createdMs).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
    }
  }
  return { text, iso: new Date(createdMs).toISOString() };
}

export function workspaceRepoCountText(repos: readonly string[] | undefined): string | null {
  const count = repos?.length ?? 0;
  if (count <= 0) return null;
  return `${count} ${count === 1 ? 'repo' : 'repos'}`;
}

export type WorkspaceFilesStatus =
  | { state: 'dirty'; changedFiles: number; text: string }
  | { state: 'clean'; changedFiles: 0; text: 'Nothing to commit' }
  | { state: 'loading'; changedFiles: undefined; text: 'Checking files…' }
  | { state: 'unknown'; changedFiles: undefined; text: undefined }
  | { state: 'error'; changedFiles: undefined; text: undefined };

/** Derive per-card file review status from paged workspace statuses without falsely claiming clean when missing, loading, or errored. */
export function workspaceFilesStatus(
  status: Pick<WorkspaceStatus, 'changedFiles'> | undefined,
  { statusesComplete, statusesError }: { statusesComplete: boolean; statusesError: boolean },
): WorkspaceFilesStatus {
  if (statusesError) {
    return { state: 'error', changedFiles: undefined, text: undefined };
  }
  if (status && status.changedFiles > 0) {
    return {
      state: 'dirty',
      changedFiles: status.changedFiles,
      text: `${status.changedFiles} ${status.changedFiles === 1 ? 'file' : 'files'} to review`,
    };
  }
  if (status && status.changedFiles === 0) {
    return { state: 'clean', changedFiles: 0, text: 'Nothing to commit' };
  }
  if (statusesComplete) {
    return { state: 'unknown', changedFiles: undefined, text: undefined };
  }
  return { state: 'loading', changedFiles: undefined, text: 'Checking files…' };
}

/** Workspaces outside the shown Home cards that still have uncommitted files to review. */
export function olderWorkspacesWithChanges<T extends Pick<Feature, 'branchName'>>(
  workspaces: readonly T[],
  shown: readonly Pick<Feature, 'branchName'>[],
  statuses: Readonly<Record<string, Pick<WorkspaceStatus, 'changedFiles'> | undefined>>,
): Array<{ workspace: T; changedFiles: number }> {
  const shownBranches = new Set(shown.map((workspace) => workspace.branchName));
  return workspaces.flatMap((workspace) => {
    if (shownBranches.has(workspace.branchName)) return [];
    const changedFiles = statuses[workspace.branchName]?.changedFiles ?? 0;
    return changedFiles > 0 ? [{ workspace, changedFiles }] : [];
  });
}

/**
 * Workspaces outside the shown Home cards where plan questions wait. Home lists no questions, so without this a
 * question in an older workspace would show nowhere on Home.
 */
export function olderWorkspacesWaiting<T extends Pick<Feature, 'branchName'>>(
  workspaces: readonly T[],
  shown: readonly Pick<Feature, 'branchName'>[],
  questionsOf: (workspace: T) => number,
): Array<{ workspace: T; questions: number }> {
  const shownBranches = new Set(shown.map((workspace) => workspace.branchName));
  return workspaces.flatMap((workspace) => {
    if (shownBranches.has(workspace.branchName)) return [];
    const questions = questionsOf(workspace);
    return questions > 0 ? [{ workspace, questions }] : [];
  });
}

export function workspaceCardActionLabel({ chatWaits, live, visited }: {
  chatWaits?: boolean;
  live?: LiveSessions;
  visited: boolean;
}): string {
  if (chatWaits) return 'Answer in the chat';
  if (live?.state === 'working' || !visited) return 'Open';
  return 'Continue';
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

export type LiveStatusTone = 'waiting' | 'working' | 'error' | 'neutral';

export interface WorkspaceCardPresentationInput {
  plan: Pick<PlanFileView, 'checkpoints' | 'steps' | 'now' | 'changes'> | undefined;
  planPending: boolean;
  planError: boolean;
  questions: number;
  /** True only once the current /api/needs-you read has succeeded so zero waiting questions is confirmed. */
  questionsKnown?: boolean;
  question?: string;
  live?: LiveSessions;
  chatOpen?: boolean;
  filesStatus: WorkspaceFilesStatus;
  now: number;
}

export interface WorkspaceCardPresentation {
  liveLine?: { text: string; fullText: string; tone: LiveStatusTone };
  bar?: {
    done: number;
    total: number;
    text: string;
    ariaLabel: 'Checkpoint progress' | 'Step progress';
    tone: 'success' | 'primary';
  };
  emptyHeadline?: string;
  secondaryStepText?: string;
  detail?: PlanFocusLine;
  accessibleSummary: string[];
}

/**
 * Pure presentation model for one uniform Home workspace card.
 * Keeps progress honest: green bar + "All done" only when plan is done, 0 questions wait, and files are confirmed clean.
 */
export function workspaceCardPresentation({
  plan,
  planPending,
  planError,
  questions,
  questionsKnown = true,
  question,
  live,
  chatOpen,
  filesStatus,
  now,
}: WorkspaceCardPresentationInput): WorkspaceCardPresentation {
  const waiting = questions > 0 || live?.state === 'waiting';
  const working = !waiting && live?.state === 'working';
  const rawStatus = !planPending || waiting
    ? workspaceStatusLine(plan, { error: planError, questions, question, live, chatOpen, inlineWorkingProgress: false })
    : undefined;
  const firstLine = (value: string) => value.split(/\r?\n/, 1)[0]!;

  let liveLine: WorkspaceCardPresentation['liveLine'];
  if (waiting && rawStatus) {
    liveLine = { text: firstLine(rawStatus), fullText: rawStatus, tone: 'waiting' };
  } else if (working && rawStatus) {
    liveLine = { text: firstLine(rawStatus), fullText: rawStatus, tone: 'working' };
  } else if (!planPending && planError) {
    liveLine = { text: PLAN_READ_ERROR, fullText: PLAN_READ_ERROR, tone: 'error' };
  } else if (!planPending && rawStatus && (live?.state === 'idle' || live?.state === 'closing' || (chatOpen && !(plan && workspacePlanProgress(plan).total > 0)))) {
    liveLine = { text: firstLine(rawStatus), fullText: rawStatus, tone: 'neutral' };
  }

  if (planPending) {
    return {
      liveLine,
      accessibleSummary: liveLine ? [liveLine.fullText] : [],
    };
  }

  const progress = !planError && plan ? workspacePlanProgress(plan) : undefined;
  const barProgress = progress && progress.total > 0 ? progress : undefined;
  const allSteps = !planError && plan
    ? [...plan.checkpoints.flatMap((checkpoint) => checkpoint.steps), ...plan.steps]
    : [];
  const openSteps = allSteps.filter((step) => !step.done).length;
  const happening = !planError && plan ? workspaceHappening(plan, now) : undefined;

  const planDone = Boolean(
    barProgress && barProgress.done === barProgress.total && openSteps === 0 && (!happening || happening.label === 'All done'),
  );
  const trulyAllDone = planDone && questionsKnown && !waiting && filesStatus.state === 'clean';

  const bar: WorkspaceCardPresentation['bar'] = barProgress
    ? {
      done: barProgress.done,
      total: barProgress.total,
      text: barProgress.text,
      ariaLabel: plan?.checkpoints.length ? 'Checkpoint progress' : 'Step progress',
      tone: trulyAllDone ? 'success' : 'primary',
    }
    : undefined;

  const emptyHeadline = !planError && !bar ? 'No plan yet' : undefined;

  const secondaryStepText = barProgress?.stepText && barProgress.stepText !== barProgress.text && !planDone
    ? `${barProgress.stepText} done`
    : undefined;

  let detail: PlanFocusLine | undefined;
  if (planDone) {
    const label = trulyAllDone ? 'All done' : 'Plan done';
    detail = { word: null, text: label, label };
  } else if (happening && happening.label !== liveLine?.text && happening.label !== bar?.text && happening.label !== 'No plan yet') {
    detail = happening;
  }

  const accessibleSummary = [
    liveLine?.fullText,
    bar?.text ?? (!liveLine ? emptyHeadline : undefined),
    secondaryStepText,
    planDone ? detail?.label : undefined,
  ].filter((part): part is string => Boolean(part));

  return {
    liveLine,
    bar,
    emptyHeadline,
    secondaryStepText,
    detail,
    accessibleSummary,
  };
}
