import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { AcpCliAdapter } from '../agent/AcpCliAdapter.js';
import { Conversations } from '../agent/conversations.js';
import { PhoneChats } from '../mobile/chats.js';
import type { PhoneChat, PhoneChatList, PhoneSteps } from '../shared/phone-chats.js';

let dir: string;
let chats: Conversations;
let agent: AcpCliAdapter;
let finish: () => void;
let id: string;
let chat: string;
let approves: boolean;
let side: PhoneChats;
const ask = <T,>(name: string, body?: object) => side.handle({ id: 'pixel' }, { id: 1, ask: name, with: body } as never) as Promise<T>;
const seen = () => ask<PhoneChat>('chat', { chat });
const say = async (text: string, requestId: string) => ask('say', { chat, requestId, text, after: [...(await seen()).messages].reverse().find(({ from }) => from)?.id ?? null });
const step = (one: string, kind: string, title: string, more: object = {}) => agent.emit('activity', { id: one, title, status: 'completed', paths: [], kind, ...more });
const ready = () => vi.waitFor(() => expect(chats.get(dir, id)?.status).toBe('ready'));

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'phone-work-'));
  agent = new AcpCliAdapter({ executable: '', args: [], label: 'Stand-in', contextSpaceMcp: false });
  vi.spyOn(agent, 'start').mockResolvedValue(undefined);
  vi.spyOn(agent, 'send').mockImplementation(() => new Promise((resolve) => { finish = () => resolve(undefined as never); }));
  vi.spyOn(agent, 'cancelTurn').mockImplementation(async () => finish());
  vi.spyOn(agent, 'stop').mockImplementation(async () => finish?.());
  chats = new Conversations(() => agent, 1000, () => path.join(dir, 'records'));
  approves = true;
  side = new PhoneChats({
    chats: {
      get: (cwd: string, one?: string) => chats.getOpen(cwd, one), send: (...all: Parameters<Conversations['send']>) => chats.send(...all), enqueue: (...all: Parameters<Conversations['enqueue']>) => { chats.enqueue(...all); },
      line: { edit: (...all: Parameters<Conversations['editQueued']>) => chats.editQueued(...all), remove: (...all: Parameters<Conversations['removeQueued']>) => chats.removeQueued(...all), now: (...all: Parameters<Conversations['sendQueuedNow']>) => chats.sendQueuedNow(...all) },
    } as never,
    start: { saved: () => null } as never, mayApprove: () => approves, permissionHeading: () => '', lastQuestion: () => undefined,
    workspacesOf: () => 'all', workspace: async (one) => ({ id: one, name: 'Shop', cwd: dir }), everyWorkspace: async () => [{ id: 'shop', name: 'Shop', cwd: dir }],
  });
  id = chats.start(dir, 'claude', null);
  await ready();
  chat = (await ask<PhoneChatList>('chats')).chats[0]!.chat;
});
afterEach(async () => {
  await chats.dispose();
  await fs.rm(dir, { recursive: true, force: true });
});

it('says in one line what the agent did for each message, and tells the steps of it', async () => {
  await say('Fix it.', 'r1');
  agent.emit('message', 'I will look.');
  step('s1', 'read', 'Read shop.ts');
  step('s2', 'edit', 'Edit shop.ts', { paths: [path.join(dir, 'src/shop.ts')] });
  step('s3', 'edit', 'Edit shop.ts again', { paths: [path.join(dir, 'src/shop.ts')] });
  step('s4', 'execute', 'npm test -- --token=abc', { status: 'failed', description: 'Run the tests' });
  const during = await seen();
  expect(during.work).toMatchObject([{ after: during.messages[1]!.id, from: 'Claude', kind: 'claude', steps: 4, changed: 1, failed: 1, going: true }]);
  agent.emit('message', 'It is fixed.');
  // Like a real agent: after this it may use the id of a step again.
  agent.emit('idle');
  finish();
  await ready();
  const after = await seen();
  expect(after.messages).toHaveLength(3);
  expect(after.work).toMatchObject([{ work: during.work![0]!.work, after: after.messages[2]!.id, steps: 4 }]);
  expect(after.work![0]!.going).toBeUndefined();

  const { work } = after.work![0]!;
  const whole = await ask<PhoneSteps>('steps', { chat, work });
  expect(whole).toMatchObject({ changed: 1, files: ['src/shop.ts'] });
  expect(whole.steps.map(({ title, state }) => [title, state])).toEqual([['Read shop.ts', 'done'], ['Edit shop.ts', 'done'], ['Edit shop.ts again', 'done'], ['npm test -- --token=abc', 'failed']]);

  // A phone that may not approve is not told commands, paths or file names.
  approves = false;
  const words = await ask<PhoneSteps>('steps', { chat, work });
  expect(words.steps.map(({ title }) => title)).toEqual(['Read files', 'Changed files', 'Changed files', 'Ran a command']);
  expect(words.steps[3]).toMatchObject({ about: 'Run the tests' });
  expect(JSON.stringify([words, await seen()])).not.toMatch(/shop\.ts|npm|token/);
  expect(await ask('steps', { chat, work: 'other' })).toBeNull();

  await say('And now?', 'r2');
  await vi.waitFor(() => expect(chats.get(dir, id)?.status).toBe('working'));
  step('s1', 'search', 'grep');
  expect((await seen()).work).toMatchObject([{ steps: 4 }, { steps: 1, going: true }]);
  finish();
});

