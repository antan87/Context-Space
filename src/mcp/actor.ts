/**
 * The name a change made through an MCP tool is recorded under: what the caller says it is, or else the AI tool this
 * server was started for. Never `user`, which is the person at the app.
 */
export async function mcpActorName(harness?: string): Promise<string> {
  const { boardActorName } = await import('../core/board/board.js');
  const actor = boardActorName(harness) ?? boardActorName(process.env.CTXSPACE_HARNESS);
  return !actor || actor === 'user' ? 'ai' : actor;
}
