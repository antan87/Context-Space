/**
 * @module core/board/workspace-fs-watch
 * Lightweight, non-recursive OS-native `fs.watch` manager for a workspace's live feed.
 * Replaces 1-second blind stat/SQLite polling with instant filesystem wakeups while
 * keeping FD usage tiny (one watch per targeted directory) and failing closed to a
 * fallback poll interval if the OS cannot attach a watcher.
 */

import { statSync, watch, type FSWatcher } from 'node:fs';
import * as path from 'node:path';

export interface WorkspaceFsWatcher {
  /** True when the primary directory is watched and no existing target failed to attach. */
  readonly active: boolean;
  /** Number of currently open `FSWatcher` handles (for diagnostics and tests). */
  readonly watchedCount: number;
  /** Reconcile the set of directories being watched. Missing directories are skipped safely. */
  update(dirs: readonly string[]): void;
  /** Close every watcher handle and cancel any pending debounce timer. */
  close(): void;
}

export interface DirIdentity {
  dev: bigint;
  ino: bigint;
  birthtimeNs: bigint;
}

export interface WorkspaceFsWatcherOptions {
  /** Coalesce bursts of OS file events before waking the feed. */
  debounceMs?: number;
  /** Override `fs.watch` in unit tests. */
  watchDir?: (dir: string, listener: (eventType?: string, filename?: string | Buffer | null) => void) => FSWatcher;
  /** Override directory identity lookup (`dev`/`ino`/`birthtimeNs`) in unit tests. */
  statIdentity?: (dir: string) => DirIdentity | null;
}

export function isTransientLockOrTempFile(filename: string | Buffer | null | undefined): boolean {
  if (!filename) return false;
  const name = typeof filename === 'string' ? filename : filename.toString('utf8');
  return name.endsWith('.lock') || name.endsWith('.tmp') || name.includes('.lock.') || name.startsWith('.export-');
}

function defaultStatIdentity(dir: string): DirIdentity | null {
  try {
    const stat = statSync(dir, { bigint: true });
    if (!stat.isDirectory()) return null;
    return { dev: stat.dev, ino: stat.ino, birthtimeNs: stat.birthtimeNs };
  } catch {
    return null;
  }
}

function isMissingDirError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

interface WatchedEntry {
  watcher: FSWatcher;
  identity: DirIdentity | null;
}

export function createWorkspaceFsWatcher(
  onChange: () => void,
  options: WorkspaceFsWatcherOptions = {},
): WorkspaceFsWatcher {
  const debounceMs = options.debounceMs ?? 50;
  const watchDir = options.watchDir ?? ((dir, listener) => watch(dir, { persistent: false }, listener));
  const statIdentity = options.statIdentity ?? (options.watchDir ? () => null : defaultStatIdentity);
  const watchers = new Map<string, WatchedEntry>();
  let wantedDirs = new Set<string>();
  let primaryDir: string | null = null;
  let degraded = false;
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
    try { existing.watcher.close(); } catch { /* Already closed or inaccessible. */ }
  };

  const sameIdentity = (a: DirIdentity | null, b: DirIdentity | null): boolean =>
    a === null && b === null
      ? true
      : Boolean(a && b && a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs);

  const attachDir = (dir: string, identity: DirIdentity | null) => {
    if (closed) return;
    if (!options.watchDir && identity === null) return;
    try {
      const watcher = watchDir(dir, (eventType?: string, filename?: string | Buffer | null) => {
        if (closed || isTransientLockOrTempFile(filename)) return;
        // Linux often reuses inodes when a directory is deleted and immediately re-created.
        // Drop and re-attach when the watched directory itself or a watched child reports a rename.
        if (eventType === 'rename' && !options.watchDir) {
          const name = filename ? (typeof filename === 'string' ? filename : filename.toString('utf8')) : '';
          if (!name || statIdentity(dir) === null) {
            dropWatcher(dir);
            if (wantedDirs.has(dir)) attachDir(dir, statIdentity(dir));
          } else {
            const child = path.resolve(dir, name);
            if (wantedDirs.has(child)) {
              dropWatcher(child);
              attachDir(child, statIdentity(child));
            }
          }
        }
        scheduleChange();
      });
      watcher.on('error', () => {
        dropWatcher(dir);
        if (statIdentity(dir) !== null) degraded = true;
      });
      watchers.set(dir, { watcher, identity });
    } catch (error) {
      if (!isMissingDirError(error)) degraded = true;
    }
  };

  return {
    get active() {
      return !closed && !degraded && primaryDir !== null && watchers.has(primaryDir);
    },
    get watchedCount() {
      return watchers.size;
    },
    update(dirs: readonly string[]) {
      if (closed) return;
      const normalized = [...new Set(dirs.map((d) => path.resolve(d)))];
      primaryDir = normalized[0] ?? null;
      degraded = false;
      wantedDirs = new Set(normalized);
      for (const existing of [...watchers.keys()]) {
        if (!wantedDirs.has(existing)) dropWatcher(existing);
      }
      for (const dir of normalized) {
        const identity = statIdentity(dir);
        const existing = watchers.get(dir);
        if (existing) {
          // If a watched folder was deleted and re-created, its inode or birthtime changes: re-attach.
          if (sameIdentity(existing.identity, identity)) continue;
          dropWatcher(dir);
        }
        attachDir(dir, identity);
      }
    },
    close() {
      if (closed) return;
      closed = true;
      wantedDirs.clear();
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = undefined;
      }
      for (const dir of [...watchers.keys()]) dropWatcher(dir);
    },
  };
}
