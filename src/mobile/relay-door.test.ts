import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';

import { toBase64Url } from '../shared/phone-link.js';
import {
  MAX_RELAY_FRAME_BYTES, RELAY_REPLACED, readRelayFrame, readRelayVisitor, relayComputerAddress, relayPhoneAddress, relayRoom, writeRelayFrame,
} from '../shared/phone-relay.js';
import { PhoneAccess } from './phone-access.js';
import { isRelayAddress, openRelayDoor } from './relay-door.js';

const cleanUp: (() => unknown)[] = [];
afterEach(async () => { for (const step of cleanUp.splice(0).reverse()) await step(); });

const secret = new Uint8Array(32).fill(7);

/** Only the computer's side of a relay: what it dials, and what it is told. */
async function makeRelay() {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  cleanUp.push(() => { for (const socket of server.clients) socket.terminate(); server.close(); });
  await new Promise((resolve) => server.once('listening', resolve));
  const calls: { path?: string | undefined; authorization?: string | undefined; socket: WebSocket; got: ReturnType<typeof readRelayFrame>[] }[] = [];
  server.on('connection', (socket, request) => {
    const got: ReturnType<typeof readRelayFrame>[] = [];
    socket.on('message', (data) => got.push(readRelayFrame(new Uint8Array(data as Buffer))));
    calls.push({ path: request.url, authorization: request.headers.authorization, socket, got });
  });
  const call = async (at: number) => {
    await vi.waitFor(() => expect(calls.length).toBeGreaterThan(at));
    return calls[at]!;
  };
  return { address: `ws://127.0.0.1:${(server.address() as AddressInfo).port}`, call, calls };
}

function openDoor(relay: string, heartbeatMs?: number) {
  const links: { receive: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn>; sendFrame: (frame: Uint8Array) => void; onClose: () => void }[] = [];
  const door = openRelayDoor({
    relay, secret, firstWaitMs: 10, ...(heartbeatMs ? { heartbeatMs } : {}),
    open: (carrier) => {
      const link = { receive: vi.fn(), close: vi.fn(), ...carrier };
      links.push(link);
      return link;
    },
  });
  cleanUp.push(() => door.close());
  return { door, links };
}

describe('the relay door', () => {
  it('shows its secret, and keeps the phones of one connection apart', async () => {
    const relay = await makeRelay();
    const { door, links } = openDoor(relay.address);
    const { path: asked, authorization, socket, got } = await relay.call(0);
    expect([asked, authorization]).toEqual(['/v1/computer', `Bearer ${toBase64Url(secret)}`]);
    await vi.waitFor(() => expect(door.connected).toBe(true));

    for (const phone of [11, 22]) socket.send(writeRelayFrame('opened', phone));
    socket.send(writeRelayFrame('frame', 22, Uint8Array.of(1, 2)));
    socket.send(writeRelayFrame('frame', 33, Uint8Array.of(3)));
    await vi.waitFor(() => expect(links[1]?.receive).toHaveBeenCalledExactlyOnceWith(Uint8Array.of(1, 2)));
    expect(links[0]!.receive).not.toHaveBeenCalled();

    links[0]!.sendFrame(Uint8Array.of(9));
    links[0]!.onClose();
    links[0]!.onClose();
    socket.send(writeRelayFrame('closed', 22));
    await vi.waitFor(() => expect(links[1]!.close).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(got).toEqual([
      { kind: 'frame', phone: 11, frame: Uint8Array.of(9) }, { kind: 'closed', phone: 11, frame: new Uint8Array() },
    ]));
  });

  it('connects again after the relay was gone, and lets go of the phones of before', async () => {
    const relay = await makeRelay();
    const { door, links } = openDoor(relay.address);
    const { socket } = await relay.call(0);
    socket.send(writeRelayFrame('opened', 1));
    await vi.waitFor(() => expect(links).toHaveLength(1));
    socket.terminate();
    await relay.call(1);
    expect(links[0]!.close).toHaveBeenCalledTimes(1);
    expect(() => links[0]!.sendFrame(Uint8Array.of(1))).toThrow();
    door.close();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(relay.calls).toHaveLength(2);
  });

  it('notices a relay that no longer answers', async () => {
    const relay = await makeRelay();
    openDoor(relay.address, 30);
    (await relay.call(0)).socket.pause();
    await relay.call(1);
  });

  it('does not fight with another computer that has the same secret', async () => {
    const relay = await makeRelay();
    const { door } = openDoor(relay.address);
    (await relay.call(0)).socket.close(RELAY_REPLACED);
    await vi.waitFor(() => expect(door.connected).toBe(false));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(relay.calls).toHaveLength(1);
  });

  it('hangs up when the relay sends something else', async () => {
    const relay = await makeRelay();
    openDoor(relay.address);
    (await relay.call(0)).socket.send('hello');
    await relay.call(1);
  });

  it('shows the secret only over an encrypted connection', () => {
    for (const good of ['wss://relay.example', 'ws://localhost:8788', 'ws://127.0.0.1:1']) expect(isRelayAddress(good)).toBe(true);
    for (const bad of ['ws://relay.example', 'https://relay.example', 'ws://127.0.0.1.example', 'relay', '']) expect(isRelayAddress(bad)).toBe(false);
  });
});

