/**
 * @module core/sessions/readers/claude
 * Claude Code: one JSON Lines file per session, in a folder named after the project's path.
 */

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { AISession, ChatMessage, NormalizedUsage, NormalizedRemainingQuota } from '../../../types.js';
import {
  accumulateUsage, byRecentActivity, extractRecordUsage, isRecord, isUuid, jsonRecords, parsedTranscript, sanitizeSessionTitle,
  sessionTimes, sessionTimestamp,
} from '../session-records.js';
import { isRecordedInside, realRoots } from '../session-ownership.js';
import { hasEnough, type SessionLocationContext, type SessionReader, type SessionScanContext } from '../session-reader.js';

function claudeProjectsDir(): string {
  return path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
}

/**
 * Derives the directory name that Claude Code uses inside `~/.claude/projects/`
 * for a given absolute project directory path.
 *
 * Claude Code replaces EVERY non-alphanumeric character with a hyphen and does
 * not collapse runs, so a Windows path like `C:\Users\a.b\Git\improve_las`
 * becomes `C--Users-a-b-Git-improve-las` (the drive colon and the `\` each map
 * to their own dash → `C--`, and the `.` in the user name becomes a dash).
 */
export function getClaudeProjectFolderName(absolutePath: string): string {
  const trimmed = absolutePath.replace(/[/\\]+$/, '');
  return trimmed.replace(/[^a-zA-Z0-9]/g, '-');
}

/** Extract plain text from a Claude transcript record's message. */
export function claudeRecordText(record: unknown): string {
  const rec = isRecord(record) ? record : undefined;
  const msg = isRecord(rec?.message) ? rec.message : undefined;
  const raw = (typeof msg?.text === 'string' ? msg.text : undefined)
    ?? msg?.content
    ?? (typeof rec?.text === 'string' ? rec.text : undefined)
    ?? '';
  if (typeof raw === 'string') return raw;
  if (Array.isArray(raw)) {
    return raw
      .map((b: unknown) => {
        if (typeof b === 'string') return b;
        if (isRecord(b)) {
          if (typeof b.text === 'string') return b.text;
          if (typeof b.content === 'string') return b.content;
        }
        return '';
      })
      .join(' ');
  }
  return '';
}

/**
 * True for a Claude "user" record that is CLI-injected noise rather than a
 * typed prompt: meta caveats, slash-command wrappers, command stdout, or a
 * tool-result payload. These pollute session titles and loaded transcripts.
 */
export function isNoiseUserRecord(record: unknown, text: string): boolean {
  const rec = isRecord(record) ? record : undefined;
  if (rec?.isMeta) return true;
  // Content that is only tool_result / non-text blocks isn't a real prompt.
  const msg = isRecord(rec?.message) ? rec.message : undefined;
  const raw = msg?.content;
  if (Array.isArray(raw) && !raw.some((b: unknown) => typeof b === 'string' || (isRecord(b) && b.type === 'text'))) {
    return true;
  }
  const t = text.trimStart();
  if (t === '') return true;
  return /^<(command-name|command-message|command-args|local-command-stdout|local-command-caveat|bash-input|bash-stdout|bash-stderr)>/.test(t);
}

/** Workspace-independent summary of one Claude transcript. */
function parseClaudeTranscript(content: string, sessionId: string, fileName: string): Omit<AISession, 'workspacePath'> {
  let messageCount = 0;
  const times = sessionTimes();
  let title = 'Claude Session';
  let recordedCwd: string | undefined;
  let threadKind: AISession['threadKind'] = fileName.startsWith('agent-') ? 'subagent' : 'unknown';
  let sessionUsage: NormalizedUsage | undefined;
  let latestQuota: NormalizedRemainingQuota | undefined;

  for (const line of content.split('\n')) {
    if (!line) continue;
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(record)) continue;
    times.add(record.timestamp);

    if (record.sessionId === sessionId && typeof record.cwd === 'string') recordedCwd ??= record.cwd;
    if (record.isSidechain === true) threadKind = 'subagent';
    else if (record.isSidechain === false && threadKind === 'unknown') threadKind = 'main';

    if (record.type === 'user' || record.type === 'assistant') {
      const text = claudeRecordText(record);
      // CLI-injected caveats, slash commands and tool results aren't
      // real turns — exclude them from the count and the title.
      const isNoise = record.type === 'user' && isNoiseUserRecord(record, text);
      if (isNoise) continue;
      messageCount++;
      if (record.type === 'user' && title === 'Claude Session' && text.trim()) {
        title = text.trim();
      }
    }
    const { usage: turnUsage, quota: turnQuota } = extractRecordUsage(record);
    if (turnUsage) sessionUsage = accumulateUsage(sessionUsage, turnUsage);
    if (turnQuota) latestQuota = turnQuota;
  }

  return {
    id: sessionId,
    assistant: 'claude',
    title: sanitizeSessionTitle(title),
    ...times.values(),
    messageCount,
    recordedCwd,
    threadKind,
    ...(sessionUsage ? { usage: sessionUsage } : {}),
    ...(latestQuota ? { quota: latestQuota } : {}),
  };
}

