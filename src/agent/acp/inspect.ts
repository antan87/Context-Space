import { mkdirSync } from 'node:fs';
import * as acp from '@agentclientprotocol/sdk/unstable';
import { BRAND_NAME } from '../../utils/constants.js';
import type { ConversationAgent } from './catalogue.js';
import { createAcpTransport, withTimeout, type AcpAdapterClient, type AcpConnection, type AcpTransportFactory } from './connection.js';
import { killTree } from './kill-tree.js';
import type { Launch } from './types.js';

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
    child?.stdin?.end();
    killTree(child, { detached: process.platform !== 'win32' });
  }
}
