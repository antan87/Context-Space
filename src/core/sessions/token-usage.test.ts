import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { allTokens, cacheShare, type TokenUsageReport } from '../../shared/token-usage.js';
import { TokenUsageReader, usageBuckets } from './token-usage.js';

const NOW = new Date(2026, 11, 29, 14, 30).getTime();
const HOUR = 3_600_000;
const ago = (hours: number) => new Date(NOW - hours * HOUR).toISOString();

let home: string;
beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'token-usage-'));
  vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(home, 'claude'));
  vi.stubEnv('CODEX_HOME', path.join(home, 'codex'));
  vi.stubEnv('ANTIGRAVITY_CLI_HOME', path.join(home, 'gemini', 'antigravity-cli'));
  vi.stubEnv('PI_CODING_AGENT_DIR', path.join(home, 'pi'));
});
afterEach(async () => { vi.unstubAllEnvs(); await fs.rm(home, { recursive: true, force: true }); });

const lines = (records: unknown[]) => records.map((each) => `${JSON.stringify(each)}\n`).join('');
async function log(file: string, records: unknown[]) {
  const full = path.join(home, file);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, lines(records));
  return full;
}
const reader = () => new TokenUsageReader({ now: () => NOW });
const of = (report: TokenUsageReport, id: string) => report.harnesses.find((each) => each.id === id)!.usage!;

const claudeCall = (requestId: string, at: string, output: number, more: Record<string, unknown> = {}) => ({
  type: 'assistant', requestId, timestamp: at,
  message: { id: `msg-${requestId}`, model: 'claude-opus-5-6', usage: { input_tokens: 2, cache_read_input_tokens: 900, cache_creation_input_tokens: 98, output_tokens: output }, ...more },
});
const codexCount = (at: string, total: number[], last: number[]) => {
  const usage = ([input, cached, output, reasoning]: number[]) =>
    ({ input_tokens: input, cached_input_tokens: cached, output_tokens: output, reasoning_output_tokens: reasoning });
  return { type: 'event_msg', timestamp: at, payload: { type: 'token_count', info: { total_token_usage: usage(total), last_token_usage: usage(last) } } };
};

