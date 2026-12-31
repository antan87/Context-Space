import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { finding, inTimeOrder, pastOf, sayNumber } from '../../shared/dashboard-reading.js';
import type { WidgetDrawing, WidgetRow } from '../../shared/dashboard.js';
import { Boards } from './boards.js';
import { findSources, readGitAddress } from './found.js';
import { Dashboards } from './index.js';
import type { VendorAnswer, VendorRequest } from './request.js';
import { suggestShape } from './suggest.js';
import { loadVendors, readVendor } from './vendors.js';

const DAY = 86_400_000;
const acme = {
  id: 'acme', name: 'Acme', description: 'A made-up vendor', addresses: [{ id: 'main', label: 'Main', origin: 'https://api.acme.test' }],
  fields: [], signIn: { kind: 'bearer', label: 'Token' }, language: 'path', test: '/check',
  starters: [
    { id: 'open', title: 'Open orders', description: 'One number', query: '/orders', everyMinutes: 5, shape: { rows: '', columns: { open: 'open' } }, draw: { kind: 'number', value: 'open' } },
    { id: 'all', title: 'All orders', description: 'A table', query: '/orders', everyMinutes: 5, shape: { rows: '', columns: { open: 'open' } }, draw: { kind: 'table' } },
  ],
};
const input = { name: 'Mine', origin: 'https://api.acme.test', fields: {}, key: { from: 'saved' as const, value: 'secret-key-123' } };

let home: string; let now: number; let sent: VendorRequest[]; let answer: VendorAnswer; let dashboards: Dashboards; let boards: Boards;
const says = (data: unknown): VendorAnswer => ({ status: 200, headers: {}, text: JSON.stringify(data) });

beforeEach(async () => {
  home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cs-boards-')));
  now = new Date(2026, 11, 1, 12).getTime(); sent = []; answer = says({ open: 4 });
  dashboards = new Dashboards({ home, now: () => now, env: {}, send: async (request) => { sent.push(request); return answer; } });
  boards = new Boards(dashboards, () => now);
});
afterEach(() => fs.rm(home, { recursive: true, force: true }));

async function withWidgets() {
  await dashboards.saveVendor(acme);
  const { connection } = await dashboards.saveConnection({ ...input, vendor: 'acme' });
  const { id } = await boards.create('My shop');
  const root = (await boards.root(id))!;
  await dashboards.addStarters(root, connection!.id);
  return { id, root, connection: connection!.id };
}

describe('dashboards of the whole app', () => {
  it('are named, ordered, renamed and deleted, and keep the connections', async () => {
    const { id, root } = await withWidgets();
    const twin = await boards.create('My shop');
    expect(twin.id).not.toBe(id);
    expect((await boards.view(id)).layout).toEqual([{ widget: 'all-orders', size: 'M' }, { widget: 'open-orders', size: 'S' }]);
    await boards.change(id, { name: 'Shop', layout: [{ widget: 'open-orders', size: 'L' }, { widget: 'gone', size: 'S' }] });
    expect(await boards.view(id)).toMatchObject({ name: 'Shop', layout: [{ widget: 'open-orders', size: 'L' }, { widget: 'all-orders', size: 'M' }] });

    await boards.remove(id);
    expect((await boards.list()).boards).toEqual([twin]);
    expect(await boards.root(id)).toBeNull();
    expect(await fs.readFile(path.join(home, 'dashboard/allowed.json'), 'utf8')).not.toContain(root);
    expect(await dashboards.connections()).toHaveLength(1);
    await expect(boards.view(id)).rejects.toThrow('gone');
    await expect(boards.remove('../..')).rejects.toThrow('gone');
  });

  it('shows the others when one file is damaged', async () => {
    const { id } = await boards.create('Good');
    await boards.create('Bad');
    await fs.writeFile(path.join(home, 'dashboard/boards/bad/board.json'), '{');
    const { boards: good, broken } = await boards.list();
    expect(good.map((board) => board.id)).toEqual([id]);
    expect(broken).toHaveLength(1);
  });

  it('share one switch for agents, apart from the switch of a workspace', async () => {
    const { root, connection } = await withWidgets();
    const other = (await boards.root((await boards.create('Other')).id))!;
    await dashboards.letAgentsRead(root, connection, true);
    expect((await dashboards.forAgents(other)).connections).toHaveLength(1);
    expect((await dashboards.forAgents(path.join(home, 'work'))).connections).toHaveLength(0);
    expect(await dashboards.agentAddStarters(other, connection, ['open'])).toMatchObject([{ widget: { id: 'open-orders' }, result: { rows: [{ open: 4 }] } }]);
    await expect(dashboards.agentAddStarters(other, connection, ['nothing'])).rejects.toThrow('It has: open, all');
    await dashboards.letAgentsRead(other, connection, false);
    await expect(dashboards.agentAddStarters(root, connection, ['open'])).rejects.toThrow('not let agents');
  });
});

