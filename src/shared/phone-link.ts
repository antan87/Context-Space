/**
 * @module shared/phone-link
 * What the phone and this computer agree on before any work is shown: the pairing code, how messages are cut into
 * frames, the number both screens show while pairing, and the phone's end of a connection. The computer's end is
 * `mobile/computer-link`. Whatever carries the frames between them (Wi-Fi or a relay) sees no text and is not trusted.
 */

import {
  NOISE_KEY_BYTES, NOISE_MAX_MESSAGE_BYTES, NOISE_TAG_BYTES, NoiseError, NoiseInitiator, concatBytes,
  type NoiseCrypto, type NoiseKeyPair, type NoiseSession,
} from './noise.js';

export const PHONE_LINK_VERSION = 1;
/** The first byte after the version in a phone's first frame: what it wants. */
export const HELLO_CONNECT = 1;
export const HELLO_PAIR = 2;
export type HelloKind = typeof HELLO_CONNECT | typeof HELLO_PAIR;

export const MAX_PHONE_NAME = 60;
/** The largest message a phone may send: a reply is at most 4000 characters. */
export const MAX_FROM_PHONE_BYTES = 64 * 1024;
export const MAX_TO_PHONE_BYTES = 1024 * 1024;

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

/** Part of the handshake, so a phone and a computer with another version or another aim never understand each other. */
export const linkPrologue = (kind: HelloKind): Uint8Array => encoder.encode(`contextspace-phone/${PHONE_LINK_VERSION}/${kind === HELLO_PAIR ? 'pair' : 'connect'}`);

export function toBase64Url(data: Uint8Array): string {
  return btoa(Array.from(data, (byte) => String.fromCharCode(byte)).join('')).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

export function fromBase64Url(text: string): Uint8Array {
  if (!/^[\w-]*$/.test(text)) throw new Error('Not a valid key.');
  return Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (char) => char.charCodeAt(0));
}

export interface PairingCode {
  readonly computerKey: Uint8Array;
  /** Works once and for a short time. */
  readonly secret: Uint8Array;
  /** Where the phone reaches the computer. */
  readonly address: string;
}

const PAIRING_PREFIX = 'contextspace://pair?';

export function writePairingCode(code: PairingCode): string {
  const fields = { v: String(PHONE_LINK_VERSION), k: toBase64Url(code.computerKey), s: toBase64Url(code.secret), a: code.address };
  return PAIRING_PREFIX + Object.entries(fields).map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join('&');
}

/** Reads what the camera saw. Null for any other code. */
export function readPairingCode(text: string): PairingCode | 'other-version' | null {
  if (!text.startsWith(PAIRING_PREFIX) || text.length > 1000) return null;
  try {
    const fields = new Map(text.slice(PAIRING_PREFIX.length).split('&').map((part) => {
      const at = part.indexOf('=');
      return [part.slice(0, at), decodeURIComponent(part.slice(at + 1))] as const;
    }));
    if (fields.get('v') !== String(PHONE_LINK_VERSION)) return 'other-version';
    const computerKey = fromBase64Url(fields.get('k') ?? '');
    const secret = fromBase64Url(fields.get('s') ?? '');
    const address = fields.get('a') ?? '';
    return computerKey.length === NOISE_KEY_BYTES && secret.length === NOISE_KEY_BYTES && address ? { computerKey, secret, address } : null;
  } catch {
    return null;
  }
}

/** Six digits that are the same on both screens only when nobody else took the code. */
export function checkNumber(crypto: Pick<NoiseCrypto, 'sha256'>, handshakeHash: Uint8Array): string {
  const digest = crypto.sha256(concatBytes(encoder.encode('contextspace-check'), handshakeHash));
  const number = new DataView(digest.buffer, digest.byteOffset).getUint32(0) % 1_000_000;
  return String(number).padStart(6, '0');
}

const MORE = 0;
const LAST = 1;
const MAX_PIECE = NOISE_MAX_MESSAGE_BYTES - NOISE_TAG_BYTES - 1;

/** Sends and reads whole JSON messages over a locked connection; a long one goes as several frames. */
export class LockedMessages {
  private pieces: Uint8Array[] = [];
  private received = 0;

  constructor(private readonly session: NoiseSession, private readonly limits: { readonly send: number; readonly receive: number }) {}

  write(message: unknown): Uint8Array[] {
    const data = encoder.encode(JSON.stringify(message));
    if (data.length > this.limits.send) throw new Error('The message is too long.');
    const frames: Uint8Array[] = [];
    for (let start = 0; start < data.length; start += MAX_PIECE) {
      const last = start + MAX_PIECE >= data.length;
      frames.push(this.session.send.encrypt(concatBytes(Uint8Array.of(last ? LAST : MORE), data.slice(start, start + MAX_PIECE))));
    }
    return frames;
  }

  /** The message once its last frame is there, and undefined until then. Throws on anything wrong: close the connection. */
  read(frame: Uint8Array): { readonly message: unknown } | undefined {
    const piece = this.session.receive.decrypt(frame);
    const mark = piece[0];
    if ((mark !== MORE && mark !== LAST) || piece.length < 2) throw new NoiseError('The message has a wrong form.');
    this.received += piece.length - 1;
    if (this.received > this.limits.receive) throw new NoiseError('The message is too long.');
    this.pieces.push(piece.slice(1));
    if (mark === MORE) return undefined;
    const data = concatBytes(...this.pieces);
    this.pieces = [];
    this.received = 0;
    try {
      return { message: JSON.parse(decoder.decode(data)) as unknown };
    } catch {
      throw new NoiseError('The message has a wrong form.');
    }
  }
}

/** The phone's end: send `hello()`, give it the first frame back, then `write` and `read`. */
export class PhoneEnd {
  private readonly handshake: NoiseInitiator;
  private messages: LockedMessages | null = null;

  constructor(private readonly options: {
    readonly crypto: NoiseCrypto;
    readonly phoneKeys: NoiseKeyPair;
    readonly computerKey: Uint8Array;
    /** Only while pairing. */
    readonly pairing?: { readonly secret: Uint8Array; readonly phoneName: string };
  }) {
    this.handshake = new NoiseInitiator({
      crypto: options.crypto, staticKeys: options.phoneKeys, remoteStatic: options.computerKey,
      prologue: linkPrologue(options.pairing ? HELLO_PAIR : HELLO_CONNECT), ...(options.pairing ? { psk: options.pairing.secret } : {}),
    });
  }

  hello(): Uint8Array {
    const { pairing } = this.options;
    const payload = pairing ? encoder.encode(JSON.stringify({ name: pairing.phoneName })) : undefined;
    return concatBytes(Uint8Array.of(PHONE_LINK_VERSION, pairing ? HELLO_PAIR : HELLO_CONNECT), this.handshake.writeHello(payload));
  }

  /** The computer's first frame. The number is for pairing: the person compares it with the one on the computer. */
  open(frame: Uint8Array): { readonly checkNumber: string } {
    const { session } = this.handshake.readAnswer(frame);
    this.messages = new LockedMessages(session, { send: MAX_FROM_PHONE_BYTES, receive: MAX_TO_PHONE_BYTES });
    return { checkNumber: checkNumber(this.options.crypto, session.handshakeHash) };
  }

  write(message: unknown): Uint8Array[] {
    return this.opened().write(message);
  }

  read(frame: Uint8Array): { readonly message: unknown } | undefined {
    return this.opened().read(frame);
  }

  private opened(): LockedMessages {
    if (!this.messages) throw new NoiseError('The connection is not open yet.');
    return this.messages;
  }
}
