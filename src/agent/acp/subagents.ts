/** The helpers an agent starts: what each is doing, what it was asked, and what it found. */
import type * as acp from '@agentclientprotocol/sdk/unstable';
import type {
  ConversationSubagent, ConversationSubagentStatus, ConversationSubagentTraceEntry,
} from '../conversation-types.js';
import {
  extractActivityPaths, normalizeToolKind, normalizeToolStatus, textFromContentArray, textFromContentBlock,
} from './content.js';
import type { AcpActivity } from './content.js';

export type AcpSubagentSnapshot = Omit<
  ConversationSubagent,
  'participantId' | 'participantLabel' | 'participantHarness' | 'anchorEntryIndex'
> & { replayed?: boolean };

const MAX_SUBAGENTS_PER_SESSION = 50;
const MAX_SUBAGENT_TRACE_ENTRIES = 120;
const MAX_SUBAGENT_ENTRY_CHARS = 12_000;
const MAX_PENDING_SUBAGENT_CHUNKS = 32;
const PENDING_SUBAGENT_CHUNK_TTL_MS = 30_000;

interface InternalSubagentState {
  sessionId: string;
  parentSessionId: string;
  title: string;
  description?: string;
  descriptionExplicit?: boolean;
  status: ConversationSubagentStatus;
  sawRunning: boolean;
  pendingInputs: number;
  preInputStatus: ConversationSubagentStatus;
  latestAction?: string;
  finding?: string;
  error?: string;
  startedAt: number;
  updatedAt: number;
  endedAt?: number;
  activities: Map<string, AcpActivity>;
  trace: ConversationSubagentTraceEntry[];
  truncated?: boolean;
}

/** What the sub-agents need to know from the chat with their agent. */
export interface SubagentHost {
  /** The session of the agent itself. */
  ownSession(): string | null;
  /** Whether the agent is repeating an earlier session. */
  isReplaying(): boolean;
  /** Whether the agent's messages belong to this chat yet. */
  isListening(): boolean;
  /** A helper did something, so the turn was not empty. */
  didSomething(): void;
  /** These helpers were stopped: nobody waits for the answers to their requests. */
  cancelRequestsOf(sessionIds: ReadonlySet<string>): void;
  emit(event: string, ...args: unknown[]): void;
}

export class Subagents {
  private readonly byId = new Map<string, InternalSubagentState>();
  private readonly messages = new Map<string, { sessionId: string; entryIndex: number }>();
  private readonly messageMeta = new Map<string, { childSessionId: string; entryKind: 'task' | 'finding'; candidateIds: string[] }>();
  private readonly pendingChunks = new Map<string, { text: string; updatedAt: number }>();

  constructor(private readonly host: SubagentHost) {}

  has(sessionId: string): boolean {
    return this.byId.has(sessionId);
  }

  /** A step of a helper, by the id its agent gave it. */
  step(sessionId: string, toolCallId: string): AcpActivity | undefined {
    return this.byId.get(sessionId)?.activities.get(toolCallId);
  }

  clear(): void {
    this.byId.clear();
    this.messages.clear();
    this.messageMeta.clear();
    this.pendingChunks.clear();
  }

  /** A helper waits for the person. */
  beginInput(childSessionId: string): void {
    const child = this.byId.get(childSessionId);
    if (!child) return;
    if (child.pendingInputs === 0) child.preInputStatus = child.status;
    child.pendingInputs += 1;
    child.status = 'needs-input';
    child.endedAt = undefined;
    child.updatedAt = Date.now();
    this.report(child);
  }

  /** One request of a helper is over. */
  releaseInput(childSessionId: string): void {
    const child = this.byId.get(childSessionId);
    if (!child || child.pendingInputs === 0) return;
    child.pendingInputs -= 1;
    if (child.pendingInputs === 0 && child.status === 'needs-input') {
      child.status = child.preInputStatus === 'needs-input' ? 'running' : child.preInputStatus;
      child.updatedAt = Date.now();
      this.report(child);
    }
  }

