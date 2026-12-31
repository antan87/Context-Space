/**
 * @module mobile/phone-access
 * Phones on this computer as one thing: on or off, who may connect, and letting a new one in. Off until the person turns
 * it on; then the network port is open, also after a restart.
 */

import type { PhoneAccessShown, PhoneWorkspaces } from '../shared/phone-access.js';
import { toBase64Url } from '../shared/phone-link.js';
import { isRingTarget, relayPhoneAddress, relayRingAddress, relayRoom, type RingTarget } from '../shared/phone-relay.js';
import { getErrorCode } from '../utils/errors.js';
import { createMutationQueue } from '../utils/locks.js';
import { ComputerLink, type PhoneRequest } from './computer-link.js';
import { Pairing } from './pairing.js';
import { Phones, PhonesError, type Phone } from './phones.js';
import { openRelayDoor, type RelayDoor } from './relay-door.js';
import type { Rung } from './ringer.js';
import { PHONE_PORT, openWifiDoor, wifiAddress, type OpenLink, type WifiDoor } from './wifi-door.js';

export interface PhoneAccessOptions {
  readonly dir: () => string;
  readonly computerName: string;
  readonly handle: (phone: Phone, request: PhoneRequest) => Promise<unknown>;
  readonly port?: number;
  /** Where phones away from home and this computer meet. Without it they can only meet on the same network. */
  readonly relay?: string | undefined;
  readonly address?: () => Promise<string | null>;
}

interface Opened {
  readonly phones: Phones;
  readonly pairing: Pairing;
}

const RING_TIMEOUT_MS = 15_000;

const OFF: PhoneAccessShown = { on: false, phones: [], pairing: { step: 'closed' } };

export class PhoneAccess {
  private opened: Opened | null = null;
  private door: WifiDoor | null = null;
  private away: { readonly door: RelayDoor; readonly address: string } | null = null;
  private problem: string | undefined;
  private readonly links = new Set<ComputerLink>();
  private readonly inTurn = createMutationQueue();

  constructor(private readonly options: PhoneAccessOptions) {}

  /** When ContextSpace starts. Makes no file and opens no port for someone who never turned this on. */
  async resume(): Promise<void> {
    await this.inTurn(async () => {
      if (await Phones.isOn(this.options.dir())) await this.start();
    });
  }

  async state(): Promise<PhoneAccessShown> {
    return this.inTurn(async () => {
      // Also when another ContextSpace had the phones until now.
      if (!this.opened && await Phones.exist(this.options.dir()) && (await this.open())?.phones.on) await this.start();
      return this.shown();
    });
  }

  async turn(on: boolean): Promise<PhoneAccessShown> {
    return this.inTurn(async () => {
      if (on) {
        const opened = await this.open();
        await opened?.phones.setOn(true);
        await this.start();
      } else {
        await this.shut();
        const opened = await this.open();
        // Another ContextSpace may have the phones, and still let them in.
        if (!opened) throw new PhonesError(this.problem ?? 'Phones could not be turned off.');
        await opened.phones.setOn(false);
        this.problem = undefined;
      }
      return this.shown();
    });
  }

  /** Whether phones may also connect from elsewhere, through the relay. */
  async turnAway(on: boolean): Promise<PhoneAccessShown> {
    return this.inTurn(async () => {
      if (!this.options.relay) throw new PhonesError('This ContextSpace cannot be reached from away.');
      const { phones } = this.known();
      if (!on) this.shutAway();
      await phones.setAway(on);
      if (phones.on) await this.startAway();
      // A phone hears where to go when it connects. One that is here now does that again by itself.
      for (const link of [...this.links]) if (link.phoneId) link.close();
      return this.shown();
    });
  }

  /** Where a phone finds this computer when it is not on the same network. */
  get awayAddress(): string | undefined {
    return this.away?.address;
  }

  /** Whether this phone is rung when an agent waits. Not there: this computer cannot ring, because it uses no relay. */
  ringOf(phoneId: string): { readonly on: boolean } | undefined {
    const phone = this.away && this.opened?.phones.list().find(({ id }) => id === phoneId);
    return phone ? { on: phone.ring !== undefined } : undefined;
  }

  /** The phones that may be rung now. */
  ringing(): readonly { readonly id: string; readonly target: RingTarget }[] {
    return this.away ? this.opened?.phones.list().flatMap(({ id, ring }) => (ring ? [{ id, target: ring }] : [])) ?? [] : [];
  }

  /** `ring` from a phone: its token to turn it on, null to turn it off. */
  async setRing(phoneId: string, input: unknown): Promise<{ readonly on: boolean } | null> {
    const { target } = (input ?? {}) as { target?: unknown };
    if (!this.away || !this.opened || (target !== null && !isRingTarget(target))) return null;
    await this.opened.phones.setRing(phoneId, target);
    return this.ringOf(phoneId) ?? null;
  }

  async ring(target: RingTarget): Promise<Rung> {
    const secret = this.opened?.phones.awaySecret;
    if (!this.options.relay || !secret) return 'failed';
    const { status, ok } = await fetch(relayRingAddress(this.options.relay), {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(RING_TIMEOUT_MS),
      headers: { Authorization: `Bearer ${toBase64Url(secret)}`, 'Content-Type': 'application/json' }, body: JSON.stringify(target),
    });
    return ok ? 'sent' : status === 410 ? 'gone' : 'failed';
  }

