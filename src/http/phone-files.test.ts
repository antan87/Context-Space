import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AcpCliAdapter } from '../agent/AcpCliAdapter.js';
import { Conversations } from '../agent/conversations.js';
import { PhoneChats } from '../mobile/chats.js';
import { MAX_ATTACH_PIECE, type PhoneArtifacts, type PhoneAttached, type PhoneChat, type PhoneChatList, type PhoneFile, type PhonePiece } from '../shared/phone-chats.js';
import { phoneFiles, phoneUsage } from './phone-files.js';

const PNG = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(100_000, 7)]);

describe('files on the phone', () => {
  let dir: string;
  let chats: Conversations;
  let agent: AcpCliAdapter;
  let finish: () => void;
  let id: string;
  let chat: string;
  let shared: string[];
  let side: PhoneChats;
  const ask = <T,>(name: string, body?: object, phone = 'pixel') => side.handle({ id: phone }, { id: 1, ask: name, with: body } as never) as Promise<T>;
  const write = async (name: string, content: string | Uint8Array) => {
    await fs.mkdir(path.dirname(path.join(dir, name)), { recursive: true });
    await fs.writeFile(path.join(dir, name), content);
  };
  /** Like the app: a piece at a time, going on from where the computer says. */
  const attach = async (name: string, bytes: Buffer, upload = `u-${name.replace(/\W/g, '')}`): Promise<PhoneAttached> => {
    for (let from = 0; ;) {
      const answer = await ask<PhoneAttached>('attach', { chat, upload, name, size: bytes.length, from, data: bytes.subarray(from, from + MAX_ATTACH_PIECE).toString('base64') });
      if (answer.outcome !== 'accepted' || answer.file) return answer;
      from = answer.next!;
    }
  };
  const read = async (file: string) => {
    const parts: Buffer[] = [];
    for (let from = 0; ;) {
      const piece = await ask<PhonePiece | null>('piece', { chat, file, from });
      if (!piece) return null;
      parts.push(Buffer.from(piece.data, 'base64'));
      from += parts.at(-1)!.length;
      if (from >= piece.size) return Buffer.concat(parts);
    }
  };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'phone-files-'));
    agent = new AcpCliAdapter({ executable: '', args: [], label: 'Stand-in', contextSpaceMcp: false });
    vi.spyOn(agent, 'start').mockResolvedValue(undefined);
    vi.spyOn(agent, 'send').mockImplementation(() => new Promise((resolve) => { finish = () => resolve(undefined as never); }));
    vi.spyOn(agent, 'stop').mockImplementation(async () => finish?.());
    chats = new Conversations(() => agent, 1000, () => path.join(os.tmpdir(), `${path.basename(dir)}-records`));
    shared = ['shop'];
    side = new PhoneChats({
      chats: { get: (cwd: string, one?: string) => chats.getOpen(cwd, one), send: (...all: Parameters<Conversations['send']>) => chats.send(...all), enqueue: (...all: Parameters<Conversations['enqueue']>) => { chats.enqueue(...all); } } as never,
      start: { saved: () => null } as never, mayApprove: () => false, permissionHeading: () => '', lastQuestion: () => undefined,
      workspacesOf: (phone) => phone === 'pixel' ? shared : [], workspace: async (one) => ({ id: one, name: 'Shop', cwd: dir }), everyWorkspace: async () => [{ id: 'shop', name: 'Shop', cwd: dir }],
      files: phoneFiles(async () => ({ repoFolders: ['repo'] })),
      usage: phoneUsage({ snapshot: () => [], refresh: async () => [] }),
    });
    id = chats.start(dir, 'claude', null);
    await vi.waitFor(() => expect(chats.get(dir, id)?.status).toBe('ready'));
    chat = (await ask<PhoneChatList>('chats')).chats[0]!.chat;
  });
  afterEach(async () => {
    await chats.dispose();
    await fs.rm(dir, { recursive: true, force: true });
    await fs.rm(path.join(os.tmpdir(), `${path.basename(dir)}-records`), { recursive: true, force: true });
  });

  it('lists what was written for the work, with its parts apart, and reads it whole', async () => {
    await write('guide.md', '# The guide\n\nHow it works.\n\n![](look.png)\n');
    await write('look.png', PNG);
    for (const name of ['AGENTS.md', 'PLAN.md', '.agents/skills/a/SKILL.md', 'repo/README.md', 'design/evidence/run.md']) await write(name, '# Not for the phone');
    const long = Buffer.alloc(1_200_000, 'abc\n');
    await write('long.txt', long);
    const { artifacts } = await ask<PhoneArtifacts>('artifacts', { chat });
    expect(artifacts.map(({ path: file, kind, partOf }) => [file, kind, partOf])).toEqual([
      ['long.txt', 'text', undefined], ['guide.md', 'markdown', undefined], ['look.png', 'image', 'guide.md'],
    ]);
    expect(artifacts[1]).toMatchObject({ title: 'The guide', about: 'How it works.' });
    expect(artifacts[2]).toMatchObject({ mime: 'image/png', size: PNG.length });
    expect(await read(artifacts[2]!.file)).toEqual(PNG);
    expect((await read(artifacts[0]!.file))?.equals(long)).toBe(true);
    // The same names again, so a list that is loaded twice does not lose its place.
    expect((await ask<PhoneArtifacts>('artifacts', { chat })).artifacts).toEqual(artifacts);

    const before = await ask<PhonePiece>('piece', { chat, file: artifacts[1]!.file, from: 0 });
    await write('guide.md', '# Another guide');
    expect((await ask<PhonePiece>('piece', { chat, file: artifacts[1]!.file, from: 0 })).version).not.toBe(before.version);
    await fs.rm(path.join(dir, 'guide.md'));
    expect(await read(artifacts[1]!.file)).toBeNull();
  });

  it('gives nothing to a phone without the workspace, for a file it was not told about, or through a link', async () => {
    await write('look.png', PNG);
    const [{ file }] = (await ask<PhoneArtifacts>('artifacts', { chat })).artifacts as [PhoneFile];
    expect(await ask('piece', { chat, file: 'look.png', from: 0 })).toBeNull();
    expect(await ask('piece', { chat, file, from: 0 }, 'other')).toBeNull();
    expect(await ask('artifacts', { chat }, 'other')).toBeNull();
    expect(await ask('usage', {}, 'other')).toBeNull();
    await fs.rm(path.join(dir, 'look.png'));
    await fs.symlink('/etc/hostname', path.join(dir, 'look.png'));
    expect(await ask('piece', { chat, file, from: 0 })).toBeNull();
    shared = [];
    expect(await ask('artifacts', { chat })).toBeNull();
    expect(await ask('attach', { chat, upload: 'u1', name: 'a.png', size: 3, from: 0, data: 'AAAA' })).toEqual({ outcome: 'unavailable' });
  });

  it('sends a picture with a message, also without words, and shows the ones an agent sends', async () => {
    const { file } = await attach('from phone.png', PNG);
    expect(file).toMatchObject({ name: 'from phone.png', size: PNG.length, kind: 'image', mime: 'image/png' });
    expect(await ask('say', { chat, requestId: 'r0', after: null, text: ' ' })).toEqual({ outcome: 'invalid' });
    expect(await ask('say', { chat, requestId: 'r0', after: null, text: '', files: ['gone'] })).toEqual({ outcome: 'invalid' });
    const message = { chat, requestId: 'r1', after: null, text: '', files: [file!.file] };
    expect(await ask('say', message)).toEqual({ outcome: 'accepted' });
    expect(await ask('say', message)).toEqual({ outcome: 'accepted' });
    const seen = await ask<PhoneChat>('chat', { chat });
    expect(seen).toMatchObject({ files: true });
    expect(seen.messages).toMatchObject([{ from: null, text: '', files: [file] }]);
    expect(await read(seen.messages[0]!.files![0]!.file)).toEqual(PNG);

    // While the agent works it waits in line, with a name to know it by.
    expect(await ask('say', { ...message, requestId: 'r2' })).toEqual({ outcome: 'accepted' });
    expect((await ask<PhoneChat>('chat', { chat })).queued).toMatchObject([{ id: 'r2', text: 'from phone.png', whole: '' }]);
    agent.emit('picture', PNG.subarray(0, 5_000).toString('base64'));
    const drawn = (await ask<PhoneChat>('chat', { chat })).messages.at(-1)!;
    expect(drawn).toMatchObject({ text: '', files: [{ kind: 'image', mime: 'image/png', size: 5_000 }] });
    expect(drawn.from).not.toBeNull();
    expect(await read(drawn.files![0]!.file)).toEqual(PNG.subarray(0, 5_000));
    finish();
  });

  it('shows the pictures an agent made in its steps, together, and knows that the person saw them', async () => {
    const step = (one: string, ...pictures: Buffer[]) => agent.emit('activity', { id: one, title: 'Image generation', status: 'completed', paths: [], kind: 'other', pictures: pictures.map((bytes) => bytes.toString('base64')) });
    await ask('say', { chat, requestId: 'r1', after: null, text: 'Make a picture.' });
    await vi.waitFor(async () => expect((await ask<PhoneChat>('chat', { chat })).state).toBe('working'));
    agent.emit('message', 'I will make two.');
    step('s1');
    step('s2', PNG.subarray(0, 5_000));
    const first = (await ask<PhoneChat>('chat', { chat })).messages.at(-1)!;
    step('s3', PNG.subarray(0, 6_000), PNG.subarray(0, 5_000));
    finish();
    await vi.waitFor(() => expect(chats.get(dir, id)?.status).toBe('ready'));
    const { messages } = await ask<PhoneChat>('chat', { chat });
    expect(messages.map(({ text, files }) => [text, files?.map(({ size, kind }) => [size, kind])])).toEqual([
      ['Make a picture.', undefined], ['I will make two.', undefined], ['', [[5_000, 'image'], [6_000, 'image']]],
    ]);
    expect(messages[2]).toMatchObject({ id: first.id, from: messages[1]!.from, kind: 'claude' });
    expect(await read(messages[2]!.files![1]!.file)).toEqual(PNG.subarray(0, 6_000));
    expect(await ask('say', { chat, requestId: 'r2', after: messages[1]!.id, text: 'Nice' })).toEqual({ outcome: 'stale' });
    expect(await ask('say', { chat, requestId: 'r2', after: messages[2]!.id, text: 'Nice' })).toEqual({ outcome: 'accepted' });
    finish();
  });

  it('shows the pictures of the workspace that a reply shows or links to, and again after they change', async () => {
    await write('out/a b.png', PNG);
    await write('shots/after.png', PNG);
    await fs.symlink('/etc/hostname', path.join(dir, 'link.png'));
    await ask('say', { chat, requestId: 'r1', after: null, text: 'Show me.' });
    await vi.waitFor(async () => expect((await ask<PhoneChat>('chat', { chat })).state).toBe('working'));
    agent.emit('message', `![A](${dir}/out/a%20b.png) ![No](out/none.png) ![Link](link.png) ![Away](/etc/hosts.png) and [after](shots/after.png)`);
    finish();
    await vi.waitFor(() => expect(chats.get(dir, id)?.status).toBe('ready'));
    const reply = async () => (await ask<PhoneChat>('chat', { chat })).messages.at(-1)!;
    const before = await reply();
    expect(before.pictures).toMatchObject([{ href: `${dir}/out/a%20b.png`, file: { name: 'a b.png', kind: 'image', mime: 'image/png', size: PNG.length } }]);
    expect(before.files).toMatchObject([{ name: 'after.png', kind: 'image' }]);
    expect(await read(before.pictures![0]!.file.file)).toEqual(PNG);
    // The phone names the last message it saw, so a picture must not make another one.
    await fs.utimes(path.join(dir, 'out/a b.png'), 5, 5);
    const after = await reply();
    expect(after.pictures![0]!.file).toEqual({ ...before.pictures![0]!.file, at: 5_000 });
    expect(await ask('say', { chat, requestId: 'r2', after: after.id, text: 'Nice' })).toEqual({ outcome: 'accepted' });
    finish();
    shared = [];
    expect(await ask('chat', { chat })).toBeNull();
    expect(await read(before.pictures![0]!.file.file)).toBeNull();
  });

  it('goes on with a file after an answer was lost, and refuses what does not fit', async () => {
    const piece = (from: number, more: object = {}) => ask<PhoneAttached>('attach', { chat, upload: 'u1', name: 'a.png', size: PNG.length, from, data: PNG.subarray(from, from + MAX_ATTACH_PIECE).toString('base64'), ...more });
    expect(await piece(MAX_ATTACH_PIECE)).toEqual({ outcome: 'unavailable' });
    expect(await piece(0)).toEqual({ outcome: 'accepted', next: MAX_ATTACH_PIECE });
    expect(await piece(0)).toEqual({ outcome: 'accepted', next: MAX_ATTACH_PIECE });
    expect(await piece(MAX_ATTACH_PIECE, { size: 50_000 })).toEqual({ outcome: 'invalid' });
    expect(await piece(MAX_ATTACH_PIECE)).toEqual({ outcome: 'accepted', next: 2 * MAX_ATTACH_PIECE });
    const last = await piece(2 * MAX_ATTACH_PIECE);
    expect(last).toMatchObject({ outcome: 'accepted', file: { name: 'a.png' } });
    expect(await piece(2 * MAX_ATTACH_PIECE)).toEqual(last);
    expect(await ask('attach', { chat, upload: 'u2', name: 'a.png', size: 11 * 1024 * 1024, from: 0, data: 'AAAA' })).toEqual({ outcome: 'invalid' });
    expect(await ask('attach', { chat, upload: 'u3', name: 'a.png', size: 2, from: 0, data: 'AAAA' })).toEqual({ outcome: 'invalid' });
  });
});

