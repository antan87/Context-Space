/**
 * @module core/workspace/test-turn
 * Full test runs take turns on this computer. The turn is an exclusive SQLite transaction on an empty database in the
 * ContextSpace home folder, so the operating system holds it: it ends when the program ends, however that happens, and
 * nobody can take it from a program that is only suspended. A run that "Run now" starts holds such a lock of its own.
 * Beside them lie notes, which decide nothing about a lock: who has it, who waits, and for whom "Run now" was pressed.
 */
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { TestTurnHolder, WaitingTestRun } from '../../shared/test-turn.js';
import { RESOURCE_LOCKS_DIR, resolveBrandHomeDir } from '../../utils/constants.js';
import { delay, isPidAlive } from '../../utils/locks.js';

/** Set for the test command of a run that has the turn. */
export const TEST_TURN_ENV = 'CTXSPACE_TEST_TURN';

const RETRY_MS = 500;
const SQLITE_BUSY = 5;
const RUN_NOW = '.run-now';
/** How often a run lets an earlier one go first before it takes a free turn itself: the earlier one may be suspended. */
const MAX_YIELDS = 6;

export interface TestTurn {
  waitedMs: number;
  /** Notes the test program, so that nobody starts beside it when only this program is killed. */
  testsStarted: (pid: number, limitMs: number) => Promise<void>;
  release: () => Promise<void>;
}

export interface TestTurnOptions {
  workspacePath: string;
  repos: string[];
  /** How long to wait. Without it, as long as it takes. */
  waitMs?: number;
  /** Hears once that the run waits, and for whom. */
  onWait?: (holder: TestTurnHolder | null) => void;
}

export class TestTurnBusyError extends Error {}

interface HolderNote extends TestTurnHolder {
  pid: number;
  /** The test program, and when it is over its time limit: after that its number may belong to another program. */
  tests?: { pid: number; until: number };
}

interface WaitingNote extends Omit<WaitingTestRun, 'id'> {
  pid: number;
  workspacePath: string;
}

const files = () => {
  const dir = path.join(resolveBrandHomeDir(), RESOURCE_LOCKS_DIR);
  return { lock: path.join(dir, 'full-tests.db'), holder: path.join(dir, 'full-tests.json'), waiting: path.join(dir, 'full-tests.waiting'), beside: path.join(dir, 'full-tests.beside') };
};

async function readNote<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

/** A reader never sees half a note. */
async function writeNote(file: string, note: object): Promise<void> {
  const draft = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(draft, JSON.stringify(note), { mode: 0o600 });
    await fs.rename(draft, file);
  } catch {
    // Without the note the turn still holds; others only cannot say who has it.
    await remove(draft);
  }
}

const remove = (file: string) => fs.rm(file, { force: true }).catch(() => {});
const exists = (file: string) => fs.access(file).then(() => true, () => false);
/** The same folder can be named through a link. */
const sameName = (workspacePath: string) => fs.realpath(workspacePath).catch(() => path.resolve(workspacePath));
const testsStillRun = (note: HolderNote | null) => Boolean(note?.tests && Date.now() < note.tests.until && isPidAlive(note.tests.pid));

const isOn = (note: HolderNote | null) => Boolean(note && (isPidAlive(note.pid) || testsStillRun(note)));

/**
 * A run that "Run now" started without the turn, while it is still on. Each holds a lock of its own, so a note that was
 * left behind stops nobody, and a run whose note was lost still counts.
 */
async function runBeside(): Promise<TestTurnHolder | null> {
  const dir = files().beside;
  for (const name of (await fs.readdir(dir).catch(() => [] as string[])).filter((entry) => entry.endsWith('.db'))) {
    const file = path.join(dir, name);
    const noteFile = file.replace(/\.db$/, '.json');
    // Opening a file that has just been removed would make it again.
    if (!await exists(file)) continue;
    const db = await tryLock(file);
    const note = await readNote<HolderNote>(noteFile);
    if (db === 'busy' || testsStillRun(note)) {
      if (typeof db !== 'string') db.close();
      return note ?? { workspace: 'Another workspace', since: new Date().toISOString() };
    }
    if (db === 'unavailable') continue;
    // Removed while locked: a run that is just starting then sees that its file is gone, and makes it again.
    await Promise.all([remove(file), remove(noteFile)]);
    db.close();
    // Windows removes no open file, so there it has to go now. A run that has just opened it keeps it there.
    if (process.platform === 'win32') await remove(file);
  }
  return null;
}

