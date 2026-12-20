import { createHash } from 'node:crypto';
import { CHAT_HARNESSES, type ConversationAgent } from './acp/catalogue.js';
import type {
  ConversationEntry,
  ConversationLimits,
  ConversationRoomSnapshot,
  RoomAgentRole,
  RoomBatonEnforcement,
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
];

const SAFE_NON_WRITER_MODES: ReadonlySet<string> = new Set(['default', 'read-only', 'plan']);

/** Escape envelope tag openings inside injected content so replay stripping never cuts at the wrong boundary. */
export function escapeEnvelopeTags(text: string): string {
  return text.replace(/<(\/?)contextspace-(note|room-delta|room-roster)/gi, '‹$1contextspace-$2');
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

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripInlineCodeSpans(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    if (text[i] !== '`') {
      out += text[i];
      i += 1;
      continue;
    }
    let len = 1;
    while (text[i + len] === '`') len += 1;
    const fence = '`'.repeat(len);
    let close = text.indexOf(fence, i + len);
    while (close >= 0) {
      // Match an exact-length closing backtick run (not a prefix of a longer run).
      let runEnd = close + len;
      while (text[runEnd] === '`') runEnd += 1;
      if (runEnd - close === len) break;
      close = text.indexOf(fence, runEnd);
    }
    if (close < 0) {
      out += fence;
      i += len;
    } else {
      out += ' ';
      i = close + len;
    }
  }
  return out;
}

