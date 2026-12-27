import type { ConversationSnapshot, ConversationLimitWindow, ConversationLimits, RoomParticipantSnapshot } from '../../../../src/agent/conversation-types.js';
import { blocksWork, hasReset, isModelLimit, limitAttention, newestLimits, shortLimitName, type LimitAttention } from '../../../../src/agent/usage-limits.js';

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

/** The usage of one account: agents of the same kind share it, so it is listed once however many of them are in the chat. */
export interface UsageAccount {
  agent: string;
  name: string;
  /** Whether this kind of agent reports its limits at all. */
  reported: boolean;
  limits: ConversationLimits | null;
}

const live = (participants: readonly RoomParticipantSnapshot[]) => {
  const active = participants.filter((participant) => participant.status !== 'ended');
  return active.length ? active : participants;
};

export function usageAccounts(participants: readonly RoomParticipantSnapshot[]): UsageAccount[] {
  const accounts = new Map<string, UsageAccount>();
  for (const { agent, agentName, limitsReported } of live(participants)) {
    if (accounts.has(agent)) continue;
    accounts.set(agent, { agent, name: agentName, reported: limitsReported ?? false, limits: newestLimits(participants, agent) });
  }
  return [...accounts.values()];
}

/**
 * The time to count down from: the clock moves once a minute, so right after a report it may still read up to a
 * minute earlier, and "resets in 2h" would read "2h 1m". A report is never newer than now.
 */
export function usageNow(tick: number, participants: readonly RoomParticipantSnapshot[]): number {
  return participants.reduce((latest, participant) => Math.max(latest, participant.limits?.reportedAt ?? 0), tick);
}

