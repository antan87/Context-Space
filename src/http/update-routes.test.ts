import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { registerUpdateRoutes, type UpdateBusyAgent } from './update-routes.js';

function createHarness(initialBusy: UpdateBusyAgent[] = []) {
  let busy = [...initialBusy];
  const listeners = new Set<() => void>();
  const app = new Hono();
  const installDesktopImpl = vi.fn();
  const launchWindowsInstallerImpl = vi.fn().mockResolvedValue(undefined);
  const execaImpl = vi.fn();
  registerUpdateRoutes(app, {
    busyAgents: (agent) => (agent ? busy.filter((item) => item.agent === agent) : busy),
    subscribeActivity: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    installDesktopImpl,
    launchWindowsInstallerImpl,
    execaImpl: execaImpl as never,
  });
  const setBusy = (next: UpdateBusyAgent[]) => {
    busy = [...next];
    for (const listener of listeners) listener();
  };
  return { app, setBusy, installDesktopImpl, launchWindowsInstallerImpl, execaImpl, listeners };
}

describe('update-routes active work and deferred installs', () => {
  it('reports busy agents across workspaces without leaking full paths, and clears when idle', async () => {
    const { app, setBusy } = createHarness([
      { cwd: '/home/dev/workspaces/ws-a', roomId: 'r1', agent: 'claude', alias: 'Claude', status: 'working' },
      { cwd: '/home/dev/workspaces/ws-b', roomId: 'r2', agent: 'codex', alias: 'Codex', status: 'working' },
    ]);
    const busyRes = await app.request('/api/updates/active-work');
    expect(busyRes.status).toBe(200);
    expect(await busyRes.json()).toEqual({
      busy: true,
      count: 2,
      workspaces: ['ws-a', 'ws-b'],
      agents: [
        { agent: 'claude', alias: 'Claude', workspace: 'ws-a', status: 'working' },
        { agent: 'codex', alias: 'Codex', workspace: 'ws-b', status: 'working' },
      ],
    });

    setBusy([]);
    const idleRes = await app.request('/api/updates/active-work');
    expect(await idleRes.json()).toEqual({
      busy: false,
      count: 0,
      workspaces: [],
      agents: [],
    });
  });

  it('defers launching a verified Windows desktop installer while agents work and launches once idle', async () => {
    const { app, setBusy, installDesktopImpl, launchWindowsInstallerImpl } = createHarness([
      { cwd: '/home/dev/workspaces/ws-a', roomId: 'r1', agent: 'claude', alias: 'Claude', status: 'working' },
    ]);
    installDesktopImpl.mockImplementationOnce(async (opts?: { shouldDeferWindowsLaunch?: () => boolean }) => ({
      platform: 'win32',
      assetName: 'ContextSpaceSetup.exe',
      sha256: 'abc',
      installedPath: '/tmp/cs-win/ContextSpaceSetup.exe',
      deferred: opts?.shouldDeferWindowsLaunch?.() ?? false,
    }));

    const res = await app.request('/api/updates/install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ toolId: 'contextspace' }),
    });
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({
      success: true,
      deferred: true,
      status: 'waiting-for-idle',
      toolId: 'contextspace',
    });
    expect(launchWindowsInstallerImpl).not.toHaveBeenCalled();

    setBusy([]);
    await vi.waitFor(() => expect(launchWindowsInstallerImpl).toHaveBeenCalledWith('/tmp/cs-win/ContextSpaceSetup.exe'));
    await vi.waitFor(async () => {
      const pending = await (await app.request('/api/updates/pending')).json() as Array<{ status: string }>;
      expect(pending[0]?.status).toBe('completed');
    });
  });

  it('prefetches Claude CLI update while Claude is busy, ignores unrelated Antigravity work, and installs once Claude is idle', async () => {
    const { app, setBusy, execaImpl } = createHarness([
      { cwd: '/home/dev/workspaces/ws-a', roomId: 'r1', agent: 'antigravity', alias: 'Antigravity', status: 'working' },
    ]);
    execaImpl.mockResolvedValue({ exitCode: 0, stdout: 'ok', stderr: '' });

    // Unrelated busy Antigravity agent does not block Claude CLI update.
    const immediateRes = await app.request('/api/updates/install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ toolId: 'claude' }),
    });
    expect(immediateRes.status).toBe(200);
    expect(execaImpl).toHaveBeenCalledWith('npm', ['install', '-g', '@anthropic-ai/claude-code'], expect.any(Object));

    execaImpl.mockClear();
    setBusy([{ cwd: '/home/dev/workspaces/ws-b', roomId: 'r2', agent: 'claude', alias: 'Claude', status: 'working' }]);

    const deferredRes = await app.request('/api/updates/install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ toolId: 'claude' }),
    });
    expect(deferredRes.status).toBe(202);
    expect(await deferredRes.json()).toMatchObject({
      success: true,
      deferred: true,
      prefetched: true,
      status: 'waiting-for-idle',
      toolId: 'claude',
    });
    expect(execaImpl).toHaveBeenCalledTimes(1);
    expect(execaImpl).toHaveBeenCalledWith('npm', ['cache', 'add', '@anthropic-ai/claude-code'], expect.any(Object));

    setBusy([]);
    await vi.waitFor(() => expect(execaImpl).toHaveBeenCalledWith('npm', ['install', '-g', '@anthropic-ai/claude-code'], expect.any(Object)));
  });

  it('defers agy update while Antigravity is busy and prevents execution when cancelled', async () => {
    const { app, setBusy, execaImpl, listeners } = createHarness([
      { cwd: '/home/dev/workspaces/ws-a', roomId: 'r1', agent: 'antigravity', alias: 'Antigravity', status: 'working' },
    ]);
    execaImpl.mockResolvedValue({ exitCode: 0, stdout: 'updated', stderr: '' });

    const deferredRes = await app.request('/api/updates/install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ toolId: 'antigravity' }),
    });
    expect(deferredRes.status).toBe(202);
    expect(execaImpl).not.toHaveBeenCalled();

    const cancelRes = await app.request('/api/updates/pending/antigravity/cancel', { method: 'POST' });
    expect(cancelRes.status).toBe(200);
    expect(listeners.size).toBe(0);

    setBusy([]);
    await Promise.resolve();
    expect(execaImpl).not.toHaveBeenCalled();
  });

  it('blocks duplicate desktop downloads across engine aliases and cleans up after failure', async () => {
    const { app, installDesktopImpl } = createHarness();
    let rejectDownload!: (error: Error) => void;
    installDesktopImpl.mockImplementationOnce(() => new Promise((_, reject) => {
      rejectDownload = reject;
    }));

    const firstPromise = app.request('/api/updates/install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ toolId: 'contextspace' }),
    });
    await vi.waitFor(() => expect(installDesktopImpl).toHaveBeenCalledTimes(1));

    const duplicateRes = await app.request('/api/updates/install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ toolId: 'nexusflow' }),
    });
    expect(duplicateRes.status).toBe(409);

    rejectDownload(new Error('network error'));
    const firstRes = await firstPromise;
    expect(firstRes.status).toBe(500);
    expect(await (await app.request('/api/updates/pending')).json()).toEqual([]);

    installDesktopImpl.mockResolvedValueOnce({
      platform: 'linux',
      assetName: 'ContextSpace.AppImage',
      sha256: 'def',
      installedPath: '/tmp/ContextSpace.AppImage',
      deferred: false,
    });
    const retryRes = await app.request('/api/updates/install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ toolId: 'nexusflow' }),
    });
    expect(retryRes.status).toBe(200);
  });

  it('clears the prefetch job when Claude prefetch throws so retries are not stuck at 409', async () => {
    const { app, execaImpl } = createHarness([
      { cwd: '/home/dev/workspaces/ws-a', roomId: 'r1', agent: 'claude', alias: 'Claude', status: 'working' },
    ]);
    execaImpl.mockRejectedValueOnce(new Error('registry unreachable'));

    const failedRes = await app.request('/api/updates/install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ toolId: 'claude' }),
    });
    expect(failedRes.status).toBe(500);
    expect(await (await app.request('/api/updates/pending')).json()).toEqual([]);

    execaImpl.mockResolvedValueOnce({ exitCode: 0, stdout: 'cached', stderr: '' });
    const retryRes = await app.request('/api/updates/install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ toolId: 'claude' }),
    });
    expect(retryRes.status).toBe(202);
    expect(await retryRes.json()).toMatchObject({ success: true, deferred: true, prefetched: true, toolId: 'claude' });
  });

  it('blocks duplicate immediate CLI installs while one is running and clears when done', async () => {
    const { app, execaImpl } = createHarness();
    let resolveInstall!: (result: { exitCode: number; stdout: string; stderr: string }) => void;
    execaImpl.mockImplementationOnce(() => new Promise((resolve) => {
      resolveInstall = resolve;
    }));

    const firstPromise = app.request('/api/updates/install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ toolId: 'claude' }),
    });
    await vi.waitFor(() => expect(execaImpl).toHaveBeenCalledTimes(1));

    const duplicateRes = await app.request('/api/updates/install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ toolId: 'claude' }),
    });
    expect(duplicateRes.status).toBe(409);

    resolveInstall({ exitCode: 0, stdout: 'installed', stderr: '' });
    expect((await firstPromise).status).toBe(200);
    expect(await (await app.request('/api/updates/pending')).json()).toEqual([]);
  });
});
