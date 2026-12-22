import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { CHAT_HARNESSES, type ConversationAgent } from './acp/catalogue.js';
import { FILES_END, FILES_START, conversationFilePath } from './conversation-files.js';
export { parseMentionTargets } from './conversation-mentions.js';
import { agentAccess } from './conversation-types.js';
import { limitAttention, newestLimits, shortLimitName } from './usage-limits.js';
import type {
  AgentAccess,
  ConversationEntry,
  ConversationLimits,
  ConversationRoomSnapshot,
  RoomAgentRole,
  RoomEntryMeta,
  RoomParticipantSnapshot,
} from './conversation-types.js';

export const NOTE_START = '<contextspace-note source="contextspace-app">';
export const NOTE_END = '</contextspace-note>';
export const ROOM_DELTA_START = '<contextspace-room-delta source="contextspace-app">';
export const ROOM_DELTA_END = '</contextspace-room-delta>';
export const ROOM_ROSTER_START = '<contextspace-room-roster source="contextspace-app">';
export const ROOM_ROSTER_END = '</contextspace-room-roster>';

const ENVELOPES: readonly { start: string; end: string }[] = [
  { start: NOTE_START, end: NOTE_END },
  { start: ROOM_DELTA_START, end: ROOM_DELTA_END },
  { start: ROOM_ROSTER_START, end: ROOM_ROSTER_END },
  { start: FILES_START, end: FILES_END },
];

/** Escape envelope tag openings inside injected content so replay stripping never cuts at the wrong boundary. */
export function escapeEnvelopeTags(text: string): string {
  return text.replace(/<(\/?)contextspace-(note|room-delta|room-roster|files)/gi, '‹$1contextspace-$2');
}

/**
 * Strip every ContextSpace-authored envelope from replayed user text (including an incomplete envelope
 * still streaming at the end), while leaving bare tags typed by the person untouched.
 */
export function stripContextSpaceEnvelopes(text: string): string {
  let shown = '';
  let rest = text;
  while (rest.length > 0) {
    let earliestAt = -1;
    let earliestEnvelope: { start: string; end: string } | undefined;
    for (const envelope of ENVELOPES) {
      const at = rest.indexOf(envelope.start);
      if (at >= 0 && (earliestAt < 0 || at < earliestAt)) {
        earliestAt = at;
        earliestEnvelope = envelope;
      }
    }
    if (earliestAt < 0 || !earliestEnvelope) return shown + rest;
    shown = (shown + rest.slice(0, earliestAt)).replace(/\n+$/, '');
    const end = rest.indexOf(earliestEnvelope.end, earliestAt + earliestEnvelope.start.length);
    if (end < 0) return shown;
    rest = rest.slice(end + earliestEnvelope.end.length).replace(/^\n+/, '');
    if (shown && rest) shown += '\n\n';
  }
  return shown;
}

export function formatRoleLabel(role: RoomAgentRole): string {
  switch (role) {
    case 'builder': return 'Builder';
    case 'reviewer': return 'Reviewer';
    case 'architect': return 'Architect';
    default: return '';
  }
}

export function formatAuthorLabel(alias: string, role: RoomAgentRole): string {
  const roleLabel = formatRoleLabel(role);
  return roleLabel ? `${alias} (${roleLabel})` : alias;
}

const MAX_SINGLE_ENTRY_CHARS = 104_000;

/**
 * Build a `<contextspace-room-delta>` envelope containing finalized entries not yet delivered to `recipientId`.
 * Self-authored entries, `excludeEntryId`, and entries from currently streaming participants are skipped.
 * Chunks oldest-first up to `maxChars` without slicing a single entry (up to `MAX_SINGLE_ENTRY_CHARS`),
 * and returns ONLY the IDs actually included so omitted entries are never marked delivered.
 */
