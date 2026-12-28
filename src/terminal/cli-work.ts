/**
 * @module terminal/cli-work
 * When a CLI last worked in each workspace, so a list can still say that it stopped once its terminal is gone, also after
 * a restart. One small file for all workspaces: written when a CLI starts or ends, read once for a whole list. A second
 * file of the same kind keeps when the person last gave a CLI a prompt.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export class CliWork {
  constructor(private readonly file: () => string) {}

  /** The time (ms) by workspace folder. A file that is missing or damaged says nothing. */
  all(): Map<string, number> {
    try {
      const saved: unknown = JSON.parse(readFileSync(this.file(), 'utf8'));
      return new Map(Object.entries(saved ?? {}).filter((entry): entry is [string, number] => Number.isFinite(entry[1])));
    } catch {
      return new Map();
    }
  }

  note(root: string, at: number): void {
    const all = this.all();
    // A terminal can end after its workspace was deleted.
    if ((all.get(root) ?? 0) >= at || !existsSync(root)) return;
    this.save(all.set(root, at));
  }

  forget(root: string): void {
    const all = this.all();
    if (all.delete(root)) this.save(all);
  }

  /** Only a hint for a list: a full disk must not stop a terminal from ending. */
  private save(all: Map<string, number>): void {
    const file = this.file();
    const temporary = `${file}.${process.pid}.tmp`;
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(temporary, JSON.stringify(Object.fromEntries([...all].filter(([root]) => existsSync(root)))), { mode: 0o600 });
      renameSync(temporary, file);
    } catch { /* the list says less */ }
  }
}
