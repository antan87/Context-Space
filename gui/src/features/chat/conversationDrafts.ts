import { createDraftStore, MAX_DRAFT_LENGTH } from '../../lib/draftStorage.js';

export interface ConversationDraft {
  text: string;
  recipient?: string;
}

export type ConversationDrafts = Record<string, ConversationDraft>;

export const {
  state: conversationDraftState,
  subscribe: subscribeToDrafts,
  update: updateConversationDrafts,
  drop: dropConversationDrafts,
} = createDraftStore<ConversationDraft>('conversation');

export function moveConversationDraft(
  current: ConversationDrafts, from: string, to: string, recipient?: string,
): ConversationDrafts {
  const saved = current[from];
  if (!saved?.text || from === to) return current;
  const previous = current[to]?.text;
  const text = previous ? `${previous}\n\n${saved.text}` : saved.text;
  if (text.length > MAX_DRAFT_LENGTH) return current;
  const next = { ...current, [to]: { text, recipient } };
  delete next[from];
  return next;
}

/** A restart can reuse the ended conversation's draft when it keeps the recipient. */
export function restartConversationDraft(
  current: ConversationDrafts, to: string, recipient: string, previousId?: string,
): ConversationDrafts {
  if (current.unassigned?.text) return moveConversationDraft(current, 'unassigned', to, recipient);
  if (current[to]?.text) return current;
  return previousId && current[previousId]?.recipient === recipient
    ? moveConversationDraft(current, previousId, to, recipient)
    : current;
}