describe('what a computer and a relay agree on', () => {
  it('reads back what it wrote, and nothing else', () => {
    expect(readRelayFrame(writeRelayFrame('frame', 0xffff_ffff, Uint8Array.of(5)))).toEqual({ kind: 'frame', phone: 0xffff_ffff, frame: Uint8Array.of(5) });
    for (const wrong of [new Uint8Array(), Uint8Array.of(1, 0, 0), Uint8Array.of(9, 0, 0, 0, 0), new Uint8Array(MAX_RELAY_FRAME_BYTES + 1)]) expect(readRelayFrame(wrong)).toBeNull();
  });

  it('gives a computer and its phones the same room', async () => {
    const room = await relayRoom(secret);
    const pathOf = (address: string) => new URL(address).pathname;
    expect(await readRelayVisitor(pathOf(relayComputerAddress('wss://r.example/')), `Bearer ${toBase64Url(secret)}`)).toEqual({ role: 'computer', room });
    expect(await readRelayVisitor(pathOf(relayPhoneAddress('wss://r.example', room)), undefined)).toEqual({ role: 'phone', room });
    for (const [at, authorization] of [['/', ''], ['/v1/computer', undefined], ['/v1/computer', 'Bearer short'], [`/v1/phone/${room}/x`, ''], ['/v1/phone/', '']] as const) {
      expect(await readRelayVisitor(at, authorization)).toBeNull();
    }
  });
});

describe('phones from away', () => {
  async function makeAccess(relay?: string) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'relay-door-'));
    cleanUp.push(() => fs.rm(dir, { recursive: true, force: true }));
    const start = () => {
      const access = new PhoneAccess({ dir: () => dir, computerName: 'PC', port: 0, address: async () => '127.0.0.1', handle: async () => null, ...(relay ? { relay } : {}) });
      cleanUp.push(() => access.close());
      return access;
    };
    return { start, access: start() };
  }

  it('are not possible, or mentioned, without a relay', async () => {
    const { access } = await makeAccess();
    expect(await access.turn(true)).not.toHaveProperty('away');
    await expect(access.turnAway(true)).rejects.toThrow('cannot be reached from away');
  });

  it('wait for the person to choose it, and find the same place after it was off or ContextSpace restarted', async () => {
    const relay = await makeRelay();
    const { access, start } = await makeAccess(relay.address);
    await expect(access.turnAway(true)).rejects.toThrow('Turn on phone access first.');
    expect((await access.turn(true)).away).toEqual({ on: false, connected: false });
    expect(access.awayAddress).toBeUndefined();

    expect((await access.turnAway(true)).away?.on).toBe(true);
    const address = access.awayAddress;
    expect(address).toMatch(`${relay.address}/v1/phone/`);
    const { socket } = await relay.call(0);
    expect((await access.turnAway(false)).away).toEqual({ on: false, connected: false });
    expect(access.awayAddress).toBeUndefined();
    await vi.waitFor(() => expect(socket.readyState).toBe(socket.CLOSED));

    await access.turnAway(true);
    expect(access.awayAddress).toBe(address);
    await relay.call(1);
    // No phones at all means none from away either.
    await access.turn(false);
    expect(access.awayAddress).toBeUndefined();
    await access.turn(true);
    await access.close();
    const later = start();
    await later.resume();
    expect(later.awayAddress).toBe(address);
  });
});
