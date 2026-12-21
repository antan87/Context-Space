import type { ConversationLimitWindow, ConversationLimits, RoomParticipantSnapshot } from '../../../../src/agent/conversation-types.js';

/** A window counts as close to its limit from this share on, even before the agent warns. */
export const NEAR_LIMIT_PERCENT = 80;
export const MEMORY_WARNING_PERCENT = 75;
export const MEMORY_DANGER_PERCENT = 90;

/** Clamped integer share of context memory used (0..100), or null when unknown. */
export function memoryShare(used: number | null | undefined, size: number | null | undefined): number | null {
  if (used === null || used === undefined || !size || !Number.isFinite(used) || !Number.isFinite(size) || size <= 0) {
    return null;
  }
  return Math.min(100, Math.max(0, Math.round((used / size) * 100)));
}

export function memoryTone(share: number | null): 'normal' | 'warning' | 'danger' {
  if (share === null) return 'normal';
  if (share >= MEMORY_DANGER_PERCENT) return 'danger';
  if (share >= MEMORY_WARNING_PERCENT) return 'warning';
  return 'normal';
}

/**
 * Computes the single quiet Memory & Limits summary line above the composer and the
 * highest warning (only shown when any active agent is near memory or usage limits).
 *
 * Warning priority (independent of participant order):
 * 4: reached account limit
 * 3: memory danger (>= 90%)
 * 2: near account limit
 * 1: memory warning (>= 75%)
 */
export function roomMemorySummary(
  participants: readonly RoomParticipantSnapshot[],
  focusedId: string | null,
  now = Date.now(),
): { label: string; highestWarning: { reached: boolean; text: string } | null } {
  if (participants.length === 0) {
    return { label: 'Memory · Unknown', highestWarning: null };
  }

  let bestPriority = 0;
  let highestWarning: { reached: boolean; text: string } | null = null;
  let maxMemParticipant: { alias: string; share: number } | null = null;

  const consider = (priority: number, warning: { reached: boolean; text: string }) => {
    if (priority > bestPriority) {
      bestPriority = priority;
      highestWarning = warning;
    }
  };

  const liveParticipants = participants.filter((p) => p.status !== 'ended');
  for (const participant of liveParticipants) {
    const share = memoryShare(participant.memoryTokens, participant.memorySize ?? null);
    if (share !== null && (!maxMemParticipant || share > maxMemParticipant.share)) {
      maxMemParticipant = { alias: participant.alias, share };
    }
    const notice = limitNotice(participant.limits, participant.alias, now);
    if (notice) {
      const attributed = participants.length > 1 && !notice.text.startsWith(participant.alias)
        ? { ...notice, text: `${participant.alias}: ${notice.text}` }
        : notice;
      consider(notice.reached ? 4 : 2, attributed);
    }
    if (share !== null && share >= MEMORY_DANGER_PERCENT) {
      consider(3, {
        reached: true,
        text: `${participant.alias} memory is at ${share}% — compact soon.`,
      });
    } else if (share !== null && share >= MEMORY_WARNING_PERCENT) {
      consider(1, {
        reached: false,
        text: `${participant.alias} memory is at ${share}%.`,
      });
    }
  }

  const focused = (focusedId ? participants.find((p) => p.id === focusedId) : undefined) ?? participants[0]!;
  if (participants.length === 1) {
    const used = focused.memoryTokens;
    const size = focused.memorySize ?? null;
    const rawShare = used !== null && size && Number.isFinite(used) && Number.isFinite(size) && size > 0
      ? (used / size) * 100
      : null;
    const label = used === null
      ? 'Memory · Unknown'
      : rawShare === null
        ? `Memory · ${used.toLocaleString()} tokens`
        : `Memory · ${used > 0 && rawShare < 1 ? '<1' : Math.min(100, Math.round(rawShare))}%`;
    return { label, highestWarning };
  }

  if (maxMemParticipant) {
    const activeCount = liveParticipants.length || participants.length;
    return {
      label: `Memory · ${maxMemParticipant.alias} ${maxMemParticipant.share}% (max of ${activeCount})`,
      highestWarning,
    };
  }
  return { label: `Memory · ${participants.length} agents`, highestWarning };
}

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
