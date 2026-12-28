/**
 * Messages agents send each other: who may send, how many before the person is asked, and when each is delivered.
 */
import { createHash, randomUUID } from 'node:crypto';
import { bucketPercent, coarsenLimits, formatAuthorLabel, recipientLimitNote } from './conversation-room-relay.js';
import { agentAccess } from './conversation-types.js';
import type {
  AgentMessageDispatchResult, RoomAgentTalkMode, RoomAgentsListing, RoomTurnMode,
} from './conversation-types.js';
import { ConversationError, appendEntry, prunePendingHops } from './conversation-room.js';
import type { ConversationRoom, ParticipantSession, PendingA2aDelivery } from './conversation-room.js';
import type { ChatHost } from './chat-host.js';

/** How many messages agents may send each other before the person is asked. */
export const DEFAULT_HOP_LIMIT = 3;
const MAX_REMEMBERED_RESULTS = 500;
const MAX_MESSAGE_LENGTH = 100_000;
const MAX_WAITING_HOPS = 20;
const MESSAGE_ID_PATTERN = /^[\w-]{1,128}$/;

function rememberResult(room: ConversationRoom, key: string, fingerprint: string, result: AgentMessageDispatchResult): void {
  room.processedA2aMessages.set(key, { fingerprint, result });
  if (room.processedA2aMessages.size > MAX_REMEMBERED_RESULTS) {
    const oldest = room.processedA2aMessages.keys().next().value;
    if (oldest !== undefined) room.processedA2aMessages.delete(oldest);
  }
}

/** The agents of a chat, as another agent in it may see them. */
export function listRoomAgents(room: ConversationRoom, caller: ParticipantSession): RoomAgentsListing {
  return {
    roomId: room.id,
    agentTalkMode: room.agentTalkMode,
    turnMode: room.turnMode,
    callerParticipantId: caller.id,
    callerMayChange: agentAccess(caller.mode) !== 'read-only',
    activeExchange: room.activeExchange ? { ...room.activeExchange } : null,
    agents: [...room.participants.values()].map((participant) => {
      const memoryTokens = (participant.memoryTokens !== null && participant.memorySize && participant.memorySize > 0)
        ? Math.round(((bucketPercent((participant.memoryTokens / participant.memorySize) * 100) ?? 0) / 100) * participant.memorySize)
        : null;
      return {
        id: participant.id,
        alias: participant.alias,
        agent: participant.agent,
        agentName: participant.agentName,
        status: participant.status,
        role: participant.role,
        contextScope: participant.contextScope,
        model: participant.model?.current ?? null,
        effort: participant.effort?.current ?? null,
        access: agentAccess(participant.mode),
        memoryTokens,
        memorySize: participant.memorySize,
        limitsReported: participant.limitsReported,
        limits: participant.limitsReported ? coarsenLimits(participant.limits) : null,
      };
    }),
    leftAgents: [...room.leftParticipants],
  };
}

/** Withdraws what an agent that left had sent or was still to get, and gives back what it had used of the limit. */
export function cancelMessagesOf(room: ConversationRoom, participantId: string): void {
  for (const hop of room.pendingHops) {
    if (hop.fromParticipantId !== participantId && hop.toParticipantId !== participantId) continue;
    if (hop.status === 'waiting') {
      hop.status = 'cancelled';
    } else if (hop.status === 'allowed' && !hop.delivered) {
      hop.status = 'cancelled';
      if (room.activeExchange && hop.exchangeId === room.activeExchange.exchangeId) {
        room.activeExchange.hopsUsed = Math.max(0, room.activeExchange.hopsUsed - 1);
      }
    }
  }
  const kept: PendingA2aDelivery[] = [];
  for (const delivery of room.pendingA2aQueue) {
    if (delivery.toParticipantId !== participantId && delivery.fromParticipantId !== participantId) {
      kept.push(delivery);
      continue;
    }
    if (!delivery.hopId && room.activeExchange && delivery.exchangeId === room.activeExchange.exchangeId) {
      room.activeExchange.hopsUsed = Math.max(0, room.activeExchange.hopsUsed - 1);
    }
  }
  room.pendingA2aQueue = kept;
  prunePendingHops(room);
}

