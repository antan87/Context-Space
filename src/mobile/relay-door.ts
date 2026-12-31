/**
 * @module mobile/relay-door
 * The way in for a phone that is away from home. This computer opens no port for it: it connects out to a relay, and
 * stays connected. For whoever understands the frames it is the same as the Wi-Fi door. Which relay it is, and who runs
 * it, is only an address.
 */

import { WebSocket } from 'ws';

import { toBase64Url } from '../shared/phone-link.js';
import { MAX_RELAY_FRAME_BYTES, RELAY_REPLACED, readRelayFrame, relayComputerAddress, writeRelayFrame } from '../shared/phone-relay.js';
import type { FrameLink, OpenLink } from './wifi-door.js';

const HEARTBEAT_MS = 30_000;
const FIRST_WAIT_MS = 1_000;
const LONGEST_WAIT_MS = 60_000;
const MAX_WAITING_BYTES = 8 * 1024 * 1024;
/** More than a relay lets in. */
const MAX_PHONES = 32;

export interface RelayDoor {
  /** Whether a phone could come in now. */
  readonly connected: boolean;
  close(): void;
}

/** A secret and names of rooms go over it, so it is encrypted, except to a relay on this computer. */
export function isRelayAddress(text: string): boolean {
  if (!URL.canParse(text)) return false;
  const { protocol, hostname } = new URL(text);
  return protocol === 'wss:' || (protocol === 'ws:' && ['localhost', '127.0.0.1'].includes(hostname));
}

export function openRelayDoor(options: {
  readonly relay: string; readonly secret: Uint8Array; readonly open: OpenLink;
  readonly heartbeatMs?: number; readonly firstWaitMs?: number;
}): RelayDoor {
  let closed = false;
  let failures = 0;
  let socket: WebSocket | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;

  const connect = () => {
    const links = new Map<number, FrameLink>();
    const mine = new WebSocket(relayComputerAddress(options.relay), {
      headers: { Authorization: `Bearer ${toBase64Url(options.secret)}` },
      maxPayload: MAX_RELAY_FRAME_BYTES, perMessageDeflate: false, handshakeTimeout: 15_000, followRedirects: false,
    });
    socket = mine;
    let answered = true;
    // Also keeps routers and the relay from ending a connection that is quiet for long.
    const heartbeat = setInterval(() => {
      if (mine.readyState !== mine.OPEN) return;
      if (!answered) {
        mine.terminate();
        return;
      }
      answered = false;
      mine.ping();
    }, options.heartbeatMs ?? HEARTBEAT_MS);
    heartbeat.unref();

    const end = (phone: number, link: FrameLink | undefined) => {
      links.delete(phone);
      link?.close();
    };
    const opened = (phone: number) => {
      end(phone, links.get(phone));
      const tell = (kind: 'frame' | 'closed', frame?: Uint8Array) => {
        if (mine.readyState !== mine.OPEN || mine.bufferedAmount > MAX_WAITING_BYTES) throw new Error('The relay does not take this.');
        mine.send(writeRelayFrame(kind, phone, frame));
      };
      if (links.size >= MAX_PHONES) {
        mine.terminate();
        return;
      }
      links.set(phone, options.open({
        sendFrame: (frame) => tell('frame', frame),
        onClose: () => {
          if (!links.delete(phone)) return;
          try {
            tell('closed');
          } catch { /* Then the relay ends it when it sees that this connection is gone. */ }
        },
      }));
    };

    mine.on('open', () => { failures = 0; });
    mine.on('pong', () => { answered = true; });
    mine.on('message', (data, binary) => {
      const read = binary ? readRelayFrame(new Uint8Array(data as Buffer)) : null;
      if (!read) mine.terminate();
      else if (read.kind === 'opened') opened(read.phone);
      else if (read.kind === 'closed') end(read.phone, links.get(read.phone));
      else links.get(read.phone)?.receive(read.frame);
    });
    // `close` follows.
    mine.on('error', () => undefined);
    mine.on('close', (code) => {
      clearInterval(heartbeat);
      for (const [phone, link] of [...links]) end(phone, link);
      if (closed) return;
      failures += 1;
      // Another ContextSpace with the same secret took over. Two that do not wait would push each other out without end.
      const longest = code === RELAY_REPLACED ? LONGEST_WAIT_MS : Math.min(LONGEST_WAIT_MS, (options.firstWaitMs ?? FIRST_WAIT_MS) * 2 ** (failures - 1));
      // Not all computers at the same moment after the relay was away.
      retry = setTimeout(connect, longest * (0.5 + Math.random() / 2));
      retry.unref();
    });
  };
  connect();

  return {
    get connected() { return socket?.readyState === WebSocket.OPEN; },
    close: () => {
      closed = true;
      clearTimeout(retry);
      socket?.terminate();
    },
  };
}
