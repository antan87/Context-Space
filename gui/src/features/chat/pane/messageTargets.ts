import { parseMentionTargets } from '../../../../../src/agent/conversation-mentions.js';
import type { RoomParticipantSnapshot, RoomTurnMode } from '../../../../../src/agent/conversation-types.js';
import type { ConversationViewState } from '../conversationViewState.js';
import { answersAgainAt } from '../../../../../src/agent/usage-limits.js';
import { isBusy, type RoomView } from './roomView.js';

/** How many messages can wait for the agents. */
const MAX_QUEUED = 10;

/** What a message says about who it is for. Nothing: the server decides. */
export interface MessageTargets {
  targetParticipantIds?: string[];
  turnMode?: RoomTurnMode;
}

/** The agents the person chose in the message box. Without ids it is the agent in focus. */
export interface RecipientChoice {
  ids: readonly string[] | null;
  /** Chosen while they were at their limit, so on purpose: they are not left out. */
  kept: readonly string[];
}

export const FOCUS_ONLY: RecipientChoice = { ids: null, kept: [] };

export interface Recipients {
  /** Who gets the message, also agents that cannot answer now. */
  targets: RoomParticipantSnapshot[];
  /** Chosen, but left out while they are at their limit. */
  leftOut: RoomParticipantSnapshot[];
  /** The words name them with @, which counts before what is chosen. */
  typed: boolean;
}

/**
 * Who the message in the box is for. An agent at its limit is left out while others can answer, and is back as soon as
 * its limit resets: this follows from the choice and the limits each time, so nothing has to be put back.
 */
export function messageRecipients(
  text: string, room: RoomView, choice: RecipientChoice, limitedIds: ReadonlySet<string>,
): Recipients {
  const { explicitAll, participantIds } = room.participants.length > 0
    ? parseMentionTargets(text, room.ordered) : { explicitAll: false, participantIds: [] };
  if (!explicitAll && participantIds.length > 0) {
    const targets = participantIds.map((id) => room.participants.find((participant) => participant.id === id))
      .filter((participant): participant is RoomParticipantSnapshot => Boolean(participant));
    return { targets, leftOut: [], typed: true };
  }
  const chosen = explicitAll ? room.orderedLive : room.orderedLive.filter(({ id }) => choice.ids?.includes(id));
  if (chosen.length === 0) {
    return { targets: room.focused && room.focused.status !== 'ended' ? [room.focused] : [], leftOut: [], typed: false };
  }
  const kept = explicitAll ? [] : choice.kept;
  const able = chosen.filter(({ id }) => !limitedIds.has(id) || kept.includes(id));
  // Nobody can answer: leaving all of them out would send it to somebody the person did not choose.
  if (able.length === 0) return { targets: chosen, leftOut: [], typed: explicitAll };
  return { targets: able, leftOut: chosen.filter((participant) => !able.includes(participant)), typed: explicitAll };
}

/** What the person has after adding an agent to who gets the message, or leaving one out. At least one stays. */
export function toggleRecipient(targets: readonly { id: string }[], id: string): string[] {
  const ids = targets.map((target) => target.id);
  if (!ids.includes(id)) return [...ids, id];
  return ids.length > 1 ? ids.filter((each) => each !== id) : ids;
}

const escaped = (words: string) => words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The same words with "@Codex" as "Codex", for when the person chooses with the icons after typing names. */
export function withoutMentions(text: string, participants: readonly Pick<RoomParticipantSnapshot, 'alias'>[]): string {
  // Code is left as it is, and a name in it never counted.
  if (/[`~]/.test(text)) return text;
  const names = ['all', ...participants.map(({ alias }) => alias.trim())].filter(Boolean)
    .sort((a, b) => b.length - a.length).map(escaped).join('|');
  return text.replace(new RegExp(`(^|[\\s([{"'])@(${names})(?=$|[\\s,.:;!?)\\]}"'])`, 'gi'), '$1$2');
}

/** The names in a sentence: "Claude", "Claude and Codex", "Claude, Codex and Antigravity". */
export function nameList(agents: readonly Pick<RoomParticipantSnapshot, 'alias'>[]): string {
  const names = agents.map(({ alias }) => alias);
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/** The agents a message goes to, in the order they answer. */
export function sentTargets({ targets, typed }: Recipients, room: RoomView): MessageTargets {
  if (!targets.length || (!room.shared && !typed)) return {};
  const ids = targets.map(({ id }) => id);
  return { targetParticipantIds: ids, ...(ids.length > 1 ? { turnMode: room.turnMode } : {}) };
}

/** The agents a suggested question goes to: the ones the message box is set to. */
export function suggestionTargets(targets: readonly RoomParticipantSnapshot[], room: RoomView): MessageTargets {
  if (!targets.length) return {};
  return { targetParticipantIds: targets.map(({ id }) => id), ...(targets.length > 1 ? { turnMode: room.turnMode } : {}) };
}

/** Whether a message can go now, or can wait in the queue: until the agents it is for are done, or for their limit. */
export function messageAvailability({ room, targets, connection, changingIds, queued, queueBlocks = false, now }: {
  room: RoomView;
  targets: readonly RoomParticipantSnapshot[];
  connection: ConversationViewState['connection'];
  /** Agents whose model, effort or permission is being changed. */
  changingIds: ReadonlySet<string>;
  queued: number;
  /** True when the queue is paused, held, or has an earlier non-waiting item. */
  queueBlocks?: boolean;
  now: number;
}): { canSend: boolean; canQueue: boolean; waits: boolean; afterReset: boolean; sendsAt: number | null } {
  const open = connection === 'open' && !room.ended;
  const taken = ({ id }: RoomParticipantSnapshot) => changingIds.has(id) || room.reservedIds.has(id);
  const free = targets.filter((target) => target.status === 'ended' || answersAgainAt(room.participants, [target], now) === null);
  if (free.length < targets.length) {
    // The agents at a limit get it when that resets. The others get it as always, so only they decide what can be done.
    const freeReady = free.length > 0 && !queueBlocks && !room.sequence && free.every((target) => target.status === 'ready' && !taken(target));
    const waitingAgents = new Set(targets.filter((target) => !free.includes(target)).map(({ agent }) => agent)).size;
    const needed = waitingAgents + (free.length && !freeReady ? 1 : 0);
    const canQueue = open && queued + needed <= MAX_QUEUED && !free.some(({ status }) => status === 'ended');
    return {
      canSend: false,
      canQueue,
      waits: !freeReady,
      afterReset: true,
      sendsAt: free.length ? null : answersAgainAt(room.participants, targets, now),
    };
  }
  const waits = targets.some((target) => isBusy(target.status) || taken(target));
  const ready = targets.length > 0 && targets.every((target) => target.status === 'ready' && !taken(target));
  const hasEnded = targets.some(({ status }) => status === 'ended');
  return {
    canSend: open && (room.shared ? ready : room.status === 'ready'),
    canQueue: open && queued < MAX_QUEUED
      && (room.shared ? !ready && !hasEnded && (waits || (targets.length > 1 && room.running)) : room.running),
    waits,
    afterReset: false,
    sendsAt: null,
  };
}
