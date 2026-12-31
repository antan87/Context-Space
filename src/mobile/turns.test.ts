import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { TurnItem, TurnList } from '../shared/phone-turns.js';
import type { ChatSeen } from './reply-session.js';
import { PhoneTurns } from './turns.js';

const claude = { id: 'agent-1', status: 'ready', alias: 'Claude', mode: { current: 'edits' } };
const codex = { id: 'agent-2', status: 'ready', alias: 'Codex', mode: null };

type Room = NonNullable<ChatSeen['room']>;
type Said = { kind: string; text?: string; status?: string; by?: string; at?: number; label?: string };
function chat(id: string, said: Said[], room: Partial<Room> = {}, more: Partial<ChatSeen> = {}): ChatSeen {
  return {
    id, entries: said.map(({ kind, text, status }) => ({ kind, ...(text === undefined ? {} : { text }), ...(status ? { status } : {}) })),
    room: {
      participants: [claude], pendingHops: [],
      entryMeta: said.map(({ by, at, label }, index) => ({
        entryId: `${id}-${index}`, createdAt: at ?? index, ...(by ? { participantId: by } : {}), ...(label ? { turnModeLabel: label } : {}),
      })),
      ...room,
    },
    ...more,
  };
}
const asks = (id: string, text = 'All done. Shall I push it?') => chat(id, [{ kind: 'user', text: 'Go' }, { kind: 'agent', text, by: claude.id }]);

let grants: Record<string, 'all' | string[]>;
let shown: Record<string, ChatSeen>;
let send: ReturnType<typeof vi.fn<(cwd: string, id: string, text: string, options: { targetParticipantIds: string[] }) => void>>;
let turns: PhoneTurns;
const phone = { id: 'p1' };

beforeEach(() => {
  grants = { p1: ['shop'], p2: ['shop'] };
  shown = { '/shop': asks('c1'), '/docs': asks('c2') };
  send = vi.fn();
  turns = new PhoneTurns({
    workspacesOf: (id) => grants[id] ?? [],
    workspace: async (id) => (`/${id}` in shown ? { name: `The ${id}`, cwd: `/${id}` } : null),
    everyWorkspace: async () => Object.keys(shown).map((cwd) => ({ id: cwd.slice(1), name: `The ${cwd.slice(1)}`, cwd })),
    chats: { get: (cwd, id) => { const now = shown[cwd]; return now && (id === undefined || now.id === id) ? now : null; }, send },
    lastQuestion: (text) => /[^.]*\?$/.exec(text)?.[0].trim(),
  });
});

const list = async (who = phone) => await turns.handle(who, { ask: 'turns' }) as TurnList;
async function waiting(who = phone) {
  const item = (await list(who)).items[0] as TurnItem;
  if (!item || item.card.kind === 'desktop') throw new Error('Nothing to answer');
  return { workspaceId: item.workspaceId, turn: item.card.turn };
}
const reply = (body: object, who = phone) => turns.handle(who, { ask: 'reply', with: { requestId: 'r1', text: 'Yes', ...body } });
const receipt = (body: object) => turns.handle(phone, { ask: 'receipt', with: { requestId: 'r1', ...body } });

describe('what a phone sees', () => {
  it('is the open chat of the workspaces it may use, and no path or id of them', async () => {
    // Not an id that the made-up ones could contain by chance.
    shown['/shop'] = asks('open-chat');
    const answer = await list();
    expect(answer).toMatchObject({ sharedWorkspaces: ['The shop'], items: [{ workspaceName: 'The shop', card: { kind: 'reply', agent: 'Claude', preview: 'Shall I push it?' } }] });
    const sent = JSON.stringify(answer);
    for (const secret of ['/shop', 'open-chat', 'agent-1', 'docs', 'All done']) expect(sent).not.toContain(secret);
  });

  it('is every workspace for a phone that may use all, also one that is made later, until that is taken back', async () => {
    grants.p1 = 'all';
    expect((await list()).sharedWorkspaces).toEqual(['The shop', 'The docs']);
    shown['/new'] = asks('c3');
    const { items, sharedWorkspaces } = await list();
    expect(sharedWorkspaces).toContain('The new');
    const made = items.find(({ workspaceName }) => workspaceName === 'The new')!;
    if (made.card.kind === 'desktop') throw new Error('Nothing to answer');
    const answer = { workspaceId: made.workspaceId, turn: made.card.turn };
    grants.p1 = ['shop'];
    expect(await reply(answer)).toEqual({ outcome: 'unavailable' });
    grants.p1 = 'all';
    expect(await reply(answer)).toEqual({ outcome: 'accepted' });
    expect(send).toHaveBeenCalledExactlyOnceWith('/new', 'c3', 'Yes', { targetParticipantIds: ['agent-1'] });
  });

  it('is nothing for a phone that was removed, or a workspace that is gone', async () => {
    grants.p1 = ['shop', 'deleted'];
    expect((await list()).sharedWorkspaces).toEqual(['The shop']);
    delete grants.p1;
    expect(await list()).toEqual({ items: [], sharedWorkspaces: [] });
  });

  it('follows a workspace that is taken away while it is looked up', async () => {
    const asked = list();
    grants.p1 = [];
    expect(await asked).toEqual({ items: [], sharedWorkspaces: [] });
  });

  it.each([
    ['works', { participants: [{ ...claude, status: 'working' }] }, {}],
    ['has messages in line', {}, { queue: [{}] }],
    ['has only agents that left', { participants: [{ ...claude, status: 'ended' }] }, {}],
    ['changes how the agent works', { participants: [{ ...claude, nextMode: 'plan' }] }, {}],
  ] as const)('has no turn when the chat %s', async (_name, room, more) => {
    shown['/shop'] = { ...asks('c1'), ...more, room: { ...asks('c1').room!, ...room } };
    expect(await list()).toEqual({ items: [], sharedWorkspaces: ['The shop'] });
  });

  it('says that a permission waits at the computer, and not for what', async () => {
    shown['/shop'] = chat('c1', [{ kind: 'user' }, { kind: 'permission', status: 'waiting', text: 'rm -rf build' }]);
    expect((await list()).items.map(({ card }) => card)).toEqual([{ kind: 'desktop', reason: 'permission' }]);
  });

  it('shows the agent that finished last, not what agents told each other, and a short piece of it', async () => {
    shown['/shop'] = chat('c1', [
      { kind: 'user' }, { kind: 'agent', by: claude.id, text: `Done ${'😀'.repeat(300)}`, at: 9 },
      { kind: 'agent', by: codex.id, text: 'Earlier', at: 5 }, { kind: 'agent', by: codex.id, text: 'Between us', at: 20, label: 'agent-to-agent' },
    ], { participants: [claude, codex] });
    const { card } = (await list()).items[0]!;
    expect(card).toMatchObject({ kind: 'finished', agent: 'Claude' });
    const text = card.kind === 'desktop' ? '' : card.preview;
    expect(Array.from(text)).toHaveLength(240);
    expect(text.isWellFormed()).toBe(true);
  });
});

