/**
 * The roads as they came to be: which moments the time line passes, in order, and what was so at each. Pure, so the story is tested
 * without playing it. `useReplay` moves the line.
 */

import type { RoadGoal, RoadStep, RoadSurprise } from '../../../../../src/shared/roads.js';
import { bendEnd } from './roadShape.js';
import type { RoadScale } from './roadScale.js';

export interface Moment {
  /** Where the line has to be for this to have happened: past the whole bend, for a surprise. */
  x: number;
  at: number;
  goal: string;
  /** What happened: a step was finished, or something left the plan. */
  step?: RoadStep;
  surprise?: RoadSurprise;
}

export function roadMoments(goals: readonly RoadGoal[], surprises: readonly RoadSurprise[], scale: RoadScale): Moment[] {
  const out: Moment[] = [];
  for (const goal of goals) for (const step of goal.finished) out.push({ x: scale.x(Date.parse(step.at)), at: Date.parse(step.at), goal: goal.id, step });
  for (const surprise of surprises) {
    const at = Date.parse(surprise.at);
    out.push({ x: surprise.size === 'big' ? bendEnd(at, scale) : scale.x(at), at, goal: surprise.goal, surprise });
  }
  return out.sort((a, b) => a.x - b.x || a.at - b.at);
}

/** The big ones are looked at one by one: the line waits there and the panel shows them. */
export const bigAt = (moment: Moment) => (moment.surprise?.size === 'big' ? moment.surprise : undefined);

/** Places nearer than this are one place: a slider gives back what it was given with a little less precision. */
export const NEAR = 0.05;

/** How many moments the line at `x` has passed. */
export function passedAt(moments: readonly Moment[], x: number): number {
  let low = 0;
  let high = moments.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (moments[mid]!.x <= x + NEAR) low = mid + 1;
    else high = mid;
  }
  return low;
}
