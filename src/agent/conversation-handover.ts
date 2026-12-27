/** When a usage limit stops an agent, another agent in the same chat can take over its work. */
import type { ChatHost } from './chat-host.js';
import { resolveConversationFiles } from './conversation-files.js';
import { ConversationError, appendEntry, isRoomBusy, spliceEntry } from './conversation-room.js';
import type { ConversationRoom, ParticipantSession } from './conversation-room.js';
import type { ConversationFile } from './conversation-types.js';
import { handoverMessage, limitWords } from './limit-handover.js';
import { CONTINUE_MESSAGE } from './limit-resume.js';
import { limitAttention, newestLimits } from './usage-limits.js';

/** Another agent may still be answering: the backup waits this long for its turn before the person is asked instead. */
const WAIT_MS = 10 * 60_000;
const LOOK_AGAIN_MS = 5_000;
/** An agent that never says when its limit resets is worth trying again after this long. */
const TRY_AGAIN_MS = 5 * 3_600_000;

const reachedLimit = (room: ConversationRoom, participant: ParticipantSession) => {
  const attention = limitAttention(newestLimits(room.participants.values(), participant.agent));
  return attention?.reached ? attention : null;
};

/** Whether a limit keeps this agent from taking over now. */
const isBlocked = (room: ConversationRoom, participant: ParticipantSession): boolean => {
  const reached = reachedLimit(room, participant);
  if (!reached) return false;
  const reportedAt = newestLimits(room.participants.values(), participant.agent)?.reportedAt;
  return reached.resetsAt !== null || reportedAt === undefined || Date.now() - reportedAt < TRY_AGAIN_MS;
};

export class LimitHandovers {
  constructor(private readonly chat: ChatHost) {}

  /** The person's own click: hand over now, this once. Throws with the reason when it cannot. */
  async handOver(cwd: string, room: ConversationRoom, fromId: string, toId: string): Promise<void> {
    const ready = () => {
      const from = room.participants.get(fromId);
      const to = room.participants.get(toId);
      if (!from || !to) throw new ConversationError('One of the agents is no longer in the chat.', 409);
      const problem = this.problem(room, from, to);
      if (problem) throw new ConversationError(problem, 409);
      if (!this.chat.isOpen(cwd, room) || isRoomBusy(room) || to.status !== 'ready') {
        throw new ConversationError('The conversation is not ready. Try again when it is ready.', 409);
      }
      return { from, to };
    };
    // It may have used up its limit elsewhere since it last said so here.
    await ready().to.adapter?.refreshQuota?.();
    const { from, to } = ready();
    this.run(cwd, room, from, to);
  }

  /**
   * After a limit stopped an agent's turn: the backup the person chose for this chat takes over. Says whether the stop
   * is dealt with, so nothing else is planned for it.
   */
  async takeOver(cwd: string, room: ConversationRoom, from: ParticipantSession, turnId: string): Promise<boolean> {
    const backup = () => (room.backupParticipantId ? room.participants.get(room.backupParticipantId) : undefined);
    if (!backup() || room.backupParticipantId === from.id) return false;
    const exchangeId = room.activeExchange?.exchangeId;
    const waiting = Symbol('handover');
    (room.waitingHandovers ??= new Set()).add(waiting);
    const closed = () => this.chat.isDisposed() || this.chat.isEnding(cwd) || !this.chat.isOpen(cwd, room);
    // The person wrote, stopped an agent, planned something else, or left: what they did last counts.
    const moved = () => closed() || !room.waitingHandovers?.has(waiting) || Boolean(room.limitResume)
      || room.participants.get(from.id) !== from || from.turnId !== turnId || room.activeExchange?.exchangeId !== exchangeId;
    /** The backup the chat was told to wait for. */
    let announced: string | null = null;
    const dropped = () => {
      if (announced && !closed()) this.say(cwd, room, `${announced} does not take over any more: the chat went on or was stopped.`);
      return true;
    };
    try {
      await from.adapter?.refreshQuota?.();
      if (moved()) return dropped();
      if (!reachedLimit(room, from)) return false;
      const until = Date.now() + WAIT_MS;
      let asked: string | null = null;
      for (;;) {
        const to = backup();
        // The person changed their mind while it waited.
        if (!to || to.id === from.id) {
          if (announced) this.say(cwd, room, `${announced} does not take over any more.`);
          return false;
        }
        // It got the same request itself: taking over would be doing it twice.
        if (lastRequest(room, from.id)?.targets.includes(to.id)) return false;
        const problem = this.problem(room, from, to)
          ?? (Date.now() > until ? 'The chat was busy for too long.' : null);
        if (problem) {
          this.say(cwd, room, `${to.alias} did not take over. ${problem}`);
          return false;
        }
        if (!isRoomBusy(room) && to.status === 'ready' && !room.queueHold) {
          if (asked !== to.id) {
            asked = to.id;
            // It may have used up its limit elsewhere since it last said so here.
            await to.adapter?.refreshQuota?.();
            if (moved()) return dropped();
            continue;
          }
          try {
            this.run(cwd, room, from, to);
          } catch (error) {
            this.say(cwd, room, `${to.alias} did not take over. ${error instanceof Error ? error.message : String(error)}`);
            return false;
          }
          return true;
        }
        if (announced !== to.alias) {
          announced = to.alias;
          this.say(cwd, room, `${from.alias} reached its ${this.limitOf(room, from)}. ${to.alias} takes over as soon as the chat is free.`);
        }
        await new Promise<void>((resolve) => { setTimeout(resolve, LOOK_AGAIN_MS).unref?.(); });
        if (moved()) return dropped();
      }
    } finally {
      room.waitingHandovers?.delete(waiting);
    }
  }

