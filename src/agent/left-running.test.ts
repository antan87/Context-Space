import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AcpCliAdapter } from './AcpCliAdapter.js';
import type { ConversationActivity, ConversationEntry, RoomEntryMeta } from './conversation-types.js';
import { Conversations } from './conversations.js';
import { MAX_STEP_OUTPUT } from './step-output.js';
import type { ConversationPermission } from './conversation-types.js';

const fake = fileURLToPath(new URL('./fixtures/fake-acp-agent.mjs', import.meta.url));

describe('commands an agent leaves running', () => {
  let cwd: string;
  let records: string;
  let conversations: Conversations;
  let adapters: AcpCliAdapter[];
  const adapterFor = (agent: string) => new AcpCliAdapter({
    executable: process.execPath,
    args: [fake, '--own-session', '--profile', join(dirname(fake), 'acp-profiles', `${agent}.json`)],
    label: agent, harness: agent, contextSpaceMcp: false,
  });
  const open = () => new Conversations((agent) => {
    const adapter = adapterFor(agent);
    adapters.push(adapter);
    return adapter;
  }, undefined, () => records);
  const command = (id: string, room?: string) => conversations.get(cwd, room)!.entries
    .find((entry): entry is ConversationActivity => entry.kind === 'activity' && entry.id === id)!;
  const ready = (room?: string) => vi.waitFor(() => expect(conversations.get(cwd, room)?.status).toBe('ready'), { timeout: 10_000 });
  const say = async (room: string, text: string, answer: string) => {
    conversations.send(cwd, room, text);
    await vi.waitFor(() => expect(conversations.get(cwd, room)?.entries.some((entry) => entry.kind === 'agent' && entry.text.includes(answer))).toBe(true), { timeout: 10_000 });
    await ready(room);
  };
  const startAndLeave = async () => {
    const room = conversations.start(cwd, 'claude', null);
    await ready();
    await say(room, 'Leave commands running', 'Both are started.');
    return room;
  };

  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), 'ctxspace-left-'));
    records = await mkdtemp(join(tmpdir(), 'ctxspace-left-records-'));
    adapters = [];
    conversations = open();
  });
  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    await conversations.dispose();
    for (const dir of [cwd, records]) await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('run on when the turn is over, and end with their own result, also in a saved chat', async () => {
    const room = await startAndLeave();
    expect(command('serve')).toMatchObject({ status: 'in_progress', background: true, startedAt: expect.any(Number) });
    // Claude's words about the background are no output of the command.
    expect(command('serve').output).toBeUndefined();
    expect(command('watch')).toMatchObject({ status: 'in_progress', background: true, output: 1 });
    expect(command('watch').endedAt).toBeUndefined();

    await say(room, 'End the commands', 'Both ended.');
    expect(command('serve')).toMatchObject({ status: 'failed', output: 1, endedAt: expect.any(Number) });
    expect(command('watch')).toMatchObject({ status: 'completed', output: 2, endedAt: expect.any(Number) });
    await conversations.dispose();
    conversations = open();
    expect(command('serve').status).toBe('failed');
    expect(command('watch').status).toBe('completed');
  });

  const texts = (room: string) => conversations.get(cwd, room)!.entries.flatMap((entry) => entry.kind === 'agent' ? [entry.text] : []);
  const begin = async (text: string) => {
    const room = conversations.start(cwd, 'claude', null);
    await ready();
    conversations.send(cwd, room, text);
    await vi.waitFor(() => expect(texts(room)).toContain('The build is done.'), { timeout: 10_000 });
    return room;
  };

  it('let the agent go on by itself when they end, in a turn of its own that is saved', async () => {
    const room = await begin('Build and go on');
    expect(conversations.get(cwd, room)!.status).toBe('working');
    // Written meanwhile, it waits for the end like in any other turn.
    conversations.enqueue(cwd, room, 'queued-1', 'Look around');
    const asked = () => conversations.get(cwd, room)!.entries.find((entry): entry is ConversationPermission => entry.kind === 'permission');
    await vi.waitFor(() => expect(asked()?.status).toBe('waiting'), { timeout: 10_000 });
    expect(texts(room)).not.toContain('It looks right.');
    conversations.answerPermission(cwd, room, asked()!.requestId, 'allow');
    await vi.waitFor(() => expect(texts(room).at(-1)).toContain('One test fails.'), { timeout: 10_000 });
    await ready(room);
    expect(texts(room).slice(0, 3)).toEqual(['The build is started.', 'The build is done.', 'It looks right.']);
    const { entries, room: { entryMeta } } = conversations.get(cwd, room)! as { entries: ConversationEntry[]; room: { entryMeta: RoomEntryMeta[] } };
    expect(entries.filter((_, index) => entryMeta[index]!.ownTurn)).toEqual([expect.objectContaining({ text: 'The build is done.' })]);
    expect(command('own-look').status).toBe('completed');
    await conversations.dispose();
    conversations = open();
    expect(texts(room)).toContain('It looks right.');
  });

  it('let the person stop what the agent does by itself', async () => {
    const room = await begin('Build and hang');
    const { status, turnId } = conversations.get(cwd, room)!;
    expect(status).toBe('working');
    await conversations.stopTurn(cwd, room, turnId!);
    expect(conversations.get(cwd, room)!.status).toBe('ready');
    await say(room, 'Look around', 'One test fails.');
  });

  describe('while a setting changes', () => {
    const changing = async (change: 'setMode' | 'setConfigOption', started?: string) => {
      const room = started ?? conversations.start(cwd, 'claude', null);
      await ready();
      const adapter = adapters[0]!;
      const confirmed = Promise.withResolvers<void>();
      const original = adapter[change].bind(adapter) as (...args: unknown[]) => Promise<void>;
      vi.spyOn(adapter, change).mockImplementationOnce(async (...args: unknown[]) => { await confirmed.promise; await original(...args); });
      const chat = conversations.get(cwd, room)!;
      const other = (choices: { current: string; options: { value: string }[] }) => choices.options.find(({ value }) => value !== choices.current)!.value;
      const wanted = other(change === 'setMode' ? chat.mode! : chat.model!);
      const changed = change === 'setMode' ? conversations.changeMode(cwd, room, wanted) : conversations.changeModel(cwd, room, wanted);
      expect(conversations.get(cwd, room)!.status).toBe('changing-model');
      adapter.emit('own_turn_started');
      adapter.emit('message', 'The build ');
      expect(conversations.get(cwd, room)!.status).toBe('working');
      const current = () => conversations.get(cwd, room)![change === 'setMode' ? 'mode' : 'model']!.current;
      return { room, adapter, wanted, changed, current, confirm: () => { confirmed.resolve(); return changed; }, fail: () => confirmed.reject(new Error('refused')) };
    };

    it.each(['setMode', 'setConfigOption'] as const)('%s: what the agent says by itself stays, also after the change', async (change) => {
      const { room, adapter, wanted, current, confirm } = await changing(change);
      await confirm();
      expect(conversations.get(cwd, room)!.status).toBe('working');
      expect(current()).toBe(wanted);
      adapter.emit('message', 'is done.');
      adapter.emit('own_turn_ended');
      expect(texts(room)).toEqual(['The build is done.']);
      expect(conversations.get(cwd, room)!.status).toBe('ready');
    });

    it.each(['setMode', 'setConfigOption'] as const)('%s: a queued message waits for the change when the turn ends first', async (change) => {
      const { room, adapter, wanted, current, confirm } = await changing(change);
      conversations.enqueue(cwd, room, 'queued-1', 'Look around');
      adapter.emit('own_turn_ended');
      expect(conversations.get(cwd, room)!.status).toBe('changing-model');
      expect(conversations.get(cwd, room)!.queue).toHaveLength(1);
      await confirm();
      await vi.waitFor(() => expect(texts(room).at(-1)).toContain('One test fails.'), { timeout: 10_000 });
      await ready(room);
      expect(current()).toBe(wanted);
    });

    it('the mode before is set again when the person chose it while another was being set', async () => {
      const room = conversations.start(cwd, 'claude', null);
      await ready();
      const before = conversations.get(cwd, room)!.mode!.current;
      const { adapter, wanted, confirm } = await changing('setMode', room);
      await conversations.changeMode(cwd, room, before);
      adapter.emit('own_turn_ended');
      await confirm();
      expect(wanted).not.toBe(before);
      await vi.waitFor(() => expect(conversations.get(cwd, room)).toMatchObject({ status: 'ready', mode: { current: before } }), { timeout: 10_000 });
      expect(vi.mocked(adapter.setMode).mock.calls.map(([value]) => value)).toEqual([wanted, before]);
    });

    it.each([true, false])('what the agent says about its model while a mode is set holds, confirmed: %s', async (works) => {
      const { room, adapter, changed, confirm, fail } = await changing('setMode');
      const model = conversations.get(cwd, room)!.model!;
      const other = model.options.find(({ value }) => value !== model.current)!.value;
      adapter.emit('config', [{ id: 'model', category: 'model', name: 'Model', type: 'select', currentValue: other, options: model.options.map(({ value, label }) => ({ value, name: label })) }]);
      if (works) await confirm();
      else {
        fail();
        await expect(changed).rejects.toThrow();
      }
      expect(conversations.get(cwd, room)!.model!.current).toBe(other);
    });

    it('a late answer about the model is not replaced by an older report when the mode is set', async () => {
      const { room, adapter, confirm } = await changing('setMode');
      const model = conversations.get(cwd, room)!.model!;
      const other = model.options.find(({ value }) => value !== model.current)!.value;
      const report = (currentValue: string) => [{ id: 'model', category: 'model', name: 'Model', type: 'select', currentValue, options: model.options.map(({ value, label }) => ({ value, name: label })) }];
      adapter.emit('config', report(model.current));
      adapter.emit('config', report(other), other);
      await confirm();
      expect(conversations.get(cwd, room)!.model!.current).toBe(other);
    });

    it('an agent that is connected again does not wait for a change of the session before', async () => {
      const { room, adapter, changed, fail } = await changing('setConfigOption');
      changed.catch(() => undefined);
      adapter.emit('connection_error');
      expect(conversations.get(cwd, room)!.status).toBe('ended');
      const { id } = conversations.get(cwd, room)!.room!.participants[0]!;
      conversations.joinParticipant(cwd, room, { agent: 'claude', reconnectParticipantId: id });
      await ready(room);
      const next = adapters.at(-1)!;
      expect(next).not.toBe(adapter);
      next.emit('own_turn_started');
      next.emit('message', 'The build is done.');
      next.emit('own_turn_ended');
      expect(conversations.get(cwd, room)!.status).toBe('ready');
      fail();
      await expect(changed).rejects.toThrow();
      expect(conversations.get(cwd, room)!.status).toBe('ready');
      // Only the chat was told that the connection broke: the process still runs, and Windows keeps its folder until it ends.
      await adapter.stop();
    });

    it('a mode chosen during the turn is set after both are over', async () => {
      const { room, adapter, confirm } = await changing('setConfigOption');
      const mode = conversations.get(cwd, room)!.mode!;
      const wanted = mode.options.find(({ value }) => value !== mode.current)!.value;
      await conversations.changeMode(cwd, room, wanted);
      adapter.emit('own_turn_ended');
      expect(conversations.get(cwd, room)!.mode!.current).toBe(mode.current);
      await confirm();
      await vi.waitFor(() => expect(conversations.get(cwd, room)).toMatchObject({ status: 'ready', mode: { current: wanted } }), { timeout: 10_000 });
    });
  });

  it('let their agent be closed a minute after they ended, also when nothing else happens', async () => {
    const rooms: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      const room = conversations.start(cwd, 'claude', conversations.get(cwd)?.id ?? null);
      await ready(room);
      await say(room, 'Leave commands running', 'Both are started.');
      rooms.push(room);
    }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    for (const adapter of adapters) for (const id of ['serve', 'watch']) adapter.emit('background_ended', { id, status: 'completed' });
    const ended = () => rooms.filter((room) => conversations.get(cwd, room)?.status === 'ended').length;
    await vi.advanceTimersByTimeAsync(59_000);
    expect(ended()).toBe(0);
    await vi.advanceTimersByTimeAsync(3_000);
    vi.useRealTimers();
    // Of the three in the background, two stay open.
    await vi.waitFor(() => expect(ended()).toBe(1), { timeout: 10_000 });
  }, 30_000);

  it('say how their tests came out and how long the same ones took before, also when the output comes last', async () => {
    const room = conversations.start(cwd, 'claude', null);
    await ready();
    const adapter = adapters[0]!;
    const now = vi.spyOn(Date, 'now');
    const at = (seconds: number) => now.mockReturnValue(1_800_000_000_000 + seconds * 1000);
    const run = { title: 'npx vitest run a 2>&1 | tail -5', paths: [], kind: 'execute' as const };
    const results = 'Tests  1 failed | 11 passed (12)';
    at(0);
    adapter.emit('own_turn_started');
    adapter.emit('activity', { ...run, id: 'first', status: 'in_progress' });
    expect(command('first').lastSeconds).toBeUndefined();
    at(75);
    // Handed on to another program, a failed run ends well.
    adapter.emit('activity', { ...run, id: 'first', status: 'completed' });
    adapter.emit('step_output', { id: 'first', text: results, replaces: true });
    expect(command('first')).toMatchObject({ status: 'completed', tests: { passed: 11, failed: 1 } });

    adapter.emit('activity', { ...run, id: 'second', title: 'npx vitest run a', status: 'in_progress', background: true });
    expect(command('second').lastSeconds).toBe(75);
    at(85);
    adapter.emit('own_turn_ended');
    adapter.emit('step_output', { id: 'second', text: 'Tests  12 passed (12)', replaces: true });
    expect(command('second').tests).toBeUndefined();
    adapter.emit('background_ended', { id: 'second', status: 'completed' });
    expect(command('second')).toMatchObject({ tests: { passed: 12, failed: 0 } });
    expect(command('second').lastSeconds).toBeUndefined();

    adapter.emit('own_turn_started');
    // One that broke before any test ran is not how long they take.
    adapter.emit('activity', { ...run, id: 'broken', status: 'in_progress' });
    at(87);
    adapter.emit('activity', { ...run, id: 'broken', status: 'failed' });
    adapter.emit('activity', { ...run, id: 'third', status: 'in_progress' });
    expect(command('third').lastSeconds).toBe(10);
    adapter.emit('activity', { ...run, id: 'other', title: 'npm run build', status: 'in_progress' });
    expect(command('other').lastSeconds).toBeUndefined();
    // What it seemed to be at first is not what it is.
    adapter.emit('activity', { ...run, id: 'other', title: 'npx vitest run a', status: 'in_progress' });
    expect(command('other').lastSeconds).toBe(10);
    adapter.emit('activity', { ...run, id: 'other', title: 'npm run build', status: 'in_progress' });
    expect(command('other').lastSeconds).toBeUndefined();
    // Codex tells the folder beside the command, and the same words in another one run other tests.
    adapter.emit('activity', { ...run, id: 'there', title: 'npx vitest run a', folder: '/other', status: 'in_progress' });
    expect(command('there').lastSeconds).toBeUndefined();
    adapter.emit('activity', { ...run, id: 'here', title: 'npx vitest run a', folder: cwd, status: 'in_progress' });
    expect(command('here').lastSeconds).toBe(10);
    // Only the end of a long output is kept, so failures before it would go untold.
    adapter.emit('activity', { ...run, id: 'long', title: 'npm test', status: 'in_progress' });
    adapter.emit('activity', { ...run, id: 'long', title: 'npm test', status: 'completed' });
    adapter.emit('step_output', { id: 'long', text: results, replaces: true });
    expect(command('long').tests).toEqual({ passed: 11, failed: 1 });
    adapter.emit('step_output', { id: 'long', text: `\n${'line\n'.repeat(MAX_STEP_OUTPUT / 5)}Tests  3 passed (3)\n`, replaces: false });
    expect(command('long').output).toBe(2);
    expect(command('long').tests).toBeUndefined();
    adapter.emit('own_turn_ended');
    now.mockRestore();
    expect(command('third')).toMatchObject({ status: 'stopped' });
    expect(command('third').lastSeconds).toBeUndefined();
    await conversations.dispose();
    conversations = open();
    expect(command('first', room).tests).toEqual({ passed: 11, failed: 1 });
  });

  it('say the same of the tests a helper runs', async () => {
    conversations.start(cwd, 'claude', null);
    await ready();
    const adapter = adapters[0]!;
    const step = { kind: 'activity', id: 'run', title: 'npx vitest run a | tail -5', paths: [], tool: 'execute', createdAt: 1, startedAt: 1_000 };
    const report = (steps: object[], output?: object) => adapter.emit('subagent_update', {
      sessionId: 'helper', parentSessionId: 'root', title: 'Helper', status: 'running', updatedAt: 1, replayed: false, trace: steps,
    }, output);
    const shown = () => conversations.get(cwd)!.subagents![0]!.trace as ConversationActivity[];
    const first = { ...step, outputId: 'out-1', status: 'completed', endedAt: 61_000, output: 1 };
    report([{ ...step, outputId: 'out-1', status: 'in_progress' }]);
    report([first], { id: 'out-1', text: 'Tests  1 failed | 4 passed (5)', replaces: true });
    // Output is told a little later, as it can come many times a second.
    await vi.waitFor(() => expect(shown()[0]!.tests).toEqual({ passed: 4, failed: 1 }));
    const second = { ...step, outputId: 'out-2', status: 'in_progress', startedAt: 70_000 };
    report([first, second]);
    // The helper says something in between, and what is known of its steps stays.
    report([first, second, { kind: 'agent', text: 'Looking.', createdAt: 2 }]);
    expect(shown()[0]!.tests).toEqual({ passed: 4, failed: 1 });
    expect(shown()[1]!.lastSeconds).toBe(60);
    // Some steps say only later that they are a command.
    const late = { ...second, outputId: 'out-3', id: 'late' };
    report([first, second, { ...late, tool: 'other' }]);
    report([first, second, late]);
    expect(shown()[2]!.lastSeconds).toBe(60);
    report([first, { ...second, status: 'completed', endedAt: 75_000, output: 1 }], { id: 'out-2', text: 'Tests  5 passed (5)', replaces: true });
    await vi.waitFor(() => expect(shown()[1]).toMatchObject({ tests: { passed: 5, failed: 0 } }));
    expect(shown()[1]!.lastSeconds).toBeUndefined();
  });

  it('are stopped with their agent', async () => {
    await startAndLeave();
    await conversations.dispose();
    conversations = open();
    expect([command('serve').status, command('watch').status]).toEqual(['stopped', 'stopped']);
  });

  it('keep their agent open when other conversations are shown', async () => {
    const room = await startAndLeave();
    for (let i = 0; i < 4; i += 1) {
      const next = conversations.start(cwd, 'claude', conversations.get(cwd)!.id);
      await ready(next);
      await say(next, 'Look around', 'One test fails.');
    }
    // The first of the others is closed, so the rule was applied.
    await vi.waitFor(() => expect(conversations.list(cwd).filter(({ id }) => conversations.get(cwd, id)?.status === 'ended')).toHaveLength(1), { timeout: 5_000 });
    expect(conversations.get(cwd, room)?.status).toBe('ready');
    expect(command('serve', room).status).toBe('in_progress');
  }, 30_000);
});
