import { createDraftStore, MAX_DRAFT_LENGTH } from '../../lib/draftStorage.js';

export interface ConversationDraft {
  text: string;
  recipient?: string;
  agentId?: string;
}

export type ConversationDrafts = Record<string, ConversationDraft>;
type DraftAgent = Pick<ConversationDraft, 'agentId' | 'recipient'>;

export const {
  state: conversationDraftState,
  subscribe: subscribeToDrafts,
  update: updateConversationDrafts,
  drop: dropConversationDrafts,
} = createDraftStore<ConversationDraft>('conversation');

export function moveConversationDraft(
  current: ConversationDrafts, from: string, to: string, agent: DraftAgent,
): ConversationDrafts {
  const saved = current[from];
  if (!saved?.text || from === to) return current;
  const previous = current[to]?.text;
  const text = previous ? `${previous}\n\n${saved.text}` : saved.text;
  if (text.length > MAX_DRAFT_LENGTH) return current;
  const next = { ...current, [to]: { text, ...agent } };
  delete next[from];
  return next;
}

/** Match by stable ID when present. Older drafts only carried the display name. */
export function restartConversationDraft(
  current: ConversationDrafts, to: string, agent: Required<DraftAgent>, previousId?: string,
): ConversationDrafts {
  if (current.unassigned?.text) return moveConversationDraft(current, 'unassigned', to, agent);
  if (current[to]?.text) return current;
  const previous = previousId && current[previousId];
  if (!previous || !previousId) return current;
  const sameAgent = previous.agentId === undefined
    ? previous.recipient === agent.recipient
    : previous.agentId === agent.agentId;
  return sameAgent ? moveConversationDraft(current, previousId, to, agent) : current;
}
