import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServerEventBus, resolveWorkspaceId } from './event-bus.js';
import type { AppEvent } from '../../shared/events.js';

describe('ServerEventBus', () => {
  const buses: Array<ReturnType<typeof createServerEventBus>> = [];
  const makeBus = () => {
    const bus = createServerEventBus();
    buses.push(bus);
    return bus;
  };

  afterEach(() => {
    vi.useRealTimers();
    for (const bus of buses.splice(0)) bus.dispose();
  });

  it('delivers typed app events with monotonic seq and isolates faulty listeners', () => {
    const bus = makeBus();
    const received: AppEvent[] = [];
    const unsubBad = bus.subscribeAppEvents(() => { throw new Error('boom'); });
    const unsubGood = bus.subscribeAppEvents((ev) => received.push(ev));

    expect(bus.listenerCount()).toBe(2);
    const first = bus.emitAppEvent('workspaces', 'ws-a');
    const second = bus.emitAppEvent('terminals');

    expect(first.seq).toBe(1);
    expect(second.seq).toBe(2);
    expect(bus.seq).toBe(2);
    expect(received).toEqual([first, second]);
    expect(first.workspace).toBe('ws-a');
    expect(second).not.toHaveProperty('workspace');

    unsubBad();
    unsubGood();
    expect(bus.listenerCount()).toBe(0);
    bus.emitAppEvent('conversations', 'ws-a');
    expect(received).toHaveLength(2);
  });

  it('coalesces rapid emissions for the same (type, workspace) while separating distinct targets', () => {
    vi.useFakeTimers();
    const bus = makeBus();
    const received: AppEvent[] = [];
    bus.subscribeAppEvents((ev) => received.push(ev));

    for (let i = 0; i < 10; i++) {
      bus.emitAppEventCoalesced('conversations', 'ws-a', 100);
      bus.emitAppEventCoalesced('conversations', 'ws-b', 100);
      bus.emitAppEventCoalesced('terminals', 'ws-a', 100);
    }

    expect(received).toHaveLength(0);
    vi.advanceTimersByTime(100);
    expect(received.map((e) => `${e.type}:${e.workspace}`)).toEqual([
      'conversations:ws-a',
      'conversations:ws-b',
      'terminals:ws-a',
    ]);
  });

  it('normalizes workspace paths on subscribeWorkspace/notifyWorkspace and bridges kinds to app events', () => {
    vi.useFakeTimers();
    const bus = makeBus();
    const woken: Array<string | undefined> = [];
    const appEvents: AppEvent[] = [];
    bus.subscribeAppEvents((ev) => appEvents.push(ev));

    const unsub = bus.subscribeWorkspace(path.join('/tmp', 'demo', 'sub', '..'), (kind) => woken.push(kind));
    bus.notifyWorkspace(path.join('/tmp', 'demo'), 'db', 'demo');
    bus.notifyWorkspace(path.join('/tmp', 'demo'), 'line-notes', 'demo');

    expect(woken).toEqual(['db', 'line-notes']);
    vi.advanceTimersByTime(100);
    expect(appEvents.map((e) => `${e.type}:${e.workspace}`)).toEqual([
      'plan:demo',
      'board:demo',
      'line-notes:demo',
    ]);

    unsub();
    bus.notifyWorkspace(path.join('/tmp', 'demo'), 'screen', 'demo');
    expect(woken).toHaveLength(2);
  });

  it('clears pending coalesced timers on dispose()', () => {
    vi.useFakeTimers();
    const bus = makeBus();
    const received: AppEvent[] = [];
    bus.subscribeAppEvents((ev) => received.push(ev));

    bus.emitAppEventCoalesced('services', 'ws-a', 200);
    bus.dispose();
    vi.advanceTimersByTime(500);
    expect(received).toEqual([]);
  });

  it('resolves full hierarchical workspace IDs from contextspace.json and legacy nexusflow.json instead of truncating with path.basename', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'evbus-hier-'));
    const deepDir = path.join(tmp, 'user', 'alice', 'work');
    const legacyDir = path.join(tmp, 'team', 'legacy-ws');
    const bareDir = path.join(tmp, 'bare');
    await fs.mkdir(deepDir, { recursive: true });
    await fs.mkdir(legacyDir, { recursive: true });
    await fs.mkdir(bareDir, { recursive: true });
    await fs.writeFile(path.join(deepDir, 'contextspace.json'), JSON.stringify({
      id: 'user/alice/work',
      branchName: 'user/alice/work',
    }));
    await fs.writeFile(path.join(legacyDir, 'nexusflow.json'), JSON.stringify({
      id: 'team/legacy-ws',
      branchName: 'team/legacy-ws',
    }));

    vi.useFakeTimers();
    try {
      expect(resolveWorkspaceId(deepDir)).toBe('user/alice/work');
      expect(resolveWorkspaceId(legacyDir)).toBe('team/legacy-ws');
      expect(resolveWorkspaceId(bareDir)).toBeUndefined();

      const bus = makeBus();
      const events: AppEvent[] = [];
      bus.subscribeAppEvents((ev) => events.push(ev));

      bus.notifyWorkspace(deepDir, 'db');
      bus.notifyWorkspace(legacyDir, 'files');
      bus.notifyWorkspace(bareDir, 'line-notes');
      vi.advanceTimersByTime(100);

      expect(events.map((e) => `${e.type}:${e.workspace ?? '*'}`)).toEqual([
        'plan:user/alice/work',
        'board:user/alice/work',
        'files:team/legacy-ws',
        'line-notes:*',
      ]);
    } finally {
      vi.useRealTimers();
      await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
    }
  });
});
