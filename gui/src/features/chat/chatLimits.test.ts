import { describe, expect, it } from 'vitest';
import type { ConversationSnapshot, ConversationLimits, RoomParticipantSnapshot } from '../../../../src/agent/conversation-types.js';
import {
  describeWindow, formatIn, formatReset, handoverOptions, limitAnnouncement, memoryLabel, memoryNotice, memoryShare, memoryTone,
  recipientLimitText, resumeCandidate, usageAccounts, usageNow, usageAttention, usageDetails, usageHeadline, usageLine, windowTone,
} from './chatLimits.js';

const now = new Date(2026, 11, 18, 10, 0).getTime();
const at = (days: number, hour: number) => new Date(2026, 11, 18 + days, hour, 0).getTime();
const time = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
const limits = (fiveHour: number, status: ConversationLimits['status'] = 'ok'): ConversationLimits => ({
  status, resetsAt: at(0, 15), windows: [
    { label: 'Five-hour limit', usedPercent: fiveHour, resetsAt: at(0, 15), status },
    { label: 'Weekly limit', usedPercent: 21, resetsAt: at(3, 9), status: 'ok' },
  ],
});

describe('chat limits', () => {
  it('names the reset by time today, weekday this week, and date after', () => {
    expect(formatReset(at(0, 15), now)).toBe(time(at(0, 15)));
    const weekday = new Date(at(3, 9)).toLocaleDateString(undefined, { weekday: 'short' });
    expect(formatReset(at(3, 9), now)).toBe(`${weekday} ${time(at(3, 9))}`);
    // A time already past never reads as a weekday of the coming week
    expect(formatReset(at(-3, 9), now)).toBe(new Date(at(-3, 9)).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }));
    // Far ahead it gives the date and the time; once past, only the date.
    expect(formatReset(at(10, 9), now)).toBe(`${new Date(at(10, 9)).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} ${time(at(10, 9))}`);
    expect(describeWindow({ label: 'Weekly limit', usedPercent: null, resetsAt: null, status: 'ok' }, now)).toBe('Weekly limit');
  });

  const claude: RoomParticipantSnapshot = {
    id: 'p1', alias: 'Claude', agent: 'claude', agentName: 'Claude', status: 'ready',
    role: 'ordinary', contextScope: 'all', model: null, effort: null, mode: null, modeName: null,
    memoryTokens: 42_000, memorySize: 100_000, limits: limits(24), limitsReported: true,
    commands: null,
  };
  const codex: RoomParticipantSnapshot = {
    ...claude, id: 'p2', alias: 'Codex', agent: 'codex', agentName: 'Codex', memoryTokens: 81_000, limits: null, limitsReported: false,
  };
  const weeklyReached: ConversationLimits = {
    status: 'reached', resetsAt: at(3, 9), windows: [
      { label: 'Five-hour limit', usedPercent: 40, resetsAt: at(0, 15), status: 'ok' },
      { label: 'Weekly limit', usedPercent: 100, resetsAt: at(3, 9), status: 'reached' },
    ],
  };
  const attention = (...participants: RoomParticipantSnapshot[]) => usageAttention(usageAccounts(participants), now);

  const handover = (participants: RoomParticipantSnapshot[], focus: string, target?: string, when = now) =>
    handoverOptions({
      room: { participants, entryMeta: target ? [{ targetParticipantIds: [target] }] : [] },
      entries: target ? [{ kind: 'user', text: 'Work on this' }] : [],
    } as ConversationSnapshot, focus, when);
  const stopped = { ...claude, limits: { status: 'reached' as const, resetsAt: null, windows: [] } };

  it('hands over without a reset time, excluding shared accounts, stopped and disconnected agents', () => {
    const second = { ...claude, id: 'second', limits: null };
    const choices = handover([stopped, second, codex, { ...stopped, id: 'other', agent: 'antigravity' },
      { ...codex, id: 'gone', status: 'ended' }, { ...codex, id: 'starting', status: 'starting' }], stopped.id);
    expect(choices.from).toBe(stopped);
    expect(choices.destinations).toEqual([codex]);
    expect(choices.backups).toEqual([codex]);
    expect(handover([claude, second], claude.id).backups).toEqual([]);
  });

  it('lets a busy agent be the backup, but offers a one-time handover only to a free one', () => {
    const busy = { ...codex, status: 'working' as const };
    const choices = handover([stopped, busy], stopped.id);
    expect(choices.backups).toEqual([busy]);
    expect(choices.destinations).toEqual([]);
  });

  it('offers an agent without a reset time again hours after its limit, like the handover itself', () => {
    const antigravity = { ...stopped, id: 'other', agent: 'antigravity' as const, limits: { ...stopped.limits, reportedAt: now } };
    const hour = 3_600_000;
    expect(handover([stopped, antigravity], stopped.id, undefined, now + 4 * hour).destinations).toEqual([]);
    expect(handover([stopped, antigravity], stopped.id, undefined, now + 5 * hour).destinations).toEqual([antigravity]);
  });

  it('uses the newest shared usage and stops offering a transfer at reset', () => {
    const second = { ...claude, id: 'second', limits: { ...weeklyReached, reportedAt: now } };
    expect(handover([stopped, codex, second], second.id).from).toBe(second);
    expect(handover([stopped, codex, second], second.id, undefined, at(3, 9)).from).toBeUndefined();
  });

  it('keeps the stopped agent after joining a backup but drops the offer after the transfer', () => {
    expect(handover([stopped, codex], codex.id, claude.id).from).toBe(stopped);
    expect(handover([stopped, codex], codex.id, codex.id).from).toBeUndefined();
  });

  it('counts down in the two largest units and never too early', () => {
    const minute = 60_000;
    expect([1, 38 * minute, 72 * minute, 120 * minute, 65 * 60 * minute, 48 * 60 * minute].map((ms) => formatIn(now + ms, now)))
      .toEqual(['1m', '38m', '1h 12m', '2h', '2d 17h', '2d']);
    expect(formatIn(now + 38 * minute + 1, now)).toBe('39m');
    expect([24 * 60 * minute, 24 * 60 * minute + 1, (2 * 24 + 17) * 60 * minute + 59 * minute].map((ms) => formatIn(now + ms, now)))
      .toEqual(['24h', '1d 1h', '2d 18h']);
  });

  it('counts down from the newest report when the minute clock lags behind it', () => {
    expect(usageNow(now, [claude])).toBe(now);
    expect(usageNow(now, [{ ...claude, limits: { ...limits(91), reportedAt: now + 40_000 } }, codex])).toBe(now + 40_000);
    expect(usageNow(now + 90_000, [{ ...claude, limits: { ...limits(91), reportedAt: now + 40_000 } }])).toBe(now + 90_000);
  });

  it('keeps usage off the line until a limit is close or reached', () => {
    expect(attention(claude, codex)).toBeNull();
    expect(limitAnnouncement(null, now)).toBe('');
    const near = attention({ ...claude, limits: limits(91) })!;
    expect(usageLine(near, now)).toBe('5-hour 91%, resets in 5h');
    // Read aloud by the clock: a countdown would be announced again every minute.
    expect(limitAnnouncement(near, now)).toBe(`Claude: Five-hour limit · 91% used · resets ${time(at(0, 15))}`);
    expect(usageLine(attention({ ...claude, limits: weeklyReached })!, now)).toBe(`Weekly limit reached, continue ${formatReset(at(3, 9), now)}`);
    expect(usageLine(attention({ ...claude, limits: { status: 'reached', resetsAt: null, windows: [] } })!, now)).toBe('Usage limit reached');
    expect(usageLine(attention({ ...claude, limits: { status: 'warning', resetsAt: null, windows: [] } })!, now)).toBe('Usage close to its limit');
    // A reached limit comes before a close one, whoever is listed first, and an agent that left the chat does not count.
    const codexReached = { ...codex, limits: weeklyReached };
    expect(attention({ ...claude, limits: limits(99) }, codexReached)?.name).toBe('Codex');
    expect(attention(claude, { ...codexReached, status: 'ended' })).toBeNull();
  });

  it('lists an account once, from its newest report', () => {
    const second = { ...claude, id: 'p3', alias: 'Claude 2', limits: { ...limits(5), reportedAt: 2 } };
    const accounts = usageAccounts([{ ...claude, limits: { ...limits(91), reportedAt: 1 } }, second, codex]);
    expect(accounts.map(({ name, reported }) => [name, reported])).toEqual([['Claude', true], ['Codex', false]]);
    expect(accounts[0]!.limits?.windows[0]?.usedPercent).toBe(5);
    expect(usageDetails(accounts, now)).toEqual([
      expect.stringMatching(/^Five-hour limit · 5% used/), expect.stringMatching(/^Weekly limit · 21% used/), "Codex doesn't report its usage limits.",
    ]);
    expect(usageDetails(usageAccounts([{ ...claude, limits: null }]), now)).toEqual([]);
    expect(usageDetails(usageAccounts([{ ...claude, limits: { ...limits(91), windows: [{ ...limits(91).windows[0]!, resetsAt: at(0, 9) }] } }]), now)).toEqual(['Five-hour limit has reset']);
  });

  it('opens with the next reset, or with when a reached limit lets you go on', () => {
    expect(usageHeadline(usageAccounts([claude]), now)).toEqual({
      reached: false, title: 'Next reset', when: 'in 5h', detail: `Five-hour limit, ${time(at(0, 15))}`,
    });
    // The five-hour window resets sooner, but that does not help
    expect(usageHeadline(usageAccounts([{ ...claude, limits: weeklyReached }]), now)).toEqual({
      reached: true, title: 'You can continue', when: 'in 2d 23h', detail: `When the weekly limit resets, ${formatReset(at(3, 9), now)}.`,
    });
    expect(usageHeadline(usageAccounts([{ ...claude, limits: weeklyReached }, codex]), now)?.title).toBe('Claude can continue');
    const opus = { ...weeklyReached, windows: [{ ...weeklyReached.windows[1]!, label: 'Weekly Opus limit' }] };
    expect(usageHeadline(usageAccounts([{ ...claude, limits: opus }]), now)?.detail).toMatch(/^When the weekly Opus limit resets, .+\. Another model may still work\.$/);
    expect(usageHeadline(usageAccounts([codex]), now)).toBeNull();
    // Reached with no time given: the other window's reset is not offered as the way out
    const unknown: ConversationLimits = { status: 'reached', resetsAt: null, windows: [limits(20).windows[0]!, { label: 'Weekly limit', usedPercent: 100, resetsAt: null, status: 'reached' }] };
    expect(usageHeadline(usageAccounts([{ ...claude, limits: unknown }]), now)).toBeNull();
  });

  it('colours a window by how full it is', () => {
    const [five] = limits(62).windows;
    expect([62, 80, 100].map((usedPercent) => windowTone({ ...five!, usedPercent }))).toEqual(['normal', 'warning', 'danger']);
    expect(windowTone({ ...five!, status: 'warning' })).toBe('warning');
  });

  it('warns on a message to an agent only when its limit could get in the way', () => {
    expect(recipientLimitText([claude, codex], 'p1', now)).toBeNull();
    expect(recipientLimitText([{ ...claude, limits: limits(91) }, codex], 'p2', now)).toBeNull();
    expect(recipientLimitText([claude], 'gone', now)).toBeNull();
    expect(recipientLimitText([{ ...claude, limits: limits(91) }, codex], 'p1', now))
      .toEqual({ reached: false, text: 'Claude has used 91% of its five-hour limit. Resets in 5h.', spoken: `Claude has used 91% of its five-hour limit. Resets ${time(at(0, 15))}.` });
    expect(recipientLimitText([{ ...claude, limits: weeklyReached }], 'p1', now)).toMatchObject({ reached: true, text: `Claude reached its weekly limit. Resets ${formatReset(at(3, 9), now)}.` });
  });

  it('labels memory and warns only when it fills up', () => {
    expect(memoryShare(null, 100_000)).toBeNull();
    expect(memoryShare(42_000, 100_000)).toBe(42);
    expect(memoryShare(120_000, 100_000)).toBe(100);
    expect([74, 75, 90].map(memoryTone)).toEqual(['normal', 'warning', 'danger']);
    const memory = (memoryTokens: number | null, memorySize: number | null = 10_000) => memoryLabel([{ ...claude, memoryTokens, memorySize }], 'p1');
    expect([memory(4_200), memory(1), memory(0), memory(null)]).toEqual(['Memory 42%', 'Memory <1%', 'Memory 0%', 'Memory unknown']);
    expect(memory(500, null)).toBe('Memory 500 tokens');
    expect(memoryLabel([], null)).toBe('Memory unknown');
    expect(memoryLabel([claude, codex], 'p1')).toBe('Codex memory 81% (max of 2)');
    expect(memoryNotice([claude, codex])).toEqual({ danger: false, text: 'Codex memory is at 81%.' });
    expect(memoryNotice([claude])).toBeNull();
    // An agent that ended is left out of both.
    const ended: RoomParticipantSnapshot = { ...codex, status: 'ended', memoryTokens: 95_000 };
    const full: RoomParticipantSnapshot = { ...claude, memoryTokens: 91_000 };
    expect(memoryLabel([ended, full], 'p1')).toBe('Claude memory 91% (max of 1)');
    expect(memoryNotice([ended, full])).toEqual({ danger: true, text: 'Claude memory is at 91% — compact soon.' });
  });

  it('offers to continue only for a ready agent at a limit with a known reset, the focused one first', () => {
    const stopped = { ...claude, limits: limits(100, 'reached') };
    const second = { ...stopped, id: 'p9', alias: 'Claude 2' };
    expect(resumeCandidate([claude], 'p1', now)).toBeNull();
    expect(resumeCandidate([stopped, second], 'p9', now)?.id).toBe('p9');
    expect(resumeCandidate([stopped, second], 'other', now)?.id).toBe(stopped.id);
    expect(resumeCandidate([{ ...stopped, status: 'ended' }], stopped.id, now)).toBeNull();
    expect(resumeCandidate([{ ...stopped, limits: { status: 'reached', resetsAt: null, windows: [] } }], stopped.id, now)).toBeNull();
  });
});
