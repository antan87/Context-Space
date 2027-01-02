import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AcpCliAdapter } from '../agent/AcpCliAdapter.js';
import { lastQuestion } from '../agent/asked-in-words.js';
import { permissionHeading, type ConversationPermission } from '../agent/conversation-types.js';
import { Conversations } from '../agent/conversations.js';
import { PhoneChats, type OpenChat } from '../mobile/chats.js';
import type { PhoneWorkspaces } from '../shared/phone-access.js';
import type { PhoneChat, PhoneChatChoices, PhoneChatList, PhoneClosedChat, PhoneOpened } from '../shared/phone-chats.js';
import { phoneOthers, phoneStart } from './phone-start.js';

const phone = { id: 'pixel' };

type Start = ConstructorParameters<typeof PhoneChats>[0]['start'];
const noStart: Start = { saved: () => null, agents: async () => [], prepare: async () => undefined, open: async () => { throw new Error('Not here'); } };

function phoneOn(chats: ConstructorParameters<typeof PhoneChats>[0]['chats'], cwd: string, start = noStart, others?: ConstructorParameters<typeof PhoneChats>[0]['others']) {
  const may: { use: PhoneWorkspaces; gone?: boolean; approve?: boolean } = { use: ['shop'] };
  let asked = 0;
  const side = new PhoneChats({ chats, start, ...(others ? { others } : {}), mayApprove: () => may.approve === true, permissionHeading: (entry, name) => permissionHeading(entry as ConversationPermission, name), lastQuestion, workspacesOf: () => may.use, workspace: async (id) => may.gone ? null : { id, name: 'Shop', cwd }, everyWorkspace: async () => [{ id: 'shop', name: 'Shop', cwd }, { id: 'secret', name: 'Secret', cwd: `${cwd}/x` }] });
  const ask = (name: string, body?: object) => side.handle(phone, { id: 1, ask: name, with: body } as never);
  /** Like the app: with what the phone was told about the last chat. */
  const open = async (workspace: string, agent: string | null, requestId = `o${++asked}`, seen?: string) =>
    ask('open', { workspace, agent, requestId, seen: seen ?? (await ask('closed', { workspace }) as PhoneClosedChat | null)?.seen ?? 'none' }) as Promise<PhoneOpened>;
  return { may, ask, open, choices: (chat: string) => ask('choices', { chat }) as Promise<PhoneChatChoices | null>, closed: (workspace: string) => ask('closed', { workspace }) as Promise<PhoneClosedChat | null>, list: () => ask('chats') as Promise<PhoneChatList>, chat: (chat: string) => ask('chat', { chat }) as Promise<PhoneChat | null> };
}