export function buildRoomDeltaNote(
  entries: readonly ConversationEntry[],
  entryMeta: readonly RoomEntryMeta[],
  deliveredIds: ReadonlySet<string>,
  recipientId: string,
  excludeEntryId: string,
  maxChars = 12_000,
  streamingParticipantIds?: ReadonlySet<string>,
  includeSelfHistory: boolean | number = false,
  /** The workspace folder: an agent may run in a repository below it, so files are named by their full path. */
  workspaceRoot = '',
): { note: string | null; batchEntryIds: string[] } {
  const collected: { entryId: string; line: string }[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    const meta = entryMeta[i];
    if (!entry || !meta) continue;
    if (entry.kind !== 'user' && entry.kind !== 'agent') continue;
    if (meta.entryId === excludeEntryId) continue;
    if (meta.turnModeLabel === 'agent-to-agent') continue;
    if (deliveredIds.has(meta.entryId)) continue;
    const isSelf = meta.participantId === recipientId;
    const selfEligible = includeSelfHistory === true
      || (typeof includeSelfHistory === 'number' && i < includeSelfHistory);
    if (isSelf && !selfEligible) continue;
    if (entry.kind === 'agent' && meta.participantId && streamingParticipantIds?.has(meta.participantId)) continue;
    const files = entry.files?.length ? `(files: ${entry.files.map((file) => join(workspaceRoot, conversationFilePath(file))).join(', ')})` : '';
    const text = [escapeEnvelopeTags(entry.text).trim(), files].filter(Boolean).join(' ');
    if (!text) continue;
    const speaker = entry.kind === 'user' ? 'You' : escapeEnvelopeTags(meta.authorLabel);
    collected.push({ entryId: meta.entryId, line: `[${isSelf ? `${speaker} (earlier)` : speaker}]: ${text}` });
  }

  if (!collected.length) return { note: null, batchEntryIds: [] };

  const kept: string[] = [];
  const batchEntryIds: string[] = [];
  let usedChars = 0;
  for (let i = 0; i < collected.length; i += 1) {
    const item = collected[i]!;
    const separator = kept.length > 0 ? 1 : 0;
    if (usedChars + separator + item.line.length <= maxChars) {
      kept.push(item.line);
      batchEntryIds.push(item.entryId);
      usedChars += separator + item.line.length;
    } else if (kept.length === 0) {
      kept.push(item.line.length <= MAX_SINGLE_ENTRY_CHARS
        ? item.line
        : `${item.line.slice(0, MAX_SINGLE_ENTRY_CHARS - 1)}…`);
      batchEntryIds.push(item.entryId);
      break;
    } else {
      break;
    }
  }
  const remainingCount = collected.length - batchEntryIds.length;

  const lines = [
    ROOM_DELTA_START,
    'Added by ContextSpace: messages in this room you have not seen yet.',
    ...kept,
  ];
  if (remainingCount > 0) {
    lines.push(`(${remainingCount} newer unseen ${remainingCount === 1 ? 'message' : 'messages'} deferred to the next turn.)`);
  }
  lines.push(ROOM_DELTA_END);
  return { note: lines.join('\n'), batchEntryIds };
}

export function bucketPercent(percent: number | null): number | null {
  if (typeof percent !== 'number' || !Number.isFinite(percent)) return null;
  const clamped = Math.max(0, Math.min(100, percent));
  return Math.floor(clamped / 10) * 10;
}

export function coarsenLimits(limits: ConversationLimits | null | undefined): ConversationLimits | null {
  if (!limits) return null;
  return {
    status: limits.status,
    resetsAt: limits.resetsAt,
    windows: limits.windows.map((window) => ({
      label: window.label,
      usedPercent: bucketPercent(window.usedPercent),
      resetsAt: window.resetsAt,
      status: window.status,
    })),
  };
}

function formatResetHint(resetsAt: number | null): string | null {
  if (typeof resetsAt !== 'number' || !Number.isFinite(resetsAt)) return null;
  return new Date(resetsAt).toISOString().slice(0, 16) + 'Z';
}

function coarseLimitsForDigest(limits: ConversationLimits | null | undefined, limitsReported: boolean | undefined) {
  if (!limitsReported) return 'notReported';
  if (!limits) return 'unknown';
  if (!limits.windows.length) return { status: limits.status, resetsAt: formatResetHint(limits.resetsAt), windows: [] };
  return {
    status: limits.status,
    windows: limits.windows.map((window) => ({
      label: window.label,
      bucket: bucketPercent(window.usedPercent),
      resetsAt: formatResetHint(window.resetsAt),
      status: window.status,
    })),
  };
}

