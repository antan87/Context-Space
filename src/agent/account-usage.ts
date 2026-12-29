import { mkdirSync } from 'node:fs';
import type { AuthStatusResponse, InitializeResponse } from '@agentclientprotocol/sdk/unstable';
import { withTimeout, type AcpConnection, type AcpTransportFactory } from './acp/connection.js';
import { inspectAgent } from './acp/inspect.js';
import { CHAT_HARNESSES, reportsLimits, type ConversationAgent } from './acp/catalogue.js';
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

type Read = { limits?: ConversationLimits; plan?: string; checkedAt?: number; problem?: string; installed: boolean };

/** An agent that has just started may not know its account yet. It gets this long, and the limits wait no longer for it. */
const PLAN_TIMEOUT_MS = 3_000;
const PLAN_WAIT_MS = 250;

/** The active account's own label, such as "ChatGPT Plus". The answer also holds an email and an organisation: they stay here. */
export function planName(status: AuthStatusResponse): string | undefined {
  const accounts = Array.isArray(status?.accounts) ? status.accounts : [];
  const label = (accounts.find((account) => account.active) ?? accounts[0])?.label;
  const name = typeof label === 'string' ? label.trim() : '';
  return name && name.length <= 60 && !name.includes('@') ? name : undefined;
}

/** Undefined when the agent cannot tell. A plan that cannot be read never costs the limits. */
async function readPlan(connection: AcpConnection, initialized: InitializeResponse): Promise<string | undefined> {
  if (!initialized.agentCapabilities?.auth?.status || !connection.authStatus) return undefined;
  const deadline = Date.now() + PLAN_TIMEOUT_MS;
  try {
    while (Date.now() < deadline) {
      const status = await withTimeout(connection.authStatus(), deadline - Date.now(), 'Reading the plan');
      if (status.state !== 'unknown') return planName(status);
      await new Promise((resolve) => setTimeout(resolve, PLAN_WAIT_MS));
    }
  } catch { /* It could not tell. */ }
  return undefined;
}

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
        ...(read?.plan ? { plan: read.plan } : {}),
        ...(read?.checkedAt === undefined ? {} : { checkedAt: read.checkedAt }),
        ...(read?.problem ? { problem: read.problem } : {}),
      }];
    });
  }

  /** Asks every installed agent now. Calls made while a check runs share it. */
  refresh(): Promise<AccountUsage[]> {
    this.running ??= Promise.all(this.harnesses.map(async ([agent, harness]) => {
      const read = await this.read(agent, harness);
      // A failed check keeps the numbers of the last good one, beside the reason.
      const kept = this.last.get(agent);
      this.last.set(agent, read.problem && kept ? { ...read, limits: read.limits ?? kept.limits, plan: kept.plan, checkedAt: kept.checkedAt } : read);
    })).then(() => this.snapshot()).finally(() => { this.running = null; });
    return this.running;
  }

  private async read(agent: ConversationAgent, harness: ChatHarness): Promise<Read> {
    const quota = harness.accountQuota;
    let known: { limits: ConversationLimits | undefined; at: number } | undefined;
    try {
      const found = await harness.find({}, quota !== undefined);
      if (!found.ok) {
        const { issue, message } = found.failure;
        return { installed: issue !== 'missing-cli', ...(quota ? { problem: message } : {}) };
      }
      if (!quota) return { installed: true };
      const cwd = this.deps.cwd();
      if (quota.mode === 'cli') {
        mkdirSync(cwd, { recursive: true });
        const result = await quota.read(found.launch, { cwd, timeoutMs: this.deps.timeoutMs ?? READ_TIMEOUT_MS });
        if (!result.ok) return { installed: true, problem: result.problem };
        return this.answered(result.limits);
      }
      const plan = await inspectAgent(agent, found.launch, cwd, async (connection, initialized) => {
        // The plan is asked for beside the limits, so that waiting for it takes no extra time.
        const [, plan] = await Promise.all([
          (async () => {
            if (!initialized.agentCapabilities?.quota || !connection.quotaStatus) return;
            if (quota.needsSession) await connection.newSession({ cwd, mcpServers: [] });
            const limits = quota.read(await connection.quotaStatus());
            known = { limits, at: this.now() };
          })(),
          readPlan(connection, initialized),
        ]);
        return plan;
      }, this.deps);
      return this.answered(known?.limits, plan, known?.at);
    } catch {
      // The time ran out on the plan: the limits had already come.
      if (known) return this.answered(known.limits, undefined, known.at);
      return { installed: true, problem: `Could not read ${harness.name}'s usage. Check again in a moment.` };
    }
  }

  private now() { return (this.deps.now ?? Date.now)(); }

  /** The limits carry the time they came, not the time the plan did, so that a chat's newer report still wins. */
  private answered(limits: ConversationLimits | undefined, plan?: string, limitsAt?: number): Read {
    const checkedAt = this.now();
    return {
      installed: true, checkedAt, ...(plan ? { plan } : {}),
      limits: limits ? { ...limits, reportedAt: limitsAt ?? checkedAt } : { status: 'ok', resetsAt: null, windows: [] },
    };
  }
}
