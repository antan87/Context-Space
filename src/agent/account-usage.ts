import { mkdirSync } from 'node:fs';
import * as acp from '@agentclientprotocol/sdk/unstable';
import { BRAND_NAME } from '../utils/constants.js';
import { createAcpTransport, type AcpTransportFactory } from './AcpCliAdapter.js';
import { CHAT_HARNESSES, reportsLimits, type ConversationAgent } from './acp/catalogue.js';
import { killTree } from './acp/kill-tree.js';
import type { ChatHarness } from './acp/types.js';
import type { AccountUsage, ConversationLimits } from './conversation-types.js';

/** How long one agent has to answer the whole check. */
const READ_TIMEOUT_MS = 20_000;

export interface LimitReport {
  agent: string;
  limits: ConversationLimits;
}

export interface AccountUsageDeps {
  /** A folder of the app's own for the check to start in, so that it belongs to no workspace. */
  cwd: () => string;
  /** What open chats have reported; it is used when newer than the last check. */
  chatReports?: () => LimitReport[];
  harnesses?: Partial<Record<ConversationAgent, ChatHarness>>;
  transport?: AcpTransportFactory;
  timeoutMs?: number;
  now?: () => number;
}

type Read = { limits?: ConversationLimits; problem?: string; installed: boolean };

/**
 * One account's windows from every report of it, oldest first, so that a newer report of a window wins. A chat's
 * report names only the windows its turn touched, and must not drop the others.
 */
export function mergeLimits(reports: readonly ConversationLimits[]): ConversationLimits | null {
  const inOrder = [...reports].sort((a, b) => (a.reportedAt ?? 0) - (b.reportedAt ?? 0));
  const newest = inOrder.at(-1);
  if (!newest) return null;
  // The fullest report sets the order, so a chat's short report does not move the rows around.
  const fullest = inOrder.reduce((most, report) => (report.windows.length > most.windows.length ? report : most), newest);
  const windows = new Map(fullest.windows.map((window) => [window.label, window]));
  for (const report of inOrder) for (const window of report.windows) windows.set(window.label, window);
  return { ...newest, windows: [...windows.values()] };
}

/** Reads the AI accounts' limits without a chat or a message. It starts an agent only when asked to `refresh`. */
export class AccountUsageReader {
  private readonly last = new Map<ConversationAgent, Read>();
  private running: Promise<AccountUsage[]> | null = null;

  constructor(private readonly deps: AccountUsageDeps) {}

  private get harnesses() {
    return Object.entries(this.deps.harnesses ?? CHAT_HARNESSES) as [ConversationAgent, ChatHarness][];
  }

  /** What is known now, from the last check and the open chats. Starts nothing. */
  snapshot(): AccountUsage[] {
    const reports = this.deps.chatReports?.() ?? [];
    return this.harnesses.flatMap(([agent, harness]) => {
      const read = this.last.get(agent);
      const chats = reports.filter((report) => report.agent === agent).map((report) => report.limits);
      if (read?.installed === false && !chats.length) return [];
      const limits = mergeLimits([...(read?.limits ? [read.limits] : []), ...chats]);
      // Before the first check an agent with nothing to tell is left out: it may not be installed at all.
      if (!read && !limits) return [];
      return [{
        agent, name: harness.name,
        reported: harness.accountQuota !== undefined || reportsLimits(agent),
        limits,
        ...(read?.problem ? { problem: read.problem } : {}),
      }];
    });
  }

  /** Asks every installed agent now. Calls made while a check runs share it. */
  refresh(): Promise<AccountUsage[]> {
    this.running ??= Promise.all(this.harnesses.map(async ([agent, harness]) => {
      const read = await this.read(agent, harness);
      // A failed check keeps the numbers of the last good one, beside the reason.
      const kept = this.last.get(agent)?.limits;
      this.last.set(agent, !read.limits && read.problem && kept ? { ...read, limits: kept } : read);
    })).then(() => this.snapshot()).finally(() => { this.running = null; });
    return this.running;
  }

  private async read(agent: ConversationAgent, harness: ChatHarness): Promise<Read> {
    const quota = harness.accountQuota;
    try {
      const found = await harness.find({}, quota !== undefined);
      if (!found.ok) {
        const { issue, message } = found.failure;
        return { installed: issue !== 'missing-cli', ...(quota ? { problem: message } : {}) };
      }
      if (!quota) return { installed: true };
      const cwd = this.deps.cwd();
      mkdirSync(cwd, { recursive: true });
      if (quota.mode === 'cli') {
        const result = await quota.read(found.launch, { cwd, timeoutMs: this.deps.timeoutMs ?? READ_TIMEOUT_MS });
        if (!result.ok) return { installed: true, problem: result.problem };
        return {
          installed: true,
          limits: result.limits
            ? { ...result.limits, reportedAt: (this.deps.now ?? Date.now)() }
            : { status: 'ok', resetsAt: null, windows: [] },
        };
      }
      const { command, args, env, shell } = found.launch;
      const transport = (this.deps.transport ?? createAcpTransport)({
        executable: command, args, env, shell, cwd, harness: agent,
        // Nothing is asked of the agent, so anything it asks for is refused.
        client: { requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }), sessionUpdate: () => {} },
      });
      // A program that cannot start, or closes its input early, reports it as an event that would end the app unheard.
      // The closed connection is what reports the failure. Its error output is drained so that it never fills up.
      transport.process?.on?.('error', () => {});
      transport.process?.stdin?.on?.('error', () => {});
      transport.process?.stderr?.resume?.();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const limits = await Promise.race([
          (async () => {
            const { connection } = transport;
            const initialized = await connection.initialize({
              protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {}, clientInfo: { name: BRAND_NAME, version: '2.0.0' },
            });
            if (!initialized.agentCapabilities?.quota || !connection.quotaStatus) return undefined;
            if (quota.needsSession) await connection.newSession({ cwd, mcpServers: [] });
            return quota.read(await connection.quotaStatus());
          })(),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => reject(new Error('timed out')), this.deps.timeoutMs ?? READ_TIMEOUT_MS);
          }),
          // A process that ends without answering would otherwise be waited for until the timeout.
          transport.connection.closed.then(() => { throw new Error('closed'); }),
        ]);
        return { installed: true, limits: limits ? { ...limits, reportedAt: (this.deps.now ?? Date.now)() } : { status: 'ok', resetsAt: null, windows: [] } };
      } finally {
        clearTimeout(timer);
        transport.process?.stdin?.end();
        killTree(transport.process, { detached: process.platform !== 'win32' });
      }
    } catch {
      return { installed: true, problem: `Could not read ${harness.name}'s usage. Check again in a moment.` };
    }
  }
}