function formatCoarseLimits(limits: ConversationLimits | null | undefined, limitsReported: boolean | undefined): string {
  if (!limitsReported) return 'limits: not reported';
  if (!limits) return 'limits: not reported yet';
  if (!limits.windows.length) {
    const reset = formatResetHint(limits.resetsAt);
    return reset ? `limits: ${limits.status} (resets ${reset})` : `limits: ${limits.status}`;
  }
  const parts = limits.windows.map((window) => {
    const bucket = bucketPercent(window.usedPercent);
    const name = shortLimitName(window.label);
    const shortLabel = name === '5-hour' ? '5h' : name;
    const value = bucket === null ? window.status : `~${bucket}%`;
    const reset = formatResetHint(window.resetsAt);
    return reset ? `${shortLabel} ${value} (resets ${reset})` : `${shortLabel} ${value}`;
  });
  return `limits: ${parts.join(', ')}`;
}

/**
 * What the sender of an agent message should know about the recipients' account limits, so it can wait or ask another
 * agent. Null while every recipient has room. Coarse like the roster: tens of percent, and never another agent's text.
 */
export function recipientLimitNote(
  recipients: readonly Pick<RoomParticipantSnapshot, 'agent' | 'alias'>[],
  participants: readonly Pick<RoomParticipantSnapshot, 'agent' | 'limits'>[],
  now = Date.now(),
): string | null {
  const notes = recipients.flatMap((recipient) => {
    const attention = limitAttention(newestLimits(participants, recipient.agent), now);
    if (!attention) return [];
    const limit = attention.window ? `${shortLimitName(attention.window.label)} limit` : 'usage limit';
    const reset = formatResetHint(attention.resetsAt);
    const share = bucketPercent(attention.window?.usedPercent ?? null);
    const state = attention.reached ? `has reached its ${limit}`
      : share === null ? `is close to its ${limit}` : `has used ~${share}% of its ${limit}`;
    return [`${escapeEnvelopeTags(recipient.alias)} ${state}${reset ? ` (resets ${reset})` : ''}.`];
  });
  return notes.length ? notes.join(' ') : null;
}

function roleInstruction(role: RoomAgentRole): string | null {
  switch (role) {
    case 'builder': return 'Your optional role is Builder: focus on implementing requested changes cleanly.';
    case 'reviewer': return 'Your optional role is Reviewer: focus on critical review, risks, and verification without taking over edits.';
    case 'architect': return 'Your optional role is Architect: focus on design, interfaces, and trade-offs.';
    default: return null;
  }
}

const MAX_ROSTER_FILES = 5;

const ACCESS_WORDS: Record<AgentAccess, string> = {
  edits: 'can edit',
  asks: 'asks before editing',
  'read-only': 'read-only',
};

/** Several agents may edit one folder at once. Nothing locks a file, so they are told how to stay out of each other's way. */
const BUILD_TOGETHER_NOTE = 'You share one folder and can work at the same time. Split the work: say which part you take and which part is for another agent, then keep to your part. '
  + 'Read a file again right before you change it, and never undo another agent\'s changes. A message reaches a working agent when its answer ends, so do not wait for a reply.';

function memoryBucket(tokens: number | null | undefined, size: number | null | undefined): number | null {
  if (typeof tokens !== 'number' || !Number.isFinite(tokens) || typeof size !== 'number' || !Number.isFinite(size) || size <= 0) {
    return null;
  }
  return bucketPercent((tokens / size) * 100);
}

/**
 * Build a concise `<contextspace-room-roster>` note when room composition, who may edit, changed files,
 * model/effort/role, contextScope, memory bucket, agentTalkMode, or 10%-bucketed limits have changed since `previousDigest`.
 */
