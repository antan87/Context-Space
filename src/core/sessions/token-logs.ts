/**
 * @module core/sessions/token-logs
 * Where each AI tool keeps its logs, and how one line of them counts. To count a new tool, add one entry to `TOKEN_LOGS`.
 */
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { HarnessId } from '../../shared/harness-ids.js';
import type { TokenTotals } from '../../shared/token-usage.js';
import { codexThreadIdentity, getAntigravityDir } from './session-finder.js';

/** One request to a model. */
export interface ModelCall extends TokenTotals {
  at: number;
  model: string | null;
  /** The same request written twice, in one log or in several, has the same id. */
  id?: string;
}

/** Reads one log from its first line on. It keeps what later lines need, so a log that grew is read from where it ended. */
export interface LogParser {
  /** Null when the line is no model call. */
  line(record: Record<string, unknown>): ModelCall | null;
  /** The log belongs to a helper that an agent started. */
  subagent?: boolean;
}

export interface TokenLog {
  files(): Promise<string[]>;
  /** A line without any of these is skipped without parsing it: most of a log is text and tool output. */
  marks: readonly string[];
  parser(file: string): LogParser;
  tellsSubagents: boolean;
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0);
const countOrNull = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : null);
const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);
const time = (value: unknown): number => (typeof value === 'string' ? Date.parse(value) : NaN);

async function jsonlFiles(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const found = await Promise.all(entries.map(async (entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return jsonlFiles(full);
    return entry.isFile() && entry.name.endsWith('.jsonl') ? [full] : [];
  }));
  return found.flat();
}

const claude: TokenLog = {
  files: () => jsonlFiles(path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects')),
  marks: ['"usage"'],
  tellsSubagents: true,
  parser: (file) => {
    const named = path.basename(file).startsWith('agent-');
    let ownCalls = false;
    const parser: LogParser = { subagent: named, line(entry) {
      const message = record(entry.message);
      const usage = record(message?.usage);
      // "<synthetic>" is a message Claude Code wrote itself, without a model.
      if (entry.type !== 'assistant' || !message || !usage || message.model === '<synthetic>') return null;
      // A session can hold a helper's lines beside its own; a helper's log holds nothing else.
      ownCalls ||= entry.isSidechain !== true;
      parser.subagent = named || !ownCalls;
      return {
        at: time(entry.timestamp), model: text(message.model),
        // Each part of one answer repeats the usage of the whole request.
        id: text(entry.requestId) ?? text(message.id) ?? undefined,
        cacheRead: countOrNull(usage.cache_read_input_tokens), cacheWrite: countOrNull(usage.cache_creation_input_tokens),
        input: count(usage.input_tokens), output: count(usage.output_tokens),
        reasoning: countOrNull(record(usage.output_tokens_details)?.thinking_tokens),
      };
    } };
    return parser;
  },
};

const CODEX_FIELDS = ['input_tokens', 'cached_input_tokens', 'cache_write_input_tokens', 'output_tokens', 'reasoning_output_tokens'] as const;

function codexParser(): LogParser {
  let model: string | null = null;
  let before: Record<string, unknown> | undefined;
  let started = false;
  const parser: LogParser = {
    line(entry) {
      const payload = record(entry.payload);
      if (entry.type === 'session_meta' && !started) {
        started = true;
        parser.subagent = codexThreadIdentity(payload).threadKind === 'subagent';
      }
      if (entry.type === 'turn_context') model = text(payload?.model) ?? model;
      const info = payload?.type === 'token_count' ? record(payload.info) : undefined;
      const total = record(info?.total_token_usage);
      if (!info || !total) return null;
      const last = before;
      before = total;
      // The totals add up over the session, and are written again without a new call.
      if (last && CODEX_FIELDS.every((field) => last[field] === total[field])) return null;
      // Without an earlier total, or after a restart from zero, only the last call's own numbers are certain.
      const fresh = !last || count(total.input_tokens) < count(last.input_tokens) || count(total.output_tokens) < count(last.output_tokens);
      const own = fresh ? record(info.last_token_usage) ?? total : total;
      const part = (field: typeof CODEX_FIELDS[number]) => {
        const value = countOrNull(own[field]);
        return value === null ? null : Math.max(0, value - (fresh ? 0 : count(last[field])));
      };
      const cacheRead = part('cached_input_tokens');
      const cacheWrite = part('cache_write_input_tokens');
      return {
        at: time(entry.timestamp), model, cacheRead, cacheWrite,
        // Codex counts cached tokens as input too.
        input: Math.max(0, (part('input_tokens') ?? 0) - (cacheRead ?? 0) - (cacheWrite ?? 0)),
        output: part('output_tokens') ?? 0, reasoning: part('reasoning_output_tokens'),
      };
    },
  };
  return parser;
}

const codex: TokenLog = {
  async files() {
    const home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
    const [active, archived] = await Promise.all(['sessions', 'archived_sessions'].map((folder) => jsonlFiles(path.join(home, folder))));
    const names = new Set(active!.map((file) => path.basename(file)));
    return [...active!, ...archived!.filter((file) => !names.has(path.basename(file)))];
  },
  marks: ['"token_count"', '"turn_context"', '"session_meta"'],
  tellsSubagents: true,
  parser: codexParser,
};

const antigravity: TokenLog = {
  async files() {
    const cli = getAntigravityDir();
    const homes = [...new Set([cli, path.join(path.dirname(cli), 'antigravity')])];
    const logs = await Promise.all(homes.map(async (home) => {
      const sessions = await fs.readdir(path.join(home, 'brain')).catch(() => []);
      // Beside this file lie the same steps again, in full and in chunks.
      return sessions.map((session) => path.join(home, 'brain', session, '.system_generated', 'logs', 'transcript.jsonl'));
    }));
    return logs.flat();
  },
  marks: ['"output_tokens"'],
  tellsSubagents: false,
  parser: () => ({
    line(entry) {
      if (typeof entry.output_tokens !== 'number') return null;
      return {
        at: time(entry.created_at), model: text(entry.model),
        cacheRead: countOrNull(entry.cache_read_tokens), cacheWrite: null,
        input: count(entry.input_tokens), output: count(entry.output_tokens), reasoning: countOrNull(entry.thinking_tokens),
      };
    },
  }),
};

const pi: TokenLog = {
  files: () => jsonlFiles(path.join(process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), '.pi', 'agent'), 'sessions')),
  marks: ['"usage"'],
  tellsSubagents: false,
  parser: () => ({
    line(entry) {
      const message = record(entry.message);
      const usage = record(message?.usage);
      if (entry.type !== 'message' || message?.role !== 'assistant' || !usage) return null;
      return {
        at: time(entry.timestamp), model: text(message.model), id: text(message.responseId) ?? undefined,
        cacheRead: countOrNull(usage.cacheRead), cacheWrite: countOrNull(usage.cacheWrite),
        input: count(usage.input), output: count(usage.output), reasoning: countOrNull(usage.reasoning),
      };
    },
  }),
};

/** A tool without an entry shows "Not reported". */
export const TOKEN_LOGS: Partial<Record<HarnessId, TokenLog>> = { claude, antigravity, codex, pi };
