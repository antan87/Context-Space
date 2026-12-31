/**
 * @module mobile/ringer
 * Rings a phone when an agent waits and nobody looked yet. Not at once: whoever sits at the computer, or has the app
 * open, sees it there. A phone is rung once for each thing that waits, and hears nothing about what it is.
 */

import type { RingTarget } from '../shared/phone-relay.js';

const LOOK_AGAIN_MS = 3_000;
const WAIT_MS = 30_000;
/** Somebody used the window here so short ago that they are probably still there. */
const HERE_MS = 2 * 60_000;
const BETWEEN_MS = 60_000;
const TRIES = 3;

export type Rung = 'sent' | 'gone' | 'failed';

export interface RingerOptions {
  /** The phones that asked for it and can be rung now. */
  readonly phones: () => readonly { readonly id: string; readonly target: RingTarget }[];
  /** What waits for this phone's person now, each with a name that is the same while it is the same thing. */
  readonly waiting: (phoneId: string) => Promise<readonly string[]>;
  readonly ring: (target: RingTarget) => Promise<Rung>;
  /** The phone has no app with this token any more. */
  readonly forget: (phoneId: string, target: RingTarget) => Promise<void>;
  readonly now?: () => number;
}

interface Waits { readonly since: number; tries: number; done: boolean }

export class Ringer {
  /** Per phone. Not there: it was not looked at yet, and what waits already is not news. */
  private readonly known = new Map<string, Map<string, Waits>>();
  private readonly asked = new Map<string, number>();
  private readonly rang = new Map<string, number>();
  private usedHere = -Infinity;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private looking = false;
  private again = false;
  private closed = false;
  private readonly now: () => number;

  constructor(private readonly options: RingerOptions) {
    this.now = options.now ?? Date.now;
  }

  /** The person has the app open on this phone. */
  phoneAsked(phoneId: string): void {
    this.asked.set(phoneId, this.now());
  }

  /** The person uses the window on this computer. */
  here(): void {
    this.usedHere = this.now();
  }

  /** Something happened in a chat. Cheap: it is called for every word. */
  changed(): void {
    if (this.closed) return;
    if (this.looking) this.again = true;
    else if (!this.timer && this.options.phones().length) this.lookIn(LOOK_AGAIN_MS);
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
  }

  private lookIn(ms: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.look(); }, ms);
    this.timer.unref();
  }

  private async look(): Promise<void> {
    this.timer = undefined;
    this.looking = true;
    this.again = false;
    const phones = this.options.phones();
    for (const id of this.known.keys()) if (!phones.some((phone) => phone.id === id)) this.known.delete(id);
    const next = await Promise.all(phones.map((phone) => this.lookFor(phone).catch(() => LOOK_AGAIN_MS * 10)));
    this.looking = false;
    const soonest = Math.min(...next, this.again ? LOOK_AGAIN_MS : Infinity);
    if (!this.closed && soonest < Infinity) this.lookIn(Math.max(LOOK_AGAIN_MS, soonest));
  }

  /** In how many ms to look again. Infinity: when something happens. */
  private async lookFor({ id, target }: ReturnType<RingerOptions['phones']>[number]): Promise<number> {
    const waiting = await this.options.waiting(id);
    const now = this.now();
    const before = this.known.get(id);
    const all = new Map(waiting.map((name) => [name, before?.get(name) ?? { since: now, tries: 0, done: !before }]));
    this.known.set(id, all);
    // The app shows what waits, so whoever had it open since then knows.
    for (const one of all.values()) if ((this.asked.get(id) ?? -Infinity) > one.since) one.done = true;
    const open = [...all.values()].filter(({ done }) => !done);
    if (!open.length) return Infinity;
    const due = Math.max(Math.min(...open.map(({ since }) => since + WAIT_MS)), this.usedHere + HERE_MS, (this.rang.get(id) ?? -Infinity) + BETWEEN_MS);
    if (due > now) return due - now;

    this.rang.set(id, now);
    const rung = await this.options.ring(target).catch((): Rung => 'failed');
    if (rung === 'gone') {
      await this.options.forget(id, target);
      return Infinity;
    }
    // One ring says it for everything that waits.
    for (const one of open) {
      one.tries += 1;
      one.done = rung === 'sent' || one.tries >= TRIES;
    }
    return open.some(({ done }) => !done) ? BETWEEN_MS : Infinity;
  }
}
