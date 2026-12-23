import { expect, it } from 'vitest';
import type { RoomParticipantSnapshot } from '../../../../src/agent/conversation-types.js';
import { messageHandoff } from './messageHandoff.js';

const agent = (id: string, status: RoomParticipantSnapshot['status'] = 'ready') => ({ id, alias: id.toUpperCase(), status }) as RoomParticipantSnapshot;

it('offers a review by another agent, and sending away every agent but the first', () => {
  const room = [agent('claude'), agent('codex')];
  expect(messageHandoff('claude', room)).toEqual({ authorId: 'claude', authorAlias: 'CLAUDE', peerId: 'codex', peerAlias: 'CODEX', canDismiss: false });
  expect(messageHandoff('codex', room)).toEqual({ authorId: 'codex', authorAlias: 'CODEX', peerId: 'claude', peerAlias: 'CLAUDE', canDismiss: true });
});

it('does not ask an agent that has ended', () => {
  expect(messageHandoff('codex', [agent('claude', 'ended'), agent('codex')])).toMatchObject({ peerId: undefined, canDismiss: true });
  expect(messageHandoff('codex', [agent('claude', 'ended'), agent('codex'), agent('gemini')])).toMatchObject({ peerId: 'gemini' });
});

it('offers nothing with one agent, and for a message by an agent that is not in the chat', () => {
  expect(messageHandoff('claude', [agent('claude')])).toEqual({ canDismiss: false });
  expect(messageHandoff('gone', [agent('claude'), agent('codex')])).toEqual({ canDismiss: false });
  expect(messageHandoff(undefined, [agent('claude'), agent('codex')])).toEqual({ canDismiss: false });
});
