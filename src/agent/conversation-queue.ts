/** Messages the person wrote while an agent was still at work. They are sent one by one when it is free. */
import { ConversationFileError, resolveConversationFiles } from './conversation-files.js';
import { parseMentionTargets } from './conversation-room-relay.js';
import {
  ConversationError, appendEntry, clearLimitResume, focusedParticipant, isRoomBusy, normalizedTurnOrder, queuedItem,
  resolveSendTargets,
} from './conversation-room.js';
import type { ConversationRoom, ParticipantSession, SendMessageOptions } from './conversation-room.js';
import type { ChatHost } from './chat-host.js';

/** How many messages can wait at once. */
export const MAX_QUEUED = 10;

export class ConversationQueue {
  constructor(private readonly chat: ChatHost) {}

  advance(cwd: string, room: ConversationRoom): void {
    if (!this.chat.isOpen(cwd, room) || this.chat.isEnding(cwd) || room.queuePaused || room.queueHold || !room.queue.length) return;
    if (isRoomBusy(room)) return;
    const next = room.queue[0]!;
    const effectiveTargetIds = next.targetParticipantIds?.length
      ? next.targetParticipantIds
      : room.queueTargets.get(next.id);
    let resolvedTargets: ParticipantSession[];
    if (effectiveTargetIds?.length) {
      const present = effectiveTargetIds.map((id) => ({ id, participant: room.participants.get(id) }));
      const removed = present.filter(({ participant }) => !participant || participant.removing);
      const disconnected = present.filter(({ participant }) => participant && !participant.removing && participant.status === 'ended');
      if (disconnected.length > 0) {
        room.queuePaused = true;
        room.queueAfterStopTurnIds.clear();
        appendEntry(
          room,
          { kind: 'notice', text: `Paused the queue because ${disconnected[0]!.participant!.alias} is disconnected.` },
          { authorLabel: 'ContextSpace' },
        );
        this.chat.trySave(cwd, room);
        this.chat.changed(cwd, room);
        return;
      }
      if (removed.length > 0) {
        if (removed.length === effectiveTargetIds.length) {
          room.queue.shift();
          room.queueTargets.delete(next.id);
          room.settledQueueIds.add(next.id);
          appendEntry(room, { kind: 'notice', text: 'Dropped a queued message because its target agent left the chat.' }, { authorLabel: 'ContextSpace' });
          this.chat.trySave(cwd, room);
          this.chat.changed(cwd, room);
          this.advance(cwd, room);
          return;
        }
        room.queuePaused = true;
        room.queueAfterStopTurnIds.clear();
        appendEntry(room, { kind: 'notice', text: 'Paused the queue because one of the target agents left the chat.' }, { authorLabel: 'ContextSpace' });
        this.chat.trySave(cwd, room);
        this.chat.changed(cwd, room);
        return;
      }
      resolvedTargets = present.map(({ participant }) => participant!);
    } else {
      try {
        resolvedTargets = resolveSendTargets(room, next.text).targets;
      } catch {
        room.queuePaused = true;
        room.queueAfterStopTurnIds.clear();
        this.chat.trySave(cwd, room);
        this.chat.changed(cwd, room);
        return;
      }
    }
    if (resolvedTargets.some((participant) => participant.removing || participant.status !== 'ready' || !participant.adapter)) return;
    const dispatchOptions: SendMessageOptions = {
      ...(effectiveTargetIds?.length ? { targetParticipantIds: effectiveTargetIds } : {}),
      ...(next.turnMode ? { turnMode: next.turnMode } : {}),
      ...(next.files ? { files: next.files } : {}),
    };
    room.queueAfterStopTurnIds.clear();
    try {
      this.chat.send(cwd, room, next.text, dispatchOptions);
      room.queue.shift();
      room.queueTargets.delete(next.id);
      room.settledQueueIds.add(next.id);
    } catch (error) {
      room.queuePaused = true;
      if (error instanceof ConversationFileError) {
        appendEntry(room, { kind: 'notice', text: `Paused the queue: ${error.message}` }, { authorLabel: 'ContextSpace' });
      }
    }
    this.chat.trySave(cwd, room);
    this.chat.changed(cwd, room);
  }

  add(cwd: string, room: ConversationRoom, queuedId: string, text: string, options?: SendMessageOptions): void {
    if (room.settledQueueIds.has(queuedId) || room.queue.some((entry) => entry.id === queuedId)) return;
    if (room.queue.length >= MAX_QUEUED) {
      throw new ConversationError(`Up to ${MAX_QUEUED} messages can wait. Send or remove one first.`, 409);
    }
    const files = options?.files?.length ? resolveConversationFiles(cwd, options.files) : undefined;
    let snapshotTargets: string[] | undefined;
    let insertedTarget = false;
    if (!options?.targetParticipantIds?.length) {
      const candidates = normalizedTurnOrder(room)
        .map((participantId) => room.participants.get(participantId))
        .filter((participant): participant is ParticipantSession => Boolean(participant && !participant.removing));
      const mentioned = parseMentionTargets(text, candidates);
      if (mentioned.participantIds.length) {
        snapshotTargets = mentioned.participantIds;
      } else {
        const focused = focusedParticipant(room);
        if (focused && !focused.removing) snapshotTargets = [focused.id];
      }
      if (snapshotTargets?.length) {
        room.queueTargets.set(queuedId, snapshotTargets);
        insertedTarget = true;
      }
    }
    room.queue.push({
      id: queuedId,
      text,
      ...(files ? { files } : {}),
      ...(options?.targetParticipantIds?.length ? { targetParticipantIds: options.targetParticipantIds } : {}),
      ...(options?.turnMode ? { turnMode: options.turnMode } : {}),
    });
    try {
      this.chat.save(cwd, room);
    } catch (error) {
      const pushedIndex = room.queue.findIndex((entry) => entry.id === queuedId);
      if (pushedIndex !== -1) room.queue.splice(pushedIndex, 1);
      if (insertedTarget) room.queueTargets.delete(queuedId);
      throw error;
    }
    this.chat.changed(cwd, room);
    this.advance(cwd, room);
  }

