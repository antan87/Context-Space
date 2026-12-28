import type { WorkSummary } from '../../../src/agent/conversation-summary.js';
import { conversationPath, useConversationView } from '../features/chat/useConversationView.js';
import { summarizeConversation } from '../../../src/agent/conversation-summary.js';
import type { Feature } from '../types.js';
import { useWorkSummaries } from './useWorkSummaries.js';

type Known = Pick<Feature, 'branchName' | 'createdAt' | 'archivedAt'>;

/**
 * The workspace the person works in, when that is not the open one: where they last wrote to an AI. Opening a workspace
 * is only looking, until they write there. One that was made after that message is new work, not a visit.
 */
export function workedElsewhere<T extends Known>(workspaces: readonly T[], open: Known, summaries: Readonly<Record<string, WorkSummary>> | undefined, saidHere = 0): T | undefined {
  if (!summaries || open.archivedAt) return undefined;
  const here = Math.max(saidHere, summaries[open.branchName]?.saidAt ?? 0, Date.parse(open.createdAt) || 0);
  let last: T | undefined;
  let at = here;
  for (const workspace of workspaces) {
    const said = summaries[workspace.branchName]?.saidAt ?? 0;
    if (workspace.branchName !== open.branchName && !workspace.archivedAt && said > at) [last, at] = [workspace, said];
  }
  return last;
}

/** The same for the page: the open chat is live, so a message that is sent there ends the looking at once. */
export function useWorkedElsewhere(workspaces: readonly Feature[], activeIds: string[], open: Feature | undefined, attentive: boolean): Feature | undefined {
  const summaries = useWorkSummaries(activeIds, attentive).data;
  const { snapshot } = useConversationView(open && !open.archivedAt ? conversationPath(open.branchName) : null);
  return open && workedElsewhere(workspaces, open, summaries, snapshot ? summarizeConversation(snapshot).saidAt : 0);
}