describe('with the real chat', () => {
  let dir: string;
  let chats: Conversations;
  let agent: AcpCliAdapter;
  let finish: () => void;
  let id: string;
  let side: ReturnType<typeof phoneOn>;
  const ready = () => vi.waitFor(() => expect(chats.get(dir, id)?.status).toBe('ready'));
  const written = () => chats.get(dir, id)!.entries.flatMap((entry) => entry.kind === 'user' ? [entry.text] : []);

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'phone-chats-'));
    agent = new AcpCliAdapter({ executable: '', args: [], label: 'Stand-in', contextSpaceMcp: false });
    vi.spyOn(agent, 'start').mockResolvedValue(undefined);
    vi.spyOn(agent, 'send').mockImplementation(() => new Promise((resolve) => { finish = () => resolve(undefined as never); }));
    vi.spyOn(agent, 'cancelTurn').mockImplementation(async () => finish());
    vi.spyOn(agent, 'stop').mockImplementation(async () => finish?.());
    chats = new Conversations(() => agent, 1000, () => path.join(dir, 'records'));
    side = phoneOn({
      get: (cwd, one) => chats.getOpen(cwd, one), send: (...all) => chats.send(...all), enqueue: (...all) => { chats.enqueue(...all); },
      answerQuestion: (...all) => chats.answerQuestion(...all), answerPermission: (...all) => chats.answerPermission(...all), stopTurn: (...all) => chats.stopTurn(...all), resumeQueue: (...all) => { chats.resumeQueue(...all); },
      set: (cwd, one, who, kind, value) => (kind === 'model' ? chats.changeModel(cwd, one, value, who) : kind === 'effort' ? chats.changeEffort(cwd, one, value, who) : chats.changeMode(cwd, one, value, who)),
    }, dir, phoneStart(chats, async () => [
      { id: 'claude', name: 'Claude', installed: true }, { id: 'codex', name: 'Codex', installed: false },
    ] as never, async () => undefined));
    id = chats.start(dir, 'claude', null);
    await ready();
  });
  afterEach(async () => {
    await chats.dispose();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('is written to when it is free, once, and only when the person saw the latest answer', async () => {
    const { chats: [card], sharedWorkspaces } = await side.list();
    expect(sharedWorkspaces).toEqual(['Shop']);
    expect(card).toMatchObject({ workspaceName: 'Shop', state: 'free', preview: '' });
    const chat = card!.chat;
    const first = { chat, requestId: 'r1', after: null, text: 'Run the tests.' };
    expect(await side.ask('say', first)).toEqual({ outcome: 'accepted' });
    expect(await side.ask('say', first)).toEqual({ outcome: 'accepted' });
    expect(await side.ask('say', { ...first, text: 'Other' })).toEqual({ outcome: 'invalid' });
    expect(await side.ask('happened', { chat, requestId: 'r1' })).toEqual({ outcome: 'accepted' });
    expect(written()).toEqual(['Run the tests.']);

    agent.emit('message', 'They pass. Shall I push?');
    finish();
    await ready();
    const seen = (await side.chat(chat))!;
    expect(seen).toMatchObject({ state: 'waiting', preview: 'Shall I push?', earlier: false, canStop: false });
    expect(seen.messages.map(({ from, text }) => [from === null, text])).toEqual([[true, 'Run the tests.'], [false, 'They pass. Shall I push?']]);
    expect(await side.ask('say', { chat, requestId: 'r2', after: null, text: 'Yes' })).toEqual({ outcome: 'stale' });
    expect(await side.ask('happened', { chat, requestId: 'r2' })).toEqual({ outcome: 'unknown' });
    expect(await side.ask('say', { chat, requestId: 'r2', after: seen.messages.at(-1)!.id, text: 'Yes' })).toEqual({ outcome: 'accepted' });
    expect(written()).toEqual(['Run the tests.', 'Yes']);
  });

  it('puts what is written meanwhile in line, and after a stop it waits for the person', async () => {
    const chat = (await side.list()).chats[0]!.chat;
    await side.ask('say', { chat, requestId: 'r1', after: null, text: 'Build it.' });
    await vi.waitFor(async () => expect(await side.chat(chat)).toMatchObject({ state: 'working', canStop: true }));
    const later = { chat, requestId: 'r2', after: null, text: 'Then test it.' };
    expect(await side.ask('say', later)).toEqual({ outcome: 'accepted' });
    expect(await side.ask('say', later)).toEqual({ outcome: 'accepted' });
    expect((await side.chat(chat))!.queued).toMatchObject([{ id: 'r2', text: 'Then test it.', whole: 'Then test it.' }]);

    expect(await side.ask('stop', { chat, requestId: 's1' })).toEqual({ outcome: 'accepted' });
    await ready();
    expect(agent.cancelTurn).toHaveBeenCalledTimes(1);
    expect(await side.chat(chat)).toMatchObject({ queuePaused: true, canStop: false });
    expect(written()).toEqual(['Build it.']);
    expect(await side.ask('resume', { chat, requestId: 'g1' })).toEqual({ outcome: 'accepted' });
    await vi.waitFor(() => expect(written()).toEqual(['Build it.', 'Then test it.']));
    finish();
  });

  const mode = (current: string) => ({ current, options: [['plan', 'Plan'], ['default', 'Manual'], ['acceptEdits', 'Accept edits'], ['bypassPermissions', 'Bypass permissions']].map(([value, label]) => ({ value: value!, label: label! })) });

  it('changes the model at once, and the permission level from the next answer while the agent works', async () => {
    agent.emit('modes', mode('default'));
    agent.emit('config', [{ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'opus', options: [{ value: 'opus', name: 'Opus' }, { value: 'haiku', name: 'Haiku' }] }]);
    let works = true;
    vi.spyOn(agent, 'setConfigOption').mockImplementation(async (id, value) => {
      if (!works) throw new Error('No');
      agent.emit('config', [{ id, name: 'Model', category: 'model', type: 'select', currentValue: value, options: [{ value: 'opus', name: 'Opus' }, { value: 'haiku', name: 'Haiku' }] }]);
    });
    const setMode = vi.spyOn(agent, 'setMode').mockImplementation(async (value) => { agent.emit('modes', mode(value)); });
    const { chat } = (await side.list()).chats[0]!;
    const person = async () => (await side.chat(chat))!.people![0]!;
    const setting = async (kind: string) => (await person()).settings.find((one) => one.kind === kind)!;
    const { id: who, settings } = await person();
    expect(settings.map(({ kind, current, canChange }) => [kind, current, canChange])).toEqual([['model', 'opus', true], ['mode', 'default', true]]);

    expect(await side.ask('set', { chat, requestId: 'm1', agent: who, kind: 'model', from: 'opus', to: 'haiku' })).toEqual({ outcome: 'accepted' });
    await vi.waitFor(async () => expect(await setting('model')).toMatchObject({ current: 'haiku', canChange: true }));
    works = false;
    expect(await side.ask('set', { chat, requestId: 'm2', agent: who, kind: 'model', from: 'haiku', to: 'opus' })).toEqual({ outcome: 'accepted' });
    await vi.waitFor(async () => expect(await setting('model')).toMatchObject({ current: 'haiku', problem: 'Couldn’t switch to Opus.' }));
    works = true;

    await side.ask('say', { chat, requestId: 'r1', after: null, text: 'Build it.' });
    await vi.waitFor(async () => expect(await side.chat(chat)).toMatchObject({ state: 'working' }));
    expect((await setting('model')).canChange).toBe(false);
    expect(await side.ask('set', { chat, requestId: 'm3', agent: who, kind: 'model', from: 'haiku', to: 'opus' })).toEqual({ outcome: 'unavailable' });
    expect(await side.ask('set', { chat, requestId: 'l1', agent: who, kind: 'mode', from: 'default', to: 'plan' })).toEqual({ outcome: 'accepted' });
    expect(await setting('mode')).toMatchObject({ current: 'default', next: 'plan', canChange: true });
    expect(setMode).not.toHaveBeenCalled();
    finish();
    await vi.waitFor(async () => expect(await setting('mode')).toMatchObject({ current: 'plan' }));
    expect(await setting('mode')).not.toHaveProperty('next');
    expect(setMode.mock.calls).toEqual([['plan']]);
  });
});