function stripCodeSpans(text: string): string {
  const lines = text.split(/\r?\n/);
  const kept: string[] = [];
  let fenceChar: '`' | '~' | null = null;
  let fenceLen = 0;

  for (const line of lines) {
    if (fenceChar === null) {
      const open = /^[ ]{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (open && (open[1]![0] === '~' || !open[2]!.includes('`'))) {
        fenceChar = open[1]![0] as '`' | '~';
        fenceLen = open[1]!.length;
        kept.push(' ');
        continue;
      }
      const stripped = stripInlineCodeSpans(line);
      const inlineOpen = /(?:^|\s)(`{3,}|~{3,})([^\n]*)$/.exec(stripped);
      if (inlineOpen && (inlineOpen[1]![0] === '~' || !inlineOpen[2]!.includes('`'))) {
        fenceChar = inlineOpen[1]![0] as '`' | '~';
        fenceLen = inlineOpen[1]!.length;
        kept.push(stripped.slice(0, inlineOpen.index));
        continue;
      }
      kept.push(stripped);
    } else {
      const close = new RegExp(`^[ ]{0,3}${fenceChar}{${fenceLen},}[ \\t]*$`);
      if (close.test(line)) {
        fenceChar = null;
        fenceLen = 0;
      }
      kept.push(' ');
    }
  }

  return kept.join('\n');
}

/**
 * Parse deliberate `@all` and `@<alias>` mentions from user text.
 * Ignores fenced/inline code spans (including unclosed fences) and email-like substrings such as `support@claude.ai`.
 */
export function parseMentionTargets(
  text: string,
  participants: readonly Pick<RoomParticipantSnapshot, 'id' | 'alias'>[],
): { explicitAll: boolean; participantIds: string[] } {
  const scrubbed = stripCodeSpans(text);
  const allPattern = /(?:^|[\s([{"'])@all(?=$|[\s,.:;!?)\]}"'])/i;
  if (allPattern.test(scrubbed)) {
    return { explicitAll: true, participantIds: participants.map((participant) => participant.id) };
  }

  const ordered = [...participants].sort((a, b) => b.alias.length - a.alias.length);
  const matches: { index: number; id: string }[] = [];
  const usedSpans: { start: number; end: number }[] = [];

  for (const participant of ordered) {
    const alias = participant.alias.trim();
    if (!alias || alias.toLowerCase() === 'all') continue;
    const pattern = new RegExp(`(^|[\\s([{"'])@(${escapeRegExp(alias)})(?=$|[\\s,.:;!?\\)\\]}"'])`, 'gi');
    for (const match of scrubbed.matchAll(pattern)) {
      const prefixLen = match[1]?.length ?? 0;
      const start = (match.index ?? 0) + prefixLen;
      const end = start + 1 + (match[2]?.length ?? 0);
      if (usedSpans.some((span) => start < span.end && end > span.start)) continue;
      usedSpans.push({ start, end });
      matches.push({ index: start, id: participant.id });
    }
  }

  matches.sort((a, b) => a.index - b.index);
  const participantIds: string[] = [];
  for (const match of matches) {
    if (!participantIds.includes(match.id)) participantIds.push(match.id);
  }
  return { explicitAll: false, participantIds };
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
    if (meta.participantId === recipientId) continue;
    if (entry.kind === 'agent' && meta.participantId && streamingParticipantIds?.has(meta.participantId)) continue;
    const text = escapeEnvelopeTags(entry.text).trim();
    if (!text) continue;
    const speaker = entry.kind === 'user' ? 'You' : escapeEnvelopeTags(meta.authorLabel);
    collected.push({ entryId: meta.entryId, line: `[${speaker}]: ${text}` });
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
    const label = window.label.toLowerCase();
    const shortLabel = label.includes('5') || label.includes('five') ? '5h'
      : label.includes('week') || label.includes('7') ? 'weekly'
        : window.label;
    const value = bucket === null ? window.status : `~${bucket}%`;
    const reset = formatResetHint(window.resetsAt);
    return reset ? `${shortLabel} ${value} (resets ${reset})` : `${shortLabel} ${value}`;
  });
  return `limits: ${parts.join(', ')}`;
}

function roleInstruction(role: RoomAgentRole): string | null {
  switch (role) {
    case 'builder': return 'Your optional role is Builder: focus on implementing requested changes cleanly.';
    case 'reviewer': return 'Your optional role is Reviewer: focus on critical review, risks, and verification without taking over edits.';
    case 'architect': return 'Your optional role is Architect: focus on design, interfaces, and trade-offs.';
    default: return null;
  }
}

function memoryBucket(tokens: number | null | undefined, size: number | null | undefined): number | null {
  if (typeof tokens !== 'number' || !Number.isFinite(tokens) || typeof size !== 'number' || !Number.isFinite(size) || size <= 0) {
    return null;
  }
  return bucketPercent((tokens / size) * 100);
}

/**
 * Build a concise `<contextspace-room-roster>` note when room composition, baton ownership,
 * model/effort/role, contextScope, memory bucket, agentTalkMode, or 10%-bucketed limits have changed since `previousDigest`.
 */
export function buildRoomRosterNote(
  room: Pick<ConversationRoomSnapshot, 'participants' | 'writerParticipantId' | 'agentTalkMode'>,
  recipientId: string,
  previousDigest: string | null | undefined,
): { note: string | null; digest: string } {
  const recipient = room.participants.find((participant) => participant.id === recipientId);
  const digestPayload = {
    recipientRole: recipient?.role ?? 'ordinary',
    writerParticipantId: room.writerParticipantId,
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
      hasBaton: participant.hasBaton,
      batonEnforcement: participant.batonEnforcement,
      memoryBucket: memoryBucket(participant.memoryTokens, participant.memorySize),
      limits: coarseLimitsForDigest(participant.limits, participant.limitsReported),
    })),
  };
  const digest = createHash('sha256').update(JSON.stringify(digestPayload)).digest('hex').slice(0, 16);
  if (digest === previousDigest) return { note: null, digest };

  const writer = room.participants.find((participant) => participant.id === room.writerParticipantId);
  const writerLine = writer
    ? `Edit Baton: ${escapeEnvelopeTags(writer.alias)} (${writer.batonEnforcement === 'asks-first' ? 'asks first' : 'enforced'})`
    : 'Edit Baton: unassigned (read-only until assigned)';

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
    bits.push(participant.hasBaton ? `access:writer (${participant.batonEnforcement === 'asks-first' ? 'asks first' : 'enforced'})` : 'access:read-only');
    const mem = memoryBucket(participant.memoryTokens, participant.memorySize);
    if (mem !== null) bits.push(`memory:~${mem}%`);
    bits.push(participant.status);
    bits.push(formatCoarseLimits(participant.limits, participant.limitsReported));
    const selfMarker = participant.id === recipientId ? ' (you)' : '';
    return `- @${escapeEnvelopeTags(participant.alias)}${selfMarker}: ${escapeEnvelopeTags(bits.join(' · '))}`;
  });

  const lines = [
    ROOM_ROSTER_START,
    'Added by ContextSpace: current room roster and Edit Baton state.',
    ...memberLines,
    writerLine,
    `Agent-to-agent mode: ${room.agentTalkMode}`,
  ];
  const instruction = recipient ? roleInstruction(recipient.role) : null;
  if (instruction) lines.push(instruction);
  lines.push(ROOM_ROSTER_END);
  return { note: lines.join('\n'), digest };
}

export function batonEnforcementFor(agent: ConversationAgent): RoomBatonEnforcement {
  return agent === 'antigravity' ? 'asks-first' : 'enforced';
}

export function nonWriterModeId(agent: ConversationAgent, availableModes?: readonly { value: string }[]): string | undefined {
  const preferred = CHAT_HARNESSES[agent].editMode?.from;
  if (!availableModes) return preferred;
  if (preferred && availableModes.some((mode) => mode.value === preferred)) return preferred;
  for (const fallback of ['read-only', 'default', 'plan']) {
    if (availableModes.some((mode) => mode.value === fallback)) return fallback;
  }
  return undefined;
}

export function writerModeId(agent: ConversationAgent, availableModes?: readonly { value: string }[]): string | undefined {
  const preferred = CHAT_HARNESSES[agent].editMode?.to;
  if (!availableModes) return preferred;
  return preferred && availableModes.some((mode) => mode.value === preferred) ? preferred : undefined;
}

export function isWritableMode(agent: ConversationAgent, modeId: string): boolean {
  if (CHAT_HARNESSES[agent].editMode?.from === modeId) return false;
  return !SAFE_NON_WRITER_MODES.has(modeId);
}
