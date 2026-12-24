/**
 * @module shared/harness-ids
 * The harnesses the app knows, in display order. Pure (no Node), so the GUI shares it: the
 * registry (src/harnesses/registry.ts) and the GUI's catalogue (gui/src/harnesses/catalogue.ts) each need one entry per id.
 */
export const HARNESS_IDS = ['claude', 'antigravity', 'codex', 'copilot', 'cursor', 'pi'] as const;

export type HarnessId = typeof HARNESS_IDS[number];

/** The one to start with when nothing names another. */
export const DEFAULT_HARNESS: HarnessId = 'antigravity';

/** The harnesses ContextSpace registers its MCP server with (`mcp: true` in the registry). */
export const MCP_HARNESS_IDS = ['claude', 'antigravity', 'codex', 'pi'] as const satisfies readonly HarnessId[];

export function isHarnessId(id: string): id is HarnessId {
  return (HARNESS_IDS as readonly string[]).includes(id);
}
