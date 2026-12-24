import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AcpCliAdapter } from './AcpCliAdapter.js';
import { Conversations } from './conversations.js';

interface Agent { adapter: AcpCliAdapter; finish: () => void; stopped: () => boolean }

let cwd: string;
let records: string;
let agents: Agent[];
let conversations: Conversations;

const open = () => new Conversations(() => {
  const adapter = new AcpCliAdapter({ executable: '', args: [], label: 'Fake', contextSpaceMcp: false });
  let finish = () => {};
  let stopped = false;
  vi.spyOn(adapter, 'start').mockResolvedValue(undefined);
  vi.spyOn(adapter, 'send').mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
  vi.spyOn(adapter, 'cancelTurn').mockImplementation(async () => finish());
  vi.spyOn(adapter, 'stop').mockImplementation(async () => { stopped = true; finish(); });
  agents.push({ adapter, finish: () => finish(), stopped: () => stopped });
  return adapter;
}, 1_000, () => records);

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

  it('does not open one session of an agent in two conversations', async () => {
    const first = await talk('Keep the draft');
    agents[0]!.adapter.emit('session', 'session-1');
    expect(() => conversations.start(cwd, 'claude', first, { sessionId: 'session-1', cwd })).toThrow(/already open/);
  });

  it('ends all of them with the workspace, and leaves no file when the workspace is deleted', async () => {
    const first = await talk('Keep the draft');
    const second = await talk('Check on Linux');
    await conversations.endWorkspace(cwd);
    expect([status(first), status(second)]).toEqual(['ended', 'ended']);
    await conversations.endWorkspace(cwd, true);
    expect(conversations.list(cwd)).toEqual([]);
    expect(readdirSync(records, { recursive: true }).filter((name) => String(name).endsWith('.json'))).toEqual([]);
  });
});
