import type { ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createAcpTransport, type AcpTransportOptions } from './connection.js';
import { inspectAgent } from './inspect.js';

const fixture = fileURLToPath(new URL('../fixtures/fake-acp-agent.mjs', import.meta.url));
const profile = join(dirname(fixture), 'acp-profiles', 'codex.json');

const tempRoots: string[] = [];

async function makeTempDir(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'inspect-agent-'));
  tempRoots.push(root);
  return root;
}

afterEach(async () => {
  while (tempRoots.length > 0) {
    await rm(tempRoots.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

describe('inspectAgent', () => {
  it('awaits child process exit after a successful read so the discovery directory can be removed immediately', async () => {
    const root = await makeTempDir();
    const discoveryDir = join(root, 'discovery');
    let spawned: ChildProcess | undefined;

    const session = await inspectAgent(
      'codex',
      { command: process.execPath, args: [fixture, '--profile', profile], env: {}, shell: false },
      discoveryDir,
      (connection) => connection.newSession({ cwd: discoveryDir, mcpServers: [] }),
      {
        transport: (options: AcpTransportOptions) => {
          const created = createAcpTransport(options);
          spawned = created.process;
          return created;
        },
      },
    );

    expect(session.configOptions?.length).toBeGreaterThan(0);
    expect(spawned).toBeDefined();
    expect(spawned!.exitCode !== null || spawned!.signalCode !== null).toBe(true);
    await rm(discoveryDir, { recursive: true, force: true });
  });

  it('awaits child process exit after read throws so the discovery directory can be removed immediately', async () => {
    const root = await makeTempDir();
    const discoveryDir = join(root, 'discovery');
    let spawned: ChildProcess | undefined;

    await expect(
      inspectAgent(
        'codex',
        { command: process.execPath, args: [fixture, '--profile', profile], env: {}, shell: false },
        discoveryDir,
        async () => {
          throw new Error('read failed');
        },
        {
          transport: (options: AcpTransportOptions) => {
            const created = createAcpTransport(options);
            spawned = created.process;
            return created;
          },
        },
      ),
    ).rejects.toThrow('read failed');

    expect(spawned).toBeDefined();
    expect(spawned!.exitCode !== null || spawned!.signalCode !== null).toBe(true);
    await rm(discoveryDir, { recursive: true, force: true });
  });

  it('rejects promptly without waiting for exit timeout when the binary fails to spawn', async () => {
    const root = await makeTempDir();
    const discoveryDir = join(root, 'discovery');
    const startedAt = Date.now();
    let spawned: ChildProcess | undefined;

    await expect(
      inspectAgent(
        'codex',
        { command: join(root, 'no-such-agent-binary'), args: [], env: {}, shell: false },
        discoveryDir,
        (connection) => connection.newSession({ cwd: discoveryDir, mcpServers: [] }),
        {
          timeoutMs: 5_000,
          transport: (options: AcpTransportOptions) => {
            const created = createAcpTransport(options);
            spawned = created.process;
            return created;
          },
        },
      ),
    ).rejects.toThrow();

    expect(spawned?.pid).toBeUndefined();
    expect(Date.now() - startedAt).toBeLessThan(1_500);
  });
});
