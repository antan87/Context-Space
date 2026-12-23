import { describe, expect, it } from 'vitest';
import type { PlanFileView } from '../plan/planFile.js';
import { workspaceHappening } from '../overview/workspaceCards.js';
import { focusOf } from '../plan/focus.js';
import type { WhatsNewView } from '../plan/whatsNew.js';
import { parseKnowledge } from '../knowledge/knowledgeEntries.js';
import { entryKey } from '../knowledge/knowledgeIndex.js';
import { buildBoardAreas } from './areas/build.js';
import type { BoardView } from './boardData.js';
import { firstWaiting, newsButtonLabel, newsLines, nowLineParts, nowLineTarget } from './nowLine.js';

const iso = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const plan = (now?: PlanFileView['now'], waiting = false): PlanFileView => ({
  title: 'P', file: 'PLAN.md', source: 'file', intro: '', sections: [], changes: [],
  checkpoints: [
    { key: 'one', title: 'First checkpoint', done: false, steps: [{ key: 'a', text: '**F1**: first step', done: false }, { key: 'b', text: 'Second step', done: false }], decisions: waiting ? [{ key: 'q', question: 'Which one?', done: false, suggested: ['A', 'B'] }] : [] },
    { key: 'two', title: 'Second checkpoint', done: false, steps: [{ key: 'c', text: 'F2: the Code window', done: false }], decisions: [] },
  ],
  steps: [], decisions: [], waiting: waiting ? ['q'] : [], ...(now !== undefined ? { now } : {}),
});
const board: BoardView = { cards: [], positions: {}, links: [] } as BoardView;
const news = (over: Partial<WhatsNewView> = {}): WhatsNewView => ({
  reader: 'user', at: iso(0), from: iso(60), basis: 'last-look', empty: false, problems: [],
  plan: { items: [], more: 0 }, documents: { items: [], more: 0 }, knowledge: { items: [], more: 0 }, commits: [], ...over,
});
const partsFor = (p: PlanFileView, n?: WhatsNewView) => {
  const areas = buildBoardAreas({ plan: p, board, news: n });
  return { areas, parts: nowLineParts({ plan: p, focus: focusOf(p), areas, news: n }) };
};

