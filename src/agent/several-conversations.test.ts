import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chmodSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AcpCliAdapter } from './AcpCliAdapter.js';
import { Conversations } from './conversations.js';

interface Agent { adapter: AcpCliAdapter; finish: () => void; fail: (error: Error) => void; stopped: () => boolean }

let cwd: string;
let records: string;
let agents: Agent[];
let conversations: Conversations;

const open = (alwaysContinue?: () => Promise<boolean>) => new Conversations(() => {
  const adapter = new AcpCliAdapter({ executable: '', args: [], label: 'Fake', contextSpaceMcp: false });
  let finish = () => {};
  let fail = (_error: Error) => {};
  let stopped = false;
  vi.spyOn(adapter, 'start').mockResolvedValue(undefined);
  vi.spyOn(adapter, 'send').mockImplementation(() => new Promise<void>((resolve, reject) => { finish = resolve; fail = reject; }));
  vi.spyOn(adapter, 'cancelTurn').mockImplementation(async () => finish());
  vi.spyOn(adapter, 'stop').mockImplementation(async () => { stopped = true; finish(); });
  agents.push({ adapter, finish: () => finish(), fail: (error) => fail(error), stopped: () => stopped });
  return adapter;
}, 1_000, () => records, undefined, alwaysContinue);

/** Where the shown chat is saved, and where another one is. */
function saved() {
  const rooms = join(records, 'rooms');
  const place = readdirSync(rooms).map((name) => name.replace('.json', ''))[0]!;
  return { shown: join(rooms, `${place}.json`), of: (id: string) => join(rooms, place, `${id}.json`) };
}
async function restart(): Promise<void> {
  await conversations.dispose();
  conversations = open();
}
/** Goes on with a saved conversation, as its Continue button does. */
async function goOnWith(id: string): Promise<void> {
  const [participant] = conversations.get(cwd, id)!.room!.participants;
  conversations.joinParticipant(cwd, id, { agent: 'claude', reconnectParticipantId: participant!.id });
  await vi.waitFor(() => expect(status(id)).toBe('ready'));
}

const shown = () => conversations.get(cwd)?.id;
const status = (id: string) => conversations.get(cwd, id)?.status;
const titles = () => conversations.list(cwd).map(({ title }) => title);

/** Starts a conversation beside the one shown, and leaves its agent at work on the first message. */
async function talk(text: string): Promise<string> {
  const id = conversations.start(cwd, 'claude', shown() ?? null);
  await vi.waitFor(() => expect(status(id)).toBe('ready'));
  conversations.send(cwd, id, text);
  return id;
}

async function finished(id: string, agent: Agent): Promise<void> {
  agent.finish();
  await vi.waitFor(() => expect(status(id)).toBe('ready'));
}

beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), 'several-cwd-'));
  records = await mkdtemp(join(tmpdir(), 'several-records-'));
  agents = [];
  conversations = open();
});

afterEach(async () => {
  await conversations.dispose();
  await rm(cwd, { force: true, recursive: true });
  await rm(records, { force: true, recursive: true });
});