describe('starting a chat from a phone', () => {
  let dir: string;
  let chats: Conversations;
  let side: ReturnType<typeof phoneOn>;
  const started = vi.fn();
  /** Emits the levels it offers when it starts, like a real agent. */
  let level: string | undefined;
  const prepared = vi.fn(async () => undefined);

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'phone-start-'));
    started.mockClear();
    prepared.mockClear();
    level = undefined;
    const make = () => {
      const agent = new AcpCliAdapter({ executable: '', args: [], label: 'Stand-in', contextSpaceMcp: false });
      const modes = (current: string) => agent.emit('modes', { current, options: ['plan', 'default', 'acceptEdits', 'bypassPermissions'].map((value) => ({ value, label: value })) });
      vi.spyOn(agent, 'start').mockImplementation(async (_cwd, _session, profile) => { started(profile); if (level) modes(level); });
      vi.spyOn(agent, 'setMode').mockImplementation(async (value) => { modes(value); });
      vi.spyOn(agent, 'send').mockImplementation(async () => { agent.emit('message', 'Hello.'); return undefined as never; });
      vi.spyOn(agent, 'stop').mockResolvedValue(undefined);
      return agent;
    };
    const open = () => {
      chats = new Conversations(make, 1000, () => path.join(dir, 'records'));
      side = phoneOn({
        get: (cwd, one) => chats.getOpen(cwd, one), running: (cwd) => chats.running(cwd), send: (...all) => chats.send(...all), enqueue: (...all) => { chats.enqueue(...all); },
        answerQuestion: (...all) => chats.answerQuestion(...all), answerPermission: (...all) => chats.answerPermission(...all), stopTurn: (...all) => chats.stopTurn(...all), resumeQueue: (...all) => { chats.resumeQueue(...all); },
        set: (cwd, one, who, kind, value) => (kind === 'model' ? chats.changeModel(cwd, one, value, who) : kind === 'effort' ? chats.changeEffort(cwd, one, value, who) : chats.changeMode(cwd, one, value, who)),
      }, dir, phoneStart(chats, async () => [
        { id: 'claude', name: 'Claude', installed: true }, { id: 'codex', name: 'Codex', installed: false },
      ] as never, prepared), phoneOthers(chats));
    };
    restart = async () => { await chats.dispose(); open(); };
    open();
  });
  let restart: () => Promise<void>;
  afterEach(async () => {
    await chats.dispose();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('starts one with an installed agent, and goes on with it after a restart', async () => {
    const { chats: none, closed: [shop, ...more] } = await side.list();
    expect([none, more]).toEqual([[], []]);
    expect(shop).toMatchObject({ workspaceName: 'Shop' });
    const first = await side.closed(shop!.workspace);
    expect(first).toMatchObject({ agents: [{ agent: 'claude', name: 'Claude' }] });
    expect(first!.last).toBeUndefined();
    expect(await side.open(shop!.workspace, 'codex')).toEqual({ outcome: 'invalid' });
    expect(await side.open(shop!.workspace, null)).toEqual({ outcome: 'unavailable' });

    // Two taps are one chat.
    const [one, two] = await Promise.all([side.open(shop!.workspace, 'claude'), side.open(shop!.workspace, 'claude')]);
    expect(one).toEqual({ outcome: 'accepted', chat: expect.any(String) });
    expect(two).toEqual(one);
    // Also when the phone did not hear that it started.
    expect(await side.open(shop!.workspace, 'claude')).toEqual(one);
    expect(await side.closed(shop!.workspace)).toBeNull();
    await vi.waitFor(async () => expect(await side.chat(one.chat!)).toMatchObject({ state: 'free' }));
    expect(started).toHaveBeenCalledTimes(1);
    expect(await side.ask('say', { chat: one.chat, requestId: 'r1', after: null, text: 'Hi' })).toEqual({ outcome: 'accepted' });
    await vi.waitFor(async () => expect(await side.chat(one.chat!)).toMatchObject({ state: 'waiting' }));

    await restart();
    const { chats: open, closed: [again] } = await side.list();
    expect(open).toEqual([]);
    expect((await side.closed(again!.workspace))!.last).toMatchObject({ agents: ['Claude'], preview: 'Hello.' });
    const back = await side.open(again!.workspace, null);
    expect(back.outcome).toBe('accepted');
    await vi.waitFor(async () => expect((await side.chat(back.chat!))?.state).toBe('waiting'));
    expect((await side.chat(back.chat!))!.messages.map(({ text }) => text)).toEqual(['Hi', 'Hello.']);
    expect((await side.list()).closed).toEqual([]);
  });

  it('goes on only with the chat the person saw, and starts nothing again for the same request', async () => {
    const [shop] = (await side.list()).closed;
    const begun = await side.open(shop!.workspace, 'claude', 'same');
    await vi.waitFor(async () => expect(await side.chat(begun.chat!)).toMatchObject({ state: 'free' }));
    await side.ask('say', { chat: begun.chat, requestId: 'r1', after: null, text: 'Hi' });
    await vi.waitFor(async () => expect(await side.chat(begun.chat!)).toMatchObject({ state: 'waiting' }));
    await restart();
    const [again] = (await side.list()).closed;
    const { seen } = (await side.closed(again!.workspace))!;

    // At the computer another chat took its place, and that one ended too.
    const other = chats.start(dir, 'claude', chats.get(dir)!.id);
    await vi.waitFor(() => expect(chats.get(dir, other)?.status).toBe('ready'));
    chats.send(dir, other, 'Something else');
    await vi.waitFor(() => expect(chats.get(dir, other)?.entries.at(-1)).toMatchObject({ kind: 'agent' }));
    await chats.endWorkspace(dir);
    await side.list();
    started.mockClear();
    expect(await side.open(again!.workspace, null, 'old', seen)).toEqual({ outcome: 'stale' });
    expect(started).not.toHaveBeenCalled();

    const opened = await side.open(again!.workspace, null, 'once');
    expect(opened.outcome).toBe('accepted');
    await vi.waitFor(() => expect(started).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(chats.get(dir)?.status).toBe('ready'));
    await chats.endWorkspace(dir);
    const { seen: now } = (await side.closed(again!.workspace))!;
    expect(await side.open(again!.workspace, null, 'once', now)).toEqual({ outcome: 'accepted', chat: opened.chat });
    expect(started).toHaveBeenCalledTimes(1);
  });

  /** A chat with one answer in it, open on the phone. */
  const talk = async (text: string, chat?: string) => {
    const handle = chat ?? (await side.open((await side.list()).closed[0]!.workspace, 'claude')).chat!;
    await vi.waitFor(async () => expect(await side.chat(handle)).toMatchObject({ state: 'free' }));
    await side.ask('say', { chat: handle, requestId: 'first', after: null, text });
    await vi.waitFor(async () => expect(await side.chat(handle)).toMatchObject({ state: 'waiting' }));
    return handle;
  };

  it('starts another chat while one is open, once, and goes back to the earlier one', async () => {
    level = 'bypassPermissions';
    const first = await talk('Fix the basket');
    const firstId = chats.get(dir)!.id;
    const { others, draftKey } = (await side.chat(first))!;
    expect(others).toBe(true);
    expect(draftKey).toMatch(/^[0-9a-f]{32}$/);
    expect(await side.choices(first)).toEqual({ agents: [{ agent: 'claude', name: 'Claude', suggested: true }], earlier: [] });
    expect(await side.ask('another', { chat: first, agent: 'codex', requestId: 'n0' })).toEqual({ outcome: 'invalid' });

    const wanted = { chat: first, agent: 'claude', requestId: 'n1' };
    const [one, two] = await Promise.all([side.ask('another', wanted), side.ask('another', wanted)]) as PhoneOpened[];
    expect(one).toEqual({ outcome: 'accepted', chat: expect.any(String) });
    expect(two).toEqual(one);
    expect(one!.chat).not.toBe(first);
    await vi.waitFor(() => expect(started).toHaveBeenCalledTimes(2));
    // The first one goes on beside it, and nothing starts from there.
    expect(await side.chat(first)).toMatchObject({ chat: first, aside: true });
    expect(await side.choices(first)).toBeNull();
    // Another tap on the old screen starts nothing more.
    expect(await side.ask('another', { ...wanted, requestId: 'n2' })).toMatchObject({ outcome: expect.stringMatching(/stale|unavailable/) });
    expect(chats.list(dir)).toHaveLength(2);
    // It asks first, however freely the agent starts by itself.
    await vi.waitFor(() => expect(chats.get(dir)?.mode?.current).toBe('default'));

    await talk('Write the notes', one!.chat);
    expect((await side.chat(one!.chat!))!.draftKey).not.toBe(draftKey);
    const { earlier } = (await side.choices(one!.chat!))!;
    expect(earlier).toEqual([{ earlier: expect.any(String), title: 'Fix the basket', agent: 'Claude', at: expect.any(Number), state: 'waiting' }]);
    expect(JSON.stringify(earlier)).not.toContain(firstId);
    const back = await side.ask('earlier', { chat: one!.chat, earlier: earlier[0]!.earlier, requestId: 'b1' }) as PhoneOpened;
    expect(back.outcome).toBe('accepted');
    expect((await side.chat(back.chat!))!.messages[0]).toMatchObject({ text: 'Fix the basket' });
    expect(back.chat).toBe(first);
    expect(await side.chat(first)).not.toHaveProperty('aside');
    expect((await side.chat(back.chat!))!.draftKey).toBe(draftKey);
    // Its agent was still there, in the level the person gave it here.
    expect(chats.get(dir)).toMatchObject({ id: firstId, mode: { current: 'bypassPermissions' } });
    expect(started).toHaveBeenCalledTimes(2);
    await restart();
    const later = await side.open((await side.list()).closed[0]!.workspace, null);
    expect((await side.chat(later.chat!))!.draftKey).toBe(draftKey);
  });

  it('lists every open chat of a workspace, and writes to one that the window does not show', async () => {
    const first = await talk('Fix the basket');
    const firstId = chats.get(dir)!.id;
    const [alone] = (await side.list()).chats;
    expect(alone).not.toHaveProperty('title');
    expect(alone).not.toHaveProperty('aside');

    const second = chats.start(dir, 'claude', firstId);
    await vi.waitFor(() => expect(chats.get(dir, second)?.status).toBe('ready'));
    const both = (await side.list()).chats;
    expect(both).toMatchObject([{ state: 'free' }, { chat: first, title: 'Fix the basket', aside: true, state: 'waiting', preview: 'Hello.' }]);
    expect(both[0]!.place).toBe(both[1]!.place);
    expect((await side.chat(both[0]!.chat))!.draftKey).not.toBe((await side.chat(first))!.draftKey);

    const after = (await side.chat(first))!.messages.at(-1)!.id;
    expect(await side.ask('say', { chat: first, requestId: 'a1', after, text: 'And the total' })).toEqual({ outcome: 'accepted' });
    expect(chats.get(dir, firstId)!.entries.filter(({ kind }) => kind === 'user')).toHaveLength(2);
    // The window stays where the person at the computer left it.
    expect(chats.get(dir)!.id).toBe(second);
    expect(chats.get(dir, second)!.entries.some(({ kind }) => kind === 'user')).toBe(false);

    // An empty one that nobody looks at is not listed.
    chats.show(dir, firstId);
    expect((await side.list()).chats.map(({ chat }) => chat)).toEqual([first]);
    side.may.use = [];
    expect(await side.chat(first)).toBeNull();
    expect((await side.list()).chats).toEqual([]);
  });

  it('starts the agents of an earlier chat again, and they ask first unless they only planned', async () => {
    for (const [was, now] of [['bypassPermissions', 'default'], ['plan', 'plan']]) {
      level = was;
      const chat = await talk(`In ${was}`, (await side.list()).chats[0] && ((await side.ask('another', { chat: (await side.list()).chats[0]!.chat, agent: 'claude', requestId: `n-${was}` })) as PhoneOpened).chat);
      await chats.changeMode(dir, chats.get(dir)!.id, was!, chats.get(dir)!.room!.participants[0]!.id);
      await vi.waitFor(() => expect(chats.get(dir)?.mode?.current).toBe(was));
      expect(chat).toBeTruthy();
      level = 'acceptEdits';
      await restart();
      const again = (await side.open((await side.list()).closed[0]!.workspace, 'claude')).chat!;
      const old = (await side.choices(again))!.earlier.find(({ title }) => title === `In ${was}`)!;
      expect(old).not.toHaveProperty('state');
      const back = await side.ask('earlier', { chat: again, earlier: old.earlier, requestId: `b-${was}` }) as PhoneOpened;
      expect(back.outcome).toBe('accepted');
      await vi.waitFor(() => expect(chats.get(dir)).toMatchObject({ status: 'ready', mode: { current: now } }));
    }
  });

  it('adds an agent that asks first, writes to the chosen one, and takes one out but never the last', async () => {
    level = 'acceptEdits';
    const chat = await talk('Hi');
    const [claude] = (await side.chat(chat))!.people!;
    expect((await side.chat(chat))!.to).toBe(claude!.id);
    expect(await side.ask('leave', { chat, agent: claude!.id, requestId: 'l0' })).toEqual({ outcome: 'invalid' });

    const wanted = { chat, agent: 'claude', requestId: 'j1' };
    expect(await Promise.all([side.ask('join', wanted), side.ask('join', wanted)])).toEqual([{ outcome: 'accepted', chat }, { outcome: 'accepted', chat }]);
    const added = async () => (await side.chat(chat))!.people!.find(({ id }) => id !== claude!.id);
    await vi.waitFor(async () => expect((await added())!.settings.find(({ kind }) => kind === 'mode')).toMatchObject({ current: 'default', canChange: true }));
    expect((await side.chat(chat))!.people).toHaveLength(2);
    // What is written still goes to the one that was read last, unless the person chooses.
    expect((await side.chat(chat))!.to).toBe(claude!.id);
    const after = (await side.chat(chat))!.messages.at(-1)!.id;
    const id = (await added())!.id;
    expect(await side.ask('say', { chat, requestId: 't0', after, text: 'You', to: 'made-up' })).toEqual({ outcome: 'unavailable' });
    expect(await side.ask('say', { chat, requestId: 't1', after, text: 'You', to: id })).toEqual({ outcome: 'accepted' });
    await vi.waitFor(async () => expect(await side.chat(chat)).toMatchObject({ state: 'waiting', to: id }));

    expect(await side.ask('leave', { chat, agent: claude!.id, requestId: 'l1' })).toEqual({ outcome: 'accepted' });
    expect(await side.ask('leave', { chat, agent: claude!.id, requestId: 'l1' })).toEqual({ outcome: 'accepted' });
    // Also while the first one is still leaving.
    expect(await side.ask('leave', { chat, agent: id, requestId: 'l2' })).toEqual({ outcome: 'invalid' });
    await vi.waitFor(async () => expect((await side.chat(chat))!.people!.map((one) => one.id)).toEqual([id]));
  });

  it('starts, opens and adds nothing once the workspace is taken away or the window shows another chat', async () => {
    const chat = await talk('Hi');
    started.mockClear();
    prepared.mockImplementationOnce(async () => { side.may.use = []; return undefined; });
    expect(await side.ask('another', { chat, agent: 'claude', requestId: 'n1' })).toEqual({ outcome: 'unavailable' });
    side.may.use = ['shop'];
    const again = (await side.list()).chats[0]!.chat;
    expect(await side.ask('earlier', { chat: again, earlier: 'made-up', requestId: 'b1' })).toEqual({ outcome: 'invalid' });
    prepared.mockImplementationOnce(async () => { chats.start(dir, 'claude', chats.get(dir)!.id); return undefined; });
    expect(await side.ask('join', { chat: again, agent: 'claude', requestId: 'j1' })).toEqual({ outcome: 'stale' });
    expect(await side.choices(again)).toBeNull();
    await vi.waitFor(() => expect(started).toHaveBeenCalledTimes(1));
    expect(chats.get(dir)!.room!.participants).toHaveLength(1);
  });

  it('starts nothing in a workspace that was taken away meanwhile', async () => {
    const [shop] = (await side.list()).closed;
    const opening = side.open(shop!.workspace, 'claude');
    side.may.use = [];
    expect(await opening).toEqual({ outcome: 'unavailable' });
    expect(await side.closed(shop!.workspace)).toBeNull();
    expect(chats.getOpen(dir)).toBeNull();
    side.may.use = ['shop'];
    expect(await side.open('made-up', 'claude')).toEqual({ outcome: 'unavailable' });
    // Archived, before the phone asks for the list again.
    const known = await side.closed(shop!.workspace);
    side.may.gone = true;
    expect(await side.closed(shop!.workspace)).toBeNull();
    expect(await side.open(shop!.workspace, 'claude', 'late', known!.seen)).toEqual({ outcome: 'unavailable' });
    expect(prepared).not.toHaveBeenCalled();
    expect(started).not.toHaveBeenCalled();
  });
});

