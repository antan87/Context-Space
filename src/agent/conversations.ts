import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { prepareConversationAdapter } from './AcpCliAdapter.js';
import type { AcpCliAdapter } from './AcpCliAdapter.js';
import { summarizeConversation } from './conversation-summary.js';
import type { ConversationSummary } from './conversation-summary.js';
import { readWorkspaceSkillDescriptions } from './conversation-commands.js';
import { askingModeId } from './conversation-room-relay.js';
import { accessRank, agentAccess, waitingPrompts } from './conversation-types.js';
import type {
  AgentMessageDispatchResult, ConversationLimits, ConversationModel, ConversationSnapshot, RoomAgentRole, RoomAgentTalkMode,
  RoomAgentsListing, RoomTurnMode,
} from './conversation-types.js';
import type { ConversationAgent } from './acp/catalogue.js';
import { MCP_ROOM_TOKEN_FILE_ENV, MCP_ROOM_URL_ENV } from '../utils/constants.js';
import {
  ConversationError, appendEntry, applyInitialConfig, clearLimitResume, createParticipant, dropLimitResume,
  finishEntries, finishSubagents, isAnswering, isRoomBusy, resumedMode, seedDeliveredIds, stopPermissions,
  syncSnapshot,
} from './conversation-room.js';
import type {
  ConversationResume, ConversationRoom, JoinParticipantOptions, ParticipantSession, SendMessageOptions,
} from './conversation-room.js';
import { ConversationRecords } from './conversation-record.js';
import { ConversationTurns } from './conversation-turns.js';
import type { OpenQuestion } from './conversation-turns.js';
import { answerPermission, answerQuestion, answerSignIn } from './conversation-answers.js';
import type { ChatHost } from './chat-host.js';
import { listenToAgent, noticeAbout } from './agent-events.js';
import { AgentMessages, cancelMessagesOf, listRoomAgents } from './agent-messages.js';
import { ConversationQueue, MAX_QUEUED } from './conversation-queue.js';
import { LimitResumes } from './conversation-limits.js';
import { AgentSettings } from './agent-settings.js';
import { RoomTokens } from './room-tokens.js';

export { ConversationError } from './conversation-room.js';
export { withoutNotes } from './agent-events.js';
export { openQuestionsNote } from './conversation-turns.js';
export { ModelChangeError } from './agent-settings.js';
export type { ConversationResume, JoinParticipantOptions, SendMessageOptions } from './conversation-room.js';
export type { OpenQuestion } from './conversation-turns.js';

const CANCEL_TIMEOUT = 5_000;
/**
 * How long new words of an answer may wait to be saved. Closing the desktop app ends its server at once, so an answer
 * that is only saved at its end would be lost with the question.
 */
const SAVE_ANSWER_EVERY_MS = 5_000;

export class Conversations {
  private readonly rooms = new Map<string, ConversationRoom>();
  private readonly records: ConversationRecords;
  private readonly tokens: RoomTokens;
  private readonly queue: ConversationQueue;
  private readonly agentMessages: AgentMessages;
  private readonly limits: LimitResumes;
  private readonly settings: AgentSettings;
  private readonly turns: ConversationTurns;
  private readonly listeners = new Map<string, Set<() => void>>();
  /** The last summary read from a saved chat, with the size and time of the files it came from. */
  private readonly savedSummaries = new Map<string, { files: string; summary: ConversationSummary | null }>();
  private readonly closing = new Map<Promise<void>, string>();
  private readonly ending = new Set<string>();
  private roomBrokerUrl: string | null = null;
  private disposed = false;

  getKnownAgentConfig(agent: ConversationAgent): { model?: ConversationModel; effort?: ConversationModel } | undefined {
    return this.settings.known(agent);
  }

  setRoomBrokerUrl(url: string | null): void {
    this.roomBrokerUrl = url ? url.replace(/\/+$/, '') : null;
  }

  private issueParticipantToken(cwd: string, room: ConversationRoom, participant: ParticipantSession): string {
    return this.tokens.issue(cwd, room, participant);
  }

  listRoomAgentsForToken(token: string): RoomAgentsListing {
    const { room, participant } = this.tokens.authenticate(token);
    return listRoomAgents(room, participant);
  }

  dispatchAgentMessageForToken(
    token: string,
    input: { to: string; message: string; messageId: string },
  ): AgentMessageDispatchResult {
    const { cwd, room, participant } = this.tokens.authenticate(token);
    return this.agentMessages.dispatch(cwd, room, participant, input);
  }

  answerAgentHop(cwd: string, roomId: string, hopId: string, decision: 'allow' | 'deny'): void {
    this.agentMessages.answer(cwd, this.requireRoom(cwd, roomId), hopId, decision);
  }

  continueAgentTalk(cwd: string, roomId: string, extraHops?: number): void {
    this.agentMessages.continue(cwd, this.requireRoom(cwd, roomId), extraHops);
  }

