import * as fs from 'node:fs/promises';
import { createServer } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';

import { PhoneEnd, readPairingCode } from '../shared/phone-link.js';
import { nodeNoiseCrypto as crypto } from './node-crypto.js';
import { PhoneAccess } from './phone-access.js';
import { Phones } from './phones.js';
import { isNear, openWifiDoor, pickAddress } from './wifi-door.js';

let dir: string;
let cleanUp: (() => unknown)[];

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'phone-access-'));
  cleanUp = [];
});
afterEach(async () => {
  for (const step of cleanUp.reverse()) await step();
  await fs.rm(dir, { recursive: true, force: true });
});

function makeAccess(port = 0) {
  const access = new PhoneAccess({
    dir: () => dir, computerName: 'Studio PC', port, address: async () => '127.0.0.1',
    handle: async (phone, { ask }) => ({ to: phone.name, ask }),
  });
  cleanUp.push(() => access.close());
  return access;
}

/** A phone with a real WebSocket. `next` is the next frame, or 'closed'. */
async function dial(address: string) {
  const socket = new WebSocket(address);
  socket.binaryType = 'nodebuffer';
  cleanUp.push(() => socket.terminate());
  const got: (Uint8Array | 'closed')[] = [];
  let wake = () => {};
  const put = (item: Uint8Array | 'closed') => { got.push(item); wake(); };
  socket.on('message', (data) => put(new Uint8Array(data as Buffer)));
  socket.on('error', () => undefined);
  socket.on('close', () => put('closed'));
  await new Promise<void>((resolve) => { socket.once('open', () => resolve()); socket.once('close', () => resolve()); });
  const next = async () => {
    while (!got.length) await new Promise<void>((resolve) => { wake = resolve; });
    return got.shift()!;
  };
  const frame = async () => {
    const item = await next();
    if (item === 'closed') throw new Error('The computer closed the connection.');
    return item;
  };
  return { socket, next, frame };
}

async function pair(access: PhoneAccess, phoneKeys = crypto.generateKeyPair()) {
  const { pairing } = await access.startPairing(['shop']);
  if (pairing.step !== 'code') throw new Error('No code');
  const code = readPairingCode(pairing.code);
  if (!code || code === 'other-version') throw new Error('Not readable');
  const { socket, frame, next } = await dial(code.address);
  const phone = new PhoneEnd({ crypto, phoneKeys, computerKey: code.computerKey, pairing: { secret: code.secret, phoneName: 'Pixel' } });
  socket.send(phone.hello());
  const { checkNumber } = phone.open(await frame());
  expect((await access.state()).pairing).toMatchObject({ step: 'asking', phone: { name: 'Pixel', checkNumber } });
  const shown = await access.accept(checkNumber);
  expect(phone.read(await frame())?.message).toEqual({ paired: true, computerName: 'Studio PC' });
  expect(await next()).toBe('closed');
  return { shown, phoneKeys, address: code.address, computerKey: code.computerKey };
}

async function connect({ phoneKeys, address, computerKey }: Pick<Awaited<ReturnType<typeof pair>>, 'phoneKeys' | 'address' | 'computerKey'>) {
  const line = await dial(address);
  const phone = new PhoneEnd({ crypto, phoneKeys, computerKey });
  line.socket.send(phone.hello());
  phone.open(await line.frame());
  const ask = async (id: number, question: string) => {
    for (const frame of phone.write({ id, ask: question })) line.socket.send(frame);
    return phone.read(await line.frame())?.message;
  };
  return { ...line, ask };
}

