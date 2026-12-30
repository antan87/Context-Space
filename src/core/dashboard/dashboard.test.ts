import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Dashboards, readPath, shapeRows } from './index.js';
import { assertAddress, sendRequest, type SendRequest, type VendorAnswer, type VendorRequest } from './request.js';
import { buildRequest, loadVendors, queryProblem, readVendor } from './vendors.js';

const KEY = 'secret-key-123';
const acme = {
  id: 'acme', name: 'Acme', description: 'A made-up vendor', addresses: [{ id: 'main', label: 'Main', origin: 'https://api.acme.test' }],
  fields: [{ id: 'account', label: 'Account' }], signIn: { kind: 'bearer', label: 'Token' }, language: 'path', test: '/check', starters: [],
};
const widget = {
  title: 'Errors by page', vendor: 'acme', query: '/errors?account=$account&from=$since_ms', everyMinutes: 5,
  shape: { rows: 'data.items', columns: { page: 'name', errors: 'count' } }, draw: { kind: 'bars', label: 'page', value: 'errors' },
};
const input = { vendor: 'acme', name: 'Mine', origin: 'https://api.acme.test', fields: { account: 'a/1' }, key: { from: 'saved', value: KEY } };
const ok = (data: unknown): VendorAnswer => ({ status: 200, headers: {}, text: JSON.stringify(data) });
const items = ok({ data: { items: [{ name: '/checkout', count: 3 }] } });

let root: string; let home: string; let work: string; let now: number;
let sent: VendorRequest[]; let answer: VendorAnswer | Error;
let boards: Dashboards;
const send: SendRequest = async (request) => { sent.push(request); if (answer instanceof Error) throw answer; return answer; };

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cs-dash-')));
  home = path.join(root, 'home'); work = path.join(root, 'work');
  await fs.mkdir(home); await fs.mkdir(work);
  now = Date.parse('2026-01-02T12:00:30Z'); sent = []; answer = items;
  boards = new Dashboards({ home, send, now: () => now, env: {} });
  await boards.saveVendor(acme);
});
afterEach(() => fs.rm(root, { recursive: true, force: true }));

async function connect(): Promise<string> { return (await boards.saveConnection(input)).connection!.id; }
async function allowed(): Promise<string> {
  const connection = await connect();
  const { id } = await boards.saveWidget(work, widget);
  const [shown] = (await boards.view(work)).widgets;
  await boards.allow(work, id, shown!.digest, connection);
  sent = [];
  return id;
}