/** The lock of a run that starts beside the others. A string when it has none, and then it must not start. */
async function lockBeside(file: string): Promise<DatabaseSync | 'busy' | 'unavailable'> {
  if (!await fs.mkdir(path.dirname(file), { recursive: true }).then(() => true, () => false)) return 'unavailable';
  const db = await tryLock(file);
  if (typeof db === 'string' || await exists(file)) return db;
  db.close();
  return 'busy';
}

/** The run others wait for: the one that has the turn, else one that "Run now" started. */
export async function testTurnHolder(): Promise<TestTurnHolder | null> {
  const { lock, holder } = files();
  const db = await tryLock(lock);
  const left = await readNote<HolderNote>(holder);
  // A free lock means that the note was left behind, also when the program that wrote it is still on.
  const on = typeof db === 'string' ? isOn(left) : testsStillRun(left);
  if (typeof db !== 'string') db.close();
  const note = on ? left : await runBeside();
  return note && { workspace: note.workspace, since: note.since };
}

/** Whether a run of any workspace has waited since before this time. */
async function someoneWaitsLonger(since: string): Promise<boolean> {
  const dir = files().waiting;
  for (const name of (await fs.readdir(dir).catch(() => [] as string[])).filter((entry) => entry.endsWith('.json'))) {
    const note = await readNote<WaitingNote>(path.join(dir, name));
    if (note && note.since < since && isPidAlive(note.pid)) return true;
  }
  return false;
}

/** The runs of one workspace that wait. Notes of programs that ended are cleared away. */
export async function waitingTestRuns(workspacePath: string): Promise<WaitingTestRun[]> {
  const dir = files().waiting;
  const wanted = await sameName(workspacePath);
  const names = await fs.readdir(dir).catch(() => [] as string[]);
  const waiting: WaitingTestRun[] = [];
  for (const name of names.filter((entry) => entry.endsWith('.json'))) {
    const id = path.basename(name, '.json');
    const note = await readNote<WaitingNote>(path.join(dir, name));
    if (!note) continue;
    if (!isPidAlive(note.pid)) await Promise.all([remove(path.join(dir, name)), remove(path.join(dir, id + RUN_NOW))]);
    else if (note.workspacePath === wanted && !names.includes(id + RUN_NOW)) waiting.push({ id, repos: note.repos, since: note.since });
  }
  // Pressed just as the run started by itself.
  await Promise.all(names.filter((entry) => entry.endsWith(RUN_NOW) && !names.includes(entry.replace(RUN_NOW, '.json')))
    .map((entry) => remove(path.join(dir, entry))));
  return waiting.sort((a, b) => a.since.localeCompare(b.since));
}

/** Asks one waiting run to start beside the one that has the turn. False when it no longer waits. */
export async function runTestsNow(workspacePath: string, id: string): Promise<boolean> {
  if (!(await waitingTestRuns(workspacePath)).some((run) => run.id === id)) return false;
  await fs.writeFile(path.join(files().waiting, id + RUN_NOW), '');
  return true;
}

export function describeWait(holder: TestTurnHolder | null): string {
  if (!holder) return 'Another workspace is running its tests.';
  const minutes = Math.floor((Date.now() - Date.parse(holder.since)) / 60_000);
  return `"${holder.workspace}" is running its tests (${minutes > 0 ? `${minutes} min so far` : 'just started'}).`;
}

