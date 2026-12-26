/**
 * @module utils/concurrency
 * Small helpers for running async work with a fixed cap on simultaneous tasks.
 */

function clampConcurrency(concurrency: number): number {
  if (!Number.isFinite(concurrency)) return 1;
  return Math.max(1, Math.floor(concurrency));
}

/**
 * Maps `items` with at most `concurrency` `mapper` calls in flight at once.
 * Results keep the input order. On the first rejection, queued items stop
 * starting and the returned promise rejects with that error.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const limit = Math.min(clampConcurrency(concurrency), items.length);
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  let failed = false;

  const worker = async (): Promise<void> => {
    while (!failed) {
      const index = nextIndex;
      if (index >= items.length) return;
      nextIndex += 1;
      try {
        results[index] = await mapper(items[index]!, index);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };

  await Promise.all(Array.from({ length: limit }, () => worker()));
  return results;
}

/**
 * Returns a FIFO runner that lets at most `concurrency` tasks execute at the
 * same time. Slots are always released when a task settles.
 */
export function createConcurrencyLimiter(concurrency: number): <T>(task: () => Promise<T>) => Promise<T> {
  const limit = clampConcurrency(concurrency);
  let active = 0;
  const queue: Array<() => void> = [];

  const runNext = (): void => {
    if (active >= limit || queue.length === 0) return;
    const start = queue.shift()!;
    active += 1;
    start();
  };

  return <T>(task: () => Promise<T>): Promise<T> => new Promise<T>((resolve, reject) => {
    queue.push(() => {
      Promise.resolve()
        .then(task)
        .then(resolve, reject)
        .finally(() => {
          active -= 1;
          runNext();
        });
    });
    runNext();
  });
}
