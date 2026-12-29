/**
 * Turns: the person's message goes to one agent, to several at once, or to several one after another, and each agent
 * gets what it missed since its last turn.
 */
import { randomUUID } from 'node:crypto';
import { conversationFilesNote, readPromptPictures, resolveConversationFiles } from './conversation-files.js';
import { NOTE_END, NOTE_START, buildRoomDeltaNote, buildRoomRosterNote } from './conversation-room-relay.js';
import { hasNextInQueue, type ConversationFile, type ConversationLimits, type RoomEntryMeta } from './conversation-types.js';
import { CHAT_HARNESSES, reportsLimits } from './acp/catalogue.js';
import {
  ConversationError, appendEntry, buildRoomSnapshot, clearLimitResume, finishEntries, isMultiAgentRoom,
  normalizedTurnOrder, prunePendingHops, resolveSendTargets, spliceEntry, statusAfterTurn,
} from './conversation-room.js';
import type { ConversationRoom, ParticipantSession, SendMessageOptions } from './conversation-room.js';
import type { ChatHost } from './chat-host.js';
import { DEFAULT_HOP_LIMIT } from './agent-messages.js';
import type { AgentMessages } from './agent-messages.js';
import type { ConversationQueue } from './conversation-queue.js';
import type { LimitResumes } from './conversation-limits.js';
import type { AgentSettings } from './agent-settings.js';

const NOTE_WAIT_MS = 500;
const MAX_REMINDED = 10;

/** An open plan question the agent is reminded of, so an answer given in the chat is recorded in the plan. */
export interface OpenQuestion {
  id: string;
  title: string;
}

/**
 * Owner, 18 Dec: questions answered in the chat "just lay there". The agent only closes a plan question when it
 * records the answer, so the first message after a question opens carries it, once per conversation.
 */
export function openQuestionsNote(questions: readonly OpenQuestion[]): string {
  // A title can't carry the envelope's own tags, or the replay would cut at the wrong place.
  const lines = questions.slice(0, MAX_REMINDED).map(({ id, title }) =>
    `- [${id}] ${title.replace(/<(\/?)contextspace-note/gi, '‹$1contextspace-note').replace(/\s+/g, ' ').trim().slice(0, 240)}`);
  return [
    NOTE_START,
    'Added by ContextSpace, not written by the person: these questions in this workspace\'s plan wait for their answer.',
    ...lines,
    'If the message above answers one, read the plan first: if that question is still open, record the answer before you go on (change_plan or `ctxspace plan apply`, op "answer", in the person\'s words). Leave a question that was closed meanwhile, and leave the others.',
    NOTE_END,
  ].join('\n');
}

/** The other parts of the chat that go on when a turn ends. */
interface TurnParts {
  settings: AgentSettings;
  agentMessages: AgentMessages;
  queue: ConversationQueue;
  limits: LimitResumes;
}

export class ConversationTurns {
  constructor(
    private readonly chat: ChatHost,
    private readonly parts: TurnParts,
    private readonly openQuestions?: (cwd: string) => Promise<readonly OpenQuestion[]>,
  ) {}

