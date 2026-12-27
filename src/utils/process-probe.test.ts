import { readFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { EventEmitter } from 'node:events';
import type * as childProcess from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mockState = vi.hoisted(() => ({
  spawnOverride: null as null | ((...args: unknown[]) => unknown),
}));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawn: (...args: unknown[]) =>
      mockState.spawnOverride
        ? mockState.spawnOverride(...args)
        : actual.spawn(...(args as Parameters<typeof actual.spawn>)),
  };
});

import { runProcessProbe } from './process-probe.js';
import { terminateProcessTree } from './kill-tree.js';

let tmpDir: string | null = null;

afterEach(async () => {
  mockState.spawnOverride = null;
  vi.restoreAllMocks();
  if (tmpDir) {
    await fs.rm(tmpDir, { recursive: true, force: true });
    tmpDir = null;
  }
});

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
  if (process.platform === 'linux') {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      const closeParen = stat.lastIndexOf(')');
      if (closeParen !== -1 && stat[closeParen + 2] === 'Z') return false;
    } catch {
      return false;
    }
  }
  return true;
}

describe('runProcessProbe', () => {
  it('captures exit 0 stdout, non-zero exit stderr, and missing binary errors', async () => {
    const ok = await runProcessProbe(process.execPath, ['-e', 'process.stdout.write("hello")']);
    expect(ok).toMatchObject({ exitCode: 0, stdout: 'hello', stderr: '', timedOut: false });
    expect(ok.error).toBeUndefined();

    const fail = await runProcessProbe(process.execPath, ['-e', 'process.stderr.write("oops"); process.exit(3)']);
    expect(fail).toMatchObject({ exitCode: 3, stdout: '', stderr: 'oops', timedOut: false });

    const missing = await runProcessProbe('definitely-missing-nexusflow-probe-binary', []);
    expect(missing.exitCode).toBeNull();
    expect(missing.timedOut).toBe(false);
    expect(missing.error).toMatch(/ENOENT/i);
  });

  it('bounds stdout/stderr buffers without throwing', async () => {
    const result = await runProcessProbe(
      process.execPath,
      ['-e', 'process.stdout.write("a".repeat(200)); process.stderr.write("b".repeat(200));'],
      { maxOutputBytes: 64 },
    );
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toHaveLength(64);
    expect(result.stderr).toHaveLength(64);
    expect(result.error).toMatch(/exceeded 64 bytes/i);
  });

  it.skipIf(process.platform === 'win32')(
    'kills a hung probe and its grandchild subprocess without blocking the event loop',
    async () => {
      tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'proc-probe-'));
      const pidFile = path.join(tmpDir, 'grandchild.pid');
      const grandchildCode = `
        const fs = require('node:fs');
        process.on('SIGTERM', () => {});
        fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
        setInterval(() => {}, 1000);
      `;
      const parentCode = `
        const { spawn } = require('node:child_process');
        process.on('SIGTERM', () => {});
        spawn(process.execPath, ['-e', ${JSON.stringify(grandchildCode)}], { stdio: ['ignore', 'inherit', 'inherit'] });
        setInterval(() => {}, 1000);
      `;

      let ticks = 0;
      const heartbeat = setInterval(() => { ticks += 1; }, 10);
      const started = Date.now();
      let grandchildPid = 0;

      try {
        const result = await runProcessProbe(process.execPath, ['-e', parentCode], { timeoutMs: 800 });
        const elapsed = Date.now() - started;

        expect(result.exitCode).toBeNull();
        expect(result.timedOut).toBe(true);
        expect(result.error).toMatch(/timed out/i);
        expect(elapsed).toBeLessThan(3_000);
        expect(ticks).toBeGreaterThanOrEqual(5);

        grandchildPid = Number((await fs.readFile(pidFile, 'utf8')).trim());
        expect(grandchildPid).toBeGreaterThan(0);

        // Wait briefly for the kernel to reap the SIGKILLed process group.
        const deadline = Date.now() + 1_000;
        while (isAlive(grandchildPid) && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 20));
        }
        expect(isAlive(grandchildPid)).toBe(false);
      } finally {
        clearInterval(heartbeat);
        if (grandchildPid > 0 && isAlive(grandchildPid)) {
          try { process.kill(grandchildPid, 'SIGKILL'); } catch {}
        }
      }
    },
  );

  it('invokes taskkill /T /F with windowsHide on Windows and falls back to SIGKILL if taskkill errors', async () => {
    const originalPlatform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const killer = new EventEmitter();
    const spawnCalls: unknown[][] = [];
    mockState.spawnOverride = (...args: unknown[]) => {
      spawnCalls.push(args);
      return killer;
    };

    try {
      const child = Object.assign(new EventEmitter(), {
        pid: 4242,
        exitCode: null,
        signalCode: null,
        kill: vi.fn(),
      }) as unknown as childProcess.ChildProcess;

      const promise = terminateProcessTree(child, { detached: false });
      killer.emit('error', new Error('taskkill missing'));
      await promise;

      expect(spawnCalls).toEqual([[
        'taskkill',
        ['/pid', '4242', '/T', '/F'],
        { stdio: 'ignore', windowsHide: true },
      ]]);
      expect(child.kill).toHaveBeenCalledWith('SIGKILL');
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform });
    }
  });

  it('falls back to SIGKILL on Windows taskkill non-zero exit or timeout, and skips fallback on exit 0', async () => {
    const originalPlatform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'win32' });

    const makeChild = () => Object.assign(new EventEmitter(), {
      pid: 4242,
      exitCode: null,
      signalCode: null,
      kill: vi.fn(),
    }) as unknown as childProcess.ChildProcess;

    try {
      // Non-zero exit triggers fallback SIGKILL.
      const nonZeroKiller = new EventEmitter();
      mockState.spawnOverride = () => nonZeroKiller;
      const nonZeroChild = makeChild();
      const nonZeroPromise = terminateProcessTree(nonZeroChild, { detached: false });
      nonZeroKiller.emit('close', 1);
      await nonZeroPromise;
      expect(nonZeroChild.kill).toHaveBeenCalledWith('SIGKILL');

      // Wait cap timeout triggers fallback SIGKILL.
      const hangingKiller = new EventEmitter();
      mockState.spawnOverride = () => hangingKiller;
      const timeoutChild = makeChild();
      await terminateProcessTree(timeoutChild, { detached: false, waitCapMs: 25 });
      expect(timeoutChild.kill).toHaveBeenCalledWith('SIGKILL');

      // Clean exit code 0 does not fall back to child.kill.
      const okKiller = new EventEmitter();
      mockState.spawnOverride = () => okKiller;
      const okChild = makeChild();
      const okPromise = terminateProcessTree(okChild, { detached: false });
      okKiller.emit('close', 0);
      await okPromise;
      expect(okChild.kill).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform });
    }
  });

  it('aborts immediately when signal is already aborted and terminates a running probe on abort', async () => {
    const alreadyAborted = new AbortController();
    alreadyAborted.abort();
    const immediate = await runProcessProbe(
      process.execPath,
      ['-e', 'setInterval(() => {}, 1000)'],
      { signal: alreadyAborted.signal, timeoutMs: 5_000 },
    );
    expect(immediate).toEqual({
      exitCode: null,
      stdout: '',
      stderr: '',
      timedOut: false,
      error: 'Command aborted',
    });

    const controller = new AbortController();
    const started = Date.now();
    const pending = runProcessProbe(
      process.execPath,
      ['-e', 'setInterval(() => {}, 1000)'],
      { signal: controller.signal, timeoutMs: 5_000 },
    );
    setTimeout(() => controller.abort(), 50);
    const aborted = await pending;
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(aborted).toMatchObject({
      exitCode: null,
      timedOut: false,
      error: 'Command aborted',
    });
  });
});
