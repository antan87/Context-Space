/**
 * @module mobile/reply-session
 * One phone and one chat: the turn that waits for the person, and their one answer to it. A turn takes one answer, also
 * when the phone sends it twice or loses the connection before it hears that it arrived.
 */

import { randomUUID } from 'node:crypto';

import { z } from 'zod';

import { MAX_REPLY_CHARS, type ReplyOutcome, type TurnCard } from '../shared/phone-turns.js';

/** What this needs of a chat. The chat itself is a later part than this one. */
export interface ChatSeen {
  readonly id: string;
  readonly entries: readonly { readonly kind: string; readonly status?: string; readonly text?: string }[];
  readonly queue?: readonly unknown[];
  readonly queuePaused?: boolean;
  readonly queueHold?: string | null;
  readonly limitResume?: unknown;
  readonly room?: {
    readonly participants: readonly {
      readonly id: string; readonly status: string; readonly alias: string; readonly mode: { readonly current: string } | null;
      readonly nextMode?: string; readonly pendingFirstMessage?: string;
    }[];
    readonly entryMeta: readonly {
      readonly entryId: string; readonly participantId?: string; readonly createdAt: number; readonly updatedAt?: number; readonly turnModeLabel?: string;
    }[];
    readonly pendingHops: readonly { readonly status: string }[];
    readonly turnSequence?: unknown;
  };
}

export interface ReplyChat {
  /** The chat while the phone may use it and an agent is there. Asked again for every step. */
  readonly read: () => ChatSeen | undefined;
  readonly lastQuestion: (text: string) => string | undefined;
  /** Returns once the chat has taken the message, and throws when it did not. */
  readonly send: (text: string, agentId: string) => void;
}

const MAX_PREVIEW = 240;

const receiptSchema = z.strictObject({ turn: z.string().max(64), requestId: z.string().regex(/^[\w-]{1,64}$/) });
const replySchema = receiptSchema.extend({
  text: z.string().max(MAX_REPLY_CHARS).refine((text) => text.trim() !== '' && !text.includes('\0')),
});

function preview(text: string): string {
  const chars = Array.from(text.slice(0, MAX_PREVIEW * 2 + 1));
  return chars.length > MAX_PREVIEW ? `${chars.slice(0, MAX_PREVIEW - 1).join('')}…` : text;
}

const ANSWERED_HERE = ['permission', 'question', 'sign-in'] as const;

/** What the chat waits for: something only the computer can answer, or the last words of an agent that is free. */
function waitingIn(chat: ChatSeen, lastQuestion: ReplyChat['lastQuestion']) {
  const { room, entries } = chat;
  if (!room) return undefined;
  for (const entry of entries) {
    const reason = ANSWERED_HERE.find((kind) => kind === entry.kind);
    if (reason && entry.status === 'waiting') return { kind: 'desktop', reason } as const;
  }
  if (chat.limitResume || room.pendingHops.some(({ status }) => status === 'waiting')) return { kind: 'desktop', reason: 'handover' } as const;
  // Something goes on by itself, so nobody waits for the person.
  const stands = !chat.queue?.length && !chat.queueHold && !chat.queuePaused && !room.turnSequence && room.entryMeta.length === entries.length
    && room.participants.every((agent) => (agent.status === 'ready' || agent.status === 'ended') && !agent.pendingFirstMessage);
  if (!stands) return undefined;

  // Agents can answer at the same time, so the last entry is not always the one that was finished last.
  let last: { text: string; at: number; meta: (typeof room.entryMeta)[number] } | undefined;
  for (let index = entries.length - 1; index >= 0 && entries[index]!.kind !== 'user'; index -= 1) {
    const meta = room.entryMeta[index]!;
    if (entries[index]!.kind !== 'agent' || meta.turnModeLabel === 'agent-to-agent') continue;
    const at = meta.updatedAt ?? meta.createdAt;
    if (!last || at > last.at) last = { text: entries[index]!.text?.trim() ?? '', at, meta };
  }
  const agent = room.participants.find(({ id }) => id === last?.meta.participantId);
  if (!last?.text || !agent || agent.status !== 'ready' || agent.nextMode) return undefined;
  const question = lastQuestion(last.text);
  return {
    kind: question ? 'reply' : 'finished', agent: agent.alias, preview: preview(question ?? last.text.replace(/\s+/g, ' ')), at: last.at,
    agentId: agent.id, entryId: last.meta.entryId,
    // Anything here that changes makes it another turn: the person answers what they saw.
    seen: JSON.stringify([chat.id, last.meta.entryId, agent.id, agent.alias, agent.mode?.current, last.at, last.text]),
  } as const;
}

export class ReplySession {
  private shown: { readonly turn: string; readonly seen: string } | undefined;
  private last: { readonly turn: string; readonly entryId: string; readonly requestId: string; readonly text: string; outcome: 'accepted' | 'unknown' } | undefined;

  constructor(private readonly chat: ReplyChat) {}

  card(): TurnCard | undefined {
    const waiting = this.waiting(this.chat.read());
    if (!waiting || waiting.kind === 'desktop') return waiting;
    const { kind, agent, preview, at, turn } = waiting;
    return { kind, agent, preview, at, turn };
  }

  /** For a phone that lost the connection. Not known here does not mean that it may be sent again. */
  receipt(input: unknown): ReplyOutcome {
    const parsed = receiptSchema.safeParse(input);
    if (!parsed.success) return 'invalid';
    if (!this.chat.read()) return 'unavailable';
    return this.last?.turn === parsed.data.turn && this.last.requestId === parsed.data.requestId ? this.last.outcome : 'unknown';
  }

  reply(input: unknown): ReplyOutcome {
    const parsed = replySchema.safeParse(input);
    if (!parsed.success) return 'invalid';
    const { turn, requestId, text } = parsed.data;
    const chat = this.chat.read();
    if (!chat) return 'unavailable';
    if (this.last?.requestId === requestId) return this.last.turn === turn && this.last.text === text ? this.last.outcome : 'invalid';
    const waiting = this.waiting(chat);
    if (!waiting || waiting.kind === 'desktop' || waiting.turn !== turn) return 'stale';

    // Used up before it is sent. Should sending fail halfway, nobody knows whether the agent got it.
    this.last = { turn, entryId: waiting.entryId, requestId, text, outcome: 'unknown' };
    try {
      this.chat.send(text, waiting.agentId);
      this.last.outcome = 'accepted';
    } catch {
      // Stays unknown: the person looks at the computer.
    }
    return this.last.outcome;
  }

  private waiting(chat: ChatSeen | undefined) {
    const waiting = chat && waitingIn(chat, this.chat.lastQuestion);
    if (!waiting || waiting.kind === 'desktop') {
      this.shown = undefined;
      return waiting;
    }
    if (waiting.entryId === this.last?.entryId) return undefined;
    if (this.shown?.seen !== waiting.seen) this.shown = { seen: waiting.seen, turn: randomUUID() };
    return { ...waiting, turn: this.shown.turn };
  }
}
