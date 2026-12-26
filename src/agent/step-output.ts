/**
 * @module agent/step-output
 * What the commands of a chat wrote. The chat itself is resent and saved with every change, so a step in it only says
 * that there is output, and the text is kept here: the last part of it, in a file per step beside the workspace's chats.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import type { StepOutput } from './conversation-types.js';

/** A result or an error is at the end, so that is the part that is kept. */
export const MAX_STEP_OUTPUT = 64_000;
const SAVE_AFTER_MS = 1_000;
const ENTRY_ID = /^[\w-]{1,64}$/;

interface Kept extends StepOutput {
  cwd: string;
  version: number;
  timer?: ReturnType<typeof setTimeout>;
}

/** Output as a terminal would have left it: without colours, and a line that was written over shows its last text. */
export function readableOutput({ text, cut }: StepOutput): StepOutput {
  const whole = cut ? text.slice(text.indexOf('\n') + 1) : text;
  const lines = stripVTControlCharacters(whole).split('\n').map((line) => {
    const written = line.replace(/\r+$/, '');
    return written.slice(written.lastIndexOf('\r') + 1);
  });
  return { text: lines.join('\n').trimEnd(), cut };
}

export class StepOutputs {
  /** Only what is not in its file yet; without a folder, everything. */
  private readonly kept = new Map<string, Kept>();
  private readonly inFlight = new Map<string, { cwd: string; promise: Promise<void> }>();
  private readonly cwdEpoch = new Map<string, number>();
  private readonly entryEpoch = new Map<string, number>();
  private nextVersion = 0;

  constructor(private readonly folder: (cwd: string) => string | undefined) {}

  /** Adds what a step wrote, or puts it in place of what was there. */
  write(cwd: string, entryId: string, text: string, replaces: boolean): void {
    if (!ENTRY_ID.test(entryId)) return;
    const known = this.kept.get(entryId);
    const before = replaces ? undefined : known ?? this.saved(cwd, entryId);
    const all = (before?.text ?? '') + text;
    const next: Kept = {
      cwd,
      version: ++this.nextVersion,
      text: all.slice(-MAX_STEP_OUTPUT),
      cut: Boolean(before?.cut) || all.length > MAX_STEP_OUTPUT,
      ...(known?.timer ? { timer: known.timer } : {}),
    };
    this.kept.set(entryId, next);
    if (this.folder(cwd)) {
      next.timer ??= setTimeout(() => {
        void this.saveAsync(entryId);
      }, SAVE_AFTER_MS).unref();
    }
  }

  read(cwd: string, entryId: string): StepOutput | null {
    if (!ENTRY_ID.test(entryId)) return null;
    const kept = this.kept.get(entryId);
    const found = kept ? (kept.cwd === cwd ? kept : null) : this.saved(cwd, entryId);
    return found && readableOutput(found);
  }

  /** Saves what still waits synchronously (used by sync callers/tests). */
  saveAll(): void {
    for (const id of [...this.kept.keys()]) this.save(id);
  }

  /** Saves pending outputs asynchronously and waits for in-flight saves (bounded on unwritable disks). */
  async flush(cwd?: string): Promise<void> {
    const attemptedVersion = new Map<string, number>();
    for (;;) {
      const triggered: Promise<void>[] = [];
      for (const [id, kept] of [...this.kept.entries()]) {
        if (cwd !== undefined && kept.cwd !== cwd) continue;
        if (!this.folder(kept.cwd)) continue;
        if (attemptedVersion.get(id) === kept.version) continue;
        attemptedVersion.set(id, kept.version);
        triggered.push(this.saveAsync(id));
      }
      for (const flight of this.inFlight.values()) {
        if (cwd !== undefined && flight.cwd !== cwd) continue;
        if (!triggered.includes(flight.promise)) triggered.push(flight.promise);
      }
      if (triggered.length === 0) break;
      await Promise.allSettled(triggered);
      const hasMore = [...this.kept.entries()].some(
        ([id, kept]) => (cwd === undefined || kept.cwd === cwd)
          && Boolean(this.folder(kept.cwd))
          && attemptedVersion.get(id) !== kept.version,
      );
      if (!hasMore) {
        const remaining = [...this.inFlight.values()]
          .filter((flight) => cwd === undefined || flight.cwd === cwd)
          .map((flight) => flight.promise);
        if (remaining.length === 0) break;
        await Promise.allSettled(remaining);
      }
    }
  }

