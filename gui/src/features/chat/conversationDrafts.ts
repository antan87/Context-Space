import { joinFiles, MAX_CHAT_FILES, type ConversationFile } from '../../../../src/agent/conversation-types.js';
import { createDraftStore, MAX_DRAFT_LENGTH } from '../../lib/draftStorage.js';

export interface ConversationDraft {
  text: string;
  /** Already saved in the workspace; the draft only names them. */
  files?: ConversationFile[];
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

export const hasDraft = (draft: ConversationDraft | undefined): draft is ConversationDraft => Boolean(draft?.text || draft?.files?.length);

/** Changes the words, the files or both, and keeps the rest. A draft left with neither is removed. */
export function changeConversationDraft(
  current: ConversationDrafts, key: string, agent: DraftAgent, change: { text?: string; files?: ConversationFile[] },
): ConversationDrafts {
  const text = change.text ?? current[key]?.text ?? '';
  const files = change.files ?? current[key]?.files ?? [];
  const next = { ...current };
  if (text || files.length) next[key] = { text, ...(files.length ? { files } : {}), ...agent };
  else delete next[key];
  return next;
}

export function moveConversationDraft(
  current: ConversationDrafts, from: string, to: string, agent: DraftAgent,
): ConversationDrafts {
  const saved = current[from];
  if (!hasDraft(saved) || from === to) return current;
  const text = [current[to]?.text, saved.text].filter(Boolean).join('\n\n');
  const files = joinFiles(current[to]?.files, saved.files);
  if (text.length > MAX_DRAFT_LENGTH || files.length > MAX_CHAT_FILES) return current;
  const next = changeConversationDraft(current, to, agent, { text, files });
  delete next[from];
  return next;
}

/** Match by stable ID when present. Older drafts only carried the display name. */
export function restartConversationDraft(
  current: ConversationDrafts, to: string, agent: Required<DraftAgent>, previousId?: string,
): ConversationDrafts {
  if (hasDraft(current.unassigned)) return moveConversationDraft(current, 'unassigned', to, agent);
  if (hasDraft(current[to])) return current;
  const previous = previousId && current[previousId];
  if (!previous || !previousId) return current;
  const sameAgent = previous.agentId === undefined
    ? previous.recipient === agent.recipient
    : previous.agentId === agent.agentId;
  return sameAgent ? moveConversationDraft(current, previousId, to, agent) : current;
}
