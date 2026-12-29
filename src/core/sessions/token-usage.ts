/**
 * @module core/sessions/token-usage
 * Adds up the tokens in the AI tools' own logs. A log is read once; after that only what was added to it.
 */
import * as fs from 'node:fs/promises';
import { HARNESS_IDS, type HarnessId } from '../../shared/harness-ids.js';
import { allTokens, type TokenTotals, type TokenUsage, type TokenUsageReport, type UsageRange } from '../../shared/token-usage.js';
import { TOKEN_LOGS, type LogParser, type ModelCall, type TokenLog } from './token-logs.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const LENGTH: Record<UsageRange, number> = { '24h': DAY, '7d': 7 * DAY, '30d': 30 * DAY };
/** Calls older than the longest range are dropped. The extra day keeps a report right that is asked for later. */
const KEEP = 31 * DAY;
const CHUNK = 1 << 20;
/** Logs read at the same time. The app keeps answering in between, because every chunk is awaited. */
const AT_ONCE = 4;
const LINE_END = 10;

interface ReadLog {
  /** Which file it is: another one can take its name. */
  ino: number;
  size: number;
  mtimeMs: number;
  /** The end of the last whole line: a tool may be writing the next one. */
  offset: number;
  parser: LogParser;
  calls: ModelCall[];
}

interface Logs { files: ReadLog[]; unreadable: number }

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';

async function readFrom(file: string, log: TokenLog, state: ReadLog, oldest: number): Promise<void> {
  const marks = log.marks.map((mark) => Buffer.from(mark));
  const take = (line: Buffer) => {
    if (!marks.some((mark) => line.includes(mark))) return;
    let entry: unknown;
    try { entry = JSON.parse(line.toString('utf8')); } catch { return; }
    if (!entry || typeof entry !== 'object') return;
    const call = state.parser.line(entry as Record<string, unknown>);
    if (call && call.at >= oldest) state.calls.push(call);
  };
  const handle = await fs.open(file, 'r');
  try {
    const chunk = Buffer.allocUnsafe(CHUNK);
    // The pieces of a line that is longer than a chunk, joined only once it is whole.
    let open: Buffer[] = [];
    let position = state.offset;
    for (;;) {
      const { bytesRead } = await handle.read(chunk, 0, CHUNK, position);
      if (!bytesRead) return;
      let start = 0;
      for (let end = chunk.indexOf(LINE_END); end >= 0 && end < bytesRead; end = chunk.indexOf(LINE_END, start)) {
        const rest = chunk.subarray(start, end);
        take(open.length ? Buffer.concat([...open, rest]) : rest);
        open = [];
        start = end + 1;
        state.offset = position + start;
      }
      if (start < bytesRead) open.push(Buffer.from(chunk.subarray(start, bytesRead)));
      position += bytesRead;
    }
  } finally {
    await handle.close();
  }
}

/** Hours for a day, else calendar days, so that a bar is a date people know. The first is cut off where the range starts. */
export function usageBuckets(range: UsageRange, to: number): { start: number; end: number }[] {
  const from = to - LENGTH[range];
  const buckets: { start: number; end: number }[] = [];
  const next = new Date(from);
  if (range === '24h') next.setMinutes(0, 0, 0); else next.setHours(0, 0, 0, 0);
  for (let start = from; start < to;) {
    // By the calendar: a day is 23 or 25 hours long when the clocks change.
    if (range === '24h') next.setTime(next.getTime() + HOUR); else next.setDate(next.getDate() + 1);
    const end = Math.min(next.getTime(), to);
    buckets.push({ start, end });
    start = end;
  }
  return buckets;
}

const plus = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : a + b);

