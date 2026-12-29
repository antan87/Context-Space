import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AcpCliAdapter } from './AcpCliAdapter.js';
import type { ConversationActivity, ConversationEntry, RoomEntryMeta } from './conversation-types.js';
import { Conversations } from './conversations.js';

const fake = fileURLToPath(new URL('./fixtures/fake-acp-agent.mjs', import.meta.url));

describe('commands an agent leaves running', () => {
  let cwd: string;
  let records: string;
  let conversations: Conversations;
  const open = () => new Conversations((agent) => new AcpCliAdapter({
    executable: process.execPath,
    args: [fake, '--own-session', '--profile', join(dirname(fake), 'acp-profiles', `${agent}.json`)],
    label: agent, harness: agent, contextSpaceMcp: false,
  }), undefined, () => records);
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
    conversations = open();
  });
  afterEach(async () => {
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
