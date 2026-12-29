import { describe, expect, it } from 'vitest';
import type { ConversationSnapshot, RoomParticipantSnapshot } from '../../../../../src/agent/conversation-types.js';
import {
  FOCUS_ONLY, messageAvailability, messageRecipients, nameList, sentTargets, suggestionTargets, toggleRecipient, withoutMentions,
  type RecipientChoice,
} from './messageTargets.js';
import { roomView } from './roomView.js';

type Status = RoomParticipantSnapshot['status'];

/** A chat with these agents, the first one in focus. */
function room(agents: Record<string, Status>, values: Partial<NonNullable<ConversationSnapshot['room']>> = {}) {
  const participants = Object.entries(agents).map(([id, status]) => ({ id, alias: id, agent: id, agentName: id, status }) as RoomParticipantSnapshot);
  return roomView({
    id: 'chat', agent: 'claude', agentName: 'claude', status: 'ready', entries: [],
    room: { participants, leftParticipants: [], focusedParticipantId: participants[0]?.id ?? null, entryMeta: [], pendingHops: [], activeExchange: null, agentTalkMode: 'auto', turnMode: 'turns', ...values },
  } as unknown as ConversationSnapshot, null);
}
const ids = (agents: { id: string }[]) => agents.map(({ id }) => id);

const only = (...chosen: string[]): RecipientChoice => ({ ids: chosen, kept: [] });
const recipients = (text: string, view: ReturnType<typeof room>, choice = FOCUS_ONLY, limited: string[] = []) =>
  messageRecipients(text, view, choice, new Set(limited));
const sent = (...args: Parameters<typeof recipients>) => sentTargets(recipients(...args), args[1]);

describe('who a message is for', () => {
  const both = room({ claude: 'ready', codex: 'ready' }, { turnOrder: ['codex', 'claude'] });
  const three = room({ claude: 'ready', codex: 'ready', agy: 'ready' });

  it('is the agent in focus, unless the words name others', () => {
    expect(sent('Hello', both)).toEqual({ targetParticipantIds: ['claude'] });
    expect(sent('@codex look', both)).toEqual({ targetParticipantIds: ['codex'] });
    expect(sent('@codex look', both, only('claude', 'codex'))).toEqual({ targetParticipantIds: ['codex'] });
  });

  it('goes to the chosen agents, not all, in the order they answer', () => {
    expect(sent('Hello', three, only('agy', 'claude'))).toEqual({ targetParticipantIds: ['claude', 'agy'], turnMode: 'turns' });
    const everyone = { targetParticipantIds: ['codex', 'claude'], turnMode: 'turns' };
    expect(sent('Hello', both, only('claude', 'codex'))).toEqual(everyone);
    expect(sent('@all hello', both)).toEqual(everyone);
    expect(suggestionTargets(recipients('Hello', both, only('claude', 'codex')).targets, both)).toEqual(everyone);
  });

  it('leaves out agents that have ended', () => {
    const one = room({ claude: 'ended', codex: 'ready' });
    expect(sent('Hello', one)).toEqual({});
    expect(sent('Hello', one, only('claude', 'codex'))).toEqual({ targetParticipantIds: ['codex'] });
  });

  it('lets the server decide in a chat from before rooms', () => {
    const old = roomView({ id: 'chat', agent: 'claude', agentName: 'claude', status: 'ready', entries: [] } as unknown as ConversationSnapshot, null);
    expect(sent('Hello', old)).toEqual({});
  });
});

describe('an agent at its limit', () => {
  const three = room({ claude: 'ready', codex: 'ready', agy: 'ready' });

  it('is left out while others can answer, and is back when the limit resets', () => {
    const choice = only('claude', 'codex');
    const during = recipients('Hello', three, choice, ['codex']);
    expect(ids(during.targets)).toEqual(['claude']);
    expect(ids(during.leftOut)).toEqual(['codex']);
    expect(ids(recipients('Hello', three, choice, []).targets)).toEqual(['claude', 'codex']);
  });

  it('is left out of @all', () => {
    expect(ids(recipients('@all hello', three, FOCUS_ONLY, ['codex']).targets)).toEqual(['claude', 'agy']);
  });

  it('stays when it is the only one, was chosen on purpose, or is named', () => {
    expect(ids(recipients('Hello', three, FOCUS_ONLY, ['claude']).targets)).toEqual(['claude']);
    expect(ids(recipients('Hello', three, { ids: ['claude', 'codex'], kept: ['codex'] }, ['codex']).targets)).toEqual(['claude', 'codex']);
    expect(ids(recipients('@codex hello', three, FOCUS_ONLY, ['codex']).targets)).toEqual(['codex']);
  });

  it('never moves the message to somebody else when all chosen agents are at their limit', () => {
    const all = recipients('Hello', three, only('claude', 'codex'), ['claude', 'codex']);
    expect(ids(all.targets)).toEqual(['claude', 'codex']);
    expect(all.leftOut).toEqual([]);
  });
});

