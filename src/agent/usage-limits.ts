import type { ConversationLimits, ConversationLimitWindow } from './conversation-types.js';

/** A window counts as close to its limit from this share on, even before the agent warns. */
export const NEAR_LIMIT_PERCENT = 80;
/** In a blocked report, a window this full that resets when the block ends is what blocks, even if not marked so. */
const FULL_PERCENT = 95;

/** What a person or an agent should know about a limit now: which window, and when it lets them go on. */
export interface LimitAttention {
  reached: boolean;
  /** Null when the agent warned without saying which window. */
  window: ConversationLimitWindow | null;
  resetsAt: number | null;
}

/** The window ran out and started over since the agent reported it, so its share is no longer true. */
export function hasReset(window: ConversationLimitWindow, now = Date.now()): boolean {
  return window.resetsAt !== null && window.resetsAt <= now;
}

/** "5-hour", "weekly", "weekly Opus": a window's name inside a line. */
export function shortLimitName(label: string): string {
  const name = label.replace(/ limit$/i, '');
  return name.replace(/^(five|5)[- ]?h(ours?)?\b/i, '5-hour').replace(/^Weekly/, 'weekly');
}

/** A limit for one model: another model may still work when it is reached. */
export function isModelLimit(window: ConversationLimitWindow): boolean {
  return /^(weekly|five-hour) (?!limit$)\S/i.test(window.label);
}

/**
 * The limit worth interrupting for, or null while there is room. When several windows are reached, the one that resets
 * last decides when work can go on, but a limit for one model never outranks one that stops every model.
 */
export function limitAttention(limits: ConversationLimits | null | undefined, now = Date.now()): LimitAttention | null {
  if (!limits) return null;
  const current = limits.windows.filter((window) => !hasReset(window, now));
  if (limits.status === 'reached') {
    const overall = limits.resetsAt !== null && limits.resetsAt > now ? limits.resetsAt : null;
    const reached = current.filter((window) => window.status === 'reached'
      || (overall !== null && window.resetsAt === overall && !isModelLimit(window) && (window.usedPercent ?? 100) >= FULL_PERCENT));
    const everyModel = reached.filter((window) => !isModelLimit(window));
    const blocking = everyModel.length ? everyModel : reached;
    // One blocking window with no reset time: no other window's reset can be promised as the way out.
    const unknown = blocking.find((window) => window.resetsAt === null);
    if (unknown) return { reached: true, window: unknown, resetsAt: null };
    const window = blocking.sort((a, b) => b.resetsAt! - a.resetsAt!)[0] ?? null;
    if (window) {
      // The agent's own reset for the whole report is later: something it did not mark reached still holds work back.
      // Not when that reset belongs to a reached limit for one model while one for every model is reached.
      const later = overall !== null && overall > window.resetsAt!
        && !(everyModel.length && reached.some((each) => each.resetsAt === overall && isModelLimit(each)));
      if (!later) return { reached: true, window, resetsAt: window.resetsAt };
      const named = current.find((each) => each.resetsAt === overall && !isModelLimit(each)) ?? null;
      return { reached: true, window: named, resetsAt: overall };
    }
    // Every time the agent gave has passed: it may work again, and its next reply says so.
    const allPassed = overall === null && !window
      && (limits.resetsAt !== null || limits.windows.some((each) => each.status === 'reached' && hasReset(each, now)));
    if (!allPassed) return { reached: true, window, resetsAt: overall };
  }
  const near = current
    .filter((window) => window.status !== 'ok' || (window.usedPercent ?? 0) >= NEAR_LIMIT_PERCENT)
    .sort((a, b) => (b.usedPercent ?? 0) - (a.usedPercent ?? 0))[0];
  if (near) return { reached: false, window: near, resetsAt: near.resetsAt };
  // The agent warned without saying which window. Its own reset time says when the warning is over; without one, the
  // warning lasts while any window it reported is still running.
  if (limits.status !== 'warning') return null;
  const over = limits.resetsAt !== null ? limits.resetsAt <= now : limits.windows.length > 0 && !current.length;
  return over ? null : { reached: false, window: null, resetsAt: limits.resetsAt };
}

/** An agent that never says when its limit resets is worth trying again after this long. */
export const TRY_AGAIN_MS = 5 * 3_600_000;

/** Whether a reached limit keeps an agent from being given more work now. */
export function blocksWork(limits: ConversationLimits | null | undefined, now = Date.now()): boolean {
  const attention = limitAttention(limits, now);
  if (!attention?.reached) return false;
  return attention.resetsAt !== null || limits?.reportedAt === undefined || now - limits.reportedAt < TRY_AGAIN_MS;
}

/**
 * When a message to these agents can be answered again, or null when nothing is known to keep them from it now. A limit
 * for one model does not count: another model may still work.
 */
export function answersAgainAt<T extends { agent: string; limits?: ConversationLimits | null }>(
  participants: readonly T[], targets: readonly { agent: string }[], now = Date.now(),
): number | null {
  const resets = targets.flatMap(({ agent }) => {
    const attention = limitAttention(newestLimits(participants, agent), now);
    return attention?.reached && attention.resetsAt !== null && !(attention.window && isModelLimit(attention.window)) ? [attention.resetsAt] : [];
  });
  return resets.length ? Math.max(...resets) : null;
}

/** The newest report among agents of one kind: they share one account, so an older report is out of date. */
export function newestLimits<T extends { agent: string; limits?: ConversationLimits | null }>(
  participants: Iterable<T>,
  agent: string,
): ConversationLimits | null {
  let newest: ConversationLimits | null = null;
  for (const participant of participants) {
    if (participant.agent !== agent || !participant.limits) continue;
    if (!newest || (participant.limits.reportedAt ?? 0) > (newest.reportedAt ?? 0)) newest = participant.limits;
  }
  return newest;
}
