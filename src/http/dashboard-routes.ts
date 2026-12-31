/**
 * @module http/dashboard-routes
 * Global vendor/connection endpoints, the dashboards of the whole app, and the dashboard of a workspace. No vendor is named here: vendors are JSON
 * descriptions validated and queried by core/dashboard. Every response sends `Cache-Control: no-store`, and keys never
 * leave the server.
 */

import type { Context, Handler, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { Boards } from '../core/dashboard/boards.js';
import { DashboardError, Dashboards } from '../core/dashboard/index.js';
import { setOpenBoard } from '../core/dashboard/helper.js';
import { ArchivedWorkspaceError } from '../core/workspace/archive-guard.js';
import { DASHBOARD_RANGES, type ConnectionInput, type DashboardRange, type WidgetResult } from '../shared/dashboard.js';
import { PathAccessError, errorResponse } from './request.js';
import { HttpJsonError, formatZodIssue, parseJsonBody, workspaceRoute, type WorkspaceResolver } from './workspace-middleware.js';

const VENDOR_BODY_LIMIT = 256 * 1024;
const CONNECTION_BODY_LIMIT = 64 * 1024;
const WIDGET_BODY_LIMIT = 128 * 1024;
const BOARD_FILE_BODY_LIMIT = 1024 * 1024;

const rangeSchema = z.union([z.literal(3), z.literal(24), z.literal(168), z.literal(672)]);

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

const startersSchema = z.strictObject({ connection: z.string().trim().min(1).max(128), only: z.array(z.string().max(64)).max(30).optional() });
const nameSchema = z.strictObject({ name: z.string().max(200) });
const startExampleSchema = z.strictObject({
  connections: z.array(z.string().trim().min(1).max(128)).max(20).default([]),
});
const answerSchema = z.strictObject({
  agentsMayRead: z.boolean(),
  connection: z.strictObject({
    name: z.string(), origin: z.string(), fields: z.record(z.string(), z.string()), key: z.unknown().optional(), allowPrivate: z.boolean().optional(), test: z.string().optional(),
  }),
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
  const range = DASHBOARD_RANGES.find((hours) => String(hours) === raw);
  if (range) return range;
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
  { boards = new Boards(dashboards), projects = async () => [] }: { boards?: Boards; projects?: () => Promise<string[]> } = {},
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

  // ---- The dashboards of the whole app

  app.get('/api/dashboards', globalRoute(() => boards.list()));

  // What the person's projects already use. Looks at file names and Git addresses on this computer only.
  app.get('/api/dashboards/found', globalRoute(async () => ({ found: await dashboards.found(await projects()) })));

  app.get('/api/dashboards/examples', globalRoute(async () => ({ examples: await boards.examples() })));

  app.post('/api/dashboards/examples/:exampleId/start',
    jsonLimit(WIDGET_BODY_LIMIT),
    globalRoute(async (c) => {
      const { connections } = await parseJsonBody(c, startExampleSchema);
      return c.json(await boards.startExample(requiredParam(c, 'exampleId'), connections), 201);
    }));

  app.post('/api/dashboards/import/preview',
    jsonLimit(BOARD_FILE_BODY_LIMIT),
    globalRoute(async (c) => boards.readFile(await readRawJson(c))));

  app.post('/api/dashboards/import',
    jsonLimit(BOARD_FILE_BODY_LIMIT),
    globalRoute(async (c) => c.json(await boards.import(await readRawJson(c)), 201)));

  app.post('/api/dashboards',
    jsonLimit(WIDGET_BODY_LIMIT),
    globalRoute(async (c) => c.json(await boards.create((await parseJsonBody(c, nameSchema)).name), 201)));

  // The person answers an agent that asked for a source. No agent tool reaches this.
  app.post('/api/dashboards/requests/:requestId',
    jsonLimit(CONNECTION_BODY_LIMIT),
    globalRoute(async (c) => {
      const { connection, agentsMayRead } = await parseJsonBody(c, answerSchema);
      return boards.answerRequest(requiredParam(c, 'requestId'), connection as Omit<ConnectionInput, 'id' | 'vendor'>, agentsMayRead);
    }));

  app.delete('/api/dashboards/requests/:requestId',
    globalRoute(async (c) => {
      await boards.dropRequest(requiredParam(c, 'requestId'));
      return { deleted: true };
    }));

  app.put('/api/dashboards/helper/open', jsonLimit(CONNECTION_BODY_LIMIT), globalRoute(async (c) => {
    const { board } = await parseJsonBody(c, z.strictObject({ board: z.string().trim().min(1).max(64) }));
    await setOpenBoard(board);
    return { ok: true };
  }));

  app.get('/api/dashboards/:id/export', globalRoute(async (c) => boards.export(requiredParam(c, 'id'))));

  app.put('/api/dashboards/:id',
    jsonLimit(WIDGET_BODY_LIMIT),
    globalRoute(async (c) => {
      const id = requiredParam(c, 'id');
      await boards.change(id, await readRawJson(c));
      return boards.view(id);
    }));

  app.delete('/api/dashboards/:id',
    globalRoute(async (c) => {
      await boards.remove(requiredParam(c, 'id'));
      return { deleted: true };
    }));

  const boardRoute: ScopedRoute = (action) => globalRoute(async (c) => {
    const root = await boards.root(requiredParam(c, 'id'));
    if (!root) throw new DashboardError('That dashboard is gone.', 'missing');
    return action(root, c);
  });

  // ---- Widgets, the same for a workspace and for a dashboard of the app

  registerWidgetRoutes(app, '/api/workspace/:id/dashboard', wsRoute, dashboards, {
    view: (root) => dashboards.view(root),
    run: (root, _c, widget, range, fresh) => dashboards.run(root, widget, range, fresh),
  });
  registerWidgetRoutes(app, '/api/dashboards/:id', boardRoute, dashboards, {
    view: (_root, c) => boards.view(requiredParam(c, 'id')),
    run: (_root, c, widget, range, fresh) => boards.run(requiredParam(c, 'id'), widget, range, fresh),
  });
}

type ScopedRoute = (action: (root: string, c: Context) => Promise<Response | object>) => Handler;

interface WidgetPlace {
  view: (root: string, c: Context) => Promise<object>;
  run: (root: string, c: Context, widget: string, range: DashboardRange, fresh: boolean) => Promise<WidgetResult>;
}

function registerWidgetRoutes(app: Hono, base: string, scoped: ScopedRoute, dashboards: Dashboards, place: WidgetPlace): void {
  app.get(base, scoped(place.view));

  // The person's switch: may this workspace's agents read with a connection.
  app.put(base + '/agents',
    jsonLimit(WIDGET_BODY_LIMIT),
    scoped(async (root, c) => {
      const { connection, on } = await parseJsonBody(c, agentsSchema);
      await dashboards.letAgentsRead(root, connection, on);
      return place.view(root, c);
    }));

  app.post(base + '/widgets',
    jsonLimit(WIDGET_BODY_LIMIT),
    scoped(async (root, c) => {
      const widget = await dashboards.saveWidget(root, await readRawJson(c));
      return c.json(await widgetViewFor(dashboards, root, widget.id), 201);
    }));

  app.put(base + '/widgets/:widgetId',
    jsonLimit(WIDGET_BODY_LIMIT),
    scoped(async (root, c) => {
      const widget = await dashboards.saveWidget(root, await readRawJson(c), c.req.param('widgetId'));
      return widgetViewFor(dashboards, root, widget.id);
    }));

  // One click: the ready-made widgets of a source the person connected.
  app.post(base + '/starters',
    jsonLimit(WIDGET_BODY_LIMIT),
    scoped(async (root, c) => {
      const { connection, only } = await parseJsonBody(c, startersSchema);
      return c.json({ widgets: await dashboards.addStarters(root, connection, only) }, 201);
    }));

  app.delete(base + '/widgets/:widgetId',
    scoped(async (root, c) => {
      await dashboards.removeWidget(root, requiredParam(c, 'widgetId'));
      return { deleted: true };
    }));

  app.post(base + '/widgets/:widgetId/allow',
    jsonLimit(WIDGET_BODY_LIMIT),
    scoped(async (root, c) => {
      const widgetId = requiredParam(c, 'widgetId');
      const body = await parseJsonBody(c, allowSchema);
      await dashboards.allow(root, widgetId, body.digest, body.connection);
      return widgetViewFor(dashboards, root, widgetId);
    }));

  app.get(base + '/widgets/:widgetId/data',
    scoped((root, c) => {
      const range = parseRangeQuery(c.req.query('range'));
      const fresh = c.req.query('fresh') === '1'
        || c.req.query('fresh') === 'true'
        || c.req.query('refresh') === '1'
        || c.req.query('refresh') === 'true';
      return place.run(root, c, requiredParam(c, 'widgetId'), range, fresh);
    }));

  app.post(base + '/preview',
    jsonLimit(WIDGET_BODY_LIMIT),
    scoped(async (_root, c) => {
      const body = await parseJsonBody(c, previewSchema);
      return dashboards.preview(body.widget, body.connection, body.range ?? 3);
    }));
}
