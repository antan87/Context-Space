/**
 * @module http/phone-plans
 * Saves what a person answered on a phone in the plan, the same way as the window here.
 */

import { answerChange } from '../core/plan/roads-app.js';
import type { Decision } from '../mobile/waits.js';
import type { ReplyOutcome } from '../shared/phone-turns.js';
import { changePlanForApp, planErrorAnswer } from './plan-file-routes.js';

export async function decideInPlan(cwd: string, decision: Decision): Promise<ReplyOutcome> {
  try {
    if (decision.kind === 'change') {
      const { kind: _, ...answer } = decision;
      await answerChange(cwd, answer);
    } else {
      const { kind: _, ...answer } = decision;
      await changePlanForApp(cwd, { type: 'answer', ...answer });
    }
    return 'accepted';
  } catch (error) {
    const { status } = planErrorAnswer(error);
    return status === 409 || status === 404 ? 'stale' : status === 400 ? 'invalid' : 'unavailable';
  }
}