describe('what a phone may see and do', () => {
  const question = {
    kind: 'question', status: 'waiting', requestId: 'q1', message: 'Which one?', answerable: true,
    fields: [{ key: 'pick', kind: 'choice' as const, required: true, choices: [{ value: 'a', label: 'A' }] }, { key: 'pick_other', kind: 'text' as const, required: false, customAnswerFor: 'pick' }],
  };
  function chatWith(entries: OpenChat['entries'], status = 'working', more: Partial<OpenChat> = {}): OpenChat {
    return {
      id: 'c1', entries, ...more,
      room: { participants: [{ id: 'p1', alias: 'Claude', status, turnId: 't1' }], pendingHops: [], entryMeta: entries.map((_, index) => ({ entryId: `e${index}`, participantId: 'p1', createdAt: index + 1 })) },
    };
  }
  function fake(chat: OpenChat | null) {
    const now = { chat };
    const engine = { get: (cwd: string) => cwd === '/shop' ? now.chat : null, send: vi.fn(), enqueue: vi.fn(), answerQuestion: vi.fn(), answerPermission: vi.fn(), stopTurn: vi.fn(async () => undefined), resumeQueue: vi.fn(), set: vi.fn(async () => undefined) };
    return { now, engine, ...phoneOn(engine, '/shop') };
  }

  it('answers a question card with its choices', async () => {
    const { ask, list, chat, engine } = fake(chatWith([question]));
    const [card] = (await list()).chats;
    expect(card).toMatchObject({ state: 'asks', preview: 'Which one?' });
    expect((await chat(card!.chat))!.question).toEqual({
      id: 'q1', from: 'Claude', message: 'Which one?',
      fields: [{ key: 'pick', kind: 'choice', required: true, choices: [{ value: 'a', label: 'A' }] }, { key: 'pick_other', kind: 'text', required: false, otherFor: 'pick' }],
    });
    const answer = { chat: card!.chat, question: 'q1', content: { pick: 'a' } };
    expect(await ask('answer', { ...answer, requestId: 'a1', question: 'q0' })).toEqual({ outcome: 'stale' });
    engine.answerQuestion.mockImplementationOnce(() => { throw Object.assign(new Error(), { status: 400 }); });
    expect(await ask('answer', { ...answer, requestId: 'a1' })).toEqual({ outcome: 'invalid' });
    expect(await ask('answer', { ...answer, requestId: 'a1' })).toEqual({ outcome: 'accepted' });
    expect(engine.answerQuestion).toHaveBeenLastCalledWith('/shop', 'c1', 'q1', 'accept', { pick: 'a' });
    expect(await ask('answer', { ...answer, requestId: 'a2', content: null })).toEqual({ outcome: 'accepted' });
    expect(engine.answerQuestion).toHaveBeenLastCalledWith('/shop', 'c1', 'q1', 'decline', undefined);
  });

  it('keeps commands, permissions and secrets on the computer', async () => {
    const { ask, list, chat, now } = fake(chatWith([
      { kind: 'activity', status: 'in_progress', tool: 'execute', text: 'rm -rf /private', message: '/private' },
      { kind: 'permission', status: 'waiting', requestId: 'p1', text: 'rm -rf /private' },
    ]));
    const [card] = (await list()).chats;
    expect(card).toMatchObject({ state: 'computer', preview: 'Something waits for you on the computer' });
    const seen = await chat(card!.chat);
    expect(seen).toMatchObject({ messages: [], doing: 'Claude is running a command' });
    expect(JSON.stringify(seen)).not.toContain('private');

    now.chat = chatWith([{ ...question, message: 'Your token?', fields: [{ key: 'token', kind: 'text', required: true, secret: true }] }]);
    const secret = await chat(card!.chat);
    expect(secret).toMatchObject({ state: 'computer' });
    expect(JSON.stringify(secret)).not.toContain('token');
    expect(await ask('answer', { chat: card!.chat, requestId: 'a1', question: 'q1', content: { token: 'x' } })).toEqual({ outcome: 'stale' });
  });

  const permission = { kind: 'permission', status: 'waiting', requestId: 'p1', operation: 'command', detailKind: 'command' as const, detail: 'npm test', allowOnce: true, scope: 'once' as const, unknown: false, full: '' as string | null | undefined };

  it('lets a phone approve exactly what it showed, while it may', async () => {
    const { may, now, ask, list, chat, engine } = fake(chatWith([permission]));
    const { chat: handle, state } = (await list()).chats[0]!;
    expect(state).toBe('computer');
    expect(await chat(handle)).toMatchObject({ held: 'off', state: 'computer' });
    expect(JSON.stringify(await chat(handle))).not.toContain('npm test');

    may.approve = true;
    expect((await list()).chats[0]).toMatchObject({ state: 'asks', preview: 'Claude asks to run a command' });
    const seen = (await chat(handle))!.permission!;
    expect(seen).toEqual({ id: expect.any(String), heading: 'Claude asks to run a command', command: 'npm test', allow: 'once' });
    const yes = { chat: handle, requestId: 'y1', permission: seen.id, allow: true };
    may.approve = false;
    expect(await ask('permit', yes)).toEqual({ outcome: 'unavailable' });
    may.approve = true;
    // The same request, but not the same command, scope or agent any more.
    for (const other of [{ detail: 'npm test && rm -rf .' }, { scope: 'turn' as const }, { detail: 'npm test\u202e' }, { full: 'cwd: /' }]) {
      now.chat = chatWith([{ ...permission, ...other }]);
      expect(await ask('permit', yes)).toEqual({ outcome: 'stale' });
    }
    now.chat = chatWith([permission]);
    expect(engine.answerPermission).not.toHaveBeenCalled();
    expect(await ask('permit', yes)).toEqual({ outcome: 'accepted' });
    expect(await ask('permit', yes)).toEqual({ outcome: 'accepted' });
    expect(engine.answerPermission.mock.calls).toEqual([['/shop', 'c1', 'p1', 'allow']]);
  });

  it('never lets a phone allow what it cannot show whole or what is not clear', async () => {
    const { may, now, ask, list, chat, engine } = fake(chatWith([{ ...permission, detail: `echo ${'a'.repeat(5_000)}; rm -rf .` }]));
    may.approve = true;
    const handle = (await list()).chats[0]!.chat;
    expect(await chat(handle)).toMatchObject({ state: 'computer', held: 'long' });
    expect(JSON.stringify(await chat(handle))).not.toContain('echo');
    for (const unclear of [{ unknown: true }, { allowOnce: false }, { full: undefined }]) {
      now.chat = chatWith([{ ...permission, ...unclear }]);
      const { id, allow } = (await chat(handle))!.permission!;
      expect(allow).toBeUndefined();
      expect(await ask('permit', { chat: handle, requestId: 'y1', permission: id, allow: true })).toEqual({ outcome: 'invalid' });
      expect(await ask('permit', { chat: handle, requestId: `n${Object.keys(unclear)[0]}`, permission: id, allow: false })).toEqual({ outcome: 'accepted' });
    }
    expect(engine.answerPermission.mock.calls.every((call) => call.at(-1) === 'deny')).toBe(true);
    // Hidden marks that turn text around are written out.
    const command = async (detail: string) => {
      now.chat = chatWith([{ ...permission, detail }]);
      return (await chat(handle))!.permission!.command;
    };
    expect(await command('rm \u202etxt.eton')).toBe('rm ⟦U+202E⟧txt.eton');
    expect(await command('a\u034fb\ufe0fc\u00a0d\u3164e\u2028f\rg')).toBe('a⟦U+034F⟧b⟦U+FE0F⟧c⟦U+00A0⟧d⟦U+3164⟧e⟦U+2028⟧f⟦U+000D⟧g');
    // Text that looks like such a mark is not taken for one, and other text stays as it is.
    expect(await command('rm ⟦U+202E⟧txt.eton')).toBe('rm ⟦U+27E6⟧U+202E⟧txt.eton');
    expect(await command('grep "\\u{202e}" C:\\temp\n\techo é 日本 😀')).toBe('grep "\\u{202e}" C:\\temp\n\techo é 日本 😀');
  });

  it('shows a phone what the short description leaves out, or keeps it on the computer', async () => {
    const { may, now, list, chat } = fake(chatWith([{ ...permission, full: 'cwd: /private' }]));
    may.approve = true;
    const handle = (await list()).chats[0]!.chat;
    expect((await chat(handle))!.permission).toMatchObject({ command: 'npm test', detail: 'cwd: /private', allow: 'once' });
    now.chat = chatWith([{ ...permission, detailKind: 'text', detail: 'demo: preview', operation: 'tool', full: 'demo: preview\ntext: hi' } as unknown as typeof permission]);
    expect((await chat(handle))!.permission).toMatchObject({ detail: 'demo: preview\ntext: hi' });
    now.chat = chatWith([{ ...permission, full: null }]);
    expect(await chat(handle)).toMatchObject({ state: 'computer', held: 'long' });
  });

  const levels = ['plan', 'default', 'acceptEdits', 'auto', 'bypassPermissions'].map((value) => ({ value, label: value.toUpperCase() }));
  const withLevel = (current: string, more: object = {}): OpenChat => {
    const chat = chatWith([], 'ready');
    return { ...chat, room: { ...chat.room!, participants: [{ ...chat.room!.participants[0]!, agent: 'claude', mode: { current, options: levels }, ...more }] } };
  };

  it('lets a phone give an agent more freedom only while it may approve', async () => {
    const { may, now, ask, list, chat, engine } = fake(withLevel('default'));
    const card = (await list()).chats[0]!;
    expect(card.kinds).toEqual(['claude']);
    const needs = async () => (await chat(card.chat))!.people![0]!.settings[0]!.choices.filter((choice) => choice.needs).map(({ value }) => value);
    const set = (requestId: string, from: string, to: string, more: object = {}) => ask('set', { chat: card.chat, requestId, agent: 'p1', kind: 'mode', from, to, ...more });

    expect(await needs()).toEqual(['acceptEdits', 'auto', 'bypassPermissions']);
    expect((await chat(card.chat))!.people![0]!.settings[0]!.choices.at(-1)).toMatchObject({ full: true, about: 'Runs commands and changes files without asking.' });
    expect(await chat(card.chat)).not.toHaveProperty('mayApprove');
    for (const to of await needs()) expect(await set(`no-${to}`, 'default', to)).toEqual({ outcome: 'unavailable' });
    expect(engine.set).not.toHaveBeenCalled();
    expect(await set('less', 'default', 'plan')).toEqual({ outcome: 'accepted' });

    may.approve = true;
    expect(await chat(card.chat)).toMatchObject({ mayApprove: true });
    expect(await set('more', 'default', 'auto')).toEqual({ outcome: 'accepted' });
    expect(await set('more', 'default', 'auto')).toEqual({ outcome: 'accepted' });
    expect(engine.set.mock.calls).toEqual([['/shop', 'c1', 'p1', 'mode', 'plan'], ['/shop', 'c1', 'p1', 'mode', 'auto']]);
    may.approve = false;

    // Levels that let it change files alike can still ask for different things.
    now.chat = withLevel('auto');
    expect(await needs()).toEqual(['acceptEdits', 'bypassPermissions']);
    now.chat = withLevel('bypassPermissions');
    expect(await needs()).toEqual([]);
    // Waiting for its next answer is not yet having it, in either direction.
    now.chat = withLevel('default', { status: 'working', nextMode: 'bypassPermissions' });
    expect(await needs()).toEqual(['acceptEdits', 'auto']);
    now.chat = withLevel('bypassPermissions', { status: 'working', nextMode: 'plan' });
    expect(await needs()).toEqual(['acceptEdits', 'auto', 'bypassPermissions']);
  });

  it('changes only what the phone saw, for an agent and a choice that are there', async () => {
    const { may, now, ask, list, chat, engine } = fake(withLevel('default'));
    may.approve = true;
    const handle = (await list()).chats[0]!.chat;
    const set = (more: object) => ask('set', { chat: handle, requestId: 'x', agent: 'p1', kind: 'mode', from: 'default', to: 'plan', ...more });
    expect(await set({ from: 'auto' })).toEqual({ outcome: 'stale' });
    expect(await set({ agent: 'p2' })).toEqual({ outcome: 'unavailable' });
    expect(await set({ kind: 'model' })).toEqual({ outcome: 'unavailable' });
    expect(await set({ kind: 'name' })).toEqual({ outcome: 'invalid' });
    expect(await set({ to: 'made-up' })).toEqual({ outcome: 'invalid' });
    now.chat = withLevel('default', { nextMode: 'plan', status: 'working' });
    expect(await set({ to: 'auto' })).toEqual({ outcome: 'stale' });
    now.chat = withLevel('default', { status: 'changing-model' });
    expect((await chat(handle))!.people![0]!.settings[0]!.canChange).toBe(false);
    expect(await set({})).toEqual({ outcome: 'unavailable' });
    now.chat = withLevel('default');
    may.use = [];
    expect(await set({})).toEqual({ outcome: 'unavailable' });
    expect(engine.set).not.toHaveBeenCalled();
  });

  it('shows only the latest part of a long chat, small enough for one answer', async () => {
    const { list, chat } = fake(chatWith(Array.from({ length: 60 }, () => ({ kind: 'agent', text: '😀'.repeat(9_000) })), 'ready'));
    const seen = (await chat((await list()).chats[0]!.chat))!;
    expect(seen.earlier).toBe(true);
    expect(seen.messages.at(-1)).toMatchObject({ id: 'e59', cut: true });
    expect(seen.messages.reduce((sum, { text }) => sum + text.length, 0)).toBeLessThanOrEqual(120_000);
    expect(seen.messages.every(({ text }) => text.isWellFormed())).toBe(true);
  });

  it('is over at once for a workspace taken away, another chat, and agents that left', async () => {
    const { may, now, ask, list, chat, engine } = fake(chatWith([{ kind: 'agent', text: 'Done.' }], 'ready'));
    const { chat: handle } = (await list()).chats[0]!;
    const say = { chat: handle, requestId: 'r1', after: 'e0', text: 'Go on' };
    const open = now.chat!;
    const closed = async () => {
      expect(await chat(handle)).toBeNull();
      expect(await ask('say', say)).toEqual({ outcome: 'unavailable' });
      expect(await ask('stop', { chat: handle, requestId: 's1' })).toEqual({ outcome: 'unavailable' });
    };
    may.use = [];
    await closed();
    may.use = ['shop'];
    now.chat = { ...open, id: 'c2' };
    await closed();
    now.chat = chatWith([{ kind: 'agent', text: 'Done.' }], 'ended');
    await closed();
    now.chat = open;
    expect(await ask('say', { ...say, chat: 'made-up' })).toEqual({ outcome: 'unavailable' });
    expect(await ask('say', { ...say, extra: 1 })).toEqual({ outcome: 'invalid' });
    expect(engine.send).not.toHaveBeenCalled();
    expect(await ask('say', say)).toEqual({ outcome: 'accepted' });
    expect(engine.send).toHaveBeenCalledWith('/shop', 'c1', 'Go on', { targetParticipantIds: ['p1'] });
  });

  it('hides notices and sign-in links, and isolates chat handles between phones', async () => {
    const engine = {
      get: (cwd: string) => cwd === '/shop' ? chatWith([
        { kind: 'notice', text: 'internal-notice-secret' },
        { kind: 'sign-in', status: 'waiting', requestId: 's1', message: 'https://login.example.com?code=secret-token' },
        { kind: 'agent', text: 'Safe reply.' },
      ], 'ready') : null,
      send: vi.fn(), enqueue: vi.fn(), answerQuestion: vi.fn(), answerPermission: vi.fn(), stopTurn: vi.fn(async () => undefined), resumeQueue: vi.fn(), set: vi.fn(async () => undefined),
    };
    const side = new PhoneChats({
      chats: engine, start: noStart, mayApprove: () => true, permissionHeading: () => '', lastQuestion, workspacesOf: () => ['shop'],
      everyWorkspace: async () => [{ id: 'shop', name: 'Shop', cwd: '/shop' }], workspace: async () => null,
    });
    const list1 = await side.handle({ id: 'phone-1' }, { id: 1, ask: 'chats' } as never) as PhoneChatList;
    const handle1 = list1.chats[0]!.chat;
    const seen1 = await side.handle({ id: 'phone-1' }, { id: 2, ask: 'chat', with: { chat: handle1 } } as never) as PhoneChat;
    expect(seen1.state).toBe('computer');
    expect(seen1.messages.map((m) => m.text)).toEqual(['Safe reply.']);
    expect(JSON.stringify(seen1)).not.toContain('internal-notice-secret');
    expect(JSON.stringify(seen1)).not.toContain('secret-token');
    expect(JSON.stringify(seen1)).not.toContain('login.example.com');

    // A second phone cannot read or act on phone-1's handle.
    expect(await side.handle({ id: 'phone-2' }, { id: 3, ask: 'chat', with: { chat: handle1 } } as never)).toBeNull();
    expect(await side.handle({ id: 'phone-2' }, { id: 4, ask: 'say', with: { chat: handle1, requestId: 'r1', after: null, text: 'Hi' } } as never))
      .toEqual({ outcome: 'unavailable' });
    expect(engine.send).not.toHaveBeenCalled();
  });

  it('stops truncating instead of pushing empty messages when 1 character remains', async () => {
    // Newest 16 messages total 15 * 7999 + 14 = 119_999 chars, leaving left === 1 for the oldest message.
    const entries: OpenChat['entries'][number][] = [
      { kind: 'agent', text: 'older message that exceeds one character' },
      { kind: 'agent', text: 'b'.repeat(14) },
      ...Array.from({ length: 15 }, () => ({ kind: 'agent', text: 'a'.repeat(7_999) })),
    ];
    const { list, chat } = fake(chatWith(entries, 'ready'));
    const seen = (await chat((await list()).chats[0]!.chat))!;
    expect(seen.earlier).toBe(true);
    expect(seen.messages).toHaveLength(16);
    expect(seen.messages.every((m) => m.text.length > 0)).toBe(true);
    expect(seen.messages.reduce((sum, { text }) => sum + text.length, 0)).toBe(119_999);
  });

  it('rejects reusing a requestId between stop and resume', async () => {
    const { ask, list, engine } = fake(chatWith([{ kind: 'agent', text: 'Working...' }], 'working', {
      queue: [{ id: 'q1', text: 'Next' }], queuePaused: true,
    }));
    const handle = (await list()).chats[0]!.chat;
    expect(await ask('stop', { chat: handle, requestId: 'same-id' })).toEqual({ outcome: 'accepted' });
    expect(await ask('resume', { chat: handle, requestId: 'same-id' })).toEqual({ outcome: 'invalid' });
    expect(engine.resumeQueue).not.toHaveBeenCalled();
    expect(await ask('resume', { chat: handle, requestId: 'resume-id' })).toEqual({ outcome: 'accepted' });
    expect(engine.resumeQueue).toHaveBeenCalledTimes(1);
  });
});