  /** A helper started, changed or ended. */
  update(parentSessionId: string, update: Record<string, unknown>): void {
    const childId = update.sessionId;
    const expectedRoot = this.host.ownSession();
    if (typeof childId !== 'string' || !childId.trim() || (expectedRoot && childId === expectedRoot)) return;
    const now = Date.now();
    let child = this.byId.get(childId);
    if (!child) {
      if (this.byId.size >= MAX_SUBAGENTS_PER_SESSION && !this.dropOldest()) return;
      child = {
        sessionId: childId,
        parentSessionId,
        title: '',
        status: 'unknown',
        sawRunning: false,
        pendingInputs: 0,
        preInputStatus: 'unknown',
        startedAt: now,
        updatedAt: now,
        activities: new Map(),
        trace: [],
      };
      this.byId.set(childId, child);
    }

    if (Object.hasOwn(update, 'title')) {
      if (update.title === null) child.title = '';
      else if (typeof update.title === 'string') child.title = update.title.trim().slice(0, 200);
    }
    if (Object.hasOwn(update, 'description')) {
      if (update.description === null) {
        child.description = undefined;
        child.descriptionExplicit = false;
      } else if (typeof update.description === 'string') {
        child.description = this.clamp(child, update.description);
        child.descriptionExplicit = true;
      }
    }
    if (Object.hasOwn(update, 'state')) {
      const stateObj = update.state;
      let nextStatus: ConversationSubagentStatus | undefined;
      if (stateObj === null) {
        nextStatus = 'unknown';
      } else if (stateObj && typeof stateObj === 'object') {
        const stateRecord = stateObj as { state?: unknown; stopReason?: unknown; error?: unknown; message?: unknown };
        const rawState = stateRecord.state;
        if (rawState === 'running') {
          child.sawRunning = true;
          nextStatus = 'running';
          child.endedAt = undefined;
          child.error = undefined;
        } else if (rawState === 'requires_action') {
          nextStatus = 'needs-input';
          child.endedAt = undefined;
        } else if (rawState === 'idle') {
          if (stateRecord.stopReason === 'error') {
            nextStatus = 'failed';
            const rawError = stateRecord.error;
            const errText = typeof rawError === 'string'
              ? rawError
              : rawError && typeof rawError === 'object' && typeof (rawError as { message?: unknown }).message === 'string'
                ? (rawError as { message: string }).message
                : typeof stateRecord.message === 'string'
                  ? stateRecord.message
                  : undefined;
            child.error = errText ? this.clamp(child, errText) : undefined;
          } else if (stateRecord.stopReason === 'cancelled') {
            nextStatus = 'stopped';
            this.host.cancelRequestsOf(this.withDescendants(child.sessionId));
          } else {
            nextStatus = child.sawRunning ? 'done' : 'idle';
          }
          if (child.endedAt === undefined) child.endedAt = now;
        } else if (rawState === 'unknown') {
          nextStatus = 'unknown';
        }
      }
      if (nextStatus !== undefined) {
        const terminal = nextStatus === 'done' || nextStatus === 'failed' || nextStatus === 'stopped';
        child.preInputStatus = nextStatus === 'needs-input' ? child.preInputStatus : nextStatus;
        child.status = child.pendingInputs > 0 && !terminal ? 'needs-input' : nextStatus;
      }
    }
    if (!this.host.isReplaying() && this.host.isListening()) {
      this.host.didSomething();
    }
    child.updatedAt = now;
    this.report(child);
  }

