/**
 * @module mobile/wifi-door
 * The one place where a phone on the same network can knock: a WebSocket server that does nothing but carry frames, one
 * per message. It is apart from the app's own server, which only this computer can reach.
 */

import { createSocket } from 'node:dgram';
import { BlockList } from 'node:net';
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os';

import { WebSocketServer, type WebSocket } from 'ws';

import { NOISE_MAX_MESSAGE_BYTES } from '../shared/noise.js';

/** The same after a restart, because the phone keeps the address. Below the numbers that systems hand out themselves. */
export const PHONE_PORT = 28_470;
const MAX_CONNECTIONS = 32;
const MAX_FROM_ONE_ADDRESS = 6;
const HEARTBEAT_MS = 30_000;
/** What may wait for a phone that reads slowly. */
const MAX_WAITING_BYTES = 8 * 1024 * 1024;

/** One end of a connection, for whoever understands the frames. */
export interface FrameLink {
  receive(frame: Uint8Array): void;
  close(): void;
}
export type OpenLink = (carrier: { readonly sendFrame: (frame: Uint8Array) => void; readonly onClose: () => void }) => FrameLink;

export interface WifiDoor {
  readonly port: number;
  close(): Promise<void>;
}

const near = new BlockList();
for (const [net, bits] of [['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['169.254.0.0', 16], ['100.64.0.0', 10], ['127.0.0.0', 8]] as const) near.addSubnet(net, bits);

/** Private networks only, so a computer that is directly on the internet does not answer it. */
export const isNear = (address: string | undefined): boolean => address !== undefined && near.check(address, 'ipv4');

export function openWifiDoor(options: { readonly port: number; readonly open: OpenLink; readonly heartbeatMs?: number }): Promise<WifiDoor> {
  return new Promise((resolve, reject) => {
    const from = new Map<string, number>();
    const server = new WebSocketServer({
      host: '0.0.0.0', port: options.port, maxPayload: NOISE_MAX_MESSAGE_BYTES, perMessageDeflate: false,
      verifyClient: ({ req }: { req: { socket: { remoteAddress?: string | undefined } } }) => {
        const address = req.socket.remoteAddress;
        return isNear(address) && server.clients.size < MAX_CONNECTIONS && (from.get(address!) ?? 0) < MAX_FROM_ONE_ADDRESS;
      },
    });
    const answered = new WeakSet<WebSocket>();

    server.on('connection', (socket, request) => {
      const address = request.socket.remoteAddress ?? '';
      from.set(address, (from.get(address) ?? 0) + 1);
      answered.add(socket);
      const link = options.open({
        sendFrame: (frame) => {
          if (socket.readyState !== socket.OPEN || socket.bufferedAmount > MAX_WAITING_BYTES) throw new Error('The phone does not take this.');
          socket.send(frame);
        },
        onClose: () => socket.close(),
      });
      socket.on('pong', () => answered.add(socket));
      socket.on('message', (data, binary) => {
        if (binary) link.receive(new Uint8Array(data as Buffer));
        else link.close();
      });
      // A frame that is too long, or a connection that broke. `close` follows.
      socket.on('error', () => undefined);
      socket.on('close', () => {
        const left = (from.get(address) ?? 1) - 1;
        if (left > 0) from.set(address, left);
        else from.delete(address);
        link.close();
      });
    });

    // A phone that left the network says nothing, so it is asked.
    const heartbeat = setInterval(() => {
      for (const socket of server.clients) {
        if (!answered.delete(socket)) socket.terminate();
        else socket.ping();
      }
    }, options.heartbeatMs ?? HEARTBEAT_MS);
    heartbeat.unref();

    server.once('error', (error) => {
      clearInterval(heartbeat);
      reject(error);
    });
    server.once('listening', () => {
      server.on('error', () => undefined);
      const bound = server.address();
      resolve({
        port: typeof bound === 'object' && bound ? bound.port : options.port,
        close: () => new Promise((done) => {
          clearInterval(heartbeat);
          server.close(() => done());
          for (const socket of server.clients) socket.terminate();
        }),
      });
    });
  });
}

/** Networks that only exist inside this computer, or lead somewhere else than the room it is in. */
const NOT_THE_WIFI = /^(docker|br-|veth|virbr|vmnet|vboxnet|vEthernet|tun|tap|utun|wg|tailscale|zt|podman|cni|lxc|lxd)/i;

/** The address a phone on the same network can use: the one this computer itself goes out with, if that is a real network. */
export function pickAddress(interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>, outgoing: string | null): string | null {
  const own = Object.entries(interfaces)
    .filter(([name]) => !NOT_THE_WIFI.test(name))
    .flatMap(([, addresses]) => addresses ?? [])
    .filter(({ family, internal, address }) => family === 'IPv4' && !internal && isNear(address) && !address.startsWith('169.254.'))
    .map(({ address }) => address);
  return outgoing !== null && own.includes(outgoing) ? outgoing : own[0] ?? null;
}

/** Asks the system which way is out. A UDP socket that is only connected sends nothing. */
function outgoingAddress(): Promise<string | null> {
  return new Promise((resolve) => {
    const socket = createSocket('udp4');
    const done = (address: string | null) => {
      socket.close();
      resolve(address);
    };
    socket.once('error', () => done(null));
    socket.connect(9, '192.0.2.1', () => done(socket.address().address));
  });
}

export const wifiAddress = async (): Promise<string | null> => pickAddress(networkInterfaces(), await outgoingAddress());
