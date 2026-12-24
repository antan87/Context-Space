import type { AccountUsage } from '../../../src/agent/conversation-types.js';
import { isModelLimit, shortLimitName } from '../../../src/agent/usage-limits.js';
import { formatReset, usageAttention } from '../features/chat/chatLimits.js';

export interface UsageButton {
  tone: 'normal' | 'near' | 'reached';
  text: string;
}

/**
 * The top bar's button: "Usage" while every account has room, else the one limit that matters, as
 * "Claude 5-hour 91%" or "Claude back Thu 13:00".
 */
export function usageButton(accounts: readonly AccountUsage[], now = Date.now()): UsageButton {
  const attention = usageAttention(accounts, now);
  if (!attention) return { tone: 'normal', text: 'Usage' };
  const { name, reached, window, resetsAt } = attention;
  const limit = window ? shortLimitName(window.label) : null;
  if (!reached) {
    const share = window?.usedPercent == null ? 'close to limit' : `${window.usedPercent}%`;
    return { tone: 'near', text: [name, limit, share].filter(Boolean).join(' ') };
  }
  // A limit for one model leaves the account usable, so it never reads as the account being out.
  if (window && isModelLimit(window)) return { tone: 'reached', text: `${name} ${limit} reached` };
  return { tone: 'reached', text: resetsAt === null ? `${name} limit reached` : `${name} back ${formatReset(resetsAt, now)}` };
}