  /** A message between an agent and its helper: the task it gets, or what it found. */
  message(
    notificationSessionId: string,
    kindName: 'session_message' | 'session_message_chunk',
    update: Record<string, unknown>,
  ): void {
    const senderSessionId = typeof update.senderSessionId === 'string' ? update.senderSessionId : undefined;
    const recipientSessionId = typeof update.recipientSessionId === 'string' ? update.recipientSessionId : undefined;
    const messageId = typeof update.messageId === 'string' ? update.messageId : undefined;
    const senderMessageId = typeof update.senderMessageId === 'string' ? update.senderMessageId : undefined;
    const recipientMessageId = typeof update.recipientMessageId === 'string' ? update.recipientMessageId : undefined;
    if (!messageId) return;

    const metaKey = `${notificationSessionId}:${messageId}`;
    const hasExplicitContent = Object.hasOwn(update, 'content');
    const explicitClear = kindName === 'session_message'
      && hasExplicitContent
      && (update.content === null || (Array.isArray(update.content) && update.content.length === 0));
    const rawText = kindName === 'session_message'
      ? textFromContentArray(update.content)
      : textFromContentBlock(update.content);

    // Priority: known recipient (task) -> known sender (finding) -> notification owner -> cached metadata.
    let child: InternalSubagentState | undefined;
    let entryKind: 'task' | 'finding' = 'task';
    if (recipientSessionId && this.byId.has(recipientSessionId)) {
      child = this.byId.get(recipientSessionId);
      entryKind = 'task';
    } else if (senderSessionId && this.byId.has(senderSessionId)) {
      child = this.byId.get(senderSessionId);
      entryKind = 'finding';
    } else if (this.byId.has(notificationSessionId)) {
      child = this.byId.get(notificationSessionId);
      entryKind = senderSessionId === notificationSessionId ? 'finding' : 'task';
    } else {
      const savedMeta = this.messageMeta.get(metaKey);
      if (savedMeta && this.byId.has(savedMeta.childSessionId)) {
        child = this.byId.get(savedMeta.childSessionId);
        entryKind = savedMeta.entryKind;
      }
    }
    if (!child) {
      if (kindName === 'session_message_chunk' && rawText) {
        const now = Date.now();
        for (const [key, entry] of this.pendingChunks) {
          if (now - entry.updatedAt > PENDING_SUBAGENT_CHUNK_TTL_MS) {
            this.pendingChunks.delete(key);
          }
        }
        const prev = this.pendingChunks.get(metaKey)?.text ?? '';
        if (this.pendingChunks.has(metaKey)) {
          this.pendingChunks.delete(metaKey);
        } else {
          while (this.pendingChunks.size >= MAX_PENDING_SUBAGENT_CHUNKS) {
            const oldestKey = this.pendingChunks.keys().next().value;
            if (oldestKey === undefined) break;
            this.pendingChunks.delete(oldestKey);
          }
        }
        this.pendingChunks.set(metaKey, {
          text: (prev + rawText).slice(0, MAX_SUBAGENT_ENTRY_CHARS),
          updatedAt: now,
        });
      }
      return;
    }

    const priorMeta = this.messageMeta.get(metaKey);
    const mergedCandidateIds = [...new Set([
      messageId,
      ...(senderMessageId ? [senderMessageId] : []),
      ...(recipientMessageId ? [recipientMessageId] : []),
      ...(priorMeta?.childSessionId === child.sessionId ? priorMeta.candidateIds : []),
    ])];
    // Retain metadata even when this upsert carries no content yet so subsequent chunks route correctly.
    this.messageMeta.set(metaKey, {
      childSessionId: child.sessionId,
      entryKind,
      candidateIds: mergedCandidateIds,
    });

    const rawBuffered = this.pendingChunks.get(metaKey);
    if (rawBuffered !== undefined) this.pendingChunks.delete(metaKey);
    const bufferedChunk = rawBuffered && Date.now() - rawBuffered.updatedAt <= PENDING_SUBAGENT_CHUNK_TTL_MS
      ? rawBuffered
      : undefined;
    const text = explicitClear
      ? ''
      : bufferedChunk
        ? (kindName === 'session_message_chunk' ? `${bufferedChunk.text}${rawText}` : (rawText || bufferedChunk.text))
        : rawText;

    const candidateKeys = mergedCandidateIds.map((id) => `${child!.sessionId}:${id}`);
    let existing: { sessionId: string; entryIndex: number } | undefined;
    for (const key of candidateKeys) {
      const hit = this.messages.get(key);
      if (hit && hit.sessionId === child.sessionId) {
        existing = hit;
        break;
      }
    }

    const storeKeys = (entryIndex: number) => {
      for (const key of candidateKeys) {
        // Store a distinct ref object per key so trace trimming adjusts each key's index exactly once.
        this.messages.set(key, { sessionId: child!.sessionId, entryIndex });
      }
    };

    const now = Date.now();
    if (existing) {
      storeKeys(existing.entryIndex);
      const target = child.trace[existing.entryIndex];
      if (target && target.kind !== 'activity') {
        if (explicitClear) {
          target.text = '';
          if (target.kind === 'finding') child.finding = undefined;
          if (target.kind === 'task' && !child.descriptionExplicit) child.description = undefined;
          child.updatedAt = now;
          this.report(child);
        } else if (text) {
          if (kindName === 'session_message_chunk') {
            target.text = this.clamp(child, target.text + text);
          } else {
            target.text = this.clamp(child, text);
          }
          if (target.kind === 'finding') child.finding = target.text.slice(0, 400);
          if (target.kind === 'task' && !child.descriptionExplicit) child.description = target.text.slice(0, 400);
          child.updatedAt = now;
          this.report(child);
        }
      }
      return;
    }

    if (!text) return;
    const clamped = this.clamp(child, text);
    const entryIndex = this.addToTrace(child, { kind: entryKind, text: clamped, createdAt: now });
    storeKeys(entryIndex);
    if (clamped) {
      if (entryKind === 'finding') child.finding = clamped.slice(0, 400);
      if (entryKind === 'task' && !child.descriptionExplicit) child.description = clamped.slice(0, 400);
    }
    child.updatedAt = now;
    this.report(child);
  }

