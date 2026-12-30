import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Boards } from '../core/dashboard/boards.js';
import { Dashboards } from '../core/dashboard/index.js';
import * as workspace from '../core/workspace/workspace.js';
import { findTool, ROLE_TOOL_PERMISSIONS, type ToolContext } from './tools.js';

// The tools keep one set of dashboards for each process, so every test here uses the same home.
const home = path.join(os.tmpdir(), `cs-dash-tools-home-${process.pid}`);
let root: string; let work: string; let server: http.Server; let origin: string;

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cs-dash-tools-')));
  work = path.join(root, 'work'); await fs.mkdir(work);
  vi.stubEnv('CONTEXTSPACE_HOME', home);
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
  await fs.rm(home, { recursive: true, force: true });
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

it('helps the person connect: says what is needed, fills in the card, and learns why it failed without seeing what was typed', async () => {
  const person = new Boards(new Dashboards());
  const repo = path.join(root, 'site');
  await fs.mkdir(repo); await fs.writeFile(path.join(repo, 'wrangler.toml'), '');
  vi.mocked(workspace.loadFeatureConfig).mockResolvedValue({ id: 'w', branchName: 'alpha', repos: [repo] } as never);

  const all = (await call('dashboard_sources', {})).body.sources;
  expect(all.find((source: { vendor: string }) => source.vendor === 'cloudflare')).toMatchObject({ connections: [], foundInRepos: [{ where: 'wrangler.toml in site' }] });
  const needs = (await call('dashboard_sources', { vendor: 'cloudflare' })).body;
  expect(needs).toMatchObject({ fields: [{ id: 'account' }], readyMade: expect.arrayContaining([expect.objectContaining({ name: 'worker-errors' })]), key: { name: 'API token', needed: true, makeOneAt: expect.stringContaining('dash.cloudflare.com') } });

  // A mistake leaves no empty dashboard behind.
  expect((await call('dashboard_ask_source', { why: 'Errors', vendor: 'cloudflare', filled: { fields: { token: 'x' } } })).text).toContain('Never send a key');
  expect((await call('dashboard_ask_source', { why: 'Errors', vendor: 'cloudflare', filled: { origin: 'https://evil.test' } })).text).toContain('not an address');
  expect((await person.list()).boards).toEqual([]);

  const { dashboard } = (await call('dashboard_ask_source', { why: 'Downloads', vendor: 'web-address', filled: { origin } })).body;
  const [request] = (await person.view(dashboard)).requests;
  expect(request).toMatchObject({ workspace: 'alpha', filled: { origin } });

  const secret = 'ghp_pasted_in_the_wrong_box';
  const answer = { name: 'Site', origin, fields: {}, allowPrivate: true, test: '/stats' };
  expect((await person.answerRequest(request!.id, { ...answer, key: { from: 'env', name: secret } }, true)).connection).toBeNull();
  const failed = await call('dashboard_sources', { vendor: 'web-address' });
  expect(failed.body.waiting).toEqual([expect.objectContaining({ dashboard, lastTry: 'key-refused', advice: expect.any(String) })]);
  expect(failed.text).not.toContain(secret);
  expect(await fs.readFile(path.join(home, 'dashboard', 'requests.json'), 'utf8')).not.toContain(secret);

  await person.answerRequest(request!.id, { ...answer, key: { from: 'none' } }, true);
  expect((await call('dashboard_sources', { dashboard, vendor: 'web-address' })).body).toMatchObject({ waiting: [], connections: [{ state: 'ready, you may read it' }] });
  await person.create('Second');
  expect((await call('dashboard_ask_source', { why: 'x', vendor: 'github' })).text).toContain('Say which dashboard');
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
    expect(ROLE_TOOL_PERMISSIONS[role]).toEqual(expect.arrayContaining(['dashboard_read', 'dashboard_query', 'dashboard_sources']));
    expect(ROLE_TOOL_PERMISSIONS[role]).not.toContain('dashboard_save_widget');
  }
});

it('sets up a dashboard of the whole app: asks for the source, confirms a suggested chart, and reads it back in one line', async () => {
  const person = new Boards(new Dashboards());
  const { id: dashboard } = await person.create('Shop');
  expect((await call('dashboard_read', { dashboard: 'nothing' })).text).toContain('no dashboard');
  expect((await call('dashboard_read', { dashboard })).body).toMatchObject({ dashboard: { name: 'Shop' }, next: expect.stringContaining('dashboard_ask_source') });
  expect((await call('dashboard_ask_source', { dashboard, why: 'Downloads per day' })).text).toContain('either');
  const asked = await call('dashboard_ask_source', { dashboard, why: 'Downloads per day', vendor: 'web-address' });
  expect(asked.body.message).toContain('end your turn');

  const [request] = (await person.view(dashboard)).requests;
  const { connection } = await person.answerRequest(request!.id, { name: 'Site', origin, fields: {}, key: { from: 'none' }, allowPrivate: true, test: '/stats' }, true);
  const { suggested } = (await call('dashboard_query', { dashboard, connection: connection!.id, query: '/stats' })).body;
  expect(suggested).toEqual({ rows: 'days', columns: { day: 'day', downloads: 'downloads' }, draw: { kind: 'bars', label: 'day', value: 'downloads' } });
  await call('dashboard_save_widget', { dashboard, connection: connection!.id, title: 'Downloads', about: 'Per day.', query: '/stats', ...suggested });
  const read = (await call('dashboard_read', { dashboard })).body;
  expect(read.widgets).toEqual([expect.objectContaining({ id: 'downloads', says: 'Tue is 69% of what is shown', rows: 2 })]);
  expect(JSON.stringify(read.widgets)).not.toContain('Mon');
  expect((await call('dashboard_read', { dashboard, widget: 'downloads' })).body.widgets[0].result.rows).toHaveLength(2);
  expect((await call('dashboard_read', {})).body.widgets).toEqual([]);
});

it('gives no saved numbers of a widget that agents may not read', async () => {
  const dashboards = new Dashboards(), person = new Boards(dashboards);
  const { id: dashboard } = await person.create('Private');
  const at = (await person.root(dashboard))!;
  const { connection } = await dashboards.saveConnection({ vendor: 'web-address', name: 'Site', origin, fields: {}, key: { from: 'none' }, allowPrivate: true, test: '/stats' });
  const { id } = await dashboards.saveWidget(at, { title: 'Sales', vendor: 'web-address', query: '/stats', everyMinutes: 5, shape: { rows: 'days.1', columns: { n: 'downloads' } }, draw: { kind: 'number', value: 'n' } });
  await dashboards.allow(at, id, (await dashboards.view(at)).widgets[0]!.digest, connection!.id);
  await person.readToday();
  expect((await person.view(dashboard)).readings[id]).toHaveLength(1);

  const denied = (await call('dashboard_read', { dashboard, widget: id })).body.widgets[0];
  expect(denied.result.problem.kind).toBe('not-allowed');
  expect(denied).not.toHaveProperty('savedEachDay');
  await dashboards.letAgentsRead(at, connection!.id, true);
  expect((await call('dashboard_read', { dashboard, widget: id })).body.widgets[0].savedEachDay).toHaveLength(1);
});
