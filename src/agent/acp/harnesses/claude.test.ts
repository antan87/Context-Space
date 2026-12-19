import { describe, expect, it } from 'vitest';
import { readClaudeLimits, readClaudeMcpStatus } from './claude.js';

describe('readClaudeLimits', () => {
  it('reads the payload a real turn sent (18 Dec): fractions to percent, seconds to milliseconds', () => {
    const real = { status: 'allowed', resetsAt: 1797595800, rateLimitType: 'five_hour', overageStatus: 'rejected',
      overageDisabledReason: 'org_level_disabled', isUsingOverage: false, unifiedWindows: {
        five_hour: { utilization: 0.19, resetsAt: 1797595800, status: 'allowed' },
        seven_day: { utilization: 0.21, resetsAt: 1798113600, status: 'allowed' },
      } };
    expect(readClaudeLimits(real)).toEqual({ status: 'ok', resetsAt: 1797595800000, windows: [
      { label: 'Five-hour limit', usedPercent: 19, resetsAt: 1797595800000, status: 'ok' },
      { label: 'Weekly limit', usedPercent: 21, resetsAt: 1798113600000, status: 'ok' },
    ] });
  });

  it('falls back to the single window an older bridge names, and marks a rejected one reached', () => {
    expect(readClaudeLimits({ status: 'rejected', resetsAt: 100, rateLimitType: 'seven_day', utilization: 1.02 }))
      .toEqual({ status: 'reached', resetsAt: 100000, windows: [{ label: 'Weekly limit', usedPercent: 100, resetsAt: 100000, status: 'reached' }] });
  });

  it('ignores anything that is not a limit report', () => {
    expect([undefined, null, 'x', [], {}, { status: 'unknown' }].map(readClaudeLimits)).toEqual(Array(6).fill(undefined));
    expect(readClaudeLimits({ status: 'allowed' })).toEqual({ status: 'ok', resetsAt: null, windows: [] });
  });
  it('reads only its own names: an inherited key or a status that cannot become text is ignored, never shown', () => {
    expect(readClaudeLimits({ status: 'constructor' })).toBeUndefined();
    expect(readClaudeLimits({ status: { toString: () => { throw new Error('no'); } } })).toBeUndefined();
    const limits = readClaudeLimits({ status: 'allowed', unifiedWindows: { constructor: { utilization: 0.5, status: 'toString' } } });
    expect(limits?.windows).toEqual([{ label: 'Usage limit', usedPercent: 50, resetsAt: null, status: 'ok' }]);
    expect(readClaudeLimits({ status: 'rejected', rateLimitType: '__proto__' })?.windows[0]?.label).toBe('Usage limit');
  });
});

describe('readClaudeMcpStatus', () => {
  it('reads one server or several, and nothing else', () => {
    expect(readClaudeMcpStatus({ kind: 'mcpServerStatus', server: 'tracker', status: 'failed' })).toEqual({ servers: ['tracker'], status: 'failed' });
    expect(readClaudeMcpStatus({ kind: 'mcpServerStatus', servers: ['a', 7, '', 'b'], status: 'needs-auth' })).toEqual({ servers: ['a', 'b'], status: 'needs-auth' });
    for (const value of [undefined, null, 'x', [], { kind: 'other', server: 'a', status: 'failed' },
      { kind: 'mcpServerStatus', server: 'a' }, { kind: 'mcpServerStatus', servers: [], status: 'failed' },
      { kind: 'mcpServerStatus', servers: 'a', status: 'failed' }]) {
      expect(readClaudeMcpStatus(value)).toBeUndefined();
    }
  });
});
