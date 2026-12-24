import type { HarnessId } from '../../harnesses/registry.js';
import { antigravity } from './harnesses/antigravity.js';
import { claude } from './harnesses/claude.js';
import { codex } from './harnesses/codex.js';
import type { ChatHarness } from './types.js';

export const CHAT_HARNESSES = { claude, codex, antigravity } satisfies Partial<Record<HarnessId, ChatHarness>>;

export type ConversationAgent = keyof typeof CHAT_HARNESSES;

/** The agent of a saved chat that does not say which one it had. */
export const DEFAULT_CONVERSATION_AGENT: ConversationAgent = 'claude';

export function isConversationAgent(value: unknown): value is ConversationAgent {
  return typeof value === 'string' && Object.hasOwn(CHAT_HARNESSES, value);
}

type AdapterHooks = Pick<ChatHarness, 'editMode' | 'mcp' | 'explainError' | 'turnLongAllowIds' | 'readLimits' | 'readQuota' | 'readMcpStatus' | 'subagentsReported'>;

export function getAdapterHooks(id: string | undefined): AdapterHooks | undefined {
  return isConversationAgent(id) ? CHAT_HARNESSES[id] : undefined;
}

/** Whether this kind of agent tells its account's usage limits at all. */
export function reportsLimits(agent: ConversationAgent): boolean {
  const { readLimits, readQuota } = CHAT_HARNESSES[agent];
  return Boolean(readLimits ?? readQuota);
}
