import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RESOURCE_LOCKS_DIR, resolveBrandHomeDir } from '../../utils/constants.js';
import { TEST_TURN_ENV, TestTurnBusyError, describeWait, runTestsNow, takeTestTurn, testTurnHolder, waitingTestRuns } from './test-turn.js';

let home: string;
let one: string;
let two: string;
let programs: ChildProcess[];

beforeEach(async () => {
  home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ctx-turn-')));
  one = path.join(home, 'one');
  two = path.join(home, 'two');
  programs = [];
  await Promise.all([one, two].map((dir) => fs.mkdir(dir)));
  vi.stubEnv('CONTEXTSPACE_HOME', path.join(home, 'store'));
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  vi.stubEnv(TEST_TURN_ENV, '');
});

afterEach(async () => {
  for (const program of programs) program.kill('SIGKILL');
  vi.unstubAllEnvs();
  await fs.rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const take = (workspacePath: string, more: Partial<Parameters<typeof takeTestTurn>[0]> = {}) =>
  takeTestTurn({ workspacePath, repos: ['api'], ...more });
const locks = () => path.join(resolveBrandHomeDir(), RESOURCE_LOCKS_DIR);
const waitFor = <T>(check: () => Promise<T>) => vi.waitFor(check, { timeout: 5_000 });
const oneWaiting = (workspacePath: string) => waitFor(async () => {
  const runs = await waitingTestRuns(workspacePath);
  expect(runs).toHaveLength(1);
  return runs[0]!;
});

/** Another program that has the turn, holding the same lock as a real one. */
async function otherProgram(tests?: { pid: number; until: number }): Promise<ChildProcess> {
  await fs.mkdir(locks(), { recursive: true });
  const program = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', `
    const db = new (require('node:sqlite').DatabaseSync)(process.argv[1]);
    db.exec('BEGIN EXCLUSIVE');
    require('node:fs').writeFileSync(process.argv[2], JSON.stringify({ pid: process.pid, workspace: 'other', since: new Date().toISOString(), tests: JSON.parse(process.argv[3]) ?? undefined }));
    console.log('has it');
    setInterval(() => db.isOpen, 1000);
  `, path.join(locks(), 'full-tests.db'), path.join(locks(), 'full-tests.json'), JSON.stringify(tests ?? null)], { stdio: ['ignore', 'pipe', 'inherit'] });
  programs.push(program);
  await once(program.stdout!, 'data');
  return program;
}

describe('taking turns with full test runs', () => {
  it('starts the second run only after the first, and says whom it waits for', async () => {
    const first = await take(one);
    expect(first).toMatchObject({ waitedMs: 0 });
    const onWait = vi.fn();
    let started = false;
    const second = take(two, { onWait }).then((turn) => { started = true; return turn; });
    await waitFor(async () => expect(onWait).toHaveBeenCalledWith({ workspace: 'one', since: expect.any(String) }));
    expect(started).toBe(false);
    expect(await waitingTestRuns(two)).toEqual([{ id: expect.any(String), repos: ['api'], since: expect.any(String) }]);
    expect(await waitingTestRuns(one)).toEqual([]);

    await first!.release();
    const turn = await second;
    expect(turn!.waitedMs).toBeGreaterThan(0);
    expect(await testTurnHolder()).toMatchObject({ workspace: 'two' });
    expect(await waitingTestRuns(two)).toEqual([]);
    // An old release does not end the turn of the next one.
    await first!.release();
    await expect(take(one, { waitMs: 0 })).rejects.toThrow(TestTurnBusyError);
    await turn!.release();
    expect(await testTurnHolder()).toBeNull();
  });

  it('starts only the run "Run now" was pressed for, without taking the turn from the other', async () => {
    const first = await take(one);
    const second = take(two, { repos: ['web'] });
    const run = await oneWaiting(two);
    let thirdStarted = false;
    const third = take(two, { repos: ['docs'] }).then((turn) => { thirdStarted = true; return turn; });
    await waitFor(async () => expect(await waitingTestRuns(two)).toHaveLength(2));
    expect(await runTestsNow(one, run.id)).toBe(false);
    expect(await runTestsNow(two, run.id)).toBe(true);
    await (await second)!.release();
    expect(await testTurnHolder()).toMatchObject({ workspace: 'one' });
    expect(await runTestsNow(two, run.id)).toBe(false);
    expect(await waitingTestRuns(two)).toMatchObject([{ repos: ['docs'] }]);
    expect(thirdStarted).toBe(false);
    await first!.release();
    await (await third)!.release();
  });

  it('counts a run that "Run now" started: the next one waits for it too', async () => {
    const first = await take(one);
    const second = take(two);
    await runTestsNow(two, (await oneWaiting(two)).id);
    const beside = await second;
    await first!.release();
    expect(await testTurnHolder()).toMatchObject({ workspace: 'two' });
    await expect(take(one, { waitMs: 700 })).rejects.toThrow('"two" is running its tests');
    await beside!.release();
    await (await take(one, { waitMs: 0 }))!.release();
  });

  it('is not held up by what a finished "Run now" run left behind', async () => {
    const beside = path.join(locks(), 'full-tests.beside');
    await fs.mkdir(beside, { recursive: true });
    // The program that started it is still on, as a tool server is, but its tests are over.
    await fs.writeFile(path.join(beside, 'left.db'), '');
    await fs.writeFile(path.join(beside, 'left.json'), JSON.stringify({ pid: process.pid, workspace: 'two', since: new Date().toISOString(), tests: { pid: 2 ** 30, until: Date.now() - 1 } }));
    await fs.writeFile(path.join(beside, 'only-a-note.json'), JSON.stringify({ pid: process.pid, workspace: 'two', since: new Date().toISOString() }));
    await (await take(one, { waitMs: 0 }))!.release();
    expect(await fs.readdir(beside)).toEqual(['only-a-note.json']);
  });

  it('does not name a run that ended but left its note', async () => {
    await (await take(one))!.release();
    await fs.writeFile(path.join(locks(), 'full-tests.json'), JSON.stringify({ pid: process.pid, workspace: 'one', since: new Date().toISOString() }));
    expect(await testTurnHolder()).toBeNull();
  });

  it('still counts a "Run now" run whose note was lost', async () => {
    const first = await take(one);
    const second = take(two);
    await runTestsNow(two, (await oneWaiting(two)).id);
    const turn = await second;
    const beside = path.join(locks(), 'full-tests.beside');
    for (const name of (await fs.readdir(beside)).filter((entry) => entry.endsWith('.json'))) await fs.rm(path.join(beside, name));
    await first!.release();
    await expect(take(one, { waitMs: 700 })).rejects.toThrow(TestTurnBusyError);
    await turn!.release();
    expect(await fs.readdir(beside)).toEqual([]);
    await (await take(one, { waitMs: 0 }))!.release();
  });

  it('does not start a "Run now" run that others could not see, and offers the button again', async () => {
    const beside = path.join(locks(), 'full-tests.beside');
    const first = await take(one);
    await fs.writeFile(beside, 'in the way');
    let started = false;
    const second = take(two).then((turn) => { started = true; return turn; });
    const { id } = await oneWaiting(two);
    expect(await runTestsNow(two, id)).toBe(true);
    expect(await waitingTestRuns(two)).toEqual([]);
    expect((await oneWaiting(two)).id).toBe(id);
    expect(started).toBe(false);
    await fs.rm(beside);
    expect(await runTestsNow(two, id)).toBe(true);
    await (await second)!.release();
    await first!.release();
  });

  it('lets the run that waited longest go first, but not one that never answers', async () => {
    const first = await take(one);
    const order: string[] = [];
    const run = async (name: string) => { const turn = await take(two, { repos: [name] }); order.push(name); await turn!.release(); };
    const runs = [];
    for (const name of ['a', 'b', 'c']) {
      runs.push(run(name));
      await waitFor(async () => expect(await waitingTestRuns(two)).toHaveLength(runs.length));
    }
    await first!.release();
    await expect(take(one, { waitMs: 0 })).rejects.toThrow(TestTurnBusyError);
    await Promise.all(runs);
    expect(order).toEqual(['a', 'b', 'c']);

    // A suspended program: alive, with a note, and never asking for the turn.
    await fs.writeFile(path.join(locks(), 'full-tests.waiting', 'old.json'), JSON.stringify({ pid: process.pid, workspacePath: one, repos: ['x'], since: '2020-01-01T00:00:00.000Z' }));
    await (await take(two, { waitMs: 10_000 }))!.release();
  });

  it('keeps waiting when its note is gone: only "Run now" lets it past', async () => {
    const first = await take(one);
    const second = take(two, { waitMs: 1_500 });
    const run = await oneWaiting(two);
    await fs.rm(path.join(locks(), 'full-tests.waiting', `${run.id}.json`));
    await expect(second).rejects.toThrow(TestTurnBusyError);
    await first!.release();
  });

  it('gives up after the given time, says why, and leaves nothing behind', async () => {
    const first = await take(one);
    const error = await take(two, { waitMs: 600 }).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(TestTurnBusyError);
    expect((error as Error).message).toContain('"one" is running its tests');
    expect(await fs.readdir(path.join(locks(), 'full-tests.waiting'))).toEqual([]);
    await first!.release();
  });

  it('lets one of several take over when the program that had the turn is killed', async () => {
    const program = await otherProgram();
    let running = 0;
    let most = 0;
    const runs = [one, two, one, two].map(async (workspacePath) => {
      const turn = await take(workspacePath);
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 50));
      running--;
      await turn!.release();
    });
    await oneWaiting(one).catch(() => {});
    expect(running).toBe(0);
    program.kill('SIGKILL');
    await Promise.all(runs);
    expect(most).toBe(1);
  });

  it.skipIf(process.platform === 'win32')('does not take the turn from a suspended program', async () => {
    const program = await otherProgram();
    program.kill('SIGSTOP');
    const old = new Date(Date.now() - 60 * 60_000);
    for (const name of ['full-tests.json', 'full-tests.db']) await fs.utimes(path.join(locks(), name), old, old);
    await expect(take(two, { waitMs: 700 })).rejects.toThrow('"other" is running its tests');
  });

  it('waits for tests that go on after the program that started them was killed, up to their time limit', async () => {
    const tests = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    programs.push(tests);
    const program = await otherProgram({ pid: tests.pid!, until: Date.now() + 60_000 });
    program.kill('SIGKILL');
    await once(program, 'exit');
    await expect(take(two, { waitMs: 700 })).rejects.toThrow('"other" is running its tests');
    tests.kill('SIGKILL');
    await once(tests, 'exit');
    await (await take(two, { waitMs: 2_000 }))!.release();

    // Its number may belong to another program by now.
    await fs.writeFile(path.join(locks(), 'full-tests.json'), JSON.stringify({ pid: 2 ** 30, workspace: 'other', since: '', tests: { pid: process.pid, until: Date.now() - 1 } }));
    await (await take(two, { waitMs: 0 }))!.release();
  });

  it('does not wait for the run it is part of', async () => {
    const first = await take(one);
    vi.stubEnv(TEST_TURN_ENV, 'held');
    expect(await take(two)).toBeUndefined();
    await first!.release();
  });

  it('runs without a turn when the folder cannot be written, as in an agent\'s sandbox', async () => {
    await fs.writeFile(path.join(home, 'a-file'), '');
    for (const name of ['CONTEXTSPACE_HOME', 'HOME', 'USERPROFILE']) vi.stubEnv(name, path.join(home, 'a-file'));
    expect(await take(one)).toBeUndefined();
  });

  it('names the workspace it waits for, and how long that has taken', () => {
    expect(describeWait({ workspace: 'board', since: new Date(Date.now() - 185_000).toISOString() })).toBe('"board" is running its tests (3 min so far).');
    expect(describeWait(null)).toBe('Another workspace is running its tests.');
  });
});
