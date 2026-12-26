/**
 * @module core/sessions/session-records
 * What the readers of saved sessions share: record checks, usage, titles, times and files. Nothing here knows a tool.
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { NormalizedUsage, NormalizedRemainingQuota } from '../../types.js';

export function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null;
}

/** The records of a JSON Lines file. Lines that are not one, such as a half-written last line, are left out. */
export function* jsonRecords(content: string): Generator<Record<string, unknown>> {
  for (const line of content.split('\n')) {
    if (!line) continue;
    let record: unknown;
    try { record = JSON.parse(line); } catch { continue; }
    if (isRecord(record)) yield record;
  }
}

export function extractRecordUsage(record: unknown): { usage?: NormalizedUsage; quota?: NormalizedRemainingQuota } {
  if (!isRecord(record)) return {};

  const message = isRecord(record.message) ? record.message : undefined;
  const payload = isRecord(record.payload) ? record.payload : undefined;
  const rawUsage = isRecord(record.usage)
    ? record.usage
    : (message && isRecord(message.usage)
        ? message.usage
        : (payload && isRecord(payload.usage) ? payload.usage : undefined));
  const rawQuota = isRecord(record.quota)
    ? record.quota
    : (payload && isRecord(payload.quota)
        ? payload.quota
        : (rawUsage && isRecord(rawUsage.remainingQuota) ? rawUsage.remainingQuota : undefined));

  let usage: NormalizedUsage | undefined;

  if (rawUsage && typeof rawUsage === 'object') {
    const input = typeof rawUsage.inputTokens === 'number'
      ? rawUsage.inputTokens
      : (typeof rawUsage.input_tokens === 'number' ? rawUsage.input_tokens : 0);
    const output = typeof rawUsage.outputTokens === 'number'
      ? rawUsage.outputTokens
      : (typeof rawUsage.output_tokens === 'number' ? rawUsage.output_tokens : 0);

    const cacheRead = typeof rawUsage.cacheReadInputTokens === 'number'
      ? rawUsage.cacheReadInputTokens
      : (typeof rawUsage.cache_read_input_tokens === 'number' ? rawUsage.cache_read_input_tokens : undefined);
    const cacheWrite = typeof rawUsage.cacheWriteInputTokens === 'number'
      ? rawUsage.cacheWriteInputTokens
      : (typeof rawUsage.cache_creation_input_tokens === 'number'
          ? rawUsage.cache_creation_input_tokens
          : (typeof rawUsage.cache_write_input_tokens === 'number' ? rawUsage.cache_write_input_tokens : undefined));

    let cached: number | undefined;
    if (typeof rawUsage.cachedInputTokens === 'number') {
      cached = rawUsage.cachedInputTokens;
    } else if (typeof rawUsage.cached_input_tokens === 'number') {
      cached = rawUsage.cached_input_tokens;
    } else if (cacheRead !== undefined || cacheWrite !== undefined) {
      cached = (cacheRead ?? 0) + (cacheWrite ?? 0);
    }

    const reasoning = typeof rawUsage.reasoningOutputTokens === 'number'
      ? rawUsage.reasoningOutputTokens
      : (typeof rawUsage.reasoning_output_tokens === 'number' ? rawUsage.reasoning_output_tokens : undefined);

    const cost = typeof rawUsage.costUsdEstimate === 'number'
      ? rawUsage.costUsdEstimate
      : (typeof rawUsage.cost_usd_estimate === 'number'
          ? rawUsage.cost_usd_estimate
          : (typeof rawUsage.total_cost_usd === 'number'
              ? rawUsage.total_cost_usd
              : (typeof record.totalCostUsd === 'number'
                  ? record.totalCostUsd
                  : (typeof record.total_cost_usd === 'number'
                      ? record.total_cost_usd
                      : undefined))));

    if (input > 0 || output > 0 || (cached !== undefined && cached > 0) || cost !== undefined) {
      usage = {
        inputTokens: input,
        outputTokens: output,
        ...(cached !== undefined ? { cachedInputTokens: cached } : {}),
        ...(cacheRead !== undefined ? { cacheReadInputTokens: cacheRead } : {}),
        ...(cacheWrite !== undefined ? { cacheWriteInputTokens: cacheWrite } : {}),
        ...(reasoning !== undefined ? { reasoningOutputTokens: reasoning } : {}),
        totalTokens: input + output,
        ...(cost !== undefined ? { costUsdEstimate: cost } : {}),
      };
    }
  } else if (typeof record.totalCostUsd === 'number' || typeof record.total_cost_usd === 'number') {
    const cost = typeof record.totalCostUsd === 'number'
      ? record.totalCostUsd
      : (record.total_cost_usd as number);
    usage = {
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      costUsdEstimate: cost,
    };
  }

  let quota: NormalizedRemainingQuota | undefined;
  if (rawQuota && typeof rawQuota === 'object') {
    quota = rawQuota as NormalizedRemainingQuota;
  }

  return { usage, quota };
}