  constructor(
    private readonly makeAdapter: (agent: ConversationAgent) => AcpCliAdapter | Promise<AcpCliAdapter> = prepareConversationAdapter,
    private readonly cancelTimeout = CANCEL_TIMEOUT,
    recordsDir?: () => string,
    openQuestions?: (cwd: string) => Promise<readonly OpenQuestion[]>,
    /** The person's "Always continue" setting, read when a limit stops an agent. */
    alwaysContinue?: () => Promise<boolean>,
  ) {
    this.records = new ConversationRecords(recordsDir);
    this.tokens = new RoomTokens((cwd) => this.ending.has(cwd) ? undefined : this.rooms.get(cwd), recordsDir);
    const chat: ChatHost = {
      isOpen: (cwd, room) => this.rooms.get(cwd) === room,
      isEnding: (cwd) => this.ending.has(cwd),
      isDisposed: () => this.disposed,
      save: (cwd, room) => this.writeRoomRecord(cwd, room),
      trySave: (cwd, room) => this.tryWriteRoomRecord(cwd, room),
      changed: (cwd) => this.publish(cwd),
      goOn: (cwd, room) => this.goOn(cwd, room),
      send: (cwd, room, text, options) => this.send(cwd, room.id, text, options),
      startTurn: (...turn) => this.turns.start(...turn),
      stopTurn: (...turn) => this.stopTurn(...turn),
    };
    this.queue = new ConversationQueue(chat);
    this.agentMessages = new AgentMessages(chat);
    this.limits = new LimitResumes(chat, this.queue, alwaysContinue);
    this.settings = new AgentSettings(chat);
    this.turns = new ConversationTurns(chat, {
      settings: this.settings, agentMessages: this.agentMessages, queue: this.queue, limits: this.limits,
    }, openQuestions);
  }

  /** Every limit report the open chats hold, for the usage shown without a chat. */
  reportedLimits(): { agent: string; limits: ConversationLimits }[] {
    return [...this.rooms.values()].flatMap((room) => [...room.participants.values()]
      .flatMap(({ agent, limits }) => (limits ? [{ agent, limits }] : [])));
  }

  /** Only live rooms can have actionable prompts. Never hydrate history for a menu poll. */
  waitingRooms() {
    const waiting = new Map<string, ReturnType<typeof waitingPrompts>>();
    for (const [cwd, room] of this.rooms) {
      const prompts = waitingPrompts(room.snapshot);
      if (prompts.length) waiting.set(cwd, prompts);
    }
    return waiting;
  }

  get(cwd: string): ConversationSnapshot | null {
    const live = this.rooms.get(cwd);
    if (live) return live.snapshot;
    return this.records.getRoomSnapshotFromRecord(cwd);
  }

  /**
   * What a list says about the workspace's chat. A chat that is not live is read from its record once, and again only
   * when the record's files change: a list asks for every workspace in it, every few seconds.
   */
  summary(cwd: string): ConversationSummary | null {
    const live = this.rooms.get(cwd);
    if (live) return summarizeConversation(live.snapshot);
    const files = [this.records.roomRecordPath(cwd), this.records.recordPath(cwd)].map((file) => {
      const stat = file && statSync(file, { throwIfNoEntry: false });
      return stat ? `${stat.size}:${stat.mtimeMs}` : '-';
    }).join('|');
    const known = this.savedSummaries.get(cwd);
    if (known?.files === files) return known.summary;
    const saved = this.records.getRoomSnapshotFromRecord(cwd);
    const summary = saved && summarizeConversation(saved);
    this.savedSummaries.set(cwd, { files, summary });
    return summary;
  }

