/**
 * @module mobile/computer-link
 * This computer's end of one connection to a phone. It gets frames from whatever carries them and gives frames back; it
 * opens no port and knows no address. Only a phone that is known gets to `handle`, and nothing goes to a phone before it
 * has shown that it is there now and is not a recording.
 */

import { z } from 'zod';

import { NoiseResponder } from '../shared/noise.js';
import {
  HELLO_CONNECT, HELLO_PAIR, LockedMessages, MAX_FROM_PHONE_BYTES, MAX_PHONE_NAME, MAX_TO_PHONE_BYTES, PHONE_LINK_VERSION,
  checkNumber, linkPrologue,
} from '../shared/phone-link.js';
import { nodeNoiseCrypto as crypto } from './node-crypto.js';
import type { Pairing } from './pairing.js';
import type { Phone, Phones } from './phones.js';

export const HELLO_MS = 10_000;
/** How many requests of one phone are worked on at once. */
export const MAX_AT_ONCE = 8;

const nameSchema = z.strictObject({ name: z.string() });
const requestSchema = z.strictObject({ id: z.number().int().nonnegative(), ask: z.string().min(1).max(64), with: z.unknown().optional() });

export interface PhoneRequest {
  readonly ask: string;
  readonly with?: unknown;
}

export interface ComputerLinkOptions {
  readonly phones: Phones;
  readonly pairing: Pairing;
  readonly computerName: string;
  /** Answers a known phone. What it throws stays here: the phone only learns that it failed. */
  readonly handle: (phone: Phone, request: PhoneRequest) => Promise<unknown>;
  readonly sendFrame: (frame: Uint8Array) => void;
  /** Called once, whoever ends the connection. */
  readonly onClose: () => void;
}

/** A name that comes from a phone, made safe to show. */
function phoneName(payload: Uint8Array): string {
  const { name } = nameSchema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload)));
  // Control and direction characters could make the question on this computer read differently.
  return Array.from(name.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim()).slice(0, MAX_PHONE_NAME / 2).join('') || 'Phone';
}

export class ComputerLink {
  private step: 'hello' | 'pairing' | 'open' | 'closed' = 'hello';
  private messages: LockedMessages | null = null;
  private phone: Phone | null = null;
  private live = false;
  private busy = 0;
  private stopPairing: (() => void) | undefined;
  private readonly forgetRemoved: () => void;
  private readonly timer: ReturnType<typeof setTimeout>;

  constructor(private readonly options: ComputerLinkOptions) {
    this.timer = setTimeout(() => this.close(), HELLO_MS);
    this.timer.unref?.();
    this.forgetRemoved = options.phones.onRemoved((phoneId) => {
      if (phoneId === this.phone?.id) this.close();
    });
  }

  /** The known phone at the other end, once it has shown that it is there now. */
  get phoneId(): string | undefined {
    return this.step === 'open' && this.live ? this.phone?.id : undefined;
  }

  /** A frame from the phone. Anything unexpected ends the connection without saying why. */
  receive(frame: Uint8Array): void {
    if (this.step === 'closed') return;
    try {
      if (this.step === 'hello') this.hello(frame);
      else if (this.step === 'open') this.request(frame);
      else throw new Error('A phone that is not let in yet has nothing to ask.');
    } catch {
      this.close();
    }
  }

  /** Tells the phone something it did not ask for. False when it is not there. */
  tell(message: { readonly news: string }): boolean {
    if (this.step !== 'open' || !this.live) return false;
    return this.send(message);
  }

  close(): void {
    if (this.step === 'closed') return;
    this.step = 'closed';
    clearTimeout(this.timer);
    this.forgetRemoved();
    this.stopPairing?.();
    this.options.onClose();
  }

  private hello(frame: Uint8Array): void {
    const [version, kind] = frame;
    if (version !== PHONE_LINK_VERSION || (kind !== HELLO_CONNECT && kind !== HELLO_PAIR)) throw new Error('Unknown first message.');
    const { phones, pairing } = this.options;
    const secret = kind === HELLO_PAIR ? pairing.secret() : undefined;
    if (secret === null) throw new Error('No code is open.');
    const handshake = new NoiseResponder({ crypto, staticKeys: phones.computerKeys, prologue: linkPrologue(kind), ...(secret ? { psk: secret } : {}) });
    const { payload, remoteStatic } = handshake.readHello(frame.slice(2));
    const phone = phones.byKey(remoteStatic);
    if (!secret && !phone) throw new Error('This phone is not known.');
    const name = secret ? phoneName(payload) : '';

    const { message, session } = handshake.writeAnswer();
    this.messages = new LockedMessages(session, { send: MAX_TO_PHONE_BYTES, receive: MAX_FROM_PHONE_BYTES });
    clearTimeout(this.timer);
    if (!secret) {
      this.phone = phone!;
      this.step = 'open';
      this.options.sendFrame(message);
      return;
    }
    const answer = (added: Phone | null) => {
      this.stopPairing = undefined;
      // Either way this connection has done its work: the phone connects again as a known one.
      if (this.step === 'pairing') this.send(added ? { paired: true, computerName: this.options.computerName } : { paired: false });
      this.close();
    };
    if (!pairing.ask(secret, { name, checkNumber: checkNumber(crypto, session.handshakeHash), publicKey: remoteStatic, answer })) throw new Error('Another phone was first.');
    this.step = 'pairing';
    this.stopPairing = () => pairing.left(answer);
    this.options.sendFrame(message);
  }

  private request(frame: Uint8Array): void {
    const phone = this.phone!;
    if (!this.options.phones.has(phone.id)) throw new Error('This phone was removed.');
    const read = this.messages!.read(frame);
    if (!this.live) {
      this.live = true;
      void this.options.phones.seen(phone.id).catch(() => undefined);
    }
    if (!read) return;
    const { id, ...request } = requestSchema.parse(read.message);
    if (this.busy >= MAX_AT_ONCE) {
      this.send({ id, failed: 'busy' });
      return;
    }
    this.busy += 1;
    void (async () => this.options.handle(phone, request))().then(
      (result) => ({ id, result: result ?? null }),
      () => ({ id, failed: 'error' }),
    ).then((message) => {
      this.busy -= 1;
      this.send(message, id);
    });
  }

  private send(message: unknown, id?: number): boolean {
    if (this.step === 'closed' || !this.messages) return false;
    let frames: Uint8Array[];
    try {
      frames = this.messages.write(message);
    } catch {
      // Too long, or not JSON. Nothing was locked yet, so the connection is still good.
      return id === undefined ? false : this.send({ id, failed: 'error' });
    }
    try {
      for (const frame of frames) this.options.sendFrame(frame);
      return true;
    } catch {
      // The phone would miss a frame, and every one after it could not be read.
      this.close();
      return false;
    }
  }
}
