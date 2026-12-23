import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { AvailableCommand, SessionConfigOption } from '@agentclientprotocol/sdk/unstable';
import { prepareConversationAdapter, type AcpCliAdapter, type AcpActivity, type AcpApprovalRequest, type AcpHistoryEntry, type AcpMcpStatus, type AcpQuestionRequest, type AcpSignInRequest, type AcpSubagentSnapshot } from './AcpCliAdapter.js';
import { summarizeConversation, type ConversationSummary } from './conversation-summary.js';
import { describeQuestion, formatQuestionAnswer, validateQuestionAnswer } from './describe-question.js';
import {
  ConversationFileError, conversationFilesNote, filesFromNote, isConversationFileList, readPromptPictures,
  resolveConversationFiles, saveAgentPicture,
} from './conversation-files.js';
import { classifyConversationCommands, readWorkspaceSkillDescriptions } from './conversation-commands.js';
import {
  NOTE_END,
  NOTE_START,
  askingModeId,
  bucketPercent,
  buildRoomDeltaNote,
  buildRoomRosterNote,
  coarsenLimits,
  editingModeId,
  formatAuthorLabel,
  parseMentionTargets,
  recipientLimitNote,
  stripContextSpaceEnvelopes,
} from './conversation-room-relay.js';
import { accessRank, agentAccess, joinFiles, waitingPrompts } from './conversation-types.js';
import type {
  AgentMessageDispatchResult,
  ConversationEntry,
  ConversationFile,
  ConversationLimitResume,
  ConversationLimits,
  ConversationMcpProblem,
  ConversationModel,
  ConversationPermission,
  ConversationQuestion,
  ConversationQueued,
  ConversationRoomSnapshot,
  ConversationSignIn,
  ConversationSnapshot,
  ConversationSubagent,
  PendingAgentHop,
  RoomAgentRole,
  RoomAgentsListing,
  RoomAgentTalkMode,
  RoomContextScope,
  RoomEntryMeta,
  RoomExchangeState,
  RoomLeftParticipant,
  RoomParticipantSnapshot,
  RoomTurnMode,
} from './conversation-types.js';
import { CONTINUE_MESSAGE, resumeStep, RESUME_MISSED_MS } from './limit-resume.js';
import { limitAttention, newestLimits } from './usage-limits.js';
import { CHAT_HARNESSES, isConversationAgent, reportsLimits, type ConversationAgent } from './acp/catalogue.js';
import { isContextSpaceSessionServer } from './acp-mcp-config.js';
import { MCP_ROOM_TOKEN_FILE_ENV, MCP_ROOM_URL_ENV } from '../utils/constants.js';

const CANCEL_TIMEOUT = 5_000;
const NOTE_WAIT_MS = 500;
const MAX_REMINDED = 10;
const MAX_QUEUED = 10;
const SHORT_CONTEXT_ENTRY_COUNT = 5;
const ROOM_RECORD_VERSION = 1;
/**
 * How long new words of an answer may wait to be saved. Closing the desktop app ends its server at once, so an answer
 * that is only saved at its end would be lost with the question.
 */
const SAVE_ANSWER_EVERY_MS = 5_000;
const DEFAULT_A2A_HOP_LIMIT = 3;
const MAX_A2A_DEDUPE_ENTRIES = 500;
const MAX_A2A_MESSAGE_LENGTH = 100_000;
const MAX_WAITING_HOPS = 20;
const MAX_SETTLED_HOPS = 20;
const MAX_CHANGED_FILES = 20;
const FILE_CHANGE_TOOLS: ReadonlySet<string> = new Set(['edit', 'delete', 'move']);
const MESSAGE_ID_PATTERN = /^[\w-]{1,128}$/;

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

interface ParticipantSession {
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
  failedModelChanges: Map<string, { previous: string; notice: { kind: 'notice'; text: string } }>;
  remindedQuestions?: Set<string>;
  deliveredIds: Set<string>;
  lastRosterDigest: string | null;
  selfHistoryRelayBeforeIndex?: number;
  requestedModel?: string;
  requestedEffort?: string;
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
    userEntryId: string;
    batchEntryIds: string[];
    rosterDigest: string | null;
    replyStart: number;
  };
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

interface PendingA2aDelivery {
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

interface ConversationRoom {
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
  activeExchange: RoomExchangeState | null;
  pendingHops: PendingAgentHop[];
  processedA2aMessages: Map<string, { fingerprint: string; result: AgentMessageDispatchResult }>;
  pendingA2aQueue: PendingA2aDelivery[];
  queue: ConversationQueued[];
  queuePaused: boolean;
  queueHold: string | null;
  limitResume?: ConversationLimitResume;
  limitResumeTimer?: ReturnType<typeof setTimeout>;
  saveTimer?: ReturnType<typeof setTimeout>;
  /** When this chat last continued by itself, so a wrong reset time cannot make it try again and again. */
  limitResumedAt?: number;
  /** Snapshotted targets for queued messages whose caller omitted explicit targetParticipantIds. */
  queueTargets: Map<string, string[]>;
  settledQueueIds: Set<string>;
  queueAfterStopTurnIds: Set<string>;
  pendingSequence: PendingTurnSequence | null;
  /** One warning per file and pair of turns, not one per edit. */
  sharedFileNotices: Set<string>;
  /** Preserved primary session id for legacy `<hash>.json` compatibility. */
  primaryParticipantId: string | null;
}

interface PersistedParticipantRecord {
  id: string;
  alias: string;
  agent: ConversationAgent;
  role: RoomAgentRole;
  contextScope: RoomContextScope;
  sessionId?: string;
  model: ConversationModel | null;
  effort: ConversationModel | null;
  modeName: string | null;
  mode: ConversationModel | null;
  nextMode?: string;
  memoryTokens: number | null;
  memorySize: number | null;
  limits: ConversationLimits | null;
  limitsReported: boolean;
  deliveredIds: string[];
  lastRosterDigest: string | null;
  pendingFirstMessage?: string;
}

interface PersistedRoomRecord {
  version: number;
  id: string;
  lastAgent: ConversationAgent;
  primaryParticipantId: string | null;
  focusedParticipantId: string | null;
  agentTalkMode: RoomAgentTalkMode;
  turnMode: RoomTurnMode;
  turnOrder?: string[];
  activeExchange: RoomExchangeState | null;
  pendingHops: PendingAgentHop[];
  queue?: ConversationQueued[];
  queuePaused?: boolean;
  queueHold?: string | null;
  queueTargets?: Record<string, string[]>;
  participants: PersistedParticipantRecord[];
  leftParticipants: RoomLeftParticipant[];
  entries: ConversationEntry[];
  entryMeta: RoomEntryMeta[];
}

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

function filesOf(entry: ConversationEntry | undefined): ConversationFile[] | undefined {
  return entry?.kind === 'activity' ? entry.files : undefined;
}

/**
 * A replayed message shows as the person wrote it. Every note in the app's own envelope is cut, also one still
 * arriving at the end, and also when the agent replays two turns as one; a bare tag the person typed stays.
 */
export function withoutNotes(text: string): string {
  return stripContextSpaceEnvelopes(text);
}

/** Flushes the bytes before the rename: otherwise a power cut can leave the new name on an empty or zero-filled file. */
function replaceFileSynced(temporary: string, target: string, data: string): void {
  const file = openSync(temporary, 'w', 0o600);
  try {
    writeFileSync(file, data);
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
  renameSync(temporary, target);
}

export class ConversationError extends Error {
  constructor(message: string, readonly status: 400 | 401 | 403 | 409, readonly field?: string) {
    super(message);
  }
}

export class ModelChangeError extends Error {
  readonly status = 502;
}

/** The words of an MCP status message, without the quote and bold marks the bridge wraps them in. */
export function mcpDetail(text: string): string {
  return text.split(/\r?\n/).map((line) => line.replace(/^\s*>\s?/, '')).join(' ')
    .replace(/\*\*/g, '').replace(/\s+/g, ' ').trim().slice(0, 300);
}

function isRoomRole(value: unknown): value is RoomAgentRole {
  return value === 'ordinary' || value === 'builder' || value === 'reviewer' || value === 'architect';
}

function isRoomContextScope(value: unknown): value is RoomContextScope {
  return value === 'short' || value === 'all' || value === 'fresh';
}

function isRoomAgentTalkMode(value: unknown): value is RoomAgentTalkMode {
  return value === 'auto' || value === 'ask' || value === 'off';
}

function isRoomTurnMode(value: unknown): value is RoomTurnMode {
  return value === 'turns' || value === 'parallel';
}

/** A path as the chat shows it: relative to the workspace, or in full when it lies outside. */
function workspaceFile(cwd: string, path: string): string {
  const absolute = resolve(cwd, path);
  const inside = relative(cwd, absolute);
  return (!inside || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside) ? absolute : inside).replaceAll('\\', '/');
}

/** A step's clock: it starts when the step does (time spent waiting for its turn or an answer is not counted) and stops with it. */
function stepTimes(before: ConversationEntry | undefined, status: AcpActivity['status'], now = Date.now()): { startedAt: number; endedAt?: number } {
  const known = before?.kind === 'activity' ? before : undefined;
  const begins = known?.status === 'pending' && status === 'in_progress';
  const startedAt = begins ? now : known?.startedAt ?? now;
  return status === 'completed' || status === 'failed' ? { startedAt, endedAt: known?.endedAt ?? now } : { startedAt };
}

function isValidPersistedEntry(entry: unknown): entry is ConversationEntry {
  if (!entry || typeof entry !== 'object') return false;
  const candidate = entry as Record<string, unknown>;
  const kind = candidate.kind;
  if (kind === 'user' || kind === 'agent' || kind === 'notice') {
    return typeof candidate.text === 'string' && (candidate.files === undefined || isConversationFileList(candidate.files));
  }
  if (kind === 'activity') {
    return typeof candidate.id === 'string'
      && typeof candidate.title === 'string'
      && typeof candidate.status === 'string'
      && Array.isArray(candidate.paths)
      && candidate.paths.every((p) => typeof p === 'string');
  }
  if (kind === 'permission' || kind === 'question' || kind === 'sign-in') {
    return typeof candidate.requestId === 'string' && typeof candidate.status === 'string';
  }
  return false;
}

/** Whatever was still open when the chat was saved ended with the app: nothing runs in a saved chat. */
function endedEntry(entry: ConversationEntry): ConversationEntry {
  switch (entry.kind) {
    case 'sign-in': {
      const { url: _url, ...rest } = entry;
      return entry.status === 'waiting' || entry.status === 'opened' ? { ...rest, status: 'stopped' } : rest;
    }
    case 'activity':
      // As when it is stopped live: a step that never got its turn has no time.
      if (entry.status === 'pending') {
        const { startedAt: _startedAt, ...rest } = entry;
        return { ...rest, status: 'stopped' };
      }
      return entry.status === 'in_progress' ? { ...entry, status: 'stopped' } : entry;
    case 'permission':
    case 'question':
      return entry.status === 'waiting' ? { ...entry, status: 'stopped' } : entry;
    default:
      return entry;
  }
}

function isValidPersistedMeta(meta: unknown): meta is RoomEntryMeta {
  if (!meta || typeof meta !== 'object') return false;
  const item = meta as { entryId?: unknown; authorLabel?: unknown };
  return typeof item.entryId === 'string' && typeof item.authorLabel === 'string';
}

export class Conversations {
  private readonly rooms = new Map<string, ConversationRoom>();
  private readonly roomTokens = new Map<string, { cwd: string; roomId: string; participantId: string; sessionGeneration: number }>();
  private readonly listeners = new Map<string, Set<() => void>>();
  /** The last summary read from a saved chat, with the size and time of the files it came from. */
  private readonly savedSummaries = new Map<string, { files: string; summary: ConversationSummary | null }>();
  private readonly closing = new Map<Promise<void>, string>();
  private readonly ending = new Set<string>();
  private readonly knownAgentConfig = new Map<ConversationAgent, { model?: ConversationModel; effort?: ConversationModel }>();
  private roomBrokerUrl: string | null = null;
  private disposed = false;

  getKnownAgentConfig(agent: ConversationAgent): { model?: ConversationModel; effort?: ConversationModel } | undefined {
    const cached = this.knownAgentConfig.get(agent);
    if (!cached) return undefined;
    return {
      ...(cached.model ? { model: { current: cached.model.current, options: cached.model.options.map((option) => ({ ...option })) } } : {}),
      ...(cached.effort ? { effort: { current: cached.effort.current, options: cached.effort.options.map((option) => ({ ...option })) } } : {}),
    };
  }

  setRoomBrokerUrl(url: string | null): void {
    this.roomBrokerUrl = url ? url.replace(/\/+$/, '') : null;
  }

  private issueParticipantToken(cwd: string, room: ConversationRoom, participant: ParticipantSession): string {
    this.revokeParticipantToken(participant);
    participant.sessionGeneration += 1;
    const token = randomBytes(32).toString('hex');
    const tokenDir = this.recordsDir
      ? join(this.recordsDir(), 'tokens')
      : join(tmpdir(), 'ctxspace-room-tokens');
    mkdirSync(tokenDir, { recursive: true, mode: 0o700 });
    const tokenFile = join(tokenDir, `${randomUUID()}.tok`);
    writeFileSync(tokenFile, token, { mode: 0o600 });
    participant.activeToken = token;
    participant.activeTokenFile = tokenFile;
    this.roomTokens.set(token, {
      cwd,
      roomId: room.id,
      participantId: participant.id,
      sessionGeneration: participant.sessionGeneration,
    });
    return tokenFile;
  }

