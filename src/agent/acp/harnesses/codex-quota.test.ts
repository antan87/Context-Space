import type { QuotaPool } from '@agentclientprotocol/sdk/unstable';
import { describe, expect, it } from 'vitest';
import { isModelLimit, limitAttention } from '../../usage-limits.js';
import { readCodexQuota } from './codex-quota.js';

const at = '2026-12-22T01:00:57.000Z';
const now = Date.parse('2026-12-21T22:00:00.000Z');
const five = (usedPercent: number) => ({ meterId: 'primary', usedPercent, window: 'PT5H', label: '5h limit', resetsAt: at, ...(usedPercent >= 100 ? { status: 'exceeded' as const } : {}) });
const week = { meterId: 'secondary', usedPercent: 50.6, window: 'P7D', label: 'Weekly limit', resetsAt: '2026-12-27T10:47:53.000Z' };
const plan = (used: number, state?: 'available' | 'exhausted'): QuotaPool => ({ poolId: 'codex', ...(state ? { state } : {}), meters: [five(used), week] });
const credits = (state: 'available' | 'exhausted'): QuotaPool => ({ poolId: 'credits', label: 'Credits', state, meters: [] });

describe('readCodexQuota', () => {
  it('reads the plan\'s windows, and does not take missing credits for a reached limit', () => {
    const limits = readCodexQuota({ pools: [plan(94, 'available'), credits('exhausted')] })!;
    expect(limits).toEqual({ status: 'ok', resetsAt: null, windows: [
      { label: 'Five-hour limit', usedPercent: 94, resetsAt: Date.parse(at), status: 'ok' },
      { label: 'Weekly limit', usedPercent: 51, resetsAt: Date.parse(week.resetsAt), status: 'ok' },
    ] });
    expect(limitAttention(limits, now)).toMatchObject({ reached: false, window: { label: 'Five-hour limit' } });
  });

  it('is reached when the plan is used up, unless bought credits carry on', () => {
    expect(limitAttention(readCodexQuota({ pools: [plan(100, 'exhausted'), credits('exhausted')] }), now))
      .toMatchObject({ reached: true, window: { label: 'Five-hour limit' }, resetsAt: Date.parse(at) });
    expect(readCodexQuota({ pools: [plan(100)] })!.status).toBe('reached');
    expect(readCodexQuota({ pools: [plan(100, 'exhausted'), credits('available')] })!.status).toBe('ok');
  });

  it('keeps a limit for one model apart, after the plan\'s own', () => {
    const limits = readCodexQuota({ pools: [{ poolId: 'codex_spark', label: 'Spark', meters: [five(100)] }, plan(10, 'available')] })!;
    expect(limits.status).toBe('ok');
    expect(limits.windows.map((window) => window.label)).toEqual(['Five-hour limit', 'Weekly limit', 'Five-hour Spark limit']);
    expect(limits.windows.map(isModelLimit)).toEqual([false, false, true]);
  });

  it('has no windows for an account without limits, and leaves unreadable answers alone', () => {
    expect(readCodexQuota({ pools: [] })).toEqual({ status: 'ok', resetsAt: null, windows: [] });
    expect(readCodexQuota({} as never)).toBeUndefined();
  });
});
