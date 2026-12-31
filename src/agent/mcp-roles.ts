/**
 * @module agent/mcp-roles
 * How much an assistant may do with the ContextSpace tools. The chat picks one when it starts an assistant, and
 * `mcp/tools.ts` says which tools each one gets.
 */

/** Agent execution role for scoped tool surfaces. */
export const AGENT_ROLES = ['full', 'developer', 'interactive', 'readonly', 'review', 'ci', 'dashboards'] as const;
export type AgentRole = typeof AGENT_ROLES[number];

export function isAgentRole(value: unknown): value is AgentRole {
  return typeof value === 'string' && (AGENT_ROLES as readonly string[]).includes(value);
}