  private revokeParticipantToken(participant: ParticipantSession): void {
    if (participant.activeToken) {
      this.roomTokens.delete(participant.activeToken);
      participant.activeToken = undefined;
    }
    if (participant.activeTokenFile) {
      rmSync(participant.activeTokenFile, { force: true });
      participant.activeTokenFile = undefined;
    }
  }

  private prunePendingHops(room: ConversationRoom): void {
    const waiting = room.pendingHops.filter((hop) => hop.status === 'waiting');
    const settled = room.pendingHops.filter((hop) => hop.status !== 'waiting');
    const keptSettled = settled.length > MAX_SETTLED_HOPS ? settled.slice(-MAX_SETTLED_HOPS) : settled;
    room.pendingHops = [...keptSettled, ...waiting];
  }

  private authenticateRoomToken(token: string): { cwd: string; room: ConversationRoom; participant: ParticipantSession } {
    const binding = this.roomTokens.get(token);
    if (!binding) throw new ConversationError('Invalid or expired room token.', 401);
    const room = this.rooms.get(binding.cwd);
    if (!room || room.id !== binding.roomId || this.ending.has(binding.cwd)) {
      throw new ConversationError('Invalid or expired room token.', 401);
    }
    const participant = room.participants.get(binding.participantId);
    if (!participant || participant.removing || participant.status === 'ended' || participant.sessionGeneration !== binding.sessionGeneration) {
      throw new ConversationError('Invalid or expired room token.', 401);
    }
    return { cwd: binding.cwd, room, participant };
  }

  private recordA2aDedupe(room: ConversationRoom, key: string, fingerprint: string, result: AgentMessageDispatchResult): void {
    room.processedA2aMessages.set(key, { fingerprint, result });
    if (room.processedA2aMessages.size > MAX_A2A_DEDUPE_ENTRIES) {
      const oldest = room.processedA2aMessages.keys().next().value;
      if (oldest !== undefined) room.processedA2aMessages.delete(oldest);
    }
  }

