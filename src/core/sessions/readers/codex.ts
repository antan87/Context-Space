/**
 * @module core/sessions/readers/codex
 * Codex: one rollout file per session, in folders by date. Its first record names the session and its folder.
 */

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { AISession, ChatMessage, NormalizedUsage, NormalizedRemainingQuota } from '../../../types.js';
import {
  accumulateUsage, byRecentActivity, extractRecordUsage, getFilesRecursively, isInjectedContextText, isRecord, isUuid, jsonRecords,
  parsedTranscript, sanitizeSessionTitle, sessionTimes, sessionTimestamp,
} from '../session-records.js';
import { isRecordedInside, realRoots } from '../session-ownership.js';
import { cleanPath, hasEnough, type SessionReader, type SessionScanContext } from '../session-reader.js';

const codexHomeDir = () => process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
const codexRollouts = (codexHome = codexHomeDir()) => getFilesRecursively(path.join(codexHome, 'sessions'), '.jsonl');

/** Extract plain text from a Codex `response_item` message payload. */
export function codexMessageText(payload: unknown): string {
  const p = isRecord(payload) ? payload : undefined;
  const content = p?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((c: unknown) => (typeof c === 'string' ? c : (isRecord(c) && typeof c.text === 'string' ? c.text : ''))).join('');
  }
  return '';
}

/** Extract the resumable thread UUID from a Codex `session_meta` record. */
export function codexSessionId(record: unknown): string | null {
  const rec = isRecord(record) ? record : undefined;
  const payload = isRecord(rec?.payload) ? rec.payload : undefined;
  const id = rec?.type === 'session_meta' ? payload?.id : null;
  return isCodexSessionId(id) ? id : null;
}

export function isCodexSessionId(id: unknown): id is string {
  return isUuid(id);
}

export function codexThreadIdentity(meta: unknown): Pick<AISession, 'threadKind' | 'parentSessionId'> {
  const m = isRecord(meta) ? meta : undefined;
  const source = m?.source;
  if (isRecord(source) && Object.hasOwn(source, 'subagent')) {
    const subagent = isRecord(source.subagent) ? source.subagent : undefined;
    const threadSpawn = isRecord(subagent?.thread_spawn) ? subagent.thread_spawn : undefined;
    const parent = threadSpawn?.parent_thread_id;
    return { threadKind: 'subagent', ...(isUuid(parent) ? { parentSessionId: parent } : {}) };
  }
  if (source === 'subagent') return { threadKind: 'subagent' };
  // forked_from_id is a user-created fork, not proof of a subagent.
  return { threadKind: typeof source === 'string' && ['cli', 'vscode', 'exec', 'mcp'].includes(source) ? 'main' : 'unknown' };
}

/**
 * True for a Codex "user" message that the CLI wrote, not the person: its AGENTS.md instructions, environment and other
 * harness context. Newer rollouts say where each part came from (`internal_chat_message_metadata_passthrough
 * .content_item_metadata[].provenance.type`: `agents_md`, `harness`, `user`); a message is injected when none of its parts
 * is the user's. Older rollouts carry no provenance, so their text is checked: the shared prefixes, and Codex's
 * "# AGENTS.md instructions for <dir>" followed by <INSTRUCTIONS>.
 */
export function isCodexInjectedMessage(payload: unknown, text: string): boolean {
  const meta = isRecord(payload) && isRecord(payload.internal_chat_message_metadata_passthrough)
    ? payload.internal_chat_message_metadata_passthrough.content_item_metadata : undefined;
  if (Array.isArray(meta) && meta.length > 0) {
    const types = meta.map((item) => (isRecord(item) && isRecord(item.provenance) ? item.provenance.type : undefined));
    if (types.every((type) => typeof type === 'string')) return !types.includes('user');
  }
  return isInjectedContextText(text) || /^# AGENTS\.md instructions for [^\r\n]*(\r?\n)+<INSTRUCTIONS>/.test(text.trimStart());
}

// Real session_meta lines carry Codex's base instructions and measure about
// 20 KB, so a first read of 32 KB almost always suffices.
const CODEX_HEADER_READS = [32 * 1024, 256 * 1024];

