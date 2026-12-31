import { createRequire } from 'node:module';
import type { QuotaStatusResponse } from '@agentclientprotocol/sdk/unstable';
import { dirname, join } from 'node:path';
import { REGISTERED_SERVER_NAMES } from '../../acp-mcp-config.js';
import { classifyInstalledAgentError, detectClaudeCliStatus, hasClaudeAuthEnv } from '../../../harnesses/cliAvailability.js';
import { HARNESSES } from '../../../harnesses/registry.js';
import { findBridged } from '../launch.js';
import type { ConversationLimitStatus, ConversationLimitWindow, ConversationLimits } from '../../conversation-types.js';
import type { ChatHarness } from '../types.js';

const require = createRequire(import.meta.url);
const bridgeEntry = () => join(dirname(require.resolve('@agentclientprotocol/claude-agent-acp/package.json')), 'dist', 'index.js');

export const claude: ChatHarness = {
  name: 'Claude',
  loginCommand: `${HARNESSES.claude.binary} /login`,
  editMode: { from: 'default', to: 'acceptEdits' },
  skillPrefix: '/',
  subagentsReported: true,
  startsOwnTurns: true,
  find: (ctx, checkSignIn) => findBridged('claude', 'CLAUDE_CODE_EXECUTABLE', bridgeEntry, ctx,
    checkSignIn ? async (launch, probe) => detectClaudeCliStatus({
      hasBinary: true,
      env: launch.env,
      authStatus: hasClaudeAuthEnv(launch.env) ? undefined : await probe(launch, ['auth', 'status', '--json']),
    }) : undefined),
  mcp: {
    sessionMeta: () => ({ claudeCode: { options: {
      disallowedTools: REGISTERED_SERVER_NAMES.map((name) => `mcp__${name}`),
      mcpServersDelivery: 'argv',
      // Blocking the tools still starts the person's own registration of ContextSpace beside this chat's server.
      // Denying the servers keeps them from starting. Denials from every settings source add up, so theirs still count.
      settings: { deniedMcpServers: REGISTERED_SERVER_NAMES.map((serverName) => ({ serverName })) },
      // In the flag: the bridge's own choice needs Claude Code 2.1.327, and an older one would not start.
      settingsDelivery: 'argv',
    } } }),
    onlyServerMeta: (server, prompt) => ({
      systemPrompt: prompt,
      claudeCode: { options: {
        tools: [],
        allowedTools: [`mcp__${server}`],
        // The person's own settings, hooks, plugins, memory and servers stay out.
        settingSources: [], strictMcpConfig: true, plugins: [], skills: [],
        mcpServersDelivery: 'argv',
      } },
    }),
  },
  explainError: (error) => classifyInstalledAgentError('claude', error),
  readLimits: (meta) => readClaudeLimits(meta['_claude/rateLimit']),
  // A chat keeps to what its turns report (`readLimits`), which also carries Claude's own warnings.
  accountQuota: { needsSession: true, read: (quota: QuotaStatusResponse) => readClaudeQuota(quota) },
  readMcpStatus: (meta) => readClaudeMcpStatus(meta.claudeCode),
};

/**
 * The bridge reports a server the client handed it that failed or needs a sign-in, once per session, as a message
 * whose `_meta.claudeCode` is `{ kind: "mcpServerStatus", server | servers, status }`. Servers from the person's own
 * Claude settings are left to `/mcp`.
 */
export function readClaudeMcpStatus(value: unknown): { servers: string[]; status: string } | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const report = value as { kind?: unknown; server?: unknown; servers?: unknown; status?: unknown };
  if (report.kind !== 'mcpServerStatus' || typeof report.status !== 'string') return undefined;
  const servers = typeof report.server === 'string' ? [report.server]
    : Array.isArray(report.servers) ? report.servers.filter((name): name is string => typeof name === 'string') : [];
  const named = servers.filter((name) => name.trim()).slice(0, 50);
  return named.length ? { servers: named, status: report.status } : undefined;
}