  /** What a helper itself says or does. */
  ownUpdate(
    sessionId: string,
    update: acp.SessionUpdate,
    rawUpdate: Record<string, unknown>,
  ): void {
    const child = this.byId.get(sessionId);
    if (!child) return;
    const now = Date.now();
    if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
      const rawId = rawUpdate.toolCallId;
      if (typeof rawId !== 'string' || !rawId) return;
      const rawTitle = rawUpdate.title;
      const rawKind = rawUpdate.kind;
      const rawStatus = rawUpdate.status;
      const rawLocations = rawUpdate.locations;
      const existing = child.activities.get(rawId);
      if (update.sessionUpdate === 'tool_call' || !existing) {
        if (update.sessionUpdate === 'tool_call_update' && !(typeof rawTitle === 'string' && rawTitle.length > 0)) return;
        const activity: AcpActivity = {
          id: rawId,
          title: typeof rawTitle === 'string' ? rawTitle : '',
          kind: normalizeToolKind(rawKind) ?? 'other',
          status: normalizeToolStatus(rawStatus) ?? 'pending',
          paths: extractActivityPaths(rawLocations),
        };
        child.activities.set(rawId, activity);
        this.addToTrace(child, {
          kind: 'activity',
          id: activity.id,
          title: activity.title,
          status: activity.status,
          paths: [...activity.paths],
          tool: activity.kind,
          createdAt: now,
        });
        if (activity.title) child.latestAction = activity.title;
      } else {
        const next: AcpActivity = {
          id: rawId,
          title: typeof rawTitle === 'string' && rawTitle.length > 0 ? rawTitle : existing.title,
          kind: normalizeToolKind(rawKind) ?? existing.kind,
          status: normalizeToolStatus(rawStatus) ?? existing.status,
          paths: Array.isArray(rawLocations) ? extractActivityPaths(rawLocations) : [...existing.paths],
        };
        child.activities.set(rawId, next);
        let traceIndex = -1;
        for (let idx = child.trace.length - 1; idx >= 0; idx -= 1) {
          const entry = child.trace[idx]!;
          if (entry.kind === 'activity' && entry.id === rawId) {
            traceIndex = idx;
            break;
          }
        }
        const traceEntry: ConversationSubagentTraceEntry = {
          kind: 'activity',
          id: next.id,
          title: next.title,
          status: next.status,
          paths: [...next.paths],
          tool: next.kind,
          createdAt: traceIndex >= 0 ? child.trace[traceIndex]!.createdAt : now,
        };
        if (traceIndex >= 0) child.trace[traceIndex] = traceEntry;
        else this.addToTrace(child, traceEntry);
        if (next.title) child.latestAction = next.title;
      }
      child.updatedAt = now;
      this.report(child);
      return;
    }

