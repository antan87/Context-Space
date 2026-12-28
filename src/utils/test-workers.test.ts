import { expect, it } from 'vitest';
import { testWorkerLimit } from './test-workers.js';

const GB = 2 ** 30;

it('limits test workers to what the memory holds', () => {
  expect(testWorkerLimit({}, 14.9 * GB, 8)).toEqual({ VITEST_MAX_WORKERS: '2' });
  expect(testWorkerLimit({}, 4 * GB, 8)).toEqual({ VITEST_MAX_WORKERS: '1' });
});

it('adds nothing when memory is no reason to, or when the person set a limit', () => {
  expect(testWorkerLimit({}, 64 * GB, 8)).toEqual({});
  expect(testWorkerLimit({ VITEST_MAX_WORKERS: '6' }, 8 * GB, 8)).toEqual({});
});
