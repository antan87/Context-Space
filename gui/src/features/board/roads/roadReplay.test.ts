import { describe, expect, it } from 'vitest';
import type { RoadGoal, RoadSurprise } from '../../../../../src/shared/roads.js';
import { bigAt, passedAt, roadMoments } from './roadReplay.js';
import { roadScale } from './roadScale.js';
import { storyLines } from './roadWords.js';

const NOW = new Date(2026, 11, 24, 12).getTime();
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();
const goal = (id: string, finished: number[]): RoadGoal => ({ id, title: id, done: false, finishedBefore: 0, next: [], loose: 0, finished: finished.map((h) => ({ id: `${id}${h}`, title: `Step ${h} hours ago`, at: ago(h), by: 'claude', origin: 'plan' })) });
const surprise = (id: string, hours: number, over: Partial<RoadSurprise> = {}): RoadSurprise => ({ id, kind: 'dropped', size: 'big', goal: 'a', at: ago(hours), by: 'claude', items: [], back: null, ...over });
const scale = roadScale({ from: NOW - 100 * 3_600_000, to: NOW, events: [], left: 100, right: 900 });

describe('the story of the roads', () => {
  it('goes from left to right over all goals, and tells a surprise when its whole bend is passed', () => {
    const moments = roadMoments([goal('a', [90, 20]), goal('b', [60])], [surprise('s', 50), surprise('t', 40, { size: 'small' })], scale);
    expect(moments.map((m) => m.step?.title ?? m.surprise?.id)).toEqual(['Step 90 hours ago', 'Step 60 hours ago', 's', 't', 'Step 20 hours ago']);
    const bend = moments.find(bigAt)!;
    expect(bend.x).toBe(scale.x(Date.parse(ago(50))) + 30);
    expect(passedAt(moments, bend.x - 1)).toBe(2);
    expect(passedAt(moments, bend.x)).toBe(3);
  });

  it('tells everything before the line comes to now, also what happened this minute and what happened first', () => {
    const moments = roadMoments([goal('a', [0, 100])], [surprise('new', 0), surprise('old', 100)], scale);
    expect(passedAt(moments, scale.right)).toBe(4);
    expect(passedAt(moments, scale.left - 1)).toBe(0);
    for (const m of moments) expect(m.x).toBeLessThanOrEqual(scale.right);
  });

  it('says what was so by then, and what happened last', () => {
    const moments = roadMoments([goal('a', [90, 20])], [surprise('s', 50, { items: [{ id: 'x', title: 'Lost' }] })], scale);
    expect(storyLines(moments, 0)[0]).toBe('The plan as you knew it');
    expect(storyLines(roadMoments([], [surprise('s', 50, { kind: 'added', size: 'small' })], scale), 1)[0]).toBe('Nothing finished yet, no surprises');
    expect(storyLines(moments, 1)).toEqual(['1 step finished, no surprises', 'Finished: Step 90 hours ago']);
    expect(storyLines(moments, 2)).toEqual(['1 step finished, 1 surprise', 'Claude dropped a step from your plan: Lost']);
    expect(storyLines(moments, 3)).toEqual(['2 steps finished, 1 surprise', 'Finished: Step 20 hours ago']);
  });
});
