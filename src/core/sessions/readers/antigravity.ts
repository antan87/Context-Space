/**
 * @module core/sessions/readers/antigravity
 * Antigravity: `history.jsonl` names each conversation and its workspace, and the transcript lies in a folder per conversation.
 */

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { AISession, ChatMessage, NormalizedUsage, NormalizedRemainingQuota } from '../../../types.js';
import { accumulateUsage, extractRecordUsage, isRecord, sanitizeSessionTitle, sessionTimes } from '../session-records.js';
import type { SessionReader, SessionScanContext } from '../session-reader.js';

let agHistoryCache: { mtime: number; workspaces: string[] } | null = null;

/**
 * Resolves the root directory for Antigravity session storage, respecting
 * ANTIGRAVITY_CLI_HOME and GEMINI_CLI_HOME environment variables.
 */
export function getAntigravityDir(): string {
  if (process.env.ANTIGRAVITY_CLI_HOME) {
    return process.env.ANTIGRAVITY_CLI_HOME;
  }
  if (process.env.GEMINI_CLI_HOME) {
    const base = process.env.GEMINI_CLI_HOME;
    return path.basename(base) === 'antigravity-cli'
      ? base
      : path.join(base, 'antigravity-cli');
  }
  return path.join(os.homedir(), '.gemini', 'antigravity-cli');
}

async function list({ matchesCwd, targetCwd }: SessionScanContext): Promise<AISession[]> {
  const sessions: AISession[] = [];
  const agDir = getAntigravityDir();
  const agHistoryPath = path.join(agDir, 'history.jsonl');
  
  try {
    const historyContent = await fs.readFile(agHistoryPath, 'utf-8');
    const lines = historyContent.split('\n').filter(Boolean);
    const conversationsMap = new Map<string, { id: string; title: string; entries: Record<string, unknown>[] }>();

    for (const line of lines) {
      try {
        const entry: unknown = JSON.parse(line);
        if (isRecord(entry) && typeof entry.conversationId === 'string' && typeof entry.workspace === 'string' && matchesCwd(entry.workspace)) {
          if (!conversationsMap.has(entry.conversationId)) {
            conversationsMap.set(entry.conversationId, {
              id: entry.conversationId,
              title: typeof entry.display === 'string' ? entry.display : 'Untitled Conversation',
              entries: [],
            });
          }
          conversationsMap.get(entry.conversationId)!.entries.push(entry);
        }
      } catch {}
    }

    for (const [convId, convData] of conversationsMap.entries()) {
      const transcriptPath = path.join(agDir, 'brain', convId, '.system_generated', 'logs', 'transcript.jsonl');
      let messageCount = 0;
      const times = sessionTimes();
      for (const entry of convData.entries) times.add(entry.timestamp);
      let title = convData.title;
      let sessionUsage: NormalizedUsage | undefined;
      let latestQuota: NormalizedRemainingQuota | undefined;

      try {
        const transcriptContent = await fs.readFile(transcriptPath, 'utf-8');
        const transcriptLines = transcriptContent.split('\n').filter(Boolean);
        let firstUserMessage: string | null = null;

        for (const line of transcriptLines) {
          try {
            const tObj: unknown = JSON.parse(line);
            if (isRecord(tObj)) {
              times.add(tObj.timestamp);
              if (tObj.type === 'USER_INPUT' || tObj.type === 'PLANNER_RESPONSE') {
                messageCount++;
                if (tObj.type === 'USER_INPUT' && !firstUserMessage && typeof tObj.content === 'string') {
                  firstUserMessage = tObj.content;
                }
              }
              const { usage: turnUsage, quota: turnQuota } = extractRecordUsage(tObj);
              if (turnUsage) sessionUsage = accumulateUsage(sessionUsage, turnUsage);
              if (turnQuota) latestQuota = turnQuota;
            }
          } catch {}
        }

        if (firstUserMessage) {
          const cleanMatch = firstUserMessage.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/);
          title = cleanMatch ? cleanMatch[1].trim() : firstUserMessage.trim();
        }
      } catch {
        messageCount = convData.entries.length * 2;
      }

      sessions.push({
        id: convId,
        assistant: 'antigravity',
        title: sanitizeSessionTitle(title),
        ...times.values(),
        messageCount,
        workspacePath: targetCwd(typeof convData.entries[0]?.workspace === 'string' ? convData.entries[0].workspace : undefined),
        recordedCwd: typeof convData.entries[0]?.workspace === 'string' ? convData.entries[0].workspace : undefined,
        threadKind: 'unknown',
        ...(sessionUsage ? { usage: sessionUsage } : {}),
        ...(latestQuota ? { quota: latestQuota } : {}),
      });
    }
  } catch {}
  return sessions;
}

async function getAntigravityWorkspaces(agDir: string): Promise<string[]> {
  const agHistoryPath = path.join(agDir, 'history.jsonl');
  try {
    const handle = await fs.open(agHistoryPath, 'r');
    try {
      const stat = await handle.stat();
      if (agHistoryCache && agHistoryCache.mtime === stat.mtimeMs) {
        return agHistoryCache.workspaces;
      }
      const historyContent = await handle.readFile({ encoding: 'utf-8' });
      const lines = historyContent.split('\n').filter(Boolean);
      const workspaces: string[] = [];
      for (const line of lines) {
        try {
          const entry = JSON.parse(line);
          if (entry.conversationId && typeof entry.workspace === 'string') {
            workspaces.push(entry.workspace);
          }
        } catch {}
      }
      agHistoryCache = { mtime: stat.mtimeMs, workspaces };
      return workspaces;
    } finally {
      await handle.close();
    }
  } catch {
    agHistoryCache = null;
    return [];
  }
}

async function transcript(sessionId: string): Promise<ChatMessage[]> {
  const messages: ChatMessage[] = [];
  const agDir = getAntigravityDir();
  const transcriptPath = path.join(agDir, 'brain', sessionId, '.system_generated', 'logs', 'transcript.jsonl');
  const content = await fs.readFile(transcriptPath, 'utf-8');
  const lines = content.split('\n').filter(Boolean);

  for (const line of lines) {
    try {
      const obj = JSON.parse(line);
      if (obj.type === 'USER_INPUT') {
        const rawContent = obj.content || '';
        const cleanMatch = typeof rawContent === 'string' ? rawContent.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/) : null;
        const cleanContent = cleanMatch ? cleanMatch[1].trim() : (typeof rawContent === 'string' ? rawContent.trim() : '');
        if (cleanContent) {
          messages.push({
            role: 'user',
            content: cleanContent,
            timestamp: obj.created_at || obj.timestamp,
          });
        }
      } else if (obj.type === 'PLANNER_RESPONSE') {
        const content = (typeof obj.content === 'string' ? obj.content : '').trim();
        if (content) {
          const { usage } = extractRecordUsage(obj);
          messages.push({
            role: 'assistant',
            content,
            timestamp: obj.created_at || obj.timestamp,
            ...(usage ? { usage } : {}),
          });
        }
      }
    } catch {}
  }
  return messages;
}

export const antigravitySessions: SessionReader = {
  list,
  hasAny: async ({ matchesCwd }) => (await getAntigravityWorkspaces(getAntigravityDir())).some(matchesCwd),
  transcript,
  clearCache: () => { agHistoryCache = null; },
};
