import { describe, expect, it } from 'vitest';
import type { RoadGoal, RoadStep, RoadSurprise } from '../../../../../src/shared/roads.js';
import { roadScale } from './roadScale.js';
import { BEND, bendPath, labelPlaces, roadShape, dotAreas } from './roadShape.js';

const at = (day: number, hour = 12, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();
const iso = (...args: Parameters<typeof at>) => new Date(at(...args)).toISOString();

describe('the time scale', () => {
  const week = (events: number[]) => roadScale({ from: at(17, 0), to: at(24, 10), events, left: 100, right: 800 });

  it('runs from the plan they knew to now, always forward, and back again', () => {
    const scale = week([at(18, 9), at(18, 10), at(23, 22)]);
    expect(scale.x(at(17, 0))).toBe(100);
    expect(scale.x(at(24, 10))).toBe(800);
    expect(scale.x(at(1))).toBe(100);
    let last = -1;
    for (let hour = 0; hour < 24 * 7; hour += 5) {
      const time = at(17, hour);
      const x = scale.x(time);
      expect(x).toBeGreaterThan(last);
      expect(scale.at(x)).toBeCloseTo(time, -2);
      last = x;
    }
  });

  it('gives a busy day more room than a quiet one, and a quiet one still some', () => {
    const scale = week(Array.from({ length: 16 }, (_, i) => at(19, 6 + i)));
    const day = (n: number) => scale.x(at(n + 1, 0)) - scale.x(at(n, 0));
    expect(day(19)).toBeGreaterThan(day(21) * 3);
    expect(day(21)).toBeGreaterThan(20);
  });

  it('labels days for a week, hours for an afternoon and weeks for a season, and never one on another', () => {
    const labels = (from: number, to: number) => roadScale({ from, to, events: [], left: 0, right: 700 }).ticks;
    expect(labels(at(24, 9), at(24, 15)).map((t) => new Date(t.at).getHours())).toEqual([10, 11, 12, 13, 14]);
    expect(labels(at(17, 9), at(24, 9)).every((t) => new Date(t.at).getHours() === 0)).toBe(true);
    for (const ticks of [labels(at(17, 9), at(24, 9)), labels(at(1) - 80 * 86_400_000, at(24))]) {
      expect(ticks.length).toBeGreaterThan(2);
      for (let i = 1; i < ticks.length; i += 1) expect(ticks[i]!.x - ticks[i - 1]!.x).toBeGreaterThanOrEqual(58);
    }
  });

  it('says the day at midnight when the hours go over it', () => {
    const { ticks } = roadScale({ from: at(22, 9), to: at(24, 15), events: [at(22, 10), at(22, 11), at(24, 9)], left: 0, right: 500 });
    const midnights = ticks.filter((t) => new Date(t.at).getHours() === 0);
    expect(midnights).toHaveLength(2);
    expect(midnights.every((t) => /23|24/.test(t.label) && !t.label.includes(':'))).toBe(true);
  });

  it('does not break when no time has passed', () => {
    const scale = roadScale({ from: at(24), to: at(24), events: [at(24)], left: 0, right: 100 });
    expect(scale.x(at(24))).toBe(0);
    expect(Number.isFinite(scale.at(50))).toBe(true);
  });
});

const goal = (over: Partial<RoadGoal> = {}): RoadGoal => ({ id: 'g', title: 'Goal', done: false, finished: [], finishedBefore: 1, next: [], loose: 0, ...over });
const step = (id: string, when: string, over: Partial<RoadStep> = {}): RoadStep => ({ id, title: id, at: when, by: 'claude', origin: 'plan', ...over });
const surprise = (id: string, when: string, size: 'big' | 'small' = 'big'): RoadSurprise => ({ id, kind: size === 'big' ? 'dropped' : 'added', size, goal: 'g', at: when, by: 'claude', items: [], back: null });

describe('a road', () => {
  const scale = roadScale({ from: at(17, 0), to: at(24, 10), events: [], left: 100, right: 800 });
  const shape = (over: Partial<RoadGoal>, surprises: RoadSurprise[] = [], merged: string[] = []) => roadShape({ goal: goal(over), surprises, scale, merged: new Set(merged) });

  it('is one straight line to now when all went as they knew it', () => {
    expect(shape({ finished: [step('a', iso(18))] })).toMatchObject({ straights: [[100, 800]], bends: [], ended: false });
  });

  it('has nothing solid before anything is finished, and stops where the goal is reached', () => {
    expect(shape({ finishedBefore: 0 })).toMatchObject({ start: null, straights: [] });
    const done = shape({ done: true, finished: [step('a', iso(18))] });
    expect(done.ended).toBe(true);
    expect(done.end).toBeLessThan(400);
  });

  it('leaves a gap for each bend, inside the time shown even for one just now', () => {
    const { bends, straights } = shape({}, [surprise('1', iso(19)), surprise('2', iso(24, 9, 59))]);
    expect(bends).toHaveLength(2);
    expect(bends[1]!.x + BEND.half).toBeLessThan(800);
    expect(straights).toHaveLength(3);
    expect(straights[0]![1]).toBe(bends[0]!.x - BEND.half);
  });

  it('makes one bend of surprises that would lie over each other, however many', () => {
    const many = Array.from({ length: 200 }, (_, i) => surprise(String(i), iso(17 + (i % 7), i % 24)));
    const { bends } = shape({}, many);
    expect(bends.flatMap((b) => b.ids)).toHaveLength(200);
    for (let i = 1; i < bends.length; i += 1) expect(bends[i]!.x - bends[i - 1]!.x).toBeGreaterThanOrEqual(2 * BEND.half);
  });

  it('puts small marks beside a bend and never on it', () => {
    const { bends, bumps, dots } = shape({ finished: [step('a', iso(19, 12, 5)), step('b', iso(19, 11, 55))] }, [surprise('1', iso(19)), surprise('2', iso(19, 12, 10), 'small')]);
    for (const mark of [...bumps, ...dots]) expect(Math.abs(mark.x - bends[0]!.x)).toBeGreaterThanOrEqual(BEND.half);
  });

  it('counts finished steps that stand on each other, by where they came from', () => {
    const { dots } = shape({ finished: [step('a', iso(19)), step('b', iso(19, 12, 1)), step('c', iso(19, 12, 2), { origin: 'asked' }), step('d', iso(22))] });
    expect(dots.map((d) => [d.kind, d.n])).toEqual([['plan', 2], ['asked', 1], ['plan', 1]]);
  });

  it('lets every mark be pressed, with neighbours sharing the room between them', () => {
    const dot = (x: number, id: string, kind: 'plan' | 'asked' | 'added' = 'plan') => ({ x, n: 1, kind, ids: [id] });
    expect(dotAreas([dot(100, 'a'), dot(116, 'b'), dot(120, 'c', 'added'), dot(118, 'd', 'asked'), dot(200, 'e')])).toEqual([
      { left: 88, width: 20, high: false, ids: ['a'] },
      { left: 108, width: 20, high: false, ids: ['b', 'c'] },
      { left: 188, width: 24, high: false, ids: ['e'] },
      { left: 106, width: 24, high: true, ids: ['d'] },
    ]);
  });

  it('has ground only under what is merged, and says what nobody tried even when it is', () => {
    const finished = [step('a', iso(18)), step('b', iso(20)), step('c', iso(22), { notTried: 'Real files' })];
    expect(shape({ finished }, [], ['b', 'c']).ground.map((g) => g.kind)).toEqual(['merged', 'untried']);
  });

  it('draws a bend from the plan and back to it', () => {
    expect(bendPath(100)).toMatch(/^M70 0C.* 130 0$/);
    expect(bendPath(100, true)).toMatch(/^M91 0C.* 109 0$/);
  });
});

describe('the words at the bends', () => {
  const bend = (x: number) => ({ x, ids: [], surprises: [] });
  it('stand from the bend on, or back from it when now is near, and never over each other', () => {
    for (const xs of [[200], [760], [200, 760], [600, 680, 760], [140, 220, 300, 700]]) {
      const places = labelPlaces(xs.map(bend), 100, 800);
      places.forEach((place, i) => {
        expect(place.width, String(xs)).toBeGreaterThan(40);
        expect(place.left).toBeGreaterThanOrEqual(95);
        expect(place.left + place.width).toBeLessThanOrEqual(801);
        const next = places[i + 1];
        if (next) expect(place.left + place.width, String(xs)).toBeLessThanOrEqual(next.left + 1);
      });
    }
  });
});