export class AgentMessages {
  constructor(private readonly chat: ChatHost) {}

  dispatch(
    cwd: string,
    room: ConversationRoom,
    caller: ParticipantSession,
    input: { to: string; message: string; messageId: string },
  ): AgentMessageDispatchResult {
    const to = typeof input.to === 'string' ? input.to.trim() : '';
    const message = typeof input.message === 'string' ? input.message.trim() : '';
    const messageId = typeof input.messageId === 'string' ? input.messageId : '';

    if (!to) throw new ConversationError('Specify a recipient agent alias, ID, or "all".', 400);
    if (!message || message.length > MAX_MESSAGE_LENGTH) {
      throw new ConversationError('Message must be non-empty and within length limits.', 400);
    }
    if (!MESSAGE_ID_PATTERN.test(messageId)) {
      throw new ConversationError('messageId must be 1–128 alphanumeric, underscore, or hyphen characters.', 400);
    }

    const normalizedTo = to.startsWith('@') ? to.slice(1).trim() : to;
    if (!normalizedTo) throw new ConversationError('Specify a recipient agent alias, ID, or "all".', 400);

    const fingerprint = createHash('sha256')
      .update(JSON.stringify({ to: normalizedTo.toLowerCase(), message }))
      .digest('hex');
    const dedupeKey = `${caller.id}:${messageId}`;
    const cached = room.processedA2aMessages.get(dedupeKey);
    if (cached) {
      if (cached.fingerprint !== fingerprint) {
        throw new ConversationError('messageId was already used with different parameters.', 409);
      }
      return cached.result;
    }

    if (caller.turnExchangeId && room.activeExchange && caller.turnExchangeId !== room.activeExchange.exchangeId) {
      return { status: 'blocked', reason: 'A new user message started a fresh exchange; previous turn can no longer dispatch agent messages.' };
    }
    if (room.agentTalkMode === 'off') {
      return { status: 'blocked', reason: 'Agent-to-agent messaging is turned off in this room.' };
    }

    const recipients: ParticipantSession[] = [];
    if (normalizedTo.toLowerCase() === 'all') {
      for (const candidate of room.participants.values()) {
        if (candidate.id !== caller.id && !candidate.removing && candidate.status !== 'ended') {
          recipients.push(candidate);
        }
      }
      if (!recipients.length) {
        throw new ConversationError('No other active agents are available to receive this message.', 409);
      }
    } else {
      const target = [...room.participants.values()].find((candidate) =>
        candidate.id === normalizedTo || candidate.alias.toLowerCase() === normalizedTo.toLowerCase());
      if (!target || target.removing || target.status === 'ended') {
        throw new ConversationError(`Recipient "${to}" is not active in this room.`, 409);
      }
      if (target.id === caller.id) {
        throw new ConversationError('Agents cannot send agent-to-agent messages to themselves.', 400);
      }
      recipients.push(target);
    }

    const prevExchange = room.activeExchange ? { ...room.activeExchange } : null;
    const prevPendingHops = [...room.pendingHops];
    const prevQueue = [...room.pendingA2aQueue];
    const prevEntriesLen = room.entries.length;
    const rollback = () => {
      room.activeExchange = prevExchange;
      room.pendingHops = prevPendingHops;
      room.pendingA2aQueue = prevQueue;
      room.entries.length = prevEntriesLen;
      room.entryMeta.length = prevEntriesLen;
      room.processedA2aMessages.delete(dedupeKey);
    };

    const exchange = room.activeExchange ??= {
      exchangeId: randomUUID(),
      hopsUsed: 0,
      hopLimit: DEFAULT_HOP_LIMIT,
      paused: false,
    };
    const fromLabel = formatAuthorLabel(caller.alias, caller.role);
    const recipientNote = recipientLimitNote(recipients, [...room.participants.values()]);
    const limitNote = recipientNote ? { limitNote: recipientNote } : {};
    const waitingCount = room.pendingHops.filter((hop) => hop.status === 'waiting').length;

    if (room.agentTalkMode === 'ask') {
      if (waitingCount + recipients.length > MAX_WAITING_HOPS) {
        rollback();
        throw new ConversationError('Too many pending agent-to-agent messages waiting. Resolve them first.', 409);
      }
      const hopIds: string[] = [];
      for (const recipient of recipients) {
        const hopId = randomUUID();
        hopIds.push(hopId);
        room.pendingHops.push({
          hopId,
          exchangeId: exchange.exchangeId,
          fromParticipantId: caller.id,
          fromLabel,
          toParticipantId: recipient.id,
          toLabel: recipient.alias,
          message,
          reason: 'ask',
          status: 'waiting',
          createdAt: Date.now(),
        });
      }
      prunePendingHops(room);
      const result: AgentMessageDispatchResult = {
        status: 'awaiting_approval',
        exchangeId: exchange.exchangeId,
        hop: exchange.hopsUsed,
        hopsRemaining: Math.max(0, exchange.hopLimit - exchange.hopsUsed),
        recipients: recipients.map((recipient) => ({ id: recipient.id, alias: recipient.alias })),
        hopIds,
        ...limitNote,
      };
      rememberResult(room, dedupeKey, fingerprint, result);
      try {
        this.chat.save(cwd, room);
      } catch (error) {
        rollback();
        throw error;
      }
      this.chat.changed(cwd, room);
      return result;
    }

    const cost = recipients.length;
    if (exchange.paused || exchange.hopsUsed + cost > exchange.hopLimit) {
      if (waitingCount + recipients.length > MAX_WAITING_HOPS) {
        rollback();
        throw new ConversationError('Too many pending agent-to-agent messages waiting. Resolve them first.', 409);
      }
      const wasPaused = exchange.paused;
      exchange.paused = true;
      const hopIds: string[] = [];
      for (const recipient of recipients) {
        const hopId = randomUUID();
        hopIds.push(hopId);
        room.pendingHops.push({
          hopId,
          exchangeId: exchange.exchangeId,
          fromParticipantId: caller.id,
          fromLabel,
          toParticipantId: recipient.id,
          toLabel: recipient.alias,
          message,
          reason: 'hop-limit',
          status: 'waiting',
          createdAt: Date.now(),
        });
      }
      prunePendingHops(room);
      if (!wasPaused) {
        appendEntry(
          room,
          { kind: 'notice', text: `Agent-to-agent limit reached (${exchange.hopsUsed}/${exchange.hopLimit} hops). Continue (+3) to allow more.` },
          { authorLabel: 'ContextSpace' },
        );
      }
      const result: AgentMessageDispatchResult = {
        status: 'paused',
        exchangeId: exchange.exchangeId,
        hop: exchange.hopsUsed,
        hopsRemaining: 0,
        recipients: recipients.map((recipient) => ({ id: recipient.id, alias: recipient.alias })),
        hopIds,
        ...limitNote,
      };
      rememberResult(room, dedupeKey, fingerprint, result);
      try {
        this.chat.save(cwd, room);
      } catch (error) {
        rollback();
        throw error;
      }
      this.chat.changed(cwd, room);
      return result;
    }

    exchange.hopsUsed += cost;
    for (const recipient of recipients) {
      room.pendingA2aQueue.push({
        exchangeId: exchange.exchangeId,
        fromParticipantId: caller.id,
        fromLabel,
        fromHarness: caller.agent,
        fromRole: caller.role,
        toParticipantId: recipient.id,
        toLabel: recipient.alias,
        message,
        approvedByUser: false,
      });
    }
    const result: AgentMessageDispatchResult = {
      status: 'queued',
      exchangeId: exchange.exchangeId,
      hop: exchange.hopsUsed,
      hopsRemaining: Math.max(0, exchange.hopLimit - exchange.hopsUsed),
      recipients: recipients.map((recipient) => ({ id: recipient.id, alias: recipient.alias })),
      ...limitNote,
    };
    rememberResult(room, dedupeKey, fingerprint, result);
    try {
      this.chat.save(cwd, room);
    } catch (error) {
      rollback();
      throw error;
    }
    this.chat.changed(cwd, room);
    setImmediate(() => this.deliver(cwd, room));
    return result;
  }

