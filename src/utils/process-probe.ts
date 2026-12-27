/**
 * @module utils/process-probe
 * Async subprocess probe with bounded timeout and cross-platform process-tree termination.
 */
import { spawn } from 'node:child_process';
import { terminateProcessTree } from './kill-tree.js';

export const DEFAULT_PROBE_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024;

export interface ProcessProbeOptions {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  timeoutMs?: number;
  shell?: boolean;
  maxOutputBytes?: number;
  signal?: AbortSignal;
}

export interface ProcessProbeResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  error?: string;
}

export function runProcessProbe(
  command: string,
  args: string[],
  options: ProcessProbeOptions = {},
): Promise<ProcessProbeResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  const detached = process.platform !== 'win32';
  const spawnCommand = options.shell && !/^".*"$/.test(command) ? `"${command}"` : command;

  return new Promise((resolve) => {
    if (options.signal?.aborted) {
      resolve({
        exitCode: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        error: 'Command aborted',
      });
      return;
    }

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(spawnCommand, args, {
        env: options.env,
        ...(options.cwd ? { cwd: options.cwd } : {}),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        shell: options.shell ?? false,
        detached,
      });
    } catch (error) {
      resolve({
        exitCode: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    let timedOut = false;
    let outputOverflow = false;

    const collect = (chunks: Buffer[], getBytes: () => number, setBytes: (n: number) => void) =>
      (chunk: Buffer | string) => {
        const current = getBytes();
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        if (current + buf.length > maxOutputBytes) {
          outputOverflow = true;
        }
        if (current >= maxOutputBytes) return;
        const remaining = maxOutputBytes - current;
        const slice = buf.length > remaining ? buf.subarray(0, remaining) : buf;
        chunks.push(slice);
        setBytes(current + slice.length);
      };

    child.stdout?.on('data', collect(stdoutChunks, () => stdoutBytes, (n) => { stdoutBytes = n; }));
    child.stderr?.on('data', collect(stderrChunks, () => stderrBytes, (n) => { stderrBytes = n; }));
    child.stdout?.on('error', () => {});
    child.stderr?.on('error', () => {});

    const formatOutput = () => ({
      stdout: Buffer.concat(stdoutChunks).toString('utf8'),
      stderr: Buffer.concat(stderrChunks).toString('utf8'),
    });

    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdout?.destroy();
      child.stderr?.destroy();
      const { stdout, stderr } = formatOutput();
      void terminateProcessTree(child, { detached }).then(() => {
        resolve({
          exitCode: null,
          stdout,
          stderr,
          timedOut: false,
          error: 'Command aborted',
        });
      });
    };

    const cleanupAbort = () => {
      options.signal?.removeEventListener('abort', onAbort);
    };

    options.signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      timedOut = true;
      cleanupAbort();
      child.stdout?.destroy();
      child.stderr?.destroy();
      const { stdout, stderr } = formatOutput();
      void terminateProcessTree(child, { detached }).then(() => {
        resolve({
          exitCode: null,
          stdout,
          stderr,
          timedOut: true,
          error: `Command timed out after ${timeoutMs}ms`,
        });
      });
    }, timeoutMs);
    timer.unref?.();

    child.once('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanupAbort();
      const { stdout, stderr } = formatOutput();
      resolve({
        exitCode: null,
        stdout,
        stderr,
        timedOut: false,
        error: error.message,
      });
    });

    child.once('close', (code, signal) => {
      if (settled || timedOut) return;
      settled = true;
      clearTimeout(timer);
      cleanupAbort();
      const { stdout, stderr } = formatOutput();
      const overflowError = outputOverflow
        ? `Process output exceeded ${maxOutputBytes} bytes`
        : undefined;
      resolve({
        exitCode: code,
        stdout,
        stderr,
        timedOut: false,
        error: signal ? `Process terminated by signal ${signal}` : overflowError,
      });
    });
  });
}
