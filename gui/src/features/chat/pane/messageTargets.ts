import { parseMentionTargets } from '../../../../../src/agent/conversation-mentions.js';
import type { RoomParticipantSnapshot, RoomTurnMode } from '../../../../../src/agent/conversation-types.js';
import type { ConversationViewState } from '../conversationViewState.js';
import { isBusy, type RoomView } from './roomView.js';

/** How many messages can wait for the agents. */
const MAX_QUEUED = 10;

/** What a message says about who it is for. Nothing: the server decides. */
export interface MessageTargets {
  targetParticipantIds?: string[];
  turnMode?: RoomTurnMode;
}

function named(text: string, { participants, ordered }: RoomView): { explicitAll: boolean; participantIds: string[] } {
  return participants.length > 0 ? parseMentionTargets(text, ordered) : { explicitAll: false, participantIds: [] };
}

/** The agents the words in the message box are for, also ones that cannot answer now. */
export function draftTargets(text: string, room: RoomView, all: boolean): RoomParticipantSnapshot[] {
  const { explicitAll, participantIds } = named(text, room);
  if (all || explicitAll) return room.live;
  if (participantIds.length > 0) {
    return participantIds.map((id) => room.participants.find((participant) => participant.id === id))
      .filter((participant): participant is RoomParticipantSnapshot => Boolean(participant));
  }
  return room.focused && room.focused.status !== 'ended' ? [room.focused] : [];
}

/** The agents a message goes to, in the order they answer. */
export function sentTargets(text: string, room: RoomView, all: boolean): MessageTargets {
  const { explicitAll, participantIds } = named(text, room);
  const everyone = room.orderedLive.map(({ id }) => id);
  const ids = all && everyone.length > 0 ? everyone : explicitAll ? everyone : participantIds;
  if (ids.length > 0) return { targetParticipantIds: ids, ...(ids.length > 1 ? { turnMode: room.turnMode } : {}) };
  return room.shared && room.focusedId && room.live.some(({ id }) => id === room.focusedId)
    ? { targetParticipantIds: [room.focusedId] }
    : {};
}

/** The agents a suggested question goes to: the ones the message box is set to. */
export function suggestionTargets(room: RoomView, all: boolean, targets: readonly RoomParticipantSnapshot[]): MessageTargets {
  if (all) return { targetParticipantIds: room.orderedLive.map(({ id }) => id), turnMode: room.turnMode };
  return targets.length > 0 ? { targetParticipantIds: targets.map(({ id }) => id) } : {};
}

/** Whether a message can go now, or can wait in the queue until the agents it is for are done. */
export function messageAvailability({ room, targets, all, connection, changingIds, queued }: {
  room: RoomView;
  targets: readonly RoomParticipantSnapshot[];
  all: boolean;
  connection: ConversationViewState['connection'];
  /** Agents whose model, effort or permission is being changed. */
  changingIds: ReadonlySet<string>;
  queued: number;
}): { canSend: boolean; canQueue: boolean; waits: boolean } {
  const open = connection === 'open' && !room.ended;
  const taken = ({ id }: RoomParticipantSnapshot) => changingIds.has(id) || room.reservedIds.has(id);
  const waits = targets.some((target) => isBusy(target.status) || taken(target));
  const ready = targets.length > 0 && targets.every((target) => target.status === 'ready' && !taken(target));
  const hasEnded = targets.some(({ status }) => status === 'ended');
  return {
    canSend: open && (room.shared ? ready : room.status === 'ready'),
    canQueue: open && queued < MAX_QUEUED
      && (room.shared ? !ready && !hasEnded && (waits || (all && room.running)) : room.running),
    waits,
  };
}
