import { describe, expect, it } from 'vitest';
import { finishedAreaOf, type FinishedBoardItem } from './boardHistory.js';

describe('finished Board history navigation', () => {
  const areas = [
    { id: 'plan:own', planItems: { steps: [{ key: 'open', text: 'Write docs', done: false }], decisions: [] } },
    {
      id: 'checkpoint:export',
      checkpointKey: 'export',
      planItems: { steps: [{ key: 'ship', text: 'Ship CSV', done: true }], decisions: [] },
    },
  ];
  const entry = (kind: FinishedBoardItem['kind'], key: string): FinishedBoardItem => ({
    kind, key, text: 'Former wording', by: 'claude', at: '2026-11-30T12:00:00Z',
  });

  it('finds the current Area by the stable step or checkpoint key even after a rename', () => {
    expect(finishedAreaOf(areas, entry('step', 'ship'))).toBe('checkpoint:export');
    expect(finishedAreaOf(areas, entry('checkpoint', 'export'))).toBe('checkpoint:export');
  });

  it('leaves old entries without a jump when their item is gone or matches a different kind', () => {
    expect(finishedAreaOf(areas, entry('step', 'removed'))).toBeUndefined();
    expect(finishedAreaOf(areas, entry('decision', 'ship'))).toBeUndefined();
  });
});
