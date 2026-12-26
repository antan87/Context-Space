import type { ChildProcess } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import * as acp from '@agentclientprotocol/sdk/unstable';
import { BRAND_NAME } from '../../utils/constants.js';
import type { ConversationAgent } from './catalogue.js';
import { createAcpTransport, withTimeout, type AcpAdapterClient, type AcpConnection, type AcpTransportFactory } from './connection.js';
import { terminateProcessTree } from './kill-tree.js';
import type { Launch } from './types.js';

function waitForChildExit(child: ChildProcess | null | undefined, timeoutMs = 2_000): Promise<void> {
  if (!child?.pid || child.exitCode != null || child.signalCode != null || typeof child.once !== 'function') {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let settled = false;
    const remove = (event: 'exit' | 'close' | 'error') => {
      if (typeof child.off === 'function') child.off(event, finish);
      else child.removeListener?.(event, finish);
    };
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      remove('exit');
      remove('close');
      remove('error');
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    timer.unref?.();
    child.once('exit', finish);
    child.once('close', finish);
    child.once('error', finish);
  });
}

/** Read agent metadata in an app-owned directory without granting permissions or sending a prompt. */
export async function inspectAgent<T>(
  agent: ConversationAgent,
  launch: Launch,
  cwd: string,
  read: (connection: AcpConnection, initialized: acp.InitializeResponse) => Promise<T>,
  options: { transport?: AcpTransportFactory; timeoutMs?: number; sessionUpdate?: AcpAdapterClient['sessionUpdate'] } = {},
): Promise<T> {
  mkdirSync(cwd, { recursive: true });
  const { command, args, env, shell } = launch;
  const { process: child, connection } = (options.transport ?? createAcpTransport)({
    executable: command, args, env, shell, cwd, harness: agent,
    client: {
      requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
      sessionUpdate: options.sessionUpdate ?? (() => {}),
    },
  });
  // Transport closure reports launch and pipe errors. Drain stderr to avoid blocking the child.
  child?.on?.('error', () => {});
  child?.stdin?.on?.('error', () => {});
  child?.stderr?.resume?.();
  try {
    const response = connection.initialize({
      protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {}, clientInfo: { name: BRAND_NAME, version: '2.0.0' },
    }).then(initialized => read(connection, initialized));
    return await withTimeout(Promise.race([
      response,
      connection.closed.then(() => { throw new Error('Agent closed the connection.'); }),
    ]), options.timeoutMs ?? 20_000, 'Reading agent settings');
  } finally {
    try { child?.stdin?.end(); } catch {}
    try { void Promise.resolve(connection.close?.()).catch(() => {}); } catch {}
    await terminateProcessTree(child, { detached: process.platform !== 'win32' });
    await waitForChildExit(child);
  }
}
