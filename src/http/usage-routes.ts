import type { Hono, MiddlewareHandler } from 'hono';
import type { AccountUsageReader } from '../agent/account-usage.js';
import type { TokenUsageReader } from '../core/sessions/token-usage.js';
import type { GlobalSkillsReport } from '../shared/global-skills.js';
import { isUsageRange } from '../shared/token-usage.js';
import { dashboardSessionAccess, hasDashboardSession, trustedDashboardRequest } from '../terminal/routes.js';

/** Account usage for the top bar. GET answers from what is known; only POST starts the agents to ask them. */
export function registerUsageRoutes(
  app: Hono, reader: AccountUsageReader, local: { tokens: Pick<TokenUsageReader, 'report'>; skills: () => Promise<GlobalSkillsReport> },
  access = dashboardSessionAccess,
): void {
  const requireDashboard: MiddlewareHandler = async (c, next) => {
    c.header('Cache-Control', 'no-store');
    if (!trustedDashboardRequest(c) || !hasDashboardSession(c, access)) {
      return c.json({ error: 'Usage is only available in the local ContextSpace window.' }, 403);
    }
    await next();
  };
  app.get('/api/usage', requireDashboard, (c) => c.json(reader.snapshot()));
  app.post('/api/usage/check', requireDashboard, async (c) => c.json(await reader.refresh()));
  /** Tokens from the tools' own logs. It reads files on this computer and starts no agent. */
  app.get('/api/usage/tokens', requireDashboard, async (c) => {
    const range = c.req.query('range') ?? '7d';
    if (!isUsageRange(range)) return c.json({ error: 'Choose 24h, 7d or 30d.' }, 400);
    return c.json(await local.tokens.report(range));
  });
  /** The skills every AI tool loads in all workspaces. Names and sizes only: no path and no text of a skill. */
  app.get('/api/usage/skills', requireDashboard, async (c) => c.json(await local.skills()));
}
