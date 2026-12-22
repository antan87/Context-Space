import { describe, expect, it } from 'vitest';
import type { ConversationLimits, ConversationLimitWindow } from './conversation-types.js';
import { recipientLimitNote } from './conversation-room-relay.js';
import { limitAttention, newestLimits, shortLimitName } from './usage-limits.js';

const now = Date.UTC(2026, 11, 21, 14, 48);
const hour = 3_600_000;
const window = (label: string, usedPercent: number | null, inHours: number | null, status: ConversationLimitWindow['status'] = 'ok'): ConversationLimitWindow =>
  ({ label, usedPercent, resetsAt: inHours === null ? null : now + inHours * hour, status });
const report = (status: ConversationLimits['status'], windows: ConversationLimitWindow[], inHours: number | null = null): ConversationLimits =>
  ({ status, windows, resetsAt: inHours === null ? null : now + inHours * hour });

describe('limitAttention', () => {
  it('stays quiet while there is room and speaks up from 80% or when the agent warns', () => {
    expect(limitAttention(null, now)).toBeNull();
    expect(limitAttention(report('ok', [window('Five-hour limit', 79, 1)]), now)).toBeNull();
    expect(limitAttention(report('ok', [window('Five-hour limit', 80, 1), window('Weekly limit', 91, 60)]), now))
      .toMatchObject({ reached: false, window: { label: 'Weekly limit' }, resetsAt: now + 60 * hour });
    expect(limitAttention(report('warning', [window('Five-hour limit', 60, 1, 'warning')]), now)?.window?.label).toBe('Five-hour limit');
    expect(limitAttention(report('warning', [window('Five-hour limit', 60, 1)]), now)).toEqual({ reached: false, window: null, resetsAt: null });
  });

  it('names the reset that lets work go on, not the soonest one', () => {
    const both = report('reached', [window('Five-hour limit', 100, 1, 'reached'), window('Weekly limit', 100, 65, 'reached')], 1);
    expect(limitAttention(both, now)).toMatchObject({ reached: true, window: { label: 'Weekly limit' }, resetsAt: now + 65 * hour });
    const weeklyOnly = report('reached', [window('Five-hour limit', 40, 1), window('Weekly limit', 100, 65, 'reached')], 65);
    expect(limitAttention(weeklyOnly, now)?.resetsAt).toBe(now + 65 * hour);
    // Opus being used up for the week does not decide when the other models can go on.
    const model = report('reached', [window('Five-hour limit', 100, 1, 'reached'), window('Weekly Opus limit', 100, 65, 'reached')], 1);
    expect(limitAttention(model, now)?.window?.label).toBe('Five-hour limit');
    // The week is reached too but gave no time: the five-hour reset is not the way out.
    const weekUnknown = report('reached', [window('Five-hour limit', 100, 1, 'reached'), window('Weekly limit', 100, null, 'reached')], 1);
    expect(limitAttention(weekUnknown, now)).toMatchObject({ reached: true, window: { label: 'Weekly limit' }, resetsAt: null });
  });

  it('trusts the agent\'s later reset for the whole report over an earlier reached window', () => {
    // Blocked overall until the week resets, though only the five-hour window says reached
    const weekly = report('reached', [window('Five-hour limit', 100, 1, 'reached'), window('Weekly limit', 99, 48)], 48);
    expect(limitAttention(weekly, now)).toMatchObject({ reached: true, window: { label: 'Weekly limit' }, resetsAt: now + 48 * hour });
    const unnamed = report('reached', [window('Five-hour limit', 100, 1, 'reached')], 48);
    expect(limitAttention(unnamed, now)).toEqual({ reached: true, window: null, resetsAt: now + 48 * hour });
    // The later reset is Opus's own: the five-hour reset still lets other models go on.
    const opus = report('reached', [window('Five-hour limit', 100, 1, 'reached'), window('Weekly Opus limit', 100, 48, 'reached')], 48);
    expect(limitAttention(opus, now)).toMatchObject({ window: { label: 'Five-hour limit' }, resetsAt: now + hour });
    // The week and Opus reset together: a nearly full week may be what blocks, a week with room is not.
    const together = (week: number | null) => report('reached', [window('Five-hour limit', 100, 1, 'reached'), window('Weekly limit', week, 48), window('Weekly Opus limit', 100, 48, 'reached')], 48);
    expect(limitAttention(together(99), now)).toMatchObject({ window: { label: 'Weekly limit' }, resetsAt: now + 48 * hour });
    expect(limitAttention(together(30), now)).toMatchObject({ window: { label: 'Five-hour limit' }, resetsAt: now + hour });
    expect(limitAttention(together(null), now)?.window?.label).toBe('Weekly limit');
    // Once the five-hour limit has started over, the week still blocks every model, not only Opus.
    expect(limitAttention(together(99), now + 2 * hour)).toMatchObject({ window: { label: 'Weekly limit' }, resetsAt: now + 48 * hour });
    expect(limitAttention(together(30), now + 2 * hour)?.window?.label).toBe('Weekly Opus limit');
    // Opus has room, so the later reset is not explained by it.
    const opusHasRoom = report('reached', [window('Five-hour limit', 100, 1, 'reached'), window('Weekly Opus limit', 40, 48)], 48);
    expect(limitAttention(opusHasRoom, now)).toEqual({ reached: true, window: null, resetsAt: now + 48 * hour });
  });

  it('ends an unnamed warning at the reset the agent gave, else when its windows have all started over', () => {
    expect(limitAttention(report('warning', [], 1), now)).toEqual({ reached: false, window: null, resetsAt: now + hour });
    expect(limitAttention(report('warning', [], -1), now)).toBeNull();
    expect(limitAttention(report('warning', [window('Five-hour limit', 30, -1), window('Weekly limit', 40, 60)], 60), now)).not.toBeNull();
    expect(limitAttention(report('warning', [window('Five-hour limit', 30, -1), window('Weekly limit', 40, 60)]), now)).not.toBeNull();
    expect(limitAttention(report('warning', [window('Five-hour limit', 30, -1)]), now)).toBeNull();
  });

  it('does not call the account reached when only one window is and the agent still works', () => {
    expect(limitAttention(report('ok', [window('Five-hour limit', 20, 1), window('Weekly Opus limit', 100, 65, 'reached')]), now))
      .toMatchObject({ reached: false, window: { label: 'Weekly Opus limit' } });
  });

  it('drops a limit whose reset has passed, but not one whose reset is unknown', () => {
    expect(limitAttention(report('warning', [window('Five-hour limit', 91, -1, 'warning')]), now)).toBeNull();
    expect(limitAttention(report('reached', [window('Five-hour limit', 100, -1, 'reached')], -1), now)).toBeNull();
    expect(limitAttention(report('reached', [window('Five-hour limit', 100, -1, 'reached'), window('Weekly limit', 85, 60)], -1), now))
      .toMatchObject({ reached: false, window: { label: 'Weekly limit' } });
    expect(limitAttention(report('reached', []), now)).toEqual({ reached: true, window: null, resetsAt: null });
    expect(limitAttention(report('reached', [], 2), now)).toEqual({ reached: true, window: null, resetsAt: now + 2 * hour });
  });
});

