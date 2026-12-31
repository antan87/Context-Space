/**
 * @module agent/conversation-summary
 * What a list of workspaces says about a chat: what it is about, who answers and whether it waits for the person. The
 * server sends this for chats that are not open, so the menu never receives their messages.
 */

import { askedInWords } from './asked-in-words.js';
import { waitsForCi } from '../shared/step-wait.js';
import { isWaitingForPerson, type ConversationEntry, type ConversationSnapshot } from './conversation-types.js';

export interface ConversationSummary {
  id: string;
  /** What the first message is about in a few words, or the agent's name before there is one. */
  title: string;
  agent: string;
  status: ConversationSnapshot['status'];
  /** The first thing that waits for the person. A `reply` is a question in the agent's last answer, without a card. */
  waitingFor?: 'permission' | 'question' | 'sign-in' | 'reply';
  /** All it does now is wait for the checks of a pull request or a workflow run. */
  waitsForCi?: true;
  /** The question in that answer, or on the card. */
  asks?: string;
  /** When its first message was written (ms); none before there is one. */
  startedAt?: number;
  /** When anything was last said in it (ms), so a list can say since when it is still. */
  lastAt?: number;
  /** When the person last wrote in it (ms). What the agents write does not change it. */
  saidAt?: number;
  /** Another conversation of the same workspace is at work, for a list with one line per workspace. */
  otherRunning?: true;
}

/** What the AIs of a workspace do, for a list of workspaces: its chat when it has one, and its CLIs. */
export interface WorkSummary extends Partial<ConversationSummary> {
  /** When a CLI last worked in a terminal of the workspace (ms). It is known also when the terminal is gone. */
  cliAt?: number;
  /** When any AI conversation in this workspace last had a message or AI work (ms), when newer than `lastAt`. */
  workedAt?: number;
}

/** One of the conversations of a workspace, for its menu. */
export interface ConversationListItem extends ConversationSummary {
  /** The one the workspace shows now. */
  shown?: boolean;
}

/** When the person last wrote in a chat (ms), or 0. */
export function lastSaidAt({ room, entries }: Pick<ConversationSnapshot, 'room' | 'entries'>): number {
  return (room?.entryMeta ?? []).reduce((latest, meta, index) =>
    entries[index]?.kind === 'user' ? Math.max(latest, meta?.createdAt ?? 0) : latest, 0);
}

export function summarizeConversation(snapshot: ConversationSnapshot): ConversationSummary {
  const agent = snapshot.agentName ?? snapshot.agent;
  const first = snapshot.entries.find((entry) => entry.kind === 'user');
  const waiting = snapshot.entries.find(isWaitingForPerson);
  const asks = waiting ? undefined : askedInWords(snapshot);
  const startedAt = first && snapshot.room?.entryMeta[snapshot.entries.indexOf(first)]?.createdAt;
  // Agents can write at the same time, so the newest words need not be in the last entry.
  // Notices alone (e.g. reconnect or connection notices) are not AI work.
  const hasWork = snapshot.entries.some((entry) => entry.kind !== 'notice');
  const lastAt = hasWork
    ? (snapshot.room?.entryMeta ?? []).reduce((latest, meta, index) => {
        const entry = snapshot.entries[index];
        if (entry?.kind === 'notice') return latest;
        return Math.max(latest, meta?.updatedAt ?? meta?.createdAt ?? 0);
      }, 0)
    : 0;
  const saidAt = lastSaidAt(snapshot);
  return {
    id: snapshot.id,
    title: first ? conversationTitle(messageTopic(first), agent) : agent,
    agent,
    status: snapshot.status,
    ...(waiting ? { waitingFor: waiting.kind, ...(waiting.kind === 'question' ? { asks: waiting.message } : {}) } : asks ? { waitingFor: 'reply' as const, asks } : {}),
    ...(waitsForCi(snapshot) ? { waitsForCi: true as const } : {}),
    ...(startedAt ? { startedAt } : {}),
    ...(lastAt ? { lastAt } : {}),
    ...(saidAt ? { saidAt } : {}),
  };
}

/** What a first message is about: its words, or the name of its file when it has none. */
export function messageTopic(entry: ConversationEntry | undefined): string | undefined {
  return entry?.kind === 'user' ? entry.text.trim() || entry.files?.[0]?.name || '' : undefined;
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
