/**
 * @module agent/conversation-record
 * Chats on disk: `<hash>.json` names the chat a workspace shows, and `rooms/<hash>.json` holds its agents, messages and
 * queue. The workspace's other chats are in `rooms/<hash>/<id>.json`; showing one swaps the two files. A file that is damaged or from another version counts as no chat.
 */
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isConversationFileList } from './conversation-files.js';
import type {
  ConversationEntry, ConversationLimits, ConversationModel, ConversationQueued, ConversationSnapshot, PendingAgentHop,
  RoomAgentRole, RoomAgentTalkMode, RoomContextScope, RoomEntryMeta, RoomExchangeState, RoomLeftParticipant,
  RoomParticipantSnapshot, RoomTurnMode,
} from './conversation-types.js';
import { CHAT_HARNESSES, isConversationAgent, reportsLimits, type ConversationAgent } from './acp/catalogue.js';
import { normalizedTurnOrder, syncSnapshot, type ParticipantSession, type ConversationRoom } from './conversation-room.js';

const ROOM_RECORD_VERSION = 1;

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
  requestedModel?: string;
  requestedEffort?: string;
}

interface PersistedRoomRecord {
  version: number;
  id: string;
  lastAgent: ConversationAgent;
  primaryParticipantId: string | null;
  focusedParticipantId: string | null;
  agentTalkMode: RoomAgentTalkMode;
  turnMode: RoomTurnMode;
  backupParticipantId?: string;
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

interface QueuedWrite {
  target: string;
  roomId?: string;
  data: string;
  workspaceEpoch: number;
  targetEpoch: number;
}

interface LatestFileEntry {
  cwd: string;
  workspaceEpoch: number;
  targetEpoch: number;
  data: string;
}

interface WorkspaceQueueState {
  workspaceEpoch: number;
  targetEpochs: Map<string, number>;
  pendingByTarget: Map<string, QueuedWrite>;
  activeWrite: QueuedWrite | null;
  draining: Promise<void> | null;
  paused: number;
  barrier: Promise<void> | null;
  pendingRepairs: Set<Promise<void>>;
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

/** Async equivalent of replaceFileSynced: closes handle before rename (required on Windows) and honors cancellation. */
async function replaceFileAsync(
  temporary: string,
  target: string,
  data: string,
  shouldCommit: () => boolean,
): Promise<void> {
  await fsPromises.mkdir(dirname(target), { recursive: true, mode: 0o700 });
  if (!shouldCommit()) return;
  try {
    const handle = await fsPromises.open(temporary, 'w', 0o600);
    try {
      await handle.writeFile(data, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (!shouldCommit()) {
      await fsPromises.rm(temporary, { force: true }).catch(() => {});
      return;
    }
    await fsPromises.rename(temporary, target);
  } catch (error) {
    await fsPromises.rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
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

/** Reads and writes the saved chats. Without a folder, nothing is saved. */
export class ConversationRecords {
  /** The workspaces whose shown file is known to hold the chat that the pointer names. */
  private readonly settled = new Set<string>();
  private readonly queues = new Map<string, WorkspaceQueueState>();
  private readonly latestByFile = new Map<string, LatestFileEntry>();

  constructor(
    private readonly recordsDir?: () => string,
    private readonly onWriteError?: (cwd: string, roomId: string | undefined, error: unknown) => void,
  ) {}

  private queueState(cwd: string): WorkspaceQueueState {
    let state = this.queues.get(cwd);
    if (!state) {
      state = {
        workspaceEpoch: 0,
        targetEpochs: new Map(),
        pendingByTarget: new Map(),
        activeWrite: null,
        draining: null,
        paused: 0,
        barrier: null,
        pendingRepairs: new Set(),
      };
      this.queues.set(cwd, state);
    }
    return state;
  }

  private getTargetEpoch(state: WorkspaceQueueState, target: string): number {
    return state.targetEpochs.get(target) ?? 0;
  }

  private isEntryCurrent(state: WorkspaceQueueState, target: string, workspaceEpoch: number, targetEpoch: number): boolean {
    return state.workspaceEpoch === workspaceEpoch && this.getTargetEpoch(state, target) === targetEpoch;
  }

  private readText(file: string): string {
    const pending = this.latestByFile.get(file);
    if (pending) {
      const state = this.queues.get(pending.cwd);
      if (state && this.isEntryCurrent(state, file, pending.workspaceEpoch, pending.targetEpoch)) {
        return pending.data;
      }
    }
    return readFileSync(file, 'utf8');
  }

  private clearLatestIfMatch(target: string, entry: LatestFileEntry): void {
    if (this.latestByFile.get(target) === entry) {
      this.latestByFile.delete(target);
    }
  }

  private syncPendingTarget(cwd: string, target: string): void {
    const latest = this.latestByFile.get(target);
    const state = this.queues.get(cwd);
    if (!latest || !state || latest.cwd !== cwd || !this.isEntryCurrent(state, target, latest.workspaceEpoch, latest.targetEpoch)) {
      return;
    }
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    replaceFileSynced(`${target}.${randomUUID()}`, target, latest.data);
    this.invalidateTargets(cwd, [target]);
  }

  private invalidateTargets(
    cwd: string,
    targets: readonly string[],
  ): { state: WorkspaceQueueState; hadDraining: Promise<void> | null; activeConflict: QueuedWrite | null } {
    const state = this.queueState(cwd);
    const hadDraining = state.draining;
    const activeConflict = state.activeWrite && targets.includes(state.activeWrite.target) ? state.activeWrite : null;
    for (const target of targets) {
      state.targetEpochs.set(target, this.getTargetEpoch(state, target) + 1);
      state.pendingByTarget.delete(target);
      const latest = this.latestByFile.get(target);
      if (latest?.cwd === cwd) this.latestByFile.delete(target);
    }
    return { state, hadDraining, activeConflict };
  }

  private reconcileActiveTarget(
    cwd: string,
    state: WorkspaceQueueState,
    hadDraining: Promise<void> | null,
    activeConflict: QueuedWrite | null,
    targetsToCheck: readonly string[],
    roomId: string | undefined,
  ): void {
    if (!hadDraining || !activeConflict || !targetsToCheck.includes(activeConflict.target)) return;
    const target = activeConflict.target;
    const expectedWorkspaceEpoch = state.workspaceEpoch;
    const expectedTargetEpoch = this.getTargetEpoch(state, target);
    let desiredDisk: string | null = null;
    try {
      desiredDisk = readFileSync(target, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return;
    }
    const repair = hadDraining.catch(() => {}).then(() => {
      if (!this.isEntryCurrent(state, target, expectedWorkspaceEpoch, expectedTargetEpoch)) return;
      let currentDisk: string | null = null;
      try {
        currentDisk = readFileSync(target, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          this.onWriteError?.(cwd, roomId, error);
          return;
        }
      }
      if (currentDisk !== desiredDisk) {
        if (desiredDisk === null) {
          rmSync(target, { force: true });
        } else {
          mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
          replaceFileSynced(`${target}.${randomUUID()}`, target, desiredDisk);
        }
      }
    }).catch((error: unknown) => {
      if (this.isEntryCurrent(state, target, expectedWorkspaceEpoch, expectedTargetEpoch)) {
        this.onWriteError?.(cwd, roomId, error);
      }
    });
    state.pendingRepairs.add(repair);
    void repair.finally(() => {
      state.pendingRepairs.delete(repair);
    });
  }

  private enqueueWrite(cwd: string, target: string, data: string, roomId?: string): void {
    const state = this.queueState(cwd);
    const workspaceEpoch = state.workspaceEpoch;
    const targetEpoch = this.getTargetEpoch(state, target);
    const item: QueuedWrite = {
      target,
      ...(roomId !== undefined ? { roomId } : {}),
      data,
      workspaceEpoch,
      targetEpoch,
    };
    // Re-insert so FIFO order across distinct targets stays intact while duplicate targets coalesce to the newest data.
    state.pendingByTarget.delete(target);
    state.pendingByTarget.set(target, item);
    this.latestByFile.set(target, { cwd, workspaceEpoch, targetEpoch, data });
    if (!state.draining && state.paused === 0) {
      state.draining = this.drainQueue(cwd, state);
    }
  }

  private async drainQueue(cwd: string, state: WorkspaceQueueState): Promise<void> {
    try {
      while (state.paused === 0 && state.pendingByTarget.size > 0) {
        const next = state.pendingByTarget.entries().next();
        if (next.done) break;
        const [target, item] = next.value;
        state.pendingByTarget.delete(target);
        if (!this.isEntryCurrent(state, target, item.workspaceEpoch, item.targetEpoch)) continue;
        const latestSnapshot = this.latestByFile.get(target);
        state.activeWrite = item;
        try {
          await replaceFileAsync(
            `${target}.${randomUUID()}`,
            target,
            item.data,
            () => this.isEntryCurrent(state, target, item.workspaceEpoch, item.targetEpoch),
          );
          if (
            latestSnapshot
            && latestSnapshot.cwd === cwd
            && latestSnapshot.workspaceEpoch === item.workspaceEpoch
            && latestSnapshot.targetEpoch === item.targetEpoch
            && latestSnapshot.data === item.data
          ) {
            this.clearLatestIfMatch(target, latestSnapshot);
          }
        } catch (error) {
          if (this.isEntryCurrent(state, target, item.workspaceEpoch, item.targetEpoch)) {
            this.onWriteError?.(cwd, item.roomId, error);
          }
        } finally {
          state.activeWrite = null;
        }
      }
    } finally {
      state.draining = null;
      if (state.paused === 0 && state.pendingByTarget.size > 0) {
        state.draining = this.drainQueue(cwd, state);
      }
    }
  }

  /** Serializes a synchronous room handoff against the workspace write queue and any active repairs. */
  async runSerialized<T>(cwd: string, fn: () => T): Promise<T> {
    const state = this.queueState(cwd);
    const prev = state.barrier;
    let release!: () => void;
    const mine = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = (prev ? prev.catch(() => {}) : Promise.resolve()).then(() => mine);
    state.barrier = chained;
    if (prev) await prev.catch(() => {});
    state.paused += 1;
    try {
      while (state.draining || state.pendingRepairs.size > 0) {
        if (state.draining) await state.draining;
        if (state.pendingRepairs.size > 0) await Promise.allSettled([...state.pendingRepairs]);
      }
      return fn();
    } finally {
      state.paused -= 1;
      if (state.paused === 0 && !state.draining && state.pendingByTarget.size > 0) {
        state.draining = this.drainQueue(cwd, state);
      }
      if (state.barrier === chained) state.barrier = null;
      release();
    }
  }

  /** Cancels any pending or in-flight async writes for a workspace so they abort before rename. */
  cancelPending(cwd: string): void {
    const state = this.queueState(cwd);
    state.workspaceEpoch += 1;
    state.pendingByTarget.clear();
    for (const [file, entry] of this.latestByFile) {
      if (entry.cwd === cwd) this.latestByFile.delete(file);
    }
  }

  /** Waits for queued async writes, active barriers, and reconciliation repairs to finish. */
  async flush(cwd?: string): Promise<void> {
    if (cwd !== undefined) {
      const state = this.queues.get(cwd);
      while (state && (state.barrier || state.draining || state.pendingRepairs.size > 0)) {
        if (state.barrier) await state.barrier.catch(() => {});
        if (state.draining) await state.draining;
        if (state.pendingRepairs.size > 0) await Promise.allSettled([...state.pendingRepairs]);
      }
      return;
    }
    let pending: Promise<void>[];
    do {
      pending = [];
      for (const state of this.queues.values()) {
        if (state.barrier) pending.push(state.barrier);
        if (state.draining) pending.push(state.draining);
        for (const repair of state.pendingRepairs) pending.push(repair);
      }
      if (pending.length > 0) await Promise.allSettled(pending);
    } while (pending.length > 0);
  }

  private readLegacyRecordId(cwd: string): string | null | undefined {
    const record = this.recordPath(cwd);
    if (!record) return undefined;
    try {
      const parsed = JSON.parse(this.readText(record)) as { id?: unknown };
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

  /** The chat the workspace shows, or the one with this id. */
  getRoomSnapshotFromRecord(cwd: string, id?: string): ConversationSnapshot | null {
    const shown = this.roomRecordPath(cwd);
    if (!shown) return null;
    const pointed = this.readLegacyRecordId(cwd);
    const wanted = id ?? pointed;
    // The app may have been closed between moving a file and naming it, so either place counts.
    const other = wanted ? this.otherRoomPath(cwd, wanted) : undefined;
    const saved = (wanted === null ? null : this.snapshotIn(shown, wanted)) ?? (other ? this.snapshotIn(other, wanted!) : null);
    return saved ?? (id === undefined || id === pointed ? this.namedOnly(cwd) : null);
  }

  /** The chat in one file; null when it is damaged, from another version, or not the one asked for. */
  snapshotIn(file: string, id?: string): ConversationSnapshot | null {
      try {
        const parsed = JSON.parse(this.readText(file)) as Partial<PersistedRoomRecord>;
        if ((id === undefined || id === parsed?.id) && parsed?.version === ROOM_RECORD_VERSION && typeof parsed.id === 'string' && Array.isArray(parsed.participants)) {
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
                ...(participants.some((p) => p.id === parsed.backupParticipantId) ? { backupParticipantId: parsed.backupParticipantId } : {}),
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
    return null;
  }

  /** A chat of which only the name was saved. */
  private namedOnly(cwd: string): ConversationSnapshot | null {
    const record = this.recordPath(cwd);
    if (!record) return null;
    try {
      const { id, agent } = JSON.parse(this.readText(record));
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

  recordPath(cwd: string): string | undefined {
    return this.recordsDir && join(this.recordsDir(), createHash('sha256').update(cwd).digest('hex') + '.json');
  }

  roomRecordPath(cwd: string): string | undefined {
    return this.recordsDir && join(this.recordsDir(), 'rooms', createHash('sha256').update(cwd).digest('hex') + '.json');
  }

  /** Where a chat is that the workspace does not show. An id comes from the page, so only one that is a plain name counts. */
  private otherRoomPath(cwd: string, id: string): string | undefined {
    if (!this.recordsDir || !/^[\w-]{1,64}$/.test(id)) return undefined;
    return join(this.otherRoomsDir(cwd), `${id}.json`);
  }

  private otherRoomsDir(cwd: string): string {
    return join(this.recordsDir!(), 'rooms', createHash('sha256').update(cwd).digest('hex'));
  }

  /** Where the output of a workspace's steps is, for all its chats: it goes when they do. That of a helper's steps is kept as long, although the helper itself is not saved. */
  outputDir(cwd: string): string | undefined {
    return this.recordsDir && join(this.otherRoomsDir(cwd), 'output');
  }

  /** The files of every saved chat of a workspace, the shown one first. */
  savedRoomFiles(cwd: string): string[] {
    const shown = this.roomRecordPath(cwd);
    if (!shown) return [];
    const dir = this.otherRoomsDir(cwd);
    let others: string[] = [];
    try {
      others = readdirSync(dir).filter((name) => name.endsWith('.json')).map((name) => join(dir, name));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    return [shown, ...others];
  }

  /** Which chat a file holds; undefined when there is none, or a damaged one. */
  private savedId(file: string): string | undefined {
    try {
      const id = (JSON.parse(this.readText(file)) as { id?: unknown })?.id;
      return typeof id === 'string' ? id : undefined;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
      return undefined;
    }
  }

  /**
   * The app may have been closed between moving a file and naming it. The shown file then holds another chat than the
   * pointer names, and the first save would write over the only copy of it. So the files are put right before that.
   */
  private settle(cwd: string): void {
    const shown = this.roomRecordPath(cwd);
    if (!shown || this.settled.has(cwd)) return;
    const named = this.readLegacyRecordId(cwd);
    if (named && this.savedId(shown) !== named) {
      this.putAside(cwd);
      const own = this.otherRoomPath(cwd, named);
      if (own && existsSync(own)) renameSync(own, shown);
    }
    this.settled.add(cwd);
  }

  /** Moves the shown chat to a file of its own, and says which; undefined when there is none to keep. */
  private putAside(cwd: string): string | undefined {
    const shown = this.roomRecordPath(cwd)!;
    const id = this.savedId(shown);
    const aside = id === undefined ? undefined : this.otherRoomPath(cwd, id);
    if (!aside) return undefined;
    mkdirSync(dirname(aside), { recursive: true, mode: 0o700 });
    renameSync(shown, aside);
    return aside;
  }

  /**
   * Saves a new chat and names it as the shown one; with `replace`, it takes the place of the one before. The name comes
   * last and is written in one step, so until then the one before is still the shown one. When it fails, nothing changed.
   */
  startRoom(cwd: string, room: ConversationRoom, agent: ConversationAgent, sessionId: string | undefined, replace: boolean): void {
    const shown = this.roomRecordPath(cwd);
    if (!shown) return;
    const pointer = this.recordPath(cwd);
    const handoffTargets = [shown, ...(pointer ? [pointer] : [])];
    this.syncPendingTarget(cwd, shown);
    this.settle(cwd);
    const { state, hadDraining, activeConflict } = this.invalidateTargets(cwd, handoffTargets);
    const aside = this.putAside(cwd);
    try {
      this.writeRoomRecord(cwd, room, true, { sync: true });
      this.writeRecord(cwd, room.id, agent, sessionId, { sync: true });
    } catch (error) {
      try {
        if (aside) renameSync(aside, shown);
        else rmSync(shown, { force: true });
      } catch {
        // The next save puts the files right.
        this.settled.delete(cwd);
      }
      this.reconcileActiveTarget(cwd, state, hadDraining, activeConflict, handoffTargets, room.id);
      throw error;
    }
    this.reconcileActiveTarget(cwd, state, hadDraining, activeConflict, handoffTargets, room.id);
    if (!replace || !aside) return;
    try {
      rmSync(aside, { force: true });
    } catch {
      // It stays in the list, with nothing in it.
    }
  }

  /** Makes a saved chat the shown one. */
  showRoom(cwd: string, id: string, agent: ConversationAgent, sessionId?: string): void {
    const shown = this.roomRecordPath(cwd);
    const other = this.otherRoomPath(cwd, id);
    if (!shown || !other) return;
    const pointer = this.recordPath(cwd);
    const handoffTargets = [shown, other, ...(pointer ? [pointer] : [])];
    this.syncPendingTarget(cwd, shown);
    this.syncPendingTarget(cwd, other);
    this.settle(cwd);
    const { state, hadDraining, activeConflict } = this.invalidateTargets(cwd, handoffTargets);
    const aside = this.putAside(cwd);
    let moved = false;
    try {
      if (existsSync(other)) {
        renameSync(other, shown);
        moved = true;
      }
      this.writeRecord(cwd, id, agent, sessionId, { sync: true });
    } catch (error) {
      try {
        if (moved) renameSync(shown, other);
        if (aside) renameSync(aside, shown);
      } catch {
        this.settled.delete(cwd);
      }
      this.reconcileActiveTarget(cwd, state, hadDraining, activeConflict, handoffTargets, id);
      throw error;
    }
    this.reconcileActiveTarget(cwd, state, hadDraining, activeConflict, handoffTargets, id);
  }

  /** Removes every chat of a workspace. */
  forget(cwd: string): void {
    const record = this.recordPath(cwd);
    if (!record) return;
    this.cancelPending(cwd);
    this.settled.delete(cwd);
    // The pointer last: when this is cut short, what is left is still known to belong here.
    rmSync(this.otherRoomsDir(cwd), { recursive: true, force: true });
    rmSync(this.roomRecordPath(cwd)!, { force: true });
    rmSync(record, { force: true });
  }

  hydrateRoomFromRecord(cwd: string, roomId: string): ConversationRoom | null {
    for (const file of [this.roomRecordPath(cwd), this.otherRoomPath(cwd, roomId)]) {
      const room = file ? this.roomIn(file, roomId) : null;
      if (room) return room;
    }
    return null;
  }

  private roomIn(file: string, roomId: string): ConversationRoom | null {
    try {
      const parsed = JSON.parse(this.readText(file)) as Partial<PersistedRoomRecord>;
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
          ...(typeof item.requestedModel === 'string' && item.requestedModel ? { requestedModel: item.requestedModel } : {}),
          ...(typeof item.requestedEffort === 'string' && item.requestedEffort ? { requestedEffort: item.requestedEffort } : {}),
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
        backupParticipantId: typeof parsed.backupParticipantId === 'string' && participants.has(parsed.backupParticipantId)
          ? parsed.backupParticipantId
          : null,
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
      syncSnapshot(room);
      return room;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || error instanceof SyntaxError) return null;
      throw error;
    }
  }

  /** The record keeps the agent's own session id once known, so the conversation can be opened again later. */
  writeRecord(cwd: string, id: string, agent: ConversationAgent, sessionId?: string, options?: { sync?: boolean }): void {
    const record = this.recordPath(cwd);
    if (!record) return;
    const data = JSON.stringify({ id, agent, ...(sessionId ? { sessionId } : {}) });
    if (options?.sync) {
      this.invalidateTargets(cwd, [record]);
      mkdirSync(dirname(record), { recursive: true, mode: 0o700 });
      const temporary = record + '.' + id;
      replaceFileSynced(temporary, record, data);
      return;
    }
    this.enqueueWrite(cwd, record, data, id);
  }

  writeRoomRecord(cwd: string, room: ConversationRoom, shown = true, options?: { sync?: boolean }): void {
    const record = shown ? this.roomRecordPath(cwd) : this.otherRoomPath(cwd, room.id);
    if (!record) return;
    this.settle(cwd);
    const safeEntries = room.entries.map((entry) => {
      if (entry.kind === 'sign-in' && 'url' in entry) {
        const { url: _url, ...rest } = entry;
        return rest;
      }
      // Only needed to answer it, and it may hold whole files.
      if (entry.kind === 'permission' && 'full' in entry) {
        const { full: _full, ...kept } = entry;
        return kept;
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
      ...(room.backupParticipantId ? { backupParticipantId: room.backupParticipantId } : {}),
      turnOrder: normalizedTurnOrder(room),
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
        ...(participant.requestedModel ? { requestedModel: participant.requestedModel } : {}),
        ...(participant.requestedEffort ? { requestedEffort: participant.requestedEffort } : {}),
      })),
      leftParticipants: room.leftParticipants,
      entries: safeEntries,
      entryMeta: room.entryMeta,
    };
    const data = JSON.stringify(payload);
    if (options?.sync) {
      this.invalidateTargets(cwd, [record]);
      mkdirSync(dirname(record), { recursive: true, mode: 0o700 });
      const temporary = `${record}.${randomUUID()}`;
      replaceFileSynced(temporary, record, data);
      return;
    }
    this.enqueueWrite(cwd, record, data, room.id);
  }
}
