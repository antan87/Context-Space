/**
 * @module core/board/workspace-fs-watch
 * Lightweight, non-recursive OS-native `fs.watch` manager for a workspace's live feed.
 * Replaces 1-second blind stat/SQLite polling with instant filesystem wakeups while
 * keeping FD usage tiny (one watch per targeted directory) and failing closed to a
 * fallback poll interval if the OS cannot attach a watcher.
 */

import { watch, type FSWatcher } from 'node:fs';
import * as path from 'node:path';

export interface WorkspaceFsWatcher {
  /** True when at least the primary directory is actively watched by the OS. */
  readonly active: boolean;
  /** Number of currently open `FSWatcher` handles (for diagnostics and tests). */
  readonly watchedCount: number;
  /** Reconcile the set of directories being watched. Missing directories are skipped safely. */
  update(dirs: readonly string[]): void;
  /** Close every watcher handle and cancel any pending debounce timer. */
  close(): void;
}

export interface WorkspaceFsWatcherOptions {
  /** Coalesce bursts of OS file events before waking the feed. */
  debounceMs?: number;
  /** Override `fs.watch` in unit tests. */
  watchDir?: (dir: string, listener: () => void) => FSWatcher;
}

export function createWorkspaceFsWatcher(
  onChange: () => void,
  options: WorkspaceFsWatcherOptions = {},
): WorkspaceFsWatcher {
  const debounceMs = options.debounceMs ?? 50;
  const watchDir = options.watchDir ?? ((dir, listener) => watch(dir, { persistent: false }, listener));
  const watchers = new Map<string, FSWatcher>();
  let primaryDir: string | null = null;
  let closed = false;
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;

  const scheduleChange = () => {
    if (closed || debounceTimer) return;
    debounceTimer = setTimeout(() => {
      debounceTimer = undefined;
      if (!closed) onChange();
    }, debounceMs);
    debounceTimer.unref?.();
  };

  const dropWatcher = (dir: string) => {
    const existing = watchers.get(dir);
    if (!existing) return;
    watchers.delete(dir);
    try { existing.close(); } catch { /* Already closed or inaccessible. */ }
  };

  return {
    get active() {
      return !closed && primaryDir !== null && watchers.has(primaryDir);
    },
    get watchedCount() {
      return watchers.size;
    },
    update(dirs: readonly string[]) {
      if (closed) return;
      const normalized = [...new Set(dirs.map((d) => path.resolve(d)))];
      primaryDir = normalized[0] ?? null;
      const wanted = new Set(normalized);
      for (const existing of [...watchers.keys()]) {
        if (!wanted.has(existing)) dropWatcher(existing);
      }
      for (const dir of normalized) {
        if (watchers.has(dir)) continue;
        try {
          const watcher = watchDir(dir, scheduleChange);
          watcher.on('error', () => {
            dropWatcher(dir);
          });
          watchers.set(dir, watcher);
        } catch {
          // Directory may not exist yet or OS watch limit reached; fallback polling covers it.
        }
      }
    },
    close() {
      if (closed) return;
      closed = true;
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = undefined;
      }
      for (const dir of [...watchers.keys()]) dropWatcher(dir);
    },
  };
}