describe('vendors', () => {
  it('reads every vendor that comes with the app, and its starters make valid widgets', async () => {
    const { vendors, broken } = await loadVendors(path.join(home, 'none'));
    expect(broken).toEqual([]);
    expect(vendors.size).toBeGreaterThanOrEqual(4);
    for (const { view } of vendors.values()) for (const { id: _id, description: _description, ...starter } of view.starters) {
      await expect(boards.saveWidget(work, { ...starter, vendor: view.id })).resolves.toBeTruthy();
    }
  });
  it('does not let a file on this computer take the place of a vendor that comes with the app', async () => {
    await expect(boards.saveVendor({ ...acme, id: 'github' })).rejects.toThrow('already the name');
    await fs.writeFile(path.join(home, 'dashboard/vendors/github.json'), JSON.stringify({ ...acme, id: 'github' }));
    const { vendors, broken } = await boards.vendors();
    expect(vendors.find((v) => v.id === 'github')!.addresses[0]!.origin).toBe('https://api.github.com');
    expect(broken).toHaveLength(1);
  });
  it('refuses descriptions that are not safe or not complete', () => {
    expect(() => readVendor({ ...acme, addresses: [{ id: 'a', label: 'A', origin: 'http://api.acme.test' }] }, false)).toThrow('https');
    expect(() => readVendor({ ...acme, signIn: { kind: 'header', header: 'Host' } }, false)).toThrow();
    expect(() => readVendor({ ...acme, language: 'graphql' }, false)).toThrow('request');
    expect(() => readVendor({ ...acme, run: 'rm' }, false)).toThrow();
  });
  it('lets only reading GraphQL through', () => {
    const vendor = readVendor({ ...acme, language: 'graphql', request: { path: '/graphql', body: {} }, test: '{ a }' }, false).description;
    for (const good of ['{ a }', 'query Q($a: String = "mutation {") { a(b: {c: 1}) { d } } fragment F on T { mutation }', '# mutation\nquery { subscription }']) expect(queryProblem(vendor, good)).toBeNull();
    for (const bad of ['mutation { a }', '{ a } mutation M { b }', '"" mutation { a }', 'subscription { a }', '{ a', 'query', '{ a } }', '"open { a }', '']) expect(queryProblem(vendor, bad), bad).not.toBeNull();
  });
  it('lets no change hide in the fixed part of a request', () => {
    const posted = (language: string, body: unknown, at = '/graphql') => () => readVendor({ ...acme, language, request: { path: at, body }, test: '{ a }' }, false);
    for (const language of ['graphql', 'text']) {
      expect(posted(language, { query: 'mutation { remove }' }), language).toThrow('Only queries that read');
      expect(posted(language, { query: 'query($q: String!) { find(q: $q) { id } }', variables: { q: { $: 'query' } } }), language).not.toThrow();
      expect(posted(language, { query: { $: 'query' } }, '/graphql?query=mutation%7Ba%7D'), language).toThrow('not in the path');
    }
    expect(posted('graphql', { extensions: { persistedQuery: { sha256Hash: 'x' } } })).toThrow('extensions');
  });
  it('fills in what the person gave as whole values', () => {
    const range = { since: new Date(0), until: new Date(1000) };
    const plain = readVendor(acme, false).description;
    expect(buildRequest(plain, '/x/$account?$top=5&t=$until_ms', { account: 'a/../b?c' }, range).path).toBe('/x/a%2F..%2Fb%3Fc?$top=5&t=1000');
    const posted = readVendor({ ...acme, fields: [{ id: 'account', label: 'A', as: 'number' }], language: 'text', request: { path: '/q', body: { q: { $: 'query' }, n: { $: 'field', id: 'account' } } } }, false).description;
    expect(JSON.parse(buildRequest(posted, 'a "b" $since_ms', { account: '7' }, range).body!)).toEqual({ q: 'a "b" 0', n: 7 });
  });
});