/** Read the first Codex record without loading a potentially large rollout. */
async function codexSessionHeader(filePath: string): Promise<Record<string, unknown> | null> {
  const file = await fs.open(filePath, 'r');
  try {
    for (const size of CODEX_HEADER_READS) {
      const buffer = Buffer.alloc(size);
      const { bytesRead } = await file.read(buffer, 0, size, 0);
      const end = buffer.subarray(0, bytesRead).indexOf(10);
      if (end >= 0) {
        try {
          const parsed: unknown = JSON.parse(buffer.toString('utf8', 0, end));
          return isRecord(parsed) ? parsed : null;
        } catch { return null; }
      }
      if (bytesRead < size) return null; // the whole file had no line break
    }
    return null;
  } finally {
    await file.close();
  }
}

/** Workspace-independent summary of one Codex rollout. */
interface CodexRollout {
  sessionCwd: string | null;
  sessionId: string | null;
  title: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  identity: Pick<AISession, 'threadKind' | 'parentSessionId'>;
  usage?: NormalizedUsage;
  quota?: NormalizedRemainingQuota;
}

function parseCodexRollout(content: string): CodexRollout {
  let sessionCwd: string | null = null;
  let sessionId: string | null = null;
  let messageCount = 0;
  const times = sessionTimes();
  let title = 'Codex Session';
  let identity: Pick<AISession, 'threadKind' | 'parentSessionId'> = { threadKind: 'unknown' };
  let sessionUsage: NormalizedUsage | undefined;
  let reportedTotalUsage: NormalizedUsage | undefined;
  let latestQuota: NormalizedRemainingQuota | undefined;

  for (const line of content.split('\n')) {
    if (!line) continue;
    let record: unknown;
    try { record = JSON.parse(line); } catch { continue; }
    if (!isRecord(record)) continue;
    const payload = isRecord(record.payload) ? record.payload : undefined;

    times.add(record.timestamp);
    times.add(payload?.timestamp);

    if (record.type === 'session_meta') {
      if (typeof payload?.cwd === 'string') sessionCwd = payload.cwd;
      sessionId = codexSessionId(record) ?? sessionId;
      identity = codexThreadIdentity(payload);
    } else if (record.type === 'response_item' && payload?.type === 'message') {
      const role = payload.role;
      if (role !== 'user' && role !== 'assistant') continue;
      const text = codexMessageText(payload).trim();
      if (role === 'user' && (!text || isCodexInjectedMessage(payload, text))) continue;
      messageCount++;
      if (role === 'user' && title === 'Codex Session' && text) {
        title = text;
      }
    }
    // Interactive Codex writes cumulative totals in token_count events,
    // rather than a top-level usage field. Keep the latest total instead
    // of summing snapshots from each turn.
    if (record.type === 'event_msg' && payload?.type === 'token_count') {
      const info = isRecord(payload.info) ? payload.info : undefined;
      const total = isRecord(info?.total_token_usage) ? info.total_token_usage : undefined;
      if (total) {
        const parsed = extractRecordUsage({ usage: total }).usage;
        if (parsed) {
          if (typeof total.cache_write_input_tokens === 'number') {
            parsed.cachedInputTokens = (typeof total.cached_input_tokens === 'number' ? total.cached_input_tokens : 0)
              + total.cache_write_input_tokens;
          }
          reportedTotalUsage = parsed;
        }
      }
    }
    const { usage: turnUsage, quota: turnQuota } = extractRecordUsage(record);
    if (turnUsage) sessionUsage = accumulateUsage(sessionUsage, turnUsage);
    if (turnQuota) latestQuota = turnQuota;
  }

  const usage = reportedTotalUsage ?? sessionUsage;
  return {
    sessionCwd, sessionId, title: sanitizeSessionTitle(title), ...times.values(), messageCount, identity,
    ...(usage ? { usage } : {}),
    ...(latestQuota ? { quota: latestQuota } : {}),
  };
}

/** Older rollouts carry no cwd; match them by scanning their content, as before. */
async function legacyRolloutMentions(file: string, workspacePath: string): Promise<boolean> {
  const content = await fs.readFile(file, 'utf-8');
  return content.toLowerCase().includes(cleanPath(workspacePath)) || content.includes(path.basename(workspacePath));
}

// Per-rollout cwd, keyed by file path. A rollout's cwd is fixed once its
// session_meta record exists; files without one are retried when they change.
type CodexCwdEntry = { cwd: string | null; mtimeMs: number; size: number };
let codexCwdCache = new Map<string, CodexCwdEntry>();

/** Records a rollout's cwd, which never changes once written. */
function rememberCodexCwd(file: string, cwd: string): void {
  codexCwdCache.set(file, { cwd, mtimeMs: 0, size: 0 });
}

