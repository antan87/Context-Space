import { describe, expect, it } from 'vitest';
import type { PlanFileStep } from '../plan/planFile.js';
import type { WorkspacePlaces } from '../workspace-shell/workspacePlaces.js';
import { workspacePlanProgress } from '../plan/planLabels.js';
import {
  lastOpenedText,
  olderWorkspacesWaiting,
  olderWorkspacesWithChanges,
  overviewGreeting,
  overviewWorkspaces,
  workspaceCardActionLabel,
  workspaceCardPresentation,
  workspaceChips,
  workspaceFilesStatus,
  workspaceHappening,
  workspaceRecency,
  workspaceRepoCountText,
  workspaceStatusLine,
} from './workspaceCards.js';

const steps: PlanFileStep[] = [
  { key: 'done', text: 'Write the query', done: true },
  { key: 'first', text: 'Export results', done: false },
  { key: 'current', text: 'Review the report', done: false },
];

describe('workspace cards', () => {
  it('orders visits by recency, then fills with the newest workspaces up to six', () => {
    const workspaces = [1, 5, 3, 8, 2, 4, 6, 7].map((day) => ({
      branchName: `work-${day}`, createdAt: `2026-06-0${day}T00:00:00.000Z`,
    }));
    const places: WorkspacePlaces = new Map([
      ['missing', { route: '/workspaces/missing/board', openedAt: 400 }],
      ['work-2', { route: '/workspaces/work-2/board', openedAt: 200 }],
      ['work-1', { route: '/workspaces/work-1/chat', openedAt: 300 }],
      ['work-3', { route: '/workspaces/work-3/chat', openedAt: 200 }],
    ]);
    const names = (items: typeof workspaces) => items.map(({ branchName }) => branchName);
    expect(names(overviewWorkspaces(workspaces, places))).toEqual(['work-1', 'work-2', 'work-3', 'work-8', 'work-7', 'work-6']);
    expect(names(overviewWorkspaces(workspaces, new Map()))).toEqual(['work-8', 'work-7', 'work-6', 'work-5', 'work-4', 'work-3']);
    expect(overviewWorkspaces([], places)).toEqual([]);
  });

  it('greets by local hour at midnight, noon and 6 pm', () => {
    const greetingAt = (hour: number) => overviewGreeting(new Date(2026, 11, 4, hour).getHours());
    expect([0, 11, 12, 17, 18, 23].map(greetingAt)).toEqual([
      'Good morning', 'Good morning', 'Good afternoon', 'Good afternoon', 'Good evening', 'Good evening',
    ]);
  });

  it('shows a local time today and recognizes yesterday across a month boundary', () => {
    const now = new Date(2026, 11, 1, 21).getTime();
    expect(lastOpenedText(new Date(2026, 11, 1, 20, 51).getTime(), now)).toBe('Last opened 20:51');
    expect(lastOpenedText(new Date(2026, 10, 30, 1).getTime(), now)).toBe('Last opened yesterday');
    const before = new Date(2026, 10, 29);
    expect(lastOpenedText(before.getTime(), now)).toBe(`Last opened ${before.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`);
  });

  it('counts checkpoints first and counts all steps, including loose steps, separately', () => {
    expect(workspacePlanProgress({ checkpoints: [{ done: false, steps: steps.slice(0, 2) }], steps: steps.slice(2) }))
      .toEqual({ done: 0, total: 1, text: '0 of 1 checkpoint done', stepText: '1 of 3 steps' });
    expect(workspacePlanProgress({ checkpoints: [], steps: steps.slice(0, 1) }))
      .toEqual({ done: 1, total: 1, text: '1 of 1 step', stepText: '1 of 1 step' });
    expect(workspacePlanProgress({ checkpoints: [], steps: [] }))
      .toEqual({ done: 0, total: 0, text: 'No plan yet', stepText: undefined });
    expect(workspacePlanProgress({ checkpoints: [{ done: true, steps: [] }, { done: false, steps: [] }], steps: [] }))
      .toEqual({ done: 1, total: 2, text: '1 of 2 checkpoints done', stepText: undefined });
    expect(workspacePlanProgress({ checkpoints: [{ done: true, steps: [] }], steps: [] }).text).toBe('1 of 1 checkpoint done');
  });

  it('shows the marked open step, falls back to the first open step, and handles completed plans', () => {
    const at = '2026-10-02T09:00:00.000Z';
    const clock = Date.parse(at);
    const plan = { checkpoints: [], steps };
    const mark = (key: string) => ({ key, by: 'claude', at });
    expect(workspaceHappening({ ...plan, now: mark('current') }, clock)).toEqual({ word: 'Now', label: 'Now: Review the report', text: 'Review the report' });
    const next = { word: 'Next up', label: 'Next up: Export results', text: 'Export results' };
    expect(workspaceHappening({ ...plan, now: mark('done') }, clock)).toEqual(next);
    expect(workspaceHappening({ ...plan, now: mark('missing') }, clock)).toEqual(next);
    expect(workspaceHappening(plan, clock)).toEqual(next);
    expect(workspaceHappening({ ...plan, now: mark('current') }, clock + 25 * 60 * 60 * 1000)).toEqual(next);
    expect(workspaceHappening({ ...plan, steps: steps.slice(0, 1), now: mark('done') }, clock)).toEqual({ word: null, label: 'All done', text: 'All done' });
  });

  it('skips an open heading when choosing the next workable step', () => {
    expect(workspaceHappening({
      checkpoints: [{ key: 'export', title: 'Export', done: false, decisions: [], steps: [
        { key: 'heading', text: 'Export', done: false },
        { key: 'csv', parent: 'heading', text: 'Write the CSV', done: false },
      ] }],
      steps: [],
    })).toEqual({ word: 'Next up', label: 'Next up: Write the CSV', text: 'Write the CSV' });
  });

  it('keeps question chips without a second progress label', () => {
    expect(workspaceChips(1)).toEqual([{ tone: 'info', text: '1 question for you' }]);
    expect(workspaceChips(3)).toEqual([{ tone: 'info', text: '3 questions for you' }]);
    expect(workspaceChips(0)).toEqual([]);
  });

  it('shows the remaining steps as secondary text even when every checkpoint is done', () => {
    const checkpoints = Array.from({ length: 7 }, () => ({ done: true, steps: [] }));
    expect(workspacePlanProgress({ checkpoints, steps })).toEqual({
      done: 7, total: 7, text: '7 of 7 checkpoints done', stepText: '1 of 3 steps',
    });
  });

});