  listRoomAgentsForToken(token: string): RoomAgentsListing {
    const { room, participant: caller } = this.authenticateRoomToken(token);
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

  dispatchAgentMessageForToken(
    token: string,
    input: { to: string; message: string; messageId: string },
  ): AgentMessageDispatchResult {
    const { cwd, room, participant: caller } = this.authenticateRoomToken(token);
    const to = typeof input.to === 'string' ? input.to.trim() : '';
    const message = typeof input.message === 'string' ? input.message.trim() : '';
    const messageId = typeof input.messageId === 'string' ? input.messageId : '';

    if (!to) throw new ConversationError('Specify a recipient agent alias, ID, or "all".', 400);
    if (!message || message.length > MAX_A2A_MESSAGE_LENGTH) {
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
      hopLimit: DEFAULT_A2A_HOP_LIMIT,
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
        });
      }
      this.prunePendingHops(room);
      const result: AgentMessageDispatchResult = {
        status: 'awaiting_approval',
        exchangeId: exchange.exchangeId,
        hop: exchange.hopsUsed,
        hopsRemaining: Math.max(0, exchange.hopLimit - exchange.hopsUsed),
        recipients: recipients.map((recipient) => ({ id: recipient.id, alias: recipient.alias })),
        hopIds,
        ...limitNote,
      };
      this.recordA2aDedupe(room, dedupeKey, fingerprint, result);
      try {
        this.writeRoomRecord(cwd, room);
      } catch (error) {
        rollback();
        throw error;
      }
      this.publish(cwd);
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
        });
      }
      this.prunePendingHops(room);
      if (!wasPaused) {
        this.appendEntry(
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
      this.recordA2aDedupe(room, dedupeKey, fingerprint, result);
      try {
        this.writeRoomRecord(cwd, room);
      } catch (error) {
        rollback();
        throw error;
      }
      this.publish(cwd);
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
    this.recordA2aDedupe(room, dedupeKey, fingerprint, result);
    try {
      this.writeRoomRecord(cwd, room);
    } catch (error) {
      rollback();
      throw error;
    }
    this.publish(cwd);
    setImmediate(() => this.pumpA2aQueue(cwd, room));
    return result;
  }

  private pumpA2aQueue(cwd: string, room: ConversationRoom): void {
    if (this.rooms.get(cwd) !== room || this.ending.has(cwd) || !room.pendingA2aQueue.length) return;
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
        const sourceMeta = this.appendEntry(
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
        this.startParticipantTurn(cwd, room, recipient, prompt, sourceMeta.entryId, undefined);
        dispatched = true;
      } else {
        remaining.push(delivery);
      }
    }

    room.pendingA2aQueue = remaining;
    if (deliveredHopUpdated) this.tryWriteRoomRecord(cwd, room);
    if (dispatched) this.publish(cwd);
  }

  answerAgentHop(cwd: string, roomId: string, hopId: string, decision: 'allow' | 'deny'): void {
    const room = this.requireRoom(cwd, roomId);
    const hop = room.pendingHops.find((candidate) => candidate.hopId === hopId);
    if (!hop || hop.status !== 'waiting' || room.agentTalkMode === 'off'
      || !room.activeExchange || hop.exchangeId !== room.activeExchange.exchangeId) {
      throw new ConversationError('This agent-to-agent message is no longer waiting for approval.', 409);
    }
    const sender = room.participants.get(hop.fromParticipantId);
    const recipient = room.participants.get(hop.toParticipantId);
    if (!sender || sender.removing || sender.status === 'ended') {
      hop.status = 'cancelled';
      this.prunePendingHops(room);
      this.writeRoomRecord(cwd, room);
      this.publish(cwd);
      throw new ConversationError('The sending agent is no longer active in this room.', 409);
    }
    if (!recipient || recipient.removing || recipient.status === 'ended') {
      hop.status = 'cancelled';
      this.prunePendingHops(room);
      this.writeRoomRecord(cwd, room);
      this.publish(cwd);
      throw new ConversationError('The target agent is no longer active in this room.', 409);
    }
    if (decision === 'deny') {
      hop.status = 'denied';
      this.prunePendingHops(room);
      this.writeRoomRecord(cwd, room);
      this.publish(cwd);
      return;
    }
    const exchange = room.activeExchange;
    if (exchange.hopsUsed + 1 > exchange.hopLimit) {
      exchange.paused = true;
      hop.reason = 'hop-limit';
      try {
        this.writeRoomRecord(cwd, room);
      } catch {
        // Keep paused state in memory so Continue (+3) can unblock Ask mode cleanly.
      }
      this.publish(cwd);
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
    this.prunePendingHops(room);
    try {
      this.writeRoomRecord(cwd, room);
    } catch (error) {
      hop.status = prevStatus;
      exchange.hopsUsed = prevHopsUsed;
      room.pendingA2aQueue = prevQueue;
      room.pendingHops = prevPendingHops;
      throw error;
    }
    this.publish(cwd);
    setImmediate(() => this.pumpA2aQueue(cwd, room));
  }

  continueAgentTalk(cwd: string, roomId: string, extraHops = DEFAULT_A2A_HOP_LIMIT): void {
    const room = this.requireRoom(cwd, roomId);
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

    this.prunePendingHops(room);
    try {
      this.writeRoomRecord(cwd, room);
    } catch (error) {
      room.activeExchange = prevExchange;
      room.pendingHops = prevPendingHops;
      room.pendingA2aQueue = prevQueue;
      throw error;
    }
    this.publish(cwd);
    if (promoted) setImmediate(() => this.pumpA2aQueue(cwd, room));
  }

  constructor(
    private readonly makeAdapter: (agent: ConversationAgent) => AcpCliAdapter | Promise<AcpCliAdapter> = prepareConversationAdapter,
    private readonly cancelTimeout = CANCEL_TIMEOUT,
    private readonly recordsDir?: () => string,
    private readonly openQuestions?: (cwd: string) => Promise<readonly OpenQuestion[]>,
    /** The person's "Always continue" setting, read when a limit stops an agent. */
    private readonly alwaysContinue?: () => Promise<boolean>,
  ) {}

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

  private isMultiAgentRoom(room: ConversationRoom): boolean {
    return room.participants.size > 1 || room.leftParticipants.length > 0;
  }

  private makeAlias(room: ConversationRoom, agent: ConversationAgent, requested?: string): string {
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

  private seedDeliveredIds(room: ConversationRoom, contextScope: RoomContextScope): Set<string> {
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

  private appendEntry(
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
    };
    room.entries.push(entry);
    room.entryMeta.push(fullMeta);
    return fullMeta;
  }

  private spliceEntry(room: ConversationRoom, index: number): void {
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

  private participantModelLabel(participant: ParticipantSession): string | undefined {
    if (!participant.model) return undefined;
    return participant.model.options.find((option) => option.value === participant.model!.current)?.label
      ?? participant.model.current;
  }

  private cacheAgentConfig(
    agent: ConversationAgent,
    model: ConversationModel | null,
    effort: ConversationModel | null,
  ): void {
    if (!model && !effort) {
      this.knownAgentConfig.delete(agent);
      return;
    }
    this.knownAgentConfig.set(agent, {
      ...(model ? { model: { current: model.current, options: model.options.map((option) => ({ ...option })) } } : {}),
      ...(effort ? { effort: { current: effort.current, options: effort.options.map((option) => ({ ...option })) } } : {}),
    });
  }

  private participantSnapshot(participant: ParticipantSession): RoomParticipantSnapshot {
    const asks = participant.mode ? askingModeId(participant.agent, participant.mode.options) : undefined;
    const edits = participant.mode ? editingModeId(participant.agent, participant.mode.options) : undefined;
    const accessModes = { ...(asks ? { asks } : {}), ...(edits ? { edits } : {}) };
    const participantSubagents = [...participant.subagents.values()]
      .sort((a, b) => a.anchorEntryIndex - b.anchorEntryIndex || a.startedAt - b.startedAt)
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

  private normalizedTurnOrder(room: ConversationRoom): string[] {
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

  private buildRoomSnapshot(room: ConversationRoom): ConversationRoomSnapshot {
    return {
      participants: [...room.participants.values()].map((participant) => this.participantSnapshot(participant)),
      leftParticipants: [...room.leftParticipants],
      focusedParticipantId: room.focusedParticipantId,
      agentTalkMode: room.agentTalkMode,
      turnMode: room.turnMode,
      turnOrder: this.normalizedTurnOrder(room),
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

  private focusedParticipant(room: ConversationRoom): ParticipantSession | undefined {
    if (room.focusedParticipantId) {
      const focused = room.participants.get(room.focusedParticipantId);
      if (focused) return focused;
    }
    return room.participants.values().next().value;
  }

  private syncSnapshot(room: ConversationRoom): ConversationSnapshot & { agent: ConversationAgent } {
    const focused = this.focusedParticipant(room);
    if (focused) room.lastAgent = focused.agent;
    const roomSnapshot = this.buildRoomSnapshot(room);
    const allSubagents = roomSnapshot.participants
      .flatMap((item) => item.subagents ?? [])
      .sort((a, b) => a.anchorEntryIndex - b.anchorEntryIndex || a.startedAt - b.startedAt);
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

  private readLegacyRecordId(cwd: string): string | null | undefined {
    const record = this.recordPath(cwd);
    if (!record) return undefined;
    try {
      const parsed = JSON.parse(readFileSync(record, 'utf8')) as { id?: unknown };
      return typeof parsed?.id === 'string' ? parsed.id : null;
    } catch (error) {
      // A damaged pointer says nothing about which conversation is current, so an intact room record still counts.
      return error instanceof SyntaxError ? undefined : null;
    }
  }

  private recoverPersistedHops(
    rawHops: unknown,
    rawExchange: RoomExchangeState | null | undefined,
    cancelWaiting: boolean,
  ): { activeExchange: RoomExchangeState | null; pendingHops: PendingAgentHop[] } {
    const activeExchange = rawExchange ? { ...rawExchange, paused: false } : null;
    if (!Array.isArray(rawHops)) return { activeExchange, pendingHops: [] };
    const pendingHops = (rawHops as PendingAgentHop[]).map((hop) => {
      if (hop.status === 'allowed' && !hop.delivered && activeExchange && hop.exchangeId === activeExchange.exchangeId) {
        activeExchange.hopsUsed = Math.max(0, activeExchange.hopsUsed - 1);
        return { ...hop, status: 'waiting' as const, reason: hop.reason ?? 'ask' as const };
      }
      if (cancelWaiting && hop.status === 'waiting') {
        return { ...hop, status: 'cancelled' as const };
      }
      return hop;
    });
    return { activeExchange, pendingHops };
  }

  private getRoomSnapshotFromRecord(cwd: string): ConversationSnapshot | null {
    const roomRecord = this.roomRecordPath(cwd);
    if (roomRecord) {
      try {
        const parsed = JSON.parse(readFileSync(roomRecord, 'utf8')) as Partial<PersistedRoomRecord>;
        const legacyId = this.readLegacyRecordId(cwd);
        const matchesLegacy = legacyId === undefined || legacyId === parsed?.id;
        if (matchesLegacy && parsed?.version === ROOM_RECORD_VERSION && typeof parsed.id === 'string' && Array.isArray(parsed.participants)) {
          const lastAgent: ConversationAgent = isConversationAgent(parsed.lastAgent) ? parsed.lastAgent : 'claude';
          const participants: RoomParticipantSnapshot[] = parsed.participants
            .filter((item): item is PersistedParticipantRecord => Boolean(item && typeof item.id === 'string' && isConversationAgent(item.agent)))
            .map((item) => ({
              id: item.id,
              alias: typeof item.alias === 'string' && item.alias ? item.alias : CHAT_HARNESSES[item.agent].name,
              agent: item.agent,
              agentName: CHAT_HARNESSES[item.agent].name,
              status: 'ended',
              role: isRoomRole(item.role) ? item.role : 'ordinary',
              contextScope: isRoomContextScope(item.contextScope) ? item.contextScope : 'all',
              model: item.model ?? null,
              effort: item.effort ?? null,
              mode: item.mode ?? null,
              modeName: item.modeName ?? null,
              memoryTokens: item.memoryTokens ?? null,
              memorySize: item.memorySize ?? null,
              limits: item.limits ?? null,
              limitsReported: reportsLimits(item.agent),
              subagentsReported: Boolean(CHAT_HARNESSES[item.agent].subagentsReported),
              commands: null,
              ...(typeof item.nextMode === 'string' && item.nextMode !== item.mode?.current ? { nextMode: item.nextMode } : {}),
              ...(typeof item.pendingFirstMessage === 'string' && item.pendingFirstMessage ? { pendingFirstMessage: item.pendingFirstMessage } : {}),
            }));
          const rawEntries = parsed.entries;
          const rawMeta = parsed.entryMeta;
          const validEntries = Array.isArray(rawEntries) && rawEntries.every(isValidPersistedEntry)
            && Array.isArray(rawMeta) && rawMeta.every(isValidPersistedMeta)
            && rawEntries.length === rawMeta.length;
          if (validEntries) {
            const entries = rawEntries.map(endedEntry);
            const entryMeta = rawMeta;
            const focusedId = typeof parsed.focusedParticipantId === 'string' && participants.some((p) => p.id === parsed.focusedParticipantId)
              ? parsed.focusedParticipantId
              : (participants[0]?.id ?? null);
            const focused = participants.find((p) => p.id === focusedId);
            const recovered = this.recoverPersistedHops(parsed.pendingHops, parsed.activeExchange, false);
            return {
              id: parsed.id,
              agent: focused?.agent ?? lastAgent,
              agentName: focused?.agentName ?? CHAT_HARNESSES[lastAgent].name,
              status: 'ended',
              entries,
              commands: null,
              model: focused?.model ?? null,
              effort: focused?.effort ?? null,
              modeName: focused?.modeName ?? null,
              mode: focused?.mode ?? null,
              memoryTokens: focused?.memoryTokens ?? null,
              memorySize: focused?.memorySize ?? null,
              limits: focused?.limits ?? null,
              limitsReported: focused?.limitsReported ?? reportsLimits(lastAgent),
              subagentsReported: focused?.subagentsReported ?? Boolean(CHAT_HARNESSES[lastAgent].subagentsReported),
              queue: Array.isArray(parsed.queue) ? parsed.queue : [],
              queuePaused: Boolean(parsed.queuePaused),
              queueHold: typeof parsed.queueHold === 'string' ? parsed.queueHold : null,
              room: {
                participants,
                leftParticipants: Array.isArray(parsed.leftParticipants) ? parsed.leftParticipants : [],
                focusedParticipantId: focusedId,
                agentTalkMode: isRoomAgentTalkMode(parsed.agentTalkMode) ? parsed.agentTalkMode : 'auto',
                turnMode: isRoomTurnMode(parsed.turnMode) ? parsed.turnMode : 'turns',
                activeExchange: recovered.activeExchange,
                pendingHops: recovered.pendingHops,
                entryMeta,
              },
            };
          }
        }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
      }
    }

    const record = this.recordPath(cwd);
    if (!record) return null;
    try {
      const { id, agent } = JSON.parse(readFileSync(record, 'utf8'));
      if (typeof id === 'string' && isConversationAgent(agent)) {
        return {
          id,
          agent,
          agentName: CHAT_HARNESSES[agent].name,
          status: 'ended',
          entries: [],
          commands: null,
          model: null,
          effort: null,
          modeName: null,
          mode: null,
          memoryTokens: null,
          memorySize: null,
          queue: [],
          queuePaused: false,
          queueHold: null,
          limits: null,
          limitsReported: reportsLimits(agent),
        };
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    }
    return null;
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
    return this.getRoomSnapshotFromRecord(cwd);
  }

  /**
   * What a list says about the workspace's chat. A chat that is not live is read from its record once, and again only
   * when the record's files change: a list asks for every workspace in it, every few seconds.
   */
  summary(cwd: string): ConversationSummary | null {
    const live = this.rooms.get(cwd);
    if (live) return summarizeConversation(live.snapshot);
    const files = [this.roomRecordPath(cwd), this.recordPath(cwd)].map((file) => {
      const stat = file && statSync(file, { throwIfNoEntry: false });
      return stat ? `${stat.size}:${stat.mtimeMs}` : '-';
    }).join('|');
    const known = this.savedSummaries.get(cwd);
    if (known?.files === files) return known.summary;
    const saved = this.getRoomSnapshotFromRecord(cwd);
    const summary = saved && summarizeConversation(saved);
    this.savedSummaries.set(cwd, { files, summary });
    return summary;
  }

  private recordPath(cwd: string): string | undefined {
    return this.recordsDir && join(this.recordsDir(), createHash('sha256').update(cwd).digest('hex') + '.json');
  }

  private roomRecordPath(cwd: string): string | undefined {
    return this.recordsDir && join(this.recordsDir(), 'rooms', createHash('sha256').update(cwd).digest('hex') + '.json');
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
      this.syncSnapshot(room);
      if (this.isAnswering(room)) this.saveSoon(cwd, room);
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

  private isRoomBusy(room: ConversationRoom): boolean {
    if (room.pendingSequence) return true;
    for (const participant of room.participants.values()) {
      if (participant.removing || participant.status === 'working' || participant.status === 'stopping' || participant.status === 'changing-model') {
        return true;
      }
    }
    return false;
  }

  private isAnswering(room: ConversationRoom): boolean {
    return [...room.participants.values()].some(({ status }) => status === 'working' || status === 'stopping');
  }

  private saveSoon(cwd: string, room: ConversationRoom): void {
    room.saveTimer ??= setTimeout(() => {
      room.saveTimer = undefined;
      if (this.rooms.get(cwd) !== room || !this.isAnswering(room)) return;
      try {
        this.writeRoomRecord(cwd, room);
      } catch {
        // The end of the answer saves again, and tells the person when that fails too.
      }
    }, SAVE_ANSWER_EVERY_MS).unref();
  }

  private hydrateRoomFromRecord(cwd: string, roomId: string): ConversationRoom | null {
    const roomRecord = this.roomRecordPath(cwd);
    if (!roomRecord) return null;
    try {
      const parsed = JSON.parse(readFileSync(roomRecord, 'utf8')) as Partial<PersistedRoomRecord>;
      const legacyId = this.readLegacyRecordId(cwd);
      if (legacyId !== undefined && legacyId !== parsed?.id) return null;
      if (parsed?.version !== ROOM_RECORD_VERSION || parsed.id !== roomId || !Array.isArray(parsed.participants)) {
        return null;
      }
      const lastAgent: ConversationAgent = isConversationAgent(parsed.lastAgent) ? parsed.lastAgent : 'claude';
      const participants = new Map<string, ParticipantSession>();
      for (const item of parsed.participants) {
        if (!item || typeof item.id !== 'string' || !isConversationAgent(item.agent)) continue;
        const participant: ParticipantSession = {
          id: item.id,
          alias: typeof item.alias === 'string' && item.alias ? item.alias : CHAT_HARNESSES[item.agent].name,
          agent: item.agent,
          agentName: CHAT_HARNESSES[item.agent].name,
          status: 'ended',
          role: isRoomRole(item.role) ? item.role : 'ordinary',
          contextScope: isRoomContextScope(item.contextScope) ? item.contextScope : 'short',
          commands: null,
          model: item.model ?? null,
          effort: item.effort ?? null,
          modeName: item.modeName ?? null,
          mode: item.mode ?? null,
          memoryTokens: item.memoryTokens ?? null,
          memorySize: item.memorySize ?? null,
          limits: item.limits ?? null,
          limitsReported: reportsLimits(item.agent),
          subagents: new Map(),
          subagentsReported: Boolean(CHAT_HARNESSES[item.agent].subagentsReported),
          ...(typeof item.sessionId === 'string' && item.sessionId ? { sessionId: item.sessionId } : {}),
          failedModelChanges: new Map(),
          deliveredIds: new Set(Array.isArray(item.deliveredIds) ? item.deliveredIds.filter((id): id is string => typeof id === 'string') : []),
          lastRosterDigest: typeof item.lastRosterDigest === 'string' ? item.lastRosterDigest : null,
          changedFiles: new Map(),
          sessionGeneration: 0,
          ...(typeof item.nextMode === 'string' ? { nextMode: item.nextMode } : {}),
          ...(typeof item.pendingFirstMessage === 'string' && item.pendingFirstMessage ? { pendingFirstMessage: item.pendingFirstMessage } : {}),
        };
        participants.set(participant.id, participant);
      }
      const rawEntries = parsed.entries;
      const rawMeta = parsed.entryMeta;
      if (!Array.isArray(rawEntries) || !rawEntries.every(isValidPersistedEntry)
        || !Array.isArray(rawMeta) || !rawMeta.every(isValidPersistedMeta)
        || rawEntries.length !== rawMeta.length) {
        return null;
      }
      const entries = rawEntries.map(endedEntry);
      const entryMeta = rawMeta;
      const focusedParticipantId = typeof parsed.focusedParticipantId === 'string' && participants.has(parsed.focusedParticipantId)
        ? parsed.focusedParticipantId
        : (participants.keys().next().value ?? null);
      const room: ConversationRoom = {
        id: parsed.id,
        lastAgent,
        snapshot: null as unknown as ConversationSnapshot & { agent: ConversationAgent },
        entries,
        entryMeta,
        participants,
        leftParticipants: Array.isArray(parsed.leftParticipants) ? parsed.leftParticipants : [],
        focusedParticipantId,
        agentTalkMode: isRoomAgentTalkMode(parsed.agentTalkMode) ? parsed.agentTalkMode : 'auto',
        turnMode: isRoomTurnMode(parsed.turnMode) ? parsed.turnMode : 'turns',
        turnOrder: Array.isArray(parsed.turnOrder)
          ? parsed.turnOrder.filter((id): id is string => typeof id === 'string' && participants.has(id))
          : [...participants.keys()],
        ...this.recoverPersistedHops(parsed.pendingHops, parsed.activeExchange, true),
        processedA2aMessages: new Map(),
        pendingA2aQueue: [],
        queue: Array.isArray(parsed.queue) ? parsed.queue : [],
        queuePaused: Boolean(parsed.queuePaused),
        queueHold: typeof parsed.queueHold === 'string' ? parsed.queueHold : null,
        queueTargets: new Map(
          parsed.queueTargets && typeof parsed.queueTargets === 'object'
            ? Object.entries(parsed.queueTargets).filter((entry): entry is [string, string[]] =>
              Array.isArray(entry[1]) && entry[1].every((item) => typeof item === 'string'))
            : [],
        ),
        settledQueueIds: new Set(),
        queueAfterStopTurnIds: new Set(),
        pendingSequence: null,
        sharedFileNotices: new Set(),
        primaryParticipantId: typeof parsed.primaryParticipantId === 'string' ? parsed.primaryParticipantId : null,
      };
      this.syncSnapshot(room);
      return room;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || error instanceof SyntaxError) return null;
      throw error;
    }
  }

  private createParticipant(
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
    } = {},
  ): ParticipantSession {
    const contextScope = options.contextScope ?? 'short';
    const participant: ParticipantSession = {
      id: randomUUID(),
      alias: this.makeAlias(room, agent, options.alias),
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
      deliveredIds: this.seedDeliveredIds(room, contextScope),
      lastRosterDigest: null,
      changedFiles: new Map(),
      sessionGeneration: 0,
      ...(options.model ? { requestedModel: options.model } : {}),
      ...(options.effort ? { requestedEffort: options.effort } : {}),
      ...(options.firstMessage?.trim() ? { pendingFirstMessage: options.firstMessage.trim() } : {}),
    };
    return participant;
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
    const participant = this.createParticipant(room, agent, { role: 'ordinary', contextScope: 'all', resume });
    room.participants.set(participant.id, participant);
    room.turnOrder.push(participant.id);
    room.primaryParticipantId = participant.id;
    room.focusedParticipantId = participant.id;
    this.syncSnapshot(room);
    const legacyPath = this.recordPath(cwd);
    let prevLegacy: Buffer | null = null;
    if (legacyPath) {
      try {
        prevLegacy = readFileSync(legacyPath);
      } catch {
        prevLegacy = null;
      }
    }
    this.writeRecord(cwd, room.id, agent, resume?.sessionId);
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
      const hydrated = this.hydrateRoomFromRecord(cwd, roomId);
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
      existing.nextMode = options.canEdit === undefined ? savedMode : this.resumedMode(options);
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
        existing.deliveredIds = this.seedDeliveredIds(room, existing.contextScope);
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
    const participant = this.createParticipant(room, options.agent, options);
    participant.nextMode = this.resumedMode(options);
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

  /** A past session opens in the mode it was left in, so a choice made with it has to be set. A new one starts in it. */
  private resumedMode({ agent, resume, canEdit }: JoinParticipantOptions): string | undefined {
    if (!resume || canEdit === undefined) return undefined;
    return canEdit ? editingModeId(agent) : askingModeId(agent);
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

    this.cancelPendingA2aForParticipant(room, participantId);
    this.revokeParticipantToken(participant);

    if (room.focusedParticipantId === participantId) {
      room.focusedParticipantId = room.participants.keys().next().value ?? null;
    }

    this.writeRoomRecord(cwd, room);
    this.publish(cwd);
    this.advanceQueue(cwd, room);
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
    const room = this.requireRoom(cwd, roomId);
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
        this.prunePendingHops(room);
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
            });
          }
        }
        room.pendingA2aQueue = keptQueue;
        this.prunePendingHops(room);
      }
    }
    if (settings.turnMode !== undefined) room.turnMode = settings.turnMode;
    try {
      this.writeRoomRecord(cwd, room);
    } catch (error) {
      room.agentTalkMode = prevTalkMode;
      room.turnMode = prevTurnMode;
      room.pendingHops = prevPendingHops;
      room.pendingA2aQueue = prevQueue;
      room.activeExchange = prevActiveExchange;
      throw error;
    }
    this.publish(cwd);
  }

  setTurnOrder(cwd: string, roomId: string, participantIds: string[]): void {
    const room = this.requireRoom(cwd, roomId);
    const nextOrder: string[] = [];
    const seen = new Set<string>();
    for (const participantId of participantIds) {
      if (room.participants.has(participantId) && !seen.has(participantId)) {
        seen.add(participantId);
        nextOrder.push(participantId);
      }
    }
    for (const participantId of this.normalizedTurnOrder(room)) {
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
      this.writeRoomRecord(cwd, room);
    } catch (error) {
      room.turnOrder = prevOrder;
      if (prevRemaining && room.pendingSequence) {
        room.pendingSequence.remainingParticipantIds = prevRemaining;
      }
      throw error;
    }
    this.publish(cwd);
    if (room.pendingSequence?.followDefaultOrder && room.pendingSequence.activeParticipantId === null) {
      this.advanceSequence(cwd, room);
    }
  }

  async switchSequenceTurn(
    cwd: string,
    roomId: string,
    participantId: string,
    expected: { sequenceId: string; activeParticipantId: string | null; activeTurnId: string | null },
  ): Promise<void> {
    const room = this.requireRoom(cwd, roomId);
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
    this.publish(cwd);

    if (sequence.activeParticipantId !== null && sequence.activeParticipantId !== participantId) {
      const active = room.participants.get(sequence.activeParticipantId);
      if (
        active
        && active.status === 'working'
        && active.turnId
        && (sequence.activeTurnId === null || active.turnId === sequence.activeTurnId)
      ) {
        await this.stopTurn(cwd, roomId, active.turnId, active.id, true);
      }
    } else if (sequence.activeParticipantId === null) {
      this.advanceSequence(cwd, room);
    }
  }

  /** The record keeps the agent's own session id once known, so the conversation can be opened again later. */
  private writeRecord(cwd: string, id: string, agent: ConversationAgent, sessionId?: string): void {
    const record = this.recordPath(cwd);
    if (!record) return;
    mkdirSync(dirname(record), { recursive: true, mode: 0o700 });
    const temporary = record + '.' + id;
    replaceFileSynced(temporary, record, JSON.stringify({ id, agent, ...(sessionId ? { sessionId } : {}) }));
  }

  private writeRoomRecord(cwd: string, room: ConversationRoom): void {
    const record = this.roomRecordPath(cwd);
    if (!record) return;
    mkdirSync(dirname(record), { recursive: true, mode: 0o700 });
    const safeEntries = room.entries.map((entry) => {
      if (entry.kind === 'sign-in' && 'url' in entry) {
        const { url: _url, ...rest } = entry;
        return rest;
      }
      return entry;
    });
    const payload: PersistedRoomRecord = {
      version: ROOM_RECORD_VERSION,
      id: room.id,
      lastAgent: room.lastAgent,
      primaryParticipantId: room.primaryParticipantId,
      focusedParticipantId: room.focusedParticipantId,
      agentTalkMode: room.agentTalkMode,
      turnMode: room.turnMode,
      turnOrder: this.normalizedTurnOrder(room),
      activeExchange: room.activeExchange,
      pendingHops: room.pendingHops,
      queue: room.queue,
      queuePaused: room.queuePaused,
      queueHold: room.queueHold,
      queueTargets: Object.fromEntries(room.queueTargets),
      participants: [...room.participants.values()].map((participant) => ({
        id: participant.id,
        alias: participant.alias,
        agent: participant.agent,
        role: participant.role,
        contextScope: participant.contextScope,
        ...(participant.sessionId ? { sessionId: participant.sessionId } : {}),
        model: participant.model,
        effort: participant.effort,
        modeName: participant.modeName,
        mode: participant.mode,
        ...(participant.nextMode ? { nextMode: participant.nextMode } : {}),
        memoryTokens: participant.memoryTokens,
        memorySize: participant.memorySize,
        limits: participant.limits,
        limitsReported: participant.limitsReported,
        deliveredIds: [...participant.deliveredIds],
        lastRosterDigest: participant.lastRosterDigest,
        ...(participant.pendingFirstMessage ? { pendingFirstMessage: participant.pendingFirstMessage } : {}),
      })),
      leftParticipants: room.leftParticipants,
      entries: safeEntries,
      entryMeta: room.entryMeta,
    };
    const temporary = `${record}.${randomUUID()}`;
    replaceFileSynced(temporary, record, JSON.stringify(payload));
  }

  private tryWriteRoomRecord(cwd: string, room: ConversationRoom): void {
    try {
      this.writeRoomRecord(cwd, room);
    } catch (error) {
      this.appendEntry(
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
    const notice = (text: string) => {
      this.appendEntry(room, { kind: 'notice', text }, { authorLabel: participant.alias, participantId: participant.id, authorHarness: participant.agent });
      notify();
    };
    const ownedEntry = <T extends ConversationEntry>(
      predicate: (entry: ConversationEntry, index: number) => entry is T,
    ): T | undefined => {
      for (let i = 0; i < room.entries.length; i += 1) {
        const entry = room.entries[i]!;
        if (room.entryMeta[i]?.participantId === participant.id && predicate(entry, i)) return entry;
      }
      return undefined;
    };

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
          this.appendEntry(
            room,
            { kind: 'notice', text: `Couldn't save conversation state: ${error instanceof Error ? error.message : String(error)}` },
            { authorLabel: 'ContextSpace' },
          );
        }
        notify();
        if (activeSeqId) this.completeSequenceStep(cwd, room, activeSeqId, participant.id, disconnectedTurnId);
        this.advanceQueue(cwd, room);
      });
      adapter.on('error', (error: Error) => {
        if (participant.inFlightTurn) {
          const start = Math.max(0, participant.inFlightTurn.replyStart);
          const ownedIndices: number[] = [];
          for (let idx = start; idx < room.entries.length; idx += 1) {
            const candidate = room.entries[idx];
            const candidateMeta = room.entryMeta[idx];
            if (
              candidate?.kind === 'agent'
              && candidateMeta?.participantId === participant.id
              && candidateMeta.turnModeLabel !== 'agent-to-agent'
            ) {
              ownedIndices.push(idx);
            }
          }
          const matchesError = (text: string) =>
            Boolean(text) && (error.message === text || error.message.endsWith(`failed: ${text}`));
          if (ownedIndices.length > 0) {
            const combined = ownedIndices.map((idx) => (room.entries[idx] as { text: string }).text).join('').trim();
            if (matchesError(combined)) {
              const targetIdx = ownedIndices.pop()!;
              room.entries[targetIdx] = { kind: 'notice', text: error.message };
              for (const extraIdx of ownedIndices.reverse()) this.spliceEntry(room, extraIdx);
              notify();
              return;
            }
            const lastIdx = ownedIndices.at(-1)!;
            const lastTrimmed = (room.entries[lastIdx] as { text: string }).text.trim();
            if (matchesError(lastTrimmed)) {
              room.entries[lastIdx] = { kind: 'notice', text: error.message };
              notify();
              return;
            }
          }
        }
        notice(error.message);
      });
      adapter.on('system', (text: string, context?: { approvalRequestId: string }) => {
        if (!context?.approvalRequestId) notice(text);
      });
      adapter.on('approval_request', ({ requestId, card, childSessionId }: AcpApprovalRequest) => {
        const allowChildReady = Boolean(childSessionId) && participant.status === 'ready';
        if (!participant.canReceive || (participant.status !== 'working' && !allowChildReady)) {
          adapter.respondToApproval(requestId, 'deny');
          return;
        }
        this.appendEntry(
          room,
          { kind: 'permission', requestId, status: 'waiting', ...card, ...(childSessionId ? { childSessionId } : {}) },
          { participantId: participant.id, authorLabel: formatAuthorLabel(participant.alias, participant.role), authorHarness: participant.agent, authorRole: participant.role },
        );
        notify();
      });
      adapter.on('approval_withdrawn', (requestId: string) => {
        if (!participant.canReceive) return;
        const entry = ownedEntry((candidate): candidate is ConversationPermission =>
          candidate.kind === 'permission' && candidate.requestId === requestId && candidate.status === 'waiting');
        if (!entry) return;
        entry.status = 'stopped';
        notify();
      });
      adapter.on('question_request', ({ requestId, request, childSessionId }: AcpQuestionRequest) => {
        const allowChildReady = Boolean(childSessionId) && participant.status === 'ready';
        if (!participant.canReceive || (participant.status !== 'working' && !allowChildReady)) {
          adapter.respondToQuestion(requestId, { action: 'decline' });
          return;
        }
        this.appendEntry(
          room,
          { kind: 'question', requestId, status: 'waiting', ...describeQuestion(request), ...(childSessionId ? { childSessionId } : {}) },
          { participantId: participant.id, authorLabel: formatAuthorLabel(participant.alias, participant.role), authorHarness: participant.agent, authorRole: participant.role },
        );
        notify();
      });
      adapter.on('question_withdrawn', (requestId: string) => {
        if (!participant.canReceive) return;
        const entry = ownedEntry((candidate): candidate is ConversationQuestion =>
          candidate.kind === 'question' && candidate.requestId === requestId && candidate.status === 'waiting');
        if (!entry) return;
        entry.status = 'withdrawn';
        notify();
      });
      // A page to open is not tied to a turn: Claude asks after its `/mcp reconnect` reply, and at the start.
      adapter.on('sign_in_request', ({ requestId, message, url, host }: AcpSignInRequest) => {
        if (!participant.canReceive) {
          adapter.respondToSignIn(requestId, 'decline');
          return;
        }
        this.appendEntry(
          room,
          { kind: 'sign-in', requestId, message, host, url, status: 'waiting' },
          { participantId: participant.id, authorLabel: formatAuthorLabel(participant.alias, participant.role), authorHarness: participant.agent, authorRole: participant.role },
        );
        notify();
      });
      const signIn = (requestId: string) => ownedEntry((candidate): candidate is ConversationSignIn =>
        candidate.kind === 'sign-in' && candidate.requestId === requestId);
      adapter.on('sign_in_withdrawn', (requestId: string) => {
        const entry = signIn(requestId);
        if (!participant.canReceive || !entry || (entry.status !== 'waiting' && entry.status !== 'opened')) return;
        entry.status = entry.status === 'waiting' ? 'withdrawn' : 'stopped';
        delete entry.url;
        notify();
      });
      adapter.on('sign_in_complete', (requestId: string) => {
        const entry = signIn(requestId);
        if (!participant.canReceive || !entry || (entry.status !== 'waiting' && entry.status !== 'opened')) return;
        entry.status = 'finished';
        delete entry.url;
        notify();
      });
      adapter.on('mcp_status', ({ servers, status, text }: AcpMcpStatus) => {
        if (!participant.canReceive) return;
        const detail = mcpDetail(text);
        const kind: ConversationMcpProblem['status'] = status === 'failed' || status === 'needs-auth' ? status : 'other';
        const reported = servers.map((server): ConversationMcpProblem => ({
          server, contextSpace: isContextSpaceSessionServer(server), status: kind, ...(detail ? { detail } : {}),
        }));
        participant.mcpProblems = [...(participant.mcpProblems ?? []).filter(({ server }) => !servers.includes(server)), ...reported];
        notify();
      });
      adapter.on('commands', (commands: AvailableCommand[]) => {
        if (!participant.canReceive) return;
        participant.commands = classifyConversationCommands(commands, participant.agent, skills);
        notify();
      });
      adapter.on('config', (options: SessionConfigOption[], lateModelValue?: string) => {
        if (!participant.canReceive) return;
        const config = options.find((option) => option.type === 'select' && (option.category === 'model' || option.id === 'model'));
        if (config?.type !== 'select') return;
        const choices = (option: Extract<SessionConfigOption, { type: 'select' }>) => ({
          current: option.currentValue,
          options: option.options.flatMap((item) => 'options' in item ? item.options : [item])
            .map(({ value, name }) => ({ value, label: name })),
        });
        const model = choices(config);
        const effortConfig = options.find((option) => option.type === 'select' && option.category === 'thought_level');
        const effort = effortConfig?.type === 'select' ? choices(effortConfig) : null;
        if (participant.status === 'changing-model' && lateModelValue === undefined) {
          participant.pendingModel = { configId: config.id, model, effortConfigId: effortConfig?.id, effort };
          return;
        }
        participant.modelConfigId = config.id;
        participant.effortConfigId = effortConfig?.id;
        participant.model = model;
        participant.effort = effort;
        this.cacheAgentConfig(participant.agent, participant.model, participant.effort);
        if (lateModelValue !== undefined) {
          const failure = participant.failedModelChanges.get(lateModelValue);
          if (failure && model.current !== failure.previous) {
            const label = model.options.find((option) => option.value === model.current)?.label ?? model.current;
            failure.notice.text = `Switched to ${label} after all.`;
          }
          participant.failedModelChanges.delete(lateModelValue);
        }
        notify();
      });
      adapter.on('memory', (used: number | null) => {
        if (!participant.canReceive) return;
        participant.memoryTokens = used;
        participant.memorySize = null;
        notify();
      });
      adapter.on('quota', (quota: { contextWindow?: { usedTokens?: number; maxTokens?: number } }) => {
        if (!participant.canReceive) return;
        const size = quota.contextWindow?.maxTokens;
        participant.memorySize = typeof size === 'number' && Number.isFinite(size) && size > 0 ? size : null;
        notify();
      });
      adapter.on('limits', (limits: ConversationLimits) => {
        if (!participant.canReceive) return;
        participant.limits = { ...limits, reportedAt: Date.now() };
        notify();
      });
      adapter.on('modes', (choices: ConversationModel | null) => {
        if (participant.canReceive) participant.mode = choices;
      });
      adapter.on('mode', (name: string | null) => {
        if (!participant.canReceive) return;
        participant.modeName = name;
        notify();
      });
      const agentMeta = () => ({
        participantId: participant.id,
        authorLabel: formatAuthorLabel(participant.alias, participant.role),
        authorHarness: participant.agent,
        ...(this.participantModelLabel(participant) ? { authorModelLabel: this.participantModelLabel(participant) } : {}),
        authorRole: participant.role,
      });
      /** The reply this agent is writing: its newest entry of this turn. Others may write at the same time, so it need not be the last one in the chat. */
      const openReply = () => {
        const start = participant.inFlightTurn?.replyStart ?? room.entries.length - 1;
        let index = room.entries.length - 1;
        while (index >= start && room.entryMeta[index]?.participantId !== participant.id) index--;
        const entry = index >= start ? room.entries[index] : undefined;
        return entry?.kind === 'agent' && room.entryMeta[index]?.turnModeLabel !== 'agent-to-agent' ? entry : undefined;
      };
      const savePictures = (pictures: readonly string[]): ConversationFile[] => pictures.flatMap((data) => {
        try {
          return [saveAgentPicture(cwd, data)];
        } catch (error) {
          notice(`Could not show a picture from ${participant.alias}: ${error instanceof Error ? error.message : String(error)}`);
          return [];
        }
      });
      adapter.on('message', (text: string) => {
        if (!participant.canReceive || participant.status !== 'working') return;
        const reply = openReply();
        // Pictures are drawn after an entry's words, so words that follow one start a new entry and the order stays.
        if (reply && !reply.files) {
          reply.text += text;
          room.entryMeta[room.entries.lastIndexOf(reply)]!.updatedAt = Date.now();
        }
        else if (!reply || text.trim()) this.appendEntry(room, { kind: 'agent', text }, agentMeta());
        notify();
      });
      adapter.on('picture', (data: string) => {
        if (!participant.canReceive || participant.status !== 'working') return;
        const files = savePictures([data]);
        if (!files.length) return;
        const reply = openReply();
        if (reply) reply.files = joinFiles(reply.files, files);
        else this.appendEntry(room, { kind: 'agent', text: '', files }, agentMeta());
        notify();
      });
      const activities = new Map<string, string>();
      adapter.on('activity', ({ title, id, status, paths, kind, description, pictures = [] }: AcpActivity) => {
        if (!participant.canReceive || participant.status !== 'working') return;
        const saved = savePictures(pictures);
        const trackedEntryId = activities.get(id);
        const existingIndex = trackedEntryId
          ? room.entryMeta.findIndex((meta) => meta.entryId === trackedEntryId)
          : -1;
        const files = joinFiles(filesOf(room.entries[existingIndex]), saved);
        const entry: ConversationEntry = {
          kind: 'activity', id, title, status, paths, tool: kind,
          ...(description ? { description } : {}),
          ...stepTimes(room.entries[existingIndex], status),
          ...(files.length ? { files } : {}),
        };
        if (existingIndex >= 0) {
          room.entries[existingIndex] = entry;
        } else {
          const meta = this.appendEntry(
            room,
            entry,
            {
              participantId: participant.id,
              authorLabel: formatAuthorLabel(participant.alias, participant.role),
              authorHarness: participant.agent,
              authorRole: participant.role,
            },
          );
          activities.set(id, meta.entryId);
        }
        if (status === 'completed' && FILE_CHANGE_TOOLS.has(kind)) this.noteChangedFiles(cwd, room, participant, paths);
        notify();
      });
      adapter.on('subagent_update', (update: AcpSubagentSnapshot) => {
        if (!participant.canReceive || (ignoreReplayedHistory && update.replayed)) return;
        const existing = participant.subagents.get(update.sessionId);
        const anchorEntryIndex = existing?.anchorEntryIndex ?? Math.max(0, room.entries.length - 1);
        const { replayed: _replayed, ...fields } = update;
        participant.subagents.set(update.sessionId, {
          ...fields,
          participantId: participant.id,
          participantLabel: participant.alias,
          participantHarness: participant.agent,
          anchorEntryIndex,
          trace: fields.trace.map((entry) => entry.kind === 'activity' ? { ...entry, paths: [...entry.paths] } : { ...entry }),
        });
        notify();
      });
      adapter.on('subagent_removed', (sessionId: string) => {
        if (!participant.canReceive) return;
        if (participant.subagents.delete(sessionId)) notify();
      });
      adapter.on('idle', () => activities.clear());
      const replayed = new Map<string, string>();
      const replayedUser = new Map<string, string>();
      adapter.on('history', (entry: AcpHistoryEntry) => {
        if (ignoreReplayedHistory || !participant.canReceive || participant.status !== 'starting' || entry.role === 'thought') return;
        if (entry.role === 'activity') {
          const { title, id, status, paths, kind, description, pictures = [] } = entry.activity;
          const saved = savePictures(pictures);
          const trackedEntryId = replayed.get(id);
          const existingIndex = trackedEntryId
            ? room.entryMeta.findIndex((meta) => meta.entryId === trackedEntryId)
            : -1;
          const files = joinFiles(filesOf(room.entries[existingIndex]), saved);
          const nextEntry: ConversationEntry = {
            kind: 'activity', id, title, status, paths, tool: kind,
            ...(description ? { description } : {}),
            ...(files.length ? { files } : {}),
          };
          if (existingIndex >= 0) {
            room.entries[existingIndex] = nextEntry;
          } else {
            const meta = this.appendEntry(
              room,
              nextEntry,
              {
                participantId: participant.id,
                authorLabel: formatAuthorLabel(participant.alias, participant.role),
                authorHarness: participant.agent,
                authorRole: participant.role,
              },
            );
            replayed.set(id, meta.entryId);
          }
        } else {
          const text = 'text' in entry ? entry.text : '';
          const pictures = 'picture' in entry ? savePictures([entry.picture]) : [];
          if ('picture' in entry && !pictures.length) {
            notify();
            return;
          }
          const last = room.entries.at(-1);
          const lastMeta = room.entryMeta.at(-1);
          const canMerge = last?.kind === entry.role && lastMeta?.participantId === participant.id
            && !(entry.role === 'agent' && last.files && text);
          let targetMeta: RoomEntryMeta;
          if (canMerge && lastMeta) {
            last.text += text;
            targetMeta = lastMeta;
          } else {
            targetMeta = this.appendEntry(
              room,
              { kind: entry.role, text },
              {
                participantId: participant.id,
                authorLabel: entry.role === 'user' ? 'You' : formatAuthorLabel(participant.alias, participant.role),
                ...(entry.role === 'agent'
                  ? {
                    authorHarness: participant.agent,
                    ...(this.participantModelLabel(participant) ? { authorModelLabel: this.participantModelLabel(participant) } : {}),
                    authorRole: participant.role,
                  }
                  : {}),
              },
            );
          }
          const current = room.entries.at(-1);
          if (entry.role === 'user' && current?.kind === 'user') {
            const raw = (canMerge ? replayedUser.get(targetMeta.entryId) ?? '' : '') + text;
            replayedUser.set(targetMeta.entryId, raw);
            current.text = withoutNotes(raw);
            // The note names every attached file; the pictures also come back as blocks and are found by the same id.
            // The note comes first: only it knows which name the person gave a picture that was saved under two.
            const files = joinFiles(filesFromNote(cwd, raw), joinFiles(current.files, pictures));
            if (files.length) current.files = files;
          } else if (pictures.length && current?.kind === 'agent') {
            current.files = joinFiles(current.files, pictures);
          }
        }
        notify();
      });
      adapter.on('history_end', () => {
        if (ignoreReplayedHistory || !participant.canReceive) return;
        this.finishEntries(room, participant.id);
        notify();
      });
      adapter.on('session', (sessionId: string) => {
        if (!participant.canReceive || this.rooms.get(cwd) !== room || room.participants.get(participant.id) !== participant) return;
        participant.sessionId = sessionId;
        if (room.primaryParticipantId === participant.id && room.participants.size === 1) {
          this.writeRecord(cwd, room.id, participant.agent, sessionId);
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

      await this.applyInitialConfig(room, participant, notice);
      if (!isStarting()) return;

      participant.status = 'ready';
      this.tryWriteRoomRecord(cwd, room);
      notify();
      this.dispatchPendingFirstMessage(cwd, room, participant);
      this.advanceSequence(cwd, room);
      this.pumpA2aQueue(cwd, room);
      this.advanceQueue(cwd, room);
    } catch (error) {
      if (!isStarting()) return;
      this.markParticipantEnded(room, participant);
      notice(error instanceof Error ? error.message : String(error));
      this.writeRoomRecord(cwd, room);
    }
  }

  private async applyInitialConfig(
    room: ConversationRoom,
    participant: ParticipantSession,
    notice: (text: string) => void,
  ): Promise<void> {
    const { requestedModel, requestedEffort } = participant;
    participant.requestedModel = undefined;
    participant.requestedEffort = undefined;
    if (requestedModel && participant.adapter) {
      const modelOptions = participant.model;
      if (participant.modelConfigId && modelOptions?.options.some((option) => option.value === requestedModel)) {
        if (modelOptions.current !== requestedModel) {
          try {
            await participant.adapter.setConfigOption(participant.modelConfigId, requestedModel);
          } catch {
            notice(`Couldn't switch ${participant.alias} to ${requestedModel}; using its default model.`);
          }
        }
      } else {
        notice(`Requested model ${requestedModel} is not offered by ${participant.alias}.`);
      }
    }
    if (requestedEffort && participant.adapter) {
      const effortOptions = participant.effort;
      if (participant.effortConfigId && effortOptions?.options.some((option) => option.value === requestedEffort)) {
        if (effortOptions.current !== requestedEffort) {
          try {
            await participant.adapter.setConfigOption(participant.effortConfigId, requestedEffort);
          } catch {
            notice(`Couldn't set effort ${requestedEffort} for ${participant.alias}; using its default effort.`);
          }
        }
      } else if (room.participants.has(participant.id)) {
        notice(`Requested effort ${requestedEffort} is not offered by ${participant.alias}.`);
      }
    }
  }

  private dispatchPendingFirstMessage(cwd: string, room: ConversationRoom, participant: ParticipantSession): void {
    const text = participant.pendingFirstMessage;
    if (!text) return;
    participant.pendingFirstMessage = undefined;
    if (this.ending.has(cwd) || this.rooms.get(cwd) !== room || participant.status !== 'ready') return;
    if (this.isRoomBusy(room)) {
      if (room.queue.length < MAX_QUEUED) {
        room.queue.push({ id: randomUUID(), text, targetParticipantIds: [participant.id], turnMode: 'turns' });
        try {
          this.writeRoomRecord(cwd, room);
        } catch (error) {
          this.appendEntry(
            room,
            { kind: 'notice', text: `Couldn't save conversation state: ${error instanceof Error ? error.message : String(error)}` },
            { authorLabel: 'ContextSpace' },
          );
        }
        this.publish(cwd);
      } else {
        this.appendEntry(room, { kind: 'notice', text: `Queue is full; ${participant.alias}'s opening message could not be queued.` }, { authorLabel: participant.alias, participantId: participant.id });
        this.publish(cwd);
      }
      return;
    }
    this.send(cwd, room.id, text, { targetParticipantIds: [participant.id], turnMode: 'turns' });
  }

  private requireRoom(cwd: string, id: string): ConversationRoom {
    const room = this.rooms.get(cwd);
    if (this.ending.has(cwd) || !room || room.id !== id) {
      throw new ConversationError('This conversation is no longer running.', 409);
    }
    return room;
  }

  private requireReadyParticipant(cwd: string, id: string, participantId?: string): { room: ConversationRoom; participant: ParticipantSession } {
    const room = this.requireRoom(cwd, id);
    const participant = participantId ? room.participants.get(participantId) : this.focusedParticipant(room);
    if (!participant || participant.removing || participant.status !== 'ready') {
      throw new ConversationError('The conversation is not ready. Try again when it is ready.', 409);
    }
    return { room, participant };
  }

  send(cwd: string, id: string, text: string, options?: SendMessageOptions): void {
    const room = this.requireRoom(cwd, id);
    const { targets, followDefaultOrder } = this.resolveSendTargets(room, text, options?.targetParticipantIds);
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
    this.clearLimitResume(room);
    const turnModeLabel: RoomEntryMeta['turnModeLabel'] = targets.length === 1 ? 'single' : turnMode;
    const targetLabel = targets.map((target) => target.alias).join(', ');
    for (const hop of room.pendingHops) {
      if (hop.status === 'waiting') hop.status = 'cancelled';
    }
    this.prunePendingHops(room);
    room.pendingA2aQueue = [];
    const previousExchangeId = room.activeExchange?.exchangeId;
    room.activeExchange = {
      exchangeId: randomUUID(),
      hopsUsed: 0,
      hopLimit: DEFAULT_A2A_HOP_LIMIT,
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
    const userMeta = this.appendEntry(
      room,
      { kind: 'user', text, ...(files ? { files } : {}) },
      {
        authorLabel: 'You',
        ...(this.isMultiAgentRoom(room) || targets.length > 1 ? { targetLabel, targetParticipantIds: targets.map((target) => target.id), turnModeLabel } : {}),
      },
    );

    if (targets.length === 1) {
      this.startParticipantTurn(cwd, room, targets[0]!, text, userMeta.entryId, undefined, undefined, files);
    } else if (turnMode === 'parallel') {
      for (const target of targets) {
        this.startParticipantTurn(cwd, room, target, text, userMeta.entryId, undefined, undefined, files);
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
      this.startParticipantTurn(cwd, room, first!, text, userMeta.entryId, sequenceId, undefined, files);
    }
    this.tryWriteRoomRecord(cwd, room);
    this.publish(cwd);
  }

  private resolveSendTargets(
    room: ConversationRoom,
    text: string,
    explicitIds?: string[],
  ): { targets: ParticipantSession[]; followDefaultOrder: boolean } {
    const present = this.normalizedTurnOrder(room)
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

    const focused = this.focusedParticipant(room);
    if (!focused || focused.removing) throw new ConversationError('Add an agent before sending a message.', 409);
    return { targets: [focused], followDefaultOrder: false };
  }

  private startParticipantTurn(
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
      failed = true;
      participant.limits = { status: 'reached', resetsAt: null, windows: [], reportedAt: Date.now() };
      for (const { index } of messages.reverse()) this.spliceEntry(room, index);
    };
    if (quotaReply) adapter.once('reply_complete', replaceQuotaReply);
    const markFailed = () => { failed = true; };
    adapter.on('turn_failed', markFailed);
    let completed = false;
    const markCompleted = () => { completed = true; };
    adapter.on('reply_complete', markCompleted);

    const isSlash = text.trimStart().startsWith('/');
    const notes: string[] = [];
    let batchEntryIds: string[] = [];
    let nextRosterDigest: string | null = null;

    if (!isSlash && (this.isMultiAgentRoom(room) || participant.selfHistoryRelayBeforeIndex !== undefined)) {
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
      if (this.isMultiAgentRoom(room)) {
        const roster = buildRoomRosterNote(this.buildRoomSnapshot(room), participant.id, participant.lastRosterDigest);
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
      if (this.rooms.get(cwd) !== room) return;
      if (completed && !failed && participant.status === 'working' && inFlight?.turnId === turnId) {
        participant.deliveredIds.add(inFlight.userEntryId);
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
        this.finishEntries(room, participant.id);
        participant.status = 'ready';
        if (failed && room.queue.length) room.queuePaused = true;
        if (completed && !failed && !reportsLimits(participant.agent) && participant.limits) {
          participant.limits = null;
        }
        try {
          this.writeRoomRecord(cwd, room);
        } catch (error) {
          this.appendEntry(
            room,
            { kind: 'notice', text: `Couldn't save conversation state: ${error instanceof Error ? error.message : String(error)}` },
            { authorLabel: 'ContextSpace' },
          );
        }
        this.publish(cwd);
        this.takeNextMode(cwd, room, participant);

        if (sequenceId) {
          this.completeSequenceStep(cwd, room, sequenceId, participant.id, turnId);
        }
        this.pumpA2aQueue(cwd, room);
        this.advanceQueue(cwd, room);
        if (failed) void this.planAlwaysContinue(cwd, room, participant, turnId);
      } else if (sequenceId && participant.status !== 'stopping') {
        this.completeSequenceStep(cwd, room, sequenceId, participant.id, turnId);
      }
    });
  }

  /** Applies a mode chosen while the agent worked. Whatever waits for this agent goes on once the change is done. */
  private takeNextMode(cwd: string, room: ConversationRoom, participant: ParticipantSession): void {
    const mode = participant.nextMode;
    if (!mode || participant.status !== 'ready') return;
    if (!participant.mode?.options.some((option) => option.value === mode)) {
      participant.nextMode = undefined;
      this.pauseQueueUnderLooserMode(room, participant, mode);
      this.appendEntry(
        room,
        { kind: 'notice', text: `${participant.agentName} no longer offers the mode chosen for its next answer. It is still in the mode ${participant.modeName ?? participant.mode?.current ?? 'unknown'}.` },
        { authorLabel: participant.alias, participantId: participant.id, authorHarness: participant.agent },
      );
      this.tryWriteRoomRecord(cwd, room);
      this.publish(cwd);
      return;
    }
    // A failed change already left its notice in the chat.
    void this.changeMode(cwd, room.id, mode, participant.id, true).catch(() => undefined);
  }

  /** A stricter mode chosen earlier could not be set: messages that wait do not go out under the looser one before the person decides. */
  private pauseQueueUnderLooserMode(room: ConversationRoom, participant: ParticipantSession, wanted: string): void {
    if (room.queue.length > 0 && accessRank(participant.mode) > accessRank({ current: wanted })) room.queuePaused = true;
  }

  /** Remembers which files an agent changed, and says so when two agents change the same one at the same time. */
  private noteChangedFiles(cwd: string, room: ConversationRoom, participant: ParticipantSession, paths: readonly string[]): void {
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
        this.appendEntry(
          room,
          { kind: 'notice', text: `${other.alias} and ${participant.alias} are both changing ${file} right now. Check that file when they finish.` },
          { authorLabel: 'ContextSpace' },
        );
      }
    }
  }

  private completeSequenceStep(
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
    this.advanceSequence(cwd, room);
  }

  private advanceSequence(cwd: string, room: ConversationRoom): void {
    const sequence = room.pendingSequence;
    if (!sequence || sequence.activeParticipantId !== null || this.rooms.get(cwd) !== room || this.ending.has(cwd)) return;
    while (sequence.remainingParticipantIds.length) {
      const nextId = sequence.remainingParticipantIds[0]!;
      const nextParticipant = room.participants.get(nextId);
      if (!nextParticipant || nextParticipant.removing || nextParticipant.status === 'ended') {
        sequence.remainingParticipantIds.shift();
        continue;
      }
      if (nextParticipant.status !== 'ready' || !nextParticipant.adapter) {
        // Temporarily busy (e.g. changing mode/model or starting): publish cleared speaker and keep reserved until ready.
        this.publish(cwd);
        return;
      }
      sequence.remainingParticipantIds.shift();
      sequence.activeParticipantId = nextParticipant.id;
      sequence.activeTurnId = null;
      const keepSequence = sequence.remainingParticipantIds.length > 0;
      if (!keepSequence) room.pendingSequence = null;
      this.startParticipantTurn(
        cwd,
        room,
        nextParticipant,
        sequence.text,
        sequence.userEntryId,
        keepSequence ? sequence.sequenceId : undefined,
        sequence.exchangeId,
        sequence.files,
      );
      this.publish(cwd);
      return;
    }
    room.pendingSequence = null;
    this.publish(cwd);
  }

  private advanceQueue(cwd: string, room: ConversationRoom): void {
    if (this.rooms.get(cwd) !== room || this.ending.has(cwd) || room.queuePaused || room.queueHold || !room.queue.length) return;
    if (this.isRoomBusy(room)) return;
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
        this.appendEntry(
          room,
          { kind: 'notice', text: `Paused the queue because ${disconnected[0]!.participant!.alias} is disconnected.` },
          { authorLabel: 'ContextSpace' },
        );
        this.tryWriteRoomRecord(cwd, room);
        this.publish(cwd);
        return;
      }
      if (removed.length > 0) {
        if (removed.length === effectiveTargetIds.length) {
          room.queue.shift();
          room.queueTargets.delete(next.id);
          room.settledQueueIds.add(next.id);
          this.appendEntry(room, { kind: 'notice', text: 'Dropped a queued message because its target agent left the chat.' }, { authorLabel: 'ContextSpace' });
          this.tryWriteRoomRecord(cwd, room);
          this.publish(cwd);
          this.advanceQueue(cwd, room);
          return;
        }
        room.queuePaused = true;
        room.queueAfterStopTurnIds.clear();
        this.appendEntry(room, { kind: 'notice', text: 'Paused the queue because one of the target agents left the chat.' }, { authorLabel: 'ContextSpace' });
        this.tryWriteRoomRecord(cwd, room);
        this.publish(cwd);
        return;
      }
      resolvedTargets = present.map(({ participant }) => participant!);
    } else {
      try {
        resolvedTargets = this.resolveSendTargets(room, next.text).targets;
      } catch {
        room.queuePaused = true;
        room.queueAfterStopTurnIds.clear();
        this.tryWriteRoomRecord(cwd, room);
        this.publish(cwd);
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
      this.send(cwd, room.id, next.text, dispatchOptions);
      room.queue.shift();
      room.queueTargets.delete(next.id);
      room.settledQueueIds.add(next.id);
    } catch (error) {
      room.queuePaused = true;
      if (error instanceof ConversationFileError) {
        this.appendEntry(room, { kind: 'notice', text: `Paused the queue: ${error.message}` }, { authorLabel: 'ContextSpace' });
      }
    }
    this.tryWriteRoomRecord(cwd, room);
    this.publish(cwd);
  }

  private queueOf(cwd: string, id: string, live = true): ConversationRoom {
    let room = this.rooms.get(cwd);
    if (!room && !live) {
      const hydrated = this.hydrateRoomFromRecord(cwd, id);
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

  private queuedItem(room: ConversationRoom, queuedId: string): ConversationQueued {
    const item = room.queue.find((entry) => entry.id === queuedId);
    if (!item) throw new ConversationError('This message is no longer waiting.', 409);
    return item;
  }

  enqueue(cwd: string, id: string, queuedId: string, text: string, options?: SendMessageOptions): void {
    const room = this.queueOf(cwd, id);
    if (room.settledQueueIds.has(queuedId) || room.queue.some((entry) => entry.id === queuedId)) return;
    if (room.queue.length >= MAX_QUEUED) {
      throw new ConversationError(`Up to ${MAX_QUEUED} messages can wait. Send or remove one first.`, 409);
    }
    const files = options?.files?.length ? resolveConversationFiles(cwd, options.files) : undefined;
    let snapshotTargets: string[] | undefined;
    let insertedTarget = false;
    if (!options?.targetParticipantIds?.length) {
      const candidates = this.normalizedTurnOrder(room)
        .map((participantId) => room.participants.get(participantId))
        .filter((participant): participant is ParticipantSession => Boolean(participant && !participant.removing));
      const mentioned = parseMentionTargets(text, candidates);
      if (mentioned.participantIds.length) {
        snapshotTargets = mentioned.participantIds;
      } else {
        const focused = this.focusedParticipant(room);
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
      this.writeRoomRecord(cwd, room);
    } catch (error) {
      const pushedIndex = room.queue.findIndex((entry) => entry.id === queuedId);
      if (pushedIndex !== -1) room.queue.splice(pushedIndex, 1);
      if (insertedTarget) room.queueTargets.delete(queuedId);
      throw error;
    }
    this.publish(cwd);
    this.advanceQueue(cwd, room);
  }

  editQueued(cwd: string, id: string, queuedId: string, text: string): void {
    const room = this.queueOf(cwd, id);
    const item = this.queuedItem(room, queuedId);
    if (!text.trim() && !item.files) throw new ConversationError('Write a message first.', 400);
    const prevText = item.text;
    const prevHold = room.queueHold;
    const prevItemTargets = item.targetParticipantIds ? [...item.targetParticipantIds] : undefined;
    const prevTargets = room.queueTargets.get(queuedId);
    item.text = text;
    const candidates = this.normalizedTurnOrder(room)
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
      const focused = this.focusedParticipant(room);
      if (focused && !focused.removing) room.queueTargets.set(queuedId, [focused.id]);
      else room.queueTargets.delete(queuedId);
    }
    if (room.queueHold === queuedId) room.queueHold = null;
    try {
      this.writeRoomRecord(cwd, room);
    } catch (error) {
      item.text = prevText;
      room.queueHold = prevHold;
      if (prevItemTargets !== undefined) item.targetParticipantIds = prevItemTargets;
      else delete item.targetParticipantIds;
      if (prevTargets !== undefined) room.queueTargets.set(queuedId, prevTargets);
      else room.queueTargets.delete(queuedId);
      throw error;
    }
    this.publish(cwd);
    this.advanceQueue(cwd, room);
  }

  removeQueued(cwd: string, id: string, queuedId: string): void {
    const room = this.queueOf(cwd, id, false);
    room.queue.splice(room.queue.indexOf(this.queuedItem(room, queuedId)), 1);
    room.queueTargets.delete(queuedId);
    room.settledQueueIds.add(queuedId);
    if (room.queueHold === queuedId) room.queueHold = null;
    if (!room.queue.length) room.queuePaused = false;
    this.writeRoomRecord(cwd, room);
    this.publish(cwd);
    this.advanceQueue(cwd, room);
  }

  holdQueue(cwd: string, id: string, queuedId: string | null): void {
    const room = this.queueOf(cwd, id);
    if (queuedId !== null) this.queuedItem(room, queuedId);
    room.queueHold = queuedId;
    this.writeRoomRecord(cwd, room);
    this.publish(cwd);
    this.advanceQueue(cwd, room);
  }

  resumeQueue(cwd: string, id: string): void {
    const room = this.queueOf(cwd, id);
    this.clearLimitResume(room);
    room.queuePaused = false;
    this.writeRoomRecord(cwd, room);
    this.publish(cwd);
    this.advanceQueue(cwd, room);
  }

  /**
   * After a limit stopped an agent: continue by itself when that limit resets, or only say that it has. Decided for this
   * chat and this reset; if the limit is reached again, the person is asked again.
   */
  planLimitResume(cwd: string, id: string, participantId: string, action: 'continue' | 'notify'): void {
    const room = this.requireRoom(cwd, id);
    const participant = room.participants.get(participantId);
    if (!participant || participant.removing || participant.status !== 'ready' || !participant.adapter) {
      throw new ConversationError('The agent is not ready. Try again when it is.', 409);
    }
    const attention = limitAttention(newestLimits(room.participants.values(), participant.agent));
    if (!attention?.reached) throw new ConversationError('The limit is not reached any more. You can write to the agent.', 409);
    if (attention.resetsAt === null) throw new ConversationError(`${participant.alias} did not say when this limit resets.`, 409);
    this.clearLimitResume(room);
    room.limitResume = {
      participantId, action, state: 'waiting', limit: attention.window?.label ?? null, resetsAt: attention.resetsAt,
    };
    // What is queued waits for the reset too, instead of being spent on a limit that refuses it.
    if (action === 'continue' && room.queue.length) room.queuePaused = true;
    this.tryWriteRoomRecord(cwd, room);
    this.publish(cwd);
    this.stepLimitResume(cwd, room, room.limitResume);
  }

  /** With "Always continue" on, a turn a limit stopped is planned as if the person had pressed "Continue at reset". */
  private async planAlwaysContinue(cwd: string, room: ConversationRoom, participant: ParticipantSession, turnId: string): Promise<void> {
    if (!this.alwaysContinue || !await this.alwaysContinue().catch(() => false)) return;
    await participant.adapter?.refreshQuota?.();
    // Since then the person wrote, chose something themselves, or left the chat.
    if (this.disposed || this.rooms.get(cwd) !== room || room.limitResume || participant.turnId !== turnId || participant.status !== 'ready') return;
    const attention = limitAttention(newestLimits(room.participants.values(), participant.agent));
    if (!attention?.reached || attention.resetsAt === null) return;
    if (room.limitResumedAt !== undefined && attention.resetsAt < room.limitResumedAt + RESUME_MISSED_MS) return;
    try {
      this.planLimitResume(cwd, room.id, participant.id, 'continue');
    } catch {
      // Not possible after all: the chat offers it as usual.
    }
  }

  cancelLimitResume(cwd: string, id: string): void {
    this.clearLimitResume(this.requireRoom(cwd, id));
    this.publish(cwd);
  }

  /** The person's own click, after a missed reset or after being told of it. */
  async continueAfterLimit(cwd: string, id: string): Promise<void> {
    const room = this.requireRoom(cwd, id);
    const plan = room.limitResume;
    if (!plan || plan.state === 'waiting') throw new ConversationError('There is nothing to continue now.', 409);
    if (this.isRoomBusy(room) || room.participants.get(plan.participantId)?.status !== 'ready') {
      throw new ConversationError('The conversation is not ready. Try again when it is ready.', 409);
    }
    await this.runLimitResume(cwd, room, plan);
  }

  private clearLimitResume(room: ConversationRoom): void {
    clearTimeout(room.limitResumeTimer);
    room.limitResumeTimer = undefined;
    room.limitResume = undefined;
  }

  private dropLimitResume(room: ConversationRoom, why: string): void {
    const waiting = room.limitResume?.state === 'waiting' && room.limitResume.action === 'continue';
    this.clearLimitResume(room);
    if (waiting) this.appendEntry(room, { kind: 'notice', text: `Will not continue at the reset: ${why}.` }, { authorLabel: 'ContextSpace' });
  }

  private stepLimitResume(cwd: string, room: ConversationRoom, plan: ConversationLimitResume): void {
    if (this.disposed || this.rooms.get(cwd) !== room || room.limitResume !== plan || plan.state !== 'waiting') return;
    const again = (ms: number) => {
      room.limitResumeTimer = setTimeout(() => this.stepLimitResume(cwd, room, plan), ms);
      room.limitResumeTimer.unref?.();
    };
    const step = resumeStep(plan.resetsAt, Date.now());
    if (step.do === 'wait') return again(step.ms);
    if (plan.action === 'notify' || step.do === 'missed') {
      plan.state = plan.action === 'notify' ? 'reset' : 'missed';
      this.publish(cwd);
      return;
    }
    // Another agent is at work, or the workspace is closing: look again shortly, until it counts as missed.
    if (this.ending.has(cwd) || room.queueHold || this.isRoomBusy(room) || room.participants.get(plan.participantId)?.status !== 'ready') return again(5_000);
    void this.runLimitResume(cwd, room, plan);
  }

  private async runLimitResume(cwd: string, room: ConversationRoom, plan: ConversationLimitResume): Promise<void> {
    const participant = room.participants.get(plan.participantId)!;
    // An agent that can be asked says whether the limit is really free; for the others the reset time has to do.
    await participant.adapter?.refreshQuota?.();
    if (this.disposed || this.rooms.get(cwd) !== room || room.limitResume !== plan) return;
    const attention = limitAttention(newestLimits(room.participants.values(), participant.agent));
    if (attention?.reached) {
      this.clearLimitResume(room);
      const name = attention.window ? attention.window.label.toLowerCase() : 'usage limit';
      this.appendEntry(room, { kind: 'notice', text: `Did not continue: ${participant.alias}'s ${name} is still reached.` }, { authorLabel: 'ContextSpace' });
      this.tryWriteRoomRecord(cwd, room);
      this.publish(cwd);
      return;
    }
    // Something else began while the limit was read: wait for it like before.
    if (this.isRoomBusy(room) || participant.status !== 'ready') return this.stepLimitResume(cwd, room, plan);
    this.clearLimitResume(room);
    room.limitResumedAt = Date.now();
    const time = new Date().toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
    this.appendEntry(room, { kind: 'notice', text: `Continued at ${time}, after the ${plan.limit?.toLowerCase() ?? 'usage limit'} reset.` }, { authorLabel: 'ContextSpace' });
    if (room.queue.length) {
      room.queuePaused = false;
      this.advanceQueue(cwd, room);
    } else {
      try {
        this.send(cwd, room.id, CONTINUE_MESSAGE, { targetParticipantIds: [participant.id] });
      } catch (error) {
        this.appendEntry(room, { kind: 'notice', text: `Could not continue: ${error instanceof Error ? error.message : String(error)}` }, { authorLabel: 'ContextSpace' });
      }
    }
    this.tryWriteRoomRecord(cwd, room);
    this.publish(cwd);
  }

  async sendQueuedNow(cwd: string, id: string, queuedId: string): Promise<void> {
    const room = this.queueOf(cwd, id);
    const item = this.queuedItem(room, queuedId);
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
    this.clearLimitResume(room);
    try {
      this.writeRoomRecord(cwd, room);
    } catch (error) {
      room.queue.splice(0, room.queue.length, ...prevQueue);
      room.queuePaused = prevPaused;
      room.queueHold = prevHold;
      room.pendingSequence = prevPendingSequence;
      throw error;
    }
    this.publish(cwd);
    const workingStops = [...room.participants.values()]
      .filter((participant) => participant.status === 'working' && participant.turnId)
      .map((participant) => ({ participantId: participant.id, turnId: participant.turnId! }));
    const stoppingTurnIds = [...room.participants.values()]
      .filter((participant) => participant.status === 'stopping' && participant.turnId)
      .map((participant) => participant.turnId!);
    for (const { turnId } of workingStops) room.queueAfterStopTurnIds.add(turnId);
    for (const turnId of stoppingTurnIds) room.queueAfterStopTurnIds.add(turnId);
    if (workingStops.length) {
      await Promise.all(workingStops.map(({ participantId, turnId }) => this.stopTurn(cwd, id, turnId, participantId)));
      if (this.rooms.get(cwd) === room) {
        for (const { turnId } of workingStops) room.queueAfterStopTurnIds.delete(turnId);
        this.advanceQueue(cwd, room);
      }
    } else if (!stoppingTurnIds.length) {
      this.advanceQueue(cwd, room);
    }
  }

  private findOwnedEntry<T extends ConversationEntry>(
    room: ConversationRoom,
    predicate: (entry: ConversationEntry) => entry is T,
  ): { entry: T; participant: ParticipantSession | undefined } | undefined {
    for (let i = 0; i < room.entries.length; i += 1) {
      const candidate = room.entries[i]!;
      if (predicate(candidate)) {
        const participantId = room.entryMeta[i]?.participantId;
        const participant = participantId ? room.participants.get(participantId) : this.focusedParticipant(room);
        return { entry: candidate, participant };
      }
    }
    return undefined;
  }

  /** With `letEdit`, allowing this edit also lets the agent edit without asking from its next answer on: both happen, or neither. */
  answerPermission(cwd: string, id: string, requestId: string, decision: 'allow' | 'deny', letEdit = false): void {
    const room = this.rooms.get(cwd);
    const match = room?.id === id
      ? this.findOwnedEntry(room, (entry): entry is ConversationPermission =>
        entry.kind === 'permission' && entry.requestId === requestId && entry.status === 'waiting')
      : undefined;
    const participant = match?.participant;
    const statusOk = participant && (participant.status === 'working' || (Boolean(match.entry.childSessionId) && participant.status === 'ready'));
    if (this.ending.has(cwd) || !room || room.id !== id || !participant || !statusOk || !participant.adapter || !match) {
      throw new ConversationError('This permission request is no longer waiting for an answer.', 409);
    }
    if (decision === 'allow' && match.entry.unknown) {
      throw new ConversationError('This permission request does not describe what would be allowed.', 409);
    }
    // Only for an edit that can be allowed, by an agent that asks first and has no other mode waiting.
    const edits = letEdit && decision === 'allow' && match.entry.operation === 'edit' && match.entry.allowOnce
      && agentAccess(participant.mode) === 'asks' && !participant.nextMode
      ? editingModeId(participant.agent, participant.mode?.options)
      : undefined;
    if (letEdit && !edits) {
      throw new ConversationError(`This request can't also let ${participant.alias} edit from now on. Nothing was changed.`, 409);
    }
    const result = participant.adapter.respondToApproval(requestId, decision);
    if (!result) throw new ConversationError('This permission request is no longer waiting for an answer.', 409);
    Object.assign(match.entry, result);
    // A failed change leaves its notice in the chat.
    if (edits && result.status === 'allowed') void this.changeMode(cwd, id, edits, participant.id).catch(() => undefined);
    this.publish(cwd);
  }

  answerQuestion(
    cwd: string,
    id: string,
    requestId: string,
    decision: 'accept' | 'decline',
    content?: unknown,
  ): void {
    const room = this.rooms.get(cwd);
    const match = room?.id === id
      ? this.findOwnedEntry(room, (candidate): candidate is ConversationQuestion =>
        candidate.kind === 'question' && candidate.requestId === requestId && candidate.status === 'waiting')
      : undefined;
    const participant = match?.participant;
    const statusOk = participant && (participant.status === 'working' || (Boolean(match.entry.childSessionId) && participant.status === 'ready'));
    if (this.ending.has(cwd) || !room || room.id !== id || !participant || !statusOk || !participant.adapter || !match) {
      throw new ConversationError('This question is no longer waiting for an answer.', 409);
    }
    if (decision === 'decline') {
      if (!participant.adapter.respondToQuestion(requestId, { action: 'decline' })) {
        throw new ConversationError('This question is no longer waiting for an answer.', 409);
      }
      match.entry.status = 'skipped';
      this.publish(cwd);
      return;
    }
    const validated = validateQuestionAnswer(match.entry, content);
    if (!validated.ok) throw new ConversationError(validated.error, 400, validated.field);
    if (!participant.adapter.respondToQuestion(requestId, { action: 'accept', content: validated.content })) {
      throw new ConversationError('This question is no longer waiting for an answer.', 409);
    }
    match.entry.status = 'answered';
    match.entry.answer = formatQuestionAnswer(match.entry, validated.content);
    this.publish(cwd);
  }

  answerSignIn(cwd: string, id: string, requestId: string, decision: 'accept' | 'decline'): void {
    const room = this.rooms.get(cwd);
    const match = room?.id === id
      ? this.findOwnedEntry(room, (candidate): candidate is ConversationSignIn =>
        candidate.kind === 'sign-in' && candidate.requestId === requestId && candidate.status === 'waiting')
      : undefined;
    const participant = match?.participant;
    if (this.ending.has(cwd) || !room || room.id !== id || !participant || participant.status === 'ended' || !participant.adapter || !match
      || !participant.adapter.respondToSignIn(requestId, decision)) {
      throw new ConversationError('This sign-in is no longer waiting.', 409);
    }
    match.entry.status = decision === 'accept' ? 'opened' : 'cancelled';
    if (decision === 'decline') delete match.entry.url;
    this.publish(cwd);
  }

  async changeModel(cwd: string, id: string, value: string, participantId?: string): Promise<void> {
    const { room, participant } = this.requireReadyParticipant(cwd, id, participantId);
    const previous = participant.model;
    const choice = previous?.options.find((option) => option.value === value);
    if (!participant.modelConfigId || !previous || !choice) {
      throw new ConversationError('Choose a model reported by the agent.', 400);
    }
    const adapter = participant.adapter!;
    const changeGeneration = participant.sessionGeneration;
    const isSameSession = () => this.rooms.get(cwd) === room
      && participant.adapter === adapter
      && participant.sessionGeneration === changeGeneration;
    participant.status = 'changing-model';
    this.publish(cwd);
    try {
      await adapter.setConfigOption(participant.modelConfigId, value);
      if (!isSameSession()) return;
      participant.failedModelChanges.clear();
      if (participant.status === 'changing-model' && participant.pendingModel) this.applyPendingConfig(participant);
    } catch (cause) {
      const current = participant.model ?? previous;
      const currentLabel = current.options.find((option) => option.value === current.current)?.label ?? current.current;
      if (current.current === value && current.current !== previous.current) {
        throw new ModelChangeError(`Couldn't confirm the retry. Still using ${currentLabel}.`, { cause });
      }
      const text = `Couldn't switch to ${choice.label}; still using ${currentLabel}.`;
      if (isSameSession()) {
        const failure = participant.failedModelChanges.get(value);
        if (failure && room.entries.at(-1) === failure.notice) {
          failure.previous = current.current;
          failure.notice.text = text;
        } else {
          const notice = { kind: 'notice', text } as const;
          participant.failedModelChanges.set(value, { previous: current.current, notice });
          this.appendEntry(room, notice, { authorLabel: participant.alias, participantId: participant.id, authorHarness: participant.agent });
        }
      }
      throw new ModelChangeError(text, { cause });
    } finally {
      if (!isSameSession()) return;
      delete participant.pendingModel;
      if (participant.status === 'changing-model') participant.status = 'ready';
      this.tryWriteRoomRecord(cwd, room);
      this.publish(cwd);
      this.advanceSequence(cwd, room);
      this.pumpA2aQueue(cwd, room);
      this.advanceQueue(cwd, room);
    }
  }

  async changeEffort(cwd: string, id: string, value: string, participantId?: string): Promise<void> {
    const { room, participant } = this.requireReadyParticipant(cwd, id, participantId);
    const previous = participant.effort;
    const choice = previous?.options.find((option) => option.value === value);
    if (!participant.effortConfigId || !previous || !choice) {
      throw new ConversationError('Choose an effort the agent offers.', 400);
    }
    const adapter = participant.adapter!;
    const changeGeneration = participant.sessionGeneration;
    const isSameSession = () => this.rooms.get(cwd) === room
      && participant.adapter === adapter
      && participant.sessionGeneration === changeGeneration;
    participant.status = 'changing-model';
    this.publish(cwd);
    try {
      await adapter.setConfigOption(participant.effortConfigId, value);
      if (!isSameSession()) return;
      if (participant.status === 'changing-model' && participant.pendingModel) this.applyPendingConfig(participant);
    } catch (cause) {
      const current = participant.effort ?? previous;
      const label = (option: ConversationModel, currentValue: string) => option.options.find((item) => item.value === currentValue)?.label ?? currentValue;
      const text = cause instanceof Error && /timed out/.test(cause.message)
        ? `Couldn't confirm effort ${choice.label} yet; the menu shows the effort ${participant.agentName} reports.`
        : `Couldn't set effort to ${choice.label}; still ${label(current, current.current)}.`;
      if (isSameSession()) {
        this.appendEntry(room, { kind: 'notice', text }, { authorLabel: participant.alias, participantId: participant.id, authorHarness: participant.agent });
      }
      throw new ModelChangeError(text, { cause });
    } finally {
      if (!isSameSession()) return;
      delete participant.pendingModel;
      if (participant.status === 'changing-model') participant.status = 'ready';
      this.tryWriteRoomRecord(cwd, room);
      this.publish(cwd);
      this.advanceSequence(cwd, room);
      this.pumpA2aQueue(cwd, room);
      this.advanceQueue(cwd, room);
    }
  }

  /** Every agent has its own mode. One chosen while the agent works waits until its answer ends, and is then set with `chosenEarlier`. */
  async changeMode(cwd: string, id: string, value: string, participantId?: string, chosenEarlier = false): Promise<void> {
    const liveRoom = this.requireRoom(cwd, id);
    const working = participantId ? liveRoom.participants.get(participantId) : this.focusedParticipant(liveRoom);
    if (working && !working.removing && (working.status === 'working' || working.status === 'stopping')) {
      if (!working.mode?.options.some((option) => option.value === value)) {
        throw new ConversationError('Choose a mode the agent offers.', 400);
      }
      working.nextMode = value === working.mode.current ? undefined : value;
      this.tryWriteRoomRecord(cwd, liveRoom);
      this.publish(cwd);
      return;
    }
    const { room, participant } = this.requireReadyParticipant(cwd, id, participantId);
    const previous = participant.mode;
    const choice = previous?.options.find((option) => option.value === value);
    if (!previous || !choice) throw new ConversationError('Choose a mode the agent offers.', 400);
    const adapter = participant.adapter!;
    const changeGeneration = participant.sessionGeneration;
    const isSameSession = () => this.rooms.get(cwd) === room
      && participant.adapter === adapter
      && participant.sessionGeneration === changeGeneration;
    participant.status = 'changing-model';
    this.publish(cwd);
    try {
      await adapter.setMode(value);
    } catch (cause) {
      const timedOut = cause instanceof Error && /timed out/i.test(cause.message);
      const current = participant.mode ?? previous;
      const label = current.options.find((option) => option.value === current.current)?.label ?? current.current;
      const text = timedOut
        ? `Couldn't confirm the switch to ${choice.label} yet; the menu shows the mode ${participant.agentName} reports.`
        : `Couldn't switch to ${choice.label}; still ${label}.`;
      if (isSameSession()) {
        if (chosenEarlier) this.pauseQueueUnderLooserMode(room, participant, value);
        this.appendEntry(room, { kind: 'notice', text }, { authorLabel: participant.alias, participantId: participant.id, authorHarness: participant.agent });
      }
      throw new ModelChangeError(text, { cause });
    } finally {
      if (!isSameSession()) return;
      if (participant.status === 'changing-model') {
        participant.status = 'ready';
        // Only now: an agent that disconnected meanwhile gets the mode when it is back.
        if (chosenEarlier) participant.nextMode = undefined;
      }
      this.tryWriteRoomRecord(cwd, room);
      this.publish(cwd);
      this.advanceSequence(cwd, room);
      this.pumpA2aQueue(cwd, room);
      this.advanceQueue(cwd, room);
    }
  }

  private applyPendingConfig(participant: ParticipantSession): void {
    const pending = participant.pendingModel!;
    participant.modelConfigId = pending.configId;
    participant.model = pending.model;
    participant.effortConfigId = pending.effortConfigId;
    participant.effort = pending.effort;
    this.cacheAgentConfig(participant.agent, participant.model, participant.effort);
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
    this.stopPermissions(room, participant.id);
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
            this.appendEntry(room, { kind: 'notice', text: 'The agent did not finish stopping.' }, { authorLabel: participant.alias, participantId: participant.id, authorHarness: participant.agent });
          }
        } catch {
          if (this.rooms.get(cwd) === room) {
            this.appendEntry(room, { kind: 'notice', text: 'The app could not confirm that the agent stopped. Check the agent process before starting again.' }, { authorLabel: participant.alias, participantId: participant.id, authorHarness: participant.agent });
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
        this.finishEntries(room, participant.id);
        this.takeNextMode(cwd, room, participant);
      }
      if (preservedSeqId) {
        this.completeSequenceStep(cwd, room, preservedSeqId, participant.id, turnId);
      }
      this.tryWriteRoomRecord(cwd, room);
      this.publish(cwd);
      this.advanceQueue(cwd, room);
    }
  }

  private stopPermissions(room: ConversationRoom, participantId?: string, includeChildSessions = false): void {
    for (let i = 0; i < room.entries.length; i += 1) {
      if (participantId && room.entryMeta[i]?.participantId !== participantId) continue;
      const entry = room.entries[i]!;
      if ((entry.kind === 'permission' || entry.kind === 'question') && entry.status === 'waiting') {
        if (!includeChildSessions && entry.childSessionId) continue;
        entry.status = 'stopped';
      }
    }
  }

  private finishSubagents(participant: ParticipantSession): void {
    const now = Date.now();
    for (const sub of participant.subagents.values()) {
      if (sub.status === 'running' || sub.status === 'needs-input') {
        sub.status = 'unknown';
        sub.endedAt = now;
        sub.updatedAt = now;
      }
      for (const entry of sub.trace) {
        if (entry.kind === 'activity' && (entry.status === 'pending' || entry.status === 'in_progress')) {
          entry.status = 'stopped';
        }
      }
    }
  }

  private finishEntries(room: ConversationRoom, participantId?: string, includeChildSessions = false): void {
    this.stopPermissions(room, participantId, includeChildSessions);
    for (let i = 0; i < room.entries.length; i += 1) {
      if (participantId && room.entryMeta[i]?.participantId !== participantId) continue;
      const entry = room.entries[i]!;
      if (entry.kind === 'activity' && (entry.status === 'pending' || entry.status === 'in_progress')) {
        // A step that never got its turn ran for no time; replayed steps have no clock to stop.
        if (entry.status === 'pending') delete entry.startedAt;
        else if (entry.startedAt !== undefined) entry.endedAt = Date.now();
        entry.status = 'stopped';
      }
    }
  }

  private cancelPendingA2aForParticipant(room: ConversationRoom, participantId: string): void {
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
    this.prunePendingHops(room);
  }

  private markParticipantEnded(room: ConversationRoom, participant: ParticipantSession): void {
    participant.canReceive = false;
    participant.inFlightTurn = undefined;
    participant.turnId = undefined;
    participant.status = 'ended';
    this.finishSubagents(participant);
    this.revokeParticipantToken(participant);
    this.cancelPendingA2aForParticipant(room, participant.id);
    this.finishEntries(room, participant.id, true);
    if (room.limitResume?.participantId === participant.id) this.dropLimitResume(room, `${participant.alias} disconnected`);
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
      const record = this.recordPath(cwd);
      const roomRecord = this.roomRecordPath(cwd);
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
      if (room) this.advanceQueue(cwd, room);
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
    this.revokeParticipantToken(participant);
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
      if (room.limitResume) this.dropLimitResume(room, 'the app was closed');
      else if (!this.isAnswering(room)) continue;
      this.tryWriteRoomRecord(cwd, room);
    }
    await Promise.allSettled([
      ...[...this.rooms].map(([cwd, room]) => this.closeRoom(cwd, room)),
      ...this.closing.keys(),
    ]);
  }
}