describe('connections', () => {
  it('saves only what works, keeps the key private and never gives it out', async () => {
    answer = { status: 401, headers: {}, text: JSON.stringify({ message: `bad ${KEY}` }) };
    const failed = await boards.saveConnection(input);
    expect(failed.connection).toBeNull();
    expect(failed.test.problem!.kind).toBe('key-refused');
    expect(JSON.stringify(failed)).not.toContain(KEY);
    expect(await boards.connections()).toEqual([]);

    answer = items;
    expect((await boards.saveConnection(input)).connection).toMatchObject({ key: { from: 'saved' }, outdated: false });
    expect(sent.at(-1)!.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(JSON.stringify(await boards.connections())).not.toContain(KEY);
    if (process.platform !== 'win32') expect((await fs.stat(path.join(home, 'dashboard/connections.json'))).mode & 0o777).toBe(0o600);
  });
  it('never sends a kept key to another address or for a changed description', async () => {
    const id = await connect();
    await expect(boards.testConnection({ ...input, origin: 'https://evil.test' })).rejects.toThrow('not an address of Acme');
    await boards.saveVendor({ ...acme, addresses: [{ id: 'main', label: 'Main', origin: 'https://evil.test' }] });
    sent = [];
    expect((await boards.connections())[0]!.outdated).toBe(true);
    await expect(boards.testConnection({ ...input, id, key: undefined, origin: 'https://evil.test' })).rejects.toThrow('Give the key again');
    expect((await boards.preview(widget, id, 3)).problem!.kind).toBe('not-connected');
    expect(sent).toEqual([]);
  });
  it('reads the key from the environment without saving it', async () => {
    const env: NodeJS.ProcessEnv = {};
    boards = new Dashboards({ home, send, now: () => now, env });
    const fromEnv = { ...input, key: { from: 'env', name: 'ACME_KEY' } };
    expect((await boards.testConnection(fromEnv)).problem!.message).toContain('ACME_KEY is empty');
    env.ACME_KEY = KEY;
    expect((await boards.saveConnection(fromEnv)).connection!.key).toEqual({ from: 'env', name: 'ACME_KEY' });
    expect(await fs.readFile(path.join(home, 'dashboard/connections.json'), 'utf8')).not.toContain(KEY);
  });
  it('does not overwrite a damaged file of connections', async () => {
    await connect();
    const file = path.join(home, 'dashboard/connections.json');
    await fs.writeFile(file, `{"key":"${KEY}`);
    const error = await boards.saveConnection(input).then(() => null, (e: Error) => e);
    expect(error!.message).toContain('cannot be read');
    expect(error!.message).not.toContain(KEY);
    expect(await fs.readFile(file, 'utf8')).toBe(`{"key":"${KEY}`);
  });
  it('keeps the file of connections readable when there is no room for another', async () => {
    const large = { ...input, key: { from: 'saved', value: 'k'.repeat(8192) } };
    let refused = '';
    for (let i = 0; i < 20 && !refused; i += 1) await boards.saveConnection(large).catch((error: Error) => { refused = error.message; });
    expect(refused).toContain('no room');
    const saved = await boards.connections();
    expect(saved.length).toBeGreaterThan(10);
    await boards.removeConnection(saved[0]!.id);
    expect(await boards.connections()).toHaveLength(saved.length - 1);
  });
  it('saves no widget or vendor that it could not read again, and reads a long list of permissions', async () => {
    const column = (i: number) => [`c${i}`, '界'.repeat(300)];
    const large = { ...widget, query: `/${'界'.repeat(19_000)}`, shape: { rows: '', columns: Object.fromEntries(Array.from({ length: 20 }, (_, i) => column(i))) }, draw: { kind: 'code', code: '界'.repeat(20_000) } };
    const { id } = await boards.saveWidget(work, widget);
    await expect(boards.saveWidget(work, large, id)).rejects.toThrow('too large');
    expect((await boards.view(work)).widgets[0]!.widget.title).toBe(widget.title);
    const starters = Array.from({ length: 10 }, (_, i) => ({ ...widget, vendor: undefined, id: `s${i}`, description: 'x', query: `/${'q'.repeat(15_000)}` })).map(({ vendor: _vendor, ...starter }) => starter);
    await expect(boards.saveVendor({ ...acme, starters })).rejects.toThrow('too large');
    expect((await boards.vendors()).broken).toEqual([]);

    const entry = { digest: 'd'.repeat(64), connection: `c-${'0'.repeat(36)}`, at: new Date(now).toISOString() };
    await fs.writeFile(path.join(home, 'dashboard/allowed.json'), JSON.stringify({ version: 1, allowed: Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`/elsewhere\nw${i}`, entry])), agents: {} }));
    const connection = await connect();
    await boards.allow(work, id, (await boards.view(work)).widgets[0]!.digest, connection);
    expect((await boards.view(work)).widgets[0]!.allowed).toBe(true);
  });
  it('keeps both of two connections saved at once', async () => {
    await Promise.all([boards.saveConnection(input), boards.saveConnection({ ...input, name: 'Other' })]);
    expect(await boards.connections()).toHaveLength(2);
  });
});

