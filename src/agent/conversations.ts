import { randomUUID } from 'node:crypto';
import { isDashboardHelper } from '../core/dashboard/helper.js';
import { statSync } from 'node:fs';
import { prepareConversationAdapter } from './AcpCliAdapter.js';
import type { AcpCliAdapter } from './AcpCliAdapter.js';
import { summarizeConversation } from './conversation-summary.js';
import type { ConversationListItem, ConversationSummary, WorkSummary } from './conversation-summary.js';
import { readWorkspaceSkillDescriptions } from './conversation-commands.js';
import { askingModeId } from './conversation-room-relay.js';
import { CHAT_HARNESSES } from './acp/catalogue.js';
import { accessRank, agentAccess, hasNextInQueue, isLeftRunning, isUnusedConversation, waitingPrompts } from './conversation-types.js';
import type {
  AgentMessageDispatchResult, ConversationLimits, ConversationModel, ConversationSnapshot, RoomAgentRole, RoomAgentTalkMode,
  RoomAgentsListing, RoomTurnMode,
} from './conversation-types.js';
import { isConversationAgent, type ConversationAgent } from './acp/catalogue.js';
import { MCP_ROOM_TOKEN_FILE_ENV, MCP_ROOM_URL_ENV } from '../utils/constants.js';
import {
  ConversationError, appendEntry, applyInitialConfig, clearLimitResume, createParticipant, dropLimitResume,
  finishEntries, finishSubagents, focusedParticipant, isAnswering, isRoomBusy, resumedMode, seedDeliveredIds, statusAfterTurn, stopPermissions,
  syncSnapshot,
} from './conversation-room.js';
import type {
  ConversationResume, ConversationRoom, JoinParticipantOptions, ParticipantSession, SendMessageOptions,
} from './conversation-room.js';
import { ConversationRecords } from './conversation-record.js';
import { StepOutputs } from './step-output.js';
import { TestTimes } from './test-runs.js';
import type { StepOutput } from './conversation-types.js';
import { OpenRooms } from './open-rooms.js';
import { ConversationTurns } from './conversation-turns.js';
import type { OpenQuestion } from './conversation-turns.js';
import { answerPermission, answerQuestion, answerSignIn } from './conversation-answers.js';
import type { ChatHost } from './chat-host.js';
import { listenToAgent, noticeAbout } from './agent-events.js';
import { AgentMessages, cancelMessagesOf, listRoomAgents } from './agent-messages.js';
import { agentMessagesOf, joinAgentMessages, type RoomAgentMessages } from './agent-message-feed.js';
import type { WorkspaceAgentMessagesResponse } from '../shared/goal.js';
import { ConversationQueue, MAX_QUEUED } from './conversation-queue.js';
import { LimitResumes } from './conversation-limits.js';
import { LimitHandovers } from './conversation-handover.js';
import { AgentSettings } from './agent-settings.js';
import { RoomTokens } from './room-tokens.js';
import { resolveWorkspaceId, serverEventBus } from '../core/app/event-bus.js';

export { ConversationError } from './conversation-room.js';
export { withoutNotes } from './agent-events.js';
export { openQuestionsNote } from './conversation-turns.js';
export { ModelChangeError } from './agent-settings.js';
export type { ConversationResume, JoinParticipantOptions, SendMessageOptions } from './conversation-room.js';
export type { OpenQuestion } from './conversation-turns.js';

const CANCEL_TIMEOUT = 5_000;
/** How many conversations in the background keep their agents running with nothing to do. */
const MAX_IDLE_IN_BACKGROUND = 2;
/** What follows an answer (the queue, a message between agents, going on after a limit) gets this long to begin. */
const CLOSE_IDLE_AFTER_MS = 1_000;
/** How long an agent stays open after a command it left running ended. */
const FOLLOW_UP_WAIT_MS = 60_000;
/**
 * How long new words of an answer may wait to be saved. Closing the desktop app ends its server at once, so an answer
 * that is only saved at its end would be lost with the question.
 */
const SAVE_ANSWER_EVERY_MS = 5_000;

/** Its agents run, and none of them has anything to do or to ask. */
function isIdle(room: ConversationRoom): boolean {
  const agents = [...room.participants.values()];
  return agents.some(({ status }) => status === 'ready') && agents.every(({ status }) => status === 'ready' || status === 'ended')
    && !room.queue.length && !room.limitResume && !room.planningResumes && !room.pendingSequence && !room.pendingA2aQueue.length
    // A sign-in goes on in the browser after it was opened.
    && !waitingPrompts(room.snapshot).length && !room.entries.some((entry) => entry.kind === 'sign-in' && entry.status === 'opened')
    && !room.pendingHops.some(({ status }) => status === 'waiting')
    // Closing the agent would end the commands it left running, such as a server. When one ends, the agent often has something to say.
    && !room.entries.some(isLeftRunning)
    && !room.entries.some((entry) => entry.kind === 'activity' && entry.background && Date.now() - (entry.endedAt ?? 0) < FOLLOW_UP_WAIT_MS);
}

export interface BusyAgentInfo {
  cwd: string;
  roomId: string;
  agent: ConversationAgent;
  alias: string;
  status: ConversationSnapshot['status'];
}

/** What was read from saved chats, by the files each came from. */
type SavedParts<T> = Map<string, { files: string; part: T | null }>;