  send(cwd: string, room: ConversationRoom, text: string, options?: SendMessageOptions): void {
    const { targets, followDefaultOrder } = resolveSendTargets(room, text, options?.targetParticipantIds);
    for (const target of targets) {
      if (target.removing || target.status !== 'ready' || !target.adapter) {
        throw new ConversationError('The conversation is not ready. Try again when it is ready.', 409);
      }
    }
    // Before anything changes: a message whose file is gone stays in the box or the queue.
    const files = options?.files?.length ? resolveConversationFiles(cwd, options.files) : undefined;
    const turnMode = options?.turnMode ?? room.turnMode;
    if (targets.length > 1 && turnMode === 'turns' && room.pendingSequence) {
      throw new ConversationError('A sequential turn is already running. Wait for it to finish or queue this message.', 409);
    }
    if (room.pendingSequence) {
      const reserved = new Set(room.pendingSequence.remainingParticipantIds);
      const conflict = targets.find((target) => reserved.has(target.id));
      if (conflict) {
        throw new ConversationError(`${conflict.alias} is already waiting for its turn in the active sequence.`, 409);
      }
    }
    // Writing first takes over from what was planned for the reset.
    clearLimitResume(room);
    room.queuePausedByTurn = undefined;
    const turnModeLabel: RoomEntryMeta['turnModeLabel'] = targets.length === 1 ? 'single' : turnMode;
    const targetLabel = targets.map((target) => target.alias).join(', ');
    for (const hop of room.pendingHops) {
      if (hop.status === 'waiting') hop.status = 'cancelled';
    }
    prunePendingHops(room);
    room.pendingA2aQueue = [];
    const previousExchangeId = room.activeExchange?.exchangeId;
    room.activeExchange = {
      exchangeId: randomUUID(),
      hopsUsed: 0,
      hopLimit: DEFAULT_HOP_LIMIT,
      paused: false,
    };
    // Agents still busy with an earlier message build alongside this one, so they can keep talking to the others.
    for (const participant of room.participants.values()) {
      if (participant.status === 'working' && participant.turnExchangeId === previousExchangeId) {
        participant.turnExchangeId = room.activeExchange.exchangeId;
      }
    }
    if (room.pendingSequence && room.pendingSequence.exchangeId === previousExchangeId) {
      room.pendingSequence.exchangeId = room.activeExchange.exchangeId;
    }
    const userMeta = appendEntry(
      room,
      { kind: 'user', text, ...(files ? { files } : {}) },
      {
        authorLabel: 'You',
        ...(isMultiAgentRoom(room) || targets.length > 1 ? { targetLabel, targetParticipantIds: targets.map((target) => target.id), turnModeLabel } : {}),
      },
    );

    this.chat.personWrote(cwd);

    if (targets.length === 1) {
      this.start(cwd, room, targets[0]!, text, userMeta.entryId, undefined, undefined, files);
    } else if (turnMode === 'parallel') {
      for (const target of targets) {
        this.start(cwd, room, target, text, userMeta.entryId, undefined, undefined, files);
      }
    } else {
      const [first, ...rest] = targets;
      const sequenceId = rest.length ? randomUUID() : undefined;
      room.pendingSequence = sequenceId
        ? {
          sequenceId,
          userEntryId: userMeta.entryId,
          exchangeId: room.activeExchange.exchangeId,
          activeParticipantId: first!.id,
          activeTurnId: null,
          text,
          ...(files ? { files } : {}),
          remainingParticipantIds: rest.map((target) => target.id),
          followDefaultOrder,
        }
        : null;
      this.start(cwd, room, first!, text, userMeta.entryId, sequenceId, undefined, files);
    }
    this.chat.trySave(cwd, room);
    this.chat.changed(cwd, room);
  }

