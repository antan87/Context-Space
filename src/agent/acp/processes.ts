/** The processes of one agent: what they printed last, and ending them all when the chat stops. */
import type { ChildProcess } from 'node:child_process';
import { killTree } from './kill-tree.js';
import type { AcpTransport } from './connection.js';

const STOP_WAIT_TIMEOUT_MS = 5_000;

function hasExited(child: ChildProcess): boolean {
  return child.exitCode != null || (child as { signalCode?: string | null }).signalCode != null;
}

function closeResources(transport: AcpTransport): void {
  try {
    transport.process.stdin?.end();
  } catch {}
  try {
    void Promise.resolve(transport.connection.close()).catch(() => {});
  } catch {}
}

export class AgentProcesses {
  private readonly printedLast = new WeakMap<ChildProcess, string>();
  private readonly live = new Set<ChildProcess>();
  private readonly exitWaiters = new Set<() => void>();

  constructor(private readonly label: string) {}

  /** The last words a process wrote to its error output. */
  printed(child: ChildProcess): string | undefined {
    return this.printedLast.get(child)?.trim();
  }

  /** Follows a new process. `failed` hears when it cannot start and when it ends; whether that matters is up to the caller. */
  observe(transport: AcpTransport, failed: (error: unknown) => void): void {
    const child = transport.process;
    if (!hasExited(child)) {
      this.live.add(child);
    }
    const markExited = () => {
      child.removeListener('exit', markExited);
      child.removeListener('close', markExited);
      this.live.delete(child);
      for (const notify of this.exitWaiters) notify();
    };
    child.once('exit', markExited);
    child.once('close', markExited);
    child.stderr?.on('data', (chunk) => {
      const text = chunk.toString();
      this.printedLast.set(child, ((this.printedLast.get(child) ?? '') + text).slice(-2_000));
      console.warn(`[${this.label} stderr]`, text.trimEnd());
    });
    child.once('error', failed);
    child.once('close', (code) => failed(this.exitError(child, code)));
  }

  /**
   * A process that dies closes its connection a moment before its exit and last words arrive. "Connection closed" tells
   * the person nothing, so wait briefly for the reason; without one, the first error stands.
   */
  async closedReason(child: ChildProcess, error: unknown): Promise<unknown> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const code = await Promise.race([
      new Promise<number | null>((resolve) => { child.once('close', resolve); }),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 500); }),
    ]);
    clearTimeout(timer);
    return code !== null || this.printed(child) ? this.exitError(child, code) : error;
  }

  /** Asks the agent to stop, then ends whatever still runs. `tookTooLong` hears when that did not work in time. */
  shutdown(
    transport: AcpTransport | null,
    sessionId: string | null,
    tookTooLong: (error: Error) => void,
  ): Promise<void> {
    this.forgetExited();
    const targets = new Set(this.live);
    if (targets.size === 0) {
      if (transport) closeResources(transport);
      return Promise.resolve();
    }

    let settled = false;
    let forceKill: ReturnType<typeof setTimeout> | undefined;
    let exitTimeout: ReturnType<typeof setTimeout> | undefined;

    return new Promise<void>((resolve) => {
      const cleanup = () => {
        this.exitWaiters.delete(checkDone);
        if (forceKill) clearTimeout(forceKill);
        if (exitTimeout) clearTimeout(exitTimeout);
      };

      const finish = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };

      const hasPendingTargets = () => {
        this.forgetExited();
        for (const proc of targets) {
          if (this.live.has(proc)) return true;
        }
        return false;
      };

      const checkDone = () => {
        if (!hasPendingTargets()) finish();
      };

      this.exitWaiters.add(checkDone);

      exitTimeout = setTimeout(() => {
        if (settled) return;
        tookTooLong(new Error(`${this.label} ACP process did not stop within ${STOP_WAIT_TIMEOUT_MS}ms.`));
        finish();
      }, STOP_WAIT_TIMEOUT_MS);
      exitTimeout.unref?.();

      void (async () => {
        if (transport) {
          if (sessionId) {
            let cancelTimer: ReturnType<typeof setTimeout> | undefined;
            const cancelPromise = (() => {
              try {
                return Promise.resolve(transport.connection.cancel({ sessionId })).catch(() => {});
              } catch {
                return Promise.resolve();
              }
            })();
            await Promise.race([
              cancelPromise,
              new Promise<void>((r) => {
                cancelTimer = setTimeout(r, 250);
                cancelTimer.unref?.();
              }),
            ]).finally(() => {
              if (cancelTimer) clearTimeout(cancelTimer);
            });
          }
          closeResources(transport);
        }
        if (settled) return;
        forceKill = setTimeout(() => {
          this.forgetExited();
          for (const proc of targets) {
            if (this.live.has(proc)) {
              killTree(proc, { detached: process.platform !== 'win32', gracePeriodMs: 250 });
            }
          }
        }, 500);
        forceKill.unref?.();
      })();
    });
  }

  private exitError(child: ChildProcess, code: number | null): Error {
    const stderr = this.printedLast.get(child)?.trim();
    return new Error(`${this.label} ACP process exited with code ${code}${stderr ? `: ${stderr}` : ''}`);
  }

  private forgetExited(): void {
    for (const child of this.live) {
      if (hasExited(child)) {
        this.live.delete(child);
      }
    }
  }
}