export class Conversations {
  private readonly rooms = new OpenRooms();
  private readonly records: ConversationRecords;
  private readonly outputs: StepOutputs;
  private readonly testTimes: TestTimes;
  private readonly tokens: RoomTokens;
  private readonly queue: ConversationQueue;
  private readonly agentTalk: AgentMessages;
  private readonly limits: LimitResumes;
  private readonly handovers: LimitHandovers;
  private readonly settings: AgentSettings;
  private readonly turns: ConversationTurns;
  /** Who follows a workspace, each with the conversation it follows; without one, the conversation shown. */
  private readonly listeners = new Map<string, Map<() => void, string | undefined>>();
  private readonly activityListeners = new Set<() => void>();
  /** Actionable prompts per workspace and live room, updated incrementally in publish(). */
  private readonly waitingByWorkspace = new Map<string, Map<string, ReturnType<typeof waitingPrompts>>>();
  /** Compact per-room summary fingerprint so streaming text chunks do not emit EventBus frames. */
  private readonly roomEventFingerprints = new Map<string, string>();
  /** The last summary read from a saved chat, with the size and time of the files it came from. */
  private readonly savedSummaries: SavedParts<ConversationSummary> = new Map();
  /** The same for what the agents of a saved chat told each other. */
  private readonly savedAgentMessages: SavedParts<RoomAgentMessages> = new Map();
  /** The agents that are being stopped, with their workspace and session. */
  private readonly closing = new Map<Promise<void>, { cwd: string; session?: string }>();
  private readonly ending = new Set<string>();
  /** The workspaces that are about to be looked through for idle conversations. */
  private readonly closingIdle = new Set<string>();
  private roomBrokerUrl: string | null = null;
  private disposed = false;

  getKnownAgentConfig(agent: ConversationAgent): { model?: ConversationModel; effort?: ConversationModel } | undefined {
    return this.settings.known(agent);
  }

  preferredAgentConfig(agent: ConversationAgent): { model?: string; effort?: string } {
    return this.settings.preferred(agent) ?? {};
  }

  lastAgent(cwd: string, installed?: ReadonlySet<string>): ConversationAgent | undefined {
    return this.settings.lastAgent(cwd, installed);
  }

  async probeAgentConfig(agent: ConversationAgent): Promise<{ model?: ConversationModel; effort?: ConversationModel }> {
    return (await this.settings.probe(agent)) ?? {};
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
    return this.agentTalk.dispatch(cwd, room, participant, input);
  }

  answerAgentHop(cwd: string, roomId: string, hopId: string, decision: 'allow' | 'deny'): void {
    this.agentTalk.answer(cwd, this.requireRoom(cwd, roomId), hopId, decision);
  }

  continueAgentTalk(cwd: string, roomId: string, extraHops?: number): void {
    this.agentTalk.continue(cwd, this.requireRoom(cwd, roomId), extraHops);
  }

  /** Hears when the person's message is given to an agent. */
  onPersonWrote?: (cwd: string) => void;

  constructor(
    private readonly makeAdapter: (agent: ConversationAgent) => AcpCliAdapter | Promise<AcpCliAdapter> = prepareConversationAdapter,
    private readonly cancelTimeout = CANCEL_TIMEOUT,
    recordsDir?: () => string,
    openQuestions?: (cwd: string) => Promise<readonly OpenQuestion[]>,
    /** The person's "Always continue" setting, read when a limit stops an agent. */
    alwaysContinue?: () => Promise<boolean>,
  ) {
    this.records = new ConversationRecords(recordsDir, (cwd, roomId, error) => {
      if (!roomId || this.disposed) return;
      const room = this.rooms.find(cwd, roomId);
      if (!room) return;
      appendEntry(
        room,
        { kind: 'notice', text: `Couldn't save conversation state: ${error instanceof Error ? error.message : String(error)}` },
        { authorLabel: 'ContextSpace' },
      );
      this.publish(cwd, room);
    });
    this.outputs = new StepOutputs((cwd) => this.records.outputDir(cwd));
    this.testTimes = new TestTimes((cwd) => this.records.outputDir(cwd));
    this.tokens = new RoomTokens((cwd, id) => this.ending.has(cwd) ? undefined : this.rooms.find(cwd, id), recordsDir);
    const chat: ChatHost = {
      isOpen: (cwd, room) => this.rooms.has(cwd, room),
      isEnding: (cwd) => this.ending.has(cwd),
      isDisposed: () => this.disposed,
      save: (cwd, room) => this.writeRoomRecord(cwd, room),
      trySave: (cwd, room) => this.tryWriteRoomRecord(cwd, room),
      changed: (cwd, room) => this.publish(cwd, room),
      personWrote: (cwd) => this.onPersonWrote?.(cwd),
      goOn: (cwd, room) => this.goOn(cwd, room),
      send: (cwd, room, text, options) => this.send(cwd, room.id, text, options),
      startTurn: (...turn) => this.turns.start(...turn),
      stopTurn: (...turn) => this.stopTurn(...turn),
    };
    this.queue = new ConversationQueue(chat);
    this.agentTalk = new AgentMessages(chat);
    this.handovers = new LimitHandovers(chat);
    this.limits = new LimitResumes(chat, this.queue, this.handovers, alwaysContinue);
    this.settings = new AgentSettings(chat, recordsDir);
    this.turns = new ConversationTurns(chat, {
      settings: this.settings, agentMessages: this.agentTalk, queue: this.queue, limits: this.limits,
    }, openQuestions);
  }

  /** Every limit report the open chats hold, for the usage shown without a chat. */
  reportedLimits(): { agent: string; limits: ConversationLimits }[] {
    return this.rooms.all().flatMap(([, room]) => [...room.participants.values()]
      .flatMap(({ agent, limits }) => (limits ? [{ agent, limits }] : [])));
  }

  subscribeActivity(listener: () => void): () => void {
    this.activityListeners.add(listener);
    return () => {
      this.activityListeners.delete(listener);
    };
  }

  private notifyActivity(): void {
    for (const listener of this.activityListeners) {
      try {
        listener();
      } catch {
        // Activity subscribers must not interrupt conversation updates.
      }
    }
  }

