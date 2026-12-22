import type { RoomParticipantSnapshot } from './conversation-types.js';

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

  let plainLines: string[] = [];
  const flushPlain = () => {
    if (!plainLines.length) return;
    kept.push(stripInlineCodeSpans(plainLines.join('\n')));
    plainLines = [];
  };

  for (const line of lines) {
    if (fenceChar === null) {
      const open = /^[ ]{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (open && (open[1]![0] === '~' || !open[2]!.includes('`'))) {
        flushPlain();
        fenceChar = open[1]![0] as '`' | '~';
        fenceLen = open[1]!.length;
        kept.push(' ');
        continue;
      }
      const inlineOpen = /(?:^|\s)(`{3,}|~{3,})([^\n]*)$/.exec(line);
      if (inlineOpen && (inlineOpen[1]![0] === '~' || !inlineOpen[2]!.includes('`'))) {
        plainLines.push(line.slice(0, inlineOpen.index));
        flushPlain();
        fenceChar = inlineOpen[1]![0] as '`' | '~';
        fenceLen = inlineOpen[1]!.length;
        kept.push(' ');
        continue;
      }
      plainLines.push(line);
    } else {
      const close = new RegExp(`^[ ]{0,3}${fenceChar}{${fenceLen},}[ \\t]*$`);
      if (close.test(line)) {
        fenceChar = null;
        fenceLen = 0;
      }
      kept.push(' ');
    }
  }
  flushPlain();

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

  const allPattern = /(^|[\s([{"'])@all(?=$|[\s,.:;!?)\]}"'])/gi;
  for (const match of scrubbed.matchAll(allPattern)) {
    const prefixLen = match[1]?.length ?? 0;
    const start = (match.index ?? 0) + prefixLen;
    const end = start + 4;
    if (!usedSpans.some((span) => start < span.end && end > span.start)) {
      return { explicitAll: true, participantIds: participants.map((participant) => participant.id) };
    }
  }

  matches.sort((a, b) => a.index - b.index);
  const participantIds: string[] = [];
  for (const match of matches) {
    if (!participantIds.includes(match.id)) participantIds.push(match.id);
  }
  return { explicitAll: false, participantIds };
}
