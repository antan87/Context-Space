import type { ConversationEntry, ConversationSnapshot } from '../../../../src/agent/conversation-types.js';

/** What a first message is about: its words, or the name of its file when it has none. */
export function messageTopic(entry: ConversationEntry | undefined): string | undefined {
  return entry?.kind === 'user' ? entry.text.trim() || entry.files?.[0]?.name || '' : undefined;
}

export interface ConversationViewState {
  snapshot: ConversationSnapshot | null;
  connection: 'connecting' | 'open' | 'offline';
}

export function conversationAvailability({ snapshot, connection }: ConversationViewState) {
  return {
    ended: snapshot?.status === 'ended',
    canSend: connection === 'open' && snapshot?.status === 'ready',
    canStop: connection === 'open' && snapshot?.status === 'working',
  };
}

const MAX_TITLE_WORDS = 8;
const MAX_TITLE_CHARS = 56;

function shortenTopic(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const words = clean.split(' ');
  let cut = words.length > MAX_TITLE_WORDS;
  let out = cut ? words.slice(0, MAX_TITLE_WORDS).join(' ') : clean;
  const chars = Array.from(out);
  if (chars.length > MAX_TITLE_CHARS) {
    cut = true;
    const slice = chars.slice(0, MAX_TITLE_CHARS - 1).join('');
    const space = slice.lastIndexOf(' ');
    out = space > MAX_TITLE_CHARS / 2 ? slice.slice(0, space) : slice;
  }
  if (!cut) return out;
  const trimmed = out.replace(/[:,;.\s]+$/, '');
  return trimmed ? `${trimmed}…` : '';
}

/**
 * A few-word topic title for the conversation header, never the whole first message or an internal command. Before the first
 * message it is a new conversation; an ended one with no message (restored after a restart, or an agent that failed to start) is
 * not new, so it is named by its agent.
 */
export function conversationTitle(firstMessage: string | undefined, agentLabel?: string, ended = false): string {
  const fallback = agentLabel ? `Conversation with ${agentLabel}` : 'Conversation';
  if (firstMessage === undefined) return ended ? fallback : 'New conversation';
  const line = firstMessage.split(/\r?\n/).map((part) => part.trim()).find(Boolean);
  if (!line) return fallback;

  const quotedTopic = line.match(/^About (the plan step|the board note|the plan question) "([^"]*)"(?:[^:]*:\s*(.*))?/);
  if (quotedTopic) {
    if (quotedTopic[2]) return shortenTopic(quotedTopic[2]) || fallback;
    if (quotedTopic[3]) return shortenTopic(quotedTopic[3]) || fallback;
    return quotedTopic[1] === 'the plan step' ? 'Plan step' : quotedTopic[1] === 'the board note' ? 'Board note' : 'Plan question';
  }

  const commitWithSubject = line.match(/^About commit [0-9a-f]+ "([^"]+)"/i);
  if (commitWithSubject?.[1]) return shortenTopic(commitWithSubject[1]) || fallback;

  const commitOnly = line.match(/^About commit ([0-9a-f]+)\b/i);
  if (commitOnly?.[1]) return `Commit ${commitOnly[1]}`;

  const unnamed = line.match(/^About (this board note|the plan question|this file)(?:\s*\([^)]*\))?:\s*(.*)$/);
  if (unnamed) {
    if (unnamed[2]) return shortenTopic(unnamed[2]) || fallback;
    return unnamed[1] === 'this board note' ? 'Board note' : unnamed[1] === 'the plan question' ? 'Plan question' : 'File';
  }

  const titledFile = line.match(/^About "([^"]+)"(?:\s+\(.*?\))?:/);
  if (titledFile?.[1]) return shortenTopic(titledFile[1]) || fallback;

  const fileWithTitle = line.match(/^About \S+\s+\((?:board card\s+)?"([^"]+)"[^)]*\)/);
  if (fileWithTitle?.[1]) return shortenTopic(fileWithTitle[1]) || fallback;

  const lineAsk = line.match(/^About (.+?)\s+lines?\s+\d+(?:-\d+)?\s*\(when you answer\b[^)]*\):/);
  if (lineAsk?.[1]) return shortenTopic(lineAsk[1]) || fallback;

  const fileTopic = line.match(/^About ((?:[A-Za-z]:[\\/])?[^:]+?)(\s+lines?\s+\d+(?:-\d+)?)?(\s*\((?:board card\b|when you answer\b)[^)]*\))?:/);
  if (fileTopic?.[1]) {
    const candidate = fileTopic[1].trim();
    const looksLikePath = /\s/.test(candidate)
      ? /[\\/]/.test(candidate) || /\.[a-z0-9]{1,8}$/i.test(candidate)
      : /[\\/.]/.test(candidate);
    if (looksLikePath || Boolean(fileTopic[2]) || Boolean(fileTopic[3])) {
      return shortenTopic(candidate) || fallback;
    }
  }

  const regarding = line.match(/^Regarding ([^:]+):\s*(.*)$/);
  if (regarding) {
    const topic = regarding[1]?.trim() || regarding[2]?.trim();
    if (topic) return shortenTopic(topic) || fallback;
  }

  return shortenTopic(line) || fallback;
}