describe('widgets', () => {
  it('sends nothing before the person allowed the query', async () => {
    const connection = await connect();
    const { id } = await boards.saveWidget(work, widget);
    sent = [];
    expect((await boards.run(work, id, 3)).problem!.kind).toBe('not-allowed');
    expect(sent).toEqual([]);
    const [shown] = (await boards.view(work)).widgets;
    expect(shown).toMatchObject({ allowed: false, connection });
    await boards.allow(work, id, shown!.digest, connection);
    expect(await boards.run(work, id, 3)).toEqual({ rows: [{ page: '/checkout', errors: 3 }], at: '2026-01-02T12:00:30.000Z' });
    expect(sent[0]!.path).toBe(`/errors?account=a%2F1&from=${Date.parse('2026-01-02T09:00:00Z')}`);
  });
  it('asks again when the query changed, not when the look did', async () => {
    const id = await allowed();
    await boards.saveWidget(work, { ...widget, title: 'New title', draw: { kind: 'table' } }, id);
    expect((await boards.run(work, id, 3)).problem).toBeUndefined();
    const before = (await boards.view(work)).widgets[0]!;
    await boards.saveWidget(work, { ...widget, query: '/everything' }, id);
    expect((await boards.run(work, id, 3)).problem!.kind).toBe('not-allowed');
    await expect(boards.allow(work, id, before.digest, before.connection!)).rejects.toMatchObject({ kind: 'changed' });
  });
  it('asks once for widgets drawn together, and again when the answer is old', async () => {
    const id = await allowed();
    await Promise.all([boards.run(work, id, 3), boards.run(work, id, 3), boards.run(work, id, 3)]);
    expect(sent).toHaveLength(1);
    now += 4 * 60_000; await boards.run(work, id, 3);
    expect(sent).toHaveLength(1);
    await boards.run(work, id, 3, true);
    expect(sent).toHaveLength(2);
    now += 5 * 60_000; await boards.run(work, id, 3);
    expect(sent).toHaveLength(3);
  });
  it('keeps the last answer when the limit is reached, and waits as long as the vendor says', async () => {
    const id = await allowed();
    await boards.run(work, id, 3);
    now += 5 * 60_000;
    answer = { status: 429, headers: { 'retry-after': '600' }, text: '' };
    const result = await boards.run(work, id, 3);
    expect(result).toMatchObject({ rows: [{ page: '/checkout' }], at: '2026-01-02T12:00:30.000Z', problem: { kind: 'limited', retryAt: '2026-01-02T12:15:30.000Z' } });
    await boards.run(work, id, 3, true);
    expect(sent).toHaveLength(2);
    now += 600_000; answer = items;
    expect((await boards.run(work, id, 3)).problem).toBeUndefined();
  });
  it('says what went wrong at the vendor', async () => {
    const id = await allowed();
    answer = { status: 404, headers: {}, text: '{"message":"Not Found"}' };
    expect((await boards.run(work, id, 3)).problem!.message).toContain('Check the names');
    for (const [given, kind] of [
      [new Error('ECONNREFUSED'), 'unreachable'], [{ status: 302, headers: { location: 'https://evil.test' }, text: '' }, 'vendor-error'],
      [{ status: 200, headers: {}, text: '<html>' }, 'vendor-error'], [{ status: 403, headers: { 'x-ratelimit-remaining': '0' }, text: '{}' }, 'limited'],
    ] as const) {
      answer = given; now += 24 * 3_600_000;
      expect((await boards.run(work, id, 3)).problem!.kind).toBe(kind);
    }
  });
  it('shows the other widgets when one file is broken, and does not follow links out of the workspace', async () => {
    await boards.saveWidget(work, widget);
    await fs.writeFile(path.join(work, 'dashboard/widgets/bad.json'), '{');
    const view = await boards.view(work);
    expect(view.widgets).toHaveLength(1);
    expect(view.broken[0]!.file).toBe('dashboard/widgets/bad.json');
    await expect(boards.run(work, '../../home/dashboard/connections', 3)).resolves.toMatchObject({ problem: { kind: 'invalid' } });
    if (process.platform !== 'win32') {
      const other = path.join(root, 'other'); await fs.mkdir(other);
      await fs.symlink(home, path.join(other, 'dashboard'));
      await expect(boards.saveWidget(other, widget)).rejects.toThrow('Linked');
    }
  });
  it('takes a formula as long as the editor allows', async () => {
    const formula = 'errors + '.repeat(55) + '1';
    expect(formula.length).toBeGreaterThan(300);
    await expect(boards.saveWidget(work, { ...widget, draw: { kind: 'bars', formula } })).resolves.toBeTruthy();
  });
  it('gives a second widget with the same title its own file', async () => {
    const first = await boards.saveWidget(work, widget); const second = await boards.saveWidget(work, widget);
    expect(second.id).not.toBe(first.id);
    await boards.removeWidget(work, first.id);
    expect((await boards.view(work)).widgets.map((w) => w.widget.id)).toEqual([second.id]);
  });
  it('takes only what the answer itself holds', () => {
    expect(readPath({ a: [{ b: 1 }] }, 'a.0.b')).toBe(1);
    expect(readPath({}, 'constructor.name')).toBeUndefined();
    expect(shapeRows({ n: 4 }, { rows: '', columns: { n: 'n', gone: 'x.y' } }).rows).toEqual([{ n: 4, gone: null }]);
    expect(shapeRows(Array(600).fill({}), { rows: '', columns: { a: 'a' } })).toMatchObject({ cut: true, rows: { length: 500 } });
  });
});

