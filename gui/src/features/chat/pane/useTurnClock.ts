import { useLayoutEffect, useState } from 'react';
import { isWaitingForPerson, type ConversationSnapshot } from '../../../../../src/agent/conversation-types.js';
import type { RoomView } from './roomView.js';

/** What an agent has shown so far, as something short to compare. Without an agent: what all of them have. */
function shownBy({ entries, room }: ConversationSnapshot, participantId?: string): string {
  const own = entries.filter((entry, index) =>
    entry.kind !== 'user' && (!participantId || !room || room.entryMeta[index]?.participantId === participantId));
  return `${own.length}:${JSON.stringify(own.at(-1) ?? null).length}`;
}

/** Whether an agent in a chat with several waits for an answer of the person. */
export function waitsForPerson({ entries, room }: ConversationSnapshot, participantId: string): boolean {
  return entries.some((entry, index) => isWaitingForPerson(entry) && room?.entryMeta[index]?.participantId === participantId);
}

interface Line { turnId: string; participantId?: string }
const lineKey = ({ turnId, participantId }: Line) => `${participantId ?? ''}/${turnId}`;

/** The working lines on screen: one for each agent at work that does not wait for the person, or one for the whole chat. */
function workingLines(snapshot: ConversationSnapshot, room: RoomView): Line[] {
  if (room.several && room.working.length > 0) {
    return room.working.flatMap(({ id, turnId }) => turnId && !waitsForPerson(snapshot, id) ? [{ turnId, participantId: id }] : []);
  }
  return snapshot.status === 'working' && snapshot.turnId && !snapshot.entries.some(isWaitingForPerson) ? [{ turnId: snapshot.turnId }] : [];
}

/** When each turn began here, and whether its agent has shown anything since. A turn already running when the page opened counts from then. */
export function useTurnClock(snapshot: ConversationSnapshot | null, room: RoomView) {
  const [seen, setSeen] = useState<{ starts: ReadonlyMap<string, number>; shown: ReadonlyMap<string, string> }>(() => ({ starts: new Map(), shown: new Map() }));
  useLayoutEffect(() => {
    if (!snapshot) return;
    const lines = workingLines(snapshot, room);
    // Seen working (even while it waits for an answer), the clock of the chat's own turn starts now.
    const turns = [...lines.map(({ turnId }) => turnId), ...(snapshot.status === 'working' && snapshot.turnId ? [snapshot.turnId] : [])];
    if (turns.every((turnId) => seen.starts.has(turnId)) && lines.every((line) => seen.shown.has(lineKey(line)))) return;
    const now = Date.now();
    setSeen({
      starts: new Map([...turns.map((turnId) => [turnId, now] as const), ...seen.starts]),
      shown: new Map([...lines.map((line) => [lineKey(line), shownBy(snapshot, line.participantId)] as const), ...seen.shown]),
    });
  }, [snapshot, room, seen]);

  return {
    /** Unknown for a moment when a turn is new. */
    startOf: (turnId: string | undefined) => turnId ? seen.starts.get(turnId) : undefined,
    isSilent(turnId: string | undefined, participantId?: string): boolean {
      if (!turnId || !snapshot) return false;
      const atStart = seen.shown.get(lineKey({ turnId, participantId }));
      return atStart === undefined || atStart === shownBy(snapshot, participantId);
    },
  };
}

export type TurnClock = ReturnType<typeof useTurnClock>;
