import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Dashboards } from '../core/dashboard/index.js';
import type { SendRequest } from '../core/dashboard/request.js';
import { collectDiagnostics } from '../core/health/diagnostics.js';
import type { BoardExample, BoardExport, BoardFilePreview, BoardView, Vendor, WidgetContent, WidgetView } from '../shared/dashboard.js';
import { registerDashboardRoutes } from './dashboard-routes.js';
import { archiveRefusedAction, registerGuards } from './guards.js';

const sampleVendor = {
  id: 'sample-metrics',
  name: 'Sample Metrics',
  description: 'A synthetic JSON metrics vendor for HTTP route tests.',
  addresses: [{ id: 'main', label: 'Primary', origin: 'https://metrics.example.test' }],
  fields: [{ id: 'project', label: 'Project' }],
  signIn: { kind: 'bearer', label: 'API key' },
  language: 'path',
  test: '/v1/projects/$project/health',
  starters: [],
} as const;

const sampleWidget: WidgetContent = {
  title: 'Request count',
  vendor: sampleVendor.id,
  query: '/v1/projects/$project/stats?since=$since&until=$until',
  everyMinutes: 5,
  shape: {
    rows: 'items',
    columns: { label: 'name', count: 'value' },
  },
  draw: {
    kind: 'bars',
    label: 'label',
    value: 'count',
    unit: 'req',
  },
};

function jsonHeaders(origin?: string): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    ...(origin === undefined ? {} : { Origin: origin }),
  };
}