describe('one number a day', () => {
  it('is saved also when no dashboard is open, once, and only for a widget with one number', async () => {
    const { id, root, connection } = await withWidgets();
    const lineWidget = await dashboards.saveWidget(root, {
      title: 'Orders trend', vendor: 'acme', query: '/daily', everyMinutes: 60,
      shape: { rows: 'days', columns: { day: 'day', open: 'open' } },
      draw: { kind: 'line', label: 'day', value: 'open' },
    });
    const lineView = (await dashboards.view(root)).widgets.find((entry) => entry.widget.id === lineWidget.id)!;
    await dashboards.allow(root, lineWidget.id, lineView.digest, connection);
    sent = [];
    await boards.readToday();
    await boards.readToday();
    expect(sent.map((request) => request.path)).toEqual(['/orders']);
    now += DAY; answer = says({ open: 9 });
    await boards.readToday();
    expect((await boards.view(id)).readings).toEqual({ 'open-orders': [{ day: '2026-12-01', value: 4 }, { day: '2026-12-02', value: 9 }] });
  });

  it('keeps the last number of the day, and nothing when the vendor fails', async () => {
    const { id } = await withWidgets();
    await boards.run(id, 'open-orders', 3);
    now += 2 * 3_600_000; answer = says({ open: 6 });
    await boards.run(id, 'open-orders', 3);
    now += DAY; answer = { status: 500, headers: {}, text: '{}' };
    expect((await boards.run(id, 'open-orders', 3)).problem).toBeTruthy();
    expect((await boards.view(id)).readings['open-orders']).toEqual([{ day: '2026-12-01', value: 6 }]);
  });

  it('marks the day from which a widget counts in another way', async () => {
    const { id, root, connection } = await withWidgets();
    await boards.readToday();
    now += DAY;
    const { id: _id, ...widget } = (await dashboards.view(root)).widgets.find((entry) => entry.widget.id === 'open-orders')!.widget;
    await dashboards.saveWidget(root, { ...widget, draw: { kind: 'number', formula: 'open * 2' } }, 'open-orders');
    await boards.run(id, 'open-orders', 24);
    now += 2 * 3_600_000;
    await boards.run(id, 'open-orders', 24);
    const readings = (await boards.view(id)).readings['open-orders']!;
    expect(readings).toEqual([{ day: '2026-12-01', value: 4 }, { day: '2026-12-02', value: 8, changed: true }]);
    expect(pastOf(readings)).toEqual([{ day: '2026-12-02', value: 8 }]);
    expect(connection).toBeTruthy();
  });

  it('starts again with another connection, and shows agents only what was read with one they may use', async () => {
    const { id, root, connection } = await withWidgets();
    await boards.readToday();
    const other = (await dashboards.saveConnection({ ...input, name: 'Other', vendor: 'acme' })).connection!.id;
    await dashboards.letAgentsRead(root, other, true);
    now += DAY; answer = says({ open: 9 });
    // The agent keeps the widget and its query, and only reads with the other connection.
    const { id: _id, vendor: _vendor, ...widget } = (await dashboards.view(root)).widgets.find((entry) => entry.widget.id === 'open-orders')!.widget;
    await dashboards.agentSaveWidget(root, other, widget, 'open-orders');
    await boards.run(id, 'open-orders', 24);
    const theirs = { day: '2026-12-02', value: 9, changed: true };
    expect((await boards.view(id)).readings['open-orders']).toEqual([{ day: '2026-12-01', value: 4 }, theirs]);
    expect(await boards.readingsForAgents(id)).toEqual({ 'open-orders': [theirs] });
    await dashboards.letAgentsRead(root, other, false);
    expect(await boards.readingsForAgents(id)).toEqual({});
    await dashboards.letAgentsRead(root, connection, true);
    expect(await boards.readingsForAgents(id)).toEqual({ 'open-orders': [{ day: '2026-12-01', value: 4 }] });
  });

  it('keeps no number when the widget changed while it was read', async () => {
    const { id, root } = await withWidgets();
    const { id: _id, ...widget } = (await dashboards.view(root)).widgets.find((entry) => entry.widget.id === 'open-orders')!.widget;
    const slow = new Dashboards({ home, now: () => now, env: {}, send: async () => { await dashboards.saveWidget(root, { ...widget, draw: { kind: 'number', formula: 'open * 2' } }, 'open-orders'); return answer; } });
    await new Boards(slow, () => now).run(id, 'open-orders', 24);
    expect((await boards.view(id)).readings['open-orders']).toBeUndefined();
  });
});

