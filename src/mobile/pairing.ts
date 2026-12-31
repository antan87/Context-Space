/**
 * @module mobile/pairing
 * Letting a new phone in: a code that works once and for two minutes, and then the person's yes on this computer. The
 * code alone gives nothing, so a photo of the screen is not enough.
 */

import { randomBytes } from 'node:crypto';

import { NOISE_KEY_BYTES } from '../shared/noise.js';
import type { PhoneWorkspaces } from '../shared/phone-access.js';
import { writePairingCode } from '../shared/phone-link.js';
import type { Phone, Phones } from './phones.js';

export const PAIRING_MS = 2 * 60_000;

export interface PhoneAsking {
  readonly name: string;
  /** The phone shows the same six digits. */
  readonly checkNumber: string;
}

export type PairingState =
  | { readonly step: 'closed' }
  | { readonly step: 'code'; readonly code: string; readonly expiresAt: number }
  | { readonly step: 'asking'; readonly phone: PhoneAsking; readonly expiresAt: number };

interface Asking extends PhoneAsking {
  readonly publicKey: Uint8Array;
  /** Tells the waiting phone. Null: no. */
  readonly answer: (phone: Phone | null) => void;
}

export class Pairing {
  private open: { secret: Uint8Array | null; code: string; workspaces: PhoneWorkspaces; approves: boolean; expiresAt: number; asking?: Asking } | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly phones: Phones, private readonly changed: () => void = () => undefined) {}

  /** A new code. One that was still open stops working. */
  start(address: string, workspaces: PhoneWorkspaces, approves = false): PairingState {
    this.cancel();
    const secret = new Uint8Array(randomBytes(NOISE_KEY_BYTES));
    this.open = {
      secret, workspaces, approves, expiresAt: Date.now() + PAIRING_MS,
      code: writePairingCode({ computerKey: this.phones.computerKeys.publicKey, secret, address }),
    };
    this.timer = setTimeout(() => this.cancel(), PAIRING_MS);
    this.timer.unref?.();
    this.changed();
    return this.state();
  }

  state(): PairingState {
    const open = this.current();
    if (!open) return { step: 'closed' };
    const { expiresAt, asking } = open;
    return asking
      ? { step: 'asking', phone: { name: asking.name, checkNumber: asking.checkNumber }, expiresAt }
      : { step: 'code', code: open.code, expiresAt };
  }

  /** The secret of the open code, while no phone has used it. */
  secret(): Uint8Array | null {
    return this.current()?.secret ?? null;
  }

  /** A phone proved that it knows the secret, which is used up now. False: another phone was first. */
  ask(secret: Uint8Array, asking: Asking): boolean {
    const open = this.current();
    if (!open || !open.secret || open.secret !== secret) return false;
    open.secret = null;
    open.asking = asking;
    this.changed();
    return true;
  }

  /** The person's yes, for the phone they were looking at. */
  async accept(checkNumber: string): Promise<Phone> {
    const open = this.current();
    const asking = open?.asking;
    if (!open || !asking || asking.checkNumber !== checkNumber) throw new Error('This phone is no longer waiting. Make a new code.');
    this.end();
    try {
      const phone = await this.phones.add({ name: asking.name, publicKey: asking.publicKey, workspaces: open.workspaces, approves: open.approves });
      asking.answer(phone);
      return phone;
    } catch (error) {
      asking.answer(null);
      throw error;
    } finally {
      this.changed();
    }
  }

  /** The person's no, the time is up, or the phone went away. */
  cancel(): void {
    const open = this.open;
    if (!open) return;
    this.end();
    open.asking?.answer(null);
    this.changed();
  }

  /** The phone that was asking closed its connection. */
  left(answer: Asking['answer']): void {
    if (this.open?.asking?.answer === answer) this.cancel();
  }

  private current() {
    // A computer that slept may be late with its timer.
    if (this.open && Date.now() >= this.open.expiresAt) this.cancel();
    return this.open;
  }

  private end(): void {
    clearTimeout(this.timer);
    this.open = null;
  }
}
