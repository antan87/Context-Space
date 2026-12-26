/**
 * @module core/sessions/session-finder
 * The saved conversations of a workspace, from the history each AI tool keeps on this computer. How a tool keeps it is
 * known only by its reader in ./readers.
 */

import type { AISession, ChatMessage, SessionAssistant } from '../../types.js';
import { HARNESSES, isHarnessId, type SessionSource } from '../../harnesses/registry.js';
import { listWorkspaceLog, workspaceLogTranscript } from './readers/workspace-log.js';
import { clearParsedTranscripts, isUuid } from './session-records.js';
import { scanContext } from './session-reader.js';
import { SESSION_READERS, sessionReader } from './session-readers.js';

/**
 * Every saved session of the workspace from the AI tools' history, newest first. With `newest`, only that many
 * resumable sessions per Claude and Codex are needed: their history is read in order of last activity and the scan
 * stops once they are found, instead of parsing every transcript (hundreds of megabytes on a busy machine).
 *
 * @param source - Only this tool's history, so a list can fill in as each one is read.
 */
export async function findSessions(workspacePath: string, repoPaths: string[] = [], source?: SessionSource, options: { newest?: number } = {}): Promise<AISession[]> {
  const context = scanContext(workspacePath, repoPaths, options.newest);
  const sessions: AISession[] = [];
  for (const [id, reader] of SESSION_READERS) {
    if (!source || source === id) sessions.push(...await reader.list(context));
  }
  if (!source || source === 'workspace') sessions.push(...await listWorkspaceLog(workspacePath, sessions));
  return sessions.sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0));
}

/** The tools with a saved session in the workspace. Reads as little as each tool allows, never whole transcripts. */
export async function findActiveAssistants(workspacePath: string, repoPaths: string[] = []): Promise<SessionAssistant[]> {
  const context = scanContext(workspacePath, repoPaths);
  const active: SessionAssistant[] = [];
  for (const [id, reader] of SESSION_READERS) {
    if (await reader.hasAny(context)) active.push(id);
  }
  return active;
}

/**
 * Whether the tool's own strict check lets this session be continued in the workspace. A tool without such a check
 * passes, so a caller must still compare the listed session's recorded folder with the workspace.
 */
export async function passesOwnershipCheck(assistant: string, workspacePath: string, repoPaths: string[], sessionId: string): Promise<boolean> {
  return await sessionReader(assistant)?.ownsSession?.(workspacePath, repoPaths, sessionId) ?? true;
}

/** What was said in a session, from the tool's history or else from the current folder's own log. */
export async function getSessionTranscript(assistant: string, sessionId: string): Promise<ChatMessage[]> {
  // The id becomes part of a file path.
  if (!isUuid(sessionId)) throw new Error(`Invalid ${isHarnessId(assistant) ? HARNESSES[assistant].name : assistant} session id`);
  const messages = await sessionReader(assistant)?.transcript(sessionId) ?? [];
  return messages.length ? messages : workspaceLogTranscript(sessionId);
}

/** Forgets what was read before (for tests). */
export function clearSessionFinderCache(): void {
  clearParsedTranscripts();
  for (const [, reader] of SESSION_READERS) reader.clearCache?.();
}
