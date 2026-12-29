import * as fs from 'node:fs/promises';
import { expect, it, vi } from 'vitest';
import { explainStoppedRun, outOfMemoryKills } from './out-of-memory.js';

vi.mock('node:fs/promises');

it('blames memory only when the system counted a kill during the run', async () => {
  vi.mocked(fs.readFile).mockResolvedValue('pgfault 9\noom_kill 4\n');
  expect(await outOfMemoryKills()).toBe(4);
  expect(await explainStoppedRun({ signal: 'SIGKILL' }, 3)).toMatchObject({ outOfMemory: true });
  // One worker was killed: npm only says that it failed.
  expect(await explainStoppedRun({ exitCode: 1 }, 3)).toMatchObject({ outOfMemory: true });
  expect(await explainStoppedRun({ exitCode: 1 }, 4)).toEqual({});
  expect(await explainStoppedRun({ exitCode: 0 }, 3)).toEqual({});
  expect(await explainStoppedRun({ timedOut: true, signal: 'SIGKILL' }, 3)).toEqual({});
});

it('says only that a run was stopped when a person may have done it, or nothing counts', async () => {
  vi.mocked(fs.readFile).mockResolvedValue('oom_kill 4\n');
  for (const result of [{ signal: 'SIGKILL' }, { exitCode: 137 }]) {
    expect(await explainStoppedRun(result, 4)).toEqual({ error: expect.stringContaining('stopped from outside') });
  }
  vi.mocked(fs.readFile).mockRejectedValue(new Error('ENOENT'));
  expect(await outOfMemoryKills()).toBeNull();
  expect(await explainStoppedRun({ exitCode: 1 }, null)).toEqual({});
  expect(await explainStoppedRun({ exitCode: 137 }, null)).not.toHaveProperty('outOfMemory');
});
