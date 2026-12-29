/**
 * @module http/dashboard-routes
 * Global vendor/connection endpoints and workspace-scoped dashboard routes. No vendor is named here: vendors are JSON
 * descriptions validated and queried by core/dashboard. Every response sends `Cache-Control: no-store`, and keys never
 * leave the server.
 */

import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { DashboardError, Dashboards } from '../core/dashboard/index.js';
import { ArchivedWorkspaceError } from '../core/workspace/archive-guard.js';
import { DASHBOARD_RANGES, type DashboardRange } from '../shared/dashboard.js';
import { PathAccessError, errorResponse } from './request.js';
import { HttpJsonError, formatZodIssue, parseJsonBody, workspaceRoute, type WorkspaceResolver } from './workspace-middleware.js';

const VENDOR_BODY_LIMIT = 256 * 1024;
const CONNECTION_BODY_LIMIT = 64 * 1024;
const WIDGET_BODY_LIMIT = 128 * 1024;

const rangeSchema = z.union([z.literal(3), z.literal(24), z.literal(168)]);

const allowSchema = z.strictObject({
  digest: z.string().trim().min(1).max(128),
  connection: z.string().trim().min(1).max(128),
});

const agentsSchema = z.strictObject({ connection: z.string().trim().min(1).max(128), on: z.boolean() });

const previewSchema = z.strictObject({
  widget: z.unknown(),
  connection: z.string().trim().min(1).max(128),
  range: rangeSchema.optional(),
});

function jsonLimit(maxSize: number) {
  return bodyLimit({
    maxSize,
    onError: (c) => c.json({ error: 'That request is too large.' }, 413),
  });
}

async function readRawJson(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    throw new HttpJsonError(400, 'The request must be JSON.');
  }
}

function parseRangeQuery(raw: string | undefined): DashboardRange {
  if (raw === undefined || raw === '') return 3;
  if (raw === '3' || raw === '24' || raw === '168') return Number(raw) as DashboardRange;
  throw new HttpJsonError(400, `range must be one of ${DASHBOARD_RANGES.join(', ')}.`);
}

function requiredParam(c: Context, name: string): string {
  const value = c.req.param(name);
  if (!value) throw new HttpJsonError(400, `Missing ${name}.`);
  return value;
}

function mapDashboardError(c: Context, error: unknown): Response {
  if (error instanceof HttpJsonError) {
    return c.json({ error: error.message, ...(error.extra ?? {}) }, error.status);
  }
  if (error instanceof DashboardError) {
    const status = error.kind === 'missing' ? 404 : error.kind === 'changed' ? 409 : 400;
    return c.json({ error: error.message, code: error.kind }, status);
  }
  if (error instanceof z.ZodError) {
    return c.json({ error: formatZodIssue(error) }, 400);
  }
  if (error instanceof SyntaxError) {
    return c.json({ error: 'Invalid request.' }, 400);
  }
  if (error instanceof PathAccessError) {
    return c.json({ error: error.message }, 400);
  }
  if (error instanceof ArchivedWorkspaceError) {
    return c.json({ error: error.message, code: error.code }, 409);
  }
  return errorResponse(c, error);
}

async function widgetViewFor(dashboards: Dashboards, root: string, widgetId: string) {
  const view = await dashboards.view(root);
  const found = view.widgets.find((entry) => entry.widget.id === widgetId);
  if (!found) {
    throw new DashboardError('That widget is gone.', 'missing');
  }
  return found;
}