describe('phone access over a real connection', () => {
  it('makes no file and opens nothing until the person turns it on', async () => {
    const access = makeAccess();
    await access.resume();
    expect(await access.state()).toEqual({ on: false, phones: [], pairing: { step: 'closed' } });
    expect(await fs.readdir(dir)).toEqual([]);
    await expect(access.startPairing(['shop'])).rejects.toThrow('Turn on phone access first.');
  });

  it('lets a phone in, answers it, and cuts it off when it is removed', async () => {
    const access = makeAccess();
    await access.turn(true);
    const paired = await pair(access);
    expect(paired.shown.phones).toMatchObject([{ name: 'Pixel', workspaces: ['shop'], connected: false }]);
    const line = await connect(paired);
    expect(await line.ask(1, 'health')).toEqual({ id: 1, result: { to: 'Pixel', ask: 'health' } });
    expect((await access.state()).phones).toMatchObject([{ connected: true }]);
    expect((await access.remove(paired.shown.phones[0]!.id)).phones).toEqual([]);
    expect(await line.next()).toBe('closed');
    await expect(connect(paired)).rejects.toThrow('closed');
  });

  it('cuts everyone off when it is turned off, and keeps the phones', async () => {
    const access = makeAccess();
    await access.turn(true);
    const paired = await pair(access);
    const line = await connect(paired);
    expect(await access.turn(false)).toMatchObject({ on: false, phones: [{ name: 'Pixel' }] });
    expect(await line.next()).toBe('closed');
    await expect(connect(paired)).rejects.toThrow('closed');
  });

  it('is on again after a restart, at the same address, for the same phone', async () => {
    const free = createServer();
    const port = await new Promise<number>((resolve) => free.listen(0, () => resolve((free.address() as { port: number }).port)));
    await new Promise((resolve) => free.close(resolve));
    const first = makeAccess(port);
    await first.turn(true);
    const paired = await pair(first);
    await first.close();
    const second = makeAccess(port);
    await second.resume();
    const line = await connect(paired);
    expect(await line.ask(7, 'health')).toMatchObject({ id: 7 });
  });

  it('says so when the port is taken, and works once it is free', async () => {
    const other = createServer();
    const port = await new Promise<number>((resolve) => other.listen(0, '0.0.0.0', () => resolve((other.address() as { port: number }).port)));
    cleanUp.push(() => new Promise((resolve) => other.close(resolve)));
    const access = makeAccess(port);
    expect(await access.turn(true)).toMatchObject({ on: true, problem: expect.stringContaining(`port ${port}`) });
    await new Promise((resolve) => other.close(resolve));
    await access.turn(false);
    const again = await access.turn(true);
    expect(again).toMatchObject({ on: true });
    expect(again.problem).toBeUndefined();
  });

  it('leaves the phones to the ContextSpace that has them, and takes over when that one stops', async () => {
    const first = makeAccess();
    await first.turn(true);
    const second = makeAccess();
    await second.resume();
    expect(await second.state()).toMatchObject({ on: false, problem: expect.stringContaining('Another ContextSpace') });
    await first.close();
    const taken = await second.state();
    expect(taken.on).toBe(true);
    expect(taken.problem).toBeUndefined();
    await expect(second.startPairing(['shop'])).resolves.toMatchObject({ pairing: { step: 'code' } });
  });

  it('does not say that phones are off while another ContextSpace lets them in', async () => {
    const first = makeAccess();
    await first.turn(true);
    const paired = await pair(first);
    const second = makeAccess();
    await second.resume();
    await expect(second.turn(false)).rejects.toThrow('Another ContextSpace');
    expect((await second.state()).problem).toContain('Another ContextSpace');
    expect(await (await connect(paired)).ask(1, 'health')).toMatchObject({ id: 1 });
  });

  it('shows a phone whose removal could not be saved, until removing it works', async () => {
    const access = makeAccess();
    await access.turn(true);
    const paired = await pair(access);
    const { id } = paired.shown.phones[0]!;
    const file = path.join(dir, 'phones.json');
    await fs.rm(file);
    await fs.mkdir(path.join(file, 'in the way'), { recursive: true });
    await expect(access.remove(id)).rejects.toThrow('Try again');
    expect((await access.state()).phones).toMatchObject([{ id, connected: false, removalNotSaved: true }]);
    await expect(connect(paired)).rejects.toThrow('closed');
    await fs.rm(file, { recursive: true });
    expect((await access.remove(id)).phones).toEqual([]);
  });

  it('lets a phone approve only when that was chosen, also after a restart', async () => {
    const access = makeAccess();
    await access.turn(true);
    const { id } = (await pair(access)).shown.phones[0]!;
    expect(access.mayApprove(id)).toBe(false);
    expect((await access.setApproves(id, true)).phones).toMatchObject([{ approves: true }]);
    await access.close();
    const later = makeAccess();
    await later.resume();
    expect(later.mayApprove(id)).toBe(true);
    expect((await later.setApproves(id, false)).phones).toMatchObject([{ approves: false }]);
    expect(later.mayApprove(id)).toBe(false);
    await later.setApproves(id, true);
    await later.remove(id);
    expect(later.mayApprove(id)).toBe(false);
  });

  it('stops a phone approving at once, also while or when that cannot be saved', async () => {
    const access = makeAccess();
    await access.turn(true);
    const { id } = (await pair(access)).shown.phones[0]!;
    await access.setApproves(id, true);
    const off = access.setApproves(id, false);
    expect(access.mayApprove(id)).toBe(false);
    await off;
    await access.setApproves(id, true);
    expect(access.mayApprove(id)).toBe(true);
    const file = path.join(dir, 'phones.json');
    await fs.rm(file);
    await fs.mkdir(path.join(file, 'in the way'), { recursive: true });
    await expect(access.setApproves(id, false)).rejects.toThrow('can no longer approve');
    expect((await access.state()).phones).toMatchObject([{ approves: false }]);
    expect(access.mayApprove(id)).toBe(false);
    await fs.rm(file, { recursive: true });
    await access.setApproves(id, true);
    expect(access.mayApprove(id)).toBe(true);
  });

  it('lets nothing that fails or was chosen earlier switch approving on again', async () => {
    const phones = await Phones.open(dir);
    cleanUp.push(() => phones.close());
    const pixel = { name: 'Pixel', publicKey: crypto.generateKeyPair().publicKey, workspaces: ['shop'] };
    const { id } = await phones.add({ ...pixel, approves: true });
    expect(phones.mayApprove(id)).toBe(true);
    const file = path.join(dir, 'phones.json');
    await fs.rm(file);
    await fs.mkdir(path.join(file, 'in the way'), { recursive: true });
    for (const step of [() => phones.setApproves(id, false), () => phones.setApproves(id, true), () => phones.add({ ...pixel, approves: false }), () => phones.add({ ...pixel, approves: true })]) {
      await expect(step()).rejects.toThrow();
      expect(phones.mayApprove(id)).toBe(false);
    }
    await fs.rm(file, { recursive: true });
    await phones.setWorkspaces(id, 'all');
    expect(phones.mayApprove(id)).toBe(false);
    await phones.add({ ...pixel, approves: true });
    expect(phones.mayApprove(id)).toBe(true);
    for (const allow of [() => phones.setApproves(id, true), () => phones.add({ ...pixel, approves: true })]) {
      const earlier = allow();
      const later = phones.setApproves(id, false);
      await earlier;
      expect(phones.mayApprove(id)).toBe(false);
      await later;
      expect(phones.mayApprove(id)).toBe(false);
    }
  });

  it('remembers after a restart that a phone may use every workspace', async () => {
    const access = makeAccess();
    await access.turn(true);
    const paired = await pair(access);
    const { id } = paired.shown.phones[0]!;
    expect((await access.setWorkspaces(id, 'all')).phones).toMatchObject([{ workspaces: 'all' }]);
    await access.close();
    const later = makeAccess();
    await later.resume();
    expect(later.workspacesOf(id)).toBe('all');
    await later.remove(id);
    expect(later.workspacesOf(id)).toEqual([]);
  });

  it('lets a phone use one more workspace, next to what it already may', async () => {
    const access = makeAccess();
    await access.turn(true);
    const { id } = (await pair(access)).shown.phones[0]!;
    await Promise.all([access.addWorkspace(id, 'docs'), access.addWorkspace(id, 'blog'), access.addWorkspace(id, 'docs')]);
    expect(access.workspacesOf(id)).toEqual(['shop', 'docs', 'blog']);
    await access.setWorkspaces(id, 'all');
    await access.addWorkspace(id, 'docs');
    expect(access.workspacesOf(id)).toBe('all');
    await access.remove(id);
    await expect(access.addWorkspace(id, 'docs')).rejects.toThrow('no longer connected');
  });

  it('needs a network to make a code', async () => {
    const access = new PhoneAccess({ dir: () => dir, computerName: 'PC', port: 0, address: async () => null, handle: async () => null });
    cleanUp.push(() => access.close());
    await access.turn(true);
    await expect(access.startPairing(['shop'])).rejects.toThrow('not on a Wi-Fi');
  });
});