describe('workspace status line', () => {
  const plan = { checkpoints: [], steps: steps.slice(0, 2) };
  const complete = { checkpoints: [], steps: [...steps, { key: 'finished', text: 'Send the report', done: true }].map(item => ({ ...item, done: true })) };
  const claude = { workspace: 'alpha', targets: ['claude'] };
  it('shows progress, including finished and empty plans', () => {
    expect(workspaceStatusLine(plan)).toBe('1 of 2 steps');
    expect(workspaceStatusLine(complete)).toBe('4 of 4 steps');
    expect(workspaceStatusLine({ checkpoints: [], steps: [] })).toBe('No plan yet');
    expect(workspaceStatusLine({ checkpoints: [{ key: 'export', title: 'Export', done: false, decisions: [], steps: [] }], steps: [] })).toBe('0 of 1 checkpoint done');
    expect(workspaceStatusLine(undefined, { error: true })).toBe('Could not read the plan');
  });
  it('names the working AI and its progress', () => {
    expect(workspaceStatusLine(plan, { live: { ...claude, state: 'working' } })).toBe('Claude working · 1 of 2 steps');
    const checkpointPlan = { ...plan, checkpoints: [{ key: 'export', title: 'Export', done: false, decisions: [], steps: [] }] };
    expect(workspaceStatusLine(checkpointPlan, { live: { ...claude, state: 'working' } })).toBe('Claude working · 0 of 1 checkpoint done');
    expect(workspaceStatusLine(undefined, { live: { ...claude, state: 'working' } })).toBe('Claude working');
  });
  it('reports waiting, idle and closing sessions or an open chat', () => {
    expect(workspaceStatusLine(plan, { live: { ...claude, state: 'waiting' }, questions: 1 })).toBe('Waiting for you · 1 question');
    expect(workspaceStatusLine(plan, { questions: 2 })).toBe('Waiting for you · 2 questions');
    expect(workspaceStatusLine(plan, { live: { ...claude, state: 'waiting' } })).toBe('Waiting for you');
    expect(workspaceStatusLine(undefined, { live: { ...claude, state: 'idle' } })).toBe('Chat open');
    expect(workspaceStatusLine(undefined, { live: { ...claude, state: 'closing' } })).toBe('Session closing');
    expect(workspaceStatusLine(undefined, { chatOpen: true })).toBe('Chat open');
  });
  it('uses the chat question text only when exactly one question is waiting', () => {
    const question = 'Which database should the migration target?';
    expect(workspaceStatusLine(plan, { questions: 1, question })).toBe(`Waiting for you: ${question}`);
    expect(workspaceStatusLine(plan, { questions: 1 })).toBe('Waiting for you · 1 question');
    expect(workspaceStatusLine(plan, { questions: 2, question })).toBe('Waiting for you · 2 questions');
  });
});