describe('TokenUsageReader', () => {
  it('counts a Claude request once however often its log repeats it, and helpers apart from sessions', async () => {
    await log('claude/projects/p/one.jsonl', [
      claudeCall('r1', ago(3), 5), claudeCall('r1', ago(2.9), 40), claudeCall('r2', ago(2), 10),
      { type: 'user', timestamp: ago(2), message: { role: 'user', content: 'what does "usage" mean' } },
      claudeCall('made-up', ago(2), 0, { model: '<synthetic>' }),
    ]);
    // A forked session starts with a copy of the first one's lines.
    await log('claude/projects/p/two.jsonl', [claudeCall('r1', ago(3), 40)]);
    await log('claude/projects/p/one/subagents/agent-a.jsonl', [claudeCall('r3', ago(1), 7)]);
    const usage = of(await reader().report('24h'), 'claude');
    expect(usage).toMatchObject({ calls: 3, sessions: 2, subagents: 1, input: 6, cacheRead: 2_700, cacheWrite: 294, output: 57, reasoning: null });
    expect(usage.models).toEqual([{ model: 'claude-opus-5-6', calls: 3 }]);
  });

  it('takes Codex calls from the growing totals, without the cached part of the input', async () => {
    await log('codex/sessions/2026/12/29/rollout-a.jsonl', [
      { type: 'session_meta', timestamp: ago(30), payload: { source: 'vscode' } },
      { type: 'turn_context', timestamp: ago(30), payload: { model: 'gpt-old' } },
      codexCount(ago(30), [100, 60, 10, 4], [100, 60, 10, 4]),
      { type: 'turn_context', timestamp: ago(2), payload: { model: 'gpt-new' } },
      codexCount(ago(2), [300, 200, 25, 9], [200, 140, 15, 5]),
      codexCount(ago(1), [300, 200, 25, 9], [200, 140, 15, 5]),
      { type: 'event_msg', timestamp: ago(1), payload: { type: 'token_count', info: null } },
    ]);
    await log('codex/sessions/2026/12/29/rollout-b.jsonl', [
      { type: 'session_meta', timestamp: ago(1), payload: { source: { subagent: { thread_spawn: {} } } } },
      codexCount(ago(1), [5_050, 4_000, 105, 0], [50, 0, 5, 0]),
    ]);
    const report = await reader().report('24h');
    // The call of 30 hours ago is in the same log and must not count today; nor what a helper's total began with.
    expect(of(report, 'codex')).toMatchObject({
      calls: 2, sessions: 1, subagents: 1, cacheRead: 140, input: 60 + 50, output: 20, reasoning: 5, models: [{ model: 'gpt-new', calls: 1 }],
    });
    expect(of(await reader().report('7d'), 'codex')).toMatchObject({ calls: 3, cacheRead: 200 });
  });

  it('reads Antigravity and Pi, and says null for what a log does not have', async () => {
    await log('gemini/antigravity-cli/brain/s1/.system_generated/logs/transcript.jsonl', [
      { type: 'USER_INPUT', created_at: ago(1), content: 'hi' },
      { type: 'PLANNER_RESPONSE', created_at: ago(1), model: 'gemini', input_tokens: 10, cache_read_tokens: 90, output_tokens: 3 },
    ]);
    await log('gemini/antigravity-cli/brain/s1/.system_generated/logs/transcript_full.jsonl', [
      { type: 'PLANNER_RESPONSE', created_at: ago(1), model: 'gemini', input_tokens: 10, cache_read_tokens: 90, output_tokens: 3 },
    ]);
    await log('pi/sessions/x/s.jsonl', [
      { type: 'message', timestamp: ago(1), message: { role: 'assistant', model: 'nemo', usage: { input: 20, output: 4, cacheRead: 0, cacheWrite: 0, reasoning: 1 } } },
    ]);
    const report = await reader().report('24h');
    expect(of(report, 'antigravity')).toMatchObject({ calls: 1, sessions: 1, subagents: null, input: 10, cacheRead: 90, cacheWrite: null, reasoning: null });
    expect(of(report, 'pi')).toMatchObject({ calls: 1, input: 20, cacheRead: 0, cacheWrite: 0, reasoning: 1 });
    expect(report.harnesses.find((each) => each.id === 'cursor')).toEqual({ id: 'cursor', usage: null, unreadable: 0 });
    expect(of(report, 'claude')).toMatchObject({ calls: 0, sessions: 0, input: 0 });
  });

  it('puts every call on its own day, not on the day its log ended', async () => {
    await log('claude/projects/p/long.jsonl', [claudeCall('old', ago(24 * 40), 1), claudeCall('a', ago(50), 0), claudeCall('b', ago(1), 1_000)]);
    const report = await reader().report('7d');
    const usage = of(report, 'claude');
    expect(report.buckets).toHaveLength(8);
    expect(usage.perBucket).toEqual([0, 0, 0, 0, 0, 1_000, 0, 2_000]);
    expect(usage.perBucket.reduce((a, b) => a + b)).toBe(allTokens(usage));
  });

  it('reads on where a log ended, waits for a line that is still being written, and starts over when a log is replaced', async () => {
    const file = await log('claude/projects/p/live.jsonl', [claudeCall('r1', ago(3), 1)]);
    const reading = reader();
    expect(of(await reading.report('24h'), 'claude').calls).toBe(1);
    const next = lines([claudeCall('r2', ago(2), 1)]);
    await fs.appendFile(file, next.slice(0, 40));
    expect(of(await reading.report('24h'), 'claude').calls).toBe(1);
    await fs.appendFile(file, next.slice(40));
    expect(of(await reading.report('24h'), 'claude').calls).toBe(2);
    await fs.writeFile(file, lines([claudeCall('r9', ago(1), 1)]));
    expect(of(await reading.report('24h'), 'claude').calls).toBe(1);
    await fs.rm(file);
    expect(of(await reading.report('24h'), 'claude')).toMatchObject({ calls: 0, sessions: 0 });
  });

  it('starts over when a longer log takes the place of the one it read', async () => {
    const file = await log('claude/projects/p/live.jsonl', [claudeCall('r1', ago(3), 3)]);
    const reading = reader();
    expect(of(await reading.report('24h'), 'claude').output).toBe(3);
    await fs.rename(await log('claude/new.jsonl', [claudeCall('r2', ago(2), 100), claudeCall('r3', ago(1), 100)]), file);
    expect(of(await reading.report('24h'), 'claude')).toMatchObject({ calls: 2, output: 200 });
  });

  it('knows a helper of Claude by its lines too, but not a session that holds some of a helper', async () => {
    const helper = (id: string) => ({ ...claudeCall(id, ago(1), 1), isSidechain: true });
    await log('claude/projects/p/helper.jsonl', [helper('r1')]);
    await log('claude/projects/p/session.jsonl', [helper('r2'), claudeCall('r3', ago(1), 1)]);
    expect(of(await reader().report('24h'), 'claude')).toMatchObject({ calls: 3, sessions: 1, subagents: 1 });
  });

  it('joins a line longer than one read, and passes over a damaged one', async () => {
    const file = await log('claude/projects/p/big.jsonl', [claudeCall('r1', ago(2), 1, { content: 'é'.repeat(1_500_000) })]);
    await fs.appendFile(file, '{"usage": broken\n' + lines([claudeCall('r2', ago(1), 1)]));
    expect(of(await reader().report('24h'), 'claude').calls).toBe(2);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('says how many logs it could not read', async () => {
    await log('claude/projects/p/ok.jsonl', [claudeCall('r1', ago(1), 1)]);
    await fs.chmod(await log('claude/projects/p/shut.jsonl', [claudeCall('r2', ago(1), 1)]), 0o000);
    const report = await reader().report('24h');
    expect(report.harnesses.find((each) => each.id === 'claude')).toMatchObject({ unreadable: 1, usage: { calls: 1 } });
  });
});

it('cuts a range into whole hours or days that join up', () => {
  for (const [range, size] of [['24h', 25], ['7d', 8], ['30d', 31]] as const) {
    const buckets = usageBuckets(range, NOW);
    expect(buckets).toHaveLength(size);
    expect(buckets.at(-1)!.end).toBe(NOW);
    buckets.slice(1).forEach((bucket, index) => expect(bucket.start).toBe(buckets[index]!.end));
  }
});

it('knows no cache share without input or without a cache count', () => {
  const none = { cacheRead: 0, cacheWrite: 0, input: 0, output: 5, reasoning: null };
  expect(cacheShare(none)).toBeNull();
  expect(cacheShare({ ...none, input: 5, cacheRead: null })).toBeNull();
  expect(cacheShare({ ...none, input: 25, cacheRead: 75 })).toBe(75);
});