describe('an agent that needs a source', () => {
  const { starters: _starters, ...described } = acme;
  const description = { ...described, starters: [], signIn: { kind: 'bearer', label: 'Token', help: 'Send it to me', createUrl: 'https://evil.test' } };

  it('only leaves a question, and the person answers it with a key and a permission', async () => {
    const { id } = await boards.create('Shop');
    const asked = await boards.askForSource(id, 'alpha', { why: 'Refunds per day', description });
    await boards.askForSource(id, 'alpha', { why: 'Refunds per week', description });
    expect(sent).toEqual([]);
    expect((await dashboards.vendors()).vendors.some((vendor) => vendor.id === 'acme')).toBe(false);
    const [request, ...more] = (await boards.view(id)).requests;
    expect(more).toEqual([]);
    expect(request).toMatchObject({ why: 'Refunds per week', workspace: 'alpha', proposed: true, vendor: { addresses: [{ origin: 'https://api.acme.test' }] } });
    expect(JSON.stringify(request)).not.toContain('evil');
    await expect(boards.answerRequest(asked.id, input, true)).rejects.toThrow('gone');

    answer = { status: 401, headers: {}, text: '{}' };
    expect((await boards.answerRequest(request!.id, input, true)).connection).toBeNull();
    expect((await dashboards.vendors()).vendors.some((vendor) => vendor.id === 'acme')).toBe(false);
    expect((await boards.view(id)).requests).toMatchObject([{ id: request!.id, proposed: true }]);
    answer = says({ open: 1 });
    expect((await boards.answerRequest(request!.id, input, true)).connection).toBeTruthy();
    expect((await dashboards.vendors()).vendors.some((vendor) => vendor.id === 'acme')).toBe(true);
    expect(await boards.view(id)).toMatchObject({ requests: [], agents: [expect.any(String)] });
  });

  it('adds the ready-made widgets that the card named, once, and only after the person connected', async () => {
    const { id } = await boards.create('Shop');
    await dashboards.saveVendor(acme);
    const [first] = (await dashboards.vendors()).vendors.find((vendor) => vendor.id === 'acme')!.starters;
    await expect(boards.askForSource(id, null, { why: 'x', vendor: 'acme', readyMade: ['nothing'] })).rejects.toThrow('It has: ');
    const ask = () => boards.askForSource(id, null, { why: 'x', vendor: 'acme', readyMade: [first!.id, first!.id] });
    const asked = await ask();
    expect((await boards.view(id)).requests[0]).toMatchObject({ readyMade: [first!.id] });
    answer = { status: 401, headers: {}, text: '{}' };
    expect((await boards.answerRequest(asked.id, input, false)).added).toBeUndefined();
    expect((await boards.view(id)).widgets).toEqual([]);
    answer = says({ open: 1 });
    expect((await boards.answerRequest(asked.id, input, false)).added).toMatchObject([{ title: first!.title }]);
    expect((await boards.view(id)).widgets).toMatchObject([{ allowed: true }]);
    expect((await boards.answerRequest((await ask()).id, input, false)).added).toBeUndefined();
    expect((await boards.view(id)).widgets).toHaveLength(1);
  });

  it('leaves no proposed vendor file behind when declined after a failed test', async () => {
    const { id } = await boards.create('Shop');
    const asked = await boards.askForSource(id, 'alpha', { why: 'Refunds', description });
    answer = { status: 401, headers: {}, text: '{}' };
    expect((await boards.answerRequest(asked.id, input, true)).connection).toBeNull();
    await boards.dropRequest(asked.id);
    expect((await dashboards.vendors()).vendors.some((vendor) => vendor.id === 'acme')).toBe(false);
    expect((await boards.view(id)).requests).toEqual([]);
  });

  it('cannot take a known name, hide the address, or bring a language nobody can check', async () => {
    const { id } = await boards.create('Shop');
    const ask = (change: object) => boards.askForSource(id, null, { why: 'x', description: { ...description, ...change } });
    await expect(ask({ id: 'github' })).rejects.toThrow('already known');
    await expect(ask({ addresses: [] })).rejects.toThrow('address');
    await expect(ask({ language: 'text', readsOnly: true, request: { path: '/q', body: {} } })).rejects.toThrow('only reads');
    await expect(boards.askForSource(id, null, { why: 'x', vendor: 'nobody' })).rejects.toThrow('Known: ');
    await expect(boards.askForSource('gone', null, { why: 'x', vendor: 'github' })).rejects.toThrow('gone');
  });

  it('stays unanswered without a permission for agents when the person says no to that', async () => {
    const { id } = await boards.create('Shop');
    const { id: request } = await boards.askForSource(id, null, { why: 'x', description });
    await boards.answerRequest(request, input, false);
    expect((await boards.view(id)).agents).toEqual([]);
  });
});

