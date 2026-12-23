import type { ConversationSnapshot } from '../../../../src/agent/conversation-types.js';

export interface ConversationViewState {
  snapshot: ConversationSnapshot | null;
  connection: 'connecting' | 'open' | 'offline';
}

export function conversationAvailability({ snapshot, connection }: ConversationViewState) {
  return {
    ended: snapshot?.status === 'ended',
    canSend: connection === 'open' && snapshot?.status === 'ready',
    canStop: connection === 'open' && snapshot?.status === 'working',
  };
}
