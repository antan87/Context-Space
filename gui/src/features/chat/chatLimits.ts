import type { ConversationLimitWindow, ConversationLimits } from '../../../../src/agent/conversation-types.js';

/** A window counts as close to its limit from this share on, even before the agent warns. */
export const NEAR_LIMIT_PERCENT = 80;

/** "17:00" today, "Mon 09:00" within the week, "Dec 24" after that. */
export function formatReset(at: number, now = Date.now()): string {
  const when = new Date(at);
  const time = when.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  if (at > now && when.toDateString() === new Date(now).toDateString()) return time;
  if (at > now && at - now < 6 * 86_400_000) return `${when.toLocaleDateString(undefined, { weekday: 'short' })} ${time}`;
  return when.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** "Five-hour limit · 84% used · resets 17:00", leaving out what the agent did not say. */
export function describeWindow(window: ConversationLimitWindow, now = Date.now()): string {
  return [
    window.label,
    window.usedPercent === null ? null : `${window.usedPercent}% used`,
    // A reset already past is not the next one, so it is left out.
    window.resetsAt === null || window.resetsAt <= now ? null : `resets ${formatReset(window.resetsAt, now)}`,
  ].filter(Boolean).join(' · ');
}

/**
 * What to say beside the message box, only when it matters: the limit is reached, or a window is
 * close to it. Null otherwise.
 */
export function limitNotice(limits: ConversationLimits | null | undefined, agentName: string, now = Date.now())
  : { reached: boolean; text: string } | null {
  if (!limits) return null;
  if (limits.status === 'reached') {
    const window = limits.windows.find((each) => each.status === 'reached');
    const what = window ? `its ${window.label.toLowerCase()}` : 'its usage limit';
    // A reset already past is not the next one: say nothing rather than a time gone by.
    const reset = [limits.resetsAt, window?.resetsAt].find((each): each is number => each != null && each > now) ?? null;
    return { reached: true, text: `${agentName} reached ${what}.${reset === null ? ' It did not say when it resets.' : ` It resets ${formatReset(reset, now)}.`}` };
  }
  const near = limits.windows
    .filter((each) => each.status !== 'ok' || (each.usedPercent ?? 0) >= NEAR_LIMIT_PERCENT)
    .sort((a, b) => (b.usedPercent ?? 0) - (a.usedPercent ?? 0))[0];
  if (near) return { reached: false, text: describeWindow(near, now) };
  // The agent warned without saying which window.
  return limits.status === 'warning' ? { reached: false, text: `${agentName} is close to its usage limit.` } : null;
}

/** The limit lines for the details popup: each window, or that the agent never reports them. */
export function limitDetails(limits: ConversationLimits | null | undefined, reported: boolean, agentName: string, now = Date.now()): string[] {
  if (!reported) return [`${agentName} doesn't report its usage limits.`];
  // Nothing reported yet (or only "reached", which the line beside the message box already says).
  if (!limits?.windows.length) return [];
  return limits.windows.map((window) => describeWindow(window, now));
}