describe('nowLineParts', () => {
  it('says Now with the step, its Area and who said it, when someone set it', () => {
    const { parts } = partsFor(plan({ key: 'c', by: 'claude', at: iso(5) }));
    expect(parts).toMatchObject({ word: 'Now', text: 'F2: the Code window', area: 'Second checkpoint', who: 'Claude · 5 min ago', waiting: 0, news: 0 });
  });

  it('says Next up for the plan order, with no one named, and the step without its markdown', () => {
    const { parts } = partsFor(plan(null));
    expect(parts).toMatchObject({ word: 'Next up', text: 'F1: first step', area: 'First checkpoint' });
    expect(parts.who).toBeUndefined();
  });

  it('says Next up for the first open step in the recent checkpoint, with no one named', () => {
    const recentPlan: PlanFileView = {
      ...plan(null),
      changes: [{ at: iso(4), by: 'claude', action: 'added', kind: 'step', key: 'c', text: 'F2: the Code window' }],
    };
    const { areas, parts } = partsFor(recentPlan);
    expect(parts).toMatchObject({ word: 'Next up', text: 'F2: the Code window', area: 'Second checkpoint' });
    expect(parts.who).toBeUndefined();
    expect(nowLineTarget(areas, focusOf(recentPlan))).toEqual({ areaId: 'checkpoint:two', nodeId: 'row:step:c' });
  });

  it('counts the questions that wait and the news, and shows neither at zero', () => {
    const { parts } = partsFor(plan(null, true), news({ plan: { items: [{ at: iso(3), by: 'claude', action: 'added', kind: 'step', key: 'b', text: 'Second step' }], more: 0 }, commits: [{ repo: 'r', more: 2, commits: [] }] }));
    expect(parts).toMatchObject({ waiting: 1, news: 3 });
    expect(partsFor(plan(null), news({ empty: true })).parts).toMatchObject({ waiting: 0, news: 0 });
  });

  it('agrees on noPlan across Board and Home', () => {
    const empty = { ...plan(null), checkpoints: [] };
    expect(workspaceHappening(empty)).toMatchObject({ label: 'No plan yet' });
    expect(partsFor(empty).parts).toMatchObject({ word: null, label: 'No plan yet' });
  });

  it('reports a failed plan read as unavailable on the Board', () => {
    const parts = nowLineParts({ planError: true, focus: null, areas: [] });
    expect(parts).toMatchObject({ word: null, label: 'Could not read the plan', canJump: false });
  });

  it('says All done only when the plan has no open checkpoints or steps', () => {
    const complete = {
      ...plan(null),
      checkpoints: plan(null).checkpoints.map(checkpoint => ({
        ...checkpoint,
        done: true,
        steps: checkpoint.steps.map(step => ({ ...step, done: true })),
      })),
    };
    expect(partsFor(complete).parts).toMatchObject({ label: 'All done', canJump: false });
    expect(partsFor({ ...complete, steps: [{ key: 'loose', text: 'Tidy up the loose ends', done: false }] }).parts)
      .toMatchObject({ label: 'Next up: Tidy up the loose ends' });

    const reopenedStep = { ...plan(null), checkpoints: plan(null).checkpoints.map(checkpoint => ({ ...checkpoint, done: true })) };
    expect(partsFor(reopenedStep).parts).toMatchObject({ label: 'Next up: F1: first step', canJump: false });
  });

  it('does not present a checkpoint without steps as the next step', () => {
    const emptyCheckpoint = { ...plan(null), checkpoints: [{ ...plan(null).checkpoints[0]!, steps: [] }] };
    expect(partsFor(emptyCheckpoint).parts).toMatchObject({ word: 'Next up', text: 'First checkpoint · no steps yet' });
  });

  it.each(['awaitingTick', 'emptyFirst'])('names what the focused checkpoint needs in %s', (state) => {
    const finished = { key: 'done', title: 'Done one', done: true, steps: [{ key: 'old', text: 'Old', done: true }], decisions: [] };
    const awaitingTick = { key: 'load', title: 'Load reports', done: false, steps: [{ key: 'read', text: 'Read rows', done: true }], decisions: [] };
    const empty = { key: 'import', title: 'Plan the import', done: false, steps: [], decisions: [] };
    const csv = { key: 'csv', text: 'Write the CSV', done: false };
    const exporting = {
      key: 'export', title: 'Export reports', done: false, decisions: [],
      steps: state === 'awaitingTick' ? [csv, { key: 'send', text: 'Send the file', done: false }] : [csv],
    };
    const reviewPlan = { ...plan(null), checkpoints: [...(state === 'awaitingTick' ? [awaitingTick] : [finished, empty]), exporting] };
    const { areas, parts } = partsFor(reviewPlan);
    const text = state === 'awaitingTick' ? 'finish Load reports · its steps are done' : 'Plan the import · no steps yet';
    const label = `Next up: ${text}`;
    expect.soft(parts).toMatchObject({ word: 'Next up', text, label });
    expect.soft(workspaceHappening(reviewPlan)).toMatchObject({ label });
    expect(nowLineTarget(areas, focusOf(reviewPlan))).toEqual({
      areaId: state === 'awaitingTick' ? 'checkpoint:load' : 'checkpoint:import',
      nodeId: null,
    });
  });

  it('formats the What\'s new accessible label with singular and plural counts', () => {
    expect(newsButtonLabel(1)).toBe("What's new: 1 change since you looked");
    expect(newsButtonLabel(1489)).toBe("What's new: 1489 changes since you looked");
  });
});

