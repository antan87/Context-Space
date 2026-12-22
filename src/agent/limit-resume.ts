/** Waits a little past the reset: the agent's clock and the account's are not exactly the same. */
export const RESUME_GRACE_MS = 60_000;
/** Later than this after the reset, the computer slept or the agent was busy: the person is asked instead. */
export const RESUME_MISSED_MS = 10 * 60_000;
/** Short steps, not one long timer: a timer set for hours fires late after sleep, and cannot pass 24 days. */
const STEP_MS = 30_000;

/** Sent as the person's message, so the chat shows exactly what the agent was told. */
export const CONTINUE_MESSAGE = 'The usage limit has reset. Continue where you stopped. Files may have changed while you waited, so check them first. If nothing was left unfinished, just say so.';

export type ResumeStep = { do: 'wait'; ms: number } | { do: 'go' } | { do: 'missed' };

export function resumeStep(resetsAt: number, now: number): ResumeStep {
  const go = resetsAt + RESUME_GRACE_MS;
  if (now < go) return { do: 'wait', ms: Math.min(STEP_MS, go - now) };
  return now > resetsAt + RESUME_MISSED_MS ? { do: 'missed' } : { do: 'go' };
}
