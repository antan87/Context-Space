import { EventEmitter } from 'node:events';
import type { FSWatcher } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PLAN_FILE } from '../plan/plan-file.js';
import { serverEventBus } from '../app/event-bus.js';
import { appendScreenEvent, watchLiveEvents, type LiveEvent } from './screen-events.js';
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
  it('reconciles watched directories, coalesces bursts, and closes cleanly', async () => {
    vi.useFakeTimers();
    const created = new Map<string, { watcher: FakeFsWatcher; trigger: () => void }>();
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

    // Rapid burst collapses into one callback.
    created.get(path.resolve(a))!.trigger();
    created.get(path.resolve(b))!.trigger();
    created.get(path.resolve(a))!.trigger();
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
    created.get(path.resolve(a))!.trigger();
    manager.close();
    vi.advanceTimersByTime(100);
    expect(changes).toBe(1);
    expect(created.get(path.resolve(a))!.watcher.closed).toBe(true);
    expect(manager.active).toBe(false);
    vi.useRealTimers();
  });

  it('wakes watchLiveEvents immediately on in-process EventBus writes and out-of-process fs writes without waiting for pollMs', async () => {
    await fs.writeFile(path.join(root, PLAN_FILE), '# Plan\n');
    const controller = new AbortController();
    const events: LiveEvent[] = [];
    const running = (async () => {
      // Deliberately set a 60 s fallback poll to prove both EventBus and fs.watch wake immediately.
      for await (const ev of watchLiveEvents(root, { signal: controller.signal, pollMs: 60_000 })) {
        events.push(ev);
      }
    })();

    const waitFor = async (pred: () => boolean, ms = 2_000) => {
      const deadline = Date.now() + ms;
      while (!pred() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
      expect(pred()).toBe(true);
    };

    // Give the initial pass a moment to attach watchers.
    await new Promise((r) => setTimeout(r, 120));

    // 1. In-process write via appendScreenEvent -> instant EventBus wake.
    const startedBus = Date.now();
    await appendScreenEvent(root, { event: 'show', payload: { view: 'document', path: 'PLAN.md' } });
    await waitFor(() => events.some((e) => e.type === 'screen' && e.event.event === 'show'));
    expect(Date.now() - startedBus).toBeLessThan(2_000);

    // 2. Out-of-process-style write directly to PLAN.md -> instant fs.watch wake.
    const startedFs = Date.now();
    await fs.writeFile(path.join(root, PLAN_FILE), '# Plan\n\n- [x] External edit\n');
    await waitFor(() => events.some((e) => e.type === 'plan'));
    expect(Date.now() - startedFs).toBeLessThan(2_000);

    // 3. Out-of-process-style write to .contextspace/line-notes.json -> instant EventBus line-notes event.
    const busEvents: string[] = [];
    const unsub = serverEventBus.subscribeAppEvents((ev) => {
      if (ev.workspace === path.basename(root)) busEvents.push(ev.type);
    });
    try {
      await fs.writeFile(path.join(root, '.contextspace', 'line-notes.json'), '{"version":1,"notes":[]}\n');
      await waitFor(() => busEvents.includes('line-notes'));
    } finally {
      unsub();
    }

    controller.abort();
    await running;
  });
});