  /** Hands waiting messages to the agents that are free. */
  deliver(cwd: string, room: ConversationRoom): void {
    if (!this.chat.isOpen(cwd, room) || this.chat.isEnding(cwd) || !room.pendingA2aQueue.length) return;
    if (room.agentTalkMode === 'off') {
      room.pendingA2aQueue = [];
      return;
    }
    const activeExchangeId = room.activeExchange?.exchangeId;
    const reserved = new Set(room.pendingSequence?.remainingParticipantIds ?? []);
    const remaining: PendingA2aDelivery[] = [];
    let dispatched = false;
    let deliveredHopUpdated = false;

    for (const delivery of room.pendingA2aQueue) {
      if (!activeExchangeId || delivery.exchangeId !== activeExchangeId) continue;
      if (room.agentTalkMode === 'ask' && !delivery.approvedByUser) {
        remaining.push(delivery);
        continue;
      }
      const sender = room.participants.get(delivery.fromParticipantId);
      const recipient = room.participants.get(delivery.toParticipantId);
      if (!sender || sender.removing || sender.status === 'ended') continue;
      if (!recipient || recipient.removing || recipient.status === 'ended') continue;
      if (recipient.status === 'ready' && recipient.adapter && !reserved.has(recipient.id)) {
        // Append the transcript entry only on delivery, so cancelled/dropped queued messages never leak through
        // Context Relay deltas.
        const sourceMeta = appendEntry(
          room,
          { kind: 'agent', text: delivery.message },
          {
            participantId: delivery.fromParticipantId,
            authorLabel: delivery.fromLabel,
            authorHarness: delivery.fromHarness,
            authorRole: delivery.fromRole,
            targetLabel: delivery.toLabel,
            targetParticipantIds: [recipient.id],
            turnModeLabel: 'agent-to-agent',
            exchangeId: delivery.exchangeId,
          },
        );
        if (delivery.hopId) {
          const hop = room.pendingHops.find((candidate) => candidate.hopId === delivery.hopId);
          if (hop && !hop.delivered) {
            hop.delivered = true;
            deliveredHopUpdated = true;
          }
        }
        const prompt = `[Message from @${delivery.fromLabel}]: ${delivery.message}`;
        this.chat.startTurn(cwd, room, recipient, prompt, sourceMeta.entryId, undefined);
        dispatched = true;
      } else {
        remaining.push(delivery);
      }
    }

    room.pendingA2aQueue = remaining;
    if (deliveredHopUpdated) this.chat.trySave(cwd, room);
    if (dispatched) this.chat.changed(cwd, room);
  }

