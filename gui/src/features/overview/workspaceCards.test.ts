import { describe, expect, it } from 'vitest';
import type { PlanFileStep } from '../plan/planFile.js';
import type { WorkspacePlaces } from '../workspace-shell/workspacePlaces.js';
import { workspacePlanProgress } from '../plan/planLabels.js';
import { lastOpenedText, overviewGreeting, overviewWorkspaces, workspaceChips, workspaceHappening, workspaceStatusLine } from './workspaceCards.js';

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
