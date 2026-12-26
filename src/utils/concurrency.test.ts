import { describe, expect, it } from 'vitest';
import { createConcurrencyLimiter, mapWithConcurrency } from './concurrency.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('mapWithConcurrency', () => {
  it('returns an empty array immediately for empty input', async () => {
    let calls = 0;
    const result = await mapWithConcurrency([], 4, async () => {
      calls += 1;
      return 1;
    });
    expect(result).toEqual([]);
    expect(calls).toBe(0);
  });

  it('preserves input order even when items finish out of order', async () => {
    const items = [0, 1, 2, 3, 4];
    const delays = [40, 5, 25, 1, 15];
    const result = await mapWithConcurrency(items, 3, async (item, index) => {
      await new Promise((resolve) => setTimeout(resolve, delays[index]!));
      return item * 10;
    });
    expect(result).toEqual([0, 10, 20, 30, 40]);
  });

  it('never exceeds the concurrency limit', async () => {
    let active = 0;
    let peak = 0;
    const items = Array.from({ length: 15 }, (_, index) => index);
    await mapWithConcurrency(items, 3, async (item) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;
      return item;
    });
    expect(peak).toBe(3);
  });

  it('handles limit larger than item count and clamps limit below 1 to 1', async () => {
    const high = await mapWithConcurrency([1, 2], 10, async (x) => x + 1);
    expect(high).toEqual([2, 3]);

    let active = 0;
    let peak = 0;
    const low = await mapWithConcurrency([1, 2, 3], 0, async (x) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return x;
    });
    expect(low).toEqual([1, 2, 3]);
    expect(peak).toBe(1);
  });

  it('rejects on the first error and stops starting queued items', async () => {
    const started: number[] = [];
    const gate0 = deferred<number>();
    const gate1 = deferred<number>();

    const run = mapWithConcurrency([0, 1, 2, 3, 4], 2, async (item) => {
      started.push(item);
      if (item === 0) return gate0.promise;
      if (item === 1) return gate1.promise;
      return item;
    });

    await Promise.resolve();
    expect(started).toEqual([0, 1]);

    gate1.reject(new Error('boom'));
    await expect(run).rejects.toThrow('boom');
    gate0.resolve(0);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(started).toEqual([0, 1]);
  });
});

describe('createConcurrencyLimiter', () => {
  it('runs queued tasks FIFO, respects the limit, and releases slots on error', async () => {
    const limit = createConcurrencyLimiter(2);
    const order: string[] = [];
    let active = 0;
    let peak = 0;
    const first = deferred<void>();
    const second = deferred<void>();

    const p1 = limit(async () => {
      order.push('start:1');
      active += 1;
      peak = Math.max(peak, active);
      try {
        await first.promise;
        throw new Error('task-1-failed');
      } finally {
        active -= 1;
        order.push('end:1');
      }
    });
    const p2 = limit(async () => {
      order.push('start:2');
      active += 1;
      peak = Math.max(peak, active);
      try {
        await second.promise;
        return 'ok-2';
      } finally {
        active -= 1;
        order.push('end:2');
      }
    });
    const p3 = limit(async () => {
      order.push('start:3');
      active += 1;
      peak = Math.max(peak, active);
      active -= 1;
      return 'ok-3';
    });
    const p4 = limit(async () => {
      order.push('start:4');
      active += 1;
      peak = Math.max(peak, active);
      active -= 1;
      return 'ok-4';
    });

    await Promise.resolve();
    await Promise.resolve();
    expect(order).toEqual(['start:1', 'start:2']);

    first.resolve();
    await expect(p1).rejects.toThrow('task-1-failed');
    second.resolve();
    await expect(p2).resolves.toBe('ok-2');
    await expect(p3).resolves.toBe('ok-3');
    await expect(p4).resolves.toBe('ok-4');

    expect(peak).toBe(2);
    expect(order.indexOf('start:3')).toBeLessThan(order.indexOf('start:4'));
  });
});