  /** The person allows or refuses one message. */
  answer(cwd: string, room: ConversationRoom, hopId: string, decision: 'allow' | 'deny'): void {
    const hop = room.pendingHops.find((candidate) => candidate.hopId === hopId);
    if (!hop || hop.status !== 'waiting' || room.agentTalkMode === 'off'
      || !room.activeExchange || hop.exchangeId !== room.activeExchange.exchangeId) {
      throw new ConversationError('This agent-to-agent message is no longer waiting for approval.', 409);
    }
    const sender = room.participants.get(hop.fromParticipantId);
    const recipient = room.participants.get(hop.toParticipantId);
    if (!sender || sender.removing || sender.status === 'ended') {
      hop.status = 'cancelled';
      prunePendingHops(room);
      this.chat.save(cwd, room);
      this.chat.changed(cwd, room);
      throw new ConversationError('The sending agent is no longer active in this room.', 409);
    }
    if (!recipient || recipient.removing || recipient.status === 'ended') {
      hop.status = 'cancelled';
      prunePendingHops(room);
      this.chat.save(cwd, room);
      this.chat.changed(cwd, room);
      throw new ConversationError('The target agent is no longer active in this room.', 409);
    }
    if (decision === 'deny') {
      hop.status = 'denied';
      prunePendingHops(room);
      this.chat.save(cwd, room);
      this.chat.changed(cwd, room);
      return;
    }
    const exchange = room.activeExchange;
    if (exchange.hopsUsed + 1 > exchange.hopLimit) {
      exchange.paused = true;
      hop.reason = 'hop-limit';
      try {
        this.chat.save(cwd, room);
      } catch {
        // Keep paused state in memory so Continue (+3) can unblock Ask mode cleanly.
      }
      this.chat.changed(cwd, room);
      throw new ConversationError('Hop limit reached. Continue (+3) before allowing another agent-to-agent message.', 409);
    }
    const prevStatus = hop.status;
    const prevHopsUsed = exchange.hopsUsed;
    const prevQueue = [...room.pendingA2aQueue];
    hop.status = 'allowed';
    exchange.hopsUsed += 1;
    room.pendingA2aQueue.push({
      exchangeId: exchange.exchangeId,
      fromParticipantId: hop.fromParticipantId,
      fromLabel: hop.fromLabel,
      fromHarness: sender.agent,
      fromRole: sender.role,
      toParticipantId: hop.toParticipantId,
      toLabel: hop.toLabel,
      message: hop.message,
      approvedByUser: true,
      hopId: hop.hopId,
    });
    const prevPendingHops = [...room.pendingHops];
    prunePendingHops(room);
    try {
      this.chat.save(cwd, room);
    } catch (error) {
      hop.status = prevStatus;
      exchange.hopsUsed = prevHopsUsed;
      room.pendingA2aQueue = prevQueue;
      room.pendingHops = prevPendingHops;
      throw error;
    }
    this.chat.changed(cwd, room);
    setImmediate(() => this.deliver(cwd, room));
  }

