import { useEffect, useRef, type FormEvent } from 'react';
import type { ConversationFile } from '../../../../../src/agent/conversation-types.js';
import { sentTargets, suggestionTargets, type MessageTargets, type Recipients, type messageAvailability } from './messageTargets.js';
import type { RoomView } from './roomView.js';
import type { ConversationActions } from './useConversationActions.js';
import type { MessageDraft } from './useMessageDraft.js';

interface QueuedRequest extends MessageTargets {
  conversationId: string | null;
  text: string;
  files: ConversationFile[];
  id: string;
  afterReset: boolean;
}

const sameFiles = (a: readonly ConversationFile[], b: readonly ConversationFile[]) =>
  a.length === b.length && a.every((file, index) => file.id === b[index]?.id);

/** Sends what is in the message box, or puts it in the queue while the agents it is for are busy. */
export function useSendMessage({ conversationId, room, recipients, availability, connected, draft, actions, onSent }: {
  conversationId: string | null;
  room: RoomView;
  recipients: Recipients;
  availability: ReturnType<typeof messageAvailability>;
  connected: boolean;
  draft: MessageDraft;
  actions: ConversationActions;
  /** A message went to the agent now, not to the queue. Called when it leaves, and again once it has arrived. */
  onSent: { leaves: () => void; arrived: () => void };
}) {
  const { act, pending } = actions;
  const { canSend, canQueue, afterReset } = availability;
  const queued = useRef<QueuedRequest | null>(null);
  useEffect(() => {
    if (queued.current && queued.current.conversationId !== conversationId) queued.current = null;
  }, [conversationId]);

  function submit(event: FormEvent) {
    event.preventDefault();
    const { text, files } = draft;
    const goesTo = sentTargets(recipients, room);
    // A queued request whose answer was lost is retried as itself in the same conversation, even once the
    // turn ended, so the server can tell it already has it and it is never sent a second time.
    const last = queued.current;
    const again = last !== null && last.conversationId === conversationId && last.text === text && sameFiles(last.files, files);
    if (!pending && draft.hasMessage && ((!canSend && canQueue) || (again && connected && !room.ended))) {
      // A retry of the same words in the same room keeps its ID and targets, so the queue never duplicates or drops routing.
      const request = again ? last : { conversationId, text, files, id: crypto.randomUUID(), afterReset, ...goesTo };
      queued.current = request;
      void act({
        action: 'queue',
        queuedId: request.id,
        text,
        ...(request.afterReset ? { afterReset: true } : {}),
        ...(files.length ? { files } : {}),
        ...(request.targetParticipantIds ? { targetParticipantIds: request.targetParticipantIds } : {}),
        ...(request.turnMode ? { turnMode: request.turnMode } : {}),
      }, () => {
        if (queued.current?.id === request.id) queued.current = null;
        draft.clear();
      });
      return;
    }
    if (!canSend || pending || !draft.hasMessage || room.empty) return;
    onSent.leaves();
    void act({ action: 'send', text, ...(files.length ? { files } : {}), ...goesTo }, () => {
      onSent.arrived();
      draft.clear();
    });
  }

  /** Sends a question the app suggested. The message box keeps what is in it. */
  function ask(text: string, onAsked: () => void) {
    if (pending || !conversationId || room.ended || room.empty) return;
    const goesTo = suggestionTargets(recipients.targets, room);
    if (!canSend && canQueue) {
      void act({ action: 'queue', queuedId: crypto.randomUUID(), text, ...(afterReset ? { afterReset } : {}), ...goesTo }, onAsked);
      return;
    }
    if (!canSend) return;
    onSent.leaves();
    void act({ action: 'send', text, ...goesTo }, () => {
      onSent.arrived();
      onAsked();
    });
  }

  return { submit, ask };
}
