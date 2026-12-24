import type { Hono, MiddlewareHandler } from 'hono';
import type { AccountUsageReader } from '../agent/account-usage.js';
import { dashboardSessionAccess, hasDashboardSession, trustedDashboardRequest } from '../terminal/routes.js';

/** Account usage for the top bar. GET answers from what is known; only POST starts the agents to ask them. */
export function registerUsageRoutes(app: Hono, reader: AccountUsageReader, access = dashboardSessionAccess): void {
  const requireDashboard: MiddlewareHandler = async (c, next) => {
    c.header('Cache-Control', 'no-store');
    if (!trustedDashboardRequest(c) || !hasDashboardSession(c, access)) {
      return c.json({ error: 'Usage is only available in the local ContextSpace window.' }, 403);
    }
    await next();
  };
  app.get('/api/usage', requireDashboard, (c) => c.json(reader.snapshot()));
  app.post('/api/usage/check', requireDashboard, async (c) => c.json(await reader.refresh()));
}