  async forgetRing(phoneId: string, target: RingTarget): Promise<void> {
    const phones = this.opened?.phones;
    // It may have a new one already.
    if (phones?.list().find(({ id }) => id === phoneId)?.ring?.token === target.token) await phones.setRing(phoneId, null);
  }

  async startPairing(workspaces: PhoneWorkspaces, approves = false): Promise<PhoneAccessShown> {
    return this.inTurn(async () => {
      if (!this.opened || !this.door) throw new PhonesError('Turn on phone access first.');
      const address = await (this.options.address ?? wifiAddress)();
      if (!address) throw new PhonesError('This computer is not on a Wi-Fi or other local network.');
      this.opened.pairing.start(`ws://${address}:${this.door.port}`, workspaces, approves);
      return this.shown();
    });
  }

  // Not in turn from here on: a no, or taking a phone away, must not wait for anything.
  async accept(checkNumber: string): Promise<PhoneAccessShown> {
    await this.known().pairing.accept(checkNumber);
    return this.shown();
  }

  /** The workspaces a phone may use now. None for one that was removed. */
  workspacesOf(phoneId: string): PhoneWorkspaces {
    return this.opened?.phones.list().find(({ id }) => id === phoneId)?.workspaces ?? [];
  }

  cancelPairing(): PhoneAccessShown {
    this.opened?.pairing.cancel();
    return this.shown();
  }

  async setWorkspaces(phoneId: string, workspaces: PhoneWorkspaces): Promise<PhoneAccessShown> {
    await this.known().phones.setWorkspaces(phoneId, workspaces);
    return this.shown();
  }

  async addWorkspace(phoneId: string, workspace: string): Promise<PhoneAccessShown> {
    await this.known().phones.addWorkspace(phoneId, workspace);
    return this.shown();
  }

  /** Whether a phone may allow what an agent asks permission for now. */
  mayApprove(phoneId: string): boolean {
    return this.opened?.phones.mayApprove(phoneId) ?? false;
  }

  async setApproves(phoneId: string, on: boolean): Promise<PhoneAccessShown> {
    await this.known().phones.setApproves(phoneId, on);
    return this.shown();
  }

  async remove(phoneId: string): Promise<PhoneAccessShown> {
    await this.known().phones.remove(phoneId);
    return this.shown();
  }

  /** When ContextSpace stops. Whether it is on stays as it was. */
  async close(): Promise<void> {
    await this.inTurn(async () => {
      await this.shut();
      const opened = this.opened;
      this.opened = null;
      await opened?.phones.close();
    });
  }

  private shown(): PhoneAccessShown {
    const problem = this.problem === undefined ? {} : { problem: this.problem };
    if (!this.opened) return { ...OFF, ...problem };
    const away = this.options.relay ? { away: { on: this.opened.phones.awaySecret !== null, connected: this.away?.door.connected ?? false } } : {};
    const { phones, pairing } = this.opened;
    const connected = new Set([...this.links].map((link) => link.phoneId));
    const show = ({ id, name, workspaces, addedAt, lastSeenAt }: Phone) => ({
      id, name, workspaces, approves: phones.mayApprove(id), addedAt, ...(lastSeenAt ? { lastSeenAt } : {}), connected: connected.has(id),
    });
    return {
      on: phones.on, ...problem, ...away, pairing: pairing.state(),
      phones: [...phones.list().map(show), ...phones.removedButNotSaved().map((phone) => ({ ...show(phone), connected: false, removalNotSaved: true as const }))],
    };
  }

  private known(): Opened {
    if (!this.opened) throw new PhonesError('Turn on phone access first.');
    return this.opened;
  }

  private async open(): Promise<Opened | null> {
    if (this.opened) return this.opened;
    try {
      const phones = await Phones.open(this.options.dir());
      this.problem = undefined;
      this.opened = { phones, pairing: new Pairing(phones) };
    } catch (error) {
      this.problem = error instanceof Error ? error.message : String(error);
    }
    return this.opened;
  }

  private async start(): Promise<void> {
    const opened = await this.open();
    if (!opened) return;
    await this.startAway();
    if (this.door) return;
    try {
      this.door = await openWifiDoor({
        port: this.options.port ?? PHONE_PORT,
        open: this.link(opened),
      });
      this.problem = undefined;
    } catch (error) {
      this.problem = getErrorCode(error) === 'EADDRINUSE'
        ? `Phones cannot connect: another program uses port ${this.options.port ?? PHONE_PORT}. Close it, then turn this off and on again.`
        : `Phones cannot connect: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  private async startAway(): Promise<void> {
    const { relay } = this.options;
    const secret = this.opened?.phones.awaySecret;
    if (!relay || !secret || this.away) return;
    const address = relayPhoneAddress(relay, await relayRoom(secret));
    this.away = { address, door: openRelayDoor({ relay, secret, open: this.link(this.opened!) }) };
  }

  private shutAway(): void {
    this.away?.door.close();
    this.away = null;
  }

  /** The same for a phone in the room and one far away. */
  private link(opened: Opened): OpenLink {
    return ({ sendFrame, onClose }) => {
      const link = new ComputerLink({
        ...opened, computerName: this.options.computerName, handle: this.options.handle, sendFrame,
        onClose: () => {
          this.links.delete(link);
          onClose();
        },
      });
      this.links.add(link);
      return link;
    };
  }

  private async shut(): Promise<void> {
    this.opened?.pairing.cancel();
    this.shutAway();
    for (const link of [...this.links]) link.close();
    const door = this.door;
    this.door = null;
    await door?.close();
  }
}