describe('limits shared by agents of one kind', () => {
  it('uses the newest report, and only of that kind', () => {
    const older = { ...report('ok', [window('Five-hour limit', 91, 1)]), reportedAt: 1 };
    const newer = { ...report('ok', [window('Five-hour limit', 5, 5)]), reportedAt: 2 };
    const people = [{ agent: 'claude', limits: newer }, { agent: 'claude', limits: older }, { agent: 'codex', limits: null }];
    expect(newestLimits(people, 'claude')).toBe(newer);
    expect(newestLimits(people, 'codex')).toBeNull();
    // Chats saved before reports were timed: the first one stands, and a timed one wins over it.
    const saved = report('ok', [window('Five-hour limit', 50, 1)]);
    expect(newestLimits([{ agent: 'claude', limits: saved }, { agent: 'claude', limits: report('ok', []) }], 'claude')).toBe(saved);
    expect(newestLimits([{ agent: 'claude', limits: saved }, { agent: 'claude', limits: newer }], 'claude')).toBe(newer);
  });

  it('tells the sender about a recipient only when it matters, coarsely', () => {
    const claude = { agent: 'claude', alias: 'Claude' };
    const codex = { agent: 'codex', alias: 'Codex' };
    const note = (limits: ConversationLimits | null) => recipientLimitNote([claude, codex], [{ agent: 'claude', limits }, { agent: 'codex', limits: null }], now);
    expect(note(null)).toBeNull();
    expect(note(report('ok', [window('Five-hour limit', 62, 1)]))).toBeNull();
    expect(note(report('warning', [window('Five-hour limit', 91, 1, 'warning')]))).toBe('Claude has used ~90% of its 5-hour limit (resets 2026-12-21T15:48Z).');
    expect(note(report('reached', [window('Weekly limit', 100, 65, 'reached')]))).toBe('Claude has reached its weekly limit (resets 2026-12-24T07:48Z).');
    expect(note(report('reached', []))).toBe('Claude has reached its usage limit.');
  });

  it('keeps the weekly limit and a weekly limit for one model apart', () => {
    expect(['Five-hour limit', '5-hour', 'Weekly limit', 'Weekly', 'Weekly Opus limit', 'Five-hour Spark limit', 'Extra usage'].map(shortLimitName))
      .toEqual(['5-hour', '5-hour', 'weekly', 'weekly', 'weekly Opus', '5-hour Spark', 'Extra usage']);
  });
});
