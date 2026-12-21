import { describe, expect, it } from 'vitest';
import type { ConversationLimits, RoomParticipantSnapshot } from '../../../../src/agent/conversation-types.js';
import { describeWindow, formatReset, limitDetails, limitNotice, memoryShare, memoryTone, roomMemorySummary } from './chatLimits.js';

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
    expect(formatReset(at(10, 9), now)).not.toContain(time(at(10, 9)));
    expect(describeWindow({ label: 'Weekly limit', usedPercent: null, resetsAt: null, status: 'ok' }, now)).toBe('Weekly limit');
  });

  it('says nothing while there is room, a quiet line when close, and a clear one when reached', () => {
    expect(limitNotice(limits(19), 'Claude', now)).toBeNull();
    expect(limitNotice(null, 'Claude', now)).toBeNull();
    expect(limitNotice(limits(84), 'Claude', now)).toEqual({ reached: false, text: `Five-hour limit · 84% used · resets ${time(at(0, 15))}` });
    expect(limitNotice(limits(60, 'warning'), 'Claude', now)?.text).toMatch(/^Five-hour limit · 60% used/);
    expect(limitNotice(limits(100, 'reached'), 'Claude', now)).toEqual({ reached: true, text: `Claude reached its five-hour limit. It resets ${time(at(0, 15))}.` });
    // A reset already past is not the next one
    expect(formatReset(at(0, 9), now)).not.toBe(time(at(0, 9)));
    expect(limitNotice({ status: 'warning', resetsAt: null, windows: [{ label: 'Five-hour limit', usedPercent: 84, resetsAt: at(0, 9), status: 'warning' }] }, 'Claude', now))
      .toEqual({ reached: false, text: 'Five-hour limit · 84% used' });
    expect(limitNotice({ status: 'warning', resetsAt: null, windows: [] }, 'Claude', now))
      .toEqual({ reached: false, text: 'Claude is close to its usage limit.' });
    expect(limitNotice({ ...limits(100, 'reached'), resetsAt: at(0, 9), windows: [] }, 'Claude', now))
      .toEqual({ reached: true, text: 'Claude reached its usage limit. It did not say when it resets.' });
    expect(limitNotice({ status: 'reached', resetsAt: null, windows: [] }, 'Antigravity', now))
      .toEqual({ reached: true, text: 'Antigravity reached its usage limit. It did not say when it resets.' });
  });

  it('lists every window, or says honestly why there are none', () => {
    expect(limitDetails(limits(19), true, 'Claude', now)).toHaveLength(2);
    expect(limitDetails(null, true, 'Claude', now)).toEqual([]);
    expect(limitDetails(null, false, 'Codex', now)).toEqual(["Codex doesn't report its usage limits."]);
  });

  it('computes clamped memory shares, tones, and room memory summary with warnings only when needed', () => {
    expect(memoryShare(null, 100_000)).toBeNull();
    expect(memoryShare(42_000, 100_000)).toBe(42);
    expect(memoryShare(120_000, 100_000)).toBe(100);
    expect(memoryTone(74)).toBe('normal');
    expect(memoryTone(75)).toBe('warning');
    expect(memoryTone(90)).toBe('danger');

    const p1: RoomParticipantSnapshot = {
      id: 'p1', alias: 'Claude', agent: 'claude', agentName: 'Claude', status: 'ready',
      role: 'ordinary', contextScope: 'all', model: null, effort: null, mode: null, modeName: null,
      memoryTokens: 42_000, memorySize: 100_000, limits: limits(24), limitsReported: true,
      commands: null, hasBaton: true, batonEnforcement: 'enforced',
    };
    const p2: RoomParticipantSnapshot = {
      id: 'p2', alias: 'Codex', agent: 'codex', agentName: 'Codex', status: 'ready',
      role: 'reviewer', contextScope: 'short', model: null, effort: null, mode: null, modeName: null,
      memoryTokens: 81_000, memorySize: 100_000, limits: null, limitsReported: false,
      commands: null, hasBaton: false, batonEnforcement: 'enforced',
    };

    const single = roomMemorySummary([p1], 'p1', now);
    expect(single.label).toBe('Memory · 42%');
    expect(single.highestWarning).toBeNull();

    const tiny: RoomParticipantSnapshot = { ...p1, memoryTokens: 1, memorySize: 10_000 };
    expect(roomMemorySummary([tiny], 'p1', now).label).toBe('Memory · <1%');
    const zero: RoomParticipantSnapshot = { ...p1, memoryTokens: 0, memorySize: 10_000 };
    expect(roomMemorySummary([zero], 'p1', now).label).toBe('Memory · 0%');

    const multi = roomMemorySummary([p1, p2], 'p1', now);
    expect(multi.label).toBe('Memory · Codex 81% (max of 2)');
    expect(multi.highestWarning).toEqual({ reached: false, text: 'Codex memory is at 81%.' });

    const codexDanger: RoomParticipantSnapshot = { ...p2, memoryTokens: 95_000 };
    const claudeReached: RoomParticipantSnapshot = { ...p1, limits: limits(100, 'reached') };
    const expectedReached = { reached: true, text: `Claude reached its five-hour limit. It resets ${time(at(0, 15))}.` };
    expect(roomMemorySummary([codexDanger, claudeReached], 'p1', now).highestWarning).toEqual(expectedReached);
    expect(roomMemorySummary([claudeReached, codexDanger], 'p1', now).highestWarning).toEqual(expectedReached);

    // Ended participants are excluded from active warning and max-memory selection.
    const endedHigh: RoomParticipantSnapshot = { ...p2, status: 'ended', memoryTokens: 95_000, limits: limits(100, 'reached') };
    const liveWarn: RoomParticipantSnapshot = { ...p1, memoryTokens: 91_000, limits: null };
    const activeOnly = roomMemorySummary([endedHigh, liveWarn], 'p1', now);
    expect(activeOnly.label).toBe('Memory · Claude 91% (max of 1)');
    expect(activeOnly.highestWarning).toEqual({ reached: true, text: 'Claude memory is at 91% — compact soon.' });

    // Multi-agent usage-window warnings identify the participant; single-agent keeps original wording.
    const codexNear: RoomParticipantSnapshot = { ...p2, memoryTokens: 20_000, limits: limits(84, 'warning') };
    const claudeOk: RoomParticipantSnapshot = { ...p1, memoryTokens: 20_000, limits: limits(10) };
    expect(roomMemorySummary([claudeOk, codexNear], 'p1', now).highestWarning).toEqual({
      reached: false,
      text: `Codex: Five-hour limit · 84% used · resets ${time(at(0, 15))}`,
    });
    expect(roomMemorySummary([codexNear], 'p2', now).highestWarning).toEqual({
      reached: false,
      text: `Five-hour limit · 84% used · resets ${time(at(0, 15))}`,
    });
  });
});
