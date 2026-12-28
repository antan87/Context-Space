import { describe, expect, it } from 'vitest';
import { agentMessagesOf, joinAgentMessages } from './agent-message-feed.js';
import type { ConversationEntry, ConversationSnapshot, PendingAgentHop, RoomEntryMeta } from './conversation-types.js';

type Said = [ConversationEntry, Partial<RoomEntryMeta>];

const chat = (id: string, said: Said[], pendingHops: PendingAgentHop[] = []) => ({
  id, agent: 'claude', agentName: 'Claude', status: 'ready',
  entries: said.map(([entry]) => entry),
  room: {
    participants: [{ id: 'c', alias: 'Claude', agent: 'claude' }],
    leftParticipants: [{ id: 'x', alias: 'Reviewer', agent: 'codex' }],
    activeExchange: { exchangeId: `exchange-${id}`, hopsUsed: 1, hopLimit: 3, paused: false },
    pendingHops,
    entryMeta: said.map(([, meta], index) => ({ entryId: `${id}-${index}`, authorLabel: 'You', createdAt: 0, ...meta })),
  },
}) as unknown as ConversationSnapshot;
const user = (text: string, createdAt: number): Said => [{ kind: 'user', text }, { createdAt }];
const message = (text: string, createdAt: number, meta: Partial<RoomEntryMeta> = {}): Said => [{ kind: 'agent', text }, {
  createdAt, participantId: 'c', authorLabel: 'Claude', authorHarness: 'claude', targetLabel: 'Reviewer', targetParticipantIds: ['x'],
  turnModeLabel: 'agent-to-agent', ...meta,
}];
const notice = (text: string, createdAt: number, meta: Partial<RoomEntryMeta> = {}): Said => [{ kind: 'notice', text }, { createdAt, authorLabel: 'ContextSpace', ...meta }];
const hop = (hopId: string, values: Partial<PendingAgentHop>): PendingAgentHop => ({
  hopId, exchangeId: 'e', fromParticipantId: 'x', fromLabel: 'Reviewer', toParticipantId: 'c', toLabel: 'Claude', message: hopId, status: 'waiting', ...values,
});
const feed = (...chats: ConversationSnapshot[]) => joinAgentMessages(chats.map(agentMessagesOf), chats[0]?.id);

describe('what the agents told each other', () => {
  it('has the messages between agents and nothing else that was said', () => {
    const { items, activeExchange } = feed(chat('one', [
      user('Add the discount', 1),
      [{ kind: 'agent', text: 'I start.' }, { createdAt: 2, authorLabel: 'Claude' }],
      message('Review the price', 3, { exchangeId: 'e1' }),
      notice('Codex joined.', 4),
    ]));
    expect(items).toEqual([{
      id: 'one-2', roomId: 'one', roomTitle: 'Add the discount', shownRoom: true, kind: 'message', status: 'delivered', at: 3, exchangeId: 'e1',
      // The one it wrote to has left the chat.
      from: 'Claude', fromHarness: 'claude', to: 'Reviewer', toHarness: 'codex', text: 'Review the price',
    }]);
    expect(activeExchange).toEqual({ roomId: 'one', exchangeId: 'exchange-one', hopsUsed: 1, hopLimit: 3, paused: false });
  });

  it('has handovers, also the ones from before they were saved as data', () => {
    const { items } = feed(chat('one', [
      notice('Claude reached its five-hour limit. Reviewer takes over.', 1),
      notice('Claude reached its five-hour limit. Reviewer takes over as soon as the chat is free.', 2),
      notice('Anything else', 3, { handover: { from: 'Claude', fromHarness: 'claude', to: 'Gone', toHarness: 'antigravity', limit: 'weekly limit' } }),
      [{ kind: 'agent', text: 'Claude reached its weekly limit. Reviewer takes over.' }, { createdAt: 4, authorLabel: 'Claude' }],
      notice('Claude reached its weekly limit. Reviewer takes over.', 5, { authorLabel: 'Claude' }),
    ]));
    expect(items).toMatchObject([
      { id: 'one-0', kind: 'handover', from: 'Claude', fromHarness: 'claude', to: 'Reviewer', toHarness: 'codex', limitLabel: 'five-hour limit' },
      { id: 'one-2', kind: 'handover', from: 'Claude', to: 'Gone', toHarness: 'antigravity', limitLabel: 'weekly limit' },
    ]);
  });

  it('has each undelivered message once, and counts the ones that wait', () => {
    const { items, waitingCount } = feed(chat('one', [message('delivered', 5)], [
      hop('asked', { reason: 'ask', createdAt: 9 }), hop('paused', { reason: 'hop-limit', createdAt: 8 }), hop('refused', { status: 'denied', createdAt: 7 }),
      hop('delivered', { status: 'allowed', delivered: true, createdAt: 4 }), hop('on its way', { status: 'allowed', createdAt: 6 }),
    ]));
    expect(items.map(({ text, kind, status, reason }) => [text, kind, status, reason])).toEqual([
      ['delivered', 'message', 'delivered', undefined], ['refused', 'waiting', 'denied', undefined],
      ['paused', 'waiting', 'waiting', 'hop-limit'], ['asked', 'waiting', 'waiting', 'ask'],
    ]);
    expect(items[1]).toMatchObject({ fromHarness: 'codex', toHarness: 'claude' });
    expect(waitingCount).toBe(2);
  });

  it('puts all chats in one order, a message without a time after the rest of its own chat', () => {
    const { items, activeExchange } = feed(
      chat('new', [message('third', 30), message('first', 10)]),
      chat('old', [message('second', 20), user('later words', 25)], [hop('undated', {})]),
    );
    expect(items.map(({ text, at, shownRoom }) => [text, at, shownRoom])).toEqual([
      ['first', 10, true], ['second', 20, false], ['undated', null, false], ['third', 30, true],
    ]);
    expect(activeExchange?.roomId).toBe('new');
    expect(joinAgentMessages([], undefined)).toEqual({ items: [], waitingCount: 0, activeExchange: null });
  });
});
