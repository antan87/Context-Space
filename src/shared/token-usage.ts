/**
 * @module shared/token-usage
 * What the AI tools' own logs on this computer say about tokens. The numbers are counted alike for every tool, and
 * a number its log does not have is null, never 0.
 */
import type { HarnessId } from './harness-ids.js';

export const USAGE_RANGES = ['24h', '7d', '30d'] as const;
export type UsageRange = typeof USAGE_RANGES[number];

export function isUsageRange(value: unknown): value is UsageRange {
  return (USAGE_RANGES as readonly unknown[]).includes(value);
}

export interface TokenTotals {
  /** Input the provider had seen before and took from its cache. */
  cacheRead: number | null;
  cacheWrite: number | null;
  /** Input that was in no cache. Never includes `cacheRead` or `cacheWrite`. */
  input: number;
  /** Everything the model wrote, its reasoning included. */
  output: number;
  /** The part of `output` that was reasoning. */
  reasoning: number | null;
}

export interface TokenUsage extends TokenTotals {
  /** Sessions a person could open again; the helpers an agent started are in `subagents`. */
  sessions: number;
  /** Null when the log does not tell helpers apart. */
  subagents: number | null;
  /** Requests to a model. One message from the person can cause many. */
  calls: number;
  /** Most used first. */
  models: { model: string; calls: number }[];
  /** All tokens in each of the report's buckets. */
  perBucket: number[];
}

export interface HarnessTokenUsage {
  id: HarnessId;
  /** Null when the app cannot read this tool's token counts. */
  usage: TokenUsage | null;
  /** Logs that could not be read, so the counts may be too low. */
  unreadable: number;
}

export interface TokenUsageReport {
  range: UsageRange;
  from: number;
  to: number;
  /** Hours for a day, else calendar days in this computer's time zone. The first may be cut off by `from`. */
  buckets: { start: number; end: number }[];
  /** Every tool the app knows, in display order. */
  harnesses: HarnessTokenUsage[];
}

export function allTokens(totals: TokenTotals): number {
  return (totals.cacheRead ?? 0) + (totals.cacheWrite ?? 0) + totals.input + totals.output;
}

/** The share of the input that came from the cache, 0..100. Null without input, or when the log has no cache count. */
export function cacheShare(totals: TokenTotals): number | null {
  if (totals.cacheRead === null) return null;
  const input = totals.cacheRead + (totals.cacheWrite ?? 0) + totals.input;
  return input > 0 ? (totals.cacheRead / input) * 100 : null;
}