async function list({ roots, matchesCwd, targetCwd, newest }: SessionScanContext): Promise<AISession[]> {
  const sessions: AISession[] = [];
  // Codex writes a `session_meta` record (payload.cwd) followed by
  // `response_item` records (payload.type==='message', role, content[].text).
  try {
    const codexFiles = await codexRollouts();
    // Sort candidate rollout files so most recent / newest are scanned first
    const sortedCodexFiles = [...codexFiles].sort((a, b) => b.localeCompare(a));
    const MAX_CODEX_SCAN = 200;
    const newestByName = sortedCodexFiles.slice(0, MAX_CODEX_SCAN);
    // A rollout's name holds its start; a long conversation can be the most recently active, so `newest` goes by mtime.
    const filesToScan = newest === undefined ? newestByName : await byRecentActivity(newestByName);
    for (const file of filesToScan) {
      if (hasEnough(sessions, newest)) break;
      try {
        // Rollouts record their cwd up front, and it never changes. Skip
        // unrelated conversations before opening their sometimes very large logs.
        let cwd = codexCwdCache.get(file)?.cwd ?? null;
        if (!cwd) {
          const header = await codexSessionHeader(file);
          const payload = isRecord(header?.payload) ? header.payload : undefined;
          const headerCwd = header?.type === 'session_meta' ? payload?.cwd : undefined;
          if (typeof headerCwd === 'string') {
            cwd = headerCwd;
            rememberCodexCwd(file, headerCwd);
          }
        }
        if (cwd && !matchesCwd(cwd)) continue;

        const rollout = await parsedTranscript(file, parseCodexRollout);
        if (rollout.sessionCwd) rememberCodexCwd(file, rollout.sessionCwd);
        // Match on the recorded cwd; fall back to a content scan for older files.
        const matched = rollout.sessionCwd
          ? matchesCwd(rollout.sessionCwd)
          : await legacyRolloutMentions(file, roots[0]);
        if (!matched) continue;
        // Skip contentless sessions (only injected context, no real turns).
        if (rollout.messageCount === 0) continue;

        // Current rollout filenames include timestamps. The stable resume id is
        // session_meta.payload.id, not the filename.
        if (!rollout.sessionId) continue;
        sessions.push({
          id: rollout.sessionId,
          assistant: 'codex',
          title: rollout.title,
          createdAt: rollout.createdAt,
          updatedAt: rollout.updatedAt,
          messageCount: rollout.messageCount,
          workspacePath: targetCwd(rollout.sessionCwd || undefined),
          recordedCwd: rollout.sessionCwd ?? undefined,
          ...rollout.identity,
          ...(rollout.usage ? { usage: rollout.usage } : {}),
          ...(rollout.quota ? { quota: rollout.quota } : {}),
        });
      } catch {}
    }
  } catch {}
  return sessions;
}

/** Returns the cwd recorded by a rollout's session_meta record, if any. */
async function readCodexRolloutCwd(file: string): Promise<string | null> {
  const header = await codexSessionHeader(file);
  const headerPayload = isRecord(header?.payload) ? header.payload : undefined;
  if (header?.type === 'session_meta' && typeof headerPayload?.cwd === 'string') {
    return headerPayload.cwd;
  }
  for (const record of jsonRecords(await fs.readFile(file, 'utf-8'))) {
    const payload = isRecord(record.payload) ? record.payload : undefined;
    if (record.type === 'session_meta' && typeof payload?.cwd === 'string') return payload.cwd;
  }
  return null;
}

// The status overview checks up to 24 workspaces at once. Without sharing,
// each check scanned every rollout header before any of them filled the
// cache: 600 MiB of reads for one page at tier L. Callers that arrive while a
// scan is running share it.
let codexCwdsInFlight: { codexHome: string; result: Promise<string[]> } | null = null;

function getCodexCwds(codexHome: string): Promise<string[]> {
  if (codexCwdsInFlight?.codexHome === codexHome) return codexCwdsInFlight.result;
  const result = scanCodexCwds(codexHome).finally(() => {
    if (codexCwdsInFlight?.result === result) codexCwdsInFlight = null;
  });
  codexCwdsInFlight = { codexHome, result };
  return result;
}

