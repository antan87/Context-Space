import { describe, expect, it } from 'vitest';
import type { ConversationSnapshot, RoomParticipantSnapshot } from '../../../../../src/agent/conversation-types.js';
import { knownConfig, roomView } from './roomView.js';

type Agent = Partial<RoomParticipantSnapshot> & { id: string };
type Room = Partial<NonNullable<ConversationSnapshot['room']>>;

const agent = (values: Agent) => ({ alias: values.id.toUpperCase(), agent: values.id, status: 'ready', model: null, effort: null, commands: null, ...values }) as RoomParticipantSnapshot;
const chat = (values: Partial<ConversationSnapshot>) => ({ id: 'chat', agent: 'claude', agentName: 'Claude', status: 'ready', entries: [], ...values }) as ConversationSnapshot;
const room = (agents: Agent[], values: Room = {}, chatValues: Partial<ConversationSnapshot> = {}) => chat({
  room: { participants: agents.map(agent), leftParticipants: [], focusedParticipantId: agents[0]?.id ?? null, entryMeta: [], pendingHops: [], activeExchange: null, agentTalkMode: 'auto', turnMode: 'turns', ...values },
  ...chatValues,
});

describe('who is in the chat', () => {
  it('has nobody before there is a chat', () => {
    expect(roomView(null, null)).toMatchObject({ participants: [], focusedId: null, ended: false, empty: false, running: false, stopTarget: null, title: 'Conversation' });
  });

  it('describes a chat without a room as a room with its one agent', () => {
    const view = roomView(chat({ status: 'working', turnId: 't1' }), null);
    expect(view).toMatchObject({ shared: false, focusedId: 'chat', label: 'Claude', status: 'working', running: true, several: false, ended: false });
    expect(view.stopTarget).toMatchObject({ turnId: 't1', canStop: true });
    expect(roomView(chat({ status: 'ended' }), null).ended).toBe(true);
  });

  it('shows the agent the person chose at once, and the confirmed one when that agent is gone', () => {
    const snapshot = room([{ id: 'claude' }, { id: 'codex' }]);
    expect(roomView(snapshot, 'codex').focused?.id).toBe('codex');
    expect(roomView(snapshot, 'gone').focused?.id).toBe('claude');
  });

  it('puts the agents in the order they answer, and new ones last', () => {
    const view = roomView(room([{ id: 'a' }, { id: 'b', status: 'ended' }, { id: 'c' }], { turnOrder: ['c', 'b'] }), null);
    expect(view.ordered.map(({ id }) => id)).toEqual(['c', 'b', 'a']);
    expect(view.orderedLive.map(({ id }) => id)).toEqual(['c', 'a']);
  });

  it('has ended when every agent has, and is empty when they all left', () => {
    expect(roomView(room([{ id: 'a', status: 'ended' }, { id: 'b' }]), null).ended).toBe(false);
    expect(roomView(room([{ id: 'a', status: 'ended' }]), null)).toMatchObject({ ended: true, empty: false });
    expect(roomView(room([]), null)).toMatchObject({ ended: false, empty: true });
  });

  it('still says whose message is whose after the second agent left', () => {
    const entryMeta = [{ participantId: 'a' }, { participantId: 'b' }] as NonNullable<ConversationSnapshot['room']>['entryMeta'];
    expect(roomView(room([{ id: 'a' }], { entryMeta }), null).several).toBe(true);
    expect(roomView(room([{ id: 'a' }]), null).several).toBe(false);
  });

  it('continues a resumed session only when it had loaded', () => {
    const resumed = (entries: ConversationSnapshot['entries']) => room([{ id: 'a', status: 'ended' }], {}, { resume: { sessionId: 's' }, entries });
    expect(roomView(resumed([]), null).canContinue).toBe(false);
    expect(roomView(resumed([{ kind: 'user', text: 'Hi' }]), null).canContinue).toBe(true);
  });
});

describe('what Stop stops', () => {
  const sequence = { sequenceId: 's', activeParticipantId: 'b', activeTurnId: 't2', remainingParticipantIds: ['c'] };

  it('stops the agent in focus before another one that works', () => {
    const agents: Agent[] = [{ id: 'a', status: 'working', turnId: 't1' }, { id: 'b', status: 'working', turnId: 't2' }];
    expect(roomView(room(agents), 'b').stopTarget).toMatchObject({ participant: { id: 'b' }, turnId: 't2' });
    expect(roomView(room([{ id: 'x' }, ...agents]), null).stopTarget).toMatchObject({ participant: { id: 'a' }, turnId: 't1' });
  });

  it('stops the running turn while its agent is already on the way out', () => {
    const view = roomView(room([{ id: 'a', status: 'working', turnId: 't1' }, { id: 'b', status: 'ended' }, { id: 'c' }], { turnSequence: sequence }), null);
    expect(view.stopTarget).toMatchObject({ participant: { id: 'b' }, turnId: 't2', canStop: true });
  });

  it('cannot stop twice, except to end a round of turns', () => {
    const agents: Agent[] = [{ id: 'a', status: 'stopping', turnId: 't1' }];
    expect(roomView(room(agents), null).stopTarget?.canStop).toBe(false);
    expect(roomView(room(agents, { turnSequence: { ...sequence, activeParticipantId: null, activeTurnId: null } }), null).stopTarget?.canStop).toBe(true);
  });

  it('has nothing to stop while a model is changed', () => {
    expect(roomView(room([{ id: 'a', status: 'changing-model' }]), null)).toMatchObject({ running: true, stopTarget: null });
  });
});

it('names a model by the agent that runs here before the one last reported', () => {
  const model = (current: string) => ({ current, options: [] });
  const reported = [{ id: 'claude', name: 'Claude', installed: true, model: model('old'), effort: model('low') }, { id: 'codex', name: 'Codex', installed: true }];
  expect(knownConfig(reported, [])).toEqual({ claude: { model: model('old'), effort: model('low') } });
  expect(knownConfig(reported, [agent({ id: 'claude', model: model('new') })])).toEqual({ claude: { model: model('new'), effort: null } });
  expect(knownConfig(reported, [agent({ id: 'claude', effort: model('high') })])).toEqual({ claude: { model: model('old'), effort: model('high') } });
});