  busyAgents(agentFilter?: string): BusyAgentInfo[] {
    const busy: BusyAgentInfo[] = [];
    for (const [cwd, room] of this.rooms.all()) {
      const sequenceIds = new Set(room.pendingSequence?.remainingParticipantIds ?? []);
      const a2aTargetIds = new Set(room.pendingA2aQueue.map((item) => item.toParticipantId));
      const queueActive = hasNextInQueue(room.queue) && !room.queuePaused && !room.queueHold;
      const queuedTargets = new Set<string>();
      let hasUntargetedQueue = false;
      if (queueActive) {
        for (const item of room.queue) {
          if (item.waitsUntil !== undefined) continue;
          const targets = item.targetParticipantIds ?? room.queueTargets.get(item.id);
          if (targets?.length) {
            for (const id of targets) queuedTargets.add(id);
          } else {
            hasUntargetedQueue = true;
          }
        }
      }
      for (const participant of room.participants.values()) {
        if (agentFilter && participant.agent !== agentFilter) continue;
        const isParticipantBusy = Boolean(
          participant.removing
          || participant.status === 'starting'
          || participant.status === 'working'
          || participant.status === 'stopping'
          || participant.status === 'changing-model'
          || sequenceIds.has(participant.id)
          || a2aTargetIds.has(participant.id)
          // It is about to take over from an agent that a limit stopped.
          || (room.planningResumes && room.backupParticipantId === participant.id && participant.status !== 'ended')
          || (queueActive && participant.status !== 'ended' && (hasUntargetedQueue || queuedTargets.has(participant.id))),
        );
        if (isParticipantBusy) {
          busy.push({
            cwd,
            roomId: room.id,
            agent: participant.agent,
            alias: participant.alias,
            status: participant.status,
          });
        }
      }
    }
    return busy;
  }

  /** Waits for queued room record and step-output saves to finish on disk. */
  async flush(cwd?: string): Promise<void> {
    await Promise.all([this.records.flush(cwd), this.outputs.flush(cwd)]);
  }

  /** Serializes a synchronous room handoff against queued async record writes for the workspace. */
  async withSerializedRecords<T>(cwd: string, fn: () => T): Promise<T> {
    return this.records.runSerialized(cwd, fn);
  }

  /** Only live rooms can have actionable prompts. Tracked incrementally on publish(). */
  waitingRooms() {
    const waiting = new Map<string, ReturnType<typeof waitingPrompts>>();
    for (const [cwd, byRoom] of this.waitingByWorkspace) {
      const prompts = [...byRoom.values()].flat();
      if (prompts.length) waiting.set(cwd, prompts);
    }
    return waiting;
  }

  private updateWaiting(cwd: string, room: ConversationRoom): void {
    const prompts = waitingPrompts(room.snapshot);
    if (prompts.length) {
      let byRoom = this.waitingByWorkspace.get(cwd);
      if (!byRoom) {
        byRoom = new Map();
        this.waitingByWorkspace.set(cwd, byRoom);
      }
      byRoom.set(room.id, prompts);
    } else {
      this.clearWaitingRoom(cwd, room.id);
    }
    this.emitRoomChangeIfSummaryShifted(cwd, room, prompts);
  }

  private emitRoomChangeIfSummaryShifted(cwd: string, room: ConversationRoom, prompts: ReturnType<typeof waitingPrompts>): void {
    const key = `${cwd}\0${room.id}`;
    const shown = this.rooms.shownId(cwd) === room.id ? '1' : '0';
    const participants = [...room.participants.values()].map((p) => `${p.id}:${p.status}`).join(',');
    const waiting = prompts.map((p) => `${p.requestId}:${p.kind}`).join(',');
    const summary = summarizeConversation(room.snapshot);
    const agentFeed = agentMessagesOf(room.snapshot);
    const pendingHops = agentFeed.items
      .filter((item) => item.kind === 'waiting')
      .map((item) => `${item.id}:${item.status}`)
      .join(',');
    const agentMsgTag = `${agentFeed.items.length}:${agentFeed.items.at(-1)?.id ?? ''}:${agentFeed.exchange ? '1' : '0'}:${pendingHops}`;
    const fingerprint = `${shown}|${room.snapshot.status}|${summary?.title ?? ''}|${summary?.waitingFor ?? ''}|${summary?.waitsForCi ? 'ci' : ''}|${waiting}|${participants}|${agentMsgTag}`;
    if (this.roomEventFingerprints.get(key) === fingerprint) return;
    this.roomEventFingerprints.set(key, fingerprint);
    serverEventBus.emitAppEventCoalesced('conversations', resolveWorkspaceId(cwd), 150);
  }

  private clearWaitingRoom(cwd: string, roomId: string): void {
    const byRoom = this.waitingByWorkspace.get(cwd);
    if (!byRoom) return;
    byRoom.delete(roomId);
    if (!byRoom.size) this.waitingByWorkspace.delete(cwd);
  }

  /** The conversation the workspace shows, or the one with this id. */
  get(cwd: string, id?: string): ConversationSnapshot | null {
    const live = id === undefined ? this.rooms.get(cwd) : this.rooms.find(cwd, id);
    return live?.snapshot ?? this.records.getRoomSnapshotFromRecord(cwd, id);
  }

  /** Like `get`, but only while it is open. Reads no files, so every workspace can be asked for often. */
  getOpen(cwd: string, id?: string): ConversationSnapshot | null {
    return (id === undefined ? this.rooms.get(cwd) : this.rooms.find(cwd, id))?.snapshot ?? null;
  }

  /** What a step of any of the workspace's conversations wrote; null when nothing is kept. */
  stepOutput(cwd: string, entryId: string): StepOutput | null {
    return this.outputs.read(cwd, entryId);
  }

  private shownSummary(cwd: string, live = this.rooms.get(cwd)): ConversationSummary | null {
    return live ? summarizeConversation(live.snapshot)
      : this.savedPart(this.savedSummaries, summarizeConversation, cwd, [this.records.roomRecordPath(cwd), this.records.recordPath(cwd)], () => this.records.getRoomSnapshotFromRecord(cwd));
  }