describe('workspace card recency, repo count, and file review status', () => {
  it('formats recency from remembered visits first, then falls back to relative createdAt', () => {
    const now = new Date(2026, 11, 6, 10, 30).getTime();
    const visitedToday = { openedAt: new Date(2026, 11, 6, 10, 14).getTime() };
    expect(workspaceRecency(visitedToday, '2026-12-01T00:00:00.000Z', now)).toEqual({
      text: 'Last opened 10:14',
      iso: new Date(visitedToday.openedAt).toISOString(),
    });
    const visitedYesterday = { openedAt: new Date(2026, 11, 5, 18, 0).getTime() };
    expect(workspaceRecency(visitedYesterday, '2026-12-01T00:00:00.000Z', now)?.text).toBe('Last opened yesterday');

    expect(workspaceRecency(undefined, new Date(now - 20_000).toISOString(), now)?.text).toBe('just now');
    expect(workspaceRecency(undefined, new Date(now + 60_000).toISOString(), now)?.text).toBe('just now');
    expect(workspaceRecency(undefined, new Date(now - 15 * 60_000).toISOString(), now)?.text).toBe('15 min ago');
    expect(workspaceRecency(undefined, new Date(now - 4 * 3_600_000).toISOString(), now)?.text).toBe('4 h ago');
    expect(workspaceRecency(undefined, new Date(now - 24 * 3_600_000).toISOString(), now)?.text).toBe('yesterday');
    expect(workspaceRecency(undefined, new Date(now - 2 * 86_400_000).toISOString(), now)?.text).toBe('2 days ago');
    const oldDate = new Date(2026, 9, 7, 12, 0);
    expect(workspaceRecency(undefined, oldDate.toISOString(), now)?.text).toBe(
      oldDate.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }),
    );
    expect(workspaceRecency(undefined, '', now)).toBeNull();
    expect(workspaceRecency(undefined, 'not-a-date', now)).toBeNull();
  });

  it('formats repo counts and omits zero counts', () => {
    expect(workspaceRepoCountText(undefined)).toBeNull();
    expect(workspaceRepoCountText([])).toBeNull();
    expect(workspaceRepoCountText(['/dev/api'])).toBe('1 repo');
    expect(workspaceRepoCountText(['/dev/api', '/dev/sdk'])).toBe('2 repos');
  });

  it('derives file review status honestly across dirty, clean, loading, unknown, and error states', () => {
    expect(workspaceFilesStatus({ changedFiles: 1 }, { statusesComplete: false, statusesError: false }))
      .toEqual({ state: 'dirty', changedFiles: 1, text: '1 file to review' });
    expect(workspaceFilesStatus({ changedFiles: 6 }, { statusesComplete: true, statusesError: false }))
      .toEqual({ state: 'dirty', changedFiles: 6, text: '6 files to review' });
    expect(workspaceFilesStatus({ changedFiles: 0 }, { statusesComplete: false, statusesError: false }))
      .toEqual({ state: 'clean', changedFiles: 0, text: 'Nothing to commit' });
    expect(workspaceFilesStatus({ changedFiles: 0 }, { statusesComplete: true, statusesError: false }))
      .toEqual({ state: 'clean', changedFiles: 0, text: 'Nothing to commit' });
    // Missing entry in a completed snapshot must stay unknown, never invent clean.
    expect(workspaceFilesStatus(undefined, { statusesComplete: true, statusesError: false }))
      .toEqual({ state: 'unknown', changedFiles: undefined, text: undefined });
    expect(workspaceFilesStatus(undefined, { statusesComplete: false, statusesError: false }))
      .toEqual({ state: 'loading', changedFiles: undefined, text: 'Checking files…' });
    // Any status error (including a failed background refresh retaining cached zero) must never claim clean.
    expect(workspaceFilesStatus(undefined, { statusesComplete: false, statusesError: true }))
      .toEqual({ state: 'error', changedFiles: undefined, text: undefined });
    expect(workspaceFilesStatus({ changedFiles: 0 }, { statusesComplete: false, statusesError: true }))
      .toEqual({ state: 'error', changedFiles: undefined, text: undefined });
    expect(workspaceFilesStatus({ changedFiles: 3 }, { statusesComplete: false, statusesError: true }))
      .toEqual({ state: 'error', changedFiles: undefined, text: undefined });
  });

  it('chooses the right footer action label for waiting chat, active AI, unvisited, and visited idle cards', () => {
    const working = { state: 'working' as const, workspace: 'w', targets: ['claude'] };
    const idle = { state: 'idle' as const, workspace: 'w', targets: ['claude'] };
    expect(workspaceCardActionLabel({ chatWaits: true, visited: true })).toBe('Answer in the chat');
    expect(workspaceCardActionLabel({ live: working, visited: true })).toBe('Open');
    expect(workspaceCardActionLabel({ visited: false })).toBe('Open');
    expect(workspaceCardActionLabel({ live: idle, visited: true })).toBe('Continue');
    expect(workspaceCardActionLabel({ visited: true })).toBe('Continue');
  });

  it('lists only older unshown workspaces that have uncommitted files, never duplicating shown cards', () => {
    const all = Array.from({ length: 8 }, (_, index) => ({ branchName: `ws-${index}` }));
    const shown = all.slice(0, 6);
    const statuses = {
      'ws-0': { changedFiles: 5 },
      'ws-5': { changedFiles: 2 },
      'ws-6': { changedFiles: 0 },
      'ws-7': { changedFiles: 9 },
    };
    expect(olderWorkspacesWithChanges(all, shown, statuses)).toEqual([
      { workspace: { branchName: 'ws-7' }, changedFiles: 9 },
    ]);
  });

  it('lists the older unshown workspaces where questions wait, with how many, never a shown card', () => {
    const all = Array.from({ length: 8 }, (_, index) => ({ branchName: `ws-${index}` }));
    const counts: Record<string, number> = { 'ws-1': 2, 'ws-6': 0, 'ws-7': 3 };
    expect(olderWorkspacesWaiting(all, all.slice(0, 6), ({ branchName }) => counts[branchName] ?? 0)).toEqual([
      { workspace: { branchName: 'ws-7' }, questions: 3 },
    ]);
  });
});