describe('the door', () => {
  const quiet = () => ({ receive: vi.fn(), close: vi.fn() });

  it('ends a connection that sends text or a frame that is too long', async () => {
    const access = makeAccess();
    await access.turn(true);
    const { pairing } = await access.startPairing(['shop']);
    const code = pairing.step === 'code' ? readPairingCode(pairing.code) : null;
    if (!code || code === 'other-version') throw new Error('No code');
    const text = await dial(code.address);
    text.socket.send('hello');
    expect(await text.next()).toBe('closed');
    const long = await dial(code.address);
    long.socket.send(new Uint8Array(65_536));
    expect(await long.next()).toBe('closed');
    expect((await access.state()).pairing.step).toBe('code');
  });

  it('takes a few connections from one address, and more when those are gone', async () => {
    const door = await openWifiDoor({ port: 0, open: quiet });
    cleanUp.push(() => door.close());
    const address = `ws://127.0.0.1:${door.port}`;
    const lines = await Promise.all(Array.from({ length: 6 }, () => dial(address)));
    expect(lines.every(({ socket }) => socket.readyState === WebSocket.OPEN)).toBe(true);
    expect(await (await dial(address)).next()).toBe('closed');
    lines[0]!.socket.close();
    await lines[0]!.next();
    await vi.waitFor(async () => expect((await dial(address)).socket.readyState).toBe(WebSocket.OPEN));
  });

  it('notices a phone that is gone without a word', async () => {
    const link = quiet();
    const door = await openWifiDoor({ port: 0, open: () => link, heartbeatMs: 40 });
    cleanUp.push(() => door.close());
    const here = await dial(`ws://127.0.0.1:${door.port}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(link.close).not.toHaveBeenCalled();
    here.socket.pause();
    await vi.waitFor(() => expect(link.close).toHaveBeenCalled());
  });

  it('answers private networks only', () => {
    for (const address of ['192.168.1.20', '10.1.2.3', '172.20.0.4', '127.0.0.1']) expect(isNear(address)).toBe(true);
    for (const address of ['8.8.8.8', '172.32.0.1', '193.168.1.1', '::1', undefined]) expect(isNear(address)).toBe(false);
  });

  it('gives the phone the address of the real network', () => {
    const at = (address: string, internal = false) => [{ address, family: 'IPv4', internal, netmask: '', mac: '', cidr: null } as os.NetworkInterfaceInfo];
    const all = { lo: at('127.0.0.1', true), docker0: at('172.17.0.1'), eth0: at('10.0.0.5'), wlan0: at('192.168.1.4'), tun0: at('10.8.0.2') };
    expect(pickAddress(all, '192.168.1.4')).toBe('192.168.1.4');
    // A VPN that takes all traffic does not lead to the phone.
    expect(pickAddress(all, '10.8.0.2')).toBe('10.0.0.5');
    expect(pickAddress({ lo: all.lo, docker0: all.docker0 }, null)).toBeNull();
  });
});