function addUp(files: readonly ReadLog[], tellsSubagents: boolean, from: number, to: number, buckets: TokenUsageReport['buckets']): TokenUsage {
  const calls = new Map<string | symbol, ModelCall>();
  let sessions = 0;
  let subagents = 0;
  for (const { calls: own, parser } of files) {
    let used = false;
    for (const call of own) {
      const known = call.id === undefined ? undefined : calls.get(call.id);
      // The last part of an answer has its full count; the first tells when it was asked.
      calls.set(call.id ?? Symbol(), known ? { ...(call.output >= known.output ? call : known), at: Math.min(call.at, known.at) } : call);
      used ||= call.at >= from && call.at < to;
    }
    if (used) { if (parser.subagent) subagents += 1; else sessions += 1; }
  }
  const totals: TokenTotals = { cacheRead: null, cacheWrite: null, input: 0, output: 0, reasoning: null };
  const perBucket = buckets.map(() => 0);
  const models = new Map<string, number>();
  let counted = 0;
  for (const call of calls.values()) {
    if (call.at < from || call.at >= to) continue;
    counted += 1;
    totals.cacheRead = plus(totals.cacheRead, call.cacheRead);
    totals.cacheWrite = plus(totals.cacheWrite, call.cacheWrite);
    totals.reasoning = plus(totals.reasoning, call.reasoning);
    totals.input += call.input;
    totals.output += call.output;
    if (call.model) models.set(call.model, (models.get(call.model) ?? 0) + 1);
    const bucket = buckets.findIndex(({ end }) => call.at < end);
    if (bucket >= 0) perBucket[bucket]! += allTokens(call);
  }
  return {
    ...totals, sessions, subagents: tellsSubagents ? subagents : null, calls: counted, perBucket,
    models: [...models].map(([model, times]) => ({ model, calls: times })).sort((a, b) => b.calls - a.calls || a.model.localeCompare(b.model)),
  };
}

export class TokenUsageReader {
  private readonly known = new Map<string, ReadLog>();
  private reading: Promise<Map<HarnessId, Logs>> | null = null;

  constructor(private readonly deps: { logs?: Partial<Record<HarnessId, TokenLog>>; now?: () => number } = {}) {}

  private get logs() { return this.deps.logs ?? TOKEN_LOGS; }
  private now() { return (this.deps.now ?? Date.now)(); }

  async report(range: UsageRange): Promise<TokenUsageReport> {
    // Requests made while the logs are being read share that reading.
    this.reading ??= this.readAll().finally(() => { this.reading = null; });
    const read = await this.reading;
    const to = this.now();
    const from = to - LENGTH[range];
    const buckets = usageBuckets(range, to);
    return {
      range, from, to, buckets,
      harnesses: HARNESS_IDS.map((id) => {
        const logs = read.get(id);
        return {
          id, unreadable: logs?.unreadable ?? 0,
          usage: logs ? addUp(logs.files, this.logs[id]!.tellsSubagents, from, to, buckets) : null,
        };
      }),
    };
  }

  private async readAll(): Promise<Map<HarnessId, Logs>> {
    const oldest = this.now() - KEEP;
    const result = new Map<HarnessId, Logs>();
    const seen = new Set<string>();
    for (const [id, log] of Object.entries(this.logs) as [HarnessId, TokenLog][]) {
      const paths = (await log.files()).sort();
      const read: (ReadLog | null)[] = [];
      let unreadable = 0;
      let next = 0;
      await Promise.all(Array.from({ length: AT_ONCE }, async () => {
        while (next < paths.length) {
          const index = next++;
          const file = paths[index]!;
          seen.add(file);
          try {
            read[index] = await this.readLog(file, log, oldest);
          } catch (error) {
            this.known.delete(file);
            if (!isMissing(error)) unreadable += 1;
          }
        }
      }));
      result.set(id, { files: read.filter((each): each is ReadLog => Boolean(each)), unreadable });
    }
    for (const file of this.known.keys()) if (!seen.has(file)) this.known.delete(file);
    return result;
  }

  private async readLog(file: string, log: TokenLog, oldest: number): Promise<ReadLog | null> {
    const { ino, size, mtimeMs } = await fs.stat(file);
    if (mtimeMs < oldest) { this.known.delete(file); return null; }
    let state = this.known.get(file);
    if (state && state.ino === ino && state.size === size && state.mtimeMs === mtimeMs) return state;
    // A log only grows. One that did not was written anew, so nothing that was read of it counts.
    if (!state || state.ino !== ino || size <= state.size) state = { ino, size, mtimeMs, offset: 0, parser: log.parser(file), calls: [] };
    state.calls = state.calls.filter((call) => call.at >= oldest);
    await readFrom(file, log, state, oldest);
    Object.assign(state, { size, mtimeMs });
    this.known.set(file, state);
    return state;
  }
}
