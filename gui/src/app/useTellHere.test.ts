import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { tellWhenHere } from './useTellHere.js';

const pane = new EventTarget();
const tell = vi.fn<() => Promise<boolean>>();
let stop: () => void;
const press = async (minutesLater: number) => {
  await vi.advanceTimersByTimeAsync(minutesLater * 60_000);
  pane.dispatchEvent(new Event('keydown'));
  await vi.advanceTimersByTimeAsync(0);
};
beforeEach(() => { vi.useFakeTimers({ now: 1_000_000 }); tell.mockReset(); stop = tellWhenHere(pane, tell); });
afterEach(() => { stop(); vi.useRealTimers(); });

it('tells once a minute while the person does something and a phone can be rung', async () => {
  tell.mockResolvedValue(true);
  await vi.advanceTimersByTimeAsync(300_000);
  expect(tell).not.toHaveBeenCalled();
  await press(0);
  await press(0.5);
  expect(tell).toHaveBeenCalledTimes(1);
  await press(1);
  expect(tell).toHaveBeenCalledTimes(2);
  stop();
  await press(5);
  expect(tell).toHaveBeenCalledTimes(2);
});

it.each([['there is no such phone', async () => false], ['it cannot be told', async () => { throw new Error('No'); }]])('hardly asks when %s', async (_why, answer) => {
  tell.mockImplementation(answer);
  await press(0);
  await press(5);
  expect(tell).toHaveBeenCalledTimes(1);
  await press(6);
  expect(tell).toHaveBeenCalledTimes(2);
});