  edit(cwd: string, room: ConversationRoom, queuedId: string, text: string): void {
    const item = queuedItem(room, queuedId);
    if (!text.trim() && !item.files) throw new ConversationError('Write a message first.', 400);
    const prevText = item.text;
    const prevHold = room.queueHold;
    const prevItemTargets = item.targetParticipantIds ? [...item.targetParticipantIds] : undefined;
    const prevTargets = room.queueTargets.get(queuedId);
    item.text = text;
    const candidates = normalizedTurnOrder(room)
      .map((participantId) => room.participants.get(participantId))
      .filter((participant): participant is ParticipantSession => Boolean(participant && !participant.removing));
    const mentioned = parseMentionTargets(text, candidates);
    if (mentioned.explicitAll) {
      delete item.targetParticipantIds;
      const liveIds = candidates.filter((participant) => participant.status !== 'ended').map((participant) => participant.id);
      if (liveIds.length) room.queueTargets.set(queuedId, liveIds);
      else room.queueTargets.delete(queuedId);
    } else if (mentioned.participantIds.length) {
      delete item.targetParticipantIds;
      room.queueTargets.set(queuedId, mentioned.participantIds);
    } else if (!item.targetParticipantIds?.length) {
      const focused = focusedParticipant(room);
      if (focused && !focused.removing) room.queueTargets.set(queuedId, [focused.id]);
      else room.queueTargets.delete(queuedId);
    }
    if (room.queueHold === queuedId) room.queueHold = null;
    try {
      this.chat.save(cwd, room);
    } catch (error) {
      item.text = prevText;
      room.queueHold = prevHold;
      if (prevItemTargets !== undefined) item.targetParticipantIds = prevItemTargets;
      else delete item.targetParticipantIds;
      if (prevTargets !== undefined) room.queueTargets.set(queuedId, prevTargets);
      else room.queueTargets.delete(queuedId);
      throw error;
    }
    this.chat.changed(cwd, room);
    this.advance(cwd, room);
  }

  remove(cwd: string, room: ConversationRoom, queuedId: string): void {
    room.queue.splice(room.queue.indexOf(queuedItem(room, queuedId)), 1);
    room.queueTargets.delete(queuedId);
    room.settledQueueIds.add(queuedId);
    if (room.queueHold === queuedId) room.queueHold = null;
    if (!room.queue.length) room.queuePaused = false;
    this.chat.save(cwd, room);
    this.chat.changed(cwd, room);
    this.advance(cwd, room);
  }

  hold(cwd: string, room: ConversationRoom, queuedId: string | null): void {
    if (queuedId !== null) queuedItem(room, queuedId);
    room.queueHold = queuedId;
    this.chat.save(cwd, room);
    this.chat.changed(cwd, room);
    this.advance(cwd, room);
  }

  resume(cwd: string, room: ConversationRoom): void {
    clearLimitResume(room);
    room.queuePausedByTurn = undefined;
    room.queuePaused = false;
    this.chat.save(cwd, room);
    this.chat.changed(cwd, room);
    this.advance(cwd, room);
  }

  async sendNow(cwd: string, room: ConversationRoom, queuedId: string): Promise<void> {
    const item = queuedItem(room, queuedId);
    // Before the running work is stopped for it.
    if (item.files) resolveConversationFiles(cwd, item.files);
    const prevQueue = [...room.queue];
    const prevPaused = room.queuePaused;
    const prevHold = room.queueHold;
    const prevPendingSequence = room.pendingSequence;
    room.queue.splice(room.queue.indexOf(item), 1);
    room.queue.unshift(item);
    room.queuePaused = false;
    room.queueHold = null;
    room.pendingSequence = null;
    clearLimitResume(room);
    try {
      this.chat.save(cwd, room);
    } catch (error) {
      room.queue.splice(0, room.queue.length, ...prevQueue);
      room.queuePaused = prevPaused;
      room.queueHold = prevHold;
      room.pendingSequence = prevPendingSequence;
      throw error;
    }
    this.chat.changed(cwd, room);
    const workingStops = [...room.participants.values()]
      .filter((participant) => participant.status === 'working' && participant.turnId)
      .map((participant) => ({ participantId: participant.id, turnId: participant.turnId! }));
    const stoppingTurnIds = [...room.participants.values()]
      .filter((participant) => participant.status === 'stopping' && participant.turnId)
      .map((participant) => participant.turnId!);
    for (const { turnId } of workingStops) room.queueAfterStopTurnIds.add(turnId);
    for (const turnId of stoppingTurnIds) room.queueAfterStopTurnIds.add(turnId);
    if (workingStops.length) {
      await Promise.all(workingStops.map(({ participantId, turnId }) => this.chat.stopTurn(cwd, room.id, turnId, participantId)));
      if (this.chat.isOpen(cwd, room)) {
        for (const { turnId } of workingStops) room.queueAfterStopTurnIds.delete(turnId);
        this.advance(cwd, room);
      }
    } else if (!stoppingTurnIds.length) {
      this.advance(cwd, room);
    }
  }
}
