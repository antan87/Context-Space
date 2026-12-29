/** Messages the person wrote while an agent was still at work. They are sent one by one when it is free. */
import { randomUUID } from 'node:crypto';
import { ConversationFileError, resolveConversationFiles } from './conversation-files.js';
import { parseMentionTargets } from './conversation-room-relay.js';
import {
  ConversationError, appendEntry, clearLimitResume, focusedParticipant, isRoomBusy, normalizedTurnOrder, queuedItem,
  resolveSendTargets,
} from './conversation-room.js';
import type { ConversationRoom, ParticipantSession, SendMessageOptions } from './conversation-room.js';
import type { ChatHost } from './chat-host.js';
import { hasNextInQueue, type ConversationQueued } from './conversation-types.js';
import { RESUME_GRACE_MS, resumeStep } from './limit-resume.js';
import { answersAgainAt } from './usage-limits.js';

/** How many messages can wait at once. */
export const MAX_QUEUED = 10;

function hasActiveParticipant(room: ConversationRoom): boolean {
  return [...room.participants.values()].some(({ status, removing }) => !removing && status !== 'ended');
}

export class ConversationQueue {
  constructor(private readonly chat: ChatHost) {}

  advance(cwd: string, room: ConversationRoom): void {
    if (!this.chat.isOpen(cwd, room)) return;
    this.watchResets(cwd, room);
    if (this.chat.isEnding(cwd) || room.queuePaused || room.queueHold) return;
    if (isRoomBusy(room)) return;
    const next = room.queue.find(({ waitsUntil }) => waitsUntil === undefined);
    if (!next) return;
    const takeOut = () => { room.queue.splice(room.queue.indexOf(next), 1); };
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
          takeOut();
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
      takeOut();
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

  /**
   * A message to agents of which some are at their limit: those get it when their limit resets, each account by itself,
   * and the others get it now, or as soon as they are free.
   */
  addAfterReset(cwd: string, room: ConversationRoom, queuedId: string, text: string, options?: SendMessageOptions): void {
    if (room.settledQueueIds.has(queuedId) || room.queue.some((entry) => entry.id === queuedId)) return;
    const { targets } = resolveSendTargets(room, text, options?.targetParticipantIds);
    const now = Date.now();
    const everyone = [...room.participants.values()];
    const waiting = new Map<string, { until: number; ids: string[] }>();
    const free: ParticipantSession[] = [];
    for (const target of targets) {
      const until = answersAgainAt(everyone, [target], now);
      if (until === null) free.push(target);
      else waiting.set(target.agent, { until, ids: [...(waiting.get(target.agent)?.ids ?? []), target.id] });
    }
    // The limit has reset since the person saw it.
    if (!waiting.size) return this.add(cwd, room, queuedId, text, options);
    const goesNow = free.length > 0
      && !room.queuePaused
      && !room.queueHold
      && !hasNextInQueue(room.queue)
      && !room.pendingSequence
      && free.every(({ status, adapter, removing }) => status === 'ready' && adapter && !removing);
    if (room.queue.length + waiting.size + (free.length && !goesNow ? 1 : 0) > MAX_QUEUED) {
      throw new ConversationError(`Up to ${MAX_QUEUED} messages can wait. Send or remove one first.`, 409);
    }
    const files = options?.files?.length ? resolveConversationFiles(cwd, options.files) : undefined;
    const part = (id: string, ids: string[]): ConversationQueued => ({
      id, text, ...(files ? { files } : {}), targetParticipantIds: ids,
      ...(options?.turnMode && ids.length > 1 ? { turnMode: options.turnMode } : {}),
    });
    const added = [...waiting.values()].map(({ until, ids }, index) => ({
      ...part(index ? randomUUID() : queuedId, ids), waitsUntil: until,
    }));
    const forFree = free.length ? part(randomUUID(), free.map(({ id }) => id)) : undefined;
    const queue = [...room.queue];
    room.queue.push(...(forFree && !goesNow ? [forFree] : []), ...added);
    try {
      this.chat.save(cwd, room);
      if (forFree && goesNow) {
        const { id: _id, text: _text, ...sendOptions } = forFree;
        this.chat.send(cwd, room, text, sendOptions);
      }
    } catch (error) {
      room.queue.splice(0, room.queue.length, ...queue);
      this.chat.trySave(cwd, room);
      throw error;
    }
    this.chat.changed(cwd, room);
    this.advance(cwd, room);
  }

  /** Lets go what waited for a limit that no longer keeps its agents from answering. Says whether anything changed or missed its reset. */
  release(
    room: ConversationRoom,
    now = Date.now(),
    options?: { skipInGrace?: boolean; checkMissed?: boolean },
  ): { changed: boolean; missed: boolean } {
    let changed = false;
    let missed = false;
    for (const item of room.queue) {
      if (item.waitsUntil === undefined) continue;
      if (options?.skipInGrace && item.waitsUntil <= now && now < item.waitsUntil + RESUME_GRACE_MS) continue;
      const until = this.resetFor(room, item, now);
      if (until === item.waitsUntil) continue;
      if (until === null) {
        if (options?.checkMissed && resumeStep(item.waitsUntil, now).do === 'missed') missed = true;
        delete item.waitsUntil;
      } else {
        item.waitsUntil = until;
      }
      changed = true;
    }
    return { changed, missed };
  }

  private targetsOf(room: ConversationRoom, item: ConversationQueued): ParticipantSession[] {
    return (item.targetParticipantIds ?? room.queueTargets.get(item.id) ?? []).flatMap((id) => room.participants.get(id) ?? []);
  }

  private resetFor(room: ConversationRoom, item: ConversationQueued, now = Date.now()): number | null {
    return answersAgainAt([...room.participants.values()], this.targetsOf(room, item), now);
  }

  /** While something waits for a limit: looks again in short steps, because a long timer fires late after sleep. */
  private watchResets(cwd: string, room: ConversationRoom): void {
    const next = Math.min(...room.queue.flatMap(({ waitsUntil }) => waitsUntil ?? []));
    if (room.queueResetTimer || !Number.isFinite(next) || !hasActiveParticipant(room)) return;
    const step = resumeStep(next, Date.now());
    room.queueResetTimer = setTimeout(() => {
      void this.lookAtResets(cwd, room).finally(() => {
        room.queueResetTimer = undefined;
        if (!this.chat.isDisposed()) this.advance(cwd, room);
      });
    }, step.do === 'wait' ? step.ms : 0);
    room.queueResetTimer.unref?.();
  }

  private async lookAtResets(cwd: string, room: ConversationRoom): Promise<void> {
    if (this.chat.isDisposed() || !this.chat.isOpen(cwd, room) || !hasActiveParticipant(room)) return;
    const now = Date.now();
    // Just after the reset the agent may still refuse: its clock and the account's are not exactly the same.
    const due = room.queue.filter(({ waitsUntil }) => waitsUntil !== undefined && now >= waitsUntil + RESUME_GRACE_MS);
    // An agent that can be asked says whether the limit is really free; for the others the reset time has to do.
    const asked = new Map(due.flatMap((item) => this.targetsOf(room, item)).map((target) => [target.agent, target]));
    if (asked.size) {
      await Promise.all([...asked.values()].map((target) => target.adapter?.refreshQuota?.()?.catch(() => undefined)));
      if (this.chat.isDisposed() || !this.chat.isOpen(cwd, room) || !hasActiveParticipant(room)) return;
    }
    const { changed, missed } = this.release(room, Date.now(), { skipInGrace: true, checkMissed: true });
    if (missed) {
      room.queuePaused = true;
      room.queuePausedByTurn = undefined;
      appendEntry(
        room,
        { kind: 'notice', text: 'Paused the queue because a waiting message missed its reset. Resume the queue or send it now when you are ready.' },
        { authorLabel: 'ContextSpace' },
      );
    }
    if (!changed && !missed) return;
    this.chat.trySave(cwd, room);
    this.chat.changed(cwd, room);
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
    // Another agent may be named now, one that can answer.
    const prevWaits = item.waitsUntil;
    if (prevWaits !== undefined) {
      item.targetParticipantIds ??= room.queueTargets.get(queuedId);
      item.waitsUntil = this.resetFor(room, item) ?? undefined;
    }
    try {
      this.chat.save(cwd, room);
    } catch (error) {
      item.text = prevText;
      item.waitsUntil = prevWaits;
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
    if (!hasNextInQueue(room.queue)) room.queuePaused = false;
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
    const prevWaits = item.waitsUntil;
    // The person knows better than the last report, for example after buying more usage.
    delete item.waitsUntil;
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
      item.waitsUntil = prevWaits;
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
