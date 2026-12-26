/**
 * @module core/sessions/readers/workspace-log
 * The sessions a workspace keeps itself, in its `.sessions` folder. They can be from any tool.
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { AISession, ChatMessage, NormalizedUsage, NormalizedRemainingQuota, SessionAssistant } from '../../../types.js';
import { accumulateUsage, extractRecordUsage, getFilesRecursively, isRecord, sanitizeSessionTitle, sessionTimes } from '../session-records.js';

/** The workspace's own sessions, without those a tool's history already gave. */
export async function listWorkspaceLog(workspacePath: string, known: readonly AISession[]): Promise<AISession[]> {
  const sessions: AISession[] = [];
  try {
    const wsSessionsDir = path.join(workspacePath, '.sessions');
    const sessionFiles = await getFilesRecursively(wsSessionsDir, '.jsonl').catch(() => []);
    for (const filePath of sessionFiles) {
      try {
        const content = await fs.readFile(filePath, 'utf-8');
        const lines = content.split('\n').filter(Boolean);
        if (lines.length === 0) continue;

        let sessionId = path.basename(filePath, '.jsonl');
        let assistant: SessionAssistant = 'claude';
        let title = 'AI Session';
        let messageCount = 0;
        const times = sessionTimes();
        let sessionUsage: NormalizedUsage | undefined;
        let latestQuota: NormalizedRemainingQuota | undefined;

        for (const line of lines) {
          let record: unknown;
          try { record = JSON.parse(line); } catch { continue; }
          if (!isRecord(record)) continue;
          times.add(record.timestamp);

          if (typeof record.sessionId === 'string') sessionId = record.sessionId;
          if (record.provider) {
            const p = String(record.provider).toLowerCase();
            if (p.includes('claude')) assistant = 'claude';
            else if (p.includes('codex')) assistant = 'codex';
            else if (p.includes('antigravity') || p.includes('gemini')) assistant = 'antigravity';
            else if (p.includes('copilot')) assistant = 'copilot';
            else if (p === 'pi') assistant = 'pi';
          }
          if (record.userPrompt && title === 'AI Session') {
            title = String(record.userPrompt).trim();
          }
          if (record.userPrompt || record.assistantResponse) {
            messageCount += (record.userPrompt ? 1 : 0) + (record.assistantResponse ? 1 : 0);
          }

          const { usage: turnUsage, quota: turnQuota } = extractRecordUsage(record);
          if (turnUsage) sessionUsage = accumulateUsage(sessionUsage, turnUsage);
          if (turnQuota) latestQuota = turnQuota;
        }

        if (![...known, ...sessions].some((s) => s.id === sessionId)) {
          sessions.push({
            id: sessionId,
            assistant,
            title: sanitizeSessionTitle(title),
            ...times.values(),
            messageCount: messageCount || lines.length,
            workspacePath,
            threadKind: 'unknown',
            ...(sessionUsage ? { usage: sessionUsage } : {}),
            ...(latestQuota ? { quota: latestQuota } : {}),
          });
        }
      } catch {}
    }
  } catch {}
  return sessions;
}

/** What was said in a session of the current folder's own log, or nothing when it has none. */
export async function workspaceLogTranscript(sessionId: string): Promise<ChatMessage[]> {
  const messages: ChatMessage[] = [];
  try {
    const wsSessionsDir = path.join(process.cwd(), '.sessions');
    const sessionFiles = await getFilesRecursively(wsSessionsDir, '.jsonl').catch(() => []);
    const matchFile = sessionFiles.find((f) => path.basename(f, '.jsonl') === sessionId);
    if (matchFile) {
      const content = await fs.readFile(matchFile, 'utf-8');
      const lines = content.split('\n').filter(Boolean);
      for (const line of lines) {
        try {
          const record = JSON.parse(line);
          if (record.userPrompt) {
            messages.push({
              role: 'user',
              content: String(record.userPrompt).trim(),
              timestamp: record.timestamp,
            });
          }
          if (record.assistantResponse) {
            const { usage } = extractRecordUsage(record);
            messages.push({
              role: 'assistant',
              content: String(record.assistantResponse).trim(),
              timestamp: record.timestamp,
              ...(usage ? { usage } : {}),
            });
          }
        } catch {}
      }
    }
  } catch {}
  return messages;
}