async function scanCodexCwds(codexHome: string): Promise<string[]> {
  // Codex writes rollouts into nested YYYY/MM/DD folders, so the sessions
  // root's mtime does not change when a session starts. List the tree on
  // every call and cache per file instead.
  const codexFiles = await codexRollouts(codexHome);
  const MAX_CODEX_SCAN = 100;
  const filesToScan = [...codexFiles].sort((a, b) => b.localeCompare(a)).slice(0, MAX_CODEX_SCAN);
  const cwds: string[] = [];
  for (const file of filesToScan) {
    try {
      const cached = codexCwdCache.get(file);
      if (cached?.cwd) {
        cwds.push(cached.cwd);
        continue;
      }
      const stat = await fs.stat(file);
      if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) continue;
      const cwd = await readCodexRolloutCwd(file);
      codexCwdCache.set(file, { cwd, mtimeMs: stat.mtimeMs, size: stat.size });
      if (cwd) cwds.push(cwd);
    } catch {}
  }
  // The session list shares this map for a wider window; forget only deleted rollouts.
  const listed = new Set(codexFiles);
  for (const file of codexCwdCache.keys()) if (!listed.has(file)) codexCwdCache.delete(file);
  return cwds;
}

async function transcript(sessionId: string): Promise<ChatMessage[]> {
  const messages: ChatMessage[] = [];
  const codexFiles = await codexRollouts();
  let transcriptPath: string | null = null;

  // Filename matches are checked first for speed, but metadata is always the
  // authority; a suffix collision or renamed rollout must never select a
  // different thread.
  const candidates = [...codexFiles].sort((a, b) => {
    const aMatch = path.basename(a, '.jsonl').endsWith(sessionId) ? 0 : 1;
    const bMatch = path.basename(b, '.jsonl').endsWith(sessionId) ? 0 : 1;
    return aMatch - bMatch;
  });
  for (const file of candidates) {
    try {
      const records = [...jsonRecords(await fs.readFile(file, 'utf-8'))];
      if (records.some((record) => codexSessionId(record) === sessionId)) {
        transcriptPath = file;
        break;
      }
    } catch {
      // Ignore unreadable or concurrently-rotated rollout files.
    }
  }

  if (!transcriptPath) {
    throw new Error(`Codex session ${sessionId} not found`);
  }

  const content = await fs.readFile(transcriptPath, 'utf-8');

  for (const record of jsonRecords(content)) {
    const payload = isRecord(record.payload) ? record.payload : undefined;
    if (record.type !== 'response_item' || payload?.type !== 'message') continue;
    const role = payload.role;
    if (role === 'user' || role === 'assistant') {
      const text = codexMessageText(payload).trim();
      if (role === 'user' && isCodexInjectedMessage(payload, text)) continue;
      if (!text) continue;
      const rawTs = record.timestamp || payload.timestamp;
      const timestamp = sessionTimestamp(rawTs);
      const { usage } = extractRecordUsage(record);
      messages.push({
        role: role as 'user' | 'assistant',
        content: text,
        timestamp,
        ...(role === 'assistant' && usage ? { usage } : {}),
      });
    }
  }
  return messages;
}

/**
 * Authorize a Codex Desktop handoff using only the rollout's recorded cwd.
 * Discovery may use fuzzy matching for old files, but process-launch boundaries
 * must never treat transcript text or a workspace basename as ownership proof.
 */
export async function canOpenCodexSessionInWorkspace(
  workspacePath: string,
  repoPaths: string[],
  sessionId: string,
  platform: NodeJS.Platform = process.platform,
): Promise<boolean> {
  if (!isCodexSessionId(sessionId)) return false;
  const roots = await realRoots([workspacePath, ...repoPaths]);
  if (roots.length === 0) return false;

  const candidates = (await codexRollouts()).sort((a, b) => {
    const aMatch = path.basename(a, '.jsonl').includes(sessionId) ? 0 : 1;
    const bMatch = path.basename(b, '.jsonl').includes(sessionId) ? 0 : 1;
    if (aMatch !== bMatch) return aMatch - bMatch;
    return b.localeCompare(a);
  });
  for (const file of candidates) {
    // An unreadable or concurrently-rotated rollout has no records.
    for (const record of jsonRecords(await fs.readFile(file, 'utf-8').catch(() => ''))) {
      if (codexSessionId(record) !== sessionId) continue;
      const payload = isRecord(record.payload) ? record.payload : undefined;
      if (await isRecordedInside(roots, payload?.cwd, platform)) return true;
    }
  }
  return false;
}

export const codexSessions: SessionReader = {
  list,
  hasAny: async ({ roots, matchesCwd }) => {
    const folderName = path.basename(roots[0]);
    return (await getCodexCwds(codexHomeDir())).some((cwd) => matchesCwd(cwd) || cwd.includes(folderName));
  },
  transcript,
  ownsSession: canOpenCodexSessionInWorkspace,
  clearCache: () => { codexCwdCache = new Map(); },
};
