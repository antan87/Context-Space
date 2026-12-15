import type { HarnessId } from '../../harnesses/registry.js';
import { antigravityReviewer } from './harnesses/antigravity.js';
import { claude } from './harnesses/claude.js';
import { codex } from './harnesses/codex.js';
import type { ChatHarness } from './types.js';

export const CHAT_HARNESSES = { claude, codex } satisfies Partial<Record<HarnessId, ChatHarness>>;

export type ConversationAgent = keyof typeof CHAT_HARNESSES;

export function isConversationAgent(value: unknown): value is ConversationAgent {
  return typeof value === 'string' && Object.hasOwn(CHAT_HARNESSES, value);
}

type AdapterHooks = Pick<ChatHarness, 'editMode' | 'mcp' | 'explainError'>;

const LEGACY_ADAPTER_HOOKS: ReadonlyMap<string, AdapterHooks> = new Map([
  ['antigravity', antigravityReviewer],
]);

export function getAdapterHooks(id: string | undefined): AdapterHooks | undefined {
  if (isConversationAgent(id)) return CHAT_HARNESSES[id];
  return id === undefined ? undefined : LEGACY_ADAPTER_HOOKS.get(id);
}
