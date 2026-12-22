import { useSyncExternalStore } from 'react';
import { conversationTitle, messageTopic } from '../features/chat/conversationViewState.js';
import { conversationDraftState, subscribeToDrafts } from '../features/chat/conversationDrafts.js';
import { workspaceDraftKeys } from '../lib/draftStorage.js';
import { isWaitingForPerson, type ConversationSnapshot } from '../../../src/agent/conversation-types.js';
import type { Feature } from '../types.js';

const EMPTY_DRAFTS = { drafts: {}, saved: true } as ReturnType<typeof conversationDraftState>;

export function useConversationMenuState(workspace: Feature | undefined, snapshot: ConversationSnapshot | null | undefined) {
  const draftKey = workspace ? workspaceDraftKeys(workspace).current : '';
  const { drafts } = useSyncExternalStore(subscribeToDrafts, () => conversationDraftState(draftKey), () => EMPTY_DRAFTS);
  const agent = snapshot?.agentName ?? snapshot?.agent;
  const first = snapshot?.entries.find(entry => entry.kind === 'user');
  const waiting = snapshot?.entries.find(isWaitingForPerson);
  const status = waiting ? waiting.kind === 'permission' ? 'Command request' : waiting.kind === 'sign-in' ? 'Sign-in' : 'Question'
    : snapshot?.status === 'working' || snapshot?.status === 'starting' || snapshot?.status === 'stopping' ? 'Running'
      : Object.values(drafts).some(draft => draft.text.trim() || draft.files?.length) ? 'Unsent' : undefined;
  return { agent, status, waiting: Boolean(waiting), title: first?.kind === 'user' ? conversationTitle(messageTopic(first), agent) : agent };
}
