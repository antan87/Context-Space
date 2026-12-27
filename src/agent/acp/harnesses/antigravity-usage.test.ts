import { describe, expect, it, vi } from 'vitest';
import { isModelLimit, limitAttention, shortLimitName } from '../../usage-limits.js';
import { readAntigravityUsage, runAntigravityUsage } from './antigravity-usage.js';

const now = Date.parse('2026-12-26T21:30:00Z');
const launch = { command: '/fixture/agy', args: ['acp'], shell: false, env: { PATH: '/fixture' } };

const realPayload = {
  conversation_id: '',
  status: 'SUCCESS',
  response: 'Gemini Models\tWeekly Limit Remaining\t57%\t2026-12-27T07:08:23Z',
  duration_seconds: 0,
  num_turns: 0,
  command: {
    name: 'usage',
    data: {
      groups: [
        {
          name: 'Gemini Models',
          buckets: [
            {
              id: 'gemini-weekly',
              name: 'Weekly Limit Remaining',
              window: 'weekly',
              remaining_fraction: 0.5741914510726929,
              reset_time: '2026-12-27T07:08:23Z',
            },
            {
              id: 'gemini-5h',
              name: 'Five Hour Limit Remaining',
              window: '5h',
              remaining_fraction: 0.9899333119392395,
              reset_time: '2026-12-27T02:30:07Z',
            },
          ],
        },
        {
          name: 'Claude and GPT models',
          buckets: [
            {
              id: '3p-weekly',
              name: 'Weekly Limit Remaining',
              window: 'weekly',
              remaining_fraction: 0,
              reset_time: '2026-12-28T09:30:58Z',
            },
            {
              id: '3p-5h',
              name: 'Five Hour Limit Remaining',
              window: '5h',
              disabled: true,
              remaining_fraction: 1,
            },
          ],
        },
      ],
    },
  },
};

describe('readAntigravityUsage', () => {
  it('parses real agy usage --json output, omits disabled buckets, and orders 5h before weekly', () => {
    const limits = readAntigravityUsage(realPayload)!;
    expect(limits).toEqual({
      status: 'ok',
      resetsAt: null,
      windows: [
        {
          label: 'Five-hour Gemini limit',
          usedPercent: 1,
          resetsAt: Date.parse('2026-12-27T02:30:07Z'),
          status: 'ok',
        },
        {
          label: 'Weekly Gemini limit',
          usedPercent: 43,
          resetsAt: Date.parse('2026-12-27T07:08:23Z'),
          status: 'ok',
        },
        {
          label: 'Weekly Claude and GPT limit',
          usedPercent: 100,
          resetsAt: Date.parse('2026-12-28T09:30:58Z'),
          status: 'reached',
        },
      ],
    });
    expect(limits.windows.map((w) => isModelLimit(w))).toEqual([true, true, true]);
    expect(limits.windows.map((w) => shortLimitName(w.label))).toEqual([
      '5-hour Gemini',
      'weekly Gemini',
      'weekly Claude and GPT',
    ]);
    // Only one group is exhausted, so account attention warns rather than declaring every chat blocked.
    expect(limitAttention(limits, now)).toMatchObject({
      reached: false,
      window: { label: 'Weekly Claude and GPT limit', usedPercent: 100 },
      resetsAt: Date.parse('2026-12-28T09:30:58Z'),
    });
  });

  it('marks overall status reached only when every active group has a reached bucket', () => {
    const single = readAntigravityUsage({
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                { window: '5h', remaining_fraction: 0, reset_time: '2026-12-27T02:30:07Z' },
                { window: 'weekly', remaining_fraction: 0.4, reset_time: '2026-12-28T02:30:07Z' },
              ],
            },
          ],
        },
      },
    })!;
    expect(single.status).toBe('reached');
    expect(limitAttention(single, now)).toMatchObject({
      reached: true,
      window: { label: 'Five-hour Gemini limit' },
    });

    const bothExhausted = readAntigravityUsage({
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [
            { name: 'Gemini Models', buckets: [{ window: '5h', remaining_fraction: 0, reset_time: '2026-12-27T02:30:07Z' }] },
            { name: 'Claude and GPT models', buckets: [{ window: 'weekly', remaining_fraction: 0, reset_time: '2026-12-28T09:30:58Z' }] },
          ],
        },
      },
    })!;
    expect(bothExhausted.status).toBe('reached');
  });

  it('handles boundary remaining fractions, custom window names, and empty group names', () => {
    const limits = readAntigravityUsage({
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'models',
              buckets: [
                { window: 'monthly', name: 'Monthly Limit Remaining', remaining_fraction: 0.004, reset_time: 'invalid' },
                { window: 'daily', remaining_fraction: 1.5 },
                { window: 'burst', remaining_fraction: -0.2 },
                { window: 'unknown', remaining_fraction: 'bad' },
              ],
            },
          ],
        },
      },
    })!;
    expect(limits.windows).toEqual([
      { label: 'Monthly limit', usedPercent: 99, resetsAt: null, status: 'ok' },
      { label: 'Usage limit', usedPercent: 0, resetsAt: null, status: 'ok' },
      { label: 'Usage limit', usedPercent: 100, resetsAt: null, status: 'reached' },
      { label: 'Usage limit', usedPercent: null, resetsAt: null, status: 'ok' },
    ]);
  });

  it('returns empty limits for empty groups and undefined for invalid payloads', () => {
    expect(readAntigravityUsage({ status: 'SUCCESS', command: { name: 'usage', data: { groups: [] } } }))
      .toEqual({ status: 'ok', resetsAt: null, windows: [] });
    for (const bad of [
      null,
      undefined,
      'text',
      [],
      { status: 'ERROR', command: { name: 'usage', data: { groups: [] } } },
      { status: 'SUCCESS', command: { name: 'other', data: { groups: [] } } },
      { status: 'SUCCESS', command: { name: 'usage', data: {} } },
    ]) {
      expect(readAntigravityUsage(bad)).toBeUndefined();
    }
  });
});

