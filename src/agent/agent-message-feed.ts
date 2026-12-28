/**
 * What the agents of a workspace told each other, for a page outside the chat: messages that were delivered, messages
 * that were not, and handovers when a usage limit stopped an agent.
 */
import type { WorkspaceAgentMessage, WorkspaceAgentMessagesResponse } from '../shared/goal.js';
import { summarizeConversation } from './conversation-summary.js';
import type { ConversationSnapshot, RoomHandover } from './conversation-types.js';

/** The part of one chat. Whether the workspace shows that chat can change without the chat changing, so it is added later. */
export interface RoomAgentMessages {
  roomId: string;
  items: Omit<WorkspaceAgentMessage, 'shownRoom'>[];
  /** When anything was last said in the chat: where its messages without a time go. */
  lastAt: number;
  exchange: WorkspaceAgentMessagesResponse['activeExchange'];
}

/** Handovers from before they were saved as data, read from the words of their notice. */
const HANDOVER_NOTICE = /^(.+?) reached its (.+?)\. (.+?) takes over\.$/;

function handoverInWords(text: string): RoomHandover | undefined {
  const [, from, limit, to] = HANDOVER_NOTICE.exec(text) ?? [];
  return from && limit && to ? { from, limit, to } : undefined;
}

export function agentMessagesOf(snapshot: ConversationSnapshot): RoomAgentMessages {
  const { id: roomId, room } = snapshot;
  const { title: roomTitle, lastAt = 0 } = summarizeConversation(snapshot);
  if (!room) return { roomId, items: [], lastAt, exchange: null };
  const agents = [...room.participants, ...room.leftParticipants];
  const harness = (key: 'fromHarness' | 'toHarness', found: string | undefined) => (found ? { [key]: found } : {});
  const byId = (id: string | undefined) => agents.find((agent) => agent.id === id)?.agent;
  const byAlias = (alias: string) => agents.find((agent) => agent.alias === alias)?.agent;

  const items = snapshot.entries.flatMap((entry, index): RoomAgentMessages['items'] => {
    const meta = room.entryMeta[index];
    if (!meta) return [];
    const base = { id: meta.entryId, roomId, roomTitle, at: meta.createdAt };
    if (entry.kind === 'agent' && meta.turnModeLabel === 'agent-to-agent') {
      const [toId] = meta.targetParticipantIds ?? [];
      return [{
        ...base, kind: 'message', status: 'delivered', text: entry.text,
        from: meta.authorLabel, ...harness('fromHarness', meta.authorHarness ?? byId(meta.participantId)),
        to: meta.targetLabel ?? '', ...harness('toHarness', byId(toId)),
        ...(meta.exchangeId ? { exchangeId: meta.exchangeId } : {}),
      }];
    }
    if (entry.kind !== 'notice') return [];
    const handover = meta.handover ?? (meta.authorLabel === 'ContextSpace' ? handoverInWords(entry.text) : undefined);
    if (!handover) return [];
    return [{
      ...base, kind: 'handover', text: entry.text,
      from: handover.from, ...harness('fromHarness', handover.fromHarness ?? byAlias(handover.from)),
      to: handover.to, ...harness('toHarness', handover.toHarness ?? byAlias(handover.to)),
      ...(handover.limit ? { limitLabel: handover.limit } : {}),
    }];
  });
  for (const hop of room.pendingHops) {
    // One that was allowed is on its way: it becomes a message when it is delivered.
    if (hop.delivered || hop.status === 'allowed') continue;
    items.push({
      id: hop.hopId, roomId, roomTitle, at: hop.createdAt ?? null, kind: 'waiting', status: hop.status, text: hop.message,
      from: hop.fromLabel, ...harness('fromHarness', byId(hop.fromParticipantId)),
      to: hop.toLabel, ...harness('toHarness', byId(hop.toParticipantId)),
      exchangeId: hop.exchangeId, ...(hop.reason ? { reason: hop.reason } : {}),
    });
  }
  return { roomId, items, lastAt, exchange: room.activeExchange && { roomId, ...room.activeExchange } };
}

/** The chats of a workspace as one list, oldest first. */
export function joinAgentMessages(rooms: readonly RoomAgentMessages[], shownId: string | undefined): WorkspaceAgentMessagesResponse {
  const items = rooms
    .flatMap(({ roomId, items: own, lastAt }) => {
      const end = own.reduce((latest, { at }) => Math.max(latest, at ?? 0), lastAt);
      return own.map((item) => ({ order: item.at ?? end, item: { ...item, shownRoom: roomId === shownId } }));
    })
    .sort((a, b) => a.order - b.order)
    .map(({ item }) => item);
  return {
    items,
    waitingCount: items.filter(({ status }) => status === 'waiting').length,
    activeExchange: rooms.find(({ roomId }) => roomId === shownId)?.exchange ?? null,
  };
}