it('tells what is left of each account without its plan, and does not ask the accounts again and again', async () => {
  const account = { agent: 'claude', name: 'Claude', reported: true, plan: 'Claude Pro', checkedAt: 5, limits: { status: 'ok' as const, resetsAt: null, reportedAt: 9, windows: [{ label: 'Weekly', usedPercent: 40, resetsAt: 1, status: 'ok' as const }] } };
  const refresh = vi.fn(async () => [account]);
  let now = 0;
  let problem: string | undefined;
  const usage = phoneUsage({ snapshot: () => [{ ...account, ...(problem ? { problem } : {}) }], refresh }, () => now);
  const told = [{ agent: 'claude', name: 'Claude', reported: true, at: 9, windows: [{ label: 'Weekly', usedPercent: 40, resetsAt: 1, status: 'ok' }] }];
  expect(usage.known()).toEqual(told);
  expect(refresh).not.toHaveBeenCalled();
  expect(await usage.check()).toEqual(told);
  await usage.check();
  expect(refresh).toHaveBeenCalledTimes(1);
  now = 4 * 60_000;
  await usage.check();
  expect(refresh).toHaveBeenCalledTimes(1);
  now = 5 * 60_000;
  await usage.check();
  expect(refresh).toHaveBeenCalledTimes(2);
  // One that did not work may be tried again sooner.
  problem = 'Could not read it.';
  now += 31_000;
  await usage.check();
  expect(refresh).toHaveBeenCalledTimes(3);
});
