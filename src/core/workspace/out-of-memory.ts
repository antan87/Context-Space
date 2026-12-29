/**
 * @module core/workspace/out-of-memory
 * Tells a test run the system stopped for lack of memory from one whose tests failed.
 */
import * as fs from 'node:fs/promises';

/** How many processes Linux has killed for lack of memory since it started. Null on other systems. */
export async function outOfMemoryKills(): Promise<number | null> {
  try {
    const count = /^oom_kill (\d+)$/m.exec(String(await fs.readFile('/proc/vmstat', 'utf8')))?.[1];
    return count === undefined ? null : Number(count);
  } catch {
    return null;
  }
}

/**
 * What to say about a failed run besides its output. Only the system's own count is a sign of too little memory, and it
 * counts the whole computer, so this says "probably". SIGKILL alone (137 from a shell) can also be a person's doing.
 */
export async function explainStoppedRun(
  result: { exitCode?: number; signal?: string; timedOut?: boolean },
  killsBefore: number | null,
): Promise<{ outOfMemory?: true; error?: string }> {
  if (result.timedOut || result.exitCode === 0) return {};
  const killsNow = killsBefore === null ? null : await outOfMemoryKills();
  // npm and Vitest answer with an ordinary failure when only one of their workers was killed.
  if (killsBefore !== null && killsNow !== null && killsNow > killsBefore) {
    return {
      outOfMemory: true,
      error: 'This computer probably ran out of memory while the tests ran, so a failure here may not be a real one. Run only the test files you need, or try again when less is running.',
    };
  }
  if (result.signal === 'SIGKILL' || result.exitCode === 137) {
    return { error: 'The tests were stopped from outside before they finished (SIGKILL), so this does not say that a test failed.' };
  }
  return {};
}