describe('where the parts go', () => {
  it('Now goes to the row of the step in the focus Area, and to the Area alone when it has no step', () => {
    const set = partsFor(plan({ key: 'c', by: 'claude', at: iso(1) }));
    expect(nowLineTarget(set.areas, focusOf(plan({ key: 'c', by: 'claude', at: iso(1) })))).toEqual({ areaId: 'checkpoint:two', nodeId: 'row:step:c' });
    const empty = { ...plan(null), checkpoints: [{ key: 'one', title: 'First', done: false, steps: [], decisions: [] }] };
    expect(nowLineTarget(buildBoardAreas({ plan: empty, board }), focusOf(empty))).toEqual({ areaId: 'checkpoint:one', nodeId: null });
  });

  it('the question goes to the first waiting decision as the Board index jumps to it', () => {
    const { areas } = partsFor(plan(null, true));
    expect(firstWaiting(areas)).toMatchObject({ category: 'waiting', areaId: 'checkpoint:one', title: 'Which one?' });
    expect(firstWaiting(partsFor(plan(null)).areas)).toBeNull();
  });

  it('news lines are the newest first, jump to the step or checkpoint they are about, and only show text where there is nothing to go to', () => {
    const view = news({
      plan: { items: [
        { at: iso(30), by: 'claude', action: 'added', kind: 'step', key: 'a', text: 'F1: first step' },
        { at: iso(10), by: 'claude', action: 'ticked', kind: 'checkpoint', key: 'two', text: 'Second checkpoint' },
        { at: iso(20), by: 'claude', action: 'removed', kind: 'step', key: 'gone', text: 'A removed step' },
      ], more: 0 },
      knowledge: { items: [{ id: 'k', title: 'A lesson', date: null, type: 'decision' }], more: 0 },
    });
    const areas = buildBoardAreas({ plan: plan(null), board, news: view });
    const lines = newsLines(view, areas);
    expect(lines.map((line) => line.text.split(' · ')[0])).toEqual(['claude ticked “Second checkpoint”'.replace('claude', 'Claude'), 'Claude removed “A removed step”', 'Claude added “F1: first step”', 'decision “A lesson”']);
    expect(lines[0]!.jump).toEqual({ areaId: 'checkpoint:two', nodeId: null });
    expect(lines[1]!.jump).toBeUndefined();
    expect(lines[2]!.jump).toEqual({ areaId: 'checkpoint:one', nodeId: 'row:step:a' });
    expect(lines[3]!.jump).toBeUndefined();
  });

  it('knowledge lines open Knowledge on the entry they name, and at the top when they cannot name one', () => {
    const view = news({ knowledge: { items: [{ id: '2026-11-13-a-lesson', title: 'A lesson', date: '2026-11-13', type: 'decision' }, { id: 'x', title: 'Gone', date: null, type: 'gotcha' }], more: 2 } });
    const entries = parseKnowledge('## Decisions\n\n### 2026-11-13 — a-lesson\n**Decision:** Yes.\n').entries;
    const lines = newsLines(view, buildBoardAreas({ plan: plan(null), board, news: view }), undefined, entries);
    const knowledge = lines.filter((line) => line.knowledge);
    expect(knowledge.map((line) => line.knowledge!.entry)).toEqual([entryKey(entries[0]!), null, null]);
    expect(knowledge.every((line) => line.jump === undefined)).toBe(true);
    // Before the file is read the lines still open Knowledge, at the top
    expect(newsLines(view, buildBoardAreas({ plan: plan(null), board, news: view })).filter((line) => line.knowledge).map((line) => line.knowledge!.entry)).toEqual([null, null, null]);
  });

  it('shows eight and says how many more there are', () => {
    const items = Array.from({ length: 12 }, (_, i) => ({ at: iso(i), by: 'claude', action: 'added' as const, kind: 'step' as const, key: 'b', text: `Step ${i}` }));
    const lines = newsLines(news({ plan: { items, more: 0 } }), buildBoardAreas({ plan: plan(null), board }));
    expect(lines).toHaveLength(9);
    expect(lines.at(-1)).toEqual({ text: 'and 4 more' });
  });

  it('names an AI with no tool name "AI", and other tools by their name', () => {
    expect(partsFor(plan({ key: 'c', by: 'ai', at: iso(0) })).parts.who).toBe('AI · just now');
    expect(partsFor(plan({ key: 'c', by: 'codex', at: iso(0) })).parts.who).toBe('Codex · just now');
    expect(partsFor(plan({ key: 'c', by: 'user', at: iso(0) })).parts.who).toBe('You · just now');
  });

  it('turns incoming commits into Review-opening lines without adding a spurious more row', () => {
    const view = news({
      incoming: [{
        repo: 'billing',
        host: { kind: 'azure', name: 'Azure DevOps' },
        groups: [{ author: 'Maria', count: 3, newestSha: 'f1e2d3c', newestAt: iso(2), subject: 'Stream CSV' }],
      }],
    });
    const areas = buildBoardAreas({ plan: plan(null), board, news: view });
    expect(nowLineParts({ focus: null, areas, news: view }).news).toBe(3);
    expect(newsLines(view, areas)).toEqual([{
      text: 'billing: 3 new commits from Maria on Azure DevOps',
      reviewCommit: { repo: 'billing', sha: 'f1e2d3c' },
    }]);
  });

  it('counts commitNote entries and opens Review on the commit with its Notes in view', () => {
    const view = news({
      notes: {
        items: [{
          id: 'note-1',
          repo: 'NexusFlow',
          sha: '3bc923fabcdef0123456789',
          shortSha: '3bc923f',
          title: 'Merge conflict in boardRows.ts — kept both',
          body: 'Merge conflict in boardRows.ts — kept both',
          by: 'ai',
          at: iso(1),
        }],
        more: 0,
      },
    });
    const areas = buildBoardAreas({ plan: plan(null), board, news: view });
    expect(nowLineParts({ focus: null, areas, news: view }).news).toBe(1);
    expect(newsLines(view, areas)).toEqual([{
      text: 'AI note on 3bc923f (NexusFlow): Merge conflict in boardRows.ts — kept both · 1 min ago',
      reviewCommit: { repo: 'NexusFlow', sha: '3bc923fabcdef0123456789' },
      notesInView: true,
    }]);
  });
});