describe('workspace card presentation (honest status and progress)', () => {
  const now = Date.parse('2026-12-06T10:30:00.000Z');
  const cleanFiles = workspaceFilesStatus({ changedFiles: 0 }, { statusesComplete: true, statusesError: false });
  const dirtyFiles = workspaceFilesStatus({ changedFiles: 6 }, { statusesComplete: true, statusesError: false });
  const loadingFiles = workspaceFilesStatus(undefined, { statusesComplete: false, statusesError: false });
  const unknownFiles = workspaceFilesStatus(undefined, { statusesComplete: true, statusesError: false });
  const errorFiles = workspaceFilesStatus(undefined, { statusesComplete: false, statusesError: true });
  const staleErrorFiles = workspaceFilesStatus({ changedFiles: 0 }, { statusesComplete: false, statusesError: true });

  const completedPlan = {
    checkpoints: [
      { key: 'c1', title: 'API', done: true, decisions: [], steps: [{ key: 's1', text: 'Add endpoint', done: true }, { key: 's2', text: 'Test endpoint', done: true }] },
      { key: 'c2', title: 'SDK', done: true, decisions: [], steps: [{ key: 's3', text: 'Add client', done: true }, { key: 's4', text: 'Test client', done: true }] },
    ],
    steps: [],
  };

  const inProgressPlan = {
    checkpoints: [
      { key: 'c1', title: 'Rules', done: true, decisions: [], steps: [{ key: 's1', text: 'Parse ISO date', done: true }, { key: 's2', text: 'Validate range', done: true }] },
      { key: 'c2', title: 'API', done: false, decisions: [], steps: [{ key: 's3', text: 'Enforce rule in API', done: false }] },
    ],
    steps: [],
  };

  it('shows green bar and All done only when the plan is done, clean, and has no waiting questions, dropping redundant steps', () => {
    const view = workspaceCardPresentation({
      plan: completedPlan,
      planPending: false,
      planError: false,
      questions: 0,
      filesStatus: cleanFiles,
      now,
    });
    expect(view.liveLine).toBeUndefined();
    expect(view.bar).toEqual({
      done: 2, total: 2, text: '2 of 2 checkpoints done', ariaLabel: 'Checkpoint progress', tone: 'success',
    });
    expect(view.secondaryStepText).toBeUndefined();
    expect(view.detail).toEqual({ word: null, text: 'All done', label: 'All done' });
  });

  it('shows blue bar and Plan done when all checkpoints are done but files wait for review, status is loading/missing/errored, or questions wait/are unknown', () => {
    for (const scenario of [
      { filesStatus: dirtyFiles, questions: 0, questionsKnown: true },
      { filesStatus: loadingFiles, questions: 0, questionsKnown: true },
      { filesStatus: unknownFiles, questions: 0, questionsKnown: true },
      { filesStatus: errorFiles, questions: 0, questionsKnown: true },
      { filesStatus: staleErrorFiles, questions: 0, questionsKnown: true },
      { filesStatus: cleanFiles, questions: 1, questionsKnown: true },
      { filesStatus: cleanFiles, questions: 0, questionsKnown: false },
    ]) {
      const view = workspaceCardPresentation({
        plan: completedPlan,
        planPending: false,
        planError: false,
        questions: scenario.questions,
        questionsKnown: scenario.questionsKnown,
        filesStatus: scenario.filesStatus,
        now,
      });
      expect(view.bar?.tone).toBe('primary');
      expect(view.detail).toEqual({ word: null, text: 'Plan done', label: 'Plan done' });
      expect(view.secondaryStepText).toBeUndefined();
    }
  });

  it('shows secondary steps done and Next up / Now while checkpoints remain incomplete', () => {
    const idleView = workspaceCardPresentation({
      plan: inProgressPlan,
      planPending: false,
      planError: false,
      questions: 0,
      filesStatus: dirtyFiles,
      now,
    });
    expect(idleView.bar?.tone).toBe('primary');
    expect(idleView.secondaryStepText).toBe('2 of 3 steps done');
    expect(idleView.detail).toEqual({ word: 'Next up', text: 'Enforce rule in API', label: 'Next up: Enforce rule in API' });

    const workingView = workspaceCardPresentation({
      plan: { ...inProgressPlan, now: { key: 's3', by: 'claude', at: new Date(now).toISOString() } },
      planPending: false,
      planError: false,
      questions: 0,
      live: { state: 'working', workspace: 'pantry', targets: ['claude'] },
      filesStatus: dirtyFiles,
      now,
    });
    expect(workingView.liveLine).toEqual({ text: 'Claude working', fullText: 'Claude working', tone: 'working' });
    expect(workingView.detail).toEqual({ word: 'Now', text: 'Enforce rule in API', label: 'Now: Enforce rule in API' });
  });

  it('distinguishes waiting questions from working AI and keeps open loose steps honest', () => {
    const waitingView = workspaceCardPresentation({
      plan: { ...completedPlan, steps: [{ key: 'loose', text: 'Publish release', done: false }] },
      planPending: false,
      planError: false,
      questions: 1,
      filesStatus: cleanFiles,
      now,
    });
    expect(waitingView.liveLine).toEqual({
      text: 'Waiting for you · 1 question',
      fullText: 'Waiting for you · 1 question',
      tone: 'waiting',
    });
    expect(waitingView.bar?.tone).toBe('primary');
    expect(waitingView.secondaryStepText).toBe('4 of 5 steps done');
    expect(waitingView.detail).toEqual({ word: 'Next up', text: 'Publish release', label: 'Next up: Publish release' });
  });

  it('handles No plan yet, plan load error, and pending plan states', () => {
    const emptyView = workspaceCardPresentation({
      plan: { checkpoints: [], steps: [] },
      planPending: false,
      planError: false,
      questions: 0,
      filesStatus: dirtyFiles,
      now,
    });
    expect(emptyView.emptyHeadline).toBe('No plan yet');
    expect(emptyView.bar).toBeUndefined();
    expect(emptyView.detail).toBeUndefined();

    const errorView = workspaceCardPresentation({
      plan: undefined,
      planPending: false,
      planError: true,
      questions: 0,
      filesStatus: cleanFiles,
      now,
    });
    expect(errorView.liveLine).toEqual({ text: 'Could not read the plan', fullText: 'Could not read the plan', tone: 'error' });
    expect(errorView.bar).toBeUndefined();

    const pendingView = workspaceCardPresentation({
      plan: undefined,
      planPending: true,
      planError: false,
      questions: 1,
      filesStatus: loadingFiles,
      now,
    });
    expect(pendingView.liveLine?.tone).toBe('waiting');
    expect(pendingView.bar).toBeUndefined();
  });
});