  /** The workspace's chats are removed, and their files with them. */
  forget(cwd: string): void {
    this.cwdEpoch.set(cwd, (this.cwdEpoch.get(cwd) ?? 0) + 1);
    for (const [id, kept] of this.kept) {
      if (kept.cwd !== cwd) continue;
      clearTimeout(kept.timer);
      this.kept.delete(id);
    }
  }

  private saveAsync(entryId: string): Promise<void> {
    const previous = this.inFlight.get(entryId);
    const cwd = this.kept.get(entryId)?.cwd ?? previous?.cwd;
    if (cwd === undefined) return Promise.resolve();
    const task = (previous ? previous.promise.catch(() => {}) : Promise.resolve())
      .then(() => this.persistEntry(entryId));
    this.inFlight.set(entryId, { cwd, promise: task });
    void task.finally(() => {
      if (this.inFlight.get(entryId)?.promise === task) {
        this.inFlight.delete(entryId);
      }
    });
    return task;
  }

  private async persistEntry(entryId: string): Promise<void> {
    const kept = this.kept.get(entryId);
    const folder = kept && this.folder(kept.cwd);
    if (!kept || !folder) return;
    clearTimeout(kept.timer);
    delete kept.timer;
    const { cwd, text, cut, version } = kept;
    const epoch = this.cwdEpoch.get(cwd) ?? 0;
    const eEpoch = this.entryEpoch.get(entryId) ?? 0;
    const file = join(folder, `${entryId}.json`);
    const tmp = `${file}.${randomUUID()}.tmp`;
    try {
      await fsPromises.mkdir(folder, { recursive: true, mode: 0o700 });
      if ((this.cwdEpoch.get(cwd) ?? 0) !== epoch || (this.entryEpoch.get(entryId) ?? 0) !== eEpoch) return;
      await fsPromises.writeFile(tmp, JSON.stringify({ text, cut }), { mode: 0o600 });
      if ((this.cwdEpoch.get(cwd) ?? 0) !== epoch || (this.entryEpoch.get(entryId) ?? 0) !== eEpoch) {
        await fsPromises.rm(tmp, { force: true }).catch(() => {});
        return;
      }
      await fsPromises.rename(tmp, file);
      const current = this.kept.get(entryId);
      if (current?.version === version) {
        this.kept.delete(entryId);
      } else if (current && !current.timer && this.folder(current.cwd)) {
        current.timer = setTimeout(() => {
          void this.saveAsync(entryId);
        }, SAVE_AFTER_MS).unref();
      }
    } catch {
      await fsPromises.rm(tmp, { force: true }).catch(() => {});
      // It stays in memory, and the next output tries again: a full disk must not stop the agent.
    }
  }

  private save(entryId: string): void {
    const kept = this.kept.get(entryId);
    const folder = kept && this.folder(kept.cwd);
    if (!kept || !folder) return;
    clearTimeout(kept.timer);
    delete kept.timer;
    const expectedEntryEpoch = (this.entryEpoch.get(entryId) ?? 0) + 1;
    this.entryEpoch.set(entryId, expectedEntryEpoch);
    const expectedCwdEpoch = this.cwdEpoch.get(kept.cwd) ?? 0;
    const active = this.inFlight.get(entryId)?.promise;
    const file = join(folder, `${entryId}.json`);
    const payload = JSON.stringify({ text: kept.text, cut: kept.cut });
    try {
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      writeFileSync(`${file}.tmp`, payload, { mode: 0o600 });
      renameSync(`${file}.tmp`, file);
      this.kept.delete(entryId);
      if (active) {
        void active.catch(() => {}).then(() => {
          if ((this.cwdEpoch.get(kept.cwd) ?? 0) !== expectedCwdEpoch) return;
          if ((this.entryEpoch.get(entryId) ?? 0) !== expectedEntryEpoch) return;
          try {
            if (readFileSync(file, 'utf8') !== payload) {
              mkdirSync(folder, { recursive: true, mode: 0o700 });
              writeFileSync(`${file}.tmp`, payload, { mode: 0o600 });
              renameSync(`${file}.tmp`, file);
            }
          } catch {}
        });
      }
    } catch {
      // It stays in memory, and the next output tries again: a full disk must not stop the agent.
    }
  }

  private saved(cwd: string, entryId: string): StepOutput | null {
    const folder = this.folder(cwd);
    if (!folder) return null;
    try {
      const { text, cut } = JSON.parse(readFileSync(join(folder, `${entryId}.json`), 'utf8')) as Partial<StepOutput>;
      return typeof text === 'string' ? { text, cut: cut === true } : null;
    } catch {
      return null;
    }
  }
}