describe('several conversations in one workspace', () => {
  it('goes on with the first while a second is shown, and shows the first again as it is now', async () => {
    const first = await talk('Keep the draft');
    const second = await talk('Check on Linux');
    expect(shown()).toBe(second);
    expect(status(first)).toBe('working');
    expect(conversations.summary(cwd)).toMatchObject({ id: second, otherRunning: true });
    expect(conversations.list(cwd).map(({ id, shown: here }) => [id, here]).sort()).toEqual([[first, false], [second, true]].sort());

    agents[0]!.adapter.emit('text', 'Kept.');
    await finished(first, agents[0]!);
    expect(shown()).toBe(second);
    conversations.show(cwd, first);
    expect(conversations.get(cwd)).toMatchObject({ id: first, status: 'ready' });
    expect(agents.some((agent) => agent.stopped())).toBe(false);
  });

  it('puts a new conversation in the place of one that nobody used', async () => {
    const unused = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(status(unused)).toBe('ready'));
    await talk('Keep the draft');
    expect(titles()).toEqual(['Keep the draft']);
    expect(conversations.get(cwd, unused)).toBeNull();
    expect(agents[0]!.stopped()).toBe(true);
  });

  it('tells each reader about its own conversation, and who follows the shown one also when another is shown', async () => {
    const first = await talk('Keep the draft');
    const second = await talk('Check on Linux');
    const [follower, ofFirst] = [vi.fn(), vi.fn()];
    conversations.subscribe(cwd, follower);
    conversations.subscribe(cwd, ofFirst, first);
    await finished(second, agents[1]!);
    expect(follower).toHaveBeenCalled();
    expect(ofFirst).not.toHaveBeenCalled();
    follower.mockClear();
    await finished(first, agents[0]!);
    expect(ofFirst).toHaveBeenCalled();
    expect(follower).not.toHaveBeenCalled();
    conversations.show(cwd, first);
    expect(follower).toHaveBeenCalled();
  });

  it('collects what every conversation waits for, and answers one that is not shown', async () => {
    const first = await talk('Keep the draft');
    const second = await talk('Check on Linux');
    const ask = (requestId: string) => ({
      requestId, card: { operation: 'command', detailKind: 'command', detail: 'npm test', unknown: false, allowOnce: true, scope: 'once' },
    });
    vi.spyOn(agents[0]!.adapter, 'respondToApproval').mockReturnValue({ status: 'allowed' });
    agents[0]!.adapter.emit('approval_request', ask('one'));
    agents[1]!.adapter.emit('approval_request', ask('two'));
    expect(conversations.waitingRooms().get(cwd)?.map(({ conversationId }) => conversationId).sort()).toEqual([first, second].sort());
    conversations.answerPermission(cwd, first, 'one', 'allow');
    expect(conversations.waitingRooms().get(cwd)?.map(({ conversationId }) => conversationId)).toEqual([second]);
    // Ending the workspace clears its waiting rooms incrementally.
    await conversations.endWorkspace(cwd, true);
    expect(conversations.waitingRooms().has(cwd)).toBe(false);
  });

  it('tracks waitingRooms incrementally without scanning every room on poll', async () => {
    const first = await talk('Waiting room');
    agents[0]!.adapter.emit('approval_request', {
      requestId: 'req-inc',
      card: { operation: 'command', detailKind: 'command', detail: 'echo hi', unknown: false, allowOnce: true, scope: 'once' },
    });
    const internal = conversations as unknown as { rooms: { all: () => unknown[] } };
    const allSpy = vi.spyOn(internal.rooms, 'all');
    expect(conversations.waitingRooms().get(cwd)?.map((prompt) => prompt.requestId)).toEqual(['req-inc']);
    expect(allSpy).not.toHaveBeenCalled();

    // Mutating the returned map/array does not corrupt internal incremental state.
    conversations.waitingRooms().get(cwd)!.pop();
    expect(conversations.waitingRooms().get(cwd)?.map((prompt) => prompt.conversationId)).toEqual([first]);

    // Replacing an unused room clears any waiting prompt slot when removed; ending clears it too.
    vi.spyOn(agents[0]!.adapter, 'respondToApproval').mockReturnValue({ status: 'denied' });
    conversations.answerPermission(cwd, first, 'req-inc', 'deny');
    expect(conversations.waitingRooms().has(cwd)).toBe(false);
  });

  it('has all of them after a restart, and a hidden one can be shown and continued', async () => {
    const first = await talk('Keep the draft');
    const second = await talk('Check on Linux');
    await finished(first, agents[0]!);
    await finished(second, agents[1]!);
    await conversations.dispose();
    conversations = open();
    expect(shown()).toBe(second);
    expect(titles().sort()).toEqual(['Check on Linux', 'Keep the draft']);
    conversations.show(cwd, first);
    expect(conversations.get(cwd)).toMatchObject({ id: first, status: 'ended' });
    const participant = conversations.get(cwd)!.room!.participants[0]!;
    conversations.joinParticipant(cwd, first, { agent: 'claude', reconnectParticipantId: participant.id });
    await vi.waitFor(() => expect(status(first)).toBe('ready'));

    await conversations.dispose();
    conversations = open();
    expect(shown()).toBe(first);
    expect(titles().sort()).toEqual(['Check on Linux', 'Keep the draft']);
  });

  it('closes the agents of idle conversations in the background, except the two looked at last', async () => {
    const ids: string[] = [];
    for (const text of ['One', 'Two', 'Three', 'Four']) {
      ids.push(await talk(text));
      // The first stays at work, so it is not counted.
      if (text !== 'One') await finished(ids.at(-1)!, agents.at(-1)!);
    }
    await talk('Five');
    expect(ids.map(status)).toEqual(['working', 'ended', 'ready', 'ready']);
    conversations.show(cwd, ids[1]!);
    expect(conversations.get(cwd)?.entries[0]).toMatchObject({ text: 'Two' });
  });

  it('keeps the shown conversation when a new one cannot be saved', async () => {
    const first = await talk('Keep the draft');
    const saving = vi.spyOn((conversations as unknown as { records: { writeRoomRecord: () => void } }).records, 'writeRoomRecord')
      .mockImplementationOnce(() => { throw new Error('disk full'); });
    expect(() => conversations.start(cwd, 'claude', first)).toThrow('disk full');
    saving.mockRestore();
    expect(shown()).toBe(first);
    await conversations.dispose();
    conversations = open();
    expect(shown()).toBe(first);
    expect(titles()).toEqual(['Keep the draft']);
  });

  it.each([
    ['before the chosen one took its place', false],
    ['before it was named as the shown one', true],
  ])('loses none when the app was closed during a switch, %s', async (_when, moved) => {
    const first = await talk('Keep the draft');
    const second = await talk('Check on Linux');
    await finished(first, agents[0]!);
    await finished(second, agents[1]!);
    await conversations.dispose();
    // As far as showing the first one came.
    const files = saved();
    renameSync(files.shown, files.of(second));
    if (moved) renameSync(files.of(first), files.shown);
    conversations = open();
    expect(shown()).toBe(second);
    await goOnWith(second);
    await restart();
    expect(shown()).toBe(second);
    expect(titles().sort()).toEqual(['Check on Linux', 'Keep the draft']);
    await goOnWith(first);
    await restart();
    expect(titles().sort()).toEqual(['Check on Linux', 'Keep the draft']);
  });

  // Windows and root write in a folder without the permission to.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('loses none when putting the files right fails halfway', async () => {
    const first = await talk('Keep the draft');
    const second = await talk('Check on Linux');
    await finished(first, agents[0]!);
    await finished(second, agents[1]!);
    await conversations.dispose();
    const files = saved();
    renameSync(files.shown, files.of(second));
    conversations = open();
    const others = join(files.of(first), '..');
    chmodSync(others, 0o500);
    try {
      expect(() => conversations.start(cwd, 'claude', second)).toThrow(/EACCES/);
    } finally {
      chmodSync(others, 0o700);
    }
    expect(shown()).toBe(second);
    await talk('Read the report');
    expect(titles().sort()).toEqual(['Check on Linux', 'Keep the draft', 'Read the report']);
  });

  it('loses none when the app was closed before a new one was named', async () => {
    const first = await talk('Keep the draft');
    await finished(first, agents[0]!);
    vi.spyOn((conversations as unknown as { records: { writeRecord: () => void } }).records, 'writeRecord')
      .mockImplementationOnce(() => { throw new Error('closed'); });
    const files = () => readFileSync(saved().shown, 'utf8');
    const before = files();
    expect(() => conversations.start(cwd, 'claude', first)).toThrow('closed');
    expect(files()).toBe(before);
    // The same, without the time to put anything back.
    await conversations.dispose();
    writeFileSync(saved().of(first), files());
    writeFileSync(saved().shown, files().replaceAll(first, 'never-named'));
    conversations = open();
    expect(shown()).toBe(first);
    await goOnWith(first);
    await restart();
    expect(shown()).toBe(first);
    expect(conversations.list(cwd).map(({ id }) => id).sort()).toEqual([first, 'never-named'].sort());
  });

  it('loses none when the app was closed during a switch and a new one takes the place of an unused one', async () => {
    const first = await talk('Keep the draft');
    await finished(first, agents[0]!);
    const unused = conversations.start(cwd, 'claude', first);
    await vi.waitFor(() => expect(status(unused)).toBe('ready'));
    await conversations.dispose();
    const files = saved();
    renameSync(files.shown, files.of(unused));
    renameSync(files.of(first), files.shown);
    conversations = open();
    expect(shown()).toBe(unused);
    await talk('Check on Linux');
    expect(titles().sort()).toEqual(['Check on Linux', 'Keep the draft']);
  });

  // Windows and root write in a folder without the permission to.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('puts the shown one back also when its pointer cannot be written', async () => {
    const first = await talk('Keep the draft');
    await finished(first, agents[0]!);
    // Made before, so only the pointer cannot be written, after the new one was saved.
    mkdirSync(join(saved().of(first), '..'), { recursive: true });
    chmodSync(records, 0o500);
    try {
      expect(() => conversations.start(cwd, 'claude', first)).toThrow(/EACCES/);
      expect(JSON.parse(readFileSync(saved().shown, 'utf8'))).toMatchObject({ id: first });
    } finally {
      chmodSync(records, 0o700);
    }
  });

  it('refuses a name that is no conversation of this workspace, also one that is a path', async () => {
    const first = await talk('Keep the draft');
    await talk('Check on Linux');
    writeFileSync(join(records, 'outside.json'), readFileSync(join(records, 'rooms', readdirSync(join(records, 'rooms')).find((name) => name.endsWith('.json'))!)));
    for (const id of ['../../outside', 'unknown', '', '..']) {
      expect(() => conversations.show(cwd, id)).toThrow(/no longer in this workspace/);
      expect(conversations.get(cwd, id)).toBeNull();
    }
    expect(() => conversations.show(`${cwd}-other`, first)).toThrow(/no longer in this workspace/);
  });

  it('closes the agents of idle conversations also when they get done in the background', async () => {
    const ids: string[] = [];
    for (const text of ['One', 'Two', 'Three', 'Four']) ids.push(await talk(text));
    const [one, two, three] = agents;
    for (const [index, agent] of [one!, two!, three!].entries()) await finished(ids[index]!, agent);
    await vi.waitFor(() => expect(ids.map(status)).toEqual(['ended', 'ready', 'ready', 'working']), 5_000);
  });

  it('keeps an agent while it is found out whether it goes on after its limit', async () => {
    let answer!: (always: boolean) => void;
    const always = new Promise<boolean>((resolve) => { answer = resolve; });
    await conversations.dispose();
    conversations = open(() => always);
    const ids: string[] = [];
    for (const text of ['One', 'Two', 'Three']) ids.push(await talk(text));
    const own = agents.slice(-3);
    own[0]!.fail(new Error('The limit is reached.'));
    await vi.waitFor(() => expect(status(ids[0]!)).toBe('ready'));
    await finished(ids[1]!, own[1]!);
    await finished(ids[2]!, own[2]!);
    await talk('Four');
    expect(ids.map(status)).toEqual(['ready', 'ready', 'ready']);
    answer(false);
    await vi.waitFor(() => expect(ids.map(status)).toEqual(['ended', 'ready', 'ready']), 5_000);
  });

  it('keeps an agent while the person signs in for it in the browser', async () => {
    const ids: string[] = [];
    for (const text of ['One', 'Two', 'Three']) {
      ids.push(await talk(text));
      await finished(ids.at(-1)!, agents.at(-1)!);
    }
    vi.spyOn(agents[0]!.adapter, 'respondToSignIn').mockReturnValue(true);
    agents[0]!.adapter.emit('sign_in_request', { requestId: 'sign', message: 'Sign in', url: 'https://example.com/sign-in', host: 'example.com' });
    conversations.answerSignIn(cwd, ids[0]!, 'sign', 'accept');
    await finished(await talk('Four'), agents[3]!);
    await talk('Five');
    expect(ids.map(status)).toEqual(['ready', 'ended', 'ready']);
  });

  it('starts an ended agent afresh while another conversation has the session it had', async () => {
    const first = await talk('Keep the draft');
    agents[0]!.adapter.emit('session', 'session-1');
    await finished(first, agents[0]!);
    await restart();
    const second = conversations.start(cwd, 'claude', first, { sessionId: 'session-1', cwd });
    await vi.waitFor(() => expect(status(second)).toBe('ready'));
    await goOnWith(first);
    expect(status(second)).toBe('ready');
  });

  it('waits for an agent to be closed before another conversation gets its session', async () => {
    const first = await talk('Keep the draft');
    agents[0]!.adapter.emit('session', 'session-1');
    await finished(first, agents[0]!);
    let closed!: () => void;
    vi.mocked(agents[0]!.adapter.stop).mockImplementation(() => new Promise<void>((resolve) => { closed = resolve; }));
    for (const text of ['Two', 'Three', 'Four']) await finished(await talk(text), agents.at(-1)!);
    expect(status(first)).toBe('ended');
    const resume = () => conversations.start(cwd, 'claude', shown()!, { sessionId: 'session-1', cwd });
    expect(resume).toThrow(/still closing/);
    closed();
    await vi.waitFor(resume);
  });

  it('does not open one session of an agent in two conversations', async () => {
    const first = await talk('Keep the draft');
    agents[0]!.adapter.emit('session', 'session-1');
    expect(() => conversations.start(cwd, 'claude', first, { sessionId: 'session-1', cwd })).toThrow(/already open/);
  });

  it('ends all chats and removes workspace preferences while keeping global agent settings', async () => {
    const first = await talk('Keep the draft');
    const second = await talk('Check on Linux');
    await conversations.endWorkspace(cwd);
    expect([status(first), status(second)]).toEqual(['ended', 'ended']);
    await conversations.endWorkspace(cwd, true);
    expect(conversations.list(cwd)).toEqual([]);
    const remaining = readdirSync(records, { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile()).map(entry => entry.name);
    expect(remaining).toEqual(['agent-settings.json']);
  });
});
