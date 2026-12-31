/**
 * @module agent/conversation-room
 * One chat in memory: its agents, its messages and what waits, and what can be worked out or changed with nothing but
 * the chat itself. Sending, saving and talking to the agents happen elsewhere.
 */
import { randomUUID } from 'node:crypto';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { AcpCliAdapter } from './AcpCliAdapter.js';
import { askingModeId, editingModeId, parseMentionTargets } from './conversation-room-relay.js';
import { accessRank, isLeftRunning } from './conversation-types.js';
import type {
  AgentMessageDispatchResult, ConversationEntry, ConversationFile, ConversationLimitResume, ConversationLimits,
  ConversationMcpProblem, ConversationModel, ConversationQueued, ConversationRoomSnapshot, ConversationSnapshot,
  ConversationSubagent, PendingAgentHop, RoomAgentRole, RoomAgentTalkMode, RoomContextScope, RoomEntryMeta,
  RoomExchangeState, RoomLeftParticipant, RoomParticipantSnapshot, RoomTurnMode,
} from './conversation-types.js';
import { CHAT_HARNESSES, reportsLimits, type ConversationAgent } from './acp/catalogue.js';
import { stopStep } from './step-clock.js';

const SHORT_CONTEXT_ENTRY_COUNT = 5;
const MAX_SETTLED_HOPS = 20;
const MAX_CHANGED_FILES = 20;

/** A past session to open in the chat: the agent's own id, and the folder it was recorded in (inside the workspace). */
export interface ConversationResume {
  sessionId: string;
  cwd: string;
}

/** Options for adding a participant into a live multi-agent room. */
export interface JoinParticipantOptions {
  agent: ConversationAgent;
  model?: string;
  effort?: string;
  role?: RoomAgentRole;
  contextScope?: RoomContextScope;
  resume?: ConversationResume;
  firstMessage?: string;
  alias?: string;
  reconnectParticipantId?: string;
  /** Whether the agent may edit without asking. Left out: the first agent may, one that reconnects keeps what it had. */
  canEdit?: boolean;
}

/** Options for sending a user message in a room. */
export interface SendMessageOptions {
  targetParticipantIds?: string[];
  turnMode?: RoomTurnMode;
  /** Files already saved in the workspace. They are looked up and checked before anything is sent or queued. */
  files?: readonly Pick<ConversationFile, 'id' | 'name'>[];
}

export interface ParticipantSession {
  id: string;
  alias: string;
  agent: ConversationAgent;
  agentName: string;
  status: ConversationSnapshot['status'];
  role: RoomAgentRole;
  contextScope: RoomContextScope;
  commands: ConversationSnapshot['commands'];
  model: ConversationModel | null;
  effort: ConversationModel | null;
  modeName: string | null;
  mode: ConversationModel | null;
  turnId?: string;
  memoryTokens: number | null;
  memorySize: number | null;
  limits: ConversationLimits | null;
  limitsReported: boolean;
  subagents: Map<string, ConversationSubagent>;
  subagentsReported: boolean;
  mcpProblems?: ConversationMcpProblem[];
  resume?: { sessionId: string };
  sessionId?: string;
  adapter?: AcpCliAdapter;
  turn?: Promise<void>;
  close?: Promise<void>;
  canReceive?: boolean;
  modelConfigId?: string;
  effortConfigId?: string;
  pendingModel?: { configId: string; model: NonNullable<ConversationSnapshot['model']>; effortConfigId?: string; effort: ConversationSnapshot['effort'] };
  /** A new model, effort or mode the agent has not confirmed yet. The agent can begin a turn of its own meanwhile. */
  settingChange?: symbol;
  failedModelChanges: Map<string, { previous: string; notice: { kind: 'notice'; text: string } }>;
  remindedQuestions?: Set<string>;
  deliveredIds: Set<string>;
  lastRosterDigest: string | null;
  selfHistoryRelayBeforeIndex?: number;
  requestedModel?: string;
  requestedEffort?: string;
  explicitModel?: string;
  explicitEffort?: string;
  pendingFirstMessage?: string;
  removing?: boolean;
  /** A mode chosen while the agent works: it only takes a new one between answers. */
  nextMode?: string;
  /** Files this agent changed and the turn it last did so, newest last. */
  changedFiles: Map<string, string>;
  sessionGeneration: number;
  activeToken?: string;
  activeTokenFile?: string;
  turnExchangeId?: string;
  /** The prompt entry ID and own entries currently in flight for rollback on failure/cancel. */
  inFlightTurn?: {
    turnId: string;
    /** Absent when the agent began the turn by itself. */
    userEntryId?: string;
    batchEntryIds: string[];
    rosterDigest: string | null;
    replyStart: number;
  };
  /** When an exact quota reply last stopped this participant, so post-turn quota probes do not clear `status: 'reached'`. */
  quotaReplyReachedAt?: number;
}

