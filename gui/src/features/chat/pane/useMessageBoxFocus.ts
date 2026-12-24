import { useEffect, useLayoutEffect, type RefObject } from 'react';
import type { ConversationViewState } from '../conversationViewState.js';
import type { useConversationAgents } from '../useConversationAgents.js';

/**
 * Puts the keyboard where the person goes on: in the message box when the chat can take a message, and while an agent is
 * chosen, in the question or on the first agent. Only when it is nowhere else, or on the pane itself.
 */
export function useMessageBoxFocus({ pane, composer, active, selecting, canSend, agents, connection, pending, showQuestion }: {
  pane: RefObject<HTMLElement | null>;
  composer: RefObject<HTMLTextAreaElement | null>;
  active: boolean;
  selecting: boolean;
  canSend: boolean;
  agents: ReturnType<typeof useConversationAgents>;
  connection: ConversationViewState['connection'];
  pending: boolean;
  showQuestion: boolean;
}) {
  const { data, isError, isFetching } = agents;
  // Again whenever what can be focused may have changed.
  useLayoutEffect(() => {
    if (!active || !selecting || document.activeElement !== pane.current) return;
    const target = composer.current ?? pane.current?.querySelector<HTMLElement>('[data-conversation-agent]:not(:disabled)');
    target?.focus({ preventScroll: true });
  }, [pane, composer, active, selecting, data, isError, isFetching, connection, pending, showQuestion]);

  useEffect(() => {
    const focused = document.activeElement;
    if (canSend && active && !selecting && (focused === document.body || focused === pane.current)) {
      composer.current?.focus({ preventScroll: true });
    }
  }, [pane, composer, active, canSend, selecting]);
}
