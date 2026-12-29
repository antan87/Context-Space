import { describe, expect, it } from 'vitest';
import type { AccountUsage } from '../../../../src/agent/conversation-types.js';
import { HARNESS_IDS } from '../../../../src/shared/harness-ids.js';
import type { TokenUsage, TokenUsageReport } from '../../../../src/shared/token-usage.js';
import { axisTop, formatShare, formatTokens, sortRows, sumUsage, tightestWindow, toolRows, toolStatus } from './tokenUsage.js';

const usage = (more: Partial<TokenUsage>): TokenUsage =>
  ({ cacheRead: null, cacheWrite: null, input: 0, output: 0, reasoning: null, sessions: 1, subagents: null, calls: 1, models: [], perBucket: [], ...more });
const report = (own: Partial<Record<string, TokenUsage>>): TokenUsageReport =>
  ({ range: '7d', from: 0, to: 1, buckets: [], harnesses: HARNESS_IDS.map((id) => ({ id, usage: own[id] ?? null, unreadable: 0 })) });
const account = (windows: [string, number | null, number | null][]): AccountUsage => ({
  agent: 'claude', name: 'Claude', reported: true,
  limits: { status: 'ok', resetsAt: null, windows: windows.map(([label, usedPercent, resetsAt]) => ({ label, usedPercent, resetsAt, status: 'ok' })) },
});

describe('toolRows', () => {
  it('has a row and a colour of its own for every tool, whatever is known', () => {
    const rows = toolRows([], undefined, new Set());
    expect(rows.map((row) => row.id)).toEqual([...HARNESS_IDS]);
    expect(rows.every((row) => !row.installed && row.usage === null)).toBe(true);
    expect(new Set(rows.map((row) => row.colour)).size).toBe(rows.length);
  });

  it('takes a tool as installed when it is found, answers, or has logs', () => {
    const rows = toolRows([account([])], report({ codex: usage({}), pi: usage({ calls: 0 }) }), new Set(['cursor']));
    expect(rows.filter((row) => row.installed).map((row) => row.id)).toEqual(['claude', 'codex', 'cursor']);
  });
});

it('adds up what is reported, and keeps "nobody said" apart from zero', () => {
  const sum = sumUsage(toolRows([], report({ claude: usage({ cacheRead: 75, input: 25, subagents: 2 }), codex: usage({ input: 0 }) }), new Set()));
  expect(sum).toMatchObject({ cacheRead: 75, cacheWrite: null, reasoning: null, input: 25, sessions: 2, subagents: 2, calls: 2 });
  expect(formatShare(sum)).toBe('75.0%');
  expect(formatShare(usage({ input: 5 }))).toBeNull();
});

it('knows no number of subagents when no tool that worked tells it', () => {
  const total = (own: Partial<Record<string, TokenUsage>>) => sumUsage(toolRows([], report(own), new Set())).subagents;
  expect(total({ pi: usage({}) })).toBeNull();
  expect(total({ pi: usage({}), claude: usage({ calls: 0, subagents: 0 }) })).toBeNull();
  expect(total({ pi: usage({}), claude: usage({ subagents: 0 }) })).toBe(0);
});

it('shows the fullest limit that has not reset since', () => {
  expect(tightestWindow(account([['Old', 99, 50], ['Five-hour limit', 10, 200], ['Weekly limit', 60, null], ['Unknown', null, 200]]), 100)?.label).toBe('Weekly limit');
  expect(tightestWindow(undefined, 100)).toBeNull();
});

it('writes counts short, without a "1000M"', () => {
  expect([0, 950, 1_500, 999_990, 873_117_999, 999_960_000, 1_637_721_701].map(formatTokens)).toEqual(['0', '950', '1.5k', '1M', '873.1M', '1B', '1.64B']);
});

it('ends the axis on a round number at or above the highest bar', () => {
  expect([0, 1, 7, 12, 320_000_000, 410].map(axisTop)).toEqual([1, 1, 10, 20, 400_000_000, 500]);
});

it('gives each account one word, and a failed check goes before its older numbers', () => {
  const word = (own: AccountUsage | undefined, installed = true, checking = false) =>
    toolStatus(toolRows(own ? [own] : [], undefined, new Set(installed ? ['claude'] : []))[0]!, 100, checking).word;
  expect(word(account([['Weekly limit', 40, 200]]))).toBe('Healthy');
  expect(word(account([['Weekly limit', 85, 200]]))).toBe('Near limit');
  const reached = account([['Weekly limit', 100, 200]]);
  reached.limits!.status = 'reached';
  expect(word(reached)).toBe('Limit reached');
  expect(word({ ...reached, problem: 'Signed out.' })).toBe('Needs attention');
  expect(word(undefined)).toBe('Not reported');
  expect(word(undefined, true, true)).toBe('Checking…');
  expect(word(undefined, false)).toBe('Not installed');
});

it('sorts in both directions, and keeps what nobody reported last', () => {
  const rows = toolRows([], report({ claude: usage({ sessions: 2 }), codex: usage({ sessions: 9 }) }), new Set());
  const order = (descending: boolean) => sortRows(rows, { key: 'sessions', descending }, 0).slice(0, 2).map((row) => row.id);
  expect(order(true)).toEqual(['codex', 'claude']);
  expect(order(false)).toEqual(['claude', 'codex']);
});
