/**
 * @module core/sessions/session-reader
 * What one tool's history must answer. Each tool has its own reader in ./readers, listed in ./session-readers.ts.
 */

import * as path from 'node:path';
import type { AISession, ChatMessage } from '../../types.js';

export interface SessionLocationContext {
  /** The workspace folder first, then its repositories. */
  roots: [workspacePath: string, ...repoPaths: string[]];
  matchesCwd(this: void, cwd?: string): boolean;
}

export interface SessionScanContext extends SessionLocationContext {
  /** The folder a session belongs to: its repository, its own folder in the workspace, or the workspace. */
  targetCwd(this: void, cwd?: string): string;
  /** Only this many resumable sessions are needed, so a reader may stop once it has them. */
  newest?: number;
}

export interface SessionReader {
  list(context: SessionScanContext): Promise<AISession[]>;
  /** Whether there is any session, without reading transcripts. */
  hasAny(context: SessionLocationContext): Promise<boolean>;
  transcript(sessionId: string): Promise<ChatMessage[]>;
  /** The tool's own strict proof that a session was recorded in the workspace, where its records allow one. */
  ownsSession?(workspacePath: string, repoPaths: string[], sessionId: string): Promise<boolean>;
  clearCache?(): void;
}

/** A conversation the user can continue: its own thread, recorded in a folder. */
export const isResumableSession = (session: AISession): boolean => session.threadKind !== 'subagent' && Boolean(session.recordedCwd);

export const hasEnough = (sessions: readonly AISession[], newest: number | undefined): boolean =>
  newest !== undefined && sessions.filter(isResumableSession).length >= newest;

/** A path to compare: absolute, without a trailing separator, and in one case on Windows. */
export function cleanPath(p: string): string {
  const resolved = path.resolve(p).replace(/[/\\]+$/, '');
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** How the readers match a recorded folder to this workspace. */
export function scanContext(workspacePath: string, repoPaths: string[], newest?: number): SessionScanContext {
  const within = (cwd: string, root: string) => cwd === root || cwd.startsWith(root + path.sep);
  const workspace = cleanPath(workspacePath);
  const repos = repoPaths.map(cleanPath);
  return {
    roots: [workspacePath, ...repoPaths],
    matchesCwd: (cwd) => Boolean(cwd) && [workspace, ...repos].some((root) => within(cleanPath(cwd!), root)),
    targetCwd: (cwd) => {
      if (!cwd) return workspacePath;
      const repo = repos.findIndex((root) => within(cleanPath(cwd), root));
      if (repo >= 0) return repoPaths[repo];
      return within(cleanPath(cwd), workspace) ? cwd : workspacePath;
    },
    ...(newest === undefined ? {} : { newest }),
  };
}
