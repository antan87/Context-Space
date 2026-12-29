/**
 * What the parts of a chat (its queue, the messages between agents, limits, settings) may ask of the chat itself.
 * `conversations.ts` provides it, so the parts need not know each other or the class.
 */
import type { ConversationRoom, ParticipantSession, SendMessageOptions } from './conversation-room.js';
import type { ConversationFile } from './conversation-types.js';

export interface ChatHost {
  /** Whether this chat is still open in its workspace, shown or not, and was not closed or replaced meanwhile. */
  isOpen(cwd: string, room: ConversationRoom): boolean;
  /** Whether the workspace is being closed: nothing new may start in it. */
  isEnding(cwd: string): boolean;
  /** Whether the app is shutting down. */
  isDisposed(): boolean;
  /** Saves the chat, and throws when that fails. */
  save(cwd: string, room: ConversationRoom): void;
  /** Saves the chat, and tells in the chat when that fails. */
  trySave(cwd: string, room: ConversationRoom): void;
  /** Tells everyone who watches this chat that it changed. */
  changed(cwd: string, room: ConversationRoom): void;
  /** The person wrote a message, and it was given to an agent. */
  personWrote(cwd: string): void;
  /** An agent is free again, so whatever waits may go on. */
  goOn(cwd: string, room: ConversationRoom): void;
  /** Sends a message as the person. Throws when the workspace is closing or an agent it is for is not ready. */
  send(cwd: string, room: ConversationRoom, text: string, options?: SendMessageOptions): void;
  /** Gives one agent something to answer. */
  startTurn(
    cwd: string,
    room: ConversationRoom,
    participant: ParticipantSession,
    text: string,
    sourceEntryId: string,
    sequenceId: string | undefined,
    exchangeId?: string,
    files?: ConversationFile[],
  ): void;
  /** Stops what one agent is doing. With `preserveSequence` the agents that wait for their turn still get it. */
  stopTurn(cwd: string, id: string, turnId: string, participantId?: string, preserveSequence?: boolean): Promise<void>;
}
