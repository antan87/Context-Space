/**
 * @module shared/phone-relay
 * What this computer and a relay agree on. A relay is a small server on the internet where a phone away from home and
 * this computer meet, as both can only connect out. It passes on frames that it cannot read. Nothing here belongs to
 * the company that runs the server, so another one can take over behind the same address.
 *
 * A computer proves that a room is its own with a secret; the room's name is the hash of it. A phone gets only the name.
 */

import { NOISE_MAX_MESSAGE_BYTES } from './noise.js';
import { fromBase64Url, toBase64Url } from './phone-link.js';

const COMPUTER_PATH = '/v1/computer';
const PHONE_PATH = '/v1/phone/';
export const RING_PATH = '/v1/ring';

export const RELAY_SECRET_BYTES = 32;
/** The relay closes with this when the same computer connected again. */
export const RELAY_REPLACED = 4001;

/** All phones share the computer's one connection, so there each frame says which phone it is about. */
export type RelayKind = 'opened' | 'frame' | 'closed';
const kinds: readonly RelayKind[] = ['opened', 'frame', 'closed'];
const HEADER_BYTES = 5;
export const MAX_RELAY_FRAME_BYTES = NOISE_MAX_MESSAGE_BYTES + HEADER_BYTES;

export interface RelayFrame {
  readonly kind: RelayKind;
  /** A number that the relay gives to one connection of a phone. */
  readonly phone: number;
  readonly frame: Uint8Array;
}

const NOTHING = new Uint8Array();

export function writeRelayFrame(kind: RelayKind, phone: number, frame: Uint8Array = NOTHING): Uint8Array {
  const data = new Uint8Array(HEADER_BYTES + frame.length);
  data[0] = kinds.indexOf(kind);
  new DataView(data.buffer).setUint32(1, phone);
  data.set(frame, HEADER_BYTES);
  return data;
}

/** Null for anything that is not one. */
export function readRelayFrame(data: Uint8Array): RelayFrame | null {
  const kind = kinds[data[0] ?? -1];
  if (!kind || data.length < HEADER_BYTES || data.length > MAX_RELAY_FRAME_BYTES) return null;
  return { kind, phone: new DataView(data.buffer, data.byteOffset).getUint32(1), frame: data.slice(HEADER_BYTES) };
}

/** Who carries a ring to a phone whose app is closed. */
export const RING_SERVICES = ['google', 'apple'] as const;
export type RingService = (typeof RING_SERVICES)[number];

/** Where one phone is rung. The phone gets the token from its service, and gives it to this computer only. */
export interface RingTarget {
  readonly service: RingService;
  readonly token: string;
}

export function isRingTarget(value: unknown): value is RingTarget {
  const { service, token, ...more } = (value ?? {}) as Record<string, unknown>;
  return (RING_SERVICES as readonly unknown[]).includes(service) && typeof token === 'string' && /^[\w:.-]{16,1024}$/.test(token) && !Object.keys(more).length;
}

export const relayRingAddress = (base: string): string => under(base.replace(/^ws/, 'http'), RING_PATH);

const under = (base: string, path: string) => `${base.replace(/\/+$/, '')}${path}`;
export const relayComputerAddress = (base: string): string => under(base, COMPUTER_PATH);
export const relayPhoneAddress = (base: string, room: string): string => under(base, `${PHONE_PATH}${room}`);

export async function relayRoom(secret: Uint8Array): Promise<string> {
  return toBase64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(secret))));
}

/** Who knocks at the relay, from the path and the `Authorization` header. Null: nobody it knows. */
export async function readRelayVisitor(path: string, authorization: string | null | undefined): Promise<{ readonly role: 'computer' | 'phone'; readonly room: string } | null> {
  if (path.startsWith(PHONE_PATH)) {
    const room = path.slice(PHONE_PATH.length);
    return /^[\w-]{43}$/.test(room) ? { role: 'phone', room } : null;
  }
  const secret = path === COMPUTER_PATH ? /^Bearer ([\w-]{43})$/.exec(authorization ?? '')?.[1] : undefined;
  if (!secret) return null;
  try {
    return { role: 'computer', room: await relayRoom(fromBase64Url(secret)) };
  } catch {
    return null;
  }
}

/** What a computer sends to `RING_PATH`, with its secret as for a room. Null: not one of those. */
export async function readRingRequest(authorization: string | null | undefined, body: string): Promise<RingTarget | null> {
  if (!await readRelayVisitor(COMPUTER_PATH, authorization) || body.length > 2048) return null;
  try {
    const target: unknown = JSON.parse(body);
    return isRingTarget(target) ? target : null;
  } catch {
    return null;
  }
}