it('changes, removes and sends what waits in line, only when it is still what the person saw', async () => {
  await say('Build it.', 'r1');
  for (const [requestId, text] of [['q1', 'Then test it.'], ['q2', 'Then stop.'], ['q3', 'Send it.']]) await ask('say', { chat, requestId, after: null, text });
  const now = await seen();
  expect(now).toMatchObject({ line: true, queued: [{ id: 'q1', whole: 'Then test it.', to: ['Claude'] }, { id: 'q2' }, { id: 'q3' }] });
  const line = (requestId: string, more: object) => ask('line', { chat, requestId, ...more });

  expect(await line('l1', { queued: 'q1', act: 'edit', from: 'Something else', text: 'New' })).toEqual({ outcome: 'stale' });
  expect(await line('l1', { queued: 'q1', act: 'edit', from: 'Then test it.', text: ' ' })).toEqual({ outcome: 'invalid' });
  expect(await line('l1', { queued: 'q1', act: 'edit', from: 'Then test it.' })).toEqual({ outcome: 'invalid' });
  const change = { queued: 'q1', act: 'edit', from: 'Then test it.', text: 'Test it twice.' };
  expect(await line('l1', change)).toEqual({ outcome: 'accepted' });
  expect(await line('l1', change)).toEqual({ outcome: 'accepted' });
  expect(await line('l2', { queued: 'q2', act: 'remove', from: 'Then stop.' })).toEqual({ outcome: 'accepted' });
  expect((await seen()).queued.map(({ whole }) => whole)).toEqual(['Test it twice.', 'Send it.']);

  chats.holdQueue(dir, id, 'q1');
  expect((await seen()).queued[0]).toMatchObject({ held: true });
  expect(await line('l3', { queued: 'q1', act: 'remove', from: 'Test it twice.' })).toEqual({ outcome: 'unavailable' });
  chats.holdQueue(dir, id, null);

  expect(await line('l4', { queued: 'q3', act: 'now', from: 'Send it.' })).toEqual({ outcome: 'accepted' });
  await vi.waitFor(() => expect(chats.get(dir, id)!.entries.flatMap((entry) => entry.kind === 'user' ? [entry.text] : [])).toEqual(['Build it.', 'Send it.']));
  expect(await line('l5', { queued: 'q3', act: 'remove', from: 'Send it.' })).toEqual({ outcome: 'stale' });
  finish();
});

it('names what waits for the person, the same as long as it is the same', async () => {
  expect(await side.waiting('pixel')).toEqual([]);
  await say('Fix it.', 'r1');
  agent.emit('message', 'Which one?');
  expect(await side.waiting('pixel')).toEqual([]);
  finish();
  await ready();
  const first = await side.waiting('pixel');
  expect(first).toHaveLength(1);
  expect(await side.waiting('pixel')).toEqual(first);
  await say('The first.', 'r2');
  await vi.waitFor(() => expect(chats.get(dir, id)?.status).toBe('working'));
  expect(await side.waiting('pixel')).toEqual([]);
  agent.emit('message', 'Done.');
  finish();
  await ready();
  expect(await side.waiting('pixel')).not.toEqual(first);
});