    if (update.sessionUpdate === 'agent_message_chunk' || update.sessionUpdate === 'agent_thought_chunk') {
      const text = textFromContentBlock(rawUpdate.content);
      if (!text) return;
      const kind = update.sessionUpdate === 'agent_thought_chunk' ? 'thought' : 'agent';
      const last = child.trace.at(-1);
      if (last && last.kind === kind) {
        last.text = this.clamp(child, last.text + text);
      } else {
        this.addToTrace(child, { kind, text: this.clamp(child, text), createdAt: now });
      }
      if (kind === 'agent') {
        let summary: ConversationSubagentTraceEntry | undefined;
        for (let idx = child.trace.length - 1; idx >= 0; idx -= 1) {
          if (child.trace[idx]!.kind === 'agent') {
            summary = child.trace[idx];
            break;
          }
        }
        if (summary && summary.kind === 'agent') child.finding = summary.text.slice(0, 400);
      }
      child.updatedAt = now;
      this.report(child);
    }
  }

  private withDescendants(rootChildId: string): Set<string> {
    const subtree = new Set<string>([rootChildId]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const candidate of this.byId.values()) {
        if (!subtree.has(candidate.sessionId) && subtree.has(candidate.parentSessionId)) {
          subtree.add(candidate.sessionId);
          grew = true;
        }
      }
    }
    return subtree;
  }

  private clamp(child: InternalSubagentState, text: string): string {
    if (text.length <= MAX_SUBAGENT_ENTRY_CHARS) return text;
    child.truncated = true;
    return `${text.slice(0, MAX_SUBAGENT_ENTRY_CHARS)}…`;
  }

  private addToTrace(child: InternalSubagentState, entry: ConversationSubagentTraceEntry): number {
    child.trace.push(entry);
    if (child.trace.length > MAX_SUBAGENT_TRACE_ENTRIES) {
      const drop = child.trace.length - MAX_SUBAGENT_TRACE_ENTRIES;
      const dropped = child.trace.splice(0, drop);
      child.truncated = true;
      for (const [key, ref] of this.messages) {
        if (ref.sessionId !== child.sessionId) continue;
        if (ref.entryIndex < drop) this.messages.delete(key);
        else ref.entryIndex -= drop;
      }
      const liveActivityIds = new Set<string>();
      for (const kept of child.trace) {
        if (kept.kind === 'activity') liveActivityIds.add(kept.id);
      }
      for (const removed of dropped) {
        if (
          removed.kind === 'activity'
          && (removed.status === 'completed' || removed.status === 'failed' || removed.status === 'stopped')
          && !liveActivityIds.has(removed.id)
        ) {
          child.activities.delete(removed.id);
        }
      }
    }
    return child.trace.length - 1;
  }

  private dropOldest(): boolean {
    let victim: InternalSubagentState | undefined;
    let victimTime = Infinity;
    for (const candidate of this.byId.values()) {
      if (candidate.status === 'running' || candidate.status === 'needs-input') continue;
      const ts = candidate.endedAt ?? candidate.updatedAt;
      if (ts < victimTime) {
        victim = candidate;
        victimTime = ts;
      }
    }
    if (!victim) return false;
    this.byId.delete(victim.sessionId);
    for (const [key, ref] of this.messages) {
      if (ref.sessionId === victim.sessionId) this.messages.delete(key);
    }
    for (const [key, meta] of this.messageMeta) {
      if (meta.childSessionId === victim.sessionId) {
        this.messageMeta.delete(key);
        this.pendingChunks.delete(key);
      }
    }
    this.host.emit('subagent_removed', victim.sessionId);
    return true;
  }

  private report(child: InternalSubagentState): void {
    this.host.emit('subagent_update', {
      sessionId: child.sessionId,
      parentSessionId: child.parentSessionId,
      title: child.title,
      ...(child.description !== undefined ? { description: child.description } : {}),
      status: child.status,
      ...(child.latestAction !== undefined ? { latestAction: child.latestAction } : {}),
      ...(child.finding !== undefined ? { finding: child.finding } : {}),
      ...(child.error !== undefined ? { error: child.error } : {}),
      startedAt: child.startedAt,
      updatedAt: child.updatedAt,
      ...(child.endedAt !== undefined ? { endedAt: child.endedAt } : {}),
      trace: child.trace.map((entry) => entry.kind === 'activity' ? { ...entry, paths: [...entry.paths] } : { ...entry }),
      ...(child.truncated ? { truncated: true } : {}),
      replayed: this.host.isReplaying(),
    } satisfies AcpSubagentSnapshot);
  }
}
