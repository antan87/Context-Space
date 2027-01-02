import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import type { ConversationSnapshot } from '../../../../../src/agent/conversation-types.js';
import { useReplaceAddress } from '../../../lib/useReplaceAddress.js';
import { useSteadyCallback } from '../../../lib/useSteadyCallback.js';

/** Whether the person is choosing an agent for a new chat: there is no chat yet, or they asked for another one. */
export function useAgentPicker({ workspaceId, active, known, drawn, open, snapshot }: {
  workspaceId: string;
  active: boolean;
  /** The server has said which chat this workspace has. */
  known: boolean;
  /** What is on screen is the server's word, now or from the last visit. */
  drawn: boolean;
  /** The chat is connected. */
  open: boolean;
  snapshot: ConversationSnapshot | null;
}) {
  const id = snapshot?.id;
  const [asked, setAsked] = useState<{ previous: string; bringDraft: boolean }>();
  // Another chat is shown now, so the choice is over, also when the person comes back to this one.
  if (asked && asked.previous !== id) setAsked(undefined);
  const choosing = asked !== undefined && asked.previous === id;

  const location = useLocation();
  const replaceAddress = useReplaceAddress();
  const handled = useRef<string>(undefined);
  useEffect(() => {
    if (!active || !open || !known || location.state?.newConversation !== workspaceId || handled.current === location.key) return;
    handled.current = location.key;
    if (id) setAsked({ previous: id, bringDraft: false });
    // The request is used once. Take it off the history entry, so Back to it after this pane was
    // unmounted shows the conversation rather than the picker again. Other state on the entry stays.
    replaceAddress({ pathname: location.pathname, search: location.search, hash: location.hash },
      { ...location.state, newConversation: undefined });
  }, [active, open, known, location.key, location.pathname, location.search, location.hash, location.state, id, workspaceId, replaceAddress]);

  return {
    /** The person can go back to the chat they have. */
    choosing,
    selecting: (!snapshot && drawn) || choosing,
    /** The chat the person was in. */
    previousId: asked?.previous ?? null,
    /** Its unsent text comes along, because the person starts over from it. */
    bringDraft: asked?.bringDraft ?? false,
    ask: (bringDraft: boolean) => { if (id) setAsked({ previous: id, bringDraft }); },
    close: () => setAsked(undefined),
    /** Only when it is still open for this chat: the person may have asked for another one meanwhile. */
    closeFor: (previous: string | null) => setAsked((now) => now?.previous === previous ? undefined : now),
  };
}

/** One of the chats was chosen in a menu: `onShow` gets it once. */
export function useShowRequest({ workspaceId, active, onShow }: {
  workspaceId: string;
  active: boolean;
  onShow: (id: string) => void;
}) {
  const location = useLocation();
  const replaceAddress = useReplaceAddress();
  const handled = useRef<string>(undefined);
  const show = useSteadyCallback(onShow);
  useEffect(() => {
    const asked = (location.state as { showConversation?: { workspace?: unknown; id?: unknown } } | null)?.showConversation;
    if (!active || asked?.workspace !== workspaceId || typeof asked.id !== 'string' || handled.current === location.key) return;
    handled.current = location.key;
    replaceAddress({ pathname: location.pathname, search: location.search, hash: location.hash },
      { ...location.state, showConversation: undefined });
    show(asked.id);
  }, [active, location.key, location.pathname, location.search, location.hash, location.state, workspaceId, replaceAddress, show]);
}

/** Resume in chat from a past session's transcript: opens it here once, beside the chat that is there. */
export function useResumeRequest({ workspaceId, active, known, open, pending, onResume }: {
  workspaceId: string;
  active: boolean;
  known: boolean;
  open: boolean;
  /** Another request is on its way, and would swallow the start. */
  pending: boolean;
  onResume: (agent: string, sessionId: string) => void;
}) {
  const location = useLocation();
  const replaceAddress = useReplaceAddress();
  const handled = useRef<string>(undefined);
  const resume = useSteadyCallback(onResume);
  useEffect(() => {
    const asked = (location.state as { resumeSession?: { workspace?: unknown; agent?: unknown; sessionId?: unknown } } | null)?.resumeSession;
    if (!active || !open || !known || pending || asked?.workspace !== workspaceId
        || typeof asked.agent !== 'string' || typeof asked.sessionId !== 'string' || handled.current === location.key) return;
    handled.current = location.key;
    replaceAddress({ pathname: location.pathname, search: location.search, hash: location.hash },
      { ...location.state, resumeSession: undefined });
    resume(asked.agent, asked.sessionId);
  }, [active, open, known, pending, location.key, location.pathname, location.search, location.hash, location.state, workspaceId, replaceAddress, resume]);
}