/** Mounted behind the server's existing local-origin and archive guards. */
export function registerDashboardRoutes(
  app: Hono,
  resolveWorkspace: WorkspaceResolver,
  dashboards: Dashboards = new Dashboards(),
): void {
  const globalRoute = (action: (c: Context) => Promise<Response | object>) => async (c: Context) => {
    c.header('Cache-Control', 'no-store');
    try {
      const result = await action(c);
      return result instanceof Response ? result : c.json(result);
    } catch (error) {
      return mapDashboardError(c, error);
    }
  };

  const wsRoute = (action: (root: string, c: Context) => Promise<Response | object>) => workspaceRoute(
    resolveWorkspace,
    async (root, c) => {
      c.header('Cache-Control', 'no-store');
      return action(root, c);
    },
    { onError: (c, error) => mapDashboardError(c, error) },
  );

  // ---- Global vendors & connections (per-computer)

  app.get('/api/dashboard/vendors', globalRoute(() => dashboards.vendors()));

  app.post('/api/dashboard/vendors',
    jsonLimit(VENDOR_BODY_LIMIT),
    globalRoute(async (c) => {
      const vendor = await dashboards.saveVendor(await readRawJson(c));
      return c.json({ vendor }, 201);
    }));

  app.get('/api/dashboard/connections', globalRoute(async () => ({ connections: await dashboards.connections() })));

  app.post('/api/dashboard/connections/test',
    jsonLimit(CONNECTION_BODY_LIMIT),
    globalRoute(async (c) => dashboards.testConnection(await readRawJson(c))));

  app.post('/api/dashboard/connections',
    jsonLimit(CONNECTION_BODY_LIMIT),
    globalRoute(async (c) => dashboards.saveConnection(await readRawJson(c))));

  app.delete('/api/dashboard/connections/:connectionId',
    globalRoute(async (c) => {
      await dashboards.removeConnection(requiredParam(c, 'connectionId'));
      return { deleted: true };
    }));

  // ---- Workspace dashboard & widgets

  app.get('/api/workspace/:id/dashboard', wsRoute((root) => dashboards.view(root)));

  // The person's switch: may this workspace's agents read with a connection.
  app.put('/api/workspace/:id/dashboard/agents',
    jsonLimit(WIDGET_BODY_LIMIT),
    wsRoute(async (root, c) => {
      const { connection, on } = await parseJsonBody(c, agentsSchema);
      await dashboards.letAgentsRead(root, connection, on);
      return dashboards.view(root);
    }));

  app.post('/api/workspace/:id/dashboard/widgets',
    jsonLimit(WIDGET_BODY_LIMIT),
    wsRoute(async (root, c) => {
      const widget = await dashboards.saveWidget(root, await readRawJson(c));
      return c.json(await widgetViewFor(dashboards, root, widget.id), 201);
    }));

  app.put('/api/workspace/:id/dashboard/widgets/:widgetId',
    jsonLimit(WIDGET_BODY_LIMIT),
    wsRoute(async (root, c) => {
      const widget = await dashboards.saveWidget(root, await readRawJson(c), c.req.param('widgetId'));
      return widgetViewFor(dashboards, root, widget.id);
    }));

  app.delete('/api/workspace/:id/dashboard/widgets/:widgetId',
    wsRoute(async (root, c) => {
      await dashboards.removeWidget(root, requiredParam(c, 'widgetId'));
      return { deleted: true };
    }));

  app.post('/api/workspace/:id/dashboard/widgets/:widgetId/allow',
    jsonLimit(WIDGET_BODY_LIMIT),
    wsRoute(async (root, c) => {
      const widgetId = requiredParam(c, 'widgetId');
      const body = await parseJsonBody(c, allowSchema);
      await dashboards.allow(root, widgetId, body.digest, body.connection);
      return widgetViewFor(dashboards, root, widgetId);
    }));

  app.get('/api/workspace/:id/dashboard/widgets/:widgetId/data',
    wsRoute((root, c) => {
      const range = parseRangeQuery(c.req.query('range'));
      const fresh = c.req.query('fresh') === '1'
        || c.req.query('fresh') === 'true'
        || c.req.query('refresh') === '1'
        || c.req.query('refresh') === 'true';
      return dashboards.run(root, requiredParam(c, 'widgetId'), range, fresh);
    }));

  app.post('/api/workspace/:id/dashboard/preview',
    jsonLimit(WIDGET_BODY_LIMIT),
    wsRoute(async (_root, c) => {
      const body = await parseJsonBody(c, previewSchema);
      return dashboards.preview(body.widget, body.connection, body.range ?? 3);
    }));
}