  /** What a list says about the conversation the workspace shows, plus the newest AI work across all its conversations. */
  summary(cwd: string): WorkSummary | null {
    const live = this.rooms.get(cwd);
    const summary = this.shownSummary(cwd, live);
    const otherRunning = this.rooms.of(cwd).some((room) => room !== live && isRoomBusy(room));
    let latestChatAt = summary?.lastAt ?? 0;
    let saidAt = summary?.saidAt ?? 0;
    const add = (chat: ConversationSummary | null) => {
      latestChatAt = Math.max(latestChatAt, chat?.lastAt ?? 0);
      saidAt = Math.max(saidAt, chat?.saidAt ?? 0);
    };
    for (const room of this.rooms.of(cwd)) add(summarizeConversation(room.snapshot));
    for (const file of this.records.savedRoomFiles(cwd)) {
      add(this.savedPart(this.savedSummaries, summarizeConversation, file, [file], () => this.records.snapshotIn(file)));
    }
    if (summary) {
      return {
        ...summary,
        ...(otherRunning ? { otherRunning: true as const } : {}),
        ...(latestChatAt > (summary.lastAt ?? 0) ? { workedAt: latestChatAt } : {}),
        ...(saidAt ? { saidAt } : {}),
      };
    }
    if (latestChatAt > 0 || otherRunning) {
      return {
        ...(otherRunning ? { otherRunning: true as const } : {}),
        ...(latestChatAt > 0 ? { workedAt: latestChatAt } : {}),
        ...(saidAt ? { saidAt } : {}),
      };
    }
    return null;
  }

  /** The chats of a workspace that are open now, also the ones it does not show. */
  running(cwd: string): { id: string; title: string }[] {
    return this.rooms.of(cwd).map((room) => {
      const { id, title } = summarizeConversation(room.snapshot);
      return { id, title };
    });
  }

  /** Every conversation of the workspace, open or saved, the one started last first. */
  list(cwd: string): ConversationListItem[] {
    const items = new Map<string, ConversationListItem>();
    for (const file of this.records.savedRoomFiles(cwd)) {
      const saved = this.savedPart(this.savedSummaries, summarizeConversation, file, [file], () => this.records.snapshotIn(file));
      if (saved && !items.has(saved.id)) items.set(saved.id, saved);
    }
    const shown = this.shownSummary(cwd);
    if (shown) items.set(shown.id, { ...shown, otherRunning: undefined });
    for (const room of this.rooms.of(cwd)) items.set(room.id, summarizeConversation(room.snapshot));
    return [...items.values()]
      .map((item) => ({ ...item, shown: item.id === shown?.id }))
      .sort((a, b) => (b.startedAt ?? Infinity) - (a.startedAt ?? Infinity) || 0);
  }

  /** What the agents told each other in every conversation of the workspace, open or saved. */
  agentMessages(cwd: string): WorkspaceAgentMessagesResponse {
    const rooms = new Map(this.rooms.of(cwd).map((room) => [room.id, agentMessagesOf(room.snapshot)]));
    for (const file of this.records.savedRoomFiles(cwd)) {
      const saved = this.savedPart(this.savedAgentMessages, agentMessagesOf, file, [file], () => this.records.snapshotIn(file));
      if (saved && !rooms.has(saved.roomId)) rooms.set(saved.roomId, saved);
    }
    return joinAgentMessages([...rooms.values()], this.summary(cwd)?.id);
  }

  /**
   * A chat that is not live is read from its files once, and again only when they change: a list asks for every
   * workspace in it, every few seconds.
   */
  private savedPart<T>(
    kept: SavedParts<T>, partOf: (snapshot: ConversationSnapshot) => T,
    key: string, from: Array<string | undefined>, read: () => ConversationSnapshot | null,
  ): T | null {
    const files = from.map((file) => {
      const stat = file && statSync(file, { throwIfNoEntry: false });
      return stat ? `${stat.size}:${stat.mtimeMs}` : '-';
    }).join('|');
    const known = kept.get(key);
    if (known?.files === files) return known.part;
    const saved = read();
    const part = saved && partOf(saved);
    kept.set(key, { files, part });
    return part;
  }

  /** Shows another conversation of the workspace. The one shown until now stays open, and its agents go on. */
  show(cwd: string, id: string): void {
    this.assertOpenFor(cwd);
    if (this.get(cwd)?.id === id) return;
    const live = this.rooms.find(cwd, id);
    const wanted = this.get(cwd, id);
    if (!wanted || !isConversationAgent(wanted.agent)) throw new ConversationError('This conversation is no longer in this workspace.', 409);
    this.records.showRoom(cwd, id, wanted.agent, live && this.primarySession(live));
    this.rooms.show(cwd, id);
    this.closeIdle(cwd);
    this.notify(cwd);
    serverEventBus.emitAppEventCoalesced('conversations', resolveWorkspaceId(cwd), 150);
  }

  private primarySession(room: ConversationRoom): string | undefined {
    return room.participants.size === 1 ? room.participants.get(room.primaryParticipantId ?? '')?.sessionId : undefined;
  }

  private assertOpenFor(cwd: string): void {
    if (this.disposed) throw new ConversationError('The app is shutting down.', 409);
    if (this.ending.has(cwd)) throw new ConversationError('The workspace is closing.', 409);
  }

  /**
   * Each open agent is a program that holds memory. Of the conversations in the background that have nothing left to
   * do, only the ones looked at last keep theirs; the others can be continued like any ended conversation.
   */
  private closeIdle(cwd: string): void {
    const shown = this.rooms.get(cwd);
    const idle = this.rooms.of(cwd).filter((room) => room !== shown && isIdle(room));
    for (const room of idle.slice(0, Math.max(0, idle.length - MAX_IDLE_IN_BACKGROUND))) {
      void this.closeRoom(cwd, room).catch(() => undefined);
      this.tryWriteRoomRecord(cwd, room);
    }
  }

  /** One in the background is done, perhaps. */
  private closeIdleSoon(cwd: string): void {
    if (this.closingIdle.has(cwd)) return;
    this.closingIdle.add(cwd);
    setTimeout(() => {
      this.closingIdle.delete(cwd);
      if (!this.disposed && !this.ending.has(cwd)) this.closeIdle(cwd);
    }, CLOSE_IDLE_AFTER_MS).unref();
  }