interface PendingTurnSequence {
  sequenceId: string;
  userEntryId: string;
  exchangeId: string | undefined;
  activeParticipantId: string | null;
  activeTurnId: string | null;
  text: string;
  files?: ConversationFile[];
  remainingParticipantIds: string[];
  followDefaultOrder: boolean;
}

export interface PendingA2aDelivery {
  exchangeId: string;
  fromParticipantId: string;
  fromLabel: string;
  fromHarness: ConversationAgent;
  fromRole: RoomAgentRole;
  toParticipantId: string;
  toLabel: string;
  message: string;
  approvedByUser?: boolean;
  hopId?: string;
}

export interface ConversationRoom {
  id: string;
  lastAgent: ConversationAgent;
  snapshot: ConversationSnapshot & { agent: ConversationAgent };
  entries: ConversationEntry[];
  entryMeta: RoomEntryMeta[];
  participants: Map<string, ParticipantSession>;
  leftParticipants: RoomLeftParticipant[];
  focusedParticipantId: string | null;
  agentTalkMode: RoomAgentTalkMode;
  turnMode: RoomTurnMode;
  turnOrder: string[];
  /** The agent that takes over when a usage limit stops another one; null until the person chooses one. */
  backupParticipantId?: string | null;
  activeExchange: RoomExchangeState | null;
  pendingHops: PendingAgentHop[];
  processedA2aMessages: Map<string, { fingerprint: string; result: AgentMessageDispatchResult }>;
  pendingA2aQueue: PendingA2aDelivery[];
  queue: ConversationQueued[];
  queuePaused: boolean;
  queueHold: string | null;
  limitResume?: ConversationLimitResume;
  limitResumeTimer?: ReturnType<typeof setTimeout>;
  /** How many times it is being found out whether an agent goes on by itself after its limit. */
  planningResumes?: number;
  /** Takeovers that wait for the chat to be free. Stopping an agent drops them: then the person wants quiet, not more work. */
  waitingHandovers?: Set<symbol>;
  /** The turn whose failure paused the queue, while nothing else has: only then may a takeover let the queue go on. */
  queuePausedByTurn?: string;
  saveTimer?: ReturnType<typeof setTimeout>;
  /** When this chat last continued by itself, so a wrong reset time cannot make it try again and again. */
  limitResumedAt?: number;
  /** Snapshotted targets for queued messages whose caller omitted explicit targetParticipantIds. */
  queueTargets: Map<string, string[]>;
  settledQueueIds: Set<string>;
  /** Looks again whether the limit that queued messages wait for has reset. */
  queueResetTimer?: ReturnType<typeof setTimeout>;
  queueAfterStopTurnIds: Set<string>;
  pendingSequence: PendingTurnSequence | null;
  /** One warning per file and pair of turns, not one per edit. */
  sharedFileNotices: Set<string>;
  /** Preserved primary session id for legacy `<hash>.json` compatibility. */
  primaryParticipantId: string | null;
}

export class ConversationError extends Error {
  constructor(message: string, readonly status: 400 | 401 | 403 | 409, readonly field?: string) {
    super(message);
  }
}

/** A path as the chat shows it: relative to the workspace, or in full when it lies outside. */
function workspaceFile(cwd: string, path: string): string {
  const absolute = resolve(cwd, path);
  const inside = relative(cwd, absolute);
  return (!inside || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside) ? absolute : inside).replaceAll('\\', '/');
}

export function prunePendingHops(room: ConversationRoom): void {
  const waiting = room.pendingHops.filter((hop) => hop.status === 'waiting');
  const settled = room.pendingHops.filter((hop) => hop.status !== 'waiting');
  const keptSettled = settled.length > MAX_SETTLED_HOPS ? settled.slice(-MAX_SETTLED_HOPS) : settled;
  room.pendingHops = [...keptSettled, ...waiting];
}

export function isMultiAgentRoom(room: ConversationRoom): boolean {
  return room.participants.size > 1 || room.leftParticipants.length > 0;
}

