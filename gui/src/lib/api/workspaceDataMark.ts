import { perfMark } from '../perfMarks.js';

/**
 * Tells the timing tools in perf/ that a workspace's changes or saved sessions arrived, and whether they are used:
 * a reply for a workspace the user already left is dropped.
 */
export function markWorkspaceData(workspace: string, kind: 'changes' | 'sessions', signal: AbortSignal): void {
  perfMark('cs:ws-data', { id: workspace, kind, applied: !signal.aborted });
}
