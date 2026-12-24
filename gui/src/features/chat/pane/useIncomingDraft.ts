import { useEffect, useRef, type RefObject } from 'react';
import { useSteadyCallback } from '../../../lib/useSteadyCallback.js';

export interface IncomingDraft { id: string; text: string; workspaceKey?: string }

/** Words another part of the app wrote for this chat, like a question about a card: they go into the message box, once. */
export function useIncomingDraft({ incoming, ready, append, onSeen, pane, composer }: {
  incoming: IncomingDraft | undefined;
  /** The chat is on screen, and which draft belongs to it is known. */
  ready: boolean;
  append: (text: string) => { saved: boolean };
  onSeen: (id: string, saved: boolean) => void;
  pane: RefObject<HTMLElement | null>;
  composer: RefObject<HTMLTextAreaElement | null>;
}) {
  const seen = useRef<string>(undefined);
  const add = useSteadyCallback(append);
  useEffect(() => {
    if (!ready || !incoming || incoming.id === seen.current) return;
    seen.current = incoming.id;
    onSeen(incoming.id, add(incoming.text).saved);
    requestAnimationFrame(() => {
      const focused = document.activeElement;
      if ((focused === document.body || focused === pane.current) && composer.current?.getClientRects().length) {
        composer.current.focus({ preventScroll: true });
      }
    });
  }, [ready, incoming, add, onSeen, pane, composer]);
}