function makeAlias(room: ConversationRoom, agent: ConversationAgent, requested?: string): string {
  const taken = new Set<string>();
  for (const participant of room.participants.values()) taken.add(participant.alias.toLowerCase());
  for (const left of room.leftParticipants) taken.add(left.alias.toLowerCase());
  const cleaned = (requested ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  const sanitized = cleaned && cleaned.toLowerCase() !== 'all' ? cleaned : CHAT_HARNESSES[agent].name;
  const base = sanitized.slice(0, 48);
  if (!taken.has(base.toLowerCase())) return base;
  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${base} ${suffix}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

export function seedDeliveredIds(room: ConversationRoom, contextScope: RoomContextScope): Set<string> {
  if (contextScope === 'all') return new Set();
  if (contextScope === 'fresh') return new Set(room.entryMeta.map((meta) => meta.entryId));
  const messageIndices: number[] = [];
  for (let i = 0; i < room.entries.length; i += 1) {
    const entry = room.entries[i];
    if (entry && (entry.kind === 'user' || entry.kind === 'agent')) messageIndices.push(i);
  }
  const keepStart = messageIndices.length > SHORT_CONTEXT_ENTRY_COUNT
    ? messageIndices[messageIndices.length - SHORT_CONTEXT_ENTRY_COUNT]!
    : 0;
  const delivered = new Set<string>();
  for (let i = 0; i < keepStart; i += 1) {
    const meta = room.entryMeta[i];
    if (meta) delivered.add(meta.entryId);
  }
  return delivered;
}

/** What an agent is when its turn ends: a setting it has not confirmed yet still keeps it busy. */
export const statusAfterTurn = (participant: ParticipantSession): 'ready' | 'changing-model' =>
  participant.settingChange ? 'changing-model' : 'ready';

export function appendEntry(
  room: ConversationRoom,
  entry: ConversationEntry,
  meta: Omit<RoomEntryMeta, 'entryId' | 'createdAt'> & { entryId?: string; createdAt?: number },
): RoomEntryMeta {
  const fullMeta: RoomEntryMeta = {
    entryId: meta.entryId ?? randomUUID(),
    createdAt: meta.createdAt ?? Date.now(),
    authorLabel: meta.authorLabel,
    ...(meta.participantId ? { participantId: meta.participantId } : {}),
    ...(meta.authorHarness ? { authorHarness: meta.authorHarness } : {}),
    ...(meta.authorModelLabel ? { authorModelLabel: meta.authorModelLabel } : {}),
    ...(meta.authorRole ? { authorRole: meta.authorRole } : {}),
    ...(meta.targetLabel ? { targetLabel: meta.targetLabel } : {}),
    ...(meta.targetParticipantIds ? { targetParticipantIds: meta.targetParticipantIds } : {}),
    ...(meta.turnModeLabel ? { turnModeLabel: meta.turnModeLabel } : {}),
    ...(meta.exchangeId ? { exchangeId: meta.exchangeId } : {}),
    ...(meta.handover ? { handover: meta.handover } : {}),
    ...(meta.replayed ? { replayed: true as const } : {}),
  };
  const turn = meta.participantId ? room.participants.get(meta.participantId)?.inFlightTurn : undefined;
  if (turn && !turn.userEntryId && !room.entryMeta.slice(turn.replyStart).some((other) => other.ownTurn && other.participantId === meta.participantId)) {
    fullMeta.ownTurn = true;
  }
  room.entries.push(entry);
  room.entryMeta.push(fullMeta);
  return fullMeta;
}

export function spliceEntry(room: ConversationRoom, index: number): void {
  room.entries.splice(index, 1);
  room.entryMeta.splice(index, 1);
  for (const participant of room.participants.values()) {
    if (participant.inFlightTurn && index < participant.inFlightTurn.replyStart) {
      participant.inFlightTurn.replyStart = Math.max(0, participant.inFlightTurn.replyStart - 1);
    }
    for (const sub of participant.subagents.values()) {
      if (sub.anchorEntryIndex > index) {
        sub.anchorEntryIndex = Math.max(0, sub.anchorEntryIndex - 1);
      }
    }
  }
}

export function participantModelLabel(participant: ParticipantSession): string | undefined {
  if (!participant.model) return undefined;
  return participant.model.options.find((option) => option.value === participant.model!.current)?.label
    ?? participant.model.current;
}

function participantSnapshot(participant: ParticipantSession): RoomParticipantSnapshot {
  const asks = participant.mode ? askingModeId(participant.agent, participant.mode.options) : undefined;
  const edits = participant.mode ? editingModeId(participant.agent, participant.mode.options) : undefined;
  const accessModes = { ...(asks ? { asks } : {}), ...(edits ? { edits } : {}) };
  const participantSubagents = [...participant.subagents.values()]
    .sort((a, b) => a.anchorEntryIndex - b.anchorEntryIndex || (a.startedAt ?? 0) - (b.startedAt ?? 0))
    .map((sub) => ({
      ...sub,
      trace: sub.trace.map((entry) => entry.kind === 'activity' ? { ...entry, paths: [...entry.paths] } : { ...entry }),
    }));
  return {
    id: participant.id,
    alias: participant.alias,
    agent: participant.agent,
    agentName: participant.agentName,
    status: participant.status,
    role: participant.role,
    contextScope: participant.contextScope,
    model: participant.model,
    effort: participant.effort,
    mode: participant.mode,
    modeName: participant.modeName,
    ...(participant.turnId ? { turnId: participant.turnId } : {}),
    memoryTokens: participant.memoryTokens,
    memorySize: participant.memorySize,
    limits: participant.limits,
    limitsReported: participant.limitsReported,
    subagentsReported: participant.subagentsReported,
    ...(participantSubagents.length ? { subagents: participantSubagents } : {}),
    commands: participant.commands,
    ...(participant.mcpProblems ? { mcpProblems: participant.mcpProblems } : {}),
    ...(participant.resume ? { resume: participant.resume } : {}),
    ...(accessModes.asks || accessModes.edits ? { accessModes } : {}),
    ...(participant.nextMode && participant.nextMode !== participant.mode?.current ? { nextMode: participant.nextMode } : {}),
    ...(participant.changedFiles.size ? { changedFiles: [...participant.changedFiles.keys()] } : {}),
    ...(participant.pendingFirstMessage ? { pendingFirstMessage: participant.pendingFirstMessage } : {}),
  };
}

export function normalizedTurnOrder(room: ConversationRoom): string[] {
  const ordered: string[] = [];
  const seen = new Set<string>();
  for (const id of room.turnOrder) {
    if (room.participants.has(id) && !seen.has(id)) {
      seen.add(id);
      ordered.push(id);
    }
  }
  for (const id of room.participants.keys()) {
    if (!seen.has(id)) {
      seen.add(id);
      ordered.push(id);
    }
  }
  return ordered;
}

export function buildRoomSnapshot(room: ConversationRoom): ConversationRoomSnapshot {
  return {
    participants: [...room.participants.values()].map((participant) => participantSnapshot(participant)),
    leftParticipants: [...room.leftParticipants],
    focusedParticipantId: room.focusedParticipantId,
    agentTalkMode: room.agentTalkMode,
    turnMode: room.turnMode,
    ...(room.backupParticipantId && room.participants.has(room.backupParticipantId) ? { backupParticipantId: room.backupParticipantId } : {}),
    turnOrder: normalizedTurnOrder(room),
    turnSequence: room.pendingSequence
      ? {
        sequenceId: room.pendingSequence.sequenceId,
        activeParticipantId: room.pendingSequence.activeParticipantId,
        activeTurnId: room.pendingSequence.activeTurnId,
        remainingParticipantIds: [...room.pendingSequence.remainingParticipantIds],
      }
      : null,
    activeExchange: room.activeExchange ? { ...room.activeExchange } : null,
    pendingHops: room.pendingHops.map((hop) => ({ ...hop })),
    entryMeta: [...room.entryMeta],
  };
}

export function focusedParticipant(room: ConversationRoom): ParticipantSession | undefined {
  if (room.focusedParticipantId) {
    const focused = room.participants.get(room.focusedParticipantId);
    if (focused) return focused;
  }
  return room.participants.values().next().value;
}

export function syncSnapshot(room: ConversationRoom): ConversationSnapshot & { agent: ConversationAgent } {
  const focused = focusedParticipant(room);
  if (focused) room.lastAgent = focused.agent;
  const roomSnapshot = buildRoomSnapshot(room);
  const allSubagents = roomSnapshot.participants
    .flatMap((item) => item.subagents ?? [])
    .sort((a, b) => a.anchorEntryIndex - b.anchorEntryIndex || (a.startedAt ?? 0) - (b.startedAt ?? 0));
  const snapshot: ConversationSnapshot & { agent: ConversationAgent } = {
    id: room.id,
    agent: focused?.agent ?? room.lastAgent,
    agentName: focused?.agentName ?? CHAT_HARNESSES[room.lastAgent].name,
    status: focused?.status ?? 'ended',
    entries: room.entries,
    commands: focused?.commands ?? null,
    model: focused?.model ?? null,
    effort: focused?.effort ?? null,
    modeName: focused?.modeName ?? null,
    mode: focused?.mode ?? null,
    ...(focused?.turnId ? { turnId: focused.turnId } : {}),
    memoryTokens: focused?.memoryTokens ?? null,
    memorySize: focused?.memorySize ?? null,
    limits: focused?.limits ?? null,
    limitsReported: focused?.limitsReported ?? false,
    subagentsReported: focused?.subagentsReported ?? false,
    ...(allSubagents.length ? { subagents: allSubagents } : {}),
    queue: room.queue,
    queuePaused: room.queuePaused,
    queueHold: room.queueHold,
    ...(room.limitResume ? { limitResume: { ...room.limitResume } } : {}),
    ...(focused?.resume ? { resume: focused.resume } : {}),
    ...(focused?.mcpProblems ? { mcpProblems: focused.mcpProblems } : {}),
    room: roomSnapshot,
  };
  room.snapshot = snapshot;
  return snapshot;
}

export function isRoomBusy(room: ConversationRoom): boolean {
  if (room.pendingSequence) return true;
  for (const participant of room.participants.values()) {
    if (participant.removing || participant.status === 'working' || participant.status === 'stopping' || participant.status === 'changing-model') {
      return true;
    }
  }
  return false;
}

export function isAnswering(room: ConversationRoom): boolean {
  return [...room.participants.values()].some(({ status }) => status === 'working' || status === 'stopping');
}

export function createParticipant(
  room: ConversationRoom,
  agent: ConversationAgent,
  options: {
    role?: RoomAgentRole;
    contextScope?: RoomContextScope;
    resume?: ConversationResume;
    firstMessage?: string;
    alias?: string;
    model?: string;
    effort?: string;
    explicitModel?: string;
    explicitEffort?: string;
  } = {},
): ParticipantSession {
  const contextScope = options.contextScope ?? 'short';
  const participant: ParticipantSession = {
    id: randomUUID(),
    alias: makeAlias(room, agent, options.alias),
    agent,
    agentName: CHAT_HARNESSES[agent].name,
    status: 'starting',
    role: options.role ?? 'ordinary',
    contextScope,
    commands: null,
    model: null,
    effort: null,
    modeName: null,
    mode: null,
    memoryTokens: null,
    memorySize: null,
    limits: null,
    limitsReported: reportsLimits(agent),
    subagents: new Map(),
    subagentsReported: Boolean(CHAT_HARNESSES[agent].subagentsReported),
    ...(options.resume ? { resume: { sessionId: options.resume.sessionId }, sessionId: options.resume.sessionId } : {}),
    failedModelChanges: new Map(),
    deliveredIds: seedDeliveredIds(room, contextScope),
    lastRosterDigest: null,
    changedFiles: new Map(),
    sessionGeneration: 0,
    ...(options.model ? { requestedModel: options.model } : {}),
    ...(options.effort ? { requestedEffort: options.effort } : {}),
    ...(options.explicitModel ? { explicitModel: options.explicitModel } : {}),
    ...(options.explicitEffort ? { explicitEffort: options.explicitEffort } : {}),
    ...(options.firstMessage?.trim() ? { pendingFirstMessage: options.firstMessage.trim() } : {}),
  };
  return participant;
}

/** A past session opens in the mode it was left in, so a choice made with it has to be set. A new one starts in it. */
export function resumedMode({ agent, resume, canEdit }: JoinParticipantOptions): string | undefined {
  if (!resume || canEdit === undefined) return undefined;
  return canEdit ? editingModeId(agent) : askingModeId(agent);
}

export async function applyInitialConfig(
  room: ConversationRoom,
  participant: ParticipantSession,
  notice: (text: string) => void,
  isStarting: () => boolean = () => true,
): Promise<{ confirmed: boolean; confirmedModel?: string; confirmedEffort?: string }> {
  let confirmed = true;
  let confirmedModel: string | undefined;
  let confirmedEffort: string | undefined;
  if (participant.requestedModel && participant.adapter) {
    const requestedModel = participant.requestedModel;
    const modelOptions = participant.model;
    if (participant.modelConfigId && modelOptions?.options.some((option) => option.value === requestedModel)) {
      if (modelOptions.current === requestedModel) {
        participant.requestedModel = undefined;
        confirmedModel = requestedModel;
      } else {
        const beforeModel = participant.model;
        try {
          await participant.adapter.setConfigOption(participant.modelConfigId, requestedModel);
          if (!isStarting()) return { confirmed: false };
          if (participant.model !== beforeModel && participant.model?.current !== requestedModel) {
            notice(`Couldn't switch ${participant.alias} to ${requestedModel}; using its default model.`);
            confirmed = false;
          } else {
            participant.requestedModel = undefined;
            confirmedModel = requestedModel;
          }
        } catch {
          if (!isStarting()) return { confirmed: false };
          notice(`Couldn't switch ${participant.alias} to ${requestedModel}; using its default model.`);
          confirmed = false;
        }
      }
    } else {
      if (modelOptions) participant.requestedModel = undefined;
      notice(`Requested model ${requestedModel} is not offered by ${participant.alias}.`);
      confirmed = false;
    }
  }
  if (!isStarting()) return { confirmed: false };
  if (participant.requestedEffort && participant.adapter) {
    const requestedEffort = participant.requestedEffort;
    const effortOptions = participant.effort;
    if (participant.effortConfigId && effortOptions?.options.some((option) => option.value === requestedEffort)) {
      if (effortOptions.current === requestedEffort) {
        participant.requestedEffort = undefined;
        confirmedEffort = requestedEffort;
      } else {
        const beforeEffort = participant.effort;
        try {
          await participant.adapter.setConfigOption(participant.effortConfigId, requestedEffort);
          if (!isStarting()) return { confirmed: false };
          if (participant.effort !== beforeEffort && participant.effort?.current !== requestedEffort) {
            notice(`Couldn't set effort ${requestedEffort} for ${participant.alias}; using its default effort.`);
            confirmed = false;
          } else {
            participant.requestedEffort = undefined;
            confirmedEffort = requestedEffort;
          }
        } catch {
          if (!isStarting()) return { confirmed: false };
          notice(`Couldn't set effort ${requestedEffort} for ${participant.alias}; using its default effort.`);
          confirmed = false;
        }
      }
    } else if (room.participants.has(participant.id)) {
      if (participant.model) participant.requestedEffort = undefined;
      notice(`Requested effort ${requestedEffort} is not offered by ${participant.alias}.`);
      confirmed = false;
    }
  }
  return {
    confirmed,
    ...(confirmedModel ? { confirmedModel } : {}),
    ...(confirmedEffort ? { confirmedEffort } : {}),
  };
}

export function resolveSendTargets(
  room: ConversationRoom,
  text: string,
  explicitIds?: string[],
): { targets: ParticipantSession[]; followDefaultOrder: boolean } {
  const present = normalizedTurnOrder(room)
    .map((participantId) => room.participants.get(participantId))
    .filter((participant): participant is ParticipantSession => Boolean(participant && !participant.removing));
  const active = present.filter((participant) => participant.status !== 'ended');
  const mentioned = parseMentionTargets(text, present);
  if (explicitIds?.length) {
    const unique: ParticipantSession[] = [];
    for (const id of explicitIds) {
      const participant = room.participants.get(id);
      if (!participant || participant.removing) {
        throw new ConversationError('One of the selected agents is no longer in the chat.', 409);
      }
      if (!unique.some((existing) => existing.id === participant.id)) unique.push(participant);
    }
    const followDefaultOrder = mentioned.explicitAll
      || (mentioned.participantIds.length === 0
        && unique.length === active.length
        && unique.every((target, index) => target.id === active[index]?.id));
    return { targets: unique, followDefaultOrder };
  }

  if (mentioned.explicitAll) {
    return { targets: active, followDefaultOrder: true };
  }
  if (mentioned.participantIds.length) {
    const targets = mentioned.participantIds
      .map((participantId) => room.participants.get(participantId))
      .filter((participant): participant is ParticipantSession => Boolean(participant && !participant.removing));
    return { targets, followDefaultOrder: false };
  }

  const focused = focusedParticipant(room);
  if (!focused || focused.removing) throw new ConversationError('Add an agent before sending a message.', 409);
  return { targets: [focused], followDefaultOrder: false };
}

/** A stricter mode chosen earlier could not be set: messages that wait do not go out under the looser one before the person decides. */
export function pauseQueueUnderLooserMode(room: ConversationRoom, participant: ParticipantSession, wanted: string): void {
  if (room.queue.length > 0 && accessRank(participant.mode) > accessRank({ current: wanted })) {
    room.queuePaused = true;
    room.queuePausedByTurn = undefined;
  }
}

/** Remembers which files an agent changed, and says so when two agents change the same one at the same time. */
export function noteChangedFiles(cwd: string, room: ConversationRoom, participant: ParticipantSession, paths: readonly string[]): void {
  const turnId = participant.turnId;
  if (!turnId) return;
  for (const path of paths) {
    const file = workspaceFile(cwd, path);
    participant.changedFiles.delete(file);
    participant.changedFiles.set(file, turnId);
    if (participant.changedFiles.size > MAX_CHANGED_FILES) {
      participant.changedFiles.delete(participant.changedFiles.keys().next().value!);
    }
    for (const other of room.participants.values()) {
      if (other.id === participant.id || other.status !== 'working' || !other.turnId || other.changedFiles.get(file) !== other.turnId) continue;
      const key = [...[turnId, other.turnId].sort(), file].join('\n');
      if (room.sharedFileNotices.has(key)) continue;
      room.sharedFileNotices.add(key);
      appendEntry(
        room,
        { kind: 'notice', text: `${other.alias} and ${participant.alias} are both changing ${file} right now. Check that file when they finish.` },
        { authorLabel: 'ContextSpace' },
      );
    }
  }
}

export function queuedItem(room: ConversationRoom, queuedId: string): ConversationQueued {
  const item = room.queue.find((entry) => entry.id === queuedId);
  if (!item) throw new ConversationError('This message is no longer waiting.', 409);
  return item;
}

export function clearLimitResume(room: ConversationRoom): void {
  clearTimeout(room.limitResumeTimer);
  room.limitResumeTimer = undefined;
  room.limitResume = undefined;
}

export function dropLimitResume(room: ConversationRoom, why: string): void {
  const waiting = room.limitResume?.state === 'waiting' && room.limitResume.action === 'continue';
  clearLimitResume(room);
  if (waiting) appendEntry(room, { kind: 'notice', text: `Will not continue at the reset: ${why}.` }, { authorLabel: 'ContextSpace' });
}

export function findOwnedEntry<T extends ConversationEntry>(
  room: ConversationRoom,
  predicate: (entry: ConversationEntry) => entry is T,
): { entry: T; participant: ParticipantSession | undefined } | undefined {
  for (let i = 0; i < room.entries.length; i += 1) {
    const candidate = room.entries[i]!;
    if (predicate(candidate)) {
      const participantId = room.entryMeta[i]?.participantId;
      const participant = participantId ? room.participants.get(participantId) : focusedParticipant(room);
      return { entry: candidate, participant };
    }
  }
  return undefined;
}

export function stopPermissions(room: ConversationRoom, participantId?: string, includeChildSessions = false): void {
  for (let i = 0; i < room.entries.length; i += 1) {
    if (participantId && room.entryMeta[i]?.participantId !== participantId) continue;
    const entry = room.entries[i]!;
    if ((entry.kind === 'permission' || entry.kind === 'question') && entry.status === 'waiting') {
      if (!includeChildSessions && entry.childSessionId) continue;
      entry.status = 'stopped';
    }
  }
}

export function finishSubagents(participant: ParticipantSession): void {
  const now = Date.now();
  for (const sub of participant.subagents.values()) {
    if (sub.status === 'running' || sub.status === 'needs-input') {
      sub.status = 'unknown';
      if (sub.startedAt !== undefined) sub.endedAt = now;
      sub.updatedAt = now;
    }
    for (const entry of sub.trace) if (entry.kind === 'activity') stopStep(entry, now);
  }
}

/** A turn is over, or with `gone` the agent itself, and with it its helpers and the commands it left running. */
export function finishEntries(room: ConversationRoom, participantId?: string, gone = false): void {
  stopPermissions(room, participantId, gone);
  for (let i = 0; i < room.entries.length; i += 1) {
    if (participantId && room.entryMeta[i]?.participantId !== participantId) continue;
    const entry = room.entries[i]!;
    if (entry.kind === 'activity' && (gone || !isLeftRunning(entry))) stopStep(entry);
  }
}
