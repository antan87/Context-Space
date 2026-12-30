import { EventEmitter } from 'node:events';
import type { FSWatcher } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PLAN_FILE } from '../../shared/plan-file.js';
import { serverEventBus } from '../app/event-bus.js';
import { createWorkspaceDb } from '../workspace-db/index.js';
import { switchPath } from '../workspace-db-switch.js';
import { appendScreenEvent, DB_EXPORT_FAILURE_BACKOFF_MS, dbPollToken, watchLiveEvents, type LiveEvent } from './screen-events.js';
import { createWorkspaceFsWatcher, isTransientLockOrTempFile } from './workspace-fs-watch.js';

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

    // Transient lock/tmp/.export-* filenames are ignored so lock/export churn never self-wakes the feed.
    expect(isTransientLockOrTempFile('.export-1735000000-PLAN.md-abcdef')).toBe(true);
    created.get(path.resolve(a))!.trigger('rename', 'workspace.db.lock');
    created.get(path.resolve(a))!.trigger('rename', 'plan.md.tmp');
    created.get(path.resolve(a))!.trigger('rename', '.export-123-PLAN.md');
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

  it('re-attaches a fresh watch across repeated delete-and-recreate cycles even when Linux reuses inodes', async () => {
    const docsDir = path.join(root, 'docs');
    await fs.mkdir(docsDir, { recursive: true });
    let hits = 0;
    const manager = createWorkspaceFsWatcher(() => { hits += 1; }, { debounceMs: 20 });
    try {
      manager.update([root, docsDir]);
      expect(manager.active).toBe(true);
      expect(manager.watchedCount).toBe(2);

      // Repeat delete-and-recreate 15 times rapidly on a real folder to trigger Linux inode reuse.
      for (let round = 0; round < 15; round++) {
        await fs.rm(docsDir, { recursive: true, force: true });
        await fs.mkdir(docsDir, { recursive: true });
        manager.update([root, docsDir]);
        // Let any pending rename/re-attach settle briefly before writing a probe file.
        await new Promise((r) => setTimeout(r, 30));
        const before = hits;
        await fs.writeFile(path.join(docsDir, `after-recreate-${round}.md`), `# round ${round}\n`);
        const deadline = Date.now() + 2_000;
        while (hits === before && Date.now() < deadline) await new Promise((r) => setTimeout(r, 15));
        expect(hits, `round ${round} lost watch after delete-and-recreate`).toBeGreaterThan(before);
      }
    } finally {
      manager.close();
    }
  });

  it('wakes watchLiveEvents immediately on EventBus writes, PLAN.md, line-notes.json, and nested docs/api files using full hierarchical workspace IDs', async () => {
    const hierarchicalId = 'user/alice/work';
    await fs.writeFile(path.join(root, 'contextspace.json'), JSON.stringify({
      id: hierarchicalId,
      branchName: hierarchicalId,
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

    const waitFor = async (pred: () => boolean, ms = 2_500) => {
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

    // 3. Out-of-process-style write to .contextspace/line-notes.json -> EventBus emits full hierarchical workspace ID.
    const busEvents: string[] = [];
    const unsub = serverEventBus.subscribeAppEvents((ev) => {
      if (ev.workspace === hierarchicalId) busEvents.push(ev.type);
    });
    try {
      await fs.writeFile(path.join(root, '.contextspace', 'line-notes.json'), '{"version":1,"notes":[]}\n');
      await waitFor(() => busEvents.includes('line-notes'));

      // 4. Nested document edit under docs/api/ -> requires a NEW files event after the edit (not the earlier PLAN.md one).
      const filesEventsBefore = events.filter((e) => e.type === 'files').length;
      await fs.writeFile(path.join(root, 'docs', 'api', 'endpoints.md'), '# API\n');
      await waitFor(() => events.filter((e) => e.type === 'files').length > filesEventsBefore);
      await waitFor(() => busEvents.includes('files'));
    } finally {
      unsub();
    }

    controller.abort();
    await running;
  });

  it('rate-limits document rescans under steady writes and still delivers a trailing scan', async () => {
    await fs.writeFile(path.join(root, 'contextspace.json'), JSON.stringify({
      id: 'ws-rate',
      branchName: 'ws-rate',
      mode: 'worktree',
      repos: [],
      createdAt: new Date().toISOString(),
    }));
    await fs.mkdir(path.join(root, 'docs'), { recursive: true });
    const controller = new AbortController();
    const fileEvents: LiveEvent[] = [];
    const running = (async () => {
      for await (const ev of watchLiveEvents(root, { signal: controller.signal, pollMs: 60_000 })) {
        if (ev.type === 'files') fileEvents.push(ev);
      }
    })();

    await new Promise((r) => setTimeout(r, 150));

    // Rapidly write 12 distinct document updates over ~360 ms.
    for (let i = 0; i < 12; i++) {
      await fs.writeFile(path.join(root, 'docs', `burst-${i}.md`), `# ${i}\n`);
      await new Promise((r) => setTimeout(r, 30));
    }
    // Wait past the 1 s trailing scan window.
    await new Promise((r) => setTimeout(r, 1_300));
    controller.abort();
    await running;

    // Leading + trailing scans should collapse 12 rapid writes into at most 3 file events (not 12).
    expect(fileEvents.length).toBeGreaterThanOrEqual(1);
    expect(fileEvents.length).toBeLessThanOrEqual(3);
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

    let cycleCount = 0;
    const controller = new AbortController();
    const running = (async () => {
      for await (const _ev of watchLiveEvents(root, {
        signal: controller.signal,
        pollMs: 60_000,
        onCycle: () => { cycleCount += 1; },
      })) {
        // drain
      }
    })();

    await new Promise((r) => setTimeout(r, 150));
    await fs.writeFile(path.join(root, PLAN_FILE), '# Archived plan updated\n');
    await new Promise((r) => setTimeout(r, 600));
    controller.abort();
    await running;

    // Must not spin: count actual feed iterations (not just ledger reads).
    expect(cycleCount).toBeLessThanOrEqual(4);
  });

  it('backs off after a failed plan export and does not spin on a read-only workspace folder', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return;

    await fs.mkdir(path.join(root, '.contextspace'), { recursive: true });
    await fs.writeFile(path.join(root, 'contextspace.json'), JSON.stringify({
      id: 'readonly-ws',
      branchName: 'readonly-ws',
      mode: 'worktree',
      repos: [],
      createdAt: new Date().toISOString(),
    }));
    const db = createWorkspaceDb(root, { busy: 'cli' });
    db.close();
    await fs.writeFile(switchPath(root), JSON.stringify({ state: 'on', at: new Date().toISOString(), by: 'test' }));
    await fs.writeFile(path.join(root, PLAN_FILE), '# Read-only plan\n');

    // Make workspace root read-only so publishing exports fails inside draft-refresh.
    await fs.chmod(root, 0o555);
    const dataExportPath = path.join(root, 'contextspace-data.json');
    const fileExists = (p: string) => fs.access(p).then(() => true, () => false);
    try {
      // Use one clock anchored to real Date.now() so watchLiveEvents and dbPollToken share the same timeline.
      const startNow = Date.now();
      const token1 = await dbPollToken(root, null, startNow);
      expect(token1).toBeTruthy();
      expect(await fileExists(dataExportPath)).toBe(false);

      const exportsAfterFirstFail = (await fs.readdir(path.join(root, '.contextspace'))).filter((n) => n.startsWith('.export-'));

      // Calls within the 15 s failure backoff must skip draft-refresh and create no additional .export-* temp files.
      const before = Date.now();
      const token2 = await dbPollToken(root, token1, startNow + 1_000);
      const token3 = await dbPollToken(root, token2, startNow + 2_000);
      expect(token3).toBe(token2);
      expect(Date.now() - before).toBeLessThan(200);
      const exportsDuringBackoff = (await fs.readdir(path.join(root, '.contextspace'))).filter((n) => n.startsWith('.export-'));
      expect(exportsDuringBackoff).toEqual(exportsAfterFirstFail);

      // Even with watchLiveEvents running during the backoff window, the feed must not spin.
      let cycleCount = 0;
      const controller = new AbortController();
      const running = (async () => {
        for await (const _ev of watchLiveEvents(root, {
          signal: controller.signal,
          pollMs: 60_000,
          onCycle: () => { cycleCount += 1; },
        })) {
          // drain
        }
      })();
      await new Promise((r) => setTimeout(r, 800));
      controller.abort();
      await running;
      expect(cycleCount).toBeLessThanOrEqual(4);

      // Restore write permissions while still inside the 15 s backoff: a call before expiry must STILL skip export.
      await fs.chmod(root, 0o755);
      const stillBlockedNow = Date.now();
      expect(stillBlockedNow).toBeLessThan(startNow + DB_EXPORT_FAILURE_BACKOFF_MS);
      await dbPollToken(root, token3, stillBlockedNow);
      expect(await fileExists(dataExportPath)).toBe(false);

      // Once DB_EXPORT_FAILURE_BACKOFF_MS has elapsed on the same clock, dbPollToken retries and publishes contextspace-data.json.
      const token4 = await dbPollToken(root, token3, startNow + DB_EXPORT_FAILURE_BACKOFF_MS + 1);
      expect(token4).toBeTruthy();
      expect(await fileExists(dataExportPath)).toBe(true);
    } finally {
      await fs.chmod(root, 0o755).catch(() => {});
    }
  });
});