  subscribe(cwd: string, listener: () => void, id?: string): () => void {
    const listeners = this.listeners.get(cwd) ?? new Map<() => void, string | undefined>();
    this.listeners.set(cwd, listeners);
    listeners.set(listener, id);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) this.listeners.delete(cwd);
    };
  }

  private publish(cwd: string, room: ConversationRoom): void {
    if (!this.rooms.has(cwd, room)) return;
    syncSnapshot(room);
    this.updateWaiting(cwd, room);
    if (isAnswering(room)) this.saveSoon(cwd, room);
    if (room !== this.rooms.get(cwd) && isIdle(room)) this.closeIdleSoon(cwd);
    this.notify(cwd, room.id);
    this.notifyActivity();
  }

  /** Tells who follows this conversation, or without one everybody. */
  private notify(cwd: string, id?: string): void {
    const shown = this.rooms.shownId(cwd);
    for (const [listener, followed = shown] of this.listeners.get(cwd) ?? []) {
      if (id === undefined || followed === id) listener();
    }
  }

  /** Two programs on one session of an agent would write over each other. */
  private assertSessionNotOpen(agent: ConversationAgent, sessionId?: string): void {
    if (!sessionId) return;
    if ([...this.closing.values()].some(({ session }) => session === `${agent}:${sessionId}`)) {
      throw new ConversationError(`This ${CHAT_HARNESSES[agent].name} session is still closing in the chat. Try again in a moment.`, 409);
    }
    for (const [, room] of this.rooms.all()) {
      for (const participant of room.participants.values()) {
        if (participant.status !== 'ended' && participant.agent === agent && participant.sessionId === sessionId) {
          throw new ConversationError(`This ${participant.agentName} session is already open in the chat.`, 409);
        }
      }
    }
  }

  private saveSoon(cwd: string, room: ConversationRoom): void {
    room.saveTimer ??= setTimeout(() => {
      room.saveTimer = undefined;
      if (!this.rooms.has(cwd, room) || !isAnswering(room)) return;
      try {
        this.writeRoomRecord(cwd, room);
      } catch {
        // The end of the answer saves again, and tells the person when that fails too.
      }
    }, SAVE_ANSWER_EVERY_MS).unref();
  }

  start(
    cwd: string,
    agent: ConversationAgent,
    previous: string | null,
    resume?: ConversationResume,
    options?: { model?: string; effort?: string; firstMessage?: string; /** False: it asks before it changes files. */ canEdit?: boolean },
  ): string {
    this.assertOpenFor(cwd);
    const current = this.get(cwd);
    // Also what keeps a second click from starting a second one.
    if ((current?.id ?? null) !== previous) {
      throw new ConversationError('Another conversation was opened meanwhile. Try again.', 409);
    }
    // One that never got a message has nothing to come back to, so the new one takes its place.
    const unused = current && isUnusedConversation(current);
    const replaced = unused ? this.rooms.get(cwd) : undefined;
    this.assertSessionNotOpen(agent, resume?.sessionId);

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
    const preferred = resume ? undefined : this.settings.preferred(agent);
    const initialModel = options?.model ?? preferred?.model;
    const initialEffort = options?.model !== undefined
      ? options.effort
      : (options?.effort ?? preferred?.effort);
    const participant = createParticipant(room, agent, {
      role: 'ordinary',
      contextScope: 'all',
      resume,
      ...(initialModel ? { model: initialModel } : {}),
      ...(initialEffort ? { effort: initialEffort } : {}),
      ...(options?.model ? { explicitModel: options.model } : {}),
      ...(options?.effort ? { explicitEffort: options.effort } : {}),
    });
    if (options?.firstMessage?.trim()) participant.pendingFirstMessage = options.firstMessage.trim();
    room.participants.set(participant.id, participant);
    room.turnOrder.push(participant.id);
    room.primaryParticipantId = participant.id;
    room.focusedParticipantId = participant.id;
    syncSnapshot(room);
    this.records.startRoom(cwd, room, agent, resume?.sessionId, Boolean(unused));
    if (replaced) {
      this.rooms.remove(cwd, replaced);
      this.clearWaitingRoom(cwd, replaced.id);
    }
    this.rooms.add(cwd, room);
    this.rooms.show(cwd, room.id);
    this.publish(cwd, room);
    this.closeIdle(cwd);
    void this.connectParticipant(cwd, room, participant, options?.canEdit === false ? 'review' : 'workspace-write', replaced, resume, false, true);
    return room.id;
  }

  joinParticipant(cwd: string, roomId: string, options: JoinParticipantOptions): string {
    this.assertOpenFor(cwd);
    const room = this.openOrSaved(cwd, roomId);
    if (!room) {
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
      this.assertSessionNotOpen(options.agent, options.resume?.sessionId);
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
        explicitModel: existing.explicitModel,
        explicitEffort: existing.explicitEffort,
        pendingFirstMessage: existing.pendingFirstMessage,
        nextMode: existing.nextMode,
        focusedParticipantId: room.focusedParticipantId,
        queuePaused: room.queuePaused,
        queuePausedByTurn: room.queuePausedByTurn,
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
        // The session it had is free for another conversation.
        existing.resume = undefined;
        existing.sessionId = undefined;
        existing.deliveredIds = seedDeliveredIds(room, existing.contextScope);
        existing.lastRosterDigest = null;
        existing.selfHistoryRelayBeforeIndex = room.entries.length > 0 ? room.entries.length : undefined;
      }
      const affectedByReconnect = hasNextInQueue(room.queue)
        || room.queue.some((item) => {
          const targets = item.targetParticipantIds ?? room.queueTargets.get(item.id);
          return !targets?.length || targets.includes(existing.id);
        });
      if (affectedByReconnect && (!options.resume || options.resume.sessionId !== prevSnapshot.sessionId)) {
        room.queuePaused = true;
        room.queuePausedByTurn = undefined;
      }
      const savedModel = existing.requestedModel ?? existing.model?.current;
      const savedEffort = existing.requestedEffort ?? existing.effort?.current;
      if (options.model !== undefined) {
        existing.requestedModel = options.model;
        existing.explicitModel = options.model;
        existing.requestedEffort = options.effort;
        existing.explicitEffort = options.effort;
      } else {
        existing.explicitModel = undefined;
        if (savedModel) existing.requestedModel = savedModel;
        if (options.effort !== undefined) {
          existing.requestedEffort = options.effort;
          existing.explicitEffort = options.effort;
        } else {
          existing.explicitEffort = undefined;
          if (savedEffort) existing.requestedEffort = savedEffort;
        }
      }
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
        existing.explicitModel = prevSnapshot.explicitModel;
        existing.explicitEffort = prevSnapshot.explicitEffort;
        existing.pendingFirstMessage = prevSnapshot.pendingFirstMessage;
        existing.nextMode = prevSnapshot.nextMode;
        room.focusedParticipantId = prevSnapshot.focusedParticipantId;
        room.queuePaused = prevSnapshot.queuePaused;
        room.queuePausedByTurn = prevSnapshot.queuePausedByTurn;
        throw error;
      }
      this.publish(cwd, room);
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

    this.assertSessionNotOpen(options.agent, options.resume?.sessionId);
    const participant = createParticipant(room, options.agent, {
      ...options,
      ...(options.model ? { explicitModel: options.model } : {}),
      ...(options.effort ? { explicitEffort: options.effort } : {}),
    });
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
    this.publish(cwd, room);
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
    if (room.backupParticipantId === participantId) room.backupParticipantId = null;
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
    this.publish(cwd, room);
    this.queue.advance(cwd, room);
  }

  focusParticipant(cwd: string, roomId: string, participantId: string): void {
    const room = this.requireRoom(cwd, roomId);
    if (!room.participants.has(participantId)) {
      throw new ConversationError('This agent is not in the chat.', 409);
    }
    room.focusedParticipantId = participantId;
    this.writeRoomRecord(cwd, room);
    this.publish(cwd, room);
  }

  setParticipantRole(cwd: string, roomId: string, participantId: string, role: RoomAgentRole): void {
    const room = this.requireRoom(cwd, roomId);
    const participant = room.participants.get(participantId);
    if (!participant) throw new ConversationError('This agent is not in the chat.', 409);
    participant.role = role;
    this.writeRoomRecord(cwd, room);
    this.publish(cwd, room);
  }

  setRoomSettings(
    cwd: string,
    roomId: string,
    settings: { agentTalkMode?: RoomAgentTalkMode; turnMode?: RoomTurnMode; backupParticipantId?: string | null },
  ): void {
    this.agentTalk.changeSettings(cwd, this.requireRoom(cwd, roomId), settings);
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
    this.records.writeRoomRecord(cwd, room, this.rooms.shownId(cwd) === room.id);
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
    profile: 'workspace-write' | 'review',
    oldRoom?: ConversationRoom,
    resume?: ConversationResume,
    ignoreReplayedHistory = false,
    rememberStart = false,
  ): Promise<void> {
    // Decided here, where every agent starts: whatever was asked for, an agent in the helper's folder gets the dashboard tools only.
    const helper = isDashboardHelper(cwd);
    const executionProfile = helper ? 'dashboards' : profile;
    const isStarting = () => !this.disposed
      && participant.status === 'starting'
      && this.rooms.has(cwd, room)
      && room.participants.get(participant.id) === participant;
    const notify = () => this.publish(cwd, room);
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
        if (participant.adapter !== adapter || !this.rooms.has(cwd, room)) return;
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
      // Nothing else may happen in this chat by then, and it is the wait's end that makes the agent idle.
      adapter.on('background_ended', () => { setTimeout(() => this.closeIdleSoon(cwd), FOLLOW_UP_WAIT_MS).unref(); });
      adapter.on('own_turn_started', () => this.turns.startOwn(cwd, room, participant));
      adapter.on('own_turn_ended', () => this.turns.endOwn(cwd, room, participant));
      listenToAgent({
        cwd, room, participant, adapter, skills, ignoreReplayedHistory, changed: notify,
        save: () => this.tryWriteRoomRecord(cwd, room),
        writeOutput: (entryId, text, replaces) => this.outputs.write(cwd, entryId, text, replaces),
        readOutput: (entryId) => this.outputs.read(cwd, entryId),
        testTimes: this.testTimes,
        learnedConfig: () => this.settings.learn(participant.agent, participant.model, participant.effort),
      });
      adapter.on('session', (sessionId: string) => {
        if (!participant.canReceive || !this.rooms.has(cwd, room) || room.participants.get(participant.id) !== participant) return;
        participant.sessionId = sessionId;
        if (this.rooms.get(cwd) === room && room.primaryParticipantId === participant.id && room.participants.size === 1) {
          this.records.writeRecord(cwd, room.id, participant.agent, sessionId);
        }
        this.writeRoomRecord(cwd, room);
      });

      const roomExtraEnv = this.roomBrokerUrl && !helper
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

      const applied = await applyInitialConfig(room, participant, notice, isStarting);
      if (!isStarting()) return;
      const explicitModel = participant.explicitModel;
      const explicitEffort = participant.explicitEffort;
      participant.explicitModel = undefined;
      participant.explicitEffort = undefined;
      const rememberedModel = explicitModel && applied.confirmedModel === explicitModel ? applied.confirmedModel : undefined;
      const rememberedEffort = explicitEffort && applied.confirmedEffort === explicitEffort ? applied.confirmedEffort : undefined;
      if (rememberedModel || rememberedEffort) {
        this.settings.rememberChoice(participant.agent, {
          ...(rememberedModel ? { model: rememberedModel } : {}),
          ...(rememberedEffort ? { effort: rememberedEffort } : {}),
        });
      }
      if (!applied.confirmed && participant.pendingFirstMessage) {
        const unsent = participant.pendingFirstMessage;
        participant.pendingFirstMessage = undefined;
        if (room.queue.length < MAX_QUEUED) {
          room.queue.push({
            id: randomUUID(),
            text: unsent,
            targetParticipantIds: [participant.id],
            turnMode: 'turns',
          });
          room.queuePaused = true;
          room.queuePausedByTurn = undefined;
          notice(`Did not send the opening message to ${participant.alias} because the selected model or effort could not be confirmed. It was saved in the paused queue so you can edit or send it after choosing a model.`);
        } else {
          notice(`Did not send the opening message to ${participant.alias} because the selected model or effort could not be confirmed. Your message: ${unsent}`);
        }
      }

      participant.status = 'ready';
      if (rememberStart) this.settings.rememberLastAgent(cwd, participant.agent);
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
    if (this.ending.has(cwd) || !this.rooms.has(cwd, room) || participant.status !== 'ready') return;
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
        this.publish(cwd, room);
      } else {
        appendEntry(room, { kind: 'notice', text: `Queue is full; ${participant.alias}'s opening message could not be queued.` }, { authorLabel: participant.alias, participantId: participant.id });
        this.publish(cwd, room);
      }
      return;
    }
    this.send(cwd, room.id, text, { targetParticipantIds: [participant.id], turnMode: 'turns' });
  }

  private openRoom(cwd: string, id: string): ConversationRoom | undefined {
    return this.ending.has(cwd) ? undefined : this.rooms.find(cwd, id);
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
    this.agentTalk.deliver(cwd, room);
    this.queue.advance(cwd, room);
  }

  /** A saved conversation is opened from its record, without agents. */
  private openOrSaved(cwd: string, id: string): ConversationRoom | undefined {
    const open = this.rooms.find(cwd, id);
    if (open) return open;
    const shown = this.get(cwd)?.id === id;
    const saved = this.records.hydrateRoomFromRecord(cwd, id);
    if (!saved) return undefined;
    this.rooms.add(cwd, saved);
    if (shown) this.rooms.show(cwd, id);
    return saved;
  }

  private queueOf(cwd: string, id: string, live = true): ConversationRoom {
    const room = live ? this.rooms.find(cwd, id) : this.openOrSaved(cwd, id);
    if (!room || (live && (this.ending.has(cwd) || (!room.participants.size && room.snapshot.status === 'ended')))) {
      throw new ConversationError('This conversation is no longer running.', 409);
    }
    if (live && room.participants.size > 0 && [...room.participants.values()].every((participant) => participant.status === 'ended')) {
      throw new ConversationError('This conversation is no longer running.', 409);
    }
    return room;
  }

  enqueue(cwd: string, id: string, queuedId: string, text: string, options?: SendMessageOptions, afterReset = false): void {
    const room = this.queueOf(cwd, id);
    if (afterReset) this.queue.addAfterReset(cwd, room, queuedId, text, options);
    else this.queue.add(cwd, room, queuedId, text, options);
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

  async handOverAfterLimit(cwd: string, id: string, fromId: string, toId: string): Promise<void> {
    await this.handovers.handOver(cwd, this.requireRoom(cwd, id), fromId, toId);
  }

  cancelLimitResume(cwd: string, id: string): void {
    const room = this.requireRoom(cwd, id);
    clearLimitResume(room);
    this.publish(cwd, room);
  }

  async continueAfterLimit(cwd: string, id: string): Promise<void> {
    await this.limits.continueNow(cwd, this.requireRoom(cwd, id));
  }

  async sendQueuedNow(cwd: string, id: string, queuedId: string): Promise<void> {
    await this.queue.sendNow(cwd, this.queueOf(cwd, id), queuedId);
  }

  answerPermission(cwd: string, id: string, requestId: string, decision: 'allow' | 'deny', letEdit = false): void {
    const room = this.openRoom(cwd, id);
    answerPermission(cwd, room, requestId, decision, letEdit, this.settings);
    if (room) this.publish(cwd, room);
  }

  answerQuestion(
    cwd: string,
    id: string,
    requestId: string,
    decision: 'accept' | 'decline',
    content?: unknown,
  ): void {
    const room = this.openRoom(cwd, id);
    answerQuestion(room, requestId, decision, content);
    if (room) this.publish(cwd, room);
  }

  answerSignIn(cwd: string, id: string, requestId: string, decision: 'accept' | 'decline'): void {
    const room = this.openRoom(cwd, id);
    answerSignIn(room, requestId, decision);
    if (room) this.publish(cwd, room);
  }

  async changeModel(cwd: string, id: string, value: string, participantId?: string): Promise<void> {
    const room = this.requireRoom(cwd, id);
    await this.settings.changeModel(cwd, room, value, participantId);
    const participant = participantId ? room.participants.get(participantId) : focusedParticipant(room);
    if (participant?.requestedModel) {
      participant.requestedModel = undefined;
      this.tryWriteRoomRecord(cwd, room);
    }
  }

  async changeEffort(cwd: string, id: string, value: string, participantId?: string): Promise<void> {
    const room = this.requireRoom(cwd, id);
    await this.settings.changeEffort(cwd, room, value, participantId);
    const participant = participantId ? room.participants.get(participantId) : focusedParticipant(room);
    if (participant?.requestedEffort) {
      participant.requestedEffort = undefined;
      this.tryWriteRoomRecord(cwd, room);
    }
  }

  async changeMode(cwd: string, id: string, value: string, participantId?: string): Promise<void> {
    await this.settings.changeMode(cwd, this.requireRoom(cwd, id), value, participantId);
  }

  async stopTurn(cwd: string, id: string, turnId: string, participantId?: string, preserveSequence = false): Promise<void> {
    const room = this.rooms.find(cwd, id);
    if (!room) return;
    if (!preserveSequence) {
      room.waitingHandovers?.clear();
      room.queuePausedByTurn = undefined;
    }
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
      if (!room.queueAfterStopTurnIds.has(turnId) && hasNextInQueue(room.queue)) room.queuePaused = true;
      this.tryWriteRoomRecord(cwd, room);
      this.publish(cwd, room);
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
    const pauseBeforeCancel = !preserveSequence && !room.queueAfterStopTurnIds.has(turnId) && hasNextInQueue(room.queue) && !room.queuePaused;
    if (pauseBeforeCancel) room.queuePaused = true;
    room.pendingA2aQueue = room.pendingA2aQueue.filter((delivery) => delivery.toParticipantId !== participant.id);
    stopPermissions(room, participant.id);
    if (pauseBeforeCancel) this.tryWriteRoomRecord(cwd, room);
    this.publish(cwd, room);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.all([adapter.cancelTurn(), participant.turn]),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('The agent did not finish stopping.')), this.cancelTimeout);
        }),
      ]);
      if (this.rooms.has(cwd, room) && isSameSession() && participant.status === 'stopping') {
        participant.status = statusAfterTurn(participant);
      }
    } catch {
      if (this.rooms.has(cwd, room) && isSameSession()) {
        try {
          await this.closeParticipant(cwd, participant, adapter);
          if (this.rooms.has(cwd, room)) {
            appendEntry(room, { kind: 'notice', text: 'The agent did not finish stopping.' }, { authorLabel: participant.alias, participantId: participant.id, authorHarness: participant.agent });
          }
        } catch {
          if (this.rooms.has(cwd, room)) {
            appendEntry(room, { kind: 'notice', text: 'The app could not confirm that the agent stopped. Check the agent process before starting again.' }, { authorLabel: participant.alias, participantId: participant.id, authorHarness: participant.agent });
          }
        }
        if (this.rooms.has(cwd, room) && isSameSession()) this.markParticipantEnded(room, participant);
      } else {
        await Promise.resolve().then(() => adapter.stop()).catch(() => undefined);
      }
    } finally {
      clearTimeout(timer);
      if (this.rooms.has(cwd, room)) {
        room.queueAfterStopTurnIds.delete(turnId);
        if (isSameSession()) {
          finishEntries(room, participant.id);
          this.settings.takeNextMode(cwd, room, participant);
        }
        if (preservedSeqId) {
          this.turns.finishStep(cwd, room, preservedSeqId, participant.id, turnId);
        }
        this.tryWriteRoomRecord(cwd, room);
        this.publish(cwd, room);
        this.queue.advance(cwd, room);
      }
    }
  }

  private markParticipantEnded(room: ConversationRoom, participant: ParticipantSession): void {
    participant.canReceive = false;
    participant.inFlightTurn = undefined;
    participant.turnId = undefined;
    // It belongs to the session that is over: the next one must not wait for it.
    participant.settingChange = undefined;
    delete participant.pendingModel;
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
    for (const room of this.rooms.of(cwd)) {
      if (room.saveTimer) {
        clearTimeout(room.saveTimer);
        room.saveTimer = undefined;
      }
      if (room.queueResetTimer) {
        clearTimeout(room.queueResetTimer);
        room.queueResetTimer = undefined;
      }
      room.pendingSequence = null;
      for (const participant of room.participants.values()) this.markParticipantEnded(room, participant);
      this.publish(cwd, room);
      void this.closeRoom(cwd, room).catch(() => undefined);
    }
    await Promise.all([...this.closing].filter(([, closing]) => closing.cwd === cwd).map(([close]) => close));
    if (forget) {
      this.outputs.forget(cwd);
      this.testTimes.forget(cwd);
      this.records.cancelPending(cwd);
      await Promise.allSettled([this.records.flush(cwd), this.outputs.flush(cwd)]);
      this.records.forget(cwd);
      this.rooms.forget(cwd);
      this.waitingByWorkspace.delete(cwd);
      for (const key of [...this.roomEventFingerprints.keys()]) {
        if (key.startsWith(`${cwd}\0`)) this.roomEventFingerprints.delete(key);
      }
      this.notify(cwd);
      serverEventBus.emitAppEventCoalesced('conversations', resolveWorkspaceId(cwd), 150);
    }
    this.notifyActivity();
  }

  async whileClosingWorkspace<T>(cwd: string, operation: () => Promise<T>): Promise<T> {
    if (this.ending.has(cwd)) throw new ConversationError('The workspace is closing.', 409);
    this.ending.add(cwd);
    try {
      return await operation();
    } finally {
      this.ending.delete(cwd);
      for (const room of this.rooms.of(cwd)) this.queue.advance(cwd, room);
    }
  }

  private closeParticipant(cwd: string, participant: ParticipantSession, expectedAdapter?: AcpCliAdapter): Promise<void> {
    const adapterToStop = expectedAdapter ?? participant.adapter;
    const matchesParticipant = !expectedAdapter || participant.adapter === expectedAdapter;
    if (!matchesParticipant) {
      const close = Promise.resolve().then(() => adapterToStop?.stop());
      this.closing.set(close, { cwd, session: participant.sessionId && `${participant.agent}:${participant.sessionId}` });
      return close.finally(() => this.closing.delete(close));
    }
    this.tokens.revoke(participant);
    const room = this.rooms.of(cwd).find((each) => each.participants.get(participant.id) === participant);
    if (room && participant.status !== 'ended') {
      this.markParticipantEnded(room, participant);
      this.publish(cwd, room);
    }
    if (!participant.close) {
      const close = Promise.resolve().then(() => adapterToStop?.stop());
      this.closing.set(close, { cwd, session: participant.sessionId && `${participant.agent}:${participant.sessionId}` });
      participant.close = close.finally(() => this.closing.delete(close));
    }
    return participant.close;
  }

  private closeRoom(cwd: string, room: ConversationRoom): Promise<void> {
    if (room.queueResetTimer) {
      clearTimeout(room.queueResetTimer);
      room.queueResetTimer = undefined;
    }
    return Promise.all([...room.participants.values()].map((participant) => this.closeParticipant(cwd, participant)))
      .then(() => undefined);
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    for (const [cwd, room] of this.rooms.all()) {
      if (room.saveTimer) {
        clearTimeout(room.saveTimer);
        room.saveTimer = undefined;
      }
      if (room.queueResetTimer) {
        clearTimeout(room.queueResetTimer);
        room.queueResetTimer = undefined;
      }
      if (room.limitResume) dropLimitResume(room, 'the app was closed');
      else if (!isAnswering(room)) continue;
      this.tryWriteRoomRecord(cwd, room);
    }
    await Promise.allSettled([
      ...this.rooms.all().map(([cwd, room]) => this.closeRoom(cwd, room)),
      ...this.closing.keys(),
    ]);
    await Promise.allSettled([this.records.flush(), this.outputs.flush()]);
    this.notifyActivity();
  }
}