  /** The person lets the agents go on after the limit. */
  continue(cwd: string, room: ConversationRoom, extraHops = DEFAULT_HOP_LIMIT): void {
    const exchange = room.activeExchange;
    if (!exchange || !exchange.paused) {
      throw new ConversationError('There is no paused agent-to-agent exchange to continue.', 409);
    }
    const clamped = Math.max(1, Math.min(10, Math.trunc(extraHops)));
    const prevExchange = { ...exchange };
    const prevPendingHops = room.pendingHops.map((hop) => ({ ...hop }));
    const prevQueue = [...room.pendingA2aQueue];

    exchange.hopLimit += clamped;
    exchange.paused = false;

    let promoted = false;
    let remainingPaused = false;
    if (room.agentTalkMode === 'ask') {
      // Switching to Ask requires explicit human approval rather than auto-promoting paused hops.
      for (const hop of room.pendingHops) {
        if (hop.status === 'waiting' && hop.reason === 'hop-limit' && hop.exchangeId === exchange.exchangeId) {
          hop.reason = 'ask';
        }
      }
    } else if (room.agentTalkMode === 'auto') {
      for (const hop of room.pendingHops) {
        if (hop.status !== 'waiting' || hop.reason !== 'hop-limit' || hop.exchangeId !== exchange.exchangeId) continue;
        const sender = room.participants.get(hop.fromParticipantId);
        const recipient = room.participants.get(hop.toParticipantId);
        if (!sender || sender.removing || sender.status === 'ended' || !recipient || recipient.removing || recipient.status === 'ended') {
          hop.status = 'cancelled';
          continue;
        }
        if (exchange.hopsUsed + 1 > exchange.hopLimit) {
          remainingPaused = true;
          break;
        }
        hop.status = 'allowed';
        exchange.hopsUsed += 1;
        room.pendingA2aQueue.push({
          exchangeId: exchange.exchangeId,
          hopId: hop.hopId,
          approvedByUser: true,
          fromParticipantId: hop.fromParticipantId,
          fromLabel: hop.fromLabel,
          fromHarness: sender.agent,
          fromRole: sender.role,
          toParticipantId: hop.toParticipantId,
          toLabel: hop.toLabel,
          message: hop.message,
        });
        promoted = true;
      }
      if (remainingPaused) exchange.paused = true;
    }

    prunePendingHops(room);
    try {
      this.chat.save(cwd, room);
    } catch (error) {
      room.activeExchange = prevExchange;
      room.pendingHops = prevPendingHops;
      room.pendingA2aQueue = prevQueue;
      throw error;
    }
    this.chat.changed(cwd, room);
    if (promoted) setImmediate(() => this.deliver(cwd, room));
  }

