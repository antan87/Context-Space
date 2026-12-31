import * as path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { dataRoutes } from './routes.js';
import { collectDiagnostics, diagnosticReportSchema } from '../core/health/diagnostics.js';
import { DATA_INVENTORY, DIAGNOSTIC_EXCLUSIONS } from '../core/health/data-inventory.js';

describe('diagnostic HTTP contract', () => {
  const resolveWorkspace = vi.fn(async () => { throw new Error('SECRET_PATH'); });
  const app = dataRoutes(resolveWorkspace);
  const post = (route: string, body: unknown) => app.request(route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  it('does not impose its diagnostic payload limit on unrelated API routes', async () => {
    const server = new Hono().route('/api', app);
    server.post('/api/unrelated', async c => c.text(String((await c.req.text()).length)));
    const response = await server.request('/api/unrelated', { method: 'POST', body: 'x'.repeat(1100000) });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('1100000');
    expect(response.headers.get('cache-control')).toBeNull();
  });

  it('returns the guide without invoking workspace resolution, collectors or a network service', async () => {
    const network = vi.spyOn(globalThis, 'fetch');
    const response = await app.request('/data-guide');
    expect(response.headers.get('cache-control')).toBe('no-store');
    const body = await response.json();
    // Nothing about phones where they are not turned on in config.json.
    const shown = DATA_INVENTORY.filter(({ id }) => id !== 'phones');
    expect(body.classes).toEqual(shown);
    expect(body.locations.documentDrafts).toMatch(/document-drafts$/);
    expect(resolveWorkspace).not.toHaveBeenCalled();
    expect(network).not.toHaveBeenCalled();
    network.mockRestore();

    const demoWs = path.join(path.sep, 'tmp', 'demo-ws');
    const wsRoutes = dataRoutes(async id => { if (id === 'demo') return demoWs; throw new Error('SECRET_PATH'); });
    const wsRes = await wsRoutes.request('/data-guide/demo');
    expect(wsRes.status).toBe(200);
    const wsGuide = await wsRes.json();
    expect(wsGuide.classes).toEqual(shown);
    expect(wsGuide.locations.database).toBe(path.join(demoWs, '.contextspace', 'workspace.db'));
    expect(wsGuide.locations.backups).toBe(path.join(demoWs, '.contextspace', 'backups'));
    expect(wsGuide.locations.documentDrafts).toMatch(/document-drafts$/);
  });

  it('preserves diagnosticReportSchema v1 and DIAGNOSTIC_EXCLUSIONS compatibility', async () => {
    const expectedV1Exclusions = [
      'repositories', 'authored-context', 'knowledge', 'lifecycle', 'configuration',
      'resources', 'chat', 'external-history', 'credentials', 'workrooms', 'logs', 'generated',
    ];
    const capture = await collectDiagnostics();
    expect(capture.report.schemaVersion).toBe(1);
    expect(DIAGNOSTIC_EXCLUSIONS).toEqual(expectedV1Exclusions);
    expect(capture.report.excludedData).toEqual(expectedV1Exclusions);
    expect(diagnosticReportSchema.parse(capture.report)).toEqual(capture.report);
  });

  it('uses a captured preview for section removal and byte-identical download', async () => {
    const capture = await (await post('/diagnostics/preview', {})).json();
    const reviewed = await (await post('/diagnostics/review', { report: capture.report, omit: ['runtime'] })).json();
    const download = await post('/diagnostics/export', { report: reviewed.report, digest: reviewed.digest });
    expect(download.status).toBe(200);
    expect(download.headers.get('content-disposition')).toContain('attachment');
    expect(await download.text()).toBe(reviewed.content);
    const stale = await post('/diagnostics/export', { report: reviewed.report, digest: capture.digest });
    expect(stale.status).toBe(400);
  });

  it('cannot bypass exclusions through direct export and never echoes unsafe input/errors', async () => {
    const capture = await collectDiagnostics();
    const response = await post('/diagnostics/export', { report: { ...capture.report, token: 'SECRET_VALUE' }, digest: capture.digest });
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain('SECRET_VALUE');
    const failure = await post('/diagnostics/preview', { workspaceId: 'invalid' });
    expect(failure.status).toBe(400);
    expect(await failure.text()).not.toContain('SECRET_PATH');
    expect((await post('/diagnostics/preview', { workspacePath: '/etc' })).status).toBe(400);
    expect((await post('/diagnostics/export', { report: 'x'.repeat(1100000), digest: 'bad' })).status).toBe(413);
  });
});
