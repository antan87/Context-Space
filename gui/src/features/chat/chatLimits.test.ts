import { describe, expect, it } from 'vitest';
import type { ConversationLimits } from '../../../../src/agent/conversation-types.js';
import { describeWindow, formatReset, limitDetails, limitNotice } from './chatLimits.js';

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
});