describe('agents', () => {
  const { vendor: _vendor, ...drawn } = widget;
  it('read only with a connection the person switched on, in that workspace', async () => {
    const id = await connect(); sent = [];
    await expect(boards.agentQuery(work, id, '/x', 24)).rejects.toThrow('has not let agents');
    await expect(boards.agentSaveWidget(work, id, drawn)).rejects.toThrow('has not let agents');
    expect(await boards.forAgents(work)).toEqual({ connections: [], notShared: [{ name: 'Mine', vendor: 'acme' }] });
    await boards.letAgentsRead(work, id, true);
    expect((await boards.view(work)).agents).toEqual([id]);
    await expect(boards.agentQuery(path.join(root, 'elsewhere'), id, '/x', 24)).rejects.toThrow('has not let agents');
    expect(sent).toEqual([]);
    const seen = await boards.agentQuery(work, id, '/errors', 24);
    expect(seen).toMatchObject({ rows: null, sample: expect.stringContaining('/checkout') });
    expect(JSON.stringify([seen, await boards.forAgents(work)])).not.toContain(KEY);
  });
  it('do not get the key from a service that sends back what it got', async () => {
    const id = await connect(); await boards.letAgentsRead(work, id, true);
    answer = ok({ data: { items: [{ name: `Bearer ${KEY}`, count: 1, [KEY]: true }] } });
    const seen = await boards.agentQuery(work, id, '/echo', 24);
    const table = await boards.agentQuery(work, id, '/echo', 24, widget.shape);
    const saved = await boards.agentSaveWidget(work, id, drawn);
    expect(table.rows).toEqual([{ page: 'Bearer •••', errors: 1 }]);
    expect(JSON.stringify([seen, table, saved, await boards.agentWidgets(work, 24)])).not.toContain(KEY);
  });
  it('put a widget on the dashboard that runs until the person switches them off', async () => {
    const id = await connect(); await boards.letAgentsRead(work, id, true);
    const made = await boards.agentSaveWidget(work, id, { ...drawn, about: 'Above 5 is bad.' });
    expect(made.result.rows).toEqual([{ page: '/checkout', errors: 3 }]);
    expect((await boards.view(work)).widgets[0]).toMatchObject({ allowed: true, connection: id });
    expect(await boards.agentWidgets(work, 3)).toMatchObject([{ widget: { about: 'Above 5 is bad.' }, result: { rows: [{ errors: 3 }] } }]);
    await boards.letAgentsRead(work, id, false); sent = [];
    expect((await boards.run(work, made.widget.id, 3)).problem!.kind).toBe('not-allowed');
    expect((await boards.agentWidgets(work, 3))[0]!.result).toMatchObject({ rows: null, problem: { kind: 'not-allowed' } });
    expect(sent).toEqual([]);
  });
  it('do not see the numbers of a widget the person allowed only for themselves', async () => {
    await allowed();
    expect((await boards.agentWidgets(work, 3))[0]!.result).toMatchObject({ rows: null, problem: { kind: 'not-allowed' } });
    expect(sent).toEqual([]);
  });
  it('save nothing when the query fails or finds nothing in the columns', async () => {
    const id = await connect(); await boards.letAgentsRead(work, id, true);
    await expect(boards.agentSaveWidget(work, id, { ...drawn, shape: { rows: 'data.items', columns: { page: 'x', errors: 'y' } } })).rejects.toThrow('columns found nothing');
    answer = { status: 500, headers: {}, text: '{}' };
    await expect(boards.agentSaveWidget(work, id, drawn)).rejects.toThrow('Nothing was saved');
    expect((await boards.view(work)).widgets).toEqual([]);
  });
  it('cannot write queries in a language nobody checks', async () => {
    await boards.saveVendor({ ...acme, id: 'sql', language: 'text', request: { path: '/q', body: { q: { $: 'query' } } } });
    const { connection } = await boards.saveConnection({ ...input, vendor: 'sql' });
    expect((await boards.vendors()).vendors.find((v) => v.id === 'sql')).toMatchObject({ agentsMayRead: false });
    await expect(boards.letAgentsRead(work, connection!.id, true)).rejects.toThrow('only read');
  });
  it('keep both changes when the app and an agent save at once, and read files from before agents', async () => {
    const id = await connect();
    await fs.writeFile(path.join(home, 'dashboard/allowed.json'), '{"version":1,"allowed":{}}');
    await fs.mkdir(path.join(root, 'b'));
    const beside = new Dashboards({ home, send, now: () => now, env: {} });
    await Promise.all([boards.letAgentsRead(work, id, true), beside.letAgentsRead(path.join(root, 'b'), id, true)]);
    expect((await boards.view(work)).agents).toEqual([id]);
    expect((await boards.view(path.join(root, 'b'))).agents).toEqual([id]);
  });
});