describe('dashboard HTTP routes', () => {
  let root: string;
  let profile: string;
  let workspace: string;
  let send: ReturnType<typeof vi.fn<SendRequest>>;
  let dashboards: Dashboards;
  let app: Hono;

  beforeEach(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cs-dashboard-routes-')));
    profile = path.join(root, 'profile');
    workspace = path.join(root, 'workspace');
    await fs.mkdir(profile, { recursive: true });
    await fs.mkdir(workspace, { recursive: true });
    await fs.writeFile(path.join(workspace, 'contextspace.json'), JSON.stringify({
      id: 'demo', branchName: 'demo', workspacePath: workspace, mode: 'in-place', repos: [], createdAt: '2026-01-01T00:00:00Z',
    }));

    send = vi.fn<SendRequest>(async () => ({
      status: 200,
      headers: { 'content-type': 'application/json' },
      text: JSON.stringify({ items: [{ name: 'home', value: 42 }, { name: 'api', value: 18 }] }),
    }));
    dashboards = new Dashboards({ home: profile, send, now: () => Date.parse('2026-12-29T00:00:00Z') });
    app = new Hono();
    registerDashboardRoutes(app, async (id) => (id === 'demo' ? workspace : null), dashboards);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await fs.rm(root, { recursive: true, force: true });
  });

  it('lists vendors with no-store and enforces custom vendor validation and size limits', async () => {
    const listed = await app.request('/api/dashboard/vendors');
    expect(listed.status).toBe(200);
    expect(listed.headers.get('cache-control')).toBe('no-store');
    const initial = await listed.json() as { vendors: Vendor[]; broken: unknown[] };
    expect(Array.isArray(initial.vendors)).toBe(true);
    expect(Array.isArray(initial.broken)).toBe(true);

    const created = await app.request('/api/dashboard/vendors', {
      method: 'POST', headers: jsonHeaders(), body: JSON.stringify(sampleVendor),
    });
    expect(created.status).toBe(201);
    expect(created.headers.get('cache-control')).toBe('no-store');
    expect(await created.json()).toMatchObject({ vendor: { id: sampleVendor.id, builtIn: false } });

    const malformed = await app.request('/api/dashboard/vendors', {
      method: 'POST', headers: jsonHeaders(), body: '{not-json',
    });
    expect(malformed.status).toBe(400);

    const builtIn = initial.vendors.find((vendor) => vendor.builtIn);
    if (builtIn) {
      const override = await app.request('/api/dashboard/vendors', {
        method: 'POST', headers: jsonHeaders(), body: JSON.stringify({ ...sampleVendor, id: builtIn.id }),
      });
      expect(override.status).toBe(400);
    }

    const oversized = await app.request('/api/dashboard/vendors', {
      method: 'POST', headers: jsonHeaders(), body: JSON.stringify({ pad: 'x'.repeat(260 * 1024) }),
    });
    expect(oversized.status).toBe(413);
  });

  it('tests, saves, redacts, lists and deletes connections without leaking secrets', async () => {
    await app.request('/api/dashboard/vendors', {
      method: 'POST', headers: jsonHeaders(), body: JSON.stringify(sampleVendor),
    });

    const secret = 'tok_super_secret_route_test_value';
    send.mockResolvedValueOnce({
      status: 401,
      headers: { 'content-type': 'application/json' },
      text: JSON.stringify({ message: `Unauthorized for token ${secret}` }),
    });
    const refusedTest = await app.request('/api/dashboard/connections/test', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({
        vendor: sampleVendor.id,
        name: 'Primary',
        origin: sampleVendor.addresses[0].origin,
        fields: { project: 'site' },
        key: { from: 'saved', value: secret },
      }),
    });
    expect(refusedTest.status).toBe(200);
    const refusedText = await refusedTest.text();
    expect(refusedText).not.toContain(secret);
    expect(JSON.parse(refusedText)).toMatchObject({ rows: null, problem: { kind: 'key-refused' } });

    send.mockResolvedValueOnce({
      status: 401,
      headers: { 'content-type': 'application/json' },
      text: JSON.stringify({ message: `Denied ${secret}` }),
    });
    const refusedSave = await app.request('/api/dashboard/connections', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({
        vendor: sampleVendor.id,
        name: 'Primary',
        origin: sampleVendor.addresses[0].origin,
        fields: { project: 'site' },
        key: { from: 'saved', value: secret },
      }),
    });
    expect(refusedSave.status).toBe(200);
    const refusedSaveBody = await refusedSave.text();
    expect(refusedSaveBody).not.toContain(secret);
    expect(JSON.parse(refusedSaveBody)).toMatchObject({ connection: null, test: { problem: { kind: 'key-refused' } } });

    const savedRes = await app.request('/api/dashboard/connections', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({
        vendor: sampleVendor.id,
        name: 'Primary',
        origin: sampleVendor.addresses[0].origin,
        fields: { project: 'site' },
        key: { from: 'saved', value: secret },
      }),
    });
    expect(savedRes.status).toBe(200);
    expect(savedRes.headers.get('cache-control')).toBe('no-store');
    const savedText = await savedRes.text();
    expect(savedText).not.toContain(secret);
    const savedBody = JSON.parse(savedText) as { connection: { id: string; key: { from: string } } };
    expect(savedBody.connection.key).toEqual({ from: 'saved' });

    const listed = await app.request('/api/dashboard/connections');
    expect(listed.status).toBe(200);
    const listedText = await listed.text();
    expect(listedText).not.toContain(secret);
    expect(JSON.parse(listedText).connections).toHaveLength(1);

    const removed = await app.request(`/api/dashboard/connections/${savedBody.connection.id}`, { method: 'DELETE' });
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual({ deleted: true });

    const removedAgain = await app.request(`/api/dashboard/connections/${savedBody.connection.id}`, { method: 'DELETE' });
    expect(removedAgain.status).toBe(404);
  });

  it('runs the workspace widget lifecycle: create, allow with digest check, fetch data, preview, update and delete', async () => {
    expect((await app.request('/api/workspace/nope/dashboard')).status).toBe(404);

    await app.request('/api/dashboard/vendors', {
      method: 'POST', headers: jsonHeaders(), body: JSON.stringify(sampleVendor),
    });
    const connBody = await (await app.request('/api/dashboard/connections', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({
        vendor: sampleVendor.id,
        name: 'Primary',
        origin: sampleVendor.addresses[0].origin,
        fields: { project: 'site' },
        key: { from: 'saved', value: 'tok_lifecycle_value' },
      }),
    })).json() as { connection: { id: string } };
    const connectionId = connBody.connection.id;

    const createdRes = await app.request('/api/workspace/demo/dashboard/widgets', {
      method: 'POST', headers: jsonHeaders(), body: JSON.stringify(sampleWidget),
    });
    expect(createdRes.status).toBe(201);
    expect(createdRes.headers.get('cache-control')).toBe('no-store');
    const created = await createdRes.json() as WidgetView;
    expect(created.allowed).toBe(false);
    expect(created.digest.length).toBeGreaterThan(10);
    const widgetId = created.widget.id;

    const blocked = await app.request(`/api/workspace/demo/dashboard/widgets/${widgetId}/data`);
    expect(blocked.status).toBe(200);
    expect(await blocked.json()).toMatchObject({ rows: null, problem: { kind: 'not-allowed' } });

    const staleAllow = await app.request(`/api/workspace/demo/dashboard/widgets/${widgetId}/allow`, {
      method: 'POST', headers: jsonHeaders(), body: JSON.stringify({ digest: 'stale-digest', connection: connectionId }),
    });
    expect(staleAllow.status).toBe(409);
    expect(await staleAllow.json()).toMatchObject({ code: 'changed' });

    const allowedRes = await app.request(`/api/workspace/demo/dashboard/widgets/${widgetId}/allow`, {
      method: 'POST', headers: jsonHeaders(), body: JSON.stringify({ digest: created.digest, connection: connectionId }),
    });
    expect(allowedRes.status).toBe(200);
    expect(await allowedRes.json()).toMatchObject({ allowed: true, connection: connectionId });

    const dataRes = await app.request(`/api/workspace/demo/dashboard/widgets/${widgetId}/data?range=24`);
    expect(dataRes.status).toBe(200);
    expect(dataRes.headers.get('cache-control')).toBe('no-store');
    expect(await dataRes.json()).toMatchObject({ rows: [{ label: 'home', count: 42 }, { label: 'api', count: 18 }] });

    const badRange = await app.request(`/api/workspace/demo/dashboard/widgets/${widgetId}/data?range=99`);
    expect(badRange.status).toBe(400);

    const previewRes = await app.request('/api/workspace/demo/dashboard/preview', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ widget: sampleWidget, connection: connectionId, range: 24 }),
    });
    expect(previewRes.status).toBe(200);
    expect(previewRes.headers.get('cache-control')).toBe('no-store');
    const preview = await previewRes.json() as { rows: unknown[]; sample: string | null };
    expect(preview.rows).toEqual([{ label: 'home', count: 42 }, { label: 'api', count: 18 }]);
    expect(preview.sample).toContain('"home"');

    const updatedRes = await app.request(`/api/workspace/demo/dashboard/widgets/${widgetId}`, {
      method: 'PUT',
      headers: jsonHeaders(),
      body: JSON.stringify({ ...sampleWidget, title: 'Updated count' }),
    });
    expect(updatedRes.status).toBe(200);
    expect(await updatedRes.json()).toMatchObject({ widget: { id: widgetId, title: 'Updated count' }, allowed: true });

    const deletedRes = await app.request(`/api/workspace/demo/dashboard/widgets/${widgetId}`, { method: 'DELETE' });
    expect(deletedRes.status).toBe(200);
    expect(await deletedRes.json()).toEqual({ deleted: true });

    const deletedAgain = await app.request(`/api/workspace/demo/dashboard/widgets/${widgetId}`, { method: 'DELETE' });
    expect(deletedAgain.status).toBe(404);
  });

  it('rejects cross-origin and opaque-origin mutations behind guards and blocks archived workspace mutations', async () => {
    const guarded = new Hono();
    registerGuards(guarded);
    registerDashboardRoutes(guarded, async (id) => (id === 'demo' ? workspace : null), dashboards);

    const nullOrigin = await guarded.request('/api/dashboard/vendors', {
      method: 'POST', headers: jsonHeaders('null'), body: JSON.stringify(sampleVendor),
    });
    expect(nullOrigin.status).toBe(403);

    const crossOrigin = await guarded.request('/api/workspace/demo/dashboard/widgets', {
      method: 'POST', headers: jsonHeaders('https://attacker.example'), body: JSON.stringify(sampleWidget),
    });
    expect(crossOrigin.status).toBe(403);

    expect(archiveRefusedAction('POST', '/api/workspace/ws/dashboard/widgets')).toEqual({ id: 'ws', action: 'dashboard' });
    expect(archiveRefusedAction('PUT', '/api/workspace/ws/dashboard/widgets/abc')).toEqual({ id: 'ws', action: 'dashboard' });
    expect(archiveRefusedAction('DELETE', '/api/workspace/ws/dashboard/widgets/abc')).toEqual({ id: 'ws', action: 'dashboard' });
    expect(archiveRefusedAction('GET', '/api/workspace/ws/dashboard')).toBeNull();
    expect(archiveRefusedAction('GET', '/api/workspace/ws/dashboard/widgets/abc/data')).toBeNull();
  });

  it('excludes dashboard connections and widget files from diagnostic reports', async () => {
    vi.stubEnv('CONTEXTSPACE_HOME', profile);
    vi.stubEnv('NEXUSFLOW_HOME', profile);
    const keyCanary = 'DASHBOARD_SECRET_CANARY_12345';
    const widgetCanary = 'DASHBOARD_WIDGET_CANARY_67890';
    await fs.mkdir(path.join(profile, 'dashboard'), { recursive: true });
    await fs.writeFile(path.join(profile, 'dashboard', 'connections.json'), JSON.stringify({ key: keyCanary }));
    await fs.mkdir(path.join(workspace, 'dashboard', 'widgets'), { recursive: true });
    await fs.writeFile(path.join(workspace, 'dashboard', 'widgets', 'sample.json'), JSON.stringify({ title: widgetCanary }));

    const report = await collectDiagnostics(workspace);
    expect(report.content).not.toContain(keyCanary);
    expect(report.content).not.toContain(widgetCanary);
  });

  it('switches agents on and off for one connection', async () => {
    await dashboards.saveVendor(sampleVendor);
    const { connection } = await dashboards.saveConnection({ vendor: 'sample-metrics', name: 'Mine', origin: 'https://metrics.example.test', fields: { project: 'p' }, key: { from: 'saved', value: 'k' } });
    const put = (body: unknown) => app.request('/api/workspace/demo/dashboard/agents', { method: 'PUT', headers: jsonHeaders(), body: JSON.stringify(body) });
    expect(await (await put({ connection: connection!.id, on: true })).json()).toMatchObject({ agents: [connection!.id] });
    expect(await (await put({ connection: connection!.id, on: false })).json()).toMatchObject({ agents: [] });
    expect((await put({ connection: 'gone', on: true })).status).toBe(404);
    expect((await put({ connection: connection!.id })).status).toBe(400);
  });

  it('serves the dashboards of the whole app with the same widget routes', async () => {
    const ask = async (method: string, url: string, body?: unknown) => {
      const response = await app.request(url, { method, headers: jsonHeaders(), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: response.status, body: await response.json() as any };
    };
    const { vendor: _vendor, ...starter } = sampleWidget;
    await dashboards.saveVendor({ ...sampleVendor, starters: [{ ...starter, id: 'count', description: 'One' }] });
    const { connection } = await dashboards.saveConnection({ vendor: sampleVendor.id, name: 'Mine', origin: 'https://metrics.example.test', fields: { project: 'p' }, key: { from: 'saved', value: 'secret-key' } });
    expect(await ask('POST', '/api/dashboards', { name: ' ' })).toMatchObject({ status: 400 });
    const made = await ask('POST', '/api/dashboards', { name: 'My shop' });
    expect(made).toMatchObject({ status: 201, body: { id: 'my-shop' } });
    const base = '/api/dashboards/my-shop';
    expect(await ask('POST', `${base}/starters`, { connection: connection!.id })).toMatchObject({ status: 201, body: { widgets: [{ id: 'request-count' }] } });
    expect(await ask('PUT', base, { name: 'Shop', layout: [{ widget: 'request-count', size: 'L' }] })).toMatchObject({ body: { name: 'Shop', layout: [{ size: 'L' }] } });
    expect((await ask('PUT', base, { layout: [{ widget: 'x', size: 'XL' }] })).status).toBe(400);
    expect((await ask('GET', `${base}/widgets/request-count/data?range=672`)).body.rows).toHaveLength(2);
    expect((await ask('PUT', `${base}/agents`, { connection: connection!.id, on: true })).body).toMatchObject({ name: 'Shop', agents: [connection!.id] });
    expect((await ask('GET', '/api/dashboards/found')).body).toEqual({ found: [] });
    expect((await ask('POST', '/api/dashboards/requests/r-none', { agentsMayRead: true, connection: { name: 'a', origin: 'https://a.test', fields: {} } })).status).toBe(404);
    expect((await ask('GET', '/api/dashboards')).body.boards).toEqual([{ id: 'my-shop', name: 'Shop' }]);
    expect((await ask('DELETE', base)).body).toEqual({ deleted: true });
    expect((await ask('GET', base)).status).toBe(404);
    expect((await ask('GET', '/api/dashboards/..%2F..')).status).toBe(404);
  });

  it('exports a dashboard without secrets, previews on another computer, and imports unallowed widgets', async () => {
    await dashboards.saveVendor(sampleVendor);
    const { connection } = await dashboards.saveConnection({
      vendor: sampleVendor.id,
      name: 'Mine',
      origin: 'https://metrics.example.test',
      fields: { project: 'proj-alpha' },
      key: { from: 'saved', value: 'super-secret-export-key' },
    });
    const emptyRes = await app.request('/api/dashboards', { method: 'POST', headers: jsonHeaders(), body: JSON.stringify({ name: 'Empty' }) });
    const empty = await emptyRes.json() as { id: string };
    expect((await app.request(`/api/dashboards/${empty.id}/export`)).status).toBe(400);
    expect((await app.request('/api/dashboards/missing-board/export')).status).toBe(404);

    const createdRes = await app.request('/api/dashboards', { method: 'POST', headers: jsonHeaders(), body: JSON.stringify({ name: 'Shared metrics' }) });
    const created = await createdRes.json() as { id: string };
    const { vendor: _vendor, ...starter } = sampleWidget;
    await dashboards.saveVendor({ ...sampleVendor, starters: [{ ...starter, id: 'count', description: 'One' }] });
    await app.request(`/api/dashboards/${created.id}/starters`, {
      method: 'POST', headers: jsonHeaders(), body: JSON.stringify({ connection: connection!.id }),
    });

    const exportRes = await app.request(`/api/dashboards/${created.id}/export`);
    expect(exportRes.status).toBe(200);
    expect(exportRes.headers.get('cache-control')).toBe('no-store');
    const exported = await exportRes.json() as BoardExport;
    expect(exported.file).toMatchObject({ dashboard: 1, name: 'Shared metrics' });
    expect(JSON.stringify(exported)).not.toContain('super-secret-export-key');

    const otherHome = path.join(root, 'other-profile');
    await fs.mkdir(otherHome, { recursive: true });
    const otherApp = new Hono();
    registerDashboardRoutes(otherApp, async () => null, new Dashboards({ home: otherHome, send }));

    const malformed = await otherApp.request('/api/dashboards/import/preview', { method: 'POST', headers: jsonHeaders(), body: '{' });
    expect(malformed.status).toBe(400);
    const oversized = await otherApp.request('/api/dashboards/import/preview', {
      method: 'POST', headers: jsonHeaders(), body: JSON.stringify({ pad: 'a'.repeat(1024 * 1024 + 10) }),
    });
    expect(oversized.status).toBe(413);

    const previewRes = await otherApp.request('/api/dashboards/import/preview', {
      method: 'POST', headers: jsonHeaders(), body: JSON.stringify(exported.file),
    });
    expect(previewRes.status).toBe(200);
    expect(previewRes.headers.get('cache-control')).toBe('no-store');
    const preview = await previewRes.json() as BoardFilePreview;
    expect(preview.sources).toMatchObject([{ vendor: sampleVendor.id, state: 'new' }]);
    const noneYet = await (await otherApp.request('/api/dashboards')).json() as { boards: unknown[] };
    expect(noneYet.boards).toEqual([]);

    const importRes = await otherApp.request('/api/dashboards/import', {
      method: 'POST', headers: jsonHeaders(), body: JSON.stringify(exported.file),
    });
    expect(importRes.status).toBe(201);
    expect(importRes.headers.get('cache-control')).toBe('no-store');
    const imported = await importRes.json() as { id: string; name: string };
    const view = await (await otherApp.request(`/api/dashboards/${imported.id}`)).json() as BoardView;
    expect(view.widgets.every((entry) => !entry.allowed)).toBe(true);
    expect(view.requests).toMatchObject([{ from: 'file', proposed: true, vendor: { id: sampleVendor.id } }]);
  });

  it('lists bundled examples and starts one with only the selected connections', async () => {
    const listRes = await app.request('/api/dashboards/examples');
    expect(listRes.status).toBe(200);
    expect(listRes.headers.get('cache-control')).toBe('no-store');
    const { examples } = await listRes.json() as { examples: BoardExample[] };
    expect(examples.length).toBeGreaterThan(0);
    const first = examples[0]!;
    expect(first).toMatchObject({ id: expect.any(String), name: expect.any(String), about: expect.any(String) });
    expect(Array.isArray(first.vendors)).toBe(true);
    expect(Array.isArray(first.widgets)).toBe(true);

    const badBody = await app.request(`/api/dashboards/examples/${first.id}/start`, {
      method: 'POST', headers: jsonHeaders(), body: JSON.stringify({ connections: 'bad' }),
    });
    expect(badBody.status).toBe(400);

    const missingExample = await app.request('/api/dashboards/examples/nonexistent/start', {
      method: 'POST', headers: jsonHeaders(), body: JSON.stringify({ connections: [] }),
    });
    expect(missingExample.status).toBe(404);

    const missingConn = await app.request(`/api/dashboards/examples/${first.id}/start`, {
      method: 'POST', headers: jsonHeaders(), body: JSON.stringify({ connections: ['c-missing'] }),
    });
    expect(missingConn.status).toBe(404);

    const startRes = await app.request(`/api/dashboards/examples/${first.id}/start`, {
      method: 'POST', headers: jsonHeaders(), body: JSON.stringify({ connections: [] }),
    });
    expect(startRes.status).toBe(201);
    expect(startRes.headers.get('cache-control')).toBe('no-store');
    const started = await startRes.json() as { id: string; name: string };
    const view = await (await app.request(`/api/dashboards/${started.id}`)).json() as BoardView;
    expect(view.widgets.length).toBe(first.widgets.length);
    expect(view.widgets.every((entry) => !entry.allowed)).toBe(true);
  });

  it('rejects cross-origin and opaque-origin mutations on import and example start routes', async () => {
    const guarded = new Hono();
    registerGuards(guarded);
    registerDashboardRoutes(guarded, async () => null, dashboards);

    expect((await guarded.request('/api/dashboards/import', {
      method: 'POST', headers: jsonHeaders('null'), body: JSON.stringify({}),
    })).status).toBe(403);
    expect((await guarded.request('/api/dashboards/import', {
      method: 'POST', headers: jsonHeaders('https://attacker.example'), body: JSON.stringify({}),
    })).status).toBe(403);
    expect((await guarded.request('/api/dashboards/import/preview', {
      method: 'POST', headers: jsonHeaders('null'), body: JSON.stringify({}),
    })).status).toBe(403);
    expect((await guarded.request('/api/dashboards/import/preview', {
      method: 'POST', headers: jsonHeaders('https://attacker.example'), body: JSON.stringify({}),
    })).status).toBe(403);
    expect((await guarded.request('/api/dashboards/examples/x/start', {
      method: 'POST', headers: jsonHeaders('https://attacker.example'), body: JSON.stringify({ connections: [] }),
    })).status).toBe(403);
  });
});
