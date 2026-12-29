/**
 * @module utils/test-workers
 * How many test workers an agent's runs may start. Vitest takes one per CPU thread, which needs more memory than a
 * computer with many threads and little memory has.
 */
import * as os from 'node:os';

const GB_PER_WORKER = 6;

/** The environment to add for an agent: empty when the person set a limit, or when memory is no reason for one. */
export function testWorkerLimit(
  env: NodeJS.ProcessEnv = process.env,
  memoryBytes: number = os.totalmem(),
  threads: number = os.availableParallelism(),
): { VITEST_MAX_WORKERS?: string } {
  if (env.VITEST_MAX_WORKERS) return {};
  const workers = Math.max(1, Math.floor(memoryBytes / 2 ** 30 / GB_PER_WORKER));
  return workers < threads - 1 ? { VITEST_MAX_WORKERS: String(workers) } : {};
}
