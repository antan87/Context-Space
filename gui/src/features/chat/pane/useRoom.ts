import { useEffect, useMemo, useState } from 'react';
import type { ConversationSnapshot } from '../../../../../src/agent/conversation-types.js';
import { roomView } from './roomView.js';

/**
 * The agents of the chat on screen, with what the person chose here: the agent to write to, or all of them. Both belong to
 * one chat, so they end when another one takes its place.
 */
export function useRoom(snapshot: ConversationSnapshot | null) {
  const id = snapshot?.id ?? null;
  const [chosen, setChosen] = useState<{ id: string | null; participantId: string | null }>({ id: null, participantId: null });
  const [everyone, setEveryone] = useState<{ id: string | null; enabled: boolean }>({ id: null, enabled: false });
  const chosenId = chosen.id === id ? chosen.participantId : null;
  const room = useMemo(() => roomView(snapshot, chosenId), [snapshot, chosenId]);

  const confirmedId = snapshot?.room?.focusedParticipantId ?? null;
  const isHere = chosen.participantId !== null && room.participants.some((participant) => participant.id === chosen.participantId);
  useEffect(() => {
    if (chosen.participantId !== null && (chosen.id !== id || confirmedId === chosen.participantId || !isHere)) {
      setChosen({ id, participantId: null });
    }
  }, [id, chosen, confirmedId, isHere]);

  const several = room.participants.length > 1;
  useEffect(() => {
    if (everyone.enabled && (everyone.id !== id || !several)) setEveryone({ id, enabled: false });
  }, [id, everyone, several]);

  return {
    room,
    /** The message box writes to all agents. */
    all: everyone.id === id && several && everyone.enabled,
    setAll: (enabled: boolean) => setEveryone({ id, enabled }),
    /** Shows an agent as the one in focus before the server has confirmed it. */
    choose: (participantId: string) => setChosen({ id, participantId }),
    unchoose: (participantId: string) => setChosen((current) =>
      current.id === id && current.participantId === participantId ? { id, participantId: null } : current),
  };
}
