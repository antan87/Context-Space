/**
 * Unsent conversation drafts kept on disk by the desktop app, free of Electron
 * imports so it can be tested without launching it.
 *
 * The desktop app gets a new port on each start, so the page's localStorage
 * from the last run belongs to another origin. Drafts are kept here instead,
 * one file per workspace, read and written through a synchronous IPC call.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Reads (value undefined) or writes (value a string) a workspace's drafts and
 * returns the reply: the saved text, true after a write, or null. Electron sends
 * a synchronous reply on the first assignment to `event.returnValue` and ignores
 * later ones, so the caller must assign this result exactly once.
 */
export function conversationDraftsReply(directory, workspace, value, report = () => {}) {
  if (typeof workspace !== 'string' || workspace.length > 8192) return null;
  const file = path.join(directory, createHash('sha256').update(workspace).digest('hex') + '.json');
  try {
    if (value === undefined) return readFileSync(file, 'utf8');
    if (typeof value !== 'string') return null;
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    writeFileSync(file + '.tmp', value, { mode: 0o600 });
    renameSync(file + '.tmp', file);
    return true;
  } catch (error) {
    if (error?.code !== 'ENOENT') report(error?.code ?? 'write failed');
    return null;
  }
}