  /** Gives one agent something to answer. `sequenceId` says it is one of several that answer in turn. */
  start(
    cwd: string,
    room: ConversationRoom,
    participant: ParticipantSession,
    text: string,
    userEntryId: string,
    sequenceId?: string,
    exchangeIdOverride?: string,
    files: readonly ConversationFile[] = [],
  ): void {
    const adapter = participant.adapter!;
    participant.status = 'working';
    const turnId = randomUUID();
    participant.turnId = turnId;
    participant.turnExchangeId = exchangeIdOverride ?? room.activeExchange?.exchangeId;
    if (sequenceId && room.pendingSequence?.sequenceId === sequenceId) {
      room.pendingSequence.activeParticipantId = participant.id;
      room.pendingSequence.activeTurnId = turnId;
    }
    const replyStart = room.entries.length;
    const quotaReply = CHAT_HARNESSES[participant.agent].quotaReply;
    let failed = false;

    const replaceQuotaReply = () => {
      if (participant.status !== 'working' || participant.turnId !== turnId) return;
      const start = Math.max(0, participant.inFlightTurn?.turnId === turnId ? participant.inFlightTurn.replyStart : replyStart);
      const messages = room.entries.slice(start).flatMap((entry, offset) => {
        const index = start + offset;
        return entry.kind === 'agent' && room.entryMeta[index]?.participantId === participant.id
          ? [{ index, text: entry.text }]
          : [];
      });
      const notice = quotaReply?.(messages.map(({ text: body }) => body).join(''));
      if (!notice) return;
      const last = messages.pop();
      if (!last) return;
      room.entries[last.index] = { kind: 'notice', text: notice };
      const at = Date.now();
      failed = true;
      participant.quotaReplyReachedAt = at;
      participant.limits = { status: 'reached', resetsAt: null, windows: participant.limits?.windows ?? [], reportedAt: at };
      for (const { index } of messages.reverse()) spliceEntry(room, index);
    };
    if (quotaReply) adapter.once('reply_complete', replaceQuotaReply);
    const markFailed = () => { failed = true; };
    adapter.on('turn_failed', markFailed);
    let completed = false;
    let clearedQuotaReplyLimits: ConversationLimits | undefined;
    const markCompleted = () => {
      completed = true;
      if (!failed && participant.status === 'working' && participant.turnId === turnId && participant.quotaReplyReachedAt !== undefined) {
        clearedQuotaReplyLimits = participant.limits ?? undefined;
        participant.quotaReplyReachedAt = undefined;
      }
    };
    adapter.on('reply_complete', markCompleted);

    const isSlash = text.trimStart().startsWith('/');
    const notes: string[] = [];
    let batchEntryIds: string[] = [];
    let nextRosterDigest: string | null = null;

    if (!isSlash && (isMultiAgentRoom(room) || participant.selfHistoryRelayBeforeIndex !== undefined)) {
      const streamingParticipantIds = new Set<string>();
      for (const candidate of room.participants.values()) {
        if (candidate.id !== participant.id && candidate.status === 'working') {
          streamingParticipantIds.add(candidate.id);
        }
      }
      const delta = buildRoomDeltaNote(
        room.entries,
        room.entryMeta,
        participant.deliveredIds,
        participant.id,
        userEntryId,
        12_000,
        streamingParticipantIds,
        participant.selfHistoryRelayBeforeIndex ?? false,
        cwd,
      );
      if (delta.note) notes.push(delta.note);
      batchEntryIds = delta.batchEntryIds;
      if (isMultiAgentRoom(room)) {
        const roster = buildRoomRosterNote(buildRoomSnapshot(room), participant.id, participant.lastRosterDigest);
        if (roster.note) notes.push(roster.note);
        nextRosterDigest = roster.digest;
      }
    }

    participant.inFlightTurn = {
      turnId,
      userEntryId,
      batchEntryIds,
      rosterDigest: nextRosterDigest,
      replyStart,
    };

    // A command must stay one block of text, so its files are named inside it. A message without words is the note alone.
    let words = text;
    if (files.length) {
      const filesNote = conversationFilesNote(cwd, files);
      if (isSlash) words = `${text}\n\n${filesNote}`;
      else if (text.trim()) notes.unshift(filesNote);
      else words = filesNote;
    }
    const readPictures = !isSlash && files.some((file) => file.picture) ? () => readPromptPictures(cwd, files) : undefined;
    const deliver = (extra: readonly string[]) => readPictures
      ? adapter.send(words, extra, readPictures)
      : adapter.send(words, extra.length ? extra : undefined);
    const sent = isSlash || !this.openQuestions
      ? deliver(notes)
      : this.questionNote(cwd, participant).then(({ notes: questionNotes, ids }) => {
        if (participant.status !== 'working' || participant.turnId !== turnId) return;
        const reminded = participant.remindedQuestions ??= new Set();
        for (const id of ids) reminded.add(id);
        return deliver([...notes, ...questionNotes]);
      });

    participant.turn = sent.catch(() => {
      failed = true;
    }).finally(() => {
      adapter.off('reply_complete', replaceQuotaReply);
      adapter.off('turn_failed', markFailed);
      adapter.off('reply_complete', markCompleted);
      if (participant.turnId !== turnId) return;

      const inFlight = participant.inFlightTurn;
      participant.inFlightTurn = undefined;
      if (!this.chat.isOpen(cwd, room)) return;
      if (completed && !failed && participant.status === 'working' && inFlight?.turnId === turnId) {
        participant.deliveredIds.add(userEntryId);
        for (const entryId of inFlight.batchEntryIds) participant.deliveredIds.add(entryId);
        if (inFlight.rosterDigest !== null) participant.lastRosterDigest = inFlight.rosterDigest;
        if (participant.selfHistoryRelayBeforeIndex !== undefined) {
          const upper = Math.min(participant.selfHistoryRelayBeforeIndex, room.entries.length);
          let hasUndeliveredPreReconnect = false;
          for (let idx = 0; idx < upper; idx += 1) {
            const entry = room.entries[idx];
            const meta = room.entryMeta[idx];
            if (
              entry
              && meta
              && (entry.kind === 'user' || entry.kind === 'agent')
              && meta.turnModeLabel !== 'agent-to-agent'
              && !participant.deliveredIds.has(meta.entryId)
            ) {
              hasUndeliveredPreReconnect = true;
              break;
            }
          }
          if (!hasUndeliveredPreReconnect) participant.selfHistoryRelayBeforeIndex = undefined;
        }
      }

      if (participant.status === 'working') {
        finishEntries(room, participant.id);
        participant.status = 'ready';
        if (failed && hasNextInQueue(room.queue) && !room.queuePaused) {
          room.queuePaused = true;
          room.queuePausedByTurn = turnId;
        }
        const wasQuotaReplyLimits = clearedQuotaReplyLimits !== undefined && participant.limits === clearedQuotaReplyLimits;
        const isSyntheticQuotaLimit = Boolean(
          participant.limits
          && participant.limits.status === 'reached'
          && !participant.limits.windows.length
          && participant.limits.resetsAt === null,
        );
        if (completed && !failed && participant.limits && (!reportsLimits(participant.agent) || wasQuotaReplyLimits || isSyntheticQuotaLimit)) {
          participant.limits = wasQuotaReplyLimits && participant.limits.windows.length
            ? { ...participant.limits, status: 'ok', reportedAt: Date.now() }
            : null;
        }
        try {
          this.chat.save(cwd, room);
        } catch (error) {
          appendEntry(
            room,
            { kind: 'notice', text: `Couldn't save conversation state: ${error instanceof Error ? error.message : String(error)}` },
            { authorLabel: 'ContextSpace' },
          );
        }
        // Counted before anyone hears that this agent is free: a takeover may follow, and an update must not start first.
        if (failed) room.planningResumes = (room.planningResumes ?? 0) + 1;
        try {
          this.chat.changed(cwd, room);
          this.parts.settings.takeNextMode(cwd, room, participant);

          if (sequenceId) {
            this.finishStep(cwd, room, sequenceId, participant.id, turnId);
          }
          this.parts.agentMessages.deliver(cwd, room);
          this.parts.queue.advance(cwd, room);
        } finally {
          if (failed) void this.parts.limits.afterFailedTurn(cwd, room, participant, turnId);
        }
      } else if (sequenceId && participant.status !== 'stopping') {
        this.finishStep(cwd, room, sequenceId, participant.id, turnId);
      }
    });
  }