describe('runAntigravityUsage', () => {
  it('strips trailing acp argument and parses valid usage JSON', async () => {
    const runProbe = vi.fn(async () => ({
      exitCode: 0,
      stdout: JSON.stringify(realPayload),
      stderr: '',
      timedOut: false,
    }));
    const result = await runAntigravityUsage(launch, { cwd: '/tmp/usage', timeoutMs: 5_000, runProbe });
    expect(runProbe).toHaveBeenCalledWith(
      '/fixture/agy',
      ['usage', '--json'],
      { env: launch.env, shell: false, cwd: '/tmp/usage', timeoutMs: 5_000 },
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.limits?.windows).toHaveLength(3);
  });

  it('keeps non-acp arguments intact and forwards AbortSignal', async () => {
    const controller = new AbortController();
    const runProbe = vi.fn(async () => ({
      exitCode: 0,
      stdout: JSON.stringify({ status: 'SUCCESS', command: { name: 'usage', data: { groups: [] } } }),
      stderr: '',
      timedOut: false,
    }));
    await runAntigravityUsage(
      { ...launch, args: ['--flag'] },
      { timeoutMs: 1_000, signal: controller.signal, runProbe },
    );
    expect(runProbe).toHaveBeenCalledWith(
      '/fixture/agy',
      ['--flag', 'usage', '--json'],
      expect.objectContaining({ signal: controller.signal, timeoutMs: 1_000 }),
    );
  });

  it('reports signed-out CLI output', async () => {
    const runProbe = vi.fn(async () => ({
      exitCode: 1,
      stdout: '',
      stderr: 'Authentication required',
      timedOut: false,
    }));
    await expect(runAntigravityUsage(launch, { timeoutMs: 1_000, loginCommand: 'agy', runProbe }))
      .resolves.toEqual({ ok: false, problem: 'Antigravity is not signed in. Sign in with `agy`, then try again.' });
  });

  it('returns empty limits when API key auth has no quota summary', async () => {
    const runProbe = vi.fn(async () => ({
      exitCode: 1,
      stdout: JSON.stringify({ status: 'ERROR', error: 'Quota summary is not supported with an API key.' }),
      stderr: '',
      timedOut: false,
    }));
    await expect(runAntigravityUsage(launch, { timeoutMs: 1_000, runProbe }))
      .resolves.toEqual({ ok: true, limits: { status: 'ok', resetsAt: null, windows: [] } });
  });

  it('reports outdated CLI without the usage subcommand', async () => {
    const runProbe = vi.fn(async () => ({
      exitCode: 1,
      stdout: '',
      stderr: "Unknown command 'usage'",
      timedOut: false,
    }));
    await expect(runAntigravityUsage(launch, { timeoutMs: 1_000, runProbe }))
      .resolves.toEqual({
        ok: false,
        problem: 'Your installed Antigravity is too old to report usage. Update Antigravity, then try again.',
      });
  });

  it('returns a generic problem on invalid JSON, non-zero exit, or timeout', async () => {
    for (const response of [
      { exitCode: 0, stdout: 'not json', stderr: '', timedOut: false },
      { exitCode: 1, stdout: '', stderr: 'boom', timedOut: false },
      { exitCode: null, stdout: '', stderr: '', timedOut: true, error: 'Command timed out after 1000ms' },
    ]) {
      const runProbe = vi.fn(async () => response);
      await expect(runAntigravityUsage(launch, { timeoutMs: 1_000, runProbe }))
        .resolves.toEqual({ ok: false, problem: "Could not read Antigravity's usage. Check again in a moment." });
    }
  });
});
