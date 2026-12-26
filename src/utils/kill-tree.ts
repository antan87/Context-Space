import { spawn, type ChildProcess } from 'node:child_process';
import { getErrorCode } from './errors.js';

export interface KillTreeOptions {
  detached?: boolean;
  gracePeriodMs?: number;
  /** Initial signal on POSIX (defaults to 'SIGTERM'). When 'SIGKILL', terminates immediately without a grace timer. */
  signal?: 'SIGTERM' | 'SIGKILL';
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return getErrorCode(e) === 'EPERM';
  }
}

// With shell:true or child subprocess trees, terminating a process requires killing
// the whole tree. On Windows, taskkill /T /F handles this. On POSIX (Linux/macOS),
// we send SIGTERM (or SIGKILL) to the process group (when spawned detached) or direct
// child process, with a graceful escalation to SIGKILL if still alive after the grace period.
//
// Notes on trade-offs:
// - Direct PID + group liveness probe: process.kill(pid, 0) checks the direct child;
//   when spawned with detached: true and the direct child already exited, process.kill(-pid, 0)
//   catches orphaned grandchildren still alive in the process group.
// - Unref'd escalation timer: setTimeout.unref() allows the host CLI/server process to exit
//   naturally without being kept alive by pending escalation timers during clean shutdown.
export function killTree(child: ChildProcess | null, options?: KillTreeOptions) {
  if (!child || child.exitCode !== null || !child.pid) return;
  const pid = child.pid;
  if (process.platform === 'win32') {
    const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    killer?.on?.('error', () => {
      try {
        child.kill('SIGKILL');
      } catch {}
    });
    return;
  }

  if (options?.signal === 'SIGKILL') {
    let signaled = false;
    if (options?.detached) {
      try {
        process.kill(-pid, 'SIGKILL');
        signaled = true;
      } catch {}
    }
    if (!signaled) {
      try {
        child.kill('SIGKILL');
      } catch {}
    }
    return;
  }

  let signaled = false;
  if (options?.detached) {
    try {
      process.kill(-pid, 'SIGTERM');
      signaled = true;
    } catch {}
  }
  if (!signaled) {
    try {
      child.kill('SIGTERM');
    } catch {}
  }

  const gracePeriod = options?.gracePeriodMs ?? 3000;
  const forceKillTimer = setTimeout(() => {
    const alive = isPidAlive(pid) || (Boolean(options?.detached) && isPidAlive(-pid));
    if (!alive) return;

    if (options?.detached) {
      try {
        process.kill(-pid, 'SIGKILL');
        return;
      } catch {}
    }
    try {
      child.kill('SIGKILL');
    } catch {}
  }, gracePeriod);
  forceKillTimer.unref?.();
}

export interface TerminateProcessTreeOptions {
  detached?: boolean;
  waitCapMs?: number;
}

/**
 * Immediately terminates a process tree (SIGKILL on POSIX, `taskkill /T /F` on Windows)
 * and resolves once termination finishes or the safety cap elapses.
 */
export function terminateProcessTree(
  child: ChildProcess | null,
  options?: TerminateProcessTreeOptions,
): Promise<void> {
  if (!child || !child.pid) return Promise.resolve();
  const pid = child.pid;
  const detached = Boolean(options?.detached);
  const waitCapMs = options?.waitCapMs ?? 1_000;

  if (process.platform === 'win32') {
    if (child.exitCode !== null) return Promise.resolve();
    const fallbackKill = () => {
      if (child.exitCode === null) {
        try {
          child.kill('SIGKILL');
        } catch {}
      }
    };
    return new Promise((resolve) => {
      let done = false;
      const finish = (shouldFallback = false) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (shouldFallback) fallbackKill();
        resolve();
      };
      const timer = setTimeout(() => finish(true), waitCapMs);
      timer.unref?.();

      const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      if (!killer || typeof killer.once !== 'function') {
        finish(true);
        return;
      }
      killer.once('close', (code) => finish(code !== 0));
      killer.once('error', () => finish(true));
    });
  }

  if (child.exitCode === null) {
    killTree(child, { detached, signal: 'SIGKILL' });
  } else if (detached) {
    // Reap any orphaned grandchildren left in the detached process group.
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {}
  } else {
    return Promise.resolve();
  }

  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.off?.('exit', finish);
      child.off?.('close', finish);
      resolve();
    };
    const timer = setTimeout(finish, Math.min(waitCapMs, 250));
    timer.unref?.();
    child.once?.('exit', finish);
    child.once?.('close', finish);
  });
}