  /** The agent went on by itself, such as when a command it left running ended. It works like in any other turn. */
  startOwn(cwd: string, room: ConversationRoom, participant: ParticipantSession): void {
    if (!participant.canReceive || (participant.status !== 'ready' && participant.status !== 'changing-model') || !this.chat.isOpen(cwd, room)) return;
    const turnId = randomUUID();
    participant.status = 'working';
    participant.turnId = turnId;
    participant.turnExchangeId = room.activeExchange?.exchangeId;
    participant.inFlightTurn = { turnId, batchEntryIds: [], rosterDigest: null, replyStart: room.entries.length };
    // Told with its first words or step, which follow at once: until then the turn before would look at work again.
  }

  endOwn(cwd: string, room: ConversationRoom, participant: ParticipantSession): void {
    if (!participant.inFlightTurn || participant.inFlightTurn.userEntryId) return;
    participant.inFlightTurn = undefined;
    // One that is being stopped is finished there.
    if (participant.status !== 'working' || !this.chat.isOpen(cwd, room)) return;
    finishEntries(room, participant.id);
    participant.status = statusAfterTurn(participant);
    this.chat.trySave(cwd, room);
    this.chat.changed(cwd, room);
    this.parts.settings.takeNextMode(cwd, room, participant);
    this.chat.goOn(cwd, room);
  }

  private async questionNote(cwd: string, participant: ParticipantSession): Promise<{ notes: string[]; ids: string[] }> {
    if (!this.openQuestions) return { notes: [], ids: [] };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const questions = await Promise.race([
      this.openQuestions(cwd).catch(() => []),
      new Promise<readonly OpenQuestion[]>((resolve) => { timer = setTimeout(() => resolve([]), NOTE_WAIT_MS); }),
    ]).finally(() => clearTimeout(timer));
    const reminded = participant.remindedQuestions ?? new Set<string>();
    const fresh = questions.filter(({ id }) => !reminded.has(id)).slice(0, MAX_REMINDED);
    if (!fresh.length) return { notes: [], ids: [] };
    return { notes: [openQuestionsNote(fresh)], ids: fresh.map(({ id }) => id) };
  }

