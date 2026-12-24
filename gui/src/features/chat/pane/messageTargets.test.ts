import { describe, expect, it } from 'vitest';
import type { ConversationSnapshot, RoomParticipantSnapshot } from '../../../../../src/agent/conversation-types.js';
import { draftTargets, messageAvailability, sentTargets, suggestionTargets } from './messageTargets.js';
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

describe('who a message is for', () => {
  const both = room({ claude: 'ready', codex: 'ready' }, { turnOrder: ['codex', 'claude'] });

  it('is the agent in focus, unless the words name others', () => {
    expect(ids(draftTargets('Hello', both, false))).toEqual(['claude']);
    expect(sentTargets('Hello', both, false)).toEqual({ targetParticipantIds: ['claude'] });
    expect(ids(draftTargets('@codex look', both, false))).toEqual(['codex']);
    expect(sentTargets('@codex look', both, false)).toEqual({ targetParticipantIds: ['codex'] });
  });

  it('goes to all in the order they answer', () => {
    const everyone = { targetParticipantIds: ['codex', 'claude'], turnMode: 'turns' };
    expect(sentTargets('Hello', both, true)).toEqual(everyone);
    expect(sentTargets('@all hello', both, false)).toEqual(everyone);
    expect(suggestionTargets(both, true, [])).toEqual(everyone);
  });

  it('leaves out agents that have ended', () => {
    const one = room({ claude: 'ended', codex: 'ready' });
    expect(draftTargets('Hello', one, false)).toEqual([]);
    expect(sentTargets('Hello', one, false)).toEqual({});
    expect(sentTargets('Hello', one, true)).toEqual({ targetParticipantIds: ['codex'] });
  });
});

describe('whether a message can go', () => {
  const check = (view: ReturnType<typeof room>, { text = 'Hello', all = false, connection = 'open' as const, changing = [] as string[], queued = 0 } = {}) =>
    messageAvailability({ room: view, targets: draftTargets(text, view, all), all, connection, changingIds: new Set(changing), queued });

  it('sends to an agent that is ready, also while another one works', () => {
    expect(check(room({ claude: 'ready', codex: 'working' }))).toEqual({ canSend: true, canQueue: false, waits: false });
  });

  it('queues for an agent that works, or whose settings are being changed', () => {
    expect(check(room({ claude: 'working' }))).toEqual({ canSend: false, canQueue: true, waits: true });
    expect(check(room({ claude: 'ready' }), { changing: ['claude'] })).toEqual({ canSend: false, canQueue: true, waits: true });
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
    expect(check(room({ claude: 'ended' }))).toEqual({ canSend: false, canQueue: false, waits: false });
  });
});
