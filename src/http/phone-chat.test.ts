import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';

import { AcpCliAdapter } from '../agent/AcpCliAdapter.js';
import { lastQuestion } from '../agent/asked-in-words.js';
import { Conversations } from '../agent/conversations.js';
import { nodeNoiseCrypto as crypto } from '../mobile/node-crypto.js';
import { PhoneAccess } from '../mobile/phone-access.js';
import { PhoneTurns } from '../mobile/turns.js';
import { PhoneEnd, readPairingCode } from '../shared/phone-link.js';
import type { TurnList } from '../shared/phone-turns.js';

let dir: string;
let access: PhoneAccess;
let chats: Conversations;
let agent: AcpCliAdapter;
let finish: () => void;
const sockets: WebSocket[] = [];

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'phone-chat-'));
  // The real chat and the real connection. Only the agent is a stand-in.
  agent = new AcpCliAdapter({ executable: '', args: [], label: 'Stand-in', contextSpaceMcp: false });
  vi.spyOn(agent, 'start').mockResolvedValue(undefined);
  vi.spyOn(agent, 'send').mockImplementation(() => new Promise((resolve) => { finish = () => resolve(undefined as never); }));
  vi.spyOn(agent, 'stop').mockImplementation(async () => finish?.());
  chats = new Conversations(() => agent, 1000, () => path.join(dir, 'records'));
  access = new PhoneAccess({
    dir: () => dir, computerName: 'PC', port: 0, address: async () => '127.0.0.1', handle: (phone, request) => turns.handle(phone, request),
  });
  const turns = new PhoneTurns({
    chats: { get: (cwd, id) => chats.getOpen(cwd, id), send: (cwd, id, text, options) => chats.send(cwd, id, text, options) },
    everyWorkspace: async () => [], lastQuestion, workspacesOf: (id) => access.workspacesOf(id), workspace: async () => ({ name: 'Shop', cwd: dir }) });
});
afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.terminate();
  await access.close();
  await chats.dispose();
  await fs.rm(dir, { recursive: true, force: true });
});

async function open(address: string, end: PhoneEnd) {
  const socket = new WebSocket(address);
  sockets.push(socket);
  const frames: Uint8Array[] = [];
  socket.on('message', (data) => frames.push(new Uint8Array(data as Buffer)));
  const next = () => vi.waitFor(() => { const frame = frames.shift(); if (!frame) throw new Error('Nothing came'); return frame; });
  await new Promise((resolve) => socket.once('open', resolve));
  socket.send(end.hello());
  const opened = end.open(await next());
  let id = 0;
  return {
    ...opened, socket, read: async () => end.read(await next())?.message,
    ask: async (ask: string, body?: object) => {
      for (const frame of end.write({ id: ++id, ask, ...(body ? { with: body } : {}) })) socket.send(frame);
      return (end.read(await next())?.message as { result: unknown }).result;
    },
  };
}

it('lets an approved phone answer the open chat, and still tells it so after the connection was lost', async () => {
  const ready = (id: string) => vi.waitFor(() => expect(chats.get(dir, id)?.status).toBe('ready'));
  const id = chats.start(dir, 'claude', null);
  await ready(id);
  chats.send(dir, id, 'Run the tests.');
  agent.emit('message', 'They pass. Shall I push?');
  finish();
  await ready(id);

  await access.turn(true);
  const { pairing } = await access.startPairing(['shop']);
  const code = pairing.step === 'code' ? readPairingCode(pairing.code) : null;
  if (!code || code === 'other-version') throw new Error('No code');
  const phoneKeys = crypto.generateKeyPair();
  const asking = await open(code.address, new PhoneEnd({ crypto, phoneKeys, computerKey: code.computerKey, pairing: { secret: code.secret, phoneName: 'Pixel' } }));
  const { phones } = await access.accept(asking.checkNumber);
  const connect = () => open(code.address, new PhoneEnd({ crypto, phoneKeys, computerKey: code.computerKey }));

  const first = await connect();
  const { items } = await first.ask('turns') as TurnList;
  expect(items).toMatchObject([{ workspaceName: 'Shop', card: { kind: 'reply', preview: 'Shall I push?' } }]);
  const [{ workspaceId, card }] = items as [TurnList['items'][number]];
  const about = { workspaceId, turn: card.kind === 'desktop' ? '' : card.turn, requestId: 'r1' };
  expect(await first.ask('reply', { ...about, text: 'Yes, push it.' })).toEqual({ outcome: 'accepted' });
  first.socket.terminate();

  const second = await connect();
  expect(await second.ask('receipt', about)).toEqual({ outcome: 'accepted' });
  expect(await second.ask('reply', { ...about, text: 'Yes, push it.' })).toEqual({ outcome: 'accepted' });
  expect(chats.get(dir, id)?.entries.filter(({ kind }) => kind === 'user').map((entry) => 'text' in entry && entry.text)).toEqual(['Run the tests.', 'Yes, push it.']);
  expect(agent.send).toHaveBeenCalledTimes(2);

  agent.emit('message', 'Pushed.');
  finish();
  await ready(id);
  expect(await second.ask('turns')).toMatchObject({ items: [{ card: { kind: 'finished', preview: 'Pushed.' } }] });
  await access.remove(phones[0]!.id);
  await vi.waitFor(() => expect(second.socket.readyState).toBe(WebSocket.CLOSED));
});