describe('choosing agents', () => {
  it('adds one, leaves one out, and keeps the last', () => {
    expect(toggleRecipient([{ id: 'a' }], 'b')).toEqual(['a', 'b']);
    expect(toggleRecipient([{ id: 'a' }, { id: 'b' }], 'a')).toEqual(['b']);
    expect(toggleRecipient([{ id: 'a' }], 'a')).toEqual(['a']);
  });

  it('turns typed names into plain words, and leaves mail addresses and code alone', () => {
    const agents = [{ alias: 'Codex' }, { alias: 'Codex 2' }];
    expect(withoutMentions('@Codex 2 and @codex, ask @all', agents)).toBe('Codex 2 and codex, ask all');
    expect(withoutMentions('mail me@codex.ai', agents)).toBe('mail me@codex.ai');
    expect(withoutMentions('run `x @Codex`', agents)).toBe('run `x @Codex`');
  });

  it('names them in a sentence', () => {
    const names = (...list: string[]) => nameList(list.map((alias) => ({ alias })));
    expect([names('A'), names('A', 'B'), names('A', 'B', 'C')]).toEqual(['A', 'A and B', 'A, B and C']);
  });
});

describe('whether a message can go', () => {
  const now = Date.UTC(2026, 11, 21, 12);
  const free = { afterReset: false, sendsAt: null };
  const check = (view: ReturnType<typeof room>, { text = 'Hello', connection = 'open' as const, changing = [] as string[], queued = 0, queueBlocks = false, choice = FOCUS_ONLY } = {}) =>
    messageAvailability({ room: view, targets: recipients(text, view, choice).targets, connection, changingIds: new Set(changing), queued, queueBlocks, now });

  it('sends to an agent that is ready, also while another one works', () => {
    expect(check(room({ claude: 'ready', codex: 'working' }))).toEqual({ canSend: true, canQueue: false, waits: false, ...free });
  });

  it('queues for an agent that works, or whose settings are being changed', () => {
    expect(check(room({ claude: 'working' }))).toEqual({ canSend: false, canQueue: true, waits: true, ...free });
    expect(check(room({ claude: 'ready' }), { changing: ['claude'] })).toEqual({ canSend: false, canQueue: true, waits: true, ...free });
  });

  it('queues for an agent that still has to answer in the round that is going on', () => {
    const turnSequence = { sequenceId: 's', activeParticipantId: 'codex', activeTurnId: 't', remainingParticipantIds: ['claude'] };
    expect(check(room({ claude: 'ready', codex: 'working' }, { turnSequence }))).toMatchObject({ canSend: false, canQueue: true });
  });

  it('does not queue for an agent that has ended, nor more than ten', () => {
    expect(check(room({ claude: 'working', codex: 'ended' }), { text: '@codex hello' })).toMatchObject({ canSend: false, canQueue: false });
    expect(check(room({ claude: 'working' }), { queued: 10 })).toMatchObject({ canQueue: false, waits: true });
  });

  it('does nothing in a chat that has ended', () => {
    expect(check(room({ claude: 'ended' }))).toEqual({ canSend: false, canQueue: false, waits: false, ...free });
  });

  it('waits for the reset when nobody it is for can answer before, and sends the others their part now', () => {
    const resetsAt = now + 3_600_000;
    const limited = (resets: number | null, statuses: Record<string, Status> = { claude: 'ready', codex: 'ready' }) => {
      const view = room(statuses);
      view.participants[0]!.limits = { status: 'reached', resetsAt: resets, windows: [] };
      return view;
    };
    const waiting = { canSend: false, canQueue: true, waits: true, afterReset: true };
    expect(check(limited(resetsAt))).toEqual({ ...waiting, sendsAt: resetsAt });
    expect(check(limited(resetsAt), { choice: { ids: ['claude', 'codex'], kept: ['claude'] } })).toEqual({ ...waiting, waits: false, sendsAt: null });
    expect(check(limited(resetsAt, { claude: 'ready', codex: 'working' }), { choice: { ids: ['claude', 'codex'], kept: ['claude'] } })).toEqual({ ...waiting, sendsAt: null });
    expect(check(limited(resetsAt), { choice: { ids: ['claude', 'codex'], kept: ['claude'] }, queued: 9, queueBlocks: true })).toEqual({ canSend: false, canQueue: false, waits: true, afterReset: true, sendsAt: null });
    expect(check(limited(resetsAt), { choice: { ids: ['claude', 'codex'], kept: ['claude'] }, queued: 9, queueBlocks: false })).toEqual({ canSend: false, canQueue: true, waits: false, afterReset: true, sendsAt: null });
    expect(check(limited(resetsAt), { text: '@codex hello' })).toMatchObject({ canSend: true, afterReset: false });
    expect(check(limited(resetsAt), { queued: 10 })).toMatchObject({ canQueue: false });
    // Not known when it resets, or it has: sent as always.
    expect(check(limited(null))).toMatchObject({ canSend: true, afterReset: false });
    expect(check(limited(now - 1))).toMatchObject({ canSend: true, afterReset: false });
  });
});