const WINDOW_LABELS: Record<string, string> = {
  five_hour: 'Five-hour limit', seven_day: 'Weekly limit', seven_day_opus: 'Weekly Opus limit',
  seven_day_sonnet: 'Weekly Sonnet limit', overage: 'Extra usage',
};
const STATUS: Record<string, ConversationLimitStatus> = { allowed: 'ok', allowed_warning: 'warning', rejected: 'reached' };
/** A map entry for a key the agent sent: only the map's own entries, never `constructor` or `toString`. */
const own = <T>(map: Record<string, T>, key: unknown): T | undefined =>
  typeof key === 'string' && Object.hasOwn(map, key) ? map[key] : undefined;
const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const finite = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) ? value : undefined;

/**
 * Claude's SDKRateLimitInfo, as claude-agent-acp attaches it to a usage update: `utilization` is a
 * fraction and `resetsAt` is in seconds (design/evidence/sbd4s3-limits-2026-12-18).
 */
export function readClaudeLimits(raw: unknown): ConversationLimits | undefined {
  const info = record(raw);
  const status = own(STATUS, info?.status);
  if (!info || !status) return undefined;
  const seconds = (value: unknown) => { const at = finite(value); return at !== undefined && at > 0 ? at * 1000 : null; };
  const windows: ConversationLimitWindow[] = [];
  for (const [kind, value] of Object.entries(record(info.unifiedWindows) ?? {})) {
    const window = record(value);
    if (!window) continue;
    const used = finite(window.utilization);
    windows.push({
      label: own(WINDOW_LABELS, kind) ?? 'Usage limit',
      usedPercent: used === undefined ? null : Math.min(100, Math.max(0, Math.round(used * 100))),
      resetsAt: seconds(window.resetsAt),
      status: own(STATUS, window.status) ?? 'ok',
    });
  }
  if (!windows.length && typeof info.rateLimitType === 'string') {
    const used = finite(info.utilization);
    windows.push({
      label: own(WINDOW_LABELS, info.rateLimitType) ?? 'Usage limit',
      usedPercent: used === undefined ? null : Math.min(100, Math.max(0, Math.round(used * 100))),
      resetsAt: seconds(info.resetsAt), status,
    });
  }
  return { status, resetsAt: seconds(info.resetsAt), windows };
}

const METER_WINDOWS: Record<string, string> = { PT5H: 'Five-hour', P7D: 'Weekly' };
const METER_STATUS: Record<string, ConversationLimitStatus> = { warning: 'warning', exceeded: 'reached' };

/**
 * Claude's `quota/status` answer: a `plan` pool, one pool for each model with its own weekly window ("Opus weekly"),
 * and extra usage, which carries on after a full plan. The same labels as a chat's reports, so the two merge.
 */
export function readClaudeQuota(quota: QuotaStatusResponse): ConversationLimits | undefined {
  if (!Array.isArray(quota?.pools) || !quota.pools.length) return undefined;
  const windows: ConversationLimitWindow[] = [];
  for (const pool of quota.pools) {
    if (pool.poolId === 'extra_usage') continue;
    const model = pool.poolId === 'plan' ? null : (pool.label ?? pool.poolId).replace(/ weekly$/i, '');
    for (const meter of pool.meters ?? []) {
      const name = METER_WINDOWS[meter.window ?? ''] ?? meter.label?.replace(/ limit$/i, '') ?? 'Usage';
      const used = finite(meter.usedPercent);
      const at = meter.resetsAt ? Date.parse(meter.resetsAt) : NaN;
      windows.push({
        label: model ? `${name} ${model} limit` : `${name} limit`,
        usedPercent: used === undefined ? null : Math.min(100, Math.max(0, Math.round(used))),
        resetsAt: Number.isFinite(at) ? at : null,
        status: own(METER_STATUS, meter.status) ?? 'ok',
      });
    }
  }
  const extra = quota.pools.some((pool) => pool.poolId === 'extra_usage' && pool.state === 'available');
  const status = !extra && windows.some((window) => window.status === 'reached') ? 'reached'
    : windows.some((window) => window.status === 'warning') ? 'warning' : 'ok';
  return { status, resetsAt: null, windows };
}