describe('a reply', () => {
  it('goes once to the agent that was shown, also when the phone sends it again', async () => {
    const at = await waiting();
    expect(await reply(at)).toEqual({ outcome: 'accepted' });
    expect(await reply(at)).toEqual({ outcome: 'accepted' });
    expect(await receipt(at)).toEqual({ outcome: 'accepted' });
    expect(send).toHaveBeenCalledExactlyOnceWith('/shop', 'c1', 'Yes', { targetParticipantIds: ['agent-1'] });
    expect(await reply({ ...at, text: 'No' })).toEqual({ outcome: 'invalid' });
    expect(await reply({ ...at, requestId: 'r2' })).toEqual({ outcome: 'stale' });
    expect((await list()).items).toEqual([]);
  });

  it('is not sent for a turn that changed after the phone saw it', async () => {
    const at = await waiting();
    shown['/shop'] = asks('c1', 'Wait. Shall I delete it?');
    expect(await reply(at)).toEqual({ outcome: 'stale' });
    expect(send).not.toHaveBeenCalled();
  });

  it('is not sent when another chat was opened, the workspace was taken away, or the phone was removed', async () => {
    const at = await waiting();
    shown['/shop'] = asks('c9');
    expect(await reply(at)).toEqual({ outcome: 'unavailable' });
    shown['/shop'] = asks('c1');
    grants.p1 = ['docs'];
    expect(await reply(at)).toEqual({ outcome: 'unavailable' });
    delete grants.p1;
    expect(await receipt(at)).toEqual({ outcome: 'unavailable' });
    expect(send).not.toHaveBeenCalled();
  });

  it('that failed on the way is unknown, and never sent again', async () => {
    send.mockImplementation(() => { throw new Error('/shop is busy'); });
    const at = await waiting();
    expect(await reply(at)).toEqual({ outcome: 'unknown' });
    expect(await reply(at)).toEqual({ outcome: 'unknown' });
    expect(await receipt(at)).toEqual({ outcome: 'unknown' });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('cannot use what another phone was shown', async () => {
    const mine = await waiting();
    const other = await waiting({ id: 'p2' });
    expect(mine).not.toEqual(other);
    expect(await reply(mine, { id: 'p2' })).toEqual({ outcome: 'unavailable' });
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    ['nothing', { text: '  ' }], ['too much', { text: 'x'.repeat(4001) }], ['a zero character', { text: 'a\0b' }],
    ['a strange request id', { requestId: 'a b' }], ['its own agent', { targetParticipantIds: ['agent-2'] }],
  ])('with %s is refused', async (_name, body) => {
    expect(await reply({ ...await waiting(), ...body })).toEqual({ outcome: 'invalid' });
    expect(send).not.toHaveBeenCalled();
  });

  it('is one of four things a phone can ask', async () => {
    expect(await turns.handle(phone, { ask: 'health' })).toEqual({ ok: true });
    expect(await turns.handle(phone, { ask: 'reply' })).toEqual({ outcome: 'invalid' });
    await expect(turns.handle(phone, { ask: 'files' })).rejects.toThrow('Not known.');
  });

  it('includes where to find this computer from away, while that is on', async () => {
    let away: string | undefined = 'wss://relay.example/v1/phone/room';
    const reachable = new PhoneTurns({ workspacesOf: () => [], workspace: async () => null, everyWorkspace: async () => [], chats: { get: () => null, send }, lastQuestion: () => undefined, awayAddress: () => away });
    expect(await reachable.handle(phone, { ask: 'health' })).toEqual({ ok: true, away });
    away = undefined;
    expect(await reachable.handle(phone, { ask: 'health' })).toEqual({ ok: true });
  });
});
