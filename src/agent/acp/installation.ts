import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker, parentPort, workerData } from 'node:worker_threads';
import { findPackageRoot } from '../../utils/package-root.js';
import type { ChatAgentInfo } from '../conversation-types.js';
import { CHAT_HARNESSES } from './catalogue.js';
import type { LookupContext } from './types.js';

const cacheDuration = 5_000;

export async function inspectChatAgents(context: LookupContext = {}): Promise<ChatAgentInfo[]> {
  return Promise.all(Object.entries(CHAT_HARNESSES).map(async ([id, harness]) => {
    const result = await harness.find(context, false);
    return {
      id,
      name: harness.name,
      installed: result.ok,
      problem: result.ok ? undefined : result.failure.message,
      recoveryCommand: result.ok ? undefined : result.failure.recoveryCommand,
      permissionNote: harness.permissionNote,
    };
  }));
}

function inspectInWorker(): Promise<ChatAgentInfo[]> {
  // Executable discovery walks PATH and resolves shims with synchronous filesystem calls.
  return new Promise((resolve, reject) => {
    const workerUrl = import.meta.url.endsWith('/installation.js') || import.meta.url.endsWith('/installation.ts')
      ? new URL(import.meta.url)
      : pathToFileURL(path.join(findPackageRoot(import.meta.url, 3), 'dist', 'agent', 'acp', 'installation.js'));
    const worker = new Worker(workerUrl, { execArgv: [], workerData: 'inspect-chat-agents' });
    const deadline = setTimeout(() => {
      reject(new Error('Agent installation check timed out.'));
      void worker.terminate();
    }, 7_000);
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', () => {
      clearTimeout(deadline);
      reject(new Error('Agent installation check exited without a result.'));
    });
  });
}

export function cacheChatAgents(inspect = inspectInWorker): (refresh?: boolean) => Promise<ChatAgentInfo[]> {
  let expires = 0;
  let result: Promise<ChatAgentInfo[]> | undefined;
  return (refresh = false) => {
    if (!result || Date.now() >= expires || (refresh && expires !== Infinity)) {
      expires = Infinity; // Share an in-flight check across requests.
      result = inspect().then((agents) => {
        expires = Date.now() + cacheDuration;
        return agents;
      }, (error) => {
        result = undefined;
        throw error;
      });
    }
    return result;
  };
}

if (parentPort && workerData === 'inspect-chat-agents') {
  parentPort.postMessage(await inspectChatAgents());
}
