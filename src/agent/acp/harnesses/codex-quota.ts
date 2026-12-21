import type { QuotaMeter, QuotaStatusResponse } from '@agentclientprotocol/sdk/unstable';
import type { ConversationLimits, ConversationLimitWindow } from '../../conversation-types.js';

/** The pool of the plan itself. Other pools are for one model, or for bought credits. */
const PLAN_POOL = 'codex';
const CREDITS_POOL = 'credits';
const WINDOW_NAMES: Record<string, string> = { PT5H: 'Five-hour', P7D: 'Weekly' };

const time = (value: string | null | undefined): number | null => {
  const at = value ? Date.parse(value) : NaN;
  return Number.isFinite(at) ? at : null;
};

function readMeter(meter: QuotaMeter, model: string | null): ConversationLimitWindow {
  const name = WINDOW_NAMES[meter.window ?? ''] ?? meter.label?.replace(/ limit$/i, '') ?? 'Usage';
  const used = meter.usedPercent;
  return {
    label: model ? `${name} ${model} limit` : `${name} limit`,
    usedPercent: typeof used === 'number' && Number.isFinite(used) ? Math.min(100, Math.max(0, Math.round(used))) : null,
    resetsAt: time(meter.resetsAt),
    status: meter.status === 'exceeded' ? 'reached' : 'ok',
  };
}

/**
 * Codex's account quota, as codex-acp answers `quota/status`. The account counts as reached only when the plan's own
 * pool is used up and no bought credits carry on after it. No pools (an API key) means there are no limits to show.
 */
export function readCodexQuota(quota: QuotaStatusResponse): ConversationLimits | undefined {
  if (!Array.isArray(quota?.pools)) return undefined;
  const plan = quota.pools.find((pool) => pool.poolId === PLAN_POOL);
  const windows = quota.pools
    .filter((pool) => pool.poolId !== CREDITS_POOL)
    .sort((a, b) => Number(b.poolId === PLAN_POOL) - Number(a.poolId === PLAN_POOL))
    .flatMap((pool) => (pool.meters ?? []).map((meter) => readMeter(meter, pool.poolId === PLAN_POOL ? null : pool.label ?? pool.poolId)));
  const credits = quota.pools.some((pool) => pool.poolId === CREDITS_POOL && pool.state === 'available');
  const usedUp = plan?.state === 'exhausted' || (!plan?.state && plan?.meters?.some((meter) => meter.status === 'exceeded'));
  return { status: usedUp && !credits ? 'reached' : 'ok', resetsAt: null, windows };
}