export function buildRoomRosterNote(
  room: Pick<ConversationRoomSnapshot, 'participants' | 'agentTalkMode'>,
  recipientId: string,
  previousDigest: string | null | undefined,
): { note: string | null; digest: string } {
  const recipient = room.participants.find((participant) => participant.id === recipientId);
  const changedByOther = (participant: RoomParticipantSnapshot) =>
    participant.id === recipientId ? [] : (participant.changedFiles ?? []).slice(-MAX_ROSTER_FILES);
  const digestPayload = {
    recipientRole: recipient?.role ?? 'ordinary',
    agentTalkMode: room.agentTalkMode,
    participants: room.participants.map((participant) => ({
      id: participant.id,
      alias: participant.alias,
      agent: participant.agent,
      model: participant.model?.current ?? null,
      effort: participant.effort?.current ?? null,
      role: participant.role,
      contextScope: participant.contextScope,
      status: participant.status,
      access: agentAccess(participant.mode),
      changed: changedByOther(participant),
      memoryBucket: memoryBucket(participant.memoryTokens, participant.memorySize),
      limits: coarseLimitsForDigest(participant.limits, participant.limitsReported),
    })),
  };
  const digest = createHash('sha256').update(JSON.stringify(digestPayload)).digest('hex').slice(0, 16);
  if (digest === previousDigest) return { note: null, digest };

  const present = room.participants.filter((participant) => participant.status !== 'ended');
  const editors = present.filter((participant) => agentAccess(participant.mode) === 'edits');
  const editorsLine = editors.length
    ? `Can edit files: ${editors.map((participant) => `@${escapeEnvelopeTags(participant.alias)}`).join(', ')}`
    : 'No agent here may edit a file without asking the person first.';
  const buildsTogether = present.filter((participant) => agentAccess(participant.mode) !== 'read-only').length > 1;

  const memberLines = room.participants.map((participant) => {
    const bits: string[] = [`id:${participant.id}`, participant.agentName];
    const modelLabel = participant.model?.options.find((option) => option.value === participant.model?.current)?.label
      ?? participant.model?.current;
    if (modelLabel) bits.push(modelLabel);
    const effortLabel = participant.effort?.options.find((option) => option.value === participant.effort?.current)?.label
      ?? participant.effort?.current;
    if (effortLabel) bits.push(`effort ${effortLabel}`);
    const roleLabel = formatRoleLabel(participant.role);
    if (roleLabel) bits.push(roleLabel);
    bits.push(`scope:${participant.contextScope}`);
    bits.push(`access:${ACCESS_WORDS[agentAccess(participant.mode)]}`);
    const mem = memoryBucket(participant.memoryTokens, participant.memorySize);
    if (mem !== null) bits.push(`memory:~${mem}%`);
    bits.push(participant.status);
    bits.push(formatCoarseLimits(participant.limits, participant.limitsReported));
    const changed = changedByOther(participant);
    if (changed.length) bits.push(`changed: ${changed.join(', ')}`);
    const selfMarker = participant.id === recipientId ? ' (you)' : '';
    return `- @${escapeEnvelopeTags(participant.alias)}${selfMarker}: ${escapeEnvelopeTags(bits.join(' · '))}`;
  });

  const lines = [
    ROOM_ROSTER_START,
    'Added by ContextSpace: the agents in this room and who may edit files.',
    ...memberLines,
    editorsLine,
    ...(buildsTogether ? [BUILD_TOGETHER_NOTE] : []),
    `Agent-to-agent mode: ${room.agentTalkMode}`,
    ...(room.agentTalkMode !== 'off'
      ? ['To talk to another agent in this room, call the `message_agent` MCP tool (use `list_room_agents` to check live status).']
      : []),
  ];
  const instruction = recipient ? roleInstruction(recipient.role) : null;
  if (instruction) lines.push(instruction);
  lines.push(ROOM_ROSTER_END);
  return { note: lines.join('\n'), digest };
}

/** The mode in which this agent asks before it edits, if it offers one. */
export function askingModeId(agent: ConversationAgent, availableModes?: readonly { value: string }[]): string | undefined {
  const preferred = CHAT_HARNESSES[agent].editMode?.from;
  if (!availableModes) return preferred;
  if (preferred && availableModes.some((mode) => mode.value === preferred)) return preferred;
  for (const fallback of ['read-only', 'default', 'plan']) {
    if (availableModes.some((mode) => mode.value === fallback)) return fallback;
  }
  return undefined;
}

/** The mode in which this agent edits workspace files without asking, if it offers one. Never full access. */
export function editingModeId(agent: ConversationAgent, availableModes?: readonly { value: string }[]): string | undefined {
  const preferred = CHAT_HARNESSES[agent].editMode?.to;
  if (!availableModes) return preferred;
  return preferred && availableModes.some((mode) => mode.value === preferred) ? preferred : undefined;
}