  private limitOf(room: ConversationRoom, from: ParticipantSession): string {
    return limitWords(reachedLimit(room, from)?.window?.label ?? null);
  }

  /** Why this agent cannot take over from the other one at all, or null when it can once the chat is free. */
  private problem(room: ConversationRoom, from: ParticipantSession, to: ParticipantSession): string | null {
    if (!reachedLimit(room, from)) return `${from.alias}'s limit is not reached any more. You can write to it.`;
    if (to.agent === from.agent) return `${to.alias} shares its limit with ${from.alias}.`;
    if (to.removing || to.status === 'ended' || (to.status === 'ready' && !to.adapter)) return `${to.alias} is not connected.`;
    if (isBlocked(room, to)) return `${to.alias} has reached its limit too.`;
    return null;
  }

  private run(cwd: string, room: ConversationRoom, from: ParticipantSession, to: ParticipantSession): void {
    const request = lastRequest(room, from.id);
    const files = (request?.files ?? []).filter((file) => isSaved(cwd, file));
    const message = handoverMessage({
      from: from.alias, limit: reachedLimit(room, from)?.window?.label ?? null, request: request?.text || null,
      ...(request?.askedBy ? { askedBy: request.askedBy } : {}), attached: files.length > 0, files: [...from.changedFiles.keys()],
    });
    // Sending clears it. A queue that waits for another reason, such as Stop, keeps waiting for the person.
    const pausedByLimit = room.queuePausedByTurn !== undefined && room.queuePausedByTurn === from.turnId;
    const notice = appendEntry(room, { kind: 'notice', text: `${from.alias} reached its ${this.limitOf(room, from)}. ${to.alias} takes over.` }, { authorLabel: 'ContextSpace' });
    try {
      this.chat.send(cwd, room, message, { targetParticipantIds: [to.id], ...(files.length ? { files } : {}) });
    } catch (error) {
      const index = room.entryMeta.findIndex((meta) => meta.entryId === notice.entryId);
      if (index >= 0) spliceEntry(room, index);
      throw error;
    }
    // What the person writes next, and what already waited for the stopped agent, goes to the one that works now.
    room.focusedParticipantId = to.id;
    const instead = (ids: readonly string[]) => [...new Set(ids.map((id) => (id === from.id ? to.id : id)))];
    for (const item of room.queue) {
      if (item.targetParticipantIds) item.targetParticipantIds = instead(item.targetParticipantIds);
      const targets = room.queueTargets.get(item.id);
      if (targets) room.queueTargets.set(item.id, instead(targets));
    }
    if (pausedByLimit) room.queuePaused = false;
    this.chat.trySave(cwd, room);
    this.chat.changed(cwd, room);
  }

  private say(cwd: string, room: ConversationRoom, text: string): void {
    appendEntry(room, { kind: 'notice', text }, { authorLabel: 'ContextSpace' });
    this.chat.trySave(cwd, room);
    this.chat.changed(cwd, room);
  }
}

const isSaved = (cwd: string, file: ConversationFile): boolean => {
  try {
    return resolveConversationFiles(cwd, [file]).length === 1;
  } catch {
    return false;
  }
};

interface LastRequest {
  text: string;
  files: readonly ConversationFile[];
  /** The agents it was for; empty when the chat had only one then. */
  targets: readonly string[];
  askedBy?: string;
}

/**
 * The newest message this agent was asked to answer, by the person or by another agent. "Continue" says nothing about
 * the work, so it is skipped; an earlier handover to this agent does, and holds the request before it.
 */
function lastRequest(room: ConversationRoom, participantId: string): LastRequest | null {
  for (let index = room.entries.length - 1; index >= 0; index -= 1) {
    const entry = room.entries[index]!;
    const meta = room.entryMeta[index];
    const targets = meta?.targetParticipantIds ?? [];
    if (targets.length && !targets.includes(participantId)) continue;
    if (entry.kind === 'agent' && meta?.turnModeLabel === 'agent-to-agent' && targets.length) {
      return { text: entry.text.trim(), files: [], targets, askedBy: meta.authorLabel };
    }
    if (entry.kind !== 'user') continue;
    const text = entry.text.trim();
    if ((text || entry.files?.length) && text !== CONTINUE_MESSAGE) return { text, files: entry.files ?? [], targets };
  }
  return null;
}