export function accumulateUsage(acc: NormalizedUsage | undefined, turn: NormalizedUsage): NormalizedUsage {
  const next: NormalizedUsage = {
    inputTokens: (acc?.inputTokens ?? 0) + turn.inputTokens,
    outputTokens: (acc?.outputTokens ?? 0) + turn.outputTokens,
  };
  const cached = (acc?.cachedInputTokens ?? 0) + (turn.cachedInputTokens ?? 0);
  if (cached > 0 || acc?.cachedInputTokens !== undefined || turn.cachedInputTokens !== undefined) {
    next.cachedInputTokens = cached;
  }
  if (acc?.cacheReadInputTokens !== undefined || turn.cacheReadInputTokens !== undefined) {
    next.cacheReadInputTokens = (acc?.cacheReadInputTokens ?? 0) + (turn.cacheReadInputTokens ?? 0);
  }
  if (acc?.cacheWriteInputTokens !== undefined || turn.cacheWriteInputTokens !== undefined) {
    next.cacheWriteInputTokens = (acc?.cacheWriteInputTokens ?? 0) + (turn.cacheWriteInputTokens ?? 0);
  }
  if (acc?.reasoningOutputTokens !== undefined || turn.reasoningOutputTokens !== undefined) {
    next.reasoningOutputTokens = (acc?.reasoningOutputTokens ?? 0) + (turn.reasoningOutputTokens ?? 0);
  }
  if (acc?.costUsdEstimate !== undefined || turn.costUsdEstimate !== undefined) {
    next.costUsdEstimate = (acc?.costUsdEstimate ?? 0) + (turn.costUsdEstimate ?? 0);
  }
  next.totalTokens = next.inputTokens + next.outputTokens;
  return next;
}

export const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Returns true if the given value is a canonical UUIDv4-shaped string. */
export function isUuid(id: unknown): id is string {
  return typeof id === 'string' && SESSION_ID_RE.test(id);
}

/** Preserve only provider-recorded dates; discovery time is not session activity. */
export function sessionTimestamp(value: unknown): string | undefined {
  if ((typeof value !== 'string' || !value.trim()) && typeof value !== 'number') return undefined;
  const ms = new Date(value as string | number).getTime();
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

export function sessionTimes() {
  let first: string | undefined, last: string | undefined;
  return {
    add(value: unknown) {
      const iso = sessionTimestamp(value);
      if (!iso) return;
      if (!first || iso < first) first = iso;
      if (!last || iso > last) last = iso;
    },
    values: () => ({ createdAt: first ?? '', updatedAt: last ?? '' }),
  };
}

/**
 * True for a user message that is CLI-injected context (Codex
 * <environment_context>/<user_instructions>, Copilot <system_reminder>) rather
 * than something the user typed.
 */
export function isInjectedContextText(text: string): boolean {
  const t = text.trimStart();
  return /^<(system_reminder|system-reminder|environment_context|user_instructions)>/.test(t);
}

/**
 * Sanitizes and single-lines a session title, capping its length.
 */
export function sanitizeSessionTitle(rawTitle: string, maxLength = 80): string {
  const singleLine = rawTitle.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!singleLine) return 'Untitled Session';
  return singleLine.length > maxLength ? singleLine.slice(0, maxLength) + '...' : singleLine;
}

/**
 * Recursively retrieves all files in a directory that match a specific extension.
 */
export async function getFilesRecursively(dir: string, extension: string): Promise<string[]> {
  const result: string[] = [];
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        const subFiles = await getFilesRecursively(fullPath, extension);
        result.push(...subFiles);
      } else if (entry.isFile() && entry.name.endsWith(extension)) {
        result.push(fullPath);
      }
    }
  } catch {}
  return result;
}

/** Paths with their modification time, newest first. A file that cannot be read goes last. */
export async function byRecentActivity(files: readonly string[]): Promise<string[]> {
  const stamped = await Promise.all(files.map(async (file) => ({ file, at: await fs.stat(file).then((s) => s.mtimeMs, () => 0) })));
  return stamped.sort((a, b) => b.at - a.at).map((entry) => entry.file);
}

// ─── Parsed transcript cache ───────────────────────────────────────────────
// Session lists re-read every transcript on every request, which at scale is
// hundreds of megabytes per call. A parse depends only on the file, so keep it
// while the file's size and mtime are unchanged. Transcripts only grow while a
// session is active, so a changed file is always re-parsed.
interface ParsedTranscriptEntry { mtimeMs: number; size: number; value: unknown }
const PARSED_TRANSCRIPT_LIMIT = 4_000;
let parsedTranscripts = new Map<string, ParsedTranscriptEntry>();

export async function parsedTranscript<T>(filePath: string, parse: (content: string) => T): Promise<T> {
  // Stat and read through one handle, so both describe the same file. The
  // stat comes first: a write after it changes the mtime, so the next request
  // re-parses instead of trusting this result.
  const handle = await fs.open(filePath, 'r');
  let stat;
  let content;
  try {
    stat = await handle.stat();
    const hit = parsedTranscripts.get(filePath);
    if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit.value as T;
    content = await handle.readFile({ encoding: 'utf-8' });
  } finally {
    await handle.close();
  }
  const value = parse(content);
  parsedTranscripts.delete(filePath);
  parsedTranscripts.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, value });
  if (parsedTranscripts.size > PARSED_TRANSCRIPT_LIMIT) parsedTranscripts.delete(parsedTranscripts.keys().next().value!);
  return value;
}

export function clearParsedTranscripts(): void {
  parsedTranscripts = new Map();
}