/** The open transaction, or why there is none: another program has it, or this one cannot use the folder. */
async function tryLock(file: string): Promise<DatabaseSync | 'busy' | 'unavailable'> {
  let db: DatabaseSync | undefined;
  try {
    const { DatabaseSync } = await import('node:sqlite');
    db = new DatabaseSync(file, { timeout: 0 });
    db.exec('BEGIN EXCLUSIVE');
    return db;
  } catch (error) {
    db?.close();
    // The low byte is the kind of error, the rest says more about it.
    return ((error as { errcode?: number }).errcode ?? 0) % 256 === SQLITE_BUSY ? 'busy' : 'unavailable';
  }
}

/** Waits until no other full run is on. Undefined when the run is already part of one, or cannot take turns. */
export async function takeTestTurn(options: TestTurnOptions): Promise<TestTurn | undefined> {
  if (process.env[TEST_TURN_ENV]) return undefined;
  const { lock, holder, waiting, beside } = files();
  // Some agents run in a sandbox that cannot write here. Their tests run without a turn, as they always did.
  if (!await fs.mkdir(waiting, { recursive: true }).then(() => true, () => false)) return undefined;

  const workspacePath = await sameName(options.workspacePath);
  const startedAt = Date.now();
  const waitingFile = path.join(waiting, `${randomUUID()}.json`);
  const runNowFile = waitingFile.replace(/\.json$/, RUN_NOW);
  let waits = false;
  const since = new Date(startedAt).toISOString();
  let yields = 0;
  /** The turn of a run that is on, noted in this file until it ends. */
  const begin = async (file: string, end: () => unknown): Promise<TestTurn> => {
    const note: HolderNote = { pid: process.pid, workspace: path.basename(workspacePath), since: new Date().toISOString() };
    let ended = false;
    await writeNote(file, note);
    return {
      waitedMs: waitedMs(),
      testsStarted: (pid, limitMs) => writeNote(file, { ...note, tests: { pid, until: Date.now() + limitMs } }),
      release: async () => {
        if (ended) return;
        ended = true;
        await remove(file);
        await end();
      },
    };
  };
  const waitedMs = () => (waits ? Date.now() - startedAt : 0);
  try {
    for (;;) {
      const db = await tryLock(lock);
      // Only at the first attempt: a run that already waits for another must not start because of a passing error.
      if (db === 'unavailable' && !waits) return undefined;
      if (typeof db !== 'string') {
        // Free, but tests may go on: of a program that was killed, or of a run that "Run now" started.
        if (!testsStillRun(await readNote<HolderNote>(holder)) && !await runBeside()) {
          if (yields >= MAX_YIELDS || !await someoneWaitsLonger(since)) return await begin(holder, () => db.close());
          yields++;
        }
        db.close();
      } else yields = 0;
      if (!waits) {
        waits = true;
        await writeNote(waitingFile, { pid: process.pid, workspacePath, repos: options.repos, since } satisfies WaitingNote);
        options.onWait?.(await testTurnHolder());
      }
      if (await exists(runNowFile)) {
        const leaseFile = path.join(beside, path.basename(waitingFile, '.json') + '.db');
        const lease = await lockBeside(leaseFile);
        if (typeof lease !== 'string') {
          return await begin(leaseFile.replace(/\.db$/, '.json'), () => { lease.close(); return remove(leaseFile); });
        }
        // Nobody would know of the run, so it does not start. The app shows it as waiting again, with its button.
        if (lease === 'unavailable') await remove(runNowFile);
      }
      if (options.waitMs !== undefined && Date.now() - startedAt >= options.waitMs) {
        throw new TestTurnBusyError(
          `The tests did not start: ${describeWait(await testTurnHolder())} Full test runs take turns so this computer does not run out of memory. `
          + 'Go on with other work and try again later, run only the test files you need, or run `ctxspace verify` in a terminal: it waits for its turn.',
        );
      }
      await delay(RETRY_MS);
    }
  } finally {
    if (waits) await Promise.all([remove(waitingFile), remove(runNowFile)]);
  }
}