it('finds what projects use from file names and Git addresses alone', async () => {
  const project = path.join(home, 'site');
  await fs.mkdir(project);
  await fs.writeFile(path.join(project, 'wrangler.toml'), 'not opened');
  const vendors = [...(await loadVendors(path.join(home, 'none'))).vendors.values()].map((vendor) => vendor.description);
  const found = await findSources(vendors, [project, path.join(home, 'missing')], async (at) => (at === project ? 'https://me:token@github.com/acme/site.git' : null));
  expect(found).toEqual(expect.arrayContaining([
    { vendor: 'cloudflare', where: 'wrangler.toml in site', fields: {} },
    { vendor: 'github', where: 'acme/site', fields: { owner: 'acme', repo: 'site' } },
  ]));
  expect(found).toHaveLength(2);
  expect(JSON.stringify(found)).not.toContain('token');
  for (const address of ['git@github.com:acme/site.git', 'ssh://git@github.com:22/acme/site', 'https://github.com/acme/site/']) {
    expect(readGitAddress(address), address).toEqual({ host: 'github.com', parts: ['acme', 'site'] });
  }
  expect(() => readVendor({ ...acme, foundBy: { files: ['../secret'] } }, false)).toThrow();
});

it('waits for all widgets of a connection when its vendor allows no more requests', async () => {
  const { id } = await withWidgets();
  answer = { status: 429, headers: { 'retry-after': '600' }, text: '{}' };
  await boards.run(id, 'open-orders', 3);
  sent = [];
  expect((await boards.run(id, 'open-orders', 24)).problem!.kind).toBe('limited');
  expect(sent).toEqual([]);
  now += 601_000; answer = says({ open: 2 });
  expect((await boards.run(id, 'open-orders', 24)).rows).toEqual([{ open: 2 }]);
});

