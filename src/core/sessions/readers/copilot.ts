/**
 * @module core/sessions/readers/copilot
 * GitHub Copilot: a SQLite store with a table of sessions and a table of turns.
 */

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { IDatabaseSync } from '../../../storage/db.js';
import type { AISession, ChatMessage } from '../../../types.js';
import { isInjectedContextText, sanitizeSessionTitle, sessionTimestamp } from '../session-records.js';
import type { SessionReader, SessionScanContext } from '../session-reader.js';

const copilotDbPath = () => process.env.COPILOT_DB_PATH || path.join(os.homedir(), '.copilot', 'session-store.db');
let copilotSessionsCache: { mtime: number; cwds: string[] } | null = null;

export interface CopilotSessionRow {
  id: string;
  cwd: string;
  summary: string | null;
  created_at: string | number | null;
  updated_at: string | number | null;
}

export interface CopilotTurnCountRow {
  n: number | null;
}

export interface CopilotFirstMessageRow {
  user_message: string | null;
}

export interface CopilotCwdRow {
  cwd: string | null;
}

export interface CopilotTranscriptTurnRow {
  user_message: string | null;
  assistant_response: string | null;
  timestamp?: string | number | null;
}

/**
 * Opens GitHub Copilot's SQLite session store (`~/.copilot/session-store.db`)
 * read-only via Node's built-in `node:sqlite`. Returns null when the store is
 * absent or the runtime lacks node:sqlite (e.g. an older bundled Node in a
 * packaged Electron build) so Copilot support degrades gracefully instead of
 * throwing. Caller must close the returned handle.
 */
export async function openCopilotDb(customPath?: string): Promise<IDatabaseSync | null> {
  try {
    const dbPath = customPath || copilotDbPath();
    await fs.access(dbPath);
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      db.exec('PRAGMA busy_timeout = 3000;');
    } catch {}
    return db as unknown as IDatabaseSync;
  } catch {
    return null;
  }
}

async function list({ matchesCwd, targetCwd }: SessionScanContext): Promise<AISession[]> {
  const sessions: AISession[] = [];
  // Copilot keeps sessions in ~/.copilot/session-store.db: a `sessions` table
  // (id, cwd, summary, timestamps) and a `turns` table (user_message /
  // assistant_response per turn). Match on `cwd` like the other harnesses.
  const copilotDb = await openCopilotDb();
  if (copilotDb) {
    try {
      const rows = copilotDb.prepare<CopilotSessionRow>(
        'SELECT id, cwd, summary, created_at, updated_at FROM sessions'
      ).all();
      const countStmt = copilotDb.prepare<CopilotTurnCountRow>(
        `SELECT
           SUM(CASE WHEN TRIM(COALESCE(user_message, '')) != '' THEN 1 ELSE 0 END)
           + SUM(CASE WHEN TRIM(COALESCE(assistant_response, '')) != '' THEN 1 ELSE 0 END) AS n
         FROM turns WHERE session_id = ?`
      );
      const firstStmt = copilotDb.prepare<CopilotFirstMessageRow>(
        `SELECT user_message FROM turns
         WHERE session_id = ? AND TRIM(COALESCE(user_message, '')) != ''
           AND TRIM(user_message) NOT LIKE '<%'
         ORDER BY turn_index LIMIT 1`
      );
      for (const row of rows) {
        if (!matchesCwd(row.cwd)) continue;

        const counted = countStmt.get(row.id);
        const messageCount = Number(counted?.n ?? 0);

        let title = (row.summary || '').trim();
        if (!title) {
          const first = firstStmt.get(row.id);
          title = (first?.user_message || '').trim();
        }
        // Skip contentless sessions (no summary and no turns).
        if (!title && messageCount === 0) continue;
        if (!title) title = 'Copilot Session';

        sessions.push({
          id: row.id,
          assistant: 'copilot',
          title: sanitizeSessionTitle(title),
          createdAt: sessionTimestamp(row.created_at) ?? '',
          updatedAt: sessionTimestamp(row.updated_at) ?? '',
          messageCount,
          workspacePath: targetCwd(row.cwd),
          recordedCwd: row.cwd,
          threadKind: 'unknown',
        });
      }
    } catch {
      // Leave Copilot out rather than fail the whole listing.
    } finally {
      try { copilotDb.close(); } catch {}
    }
  }
  return sessions;
}

async function getCopilotCwds(): Promise<string[]> {
  const dbPath = copilotDbPath();
  try {
    const stat = await fs.stat(dbPath);
    if (copilotSessionsCache && copilotSessionsCache.mtime === stat.mtimeMs) {
      return copilotSessionsCache.cwds;
    }
    const copilotDb = await openCopilotDb();
    if (!copilotDb) return [];
    try {
      const rows = copilotDb.prepare<CopilotCwdRow>('SELECT cwd FROM sessions').all();
      const cwds = rows.map((r) => r.cwd).filter((c): c is string => typeof c === 'string');
      copilotSessionsCache = { mtime: stat.mtimeMs, cwds };
      return cwds;
    } finally {
      try { copilotDb.close(); } catch {}
    }
  } catch {
    copilotSessionsCache = null;
    return [];
  }
}

async function transcript(sessionId: string): Promise<ChatMessage[]> {
  const messages: ChatMessage[] = [];
  const copilotDb = await openCopilotDb();
  if (!copilotDb) {
    throw new Error('Copilot session store is unavailable in this runtime.');
  }
  try {
    const turns = copilotDb.prepare<CopilotTranscriptTurnRow>(
      'SELECT user_message, assistant_response, timestamp FROM turns WHERE session_id = ? ORDER BY turn_index'
    ).all(sessionId);
    for (const t of turns) {
      const user = (t.user_message || '').trim();
      const assistantText = (t.assistant_response || '').trim();
      const ts = t.timestamp ? String(t.timestamp) : undefined;
      // Skip Copilot's injected <system_reminder> pseudo-turns.
      if (user && !isInjectedContextText(user)) {
        messages.push({ role: 'user', content: user, timestamp: ts });
      }
      if (assistantText) messages.push({ role: 'assistant', content: assistantText, timestamp: ts });
    }
  } finally {
    try { copilotDb.close(); } catch {}
  }
  return messages;
}

export const copilotSessions: SessionReader = {
  list,
  hasAny: async ({ matchesCwd }) => (await getCopilotCwds()).some(matchesCwd),
  transcript,
  clearCache: () => { copilotSessionsCache = null; },
};
