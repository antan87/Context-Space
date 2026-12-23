import { describe, expect, it } from 'vitest';
import type { ConversationSnapshot } from '../../../../src/agent/conversation-types.js';
import { conversationAvailability, type ConversationViewState } from './conversationViewState.js';

const connecting: ConversationViewState = { snapshot: null, connection: 'connecting' };
const snapshot: ConversationSnapshot = {
  id: 'one', agent: 'claude', agentName: 'Claude', status: 'working', commands: null, model: null, effort: null, modeName: null, mode: null, memoryTokens: null,
  entries: [{ kind: 'user', text: 'Hello' }],
};

describe('conversation view state', () => {
  it('keeps the transcript during a disconnect and restores composer controls after stopping', () => {
    const live = { snapshot, connection: 'open' } as const;
    expect(conversationAvailability(live)).toEqual({ ended: false, canSend: false, canStop: true });
    const offline = { ...live, connection: 'offline' } as const;
    expect(offline.snapshot?.entries).toEqual(snapshot.entries);
    expect(conversationAvailability(offline)).toEqual({ ended: false, canSend: false, canStop: false });
    expect(conversationAvailability({ connection: 'open', snapshot: { ...snapshot, status: 'stopping' } }).canStop).toBe(false);
    expect(conversationAvailability({ connection: 'open', snapshot: { ...snapshot, status: 'ready' } }).canSend).toBe(true);
  });

  it('distinguishes a server restart from a workspace that has never opened a conversation', () => {
    expect(conversationAvailability({ ...connecting, connection: 'open' }).ended).toBe(false);
    expect(conversationAvailability({ connection: 'open', snapshot: { ...snapshot, status: 'ended' } }).ended).toBe(true);
  });
});
