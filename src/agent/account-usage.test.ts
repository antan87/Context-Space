import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { AccountUsageReader, mergeLimits, planName, type AccountUsageDeps } from './account-usage.js';
import { readClaudeQuota } from './acp/harnesses/claude.js';
import type { ChatHarness } from './acp/types.js';
import type { ConversationLimits } from './conversation-types.js';

const root = mkdtempSync(join(tmpdir(), 'account-usage-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const window = (label: string, usedPercent: number) => ({ label, usedPercent, resetsAt: 5_000, status: 'ok' as const });
const limits = (reportedAt: number, ...windows: ReturnType<typeof window>[]): ConversationLimits =>
  ({ status: 'ok', resetsAt: null, windows, reportedAt });

function setup(options: { found?: Awaited<ReturnType<ChatHarness['find']>>; needsSession?: boolean; answer?: () => Promise<unknown>; authStatus?: () => Promise<unknown>; timeoutMs?: number; now?: () => number } = {}) {
  const newSession = vi.fn(async () => ({ sessionId: 's' }));
  const prompt = vi.fn();
  const end = vi.fn();
  const answer = vi.fn(options.answer ?? (async () => ({ pools: [] })));
  const harness = {
    name: 'Claude',
    find: async () => options.found ?? { ok: true, launch: { command: 'agent', args: [], shell: false, env: {} } },
    accountQuota: { needsSession: options.needsSession, read: () => ({ status: 'ok', resetsAt: null, windows: [window('Weekly limit', 40)] }) },
  } as unknown as ChatHarness;
  const transport = vi.fn(() => ({
    process: { stdin: { end }, exitCode: 0 },
    connection: {
      initialize: async () => ({ agentCapabilities: { quota: {}, ...(options.authStatus ? { auth: { status: {} } } : {}) } }),
      newSession, prompt, quotaStatus: answer, authStatus: options.authStatus,
      closed: new Promise<void>(() => {}),
    },
  })) as unknown as NonNullable<AccountUsageDeps['transport']>;
  const reports: { agent: string; limits: ConversationLimits }[] = [];
  const reader = new AccountUsageReader({
    cwd: () => join(root, 'usage'), chatReports: () => reports, harnesses: { claude: harness }, transport, timeoutMs: options.timeoutMs ?? 50, now: options.now ?? (() => 1_000),
  });
  return { reader, reports, transport, newSession, prompt, end, answer };
}

describe('AccountUsageReader', () => {
  it('starts nothing for a look, and asks without sending a message when checked', async () => {
    const { reader, transport, newSession, prompt, end } = setup({ needsSession: true });
    expect(reader.snapshot()).toEqual([]);
    expect(transport).not.toHaveBeenCalled();

    const [claude] = await reader.refresh();
    expect(claude).toEqual({ agent: 'claude', name: 'Claude', reported: true, checkedAt: 1_000, limits: limits(1_000, window('Weekly limit', 40)) });
    expect(newSession).toHaveBeenCalledWith({ cwd: join(root, 'usage'), mcpServers: [] });
    expect(prompt).not.toHaveBeenCalled();
    expect(end).toHaveBeenCalled();
  });

  it('opens no session for an agent that answers without one, and shares a check already running', async () => {
    const { reader, transport, newSession } = setup();
    await Promise.all([reader.refresh(), reader.refresh()]);
    expect(newSession).not.toHaveBeenCalled();
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('keeps the last numbers beside the reason when a later check gets no answer', async () => {
    let fail = false;
    const { reader, end } = setup({ answer: () => (fail ? new Promise(() => {}) : Promise.resolve({ pools: [] })) });
    await reader.refresh();
    fail = true;
    const [claude] = await reader.refresh();
    expect(claude!.problem).toBe("Could not read Claude's usage. Check again in a moment.");
    expect(claude!.limits?.windows).toEqual([window('Weekly limit', 40)]);
    expect(end).toHaveBeenCalledTimes(2);
  });

  it('says why a signed-out agent cannot be read, and leaves out one that is not installed', async () => {
    const signedOut = setup({ found: { ok: false, failure: { issue: 'signed-out', message: 'Claude is not signed in.' } } });
    expect((await signedOut.reader.refresh())[0]).toMatchObject({ problem: 'Claude is not signed in.', limits: null });
    const missing = setup({ found: { ok: false, failure: { issue: 'missing-cli', message: 'No Claude.' } } });
    expect(await missing.reader.refresh()).toEqual([]);
    expect(missing.transport).not.toHaveBeenCalled();
  });

  it('shows what an open chat reported before any check, and lets a newer report replace a window', async () => {
    const { reader, reports } = setup();
    reports.push({ agent: 'claude', limits: limits(500, window('Five-hour limit', 91)) });
    expect(reader.snapshot()[0]!.limits?.windows).toEqual([window('Five-hour limit', 91)]);
    await reader.refresh();
    reports[0] = { agent: 'claude', limits: limits(2_000, window('Five-hour limit', 95)) };
    expect(reader.snapshot()[0]!.limits?.windows.map((each) => [each.label, each.usedPercent]))
      .toEqual([['Five-hour limit', 95], ['Weekly limit', 40]]);
  });

  it('keeps the rows of the full report in place when a chat names only one', () => {
    const full = limits(1, window('Five-hour limit', 10), window('Weekly limit', 20));
    expect(mergeLimits([limits(2, window('Weekly limit', 30)), full])?.windows.map((each) => [each.label, each.usedPercent]))
      .toEqual([['Five-hour limit', 10], ['Weekly limit', 30]]);
    expect(mergeLimits([])).toBeNull();
  });

  it('reads CLI account quota without creating an ACP transport, preserves previous limits on error, and surfaces problems', async () => {
    let outcome: { ok: true; limits: ConversationLimits | undefined } | { ok: false; problem: string } = {
      ok: true,
      limits: { status: 'ok', resetsAt: null, windows: [window('Five-hour Gemini limit', 12)] },
    };
    const read = vi.fn(async () => outcome);
    const transport = vi.fn();
    const harness = {
      name: 'Antigravity',
      find: async () => ({ ok: true as const, launch: { command: 'agy', args: ['acp'], shell: false, env: {} } }),
      accountQuota: { mode: 'cli' as const, read },
    } as unknown as ChatHarness;
    const reader = new AccountUsageReader({
      cwd: () => join(root, 'cli-usage'),
      harnesses: { antigravity: harness },
      transport: transport as unknown as NonNullable<AccountUsageDeps['transport']>,
      timeoutMs: 1_500,
      now: () => 2_000,
    });

    const [first] = await reader.refresh();
    expect(transport).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledWith(
      { command: 'agy', args: ['acp'], shell: false, env: {} },
      { cwd: join(root, 'cli-usage'), timeoutMs: 1_500 },
    );
    expect(first).toEqual({
      agent: 'antigravity',
      name: 'Antigravity',
      reported: true,
      checkedAt: 2_000,
      limits: { status: 'ok', resetsAt: null, windows: [window('Five-hour Gemini limit', 12)], reportedAt: 2_000 },
    });

    outcome = { ok: false, problem: 'Antigravity is not signed in. Sign in with `agy`, then try again.' };
    const [second] = await reader.refresh();
    expect(second?.problem).toBe('Antigravity is not signed in. Sign in with `agy`, then try again.');
    expect(second?.limits?.windows).toEqual([window('Five-hour Gemini limit', 12)]);

    outcome = { ok: true, limits: undefined };
    const [third] = await reader.refresh();
    expect(third?.problem).toBeUndefined();
    expect(third?.limits).toEqual({ status: 'ok', resetsAt: null, windows: [] });
  });
});

describe('the plan', () => {
  const account = { label: 'ChatGPT Plus', active: true, email: 'someone@example.com', organization: 'Secret Org' };

  it('is what the tool calls it, waits for a tool that has just started, and carries nothing else of the account', async () => {
    const authStatus = vi.fn().mockResolvedValueOnce({ state: 'unknown' }).mockResolvedValue({ state: 'authenticated', accounts: [account] });
    const got = await setup({ authStatus, timeoutMs: 5_000 }).reader.refresh();
    expect(got[0]!.plan).toBe('ChatGPT Plus');
    expect(authStatus).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(got)).not.toMatch(/example\.com|Secret Org/);
  });

  it('is left out when the tool cannot tell, and never costs the limits', async () => {
    for (const authStatus of [undefined, async () => { throw new Error('no'); }, () => new Promise<never>(() => {})]) {
      const [claude] = await setup({ authStatus, timeoutMs: 5_000 }).reader.refresh();
      expect(claude).not.toHaveProperty('plan');
      expect(claude!.limits?.windows).toHaveLength(1);
    }
  });

  it('stays, with the time it was read, when a later check fails', async () => {
    let fail = false;
    const { reader } = setup({ authStatus: async () => ({ state: 'authenticated', accounts: [account] }), answer: async () => { if (fail) throw new Error('no'); return { pools: [] }; } });
    await reader.refresh();
    fail = true;
    expect((await reader.refresh())[0]).toMatchObject({ plan: 'ChatGPT Plus', checkedAt: 1_000, problem: expect.any(String) });
  });

  it('that takes too long does not cost the limits that were already read', async () => {
    const got = await setup({ authStatus: () => new Promise(() => {}) }).reader.refresh();
    expect(got[0]).toMatchObject({ limits: { windows: [window('Weekly limit', 40)] } });
    expect(got[0]!.problem).toBeUndefined();
  });

  it('does not make older limits look newer than what a chat reported while it was read', async () => {
    let now = 1_000;
    const authStatus = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      now = 3_000;
      return { state: 'authenticated', accounts: [account] };
    });
    const { reader, reports } = setup({ authStatus, timeoutMs: 5_000, now: () => now });
    reports.push({ agent: 'claude', limits: limits(2_000, window('Weekly limit', 90)) });
    const [claude] = await reader.refresh();
    expect(claude).toMatchObject({ plan: 'ChatGPT Plus', checkedAt: 3_000, limits: { reportedAt: 2_000, windows: [window('Weekly limit', 90)] } });
  });

  it('is never an email address', () => {
    expect(planName({ state: 'authenticated', accounts: [{ label: 'someone@example.com' }] })).toBeUndefined();
    expect(planName({ state: 'unauthenticated' })).toBeUndefined();
    expect(planName({ state: 'authenticated', accounts: [{ label: 'Old' }, { label: 'Claude Pro', active: true }] })).toBe('Claude Pro');
  });
});

describe('AccountUsageReader with a real process', () => {
  it('reports an agent program that cannot start, without ending the app', async () => {
    const harness = {
      name: 'Claude',
      find: async () => ({ ok: true, launch: { command: join(root, 'no-such-program'), args: [], shell: false, env: {} } }),
      accountQuota: { read: () => undefined },
    } as unknown as ChatHarness;
    const reader = new AccountUsageReader({ cwd: () => join(root, 'usage'), harnesses: { claude: harness }, timeoutMs: 2_000 });
    expect((await reader.refresh())[0]!.problem).toBe("Could not read Claude's usage. Check again in a moment.");
  });
});

describe('readClaudeQuota', () => {
  const meter = (label: string, windowName: string, usedPercent: number, status?: string) =>
    ({ meterId: label, label, window: windowName, usedPercent, resetsAt: '2026-12-24T12:00:00.000Z', ...(status ? { status } : {}) });
  const read = (pools: unknown[]) => readClaudeQuota({ pools } as never);

  it('names the windows as a chat does, with one model’s own week', () => {
    const got = read([
      { poolId: 'plan', label: 'Plan usage', meters: [meter('5-hour limit', 'PT5H', 29.4), meter('Weekly limit', 'P7D', 11)] },
      { poolId: 'seven_day_opus', label: 'Opus weekly', meters: [meter('Weekly limit', 'P7D', 100, 'exceeded')] },
      { poolId: 'extra_usage', label: 'Extra usage', state: 'unavailable', meters: [] },
    ]);
    expect(got?.windows.map((each) => [each.label, each.usedPercent, each.status]))
      .toEqual([['Five-hour limit', 29, 'ok'], ['Weekly limit', 11, 'ok'], ['Weekly Opus limit', 100, 'reached']]);
    expect(got?.status).toBe('reached');
  });

  it('is not reached while extra usage carries on, and has nothing to say without pools', () => {
    const full = { poolId: 'plan', meters: [meter('Weekly limit', 'P7D', 100, 'exceeded')] };
    expect(read([full, { poolId: 'extra_usage', state: 'available' }])?.status).toBe('ok');
    expect(read([])).toBeUndefined();
  });
});
