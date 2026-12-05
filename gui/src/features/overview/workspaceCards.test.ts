import { describe, expect, it } from 'vitest';
import type { PlanFileStep } from '../plan/planFile.js';
import type { WorkspacePlaces } from '../workspace-shell/workspacePlaces.js';
import { lastOpenedText, overviewGreeting, overviewWorkspaces, workspaceChips, workspaceHappening, workspacePlanProgress, workspaceStatusLine } from './workspaceCards.js';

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

  it('counts completed and total steps, including loose steps, and handles a plan with none', () => {
    expect(workspacePlanProgress({ checkpoints: [{ steps: steps.slice(0, 2) }], steps: steps.slice(2) }))
      .toEqual({ done: 1, total: 3, text: '1 of 3 steps done' });
    expect(workspacePlanProgress({ checkpoints: [], steps: steps.slice(0, 1) }))
      .toEqual({ done: 1, total: 1, text: '1 of 1 step done' });
    expect(workspacePlanProgress({ checkpoints: [], steps: [] }))
      .toEqual({ done: 0, total: 0, text: 'No plan yet' });
    expect(workspacePlanProgress({ checkpoints: [{ steps: [] }, { steps: [] }, { steps: [] }], steps: [] }))
      .toEqual({ done: 0, total: 0, text: '3 checkpoints, no steps yet' });
    expect(workspacePlanProgress({ checkpoints: [{ steps: [] }], steps: [] }).text).toBe('1 checkpoint, no steps yet');
  });

  it('shows the marked open step, falls back to the first open step, and handles completed plans', () => {
    expect(workspaceHappening(steps, 'current')).toEqual({ label: 'Now', step: 'Review the report' });
    expect(workspaceHappening(steps, 'done')).toEqual({ label: 'Next up', step: 'Export results' });
    expect(workspaceHappening(steps, 'missing')).toEqual({ label: 'Next up', step: 'Export results' });
    expect(workspaceHappening(steps)).toEqual({ label: 'Next up', step: 'Export results' });
    expect(workspaceHappening(steps.slice(0, 1), 'done')).toBeUndefined();
  });

  it('uses blue question and green completion chips only when each applies', () => {
    expect(workspaceChips(1, [{ done: true }, { done: true }], 0)).toEqual([
      { tone: 'info', text: '1 question for you' }, { tone: 'success', text: 'All 2 checkpoints done' },
    ]);
    expect(workspaceChips(3, [{ done: true }, { done: false }], 0)).toEqual([{ tone: 'info', text: '3 questions for you' }]);
    expect(workspaceChips(0, [{ done: true }], 0)).toEqual([{ tone: 'success', text: '1 checkpoint done' }]);
    expect(workspaceChips(0, [], 0)).toEqual([]);
  });

  it('never says every checkpoint is done beside a step that is still open', () => {
    // new-canvas-interaction, 4 Dec: all 7 checkpoints ticked, 84 of 327 steps still open.
    const seven = Array.from({ length: 7 }, () => ({ done: true }));
    expect(workspaceChips(0, seven, 84)).toEqual([]);
    expect(workspaceChips(1, seven, 84)).toEqual([{ tone: 'info', text: '1 question for you' }]);
    expect(workspaceChips(0, seven, 0)).toEqual([{ tone: 'success', text: 'All 7 checkpoints done' }]);
  });
});

describe('workspace status line', () => {
  const plan = { checkpoints: [], steps: steps.slice(0, 2) };
  const complete = { checkpoints: [], steps: [...steps, { key: 'finished', text: 'Send the report', done: true }].map(item => ({ ...item, done: true })) };
  const claude = { workspace: 'alpha', targets: ['claude'] };
  it('shows progress, including finished and empty plans', () => {
    expect(workspaceStatusLine(plan)).toBe('1 of 2 steps done');
    expect(workspaceStatusLine(complete)).toBe('4 of 4 steps done');
    expect(workspaceStatusLine({ checkpoints: [], steps: [] })).toBe('No plan yet');
    expect(workspaceStatusLine({ checkpoints: [{ steps: [] }], steps: [] })).toBe('1 checkpoint, no steps yet');
    expect(workspaceStatusLine(undefined, { error: true })).toBe('Could not read the plan');
  });
  it('names the working AI and its progress', () => {
    expect(workspaceStatusLine(plan, { live: { ...claude, state: 'working' } })).toBe('Claude working · 1 of 2 steps');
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