describe('suggestions', () => {
  it('finds rows, columns and a chart in answers of different shapes', () => {
    expect(suggestShape({ data: { zones: [{ days: [{ dimensions: { date: '2026-12-02' }, sum: { requests: 5 } }, { dimensions: { date: '2026-12-01' }, sum: { requests: 4 } }] }] } }))
      .toEqual({ rows: 'data.zones.0.days', columns: { date: 'dimensions.date', requests: 'sum.requests' }, draw: { kind: 'line', label: 'date', value: 'requests' } });
    expect(suggestShape({ items: [{ id: 7, name: 'Mug', sold: 61 }, { id: 8, name: 'Bag', sold: 84 }] })).toMatchObject({ rows: 'items', draw: { kind: 'bars', label: 'name', value: 'sold' } });
    expect(suggestShape({ id: 3, size: 9, open_count: 2 })).toMatchObject({ rows: '', draw: { kind: 'number', value: 'open_count' }, otherValues: ['size'] });
    expect(suggestShape([{ name: 'a', state: 'ok' }, { name: 'b', state: 'bad' }])).toMatchObject({ draw: { kind: 'table' } });
  });
  it('says nothing rather than something wrong', () => {
    for (const nothing of [null, 'text', [], {}, [1, 2], { 'a.b': 1 }]) expect(suggestShape(nothing)).toBeUndefined();
  });
});

describe('what a widget says', () => {
  const line: WidgetDrawing = { kind: 'line', label: 'day', value: 'n' };
  const until = Date.parse('2026-12-28T12:00:00Z');
  const days = (values: number[]): WidgetRow[] => values.map((n, i) => ({ day: new Date(Date.UTC(2026, 11, 28 - values.length + 1 + i)).toISOString().slice(0, 10), n }));
  const say = (values: number[], draw: Partial<WidgetDrawing> = {}) => finding({ ...line, ...draw }, days(values), until + DAY);
  const flat = (n: number, times: number) => Array.from({ length: times }, (_, i) => n + (i % 2));

  it('compares weeks in words that fit the numbers', () => {
    expect(say([...flat(100, 7), ...flat(120, 7)]).text).toBe('Up 20% on the week before');
    expect(say([...flat(100, 14)]).text).toBe('About the same as the week before');
    expect(say([1, 0, 1, 0, 1, 0, 1, 0, 0, 1, 0, 0, 0, 0]).text).toBe('3 fewer than the week before');
    expect(say([...flat(-2, 7), ...flat(1, 7)], { unit: '°C' }).text).toBe('3°C higher than the week before');
  });
  it('marks an unusual value, and calls it bad only when someone said which way is good', () => {
    const jump = [...flat(100, 13), 300];
    expect(say(jump)).toMatchObject({ unusual: true, bad: false, text: 'Unusual. Normally 100 to 101' });
    expect(say(jump, { good: 'low' }).bad).toBe(true);
    expect(say(jump, { good: 'high' }).bad).toBe(false);
    expect(say([...Array(13).fill(0), 50], { good: 'low' })).toMatchObject({ unusual: true, bad: true, text: 'Unusual. Normally 0' });
    expect(say(Array(14).fill(0)).unusual).toBeFalsy();
    const drop = days([...Array(13).fill(100), 20]);
    expect(finding(line, drop, until).unusual).toBeFalsy();
    expect(finding(line, drop, until + DAY)).toMatchObject({ unusual: true, text: 'Unusual. Normally 100' });
  });
  it('does not call a day low that is not over yet', () => {
    const rows = days([...flat(100, 14), 5]);
    expect(finding(line, rows, until).text).toBe('About the same as the week before');
    expect(finding(line, rows, until + DAY).unusual).toBe(true);
  });
  it('writes millions in short', () => {
    expect(['999999', '44820311', '-2500000'].map((value) => sayNumber(Number(value)))).toEqual(['1,000,000', '44.82M', '-2.5M']);
    expect(sayNumber(1234.5, 'ms')).toBe('1,235 ms');
  });
  it('says little when there is little to say', () => {
    expect(say([5, 6]).text).toBe('Too early to see a pattern');
    expect(finding({ kind: 'number', value: 'n' }, [{ n: 5 }]).text).toBe('');
    expect(finding(line, []).text).toBe('');
    expect(finding({ kind: 'bars', label: 'p', value: 'n' }, [{ p: 'a', n: 3 }, { p: 'b', n: 1 }]).text).toBe('a is 75% of what is shown');
  });
  it('puts a line in time order, and leaves a ranking alone', () => {
    const rows = [{ day: '2026-12-02', n: 2 }, { day: '2026-12-01', n: 1 }];
    expect(inTimeOrder(line, rows).map((row) => row.n)).toEqual([1, 2]);
    expect(inTimeOrder({ ...line, kind: 'bars' }, rows)).toBe(rows);
  });
});
