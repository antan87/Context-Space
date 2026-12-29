/** When a step of an agent, or of a helper it started, began and ended. */
import type { ConversationActivity } from './conversation-types.js';

type Clock = Pick<ConversationActivity, 'status' | 'startedAt' | 'endedAt' | 'lastSeconds'>;

/** A step's clock: it starts when the step does (time spent waiting for its turn or an answer is not counted) and stops with it. */
export function stepTimes(before: Clock | undefined, status: ConversationActivity['status'], now = Date.now()): { startedAt: number; endedAt?: number } {
  const begins = before?.status === 'pending' && status === 'in_progress';
  const startedAt = begins ? now : before?.startedAt ?? now;
  return status === 'completed' || status === 'failed' ? { startedAt, endedAt: before?.endedAt ?? now } : { startedAt };
}

/** Whoever ran this step is gone, so it will not go on. */
export function stopStep(step: Clock, now = Date.now()): void {
  if (step.status !== 'pending' && step.status !== 'in_progress') return;
  // A step that never got its turn ran for no time; replayed steps have no clock to stop.
  if (step.status === 'pending') delete step.startedAt;
  else if (step.startedAt !== undefined) step.endedAt = now;
  delete step.lastSeconds;
  step.status = 'stopped';
}
