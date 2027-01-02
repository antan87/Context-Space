/**
 * The words the plan's screens share: who did something, when, the answers an AI suggests with its question, and why
 * it asks. Pure, so it is tested on its own.
 */

/**
 * Whether the plan document already opens with the workspace's goal: PLAN.md's intro has words. The brief beside it
 * then does not say the goal again. Nothing known yet, no PLAN.md and a blank intro all mean it does not.
 */
export function planStatesGoal(plan: { intro?: string | null } | null | undefined): boolean {
  return Boolean(plan?.intro?.trim());
}

export { questionWhy, suggestedAnswers, whoName } from '../../../../src/shared/plan-words.js';
