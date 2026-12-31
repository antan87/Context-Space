import { describe, expect, it } from 'vitest';
import type { ConversationSummary } from '../../../src/agent/conversation-summary.js';
import { listedConversations, SHORT_LIST, shortConversationList } from './conversationRows.js';
import { conversationStatus } from './useConversationMenuState.js';

const chat = (id: string, change: Partial<ConversationSummary> = {}): ConversationSummary => ({ id, title: id, agent: 'Claude', status: 'ready', ...change });

describe('the conversations in the menu', () => {
  it('takes the shown one live, and adds it while the list does not have it yet', () => {
    const live = chat('b', { status: 'working' });
    expect(listedConversations([chat('a'), chat('b')], live)).toEqual([chat('a'), live]);
    expect(listedConversations([chat('a')], live)).toEqual([live, chat('a')]);
    expect(listedConversations([chat('a')], null)).toEqual([chat('a')]);
  });

  it('keeps an older one in the short list while it is shown or has something to say', () => {
    const rows = Array.from({ length: SHORT_LIST + 3 }, (_, index) => ({ id: String(index), status: index === SHORT_LIST + 2 ? 'Question' : undefined }));
    const shown = String(SHORT_LIST + 1);
    expect(shortConversationList(rows, shown).map(({ id }) => id)).toEqual(['0', '1', '2', '3', '4', shown, String(SHORT_LIST + 2)]);
    expect(shortConversationList(rows.slice(0, SHORT_LIST), undefined)).toHaveLength(SHORT_LIST);
  });

  it('says what one waits for before what it does, and unsent text last', () => {
    expect(conversationStatus(chat('a', { status: 'working', waitingFor: 'permission' }), true)).toEqual({ status: 'Command request', waiting: true });
    expect(conversationStatus(chat('a', { status: 'working' }), true)).toEqual({ status: 'Running', waiting: false });
    expect(conversationStatus(chat('a'), true)).toEqual({ status: 'Unsent', waiting: false });
    expect(conversationStatus(chat('a', { otherRunning: true }), false).status).toBe('Running');
    expect(conversationStatus(chat('a', { status: 'working', waitsForCi: true }), false)).toEqual({ status: 'Waiting for CI', waiting: false });
    expect(conversationStatus(chat('a', { waitsForCi: true, otherRunning: true }), false).status).toBe('Running');
    expect(conversationStatus(chat('a', { waitsForCi: true, waitingFor: 'question' }), false).status).toBe('Question');
    expect(conversationStatus(chat('a'), false).status).toBeUndefined();
  });
});