describe('requests', () => {
  it('blocks the own network unless allowed, and addresses that give out keys always', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.1.1', '172.20.0.1', '::1', '::ffff:127.0.0.1', '::ffff:7f00:1', 'fd12::1']) {
      expect(() => assertAddress(ip, false), ip).toThrow();
      expect(() => assertAddress(ip, true), ip).not.toThrow();
    }
    for (const ip of ['169.254.169.254', '::ffff:169.254.169.254', '::ffff:a9fe:a9fe', 'fe80::1']) expect(() => assertAddress(ip, true), ip).toThrow();
    for (const ip of ['1.1.1.1', '2606:4700::1111']) expect(() => assertAddress(ip, false), ip).not.toThrow();
  });
  it('sends nothing without encryption outside the own network', async () => {
    for (const ip of ['1.1.1.1', '2606:4700::1111', '::ffff:1.1.1.1']) expect(() => assertAddress(ip, true, true), ip).toThrow('https');
    for (const ip of ['127.0.0.1', '192.168.1.1', '::1']) expect(() => assertAddress(ip, true, true), ip).not.toThrow();
    await expect(sendRequest({ origin: 'http://1.1.1.1', path: '/', headers: { authorization: 'k' }, allowPrivate: true })).rejects.toThrow('https');
  });
  it('checks what a name points at, follows no redirect and stops a huge answer', async () => {
    let hits = 0;
    const server = http.createServer((request, response) => {
      hits += 1;
      if (request.url === '/go') { response.writeHead(302, { location: '/landed' }).end(); return; }
      if (request.url === '/huge') { response.end(Buffer.alloc(3 * 1024 * 1024)); return; }
      response.end(JSON.stringify({ key: request.headers.authorization }));
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    try {
      const { port } = server.address() as AddressInfo;
      const ask = (origin: string, at: string, allowPrivate: boolean) => sendRequest({ origin, path: at, headers: { authorization: 'k' }, allowPrivate });
      await expect(ask(`https://localhost:${port}`, '/', false)).rejects.toThrow('your own computer');
      await expect(ask(`https://127.0.0.1:${port}`, '/', false)).rejects.toThrow('your own computer');
      await expect(ask(`http://localhost:${port}`, '/', false)).rejects.toThrow('https');
      expect(hits).toBe(0);
      expect(JSON.parse((await ask(`http://localhost:${port}`, '/', true)).text)).toEqual({ key: 'k' });
      expect((await ask(`http://localhost:${port}`, '/go', true)).status).toBe(302);
      expect(hits).toBe(2);
      await expect(ask(`http://localhost:${port}`, '/huge', true)).rejects.toThrow('2 MB');
    } finally { server.closeAllConnections(); await new Promise((done) => server.close(done)); }
  });
});
