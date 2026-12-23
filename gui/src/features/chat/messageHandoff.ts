import type { RoomParticipantSnapshot } from '../../../../src/agent/conversation-types.js';

/** What a message offers about the agent that wrote it, in plain values: the same offer does not draw a message again. */
export interface MessageHandoff {
  /** Unset when there is nothing to offer: one agent in the chat, or an agent that is not in it. */
  authorId?: string;
  authorAlias?: string;
  /** Another agent that can look at the message. */
  peerId?: string;
  peerAlias?: string;
  canDismiss: boolean;
  disabled: boolean;
  onPrefillReview: (peerId: string, peerAlias: string, authorLabel: string) => void;
  onDismiss: (participantId: string) => void;
}

export function messageHandoff(authorId: string | undefined, participants: readonly RoomParticipantSnapshot[]): Pick<MessageHandoff, 'authorId' | 'authorAlias' | 'peerId' | 'peerAlias' | 'canDismiss'> {
  const author = authorId && participants.length > 1 ? participants.find((participant) => participant.id === authorId) : undefined;
  if (!author) return { canDismiss: false };
  const peer = participants.find((participant) => participant.id !== author.id && participant.status !== 'ended');
  // The first agent in the chat cannot be sent away.
  return { authorId: author.id, authorAlias: author.alias, peerId: peer?.id, peerAlias: peer?.alias, canDismiss: author !== participants[0] };
}
