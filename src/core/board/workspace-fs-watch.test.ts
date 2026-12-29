import { EventEmitter } from 'node:events';
import type { FSWatcher } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PLAN_FILE } from '../plan/plan-file.js';
import { serverEventBus } from '../app/event-bus.js';
import { createWorkspaceDb } from '../workspace-db/index.js';
import { switchPath } from '../workspace-db-switch.js';
import { appendScreenEvent, dbPollToken, watchLiveEvents, type LiveEvent } from './screen-events.js';
import { createWorkspaceFsWatcher } from './workspace-fs-watch.js';

let root: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'ws-fs-watch-'));
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true }).catch(() => {});
});

class FakeFsWatcher extends EventEmitter {
  closed = false;
  close() { this.closed = true; }
}

describe('createWorkspaceFsWatcher', () => {
  it('reconciles watched directories, coalesces bursts, ignores lock/tmp files, detects ENOSPC, and closes cleanly', async () => {
    vi.useFakeTimers();
    const created = new Map<string, { watcher: FakeFsWatcher; trigger: (eventType?: string, filename?: string) => void }>();
    let changes = 0;
    const manager = createWorkspaceFsWatcher(() => { changes += 1; }, {
      debounceMs: 40,
      watchDir: (dir, listener) => {
        const watcher = new FakeFsWatcher();
        created.set(dir, { watcher, trigger: listener });
        return watcher as unknown as FSWatcher;
      },
    });

    const a = path.join(root, 'a');
    const b = path.join(root, 'b');
    const c = path.join(root, 'c');

    manager.update([a, b]);
    expect(manager.active).toBe(true);
    expect(manager.watchedCount).toBe(2);

    // Transient lock/tmp filenames are ignored so lock acquisition never self-wakes the feed.
    created.get(path.resolve(a))!.trigger('rename', 'workspace.db.lock');
    created.get(path.resolve(a))!.trigger('rename', 'plan.md.tmp');
    vi.advanceTimersByTime(100);
    expect(changes).toBe(0);

    // Rapid burst of real file events collapses into one callback.
    created.get(path.resolve(a))!.trigger('change', 'PLAN.md');
    created.get(path.resolve(b))!.trigger('change', 'note.md');
    created.get(path.resolve(a))!.trigger('change', 'PLAN.md');
    expect(changes).toBe(0);
    vi.advanceTimersByTime(40);
    expect(changes).toBe(1);

    // Updating the set drops removed dirs and adds new ones.
    manager.update([a, c]);
    expect(created.get(path.resolve(b))!.watcher.closed).toBe(true);
    expect(manager.watchedCount).toBe(2);

    // Error on a watcher drops only that watcher without crashing.
    created.get(path.resolve(c))!.watcher.emit('error', new Error('ENOENT'));
    expect(manager.watchedCount).toBe(1);
    expect(manager.active).toBe(true);

    // Closing suppresses pending debounced callbacks and closes remaining watchers.
    created.get(path.resolve(a))!.trigger('change', 'PLAN.md');
    manager.close();
    vi.advanceTimersByTime(100);
    expect(changes).toBe(1);
    expect(created.get(path.resolve(a))!.watcher.closed).toBe(true);
    expect(manager.active).toBe(false);
    vi.useRealTimers();
  });

  it('marks watcher inactive (degraded) when a secondary watch hits ENOSPC so watchLiveEvents falls back to polling', () => {
    const a = path.join(root, 'a');
    const b = path.join(root, 'b');
    const manager = createWorkspaceFsWatcher(() => {}, {
      watchDir: (dir) => {
        if (dir === path.resolve(b)) {
          const err = new Error('System limit for number of file watchers reached') as NodeJS.ErrnoException;
          err.code = 'ENOSPC';
          throw err;
        }
        return new FakeFsWatcher() as unknown as FSWatcher;
      },
    });
    manager.update([a, b]);
    expect(manager.watchedCount).toBe(1);
    expect(manager.active).toBe(false);
    manager.close();
  });

  it('re-attaches a fresh watch when a watched folder is deleted and re-created', async () => {
    const docsDir = path.join(root, 'docs');
    await fs.mkdir(docsDir, { recursive: true });
    let hits = 0;
    const manager = createWorkspaceFsWatcher(() => { hits += 1; }, { debounceMs: 25 });
    try {
      manager.update([root, docsDir]);
      expect(manager.active).toBe(true);
      expect(manager.watchedCount).toBe(2);

      // Delete and re-create `docs/` -> new inode!
      await fs.rm(docsDir, { recursive: true, force: true });
      await fs.mkdir(docsDir, { recursive: true });
      manager.update([root, docsDir]);
      const before = hits;

      await fs.writeFile(path.join(docsDir, 'after-recreate.md'), '# hello\n');
      const deadline = Date.now() + 2_000;
      while (hits === before && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
      expect(hits).toBeGreaterThan(before);
    } finally {
      manager.close();
    }
  });

  it('wakes watchLiveEvents immediately on EventBus writes, PLAN.md, line-notes.json, and nested docs/api files without waiting for pollMs', async () => {
    await fs.writeFile(path.join(root, 'contextspace.json'), JSON.stringify({
      id: 'ws-test',
      branchName: 'ws-test',
      mode: 'worktree',
      repos: [],
      createdAt: new Date().toISOString(),
    }));
    await fs.writeFile(path.join(root, PLAN_FILE), '# Plan\n');
    await fs.mkdir(path.join(root, 'docs', 'api'), { recursive: true });
    const controller = new AbortController();
    const events: LiveEvent[] = [];
    const running = (async () => {
      // Deliberately set a 60 s fallback poll to prove EventBus and fs.watch wake immediately.
      for await (const ev of watchLiveEvents(root, { signal: controller.signal, pollMs: 60_000 })) {
        events.push(ev);
      }
    })();

    const waitFor = async (pred: () => boolean, ms = 2_000) => {
      const deadline = Date.now() + ms;
      while (!pred() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
      expect(pred()).toBe(true);
    };

    await new Promise((r) => setTimeout(r, 150));

    // 1. In-process write via appendScreenEvent -> instant EventBus wake.
    await appendScreenEvent(root, { event: 'show', payload: { view: 'document', path: 'PLAN.md' } });
    await waitFor(() => events.some((e) => e.type === 'screen' && e.event.event === 'show'));

    // 2. Out-of-process-style write directly to PLAN.md -> instant fs.watch wake.
    await fs.writeFile(path.join(root, PLAN_FILE), '# Plan\n\n- [x] External edit\n');
    await waitFor(() => events.some((e) => e.type === 'plan'));

    // 3. Out-of-process-style write to .contextspace/line-notes.json -> instant EventBus line-notes event.
    const busEvents: string[] = [];
    const unsub = serverEventBus.subscribeAppEvents((ev) => {
      if (ev.workspace === path.basename(root)) busEvents.push(ev.type);
    });
    try {
      await fs.writeFile(path.join(root, '.contextspace', 'line-notes.json'), '{"version":1,"notes":[]}\n');
      await waitFor(() => busEvents.includes('line-notes'));

      // 4. Nested document edit under docs/api/ -> instant fs.watch wake (< 2 s, not 15 s).
      await fs.writeFile(path.join(root, 'docs', 'api', 'endpoints.md'), '# API\n');
      await waitFor(() => events.some((e) => e.type === 'files'));
    } finally {
      unsub();
    }

    controller.abort();
    await running;
  });

  it('does not spin in a self-waking loop on an archived workspace backed by workspace.db', async () => {
    await fs.mkdir(path.join(root, '.contextspace'), { recursive: true });
    await fs.writeFile(path.join(root, 'contextspace.json'), JSON.stringify({
      id: 'archived-ws',
      branchName: 'archived-ws',
      mode: 'worktree',
      repos: [],
      createdAt: new Date().toISOString(),
      archivedAt: new Date().toISOString(),
    }));
    const db = createWorkspaceDb(root, { busy: 'cli' });
    db.close();
    await fs.writeFile(switchPath(root), JSON.stringify({ state: 'on', at: new Date().toISOString(), by: 'test' }));
    await fs.writeFile(path.join(root, PLAN_FILE), '# Archived plan\n');

    // Calling dbPollToken on an archived workspace caches the export signature so a second call does not re-run draft-refresh.
    const firstToken = await dbPollToken(root);
    expect(firstToken).toBeTruthy();

    let readCount = 0;
    const controller = new AbortController();
    const running = (async () => {
      for await (const _ev of watchLiveEvents(root, {
        signal: controller.signal,
        pollMs: 60_000,
        onRead: () => { readCount += 1; },
      })) {
        // drain
      }
    })();

    await new Promise((r) => setTimeout(r, 150));
    await fs.writeFile(path.join(root, PLAN_FILE), '# Archived plan updated\n');
    await new Promise((r) => setTimeout(r, 600));
    controller.abort();
    await running;

    // Must not spin: at most the initial pass plus a single wake pass.
    expect(readCount).toBeLessThanOrEqual(3);
  });
});