  subscribe(cwd: string, listener: () => void): () => void {
    const listeners = this.listeners.get(cwd) ?? new Set();
    this.listeners.set(cwd, listeners);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) this.listeners.delete(cwd);
    };
  }

  private publish(cwd: string): void {
    const room = this.rooms.get(cwd);
    if (room) {
      syncSnapshot(room);
      if (isAnswering(room)) this.saveSoon(cwd, room);
    }
    for (const listener of this.listeners.get(cwd) ?? []) listener();
  }

  private assertCodexSessionNotOpen(agent: ConversationAgent, sessionId?: string): void {
    if (agent !== 'codex' || !sessionId) return;
    for (const room of this.rooms.values()) {
      for (const participant of room.participants.values()) {
        if (participant.status !== 'ended' && participant.agent === 'codex' && participant.sessionId === sessionId) {
          throw new ConversationError('This Codex session is already open in the chat.', 409);
        }
      }
    }
  }

  private saveSoon(cwd: string, room: ConversationRoom): void {
    room.saveTimer ??= setTimeout(() => {
      room.saveTimer = undefined;
      if (this.rooms.get(cwd) !== room || !isAnswering(room)) return;
      try {
        this.writeRoomRecord(cwd, room);
      } catch {
        // The end of the answer saves again, and tells the person when that fails too.
      }
    }, SAVE_ANSWER_EVERY_MS).unref();
  }

  start(cwd: string, agent: ConversationAgent, previous: string | null, resume?: ConversationResume): string {
    if (this.disposed) throw new ConversationError('The app is shutting down.', 409);
    if (this.ending.has(cwd)) throw new ConversationError('The workspace is closing.', 409);
    const oldRoom = this.rooms.get(cwd);
    const current = this.get(cwd);
    if ((current?.id ?? null) !== previous || (current && !['ready', 'ended'].includes(current.status))) {
      throw new ConversationError('The conversation changed. Wait for it to be ready and try again.', 409);
    }
    if (current?.room && current.room.participants.some((participant) => !['ready', 'ended'].includes(participant.status))) {
      throw new ConversationError('The conversation changed. Wait for it to be ready and try again.', 409);
    }
    // Waiting messages stay until sent, kept or removed, also after the agent disconnected.
    if (current?.queue?.length) {
      throw new ConversationError('Send or remove the waiting messages before starting another conversation.', 409);
    }
    this.assertCodexSessionNotOpen(agent, resume?.sessionId);

    const room: ConversationRoom = {
      id: randomUUID(),
      lastAgent: agent,
      snapshot: null as unknown as ConversationSnapshot & { agent: ConversationAgent },
      entries: [],
      entryMeta: [],
      participants: new Map(),
      leftParticipants: [],
      focusedParticipantId: null,
      agentTalkMode: 'auto',
      turnMode: 'turns',
      turnOrder: [],
      activeExchange: null,
      pendingHops: [],
      processedA2aMessages: new Map(),
      pendingA2aQueue: [],
      queue: [],
      queuePaused: false,
      queueHold: null,
      queueTargets: new Map(),
      settledQueueIds: new Set(),
      queueAfterStopTurnIds: new Set(),
      pendingSequence: null,
      sharedFileNotices: new Set(),
      primaryParticipantId: null,
    };
    const participant = createParticipant(room, agent, { role: 'ordinary', contextScope: 'all', resume });
    room.participants.set(participant.id, participant);
    room.turnOrder.push(participant.id);
    room.primaryParticipantId = participant.id;
    room.focusedParticipantId = participant.id;
    syncSnapshot(room);
    const legacyPath = this.records.recordPath(cwd);
    let prevLegacy: Buffer | null = null;
    if (legacyPath) {
      try {
        prevLegacy = readFileSync(legacyPath);
      } catch {
        prevLegacy = null;
      }
    }
    this.records.writeRecord(cwd, room.id, agent, resume?.sessionId);
    try {
      this.writeRoomRecord(cwd, room);
    } catch (error) {
      if (legacyPath) {
        try {
          if (prevLegacy !== null) {
            const tempRestore = `${legacyPath}.restore.${randomUUID()}`;
            writeFileSync(tempRestore, prevLegacy, { mode: 0o600 });
            renameSync(tempRestore, legacyPath);
          } else {
            unlinkSync(legacyPath);
          }
        } catch {
          // Best-effort rollback of the legacy pointer when room creation failed.
        }
      }
      throw error;
    }
    this.rooms.set(cwd, room);
    this.publish(cwd);
    void this.connectParticipant(cwd, room, participant, 'workspace-write', oldRoom, resume);
    return room.id;
  }

  joinParticipant(cwd: string, roomId: string, options: JoinParticipantOptions): string {
    if (this.disposed) throw new ConversationError('The app is shutting down.', 409);
    if (this.ending.has(cwd)) throw new ConversationError('The workspace is closing.', 409);
    let room = this.rooms.get(cwd);
    if (!room) {
      const hydrated = this.records.hydrateRoomFromRecord(cwd, roomId);
      if (hydrated) {
        this.rooms.set(cwd, hydrated);
        room = hydrated;
      }
    }
    if (!room || room.id !== roomId) {
      throw new ConversationError('This conversation is no longer running.', 409);
    }

    const activeCount = [...room.participants.values()]
      .filter((participant) => !participant.removing && participant.status !== 'ended').length;

    if (options.reconnectParticipantId) {
      const existing = room.participants.get(options.reconnectParticipantId);
      if (!existing || existing.removing) {
        throw new ConversationError('This agent is no longer in the chat.', 409);
      }
      if (existing.status !== 'ended') {
        throw new ConversationError('This agent is already running in the chat.', 409);
      }
      if (existing.agent !== options.agent) {
        throw new ConversationError('Reconnect agent does not match the saved participant.', 400);
      }
      this.assertCodexSessionNotOpen(options.agent, options.resume?.sessionId ?? existing.sessionId);
      const prevSnapshot = {
        status: existing.status,
        sessionGeneration: existing.sessionGeneration,
        canReceive: existing.canReceive,
        adapter: existing.adapter,
        close: existing.close,
        turn: existing.turn,
        turnId: existing.turnId,
        resume: existing.resume,
        sessionId: existing.sessionId,
        deliveredIds: new Set(existing.deliveredIds),
        lastRosterDigest: existing.lastRosterDigest,
        selfHistoryRelayBeforeIndex: existing.selfHistoryRelayBeforeIndex,
        requestedModel: existing.requestedModel,
        requestedEffort: existing.requestedEffort,
        pendingFirstMessage: existing.pendingFirstMessage,
        nextMode: existing.nextMode,
        focusedParticipantId: room.focusedParticipantId,
        queuePaused: room.queuePaused,
      };
      // It comes back with the mode the person chose last, also one that still waited for its next answer. It stays in
      // nextMode until the agent is in it, so a start that fails does not lose it.
      // Without a recorded one, an agent alone in the chat may edit like a new one.
      const savedMode = existing.nextMode ?? existing.mode?.current;
      const canEdit = options.canEdit
        ?? (savedMode ? agentAccess({ current: savedMode }) === 'edits' : room.participants.size === 1);
      existing.nextMode = options.canEdit === undefined ? savedMode : resumedMode(options);
      existing.status = 'starting';
      existing.sessionGeneration += 1;
      existing.canReceive = false;
      existing.adapter = undefined;
      existing.close = undefined;
      existing.turn = undefined;
      existing.turnId = undefined;
      if (options.resume) {
        existing.resume = { sessionId: options.resume.sessionId };
        existing.sessionId = options.resume.sessionId;
        existing.selfHistoryRelayBeforeIndex = undefined;
      } else {
        // Without a resumed harness session the adapter starts empty, so reset delivery state to its contextScope
        // and include its own earlier replies (up to the reconnect boundary) when relaying history.
        existing.deliveredIds = seedDeliveredIds(room, existing.contextScope);
        existing.lastRosterDigest = null;
        existing.selfHistoryRelayBeforeIndex = room.entries.length > 0 ? room.entries.length : undefined;
      }
      if (room.queue.length > 0 && (!options.resume || options.resume.sessionId !== prevSnapshot.sessionId)) {
        room.queuePaused = true;
      }
      if (options.model) existing.requestedModel = options.model;
      if (options.effort) existing.requestedEffort = options.effort;
      if (options.firstMessage?.trim()) existing.pendingFirstMessage = options.firstMessage.trim();
      room.focusedParticipantId = existing.id;
      try {
        this.writeRoomRecord(cwd, room);
      } catch (error) {
        existing.status = prevSnapshot.status;
        existing.sessionGeneration = prevSnapshot.sessionGeneration;
        existing.canReceive = prevSnapshot.canReceive;
        existing.adapter = prevSnapshot.adapter;
        existing.close = prevSnapshot.close;
        existing.turn = prevSnapshot.turn;
        existing.turnId = prevSnapshot.turnId;
        existing.resume = prevSnapshot.resume;
        existing.sessionId = prevSnapshot.sessionId;
        existing.deliveredIds = prevSnapshot.deliveredIds;
        existing.lastRosterDigest = prevSnapshot.lastRosterDigest;
        existing.selfHistoryRelayBeforeIndex = prevSnapshot.selfHistoryRelayBeforeIndex;
        existing.requestedModel = prevSnapshot.requestedModel;
        existing.requestedEffort = prevSnapshot.requestedEffort;
        existing.pendingFirstMessage = prevSnapshot.pendingFirstMessage;
        existing.nextMode = prevSnapshot.nextMode;
        room.focusedParticipantId = prevSnapshot.focusedParticipantId;
        room.queuePaused = prevSnapshot.queuePaused;
        throw error;
      }
      this.publish(cwd);
      void this.connectParticipant(
        cwd,
        room,
        existing,
        canEdit ? 'workspace-write' : 'review',
        undefined,
        options.resume,
        room.entries.length > 0,
      );
      return existing.id;
    }

    this.assertCodexSessionNotOpen(options.agent, options.resume?.sessionId);
    const participant = createParticipant(room, options.agent, options);
    participant.nextMode = resumedMode(options);
    const prevTurnOrder = [...room.turnOrder];
    const prevFocused = room.focusedParticipantId;
    room.participants.set(participant.id, participant);
    if (!room.turnOrder.includes(participant.id)) room.turnOrder.push(participant.id);
    room.focusedParticipantId = participant.id;
    try {
      this.writeRoomRecord(cwd, room);
    } catch (error) {
      room.participants.delete(participant.id);
      room.turnOrder = prevTurnOrder;
      room.focusedParticipantId = prevFocused;
      throw error;
    }
    this.publish(cwd);
    void this.connectParticipant(
      cwd,
      room,
      participant,
      (options.canEdit ?? activeCount === 0) ? 'workspace-write' : 'review',
      undefined,
      options.resume,
      room.entries.length > 0,
    );
    return participant.id;
  }

  async removeParticipant(cwd: string, roomId: string, participantId: string): Promise<void> {
    const room = this.requireRoom(cwd, roomId);
    const participant = room.participants.get(participantId);
    if (!participant || participant.removing) throw new ConversationError('This agent is no longer in the chat.', 409);
    participant.removing = true;

    if (participant.status === 'working' && participant.turnId) {
      await this.stopTurn(cwd, roomId, participant.turnId, participant.id);
    }
    await this.closeParticipant(cwd, participant);

    this.markParticipantEnded(room, participant);
    room.participants.delete(participantId);
    // Agents of one kind share an account: its newest report stays with one that remains, so an older one does not come back.
    const newest = participant.limits?.reportedAt;
    const sameKind = [...room.participants.values()].filter((each) => each.agent === participant.agent);
    if (newest !== undefined && sameKind.length && sameKind.every((each) => (each.limits?.reportedAt ?? 0) < newest)) {
      sameKind[0]!.limits = participant.limits;
    }
    room.turnOrder = room.turnOrder.filter((id) => id !== participantId);
    room.leftParticipants.push({
      id: participant.id,
      alias: participant.alias,
      agent: participant.agent,
      agentName: participant.agentName,
      role: participant.role,
      leftAt: Date.now(),
    });

    if (room.pendingSequence) {
      room.pendingSequence.remainingParticipantIds = room.pendingSequence.remainingParticipantIds.filter((id) => id !== participantId);
      if (!room.pendingSequence.remainingParticipantIds.length) room.pendingSequence = null;
    }

    cancelMessagesOf(room, participantId);
    this.tokens.revoke(participant);

    if (room.focusedParticipantId === participantId) {
      room.focusedParticipantId = room.participants.keys().next().value ?? null;
    }

    this.writeRoomRecord(cwd, room);
    this.publish(cwd);
    this.queue.advance(cwd, room);
  }

  focusParticipant(cwd: string, roomId: string, participantId: string): void {
    const room = this.requireRoom(cwd, roomId);
    if (!room.participants.has(participantId)) {
      throw new ConversationError('This agent is not in the chat.', 409);
    }
    room.focusedParticipantId = participantId;
    this.writeRoomRecord(cwd, room);
    this.publish(cwd);
  }

  setParticipantRole(cwd: string, roomId: string, participantId: string, role: RoomAgentRole): void {
    const room = this.requireRoom(cwd, roomId);
    const participant = room.participants.get(participantId);
    if (!participant) throw new ConversationError('This agent is not in the chat.', 409);
    participant.role = role;
    this.writeRoomRecord(cwd, room);
    this.publish(cwd);
  }

  setRoomSettings(
    cwd: string,
    roomId: string,
    settings: { agentTalkMode?: RoomAgentTalkMode; turnMode?: RoomTurnMode },
  ): void {
    this.agentMessages.changeSettings(cwd, this.requireRoom(cwd, roomId), settings);
  }

  setTurnOrder(cwd: string, roomId: string, participantIds: string[]): void {
    this.turns.setOrder(cwd, this.requireRoom(cwd, roomId), participantIds);
  }

  async switchSequenceTurn(
    cwd: string,
    roomId: string,
    participantId: string,
    expected: { sequenceId: string; activeParticipantId: string | null; activeTurnId: string | null },
  ): Promise<void> {
    await this.turns.letNextBe(cwd, this.requireRoom(cwd, roomId), participantId, expected);
  }

  private writeRoomRecord(cwd: string, room: ConversationRoom): void {
    this.records.writeRoomRecord(cwd, room);
  }

  private tryWriteRoomRecord(cwd: string, room: ConversationRoom): void {
    try {
      this.writeRoomRecord(cwd, room);
    } catch (error) {
      appendEntry(
        room,
        { kind: 'notice', text: `Couldn't save conversation state: ${error instanceof Error ? error.message : String(error)}` },
        { authorLabel: 'ContextSpace' },
      );
    }
  }

  private async connectParticipant(
    cwd: string,
    room: ConversationRoom,
    participant: ParticipantSession,
    executionProfile: 'workspace-write' | 'review',
    oldRoom?: ConversationRoom,
    resume?: ConversationResume,
    ignoreReplayedHistory = false,
  ): Promise<void> {
    const isStarting = () => !this.disposed
      && participant.status === 'starting'
      && this.rooms.get(cwd) === room
      && room.participants.get(participant.id) === participant;
    const notify = () => this.publish(cwd);
    const notice = (text: string) => noticeAbout({ room, participant, changed: notify }, text);

    try {
      if (oldRoom) await this.closeRoom(cwd, oldRoom);
      const skills = await readWorkspaceSkillDescriptions(cwd, participant.agent);
      if (!isStarting()) return;
      const adapter = await this.makeAdapter(participant.agent);
      if (!isStarting()) return;
      participant.adapter = adapter;
      participant.canReceive = true;

      adapter.on('connection_error', () => {
        if (participant.adapter !== adapter || this.rooms.get(cwd) !== room) return;
        const disconnectedTurnId = participant.turnId;
        if (disconnectedTurnId) room.queueAfterStopTurnIds.delete(disconnectedTurnId);
        const activeSeqId = room.pendingSequence?.activeParticipantId === participant.id
          ? room.pendingSequence.sequenceId
          : undefined;
        this.markParticipantEnded(room, participant);
        try {
          this.writeRoomRecord(cwd, room);
        } catch (error) {
          appendEntry(
            room,
            { kind: 'notice', text: `Couldn't save conversation state: ${error instanceof Error ? error.message : String(error)}` },
            { authorLabel: 'ContextSpace' },
          );
        }
        notify();
        if (activeSeqId) this.turns.finishStep(cwd, room, activeSeqId, participant.id, disconnectedTurnId);
        this.queue.advance(cwd, room);
      });
      listenToAgent({
        cwd, room, participant, adapter, skills, ignoreReplayedHistory, changed: notify,
        learnedConfig: () => this.settings.learn(participant.agent, participant.model, participant.effort),
      });
      adapter.on('session', (sessionId: string) => {
        if (!participant.canReceive || this.rooms.get(cwd) !== room || room.participants.get(participant.id) !== participant) return;
        participant.sessionId = sessionId;
        if (room.primaryParticipantId === participant.id && room.participants.size === 1) {
          this.records.writeRecord(cwd, room.id, participant.agent, sessionId);
        }
        this.writeRoomRecord(cwd, room);
      });

      const roomExtraEnv = this.roomBrokerUrl
        ? {
          [MCP_ROOM_URL_ENV]: this.roomBrokerUrl,
          [MCP_ROOM_TOKEN_FILE_ENV]: this.issueParticipantToken(cwd, room, participant),
        }
        : undefined;
      if (roomExtraEnv) {
        await adapter.start(
          resume?.cwd ?? cwd,
          resume ? { id: resume.sessionId, resume: true, required: true } : undefined,
          executionProfile,
          cwd,
          roomExtraEnv,
        );
      } else {
        await adapter.start(
          resume?.cwd ?? cwd,
          resume ? { id: resume.sessionId, resume: true, required: true } : undefined,
          executionProfile,
          cwd,
        );
      }
      if (!isStarting()) return;

      const chosen = participant.nextMode;
      const offered = participant.mode?.options ?? [];
      let wanted = offered.some((option) => option.value === chosen) ? chosen : undefined;
      if (!wanted && executionProfile === 'review' && agentAccess(participant.mode) === 'edits') wanted = askingModeId(participant.agent, offered);
      if (wanted && participant.mode?.current !== wanted) {
        await adapter.setMode(wanted).catch(() => undefined);
        if (!isStarting()) return;
      }
      const highest = chosen ? accessRank({ current: chosen }) : executionProfile === 'review' ? accessRank(null) : Infinity;
      const modeNow = participant.modeName ?? participant.mode?.current ?? 'unknown';
      const chosenLabel = participant.mode?.options.find((option) => option.value === chosen)?.label ?? chosen;
      // It never goes on with more than the person chose. A stricter mode is only reported.
      if (accessRank(participant.mode) > highest) {
        const generation = participant.sessionGeneration;
        await this.closeParticipant(cwd, participant);
        // Reconnected while this one was closing: the new start decides from here.
        if (participant.sessionGeneration !== generation) return;
        this.markParticipantEnded(room, participant);
        notice(`${participant.alias} could not be set to ${chosen ? `the mode ${chosenLabel}` : 'ask before it edits'}, so it was stopped. It was in the mode ${modeNow}.`);
        this.writeRoomRecord(cwd, room);
        return;
      }
      if (chosen && participant.mode?.current !== chosen) {
        notice(`${participant.alias} could not be set to the mode ${chosenLabel}. It is in the mode ${modeNow}.`);
      }
      participant.nextMode = undefined;

      await applyInitialConfig(room, participant, notice);
      if (!isStarting()) return;

      participant.status = 'ready';
      this.tryWriteRoomRecord(cwd, room);
      notify();
      this.dispatchPendingFirstMessage(cwd, room, participant);
      this.goOn(cwd, room);
    } catch (error) {
      if (!isStarting()) return;
      this.markParticipantEnded(room, participant);
      notice(error instanceof Error ? error.message : String(error));
      this.writeRoomRecord(cwd, room);
    }
  }

  private dispatchPendingFirstMessage(cwd: string, room: ConversationRoom, participant: ParticipantSession): void {
    const text = participant.pendingFirstMessage;
    if (!text) return;
    participant.pendingFirstMessage = undefined;
    if (this.ending.has(cwd) || this.rooms.get(cwd) !== room || participant.status !== 'ready') return;
    if (isRoomBusy(room)) {
      if (room.queue.length < MAX_QUEUED) {
        room.queue.push({ id: randomUUID(), text, targetParticipantIds: [participant.id], turnMode: 'turns' });
        try {
          this.writeRoomRecord(cwd, room);
        } catch (error) {
          appendEntry(
            room,
            { kind: 'notice', text: `Couldn't save conversation state: ${error instanceof Error ? error.message : String(error)}` },
            { authorLabel: 'ContextSpace' },
          );
        }
        this.publish(cwd);
      } else {
        appendEntry(room, { kind: 'notice', text: `Queue is full; ${participant.alias}'s opening message could not be queued.` }, { authorLabel: participant.alias, participantId: participant.id });
        this.publish(cwd);
      }
      return;
    }
    this.send(cwd, room.id, text, { targetParticipantIds: [participant.id], turnMode: 'turns' });
  }

  private openRoom(cwd: string, id: string): ConversationRoom | undefined {
    const room = this.rooms.get(cwd);
    return this.ending.has(cwd) || room?.id !== id ? undefined : room;
  }

  private requireRoom(cwd: string, id: string): ConversationRoom {
    const room = this.openRoom(cwd, id);
    if (!room) {
      throw new ConversationError('This conversation is no longer running.', 409);
    }
    return room;
  }

  send(cwd: string, id: string, text: string, options?: SendMessageOptions): void {
    this.turns.send(cwd, this.requireRoom(cwd, id), text, options);
  }

  /** An agent is free again. What waits goes on in this order: the turn order, then messages between agents, then the queue. */
  private goOn(cwd: string, room: ConversationRoom): void {
    this.turns.advance(cwd, room);
    this.agentMessages.deliver(cwd, room);
    this.queue.advance(cwd, room);
  }

  private queueOf(cwd: string, id: string, live = true): ConversationRoom {
    let room = this.rooms.get(cwd);
    if (!room && !live) {
      const hydrated = this.records.hydrateRoomFromRecord(cwd, id);
      if (hydrated) {
        this.rooms.set(cwd, hydrated);
        room = hydrated;
      }
    }
    if (!room || room.id !== id || (live && (this.ending.has(cwd) || (!room.participants.size && room.snapshot.status === 'ended')))) {
      throw new ConversationError('This conversation is no longer running.', 409);
    }
    if (live && room.participants.size > 0 && [...room.participants.values()].every((participant) => participant.status === 'ended')) {
      throw new ConversationError('This conversation is no longer running.', 409);
    }
    return room;
  }

  enqueue(cwd: string, id: string, queuedId: string, text: string, options?: SendMessageOptions): void {
    this.queue.add(cwd, this.queueOf(cwd, id), queuedId, text, options);
  }

  editQueued(cwd: string, id: string, queuedId: string, text: string): void {
    this.queue.edit(cwd, this.queueOf(cwd, id), queuedId, text);
  }

  removeQueued(cwd: string, id: string, queuedId: string): void {
    this.queue.remove(cwd, this.queueOf(cwd, id, false), queuedId);
  }

  holdQueue(cwd: string, id: string, queuedId: string | null): void {
    this.queue.hold(cwd, this.queueOf(cwd, id), queuedId);
  }

  resumeQueue(cwd: string, id: string): void {
    this.queue.resume(cwd, this.queueOf(cwd, id));
  }

  planLimitResume(cwd: string, id: string, participantId: string, action: 'continue' | 'notify'): void {
    this.limits.plan(cwd, this.requireRoom(cwd, id), participantId, action);
  }

  cancelLimitResume(cwd: string, id: string): void {
    clearLimitResume(this.requireRoom(cwd, id));
    this.publish(cwd);
  }

  async continueAfterLimit(cwd: string, id: string): Promise<void> {
    await this.limits.continueNow(cwd, this.requireRoom(cwd, id));
  }

  async sendQueuedNow(cwd: string, id: string, queuedId: string): Promise<void> {
    await this.queue.sendNow(cwd, this.queueOf(cwd, id), queuedId);
  }

  answerPermission(cwd: string, id: string, requestId: string, decision: 'allow' | 'deny', letEdit = false): void {
    answerPermission(cwd, this.openRoom(cwd, id), requestId, decision, letEdit, this.settings);
    this.publish(cwd);
  }

  answerQuestion(
    cwd: string,
    id: string,
    requestId: string,
    decision: 'accept' | 'decline',
    content?: unknown,
  ): void {
    answerQuestion(this.openRoom(cwd, id), requestId, decision, content);
    this.publish(cwd);
  }

  answerSignIn(cwd: string, id: string, requestId: string, decision: 'accept' | 'decline'): void {
    answerSignIn(this.openRoom(cwd, id), requestId, decision);
    this.publish(cwd);
  }

  async changeModel(cwd: string, id: string, value: string, participantId?: string): Promise<void> {
    await this.settings.changeModel(cwd, this.requireRoom(cwd, id), value, participantId);
  }

  async changeEffort(cwd: string, id: string, value: string, participantId?: string): Promise<void> {
    await this.settings.changeEffort(cwd, this.requireRoom(cwd, id), value, participantId);
  }

  async changeMode(cwd: string, id: string, value: string, participantId?: string): Promise<void> {
    await this.settings.changeMode(cwd, this.requireRoom(cwd, id), value, participantId);
  }

  async stopTurn(cwd: string, id: string, turnId: string, participantId?: string, preserveSequence = false): Promise<void> {
    const room = this.rooms.get(cwd);
    if (!room || room.id !== id) return;
    const participant = participantId
      ? room.participants.get(participantId)
      : [...room.participants.values()].find((candidate) => candidate.turnId === turnId);
    const sequenceMatchesStop = Boolean(
      participant
      && room.pendingSequence
      && room.pendingSequence.activeParticipantId === participant.id
      && (
        (room.pendingSequence.activeTurnId !== null && room.pendingSequence.activeTurnId === turnId)
        || (room.pendingSequence.activeTurnId === null && participant.turnId === turnId)
      ),
    );
    if (!preserveSequence && sequenceMatchesStop) {
      room.pendingSequence = null;
      if (!room.queueAfterStopTurnIds.has(turnId) && room.queue.length) room.queuePaused = true;
      this.tryWriteRoomRecord(cwd, room);
      this.publish(cwd);
    }
    if (!participant || participant.status !== 'working' || participant.turnId !== turnId) return;
    const adapter = participant.adapter!;
    const stopGeneration = participant.sessionGeneration;
    const isSameSession = () => participant.adapter === adapter && participant.sessionGeneration === stopGeneration;
    const preservedSeqId = preserveSequence
      && room.pendingSequence?.activeParticipantId === participant.id
      && (room.pendingSequence.activeTurnId === null || room.pendingSequence.activeTurnId === turnId)
      ? room.pendingSequence.sequenceId
      : undefined;
    participant.status = 'stopping';
    const pauseBeforeCancel = !preserveSequence && !room.queueAfterStopTurnIds.has(turnId) && room.queue.length > 0 && !room.queuePaused;
    if (pauseBeforeCancel) room.queuePaused = true;
    room.pendingA2aQueue = room.pendingA2aQueue.filter((delivery) => delivery.toParticipantId !== participant.id);
    stopPermissions(room, participant.id);
    if (pauseBeforeCancel) this.tryWriteRoomRecord(cwd, room);
    this.publish(cwd);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.all([adapter.cancelTurn(), participant.turn]),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('The agent did not finish stopping.')), this.cancelTimeout);
        }),
      ]);
      if (this.rooms.get(cwd) === room && isSameSession() && participant.status === 'stopping') {
        participant.status = 'ready';
      }
    } catch {
      if (this.rooms.get(cwd) === room && isSameSession()) {
        try {
          await this.closeParticipant(cwd, participant, adapter);
          if (this.rooms.get(cwd) === room) {
            appendEntry(room, { kind: 'notice', text: 'The agent did not finish stopping.' }, { authorLabel: participant.alias, participantId: participant.id, authorHarness: participant.agent });
          }
        } catch {
          if (this.rooms.get(cwd) === room) {
            appendEntry(room, { kind: 'notice', text: 'The app could not confirm that the agent stopped. Check the agent process before starting again.' }, { authorLabel: participant.alias, participantId: participant.id, authorHarness: participant.agent });
          }
        }
        if (this.rooms.get(cwd) === room && isSameSession()) this.markParticipantEnded(room, participant);
      } else {
        await Promise.resolve().then(() => adapter.stop()).catch(() => undefined);
      }
    } finally {
      clearTimeout(timer);
      if (this.rooms.get(cwd) !== room) return;
      room.queueAfterStopTurnIds.delete(turnId);
      if (isSameSession()) {
        finishEntries(room, participant.id);
        this.settings.takeNextMode(cwd, room, participant);
      }
      if (preservedSeqId) {
        this.turns.finishStep(cwd, room, preservedSeqId, participant.id, turnId);
      }
      this.tryWriteRoomRecord(cwd, room);
      this.publish(cwd);
      this.queue.advance(cwd, room);
    }
  }

  private markParticipantEnded(room: ConversationRoom, participant: ParticipantSession): void {
    participant.canReceive = false;
    participant.inFlightTurn = undefined;
    participant.turnId = undefined;
    participant.status = 'ended';
    finishSubagents(participant);
    this.tokens.revoke(participant);
    cancelMessagesOf(room, participant.id);
    finishEntries(room, participant.id, true);
    if (room.limitResume?.participantId === participant.id) dropLimitResume(room, `${participant.alias} disconnected`);
    for (let i = 0; i < room.entries.length; i += 1) {
      if (room.entryMeta[i]?.participantId !== participant.id) continue;
      const entry = room.entries[i]!;
      if (entry.kind === 'sign-in' && (entry.status === 'waiting' || entry.status === 'opened')) {
        entry.status = 'stopped';
        delete entry.url;
      }
    }
  }

  async endWorkspace(cwd: string, forget = false): Promise<void> {
    const room = this.rooms.get(cwd);
    if (room) {
      room.pendingSequence = null;
      for (const participant of room.participants.values()) this.markParticipantEnded(room, participant);
      this.publish(cwd);
      void this.closeRoom(cwd, room).catch(() => undefined);
    }
    await Promise.all([...this.closing].filter(([, workspace]) => workspace === cwd).map(([close]) => close));
    if (forget) {
      const record = this.records.recordPath(cwd);
      const roomRecord = this.records.roomRecordPath(cwd);
      if (record) rmSync(record, { force: true });
      if (roomRecord) rmSync(roomRecord, { force: true });
      this.rooms.delete(cwd);
      this.publish(cwd);
    }
  }

  async whileClosingWorkspace<T>(cwd: string, operation: () => Promise<T>): Promise<T> {
    if (this.ending.has(cwd)) throw new ConversationError('The workspace is closing.', 409);
    this.ending.add(cwd);
    try {
      return await operation();
    } finally {
      this.ending.delete(cwd);
      const room = this.rooms.get(cwd);
      if (room) this.queue.advance(cwd, room);
    }
  }

  private closeParticipant(cwd: string, participant: ParticipantSession, expectedAdapter?: AcpCliAdapter): Promise<void> {
    const adapterToStop = expectedAdapter ?? participant.adapter;
    const matchesParticipant = !expectedAdapter || participant.adapter === expectedAdapter;
    if (!matchesParticipant) {
      const close = Promise.resolve().then(() => adapterToStop?.stop());
      this.closing.set(close, cwd);
      return close.finally(() => this.closing.delete(close));
    }
    this.tokens.revoke(participant);
    const room = this.rooms.get(cwd);
    if (room && room.participants.get(participant.id) === participant && participant.status !== 'ended') {
      this.markParticipantEnded(room, participant);
      this.publish(cwd);
    }
    if (!participant.close) {
      const close = Promise.resolve().then(() => adapterToStop?.stop());
      this.closing.set(close, cwd);
      participant.close = close.finally(() => this.closing.delete(close));
    }
    return participant.close;
  }

  private closeRoom(cwd: string, room: ConversationRoom): Promise<void> {
    return Promise.all([...room.participants.values()].map((participant) => this.closeParticipant(cwd, participant)))
      .then(() => undefined);
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    for (const [cwd, room] of this.rooms) {
      if (room.limitResume) dropLimitResume(room, 'the app was closed');
      else if (!isAnswering(room)) continue;
      this.tryWriteRoomRecord(cwd, room);
    }
    await Promise.allSettled([
      ...[...this.rooms].map(([cwd, room]) => this.closeRoom(cwd, room)),
      ...this.closing.keys(),
    ]);
  }
}
