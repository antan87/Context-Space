import type { RoadGoal } from '../../../../../src/shared/roads.js';

/** Where a road's goal is on the Board: what it opens, and where the keyboard comes back to. Steps that belong to no goal have an area too. */
export const goalArea = (goal: string) => (goal ? `checkpoint:${goal}` : 'plan:own');

/** Whether there is something to open: a goal that is gone has nothing left, nor have the steps outside the goals once all were removed. */
export const opens = (goal: RoadGoal) => !goal.gone && (!goal.outside || goal.next.length + goal.finished.length + goal.finishedBefore > 0);
