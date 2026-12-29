/**
 * @module agent/asked-in-words
 * An agent often ends its turn with a question in its answer instead of a question card. Then nothing runs and nothing is
 * marked as waiting, but the work stands still until the person replies. This finds that question.
 */

import { hasNextInQueue, type ConversationSnapshot } from './conversation-types.js';

/** A question further from the end has more after it, so it is rarely what the agent waits for. */
const LAST_LINES = 8;
const MAX_QUESTION_CHARS = 300;
/** Stands for a "?" in code, which ends no sentence. */
const IN_CODE = '\uFFFD';

/** The last question near the end of a text, without its Markdown. Code, quotes, tables and headings ask nothing. */
export function lastQuestion(text: string): string | undefined {
  const lines = text.replace(/^(```|~~~)[\s\S]*?^\1/gm, '').split('\n').map((line) => line.trim()).filter(Boolean).slice(-LAST_LINES);
  for (const line of lines.reverse()) {
    if (/^(>|\||#)/.test(line)) continue;
    const plain = line.replace(/^([-*+]|\d+[.)])\s+/, '').replace(/`[^`]*`/g, (code) => code.slice(1, -1).replaceAll('?', IN_CODE))
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*\*|__/g, '');
    // A sentence ends at its mark and a space, so an address with a "?" in it is not one.
    const asked = plain.split(/(?<=[.!?]["')*_]{0,3})\s+/).reverse().find((sentence) => /\?["')*_]{0,3}$/.test(sentence));
    if (asked) return asked.replaceAll(IN_CODE, '?').slice(0, MAX_QUESTION_CHARS);
  }
  return undefined;
}

/** What the agent asked in its last answer, when the chat stands still and the person has not replied. */
export function askedInWords(chat: ConversationSnapshot): string | undefined {
  if ((chat.status !== 'ready' && chat.status !== 'ended') || hasNextInQueue(chat.queue ?? [])) return undefined;
  const last = chat.entries.filter(({ kind }) => kind === 'user' || kind === 'agent').at(-1);
  return last?.kind === 'agent' ? lastQuestion(last.text) : undefined;
}
