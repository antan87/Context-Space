/**
 * @module agent/step-output
 * What the commands of a chat wrote. The chat itself is resent and saved with every change, so a step in it only says
 * that there is output, and the text is kept here: the last part of it, in a file per step beside the workspace's chats.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import type { StepOutput } from './conversation-types.js';

/** A result or an error is at the end, so that is the part that is kept. */
export const MAX_STEP_OUTPUT = 64_000;
const SAVE_AFTER_MS = 1_000;
const ENTRY_ID = /^[\w-]{1,64}$/;

interface Kept extends StepOutput {
  cwd: string;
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

  constructor(private readonly folder: (cwd: string) => string | undefined) {}

  /** Adds what a step wrote, or puts it in place of what was there. */
  write(cwd: string, entryId: string, text: string, replaces: boolean): void {
    if (!ENTRY_ID.test(entryId)) return;
    const known = this.kept.get(entryId);
    const before = replaces ? undefined : known ?? this.saved(cwd, entryId);
    const all = (before?.text ?? '') + text;
    const next: Kept = {
      cwd, text: all.slice(-MAX_STEP_OUTPUT), cut: Boolean(before?.cut) || all.length > MAX_STEP_OUTPUT,
      ...(known?.timer ? { timer: known.timer } : {}),
    };
    this.kept.set(entryId, next);
    if (this.folder(cwd)) next.timer ??= setTimeout(() => this.save(entryId), SAVE_AFTER_MS).unref();
  }

  read(cwd: string, entryId: string): StepOutput | null {
    if (!ENTRY_ID.test(entryId)) return null;
    const kept = this.kept.get(entryId);
    const found = kept ? (kept.cwd === cwd ? kept : null) : this.saved(cwd, entryId);
    return found && readableOutput(found);
  }

  /** Saves what still waits, before the app closes. */
  saveAll(): void {
    for (const id of [...this.kept.keys()]) this.save(id);
  }

  /** The workspace's chats are removed, and their files with them. */
  forget(cwd: string): void {
    for (const [id, kept] of this.kept) {
      if (kept.cwd !== cwd) continue;
      clearTimeout(kept.timer);
      this.kept.delete(id);
    }
  }

  private save(entryId: string): void {
    const kept = this.kept.get(entryId);
    const folder = kept && this.folder(kept.cwd);
    if (!folder) return;
    clearTimeout(kept.timer);
    delete kept.timer;
    try {
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      const file = join(folder, `${entryId}.json`);
      writeFileSync(`${file}.tmp`, JSON.stringify({ text: kept.text, cut: kept.cut }), { mode: 0o600 });
      renameSync(`${file}.tmp`, file);
      this.kept.delete(entryId);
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
