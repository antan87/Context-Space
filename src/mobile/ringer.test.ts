import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { RingTarget } from '../shared/phone-relay.js';
import { Ringer, type Rung } from './ringer.js';

const target: RingTarget = { service: 'google', token: 'abcdefghijklmnop' };
let waiting: string[];
let phones: { id: string; target: RingTarget }[];
let ring: ReturnType<typeof vi.fn<(target: RingTarget) => Promise<Rung>>>;
let forget: ReturnType<typeof vi.fn<(phoneId: string, target: RingTarget) => Promise<void>>>;
let ringer: Ringer;
const after = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1000);
/** Something new waits, as a chat tells it. */
const waits = async (...names: string[]) => { waiting = names; ringer.changed(); await after(3); };

beforeEach(async () => {
  vi.useFakeTimers();
  waiting = ['old'];
  phones = [{ id: 'pixel', target }];
  ring = vi.fn(async (): Promise<Rung> => 'sent');
  forget = vi.fn(async () => undefined);
  ringer = new Ringer({ phones: () => phones, waiting: async () => waiting, ring, forget });
  // What waited before ContextSpace started, or before the phone asked for this, is not news.
  await waits('old');
  await after(300);
  expect(ring).not.toHaveBeenCalled();
});
afterEach(() => { ringer.close(); vi.useRealTimers(); });

it('rings once for something new, after a moment', async () => {
  await waits('old', 'new');
  await after(20);
  expect(ring).not.toHaveBeenCalled();
  await after(15);
  expect(ring.mock.calls).toEqual([[target]]);
  ringer.changed();
  await after(600);
  expect(ring).toHaveBeenCalledTimes(1);
  await waits('old', 'new', 'another');
  await after(35);
  expect(ring).toHaveBeenCalledTimes(2);
});

it('does not ring when the person answered, or saw it in the app', async () => {
  await waits('a');
  await waits();
  await after(300);
  await waits('b');
  await after(5);
  ringer.phoneAsked('pixel');
  await after(300);
  expect(ring).not.toHaveBeenCalled();
});

it('waits while somebody uses the computer, and rings when they went away', async () => {
  await waits('a');
  await after(20);
  ringer.here();
  await after(110);
  expect(ring).not.toHaveBeenCalled();
  await after(15);
  expect(ring).toHaveBeenCalledTimes(1);
});

it('says several things that come close together in few rings', async () => {
  await waits('a', 'b');
  await after(30);
  await waits('a', 'b', 'c');
  await after(35);
  expect(ring).toHaveBeenCalledTimes(1);
  await after(30);
  expect(ring).toHaveBeenCalledTimes(2);
});

it('tries three times when it does not work, and forgets a phone without the app', async () => {
  ring.mockResolvedValue('failed');
  await waits('a');
  await after(900);
  expect(ring).toHaveBeenCalledTimes(3);
  ring.mockResolvedValue('gone');
  await waits('b');
  await after(300);
  expect(ring).toHaveBeenCalledTimes(4);
  expect(forget.mock.calls).toEqual([['pixel', target]]);
});

it('does nothing for phones that did not ask for it', async () => {
  phones = [];
  await waits('a');
  await after(300);
  expect(vi.getTimerCount()).toBe(0);
});
