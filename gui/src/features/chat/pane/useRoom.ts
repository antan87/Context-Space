import { useEffect, useMemo, useState } from 'react';
import type { ConversationSnapshot } from '../../../../../src/agent/conversation-types.js';
import { FOCUS_ONLY, type RecipientChoice } from './messageTargets.js';
import { roomView } from './roomView.js';

/**
 * The agents of the chat on screen, with what the person chose here: the agent in focus, or several to write to. Both
 * belong to one chat, so they end when another one takes its place.
 */
export function useRoom(snapshot: ConversationSnapshot | null) {
  const id = snapshot?.id ?? null;
  const [chosen, setChosen] = useState<{ id: string | null; participantId: string | null }>({ id: null, participantId: null });
  const [group, setGroup] = useState<{ id: string | null; choice: RecipientChoice }>({ id: null, choice: FOCUS_ONLY });
  const chosenId = chosen.id === id ? chosen.participantId : null;
  const room = useMemo(() => roomView(snapshot, chosenId), [snapshot, chosenId]);

  const confirmedId = snapshot?.room?.focusedParticipantId ?? null;
  const isHere = chosen.participantId !== null && room.participants.some((participant) => participant.id === chosen.participantId);
  useEffect(() => {
    if (chosen.participantId !== null && (chosen.id !== id || confirmedId === chosen.participantId || !isHere)) {
      setChosen({ id, participantId: null });
    }
  }, [id, chosen, confirmedId, isHere]);

  return {
    room,
    /** The agents to write to, when the person chose more than the one in focus. */
    choice: group.id === id && room.participants.length > 1 ? group.choice : FOCUS_ONLY,
    setChoice: (choice: RecipientChoice) => setGroup({ id, choice }),
    /** Shows an agent as the one in focus before the server has confirmed it. */
    choose: (participantId: string) => setChosen({ id, participantId }),
    unchoose: (participantId: string) => setChosen((current) =>
      current.id === id && current.participantId === participantId ? { id, participantId: null } : current),
  };
}