  /** The order in which the agents answer when they take turns. */
  setOrder(cwd: string, room: ConversationRoom, participantIds: string[]): void {
    const nextOrder: string[] = [];
    const seen = new Set<string>();
    for (const participantId of participantIds) {
      if (room.participants.has(participantId) && !seen.has(participantId)) {
        seen.add(participantId);
        nextOrder.push(participantId);
      }
    }
    for (const participantId of normalizedTurnOrder(room)) {
      if (!seen.has(participantId)) {
        seen.add(participantId);
        nextOrder.push(participantId);
      }
    }
    const prevOrder = [...room.turnOrder];
    const prevRemaining = room.pendingSequence?.followDefaultOrder
      ? [...room.pendingSequence.remainingParticipantIds]
      : null;
    room.turnOrder = nextOrder;
    if (room.pendingSequence?.followDefaultOrder) {
      const rank = new Map(nextOrder.map((id, index) => [id, index]));
      room.pendingSequence.remainingParticipantIds.sort(
        (a, b) => (rank.get(a) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b) ?? Number.MAX_SAFE_INTEGER),
      );
    }
    try {
      this.chat.save(cwd, room);
    } catch (error) {
      room.turnOrder = prevOrder;
      if (prevRemaining && room.pendingSequence) {
        room.pendingSequence.remainingParticipantIds = prevRemaining;
      }
      throw error;
    }
    this.chat.changed(cwd, room);
    if (room.pendingSequence?.followDefaultOrder && room.pendingSequence.activeParticipantId === null) {
      this.advance(cwd, room);
    }
  }

  /** The person lets another waiting agent go next. `expected` is what the person saw when they chose. */
  async letNextBe(
    cwd: string,
    room: ConversationRoom,
    participantId: string,
    expected: { sequenceId: string; activeParticipantId: string | null; activeTurnId: string | null },
  ): Promise<void> {
    const sequence = room.pendingSequence;
    if (!sequence) throw new ConversationError('No turn-based sequence is active.', 409);
    if (sequence.sequenceId !== expected.sequenceId) {
      throw new ConversationError('The active turn sequence already changed.', 409);
    }
    if (sequence.activeParticipantId !== expected.activeParticipantId) {
      throw new ConversationError('The active speaker already changed.', 409);
    }
    if (sequence.activeTurnId !== expected.activeTurnId) {
      throw new ConversationError('The active turn already changed.', 409);
    }
    const waitingIndex = sequence.remainingParticipantIds.indexOf(participantId);
    const target = room.participants.get(participantId);
    if (waitingIndex < 0 || !target || target.removing || target.status === 'ended') {
      throw new ConversationError('That agent is not waiting in the current turn sequence.', 409);
    }
    sequence.remainingParticipantIds.splice(waitingIndex, 1);
    sequence.remainingParticipantIds.unshift(participantId);
    this.chat.changed(cwd, room);

    if (sequence.activeParticipantId !== null && sequence.activeParticipantId !== participantId) {
      const active = room.participants.get(sequence.activeParticipantId);
      if (
        active
        && active.status === 'working'
        && active.turnId
        && (sequence.activeTurnId === null || active.turnId === sequence.activeTurnId)
      ) {
        await this.chat.stopTurn(cwd, room.id, active.turnId, active.id, true);
      }
    } else if (sequence.activeParticipantId === null) {
      this.advance(cwd, room);
    }
  }

  finishStep(
    cwd: string,
    room: ConversationRoom,
    sequenceId: string,
    participantId: string,
    turnId?: string,
  ): void {
    const sequence = room.pendingSequence;
    if (!sequence || sequence.sequenceId !== sequenceId) return;
    if (sequence.activeParticipantId !== participantId) return;
    if (sequence.activeTurnId !== null && sequence.activeTurnId !== turnId) return;
    sequence.activeParticipantId = null;
    sequence.activeTurnId = null;
    this.advance(cwd, room);
  }

  /** Lets the next agent of the turn order answer, once it is free. */
  advance(cwd: string, room: ConversationRoom): void {
    const sequence = room.pendingSequence;
    if (!sequence || sequence.activeParticipantId !== null || !this.chat.isOpen(cwd, room) || this.chat.isEnding(cwd)) return;
    while (sequence.remainingParticipantIds.length) {
      const nextId = sequence.remainingParticipantIds[0]!;
      const nextParticipant = room.participants.get(nextId);
      if (!nextParticipant || nextParticipant.removing || nextParticipant.status === 'ended') {
        sequence.remainingParticipantIds.shift();
        continue;
      }
      if (nextParticipant.status !== 'ready' || !nextParticipant.adapter) {
        // Temporarily busy (e.g. changing mode/model or starting): publish cleared speaker and keep reserved until ready.
        this.chat.changed(cwd, room);
        return;
      }
      sequence.remainingParticipantIds.shift();
      sequence.activeParticipantId = nextParticipant.id;
      sequence.activeTurnId = null;
      const keepSequence = sequence.remainingParticipantIds.length > 0;
      if (!keepSequence) room.pendingSequence = null;
      this.start(
        cwd,
        room,
        nextParticipant,
        sequence.text,
        sequence.userEntryId,
        keepSequence ? sequence.sequenceId : undefined,
        sequence.exchangeId,
        sequence.files,
      );
      this.chat.changed(cwd, room);
      return;
    }
    room.pendingSequence = null;
    this.chat.changed(cwd, room);
  }
}