async function list({ roots, newest }: SessionScanContext): Promise<AISession[]> {
  const sessions: AISession[] = [];
  try {
    const candidateTargets = roots.map((root) => ({ folder: getClaudeProjectFolderName(root), targetPath: root }));

    const transcripts: Array<{ filePath: string; targetPath: string }> = [];
    for (const { folder, targetPath } of candidateTargets) {
      const projectPath = path.join(claudeProjectsDir(), folder);
      try {
        const files = await fs.readdir(projectPath);
        for (const file of files.filter(f => f.endsWith('.jsonl'))) transcripts.push({ filePath: path.join(projectPath, file), targetPath });
      } catch {}
    }
    const targetOf = new Map(transcripts.map((entry) => [entry.filePath, entry.targetPath]));
    const ordered = newest === undefined ? transcripts.map((entry) => entry.filePath) : await byRecentActivity(transcripts.map((entry) => entry.filePath));
    for (const filePath of ordered) {
      if (hasEnough(sessions, newest)) break;
      const file = path.basename(filePath);
      const sessionId = path.basename(file, '.jsonl');
      try {
        const parsed = await parsedTranscript(filePath, (content) => parseClaudeTranscript(content, sessionId, file));
        sessions.push({ ...parsed, workspacePath: targetOf.get(filePath)! });
      } catch {}
    }
  } catch {}
  return sessions;
}

/** A project folder with a transcript in it is enough; none is opened. */
async function hasAny({ roots }: SessionLocationContext): Promise<boolean> {
  for (const root of roots) {
    const files = await fs.readdir(path.join(claudeProjectsDir(), getClaudeProjectFolderName(root))).catch(() => [] as string[]);
    if (files.some((f) => f.endsWith('.jsonl'))) return true;
  }
  return false;
}

async function transcript(sessionId: string): Promise<ChatMessage[]> {
  const messages: ChatMessage[] = [];
  const projectFolders = await fs.readdir(claudeProjectsDir()).catch(() => [] as string[]);
  let transcriptPath: string | null = null;

  for (const folder of projectFolders) {
    const p = path.join(claudeProjectsDir(), folder, `${sessionId}.jsonl`);
    try {
      await fs.access(p);
      transcriptPath = p;
      break;
    } catch {}
  }

  if (!transcriptPath) {
    throw new Error(`Claude session ${sessionId} not found`);
  }

  const content = await fs.readFile(transcriptPath, 'utf-8');

  for (const record of jsonRecords(content)) {
    const isUser = record.type === 'user' || record.role === 'user';
    const isAssistant = record.type === 'assistant' || record.role === 'assistant';
    if (!isUser && !isAssistant) continue;

    const cleanText = claudeRecordText(record).trim();
    // Drop CLI-injected caveats/slash-commands/tool-results and empty turns.
    if (isUser && isNoiseUserRecord(record, cleanText)) continue;
    if (!cleanText) continue;

    const rawTs = record.timestamp || record.created_at;
    const timestamp = sessionTimestamp(rawTs);

    if (isUser) {
      messages.push({
        role: 'user',
        content: cleanText,
        timestamp,
      });
    } else {
      const { usage } = extractRecordUsage(record);
      messages.push({
        role: 'assistant',
        content: cleanText,
        timestamp,
        ...(usage ? { usage } : {}),
      });
    }
  }
  return messages;
}

/**
 * Verify that a Claude transcript belongs to the workspace, before the CLI or Desktop continues it.
 * Claude project folder names are lossy, so the folder and filename alone are
 * never enough: the exact UUID and a canonical recorded cwd must both match.
 */
export async function canTransferClaudeSessionInWorkspace(
  workspacePath: string,
  repoPaths: string[],
  sessionId: string,
  platform: NodeJS.Platform = process.platform,
): Promise<boolean> {
  if (!isUuid(sessionId)) return false;
  const candidatePaths = [workspacePath, ...repoPaths];
  const roots = await realRoots(candidatePaths);
  if (roots.length === 0) return false;

  const files = new Set(candidatePaths.map((candidate) =>
    path.join(claudeProjectsDir(), getClaudeProjectFolderName(candidate), `${sessionId}.jsonl`)));
  for (const file of files) {
    // A missing or concurrently-rotated transcript has no records.
    for (const record of jsonRecords(await fs.readFile(file, 'utf-8').catch(() => ''))) {
      if (record.sessionId === sessionId && await isRecordedInside(roots, record.cwd, platform)) return true;
    }
  }
  return false;
}

export const claudeSessions: SessionReader = { list, hasAny, transcript, ownsSession: canTransferClaudeSessionInWorkspace };
