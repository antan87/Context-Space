import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Dashboards } from '../core/dashboard/index.js';
import * as workspace from '../core/workspace/workspace.js';
import { findTool, ROLE_TOOL_PERMISSIONS, type ToolContext } from './tools.js';

let root: string; let work: string; let server: http.Server; let origin: string;

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cs-dash-tools-')));
  work = path.join(root, 'work'); await fs.mkdir(work);
  vi.stubEnv('CONTEXTSPACE_HOME', path.join(root, 'home'));
  vi.spyOn(workspace, 'loadFeatureConfig').mockResolvedValue({ id: 'w' } as never);
  vi.spyOn(workspace, 'findWorkspaceRoot').mockResolvedValue(work);
  server = http.createServer((_request, response) => response.end(JSON.stringify({ days: [{ day: 'Mon', downloads: 4 }, { day: 'Tue', downloads: 9 }] })));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  vi.restoreAllMocks(); vi.unstubAllEnvs();
  await new Promise((done) => server.close(done));
  await fs.rm(root, { recursive: true, force: true });
});

async function call(name: string, args: Record<string, unknown>) {
  const result = await findTool(name)!.handler(args, { workspacePath: work } as ToolContext);
  const text = (result.content[0] as { text: string }).text;
  return { isError: result.isError ?? false, text, body: result.isError ? null : JSON.parse(text) };
}

it('goes from nothing to a widget that a later agent can decide with', async () => {
  const person = new Dashboards();
  expect((await call('dashboard_read', {})).body.next).toContain('Ask the person');
  const { connection } = await person.saveConnection({ vendor: 'web-address', name: 'Site', origin, fields: {}, key: { from: 'none' }, allowPrivate: true, test: '/stats' });
  expect((await call('dashboard_query', { connection: connection!.id, query: '/stats' })).isError).toBe(true);
  await person.letAgentsRead(work, connection!.id, true);

  expect((await call('dashboard_query', { connection: connection!.id, query: '/stats' })).body.sample).toContain('downloads');
  const saved = await call('dashboard_save_widget', {
    connection: connection!.id, title: 'Downloads per day', about: 'Below 5 is bad.', query: '/stats', rows: 'days',
    columns: { day: 'day', downloads: 'downloads' }, draw: { kind: 'line', label: 'day', value: 'downloads' },
  });
  expect(saved.body.widget.id).toBe('downloads-per-day');
  const read = (await call('dashboard_read', { widget: 'downloads-per-day', range: 168 })).body;
  expect(read.widgets[0]).toMatchObject({ widget: { about: 'Below 5 is bad.' }, result: { rows: [{ day: 'Mon', downloads: 4 }, { day: 'Tue', downloads: 9 }] } });
});

it('says what is wrong with the input and has no tool that gives access', async () => {
  expect((await call('dashboard_save_widget', { title: 'x' })).text).toContain('connection');
  for (const name of ['dashboard_connect', 'dashboard_allow', 'dashboard_let_agents_read']) expect(findTool(name)).toBeUndefined();
});

it('changes nothing in an archived workspace, and read-only agents can read', async () => {
  vi.mocked(workspace.loadFeatureConfig).mockResolvedValue({ id: 'w', archivedAt: '2026-12-01T00:00:00.000Z' } as never);
  const saved = await call('dashboard_save_widget', {
    connection: 'c', title: 'x', about: 'x', query: '/stats', rows: '', columns: { a: 'a' }, draw: { kind: 'table' },
  });
  expect(saved).toMatchObject({ isError: true, text: expect.stringMatching(/archived/i) });
  expect((await call('dashboard_read', {})).isError).toBe(false);
  for (const role of ['readonly', 'review'] as const) {
    expect(ROLE_TOOL_PERMISSIONS[role]).toEqual(expect.arrayContaining(['dashboard_read', 'dashboard_query']));
    expect(ROLE_TOOL_PERMISSIONS[role]).not.toContain('dashboard_save_widget');
  }
});