  /** Whether agents may write to each other, and whether several answer together or in turn. */
  changeSettings(
    cwd: string,
    room: ConversationRoom,
    settings: { agentTalkMode?: RoomAgentTalkMode; turnMode?: RoomTurnMode; backupParticipantId?: string | null },
  ): void {
    if (settings.backupParticipantId) {
      const backup = room.participants.get(settings.backupParticipantId);
      if (!backup || backup.removing) throw new ConversationError('This agent is not in the chat.', 409);
      if (backup.status === 'ended') throw new ConversationError(`${backup.alias} is not connected.`, 409);
    }
    const prevBackup = room.backupParticipantId;
    const prevTalkMode = room.agentTalkMode;
    const prevTurnMode = room.turnMode;
    const prevPendingHops = room.pendingHops.map((hop) => ({ ...hop }));
    const prevQueue = [...room.pendingA2aQueue];
    const prevActiveExchange = room.activeExchange ? { ...room.activeExchange } : null;
    if (settings.agentTalkMode !== undefined) {
      room.agentTalkMode = settings.agentTalkMode;
      if (settings.agentTalkMode === 'off') {
        for (const hop of room.pendingHops) {
          if (hop.status === 'waiting') hop.status = 'cancelled';
        }
        room.pendingA2aQueue = [];
        prunePendingHops(room);
      } else if (settings.agentTalkMode === 'ask') {
        const keptQueue: PendingA2aDelivery[] = [];
        for (const delivery of room.pendingA2aQueue) {
          if (delivery.approvedByUser) {
            keptQueue.push(delivery);
            continue;
          }
          if (room.activeExchange && delivery.exchangeId === room.activeExchange.exchangeId) {
            room.activeExchange.hopsUsed = Math.max(0, room.activeExchange.hopsUsed - 1);
            room.pendingHops.push({
              hopId: randomUUID(),
              exchangeId: delivery.exchangeId,
              fromParticipantId: delivery.fromParticipantId,
              fromLabel: delivery.fromLabel,
              toParticipantId: delivery.toParticipantId,
              toLabel: delivery.toLabel,
              message: delivery.message,
              reason: 'ask',
              status: 'waiting',
              createdAt: Date.now(),
            });
          }
        }
        room.pendingA2aQueue = keptQueue;
        prunePendingHops(room);
      }
    }
    if (settings.turnMode !== undefined) room.turnMode = settings.turnMode;
    if (settings.backupParticipantId !== undefined) room.backupParticipantId = settings.backupParticipantId;
    try {
      this.chat.save(cwd, room);
    } catch (error) {
      room.agentTalkMode = prevTalkMode;
      room.turnMode = prevTurnMode;
      room.backupParticipantId = prevBackup;
      room.pendingHops = prevPendingHops;
      room.pendingA2aQueue = prevQueue;
      room.activeExchange = prevActiveExchange;
      throw error;
    }
    this.chat.changed(cwd, room);
  }
}