/** The one account limit to show, a reached one before a close one. Null while every account has room. */
export function usageAttention(accounts: readonly UsageAccount[], now = Date.now()): (LimitAttention & { name: string }) | null {
  return accounts
    .flatMap((account) => {
      const attention = limitAttention(account.limits, now);
      return attention ? [{ ...attention, name: account.name }] : [];
    })
    .sort((a, b) => Number(b.reached) - Number(a.reached) || (b.window?.usedPercent ?? 0) - (a.window?.usedPercent ?? 0))[0] ?? null;
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Beside Memory above the message box: "5-hour 91%, resets in 38m" or "Weekly limit reached, continue Thu 09:00". */
export function usageLine(attention: LimitAttention, now = Date.now()): string {
  const { reached, window, resetsAt } = attention;
  const name = window ? capital(shortLimitName(window.label)) : 'Usage';
  if (reached) return `${name} limit reached${resetsAt === null ? '' : `, continue ${formatReset(resetsAt, now)}`}`;
  const share = window?.usedPercent == null ? ' close to its limit' : ` ${window.usedPercent}%`;
  return `${name}${share}${resetsAt === null ? '' : `, resets in ${formatIn(resetsAt, now)}`}`;
}

/** On the card that asks whether an agent message may go through: what the recipient's limit means for it. */
export function recipientLimitText(
  participants: readonly RoomParticipantSnapshot[],
  recipientId: string,
  now = Date.now(),
): { reached: boolean; text: string; spoken: string } | null {
  const recipient = participants.find((participant) => participant.id === recipientId);
  const attention = recipient && limitAttention(newestLimits(participants, recipient.agent), now);
  if (!recipient || !attention) return null;
  const { reached, window, resetsAt } = attention;
  const limit = window ? window.label.charAt(0).toLowerCase() + window.label.slice(1) : 'usage limit';
  const state = reached ? `reached its ${limit}`
    : window?.usedPercent == null ? `is close to its ${limit}` : `has used ${window.usedPercent}% of its ${limit}`;
  const reset = resetsAt === null ? '' : reached ? ` Resets ${formatReset(resetsAt, now)}.` : ` Resets in ${formatIn(resetsAt, now)}.`;
  // What a screen reader hears names the clock time, so a live region around the card does not re-read it every minute.
  const spoken = resetsAt === null ? '' : ` Resets ${formatReset(resetsAt, now)}.`;
  return { reached, text: `${recipient.alias} ${state}.${reset}`, spoken: `${recipient.alias} ${state}.${spoken}` };
}

/** Accounts share usage across agents of one kind. A stop doesn't need a known reset time. */
export function handoverOptions(snapshot: ConversationSnapshot, focusedId: string | null, now: number) {
  const participants = snapshot.room?.participants ?? [];
  const live = participants.filter((p) => p.status !== 'ended');
  const limited = (p: RoomParticipantSnapshot) => limitAttention(newestLimits(participants, p.agent), now)?.reached;
  const stopped = live.filter((p) => p.status === 'ready' && limited(p));
  // One that is still answering can be the backup: the handover waits for it.
  const able = live.filter((p) => (p.status === 'ready' || p.status === 'working') && !blocksWork(newestLimits(participants, p.agent), now));
  const backup = participants.find((p) => p.id === snapshot.room?.backupParticipantId);
  const severalKinds = new Set(live.map((p) => p.agent)).size > 1;

  // Adding a new agent can move focus. Keep the stopped recipient available, but don't
  // keep offering the same handover after a new request has gone to the backup.
  const last = stopped.length ? snapshot.entries.findLastIndex((entry) => entry.kind === 'user') : -1;
  const targets = snapshot.room?.entryMeta[last]?.targetParticipantIds;
  const from = stopped.find((p) => p.id === focusedId)
    ?? stopped.find((p) => !targets?.length || targets.includes(p.id));
  const destinations = from ? able.filter((p) => p.status === 'ready' && p.agent !== from.agent) : [];
  return { from, destinations, backup, backups: severalKinds ? able : [], severalKinds };
}

export type HandoverOptions = ReturnType<typeof handoverOptions>;

/** The agent to continue at the reset: ready, at a reached limit with a known reset; the one in focus first. */
export function resumeCandidate(participants: readonly RoomParticipantSnapshot[], focusedId: string | null, now = Date.now()): RoomParticipantSnapshot | null {
  const stopped = participants.filter((participant) => {
    if (participant.status !== 'ready') return false;
    const attention = limitAttention(newestLimits(participants, participant.agent), now);
    return Boolean(attention?.reached && attention.resetsAt !== null);
  });
  return stopped.find((participant) => participant.id === focusedId) ?? stopped[0] ?? null;
}

/** The top of the popup: when a reached limit lets work go on, else the next reset. Null when no reset is known. */
export function usageHeadline(accounts: readonly UsageAccount[], now = Date.now())
  : { reached: boolean; title: string; when: string; detail: string } | null {
  const several = accounts.length > 1;
  const attention = usageAttention(accounts, now);
  if (attention?.reached && attention.resetsAt !== null) {
    const limit = attention.window ? shortLimitName(attention.window.label).replace('5-hour', 'five-hour') : 'usage';
    return {
      reached: true,
      title: several ? `${attention.name} can continue` : 'You can continue',
      when: `in ${formatIn(attention.resetsAt, now)}`,
      detail: `When the ${limit} limit resets, ${formatReset(attention.resetsAt, now)}.${attention.window && isModelLimit(attention.window) ? ' Another model may still work.' : ''}`,
    };
  }
  // A limit is reached and nobody knows until when: another window's reset would read as the way out.
  if (attention?.reached) return null;
  const next = accounts
    .flatMap((account) => (account.limits?.windows ?? []).map((window) => ({ window, name: account.name })))
    .filter(({ window }) => window.resetsAt !== null && window.resetsAt > now)
    .sort((a, b) => a.window.resetsAt! - b.window.resetsAt!)[0];
  if (!next) return null;
  return {
    reached: false,
    title: 'Next reset',
    when: `in ${formatIn(next.window.resetsAt!, now)}`,
    detail: `${several ? `${next.name}: ${next.window.label.charAt(0).toLowerCase()}${next.window.label.slice(1)}` : next.window.label}, ${formatReset(next.window.resetsAt!, now)}`,
  };
}

export function windowTone(window: ConversationLimitWindow): 'normal' | 'warning' | 'danger' {
  if (window.status === 'reached' || (window.usedPercent ?? 0) >= 100) return 'danger';
  return limitAttention({ status: 'ok', resetsAt: null, windows: [{ ...window, resetsAt: null }] }) ? 'warning' : 'normal';
}

/** "Memory 34%", or the fullest agent's: "Codex memory 81% (max of 2)". */
export function memoryLabel(participants: readonly RoomParticipantSnapshot[], focusedId: string | null): string {
  if (participants.length === 1) {
    const { memoryTokens: used, memorySize: size } = participants.find((each) => each.id === focusedId) ?? participants[0]!;
    const share = memoryShare(used, size);
    if (used === null) return 'Memory unknown';
    if (share === null) return `Memory ${used.toLocaleString()} tokens`;
    return `Memory ${used > 0 && (used / size!) * 100 < 1 ? '<1' : share}%`;
  }
  const active = live(participants);
  const fullest = active
    .map((participant) => ({ alias: participant.alias, share: memoryShare(participant.memoryTokens, participant.memorySize) }))
    .filter((each): each is { alias: string; share: number } => each.share !== null)
    .sort((a, b) => b.share - a.share)[0];
  return fullest ? `${fullest.alias} memory ${fullest.share}% (max of ${active.length})` : 'Memory unknown';
}

/** Only when an active agent's memory is filling up: the fullest one. */
export function memoryNotice(participants: readonly RoomParticipantSnapshot[]): { danger: boolean; text: string } | null {
  const fullest = participants
    .filter((participant) => participant.status !== 'ended')
    .map((participant) => ({ alias: participant.alias, share: memoryShare(participant.memoryTokens, participant.memorySize) ?? 0 }))
    .sort((a, b) => b.share - a.share)[0];
  if (!fullest || memoryTone(fullest.share) === 'normal') return null;
  const danger = memoryTone(fullest.share) === 'danger';
  return { danger, text: `${fullest.alias} memory is at ${fullest.share}%${danger ? ' — compact soon' : ''}.` };
}

/** "38m", "1h 12m", "2d 17h": rounded up to the minute, so it never promises a reset too early. */
export function formatIn(at: number, now = Date.now()): string {
  const minutes = Math.max(1, Math.ceil((at - now) / 60_000));
  if (minutes > 1440) {
    const allHours = Math.ceil(minutes / 60);
    const [days, hours] = [Math.floor(allHours / 24), allHours % 24];
    return hours ? `${days}d ${hours}h` : `${days}d`;
  }
  const [hours, rest] = [Math.floor(minutes / 60), minutes % 60];
  if (hours) return rest ? `${hours}h ${rest}m` : `${hours}h`;
  return `${rest}m`;
}

/** "17:00" today, "Mon 09:00" within the week, "Dec 28 09:00" after that, and only the date once it has passed. */
export function formatReset(at: number, now = Date.now()): string {
  const when = new Date(at);
  const time = when.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  if (at > now && when.toDateString() === new Date(now).toDateString()) return time;
  if (at > now && at - now < 6 * 86_400_000) return `${when.toLocaleDateString(undefined, { weekday: 'short' })} ${time}`;
  const date = when.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return at > now ? `${date} ${time}` : date;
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
 * The limit a screen reader hears when it changes. It names the reset by the clock, not by a countdown, so it is not
 * read out again every minute.
 */
export function limitAnnouncement(attention: (LimitAttention & { name: string }) | null, now = Date.now()): string {
  if (!attention) return '';
  if (attention.reached) return `${attention.name}: ${usageLine(attention, now)}`;
  return `${attention.name}: ${attention.window ? describeWindow(attention.window, now) : 'close to its usage limit'}`;
}

/** Every limit in words, for the line's description: each window, or that the agent never reports them. */
export function usageDetails(accounts: readonly UsageAccount[], now = Date.now()): string[] {
  return accounts.flatMap(({ name, reported, limits }) => {
    if (limits?.windows.length) return limits.windows.map((window) => (hasReset(window, now) ? `${window.label} has reset` : describeWindow(window, now)));
    return reported ? [] : [`${name} doesn't report its usage limits.`];
  });
}
