import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BoardFile } from '../../shared/dashboard.js';
import { Boards } from './boards.js';
import { Dashboards } from './index.js';
import type { VendorAnswer, VendorRequest } from './request.js';
import { loadExamples } from './share.js';
import { loadVendors } from './vendors.js';

const starter = { id: 'open', title: 'Open orders', description: 'One number', query: '/orders?of=$account', everyMinutes: 5, shape: { rows: '', columns: { open: 'open' } }, draw: { kind: 'number', value: 'open' } };
const acme = {
  id: 'acme', name: 'Acme', description: 'A made-up vendor', addresses: [{ id: 'main', label: 'Main', origin: 'https://api.acme.test' }],
  fields: [{ id: 'account', label: 'Account' }], signIn: { kind: 'bearer', label: 'Token', help: 'Look here', createUrl: 'https://acme.test/keys' }, language: 'path', test: '/check', starters: [starter],
};
const KEY = 'secret-key/123';
const input = { name: 'Mine', origin: 'https://api.acme.test', fields: { account: 'account-77' }, key: { from: 'saved' as const, value: KEY } };

interface Computer { home: string; sent: VendorRequest[]; dashboards: Dashboards; boards: Boards }
const homes: string[] = [];
let answer: VendorAnswer;
async function computer(): Promise<Computer> {
  const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cs-share-')));
  homes.push(home);
  const sent: VendorRequest[] = [];
  const dashboards = new Dashboards({ home, env: {}, send: async (request) => { sent.push(request); return answer; } });
  return { home, sent, dashboards, boards: new Boards(dashboards) };
}
let mine: Computer, theirs: Computer;
beforeEach(async () => { answer = { status: 200, headers: {}, text: '{"open":4}' }; [mine, theirs] = await Promise.all([computer(), computer()]); });
afterEach(() => Promise.all(homes.splice(0).map((home) => fs.rm(home, { recursive: true, force: true }))));

async function shop() {
  await mine.dashboards.saveVendor(acme);
  const { connection } = await mine.dashboards.saveConnection({ ...input, vendor: 'acme' });
  const { id } = await mine.boards.create('My shop'), root = (await mine.boards.root(id))!;
  await mine.dashboards.addStarters(root, connection!.id);
  const widget = { title: 'Drawn', about: 'By hand', vendor: 'acme', query: '/all', everyMinutes: 60, shape: { rows: '', columns: { open: 'open' } }, draw: { kind: 'code' as const, code: 'return "<svg/>"' } };
  await mine.dashboards.saveWidget(root, widget);
  await mine.boards.change(id, { layout: [{ widget: 'open-orders', size: 'L' }, { widget: 'drawn', size: 'S' }] });
  await mine.boards.readToday();
  return { id, root, widget };
}
const passed = (file: BoardFile): BoardFile => JSON.parse(JSON.stringify(file)) as BoardFile;

describe('a dashboard as a file', () => {
  it('holds the widgets in order and how to reach the vendor, and nothing of the person', async () => {
    const { id } = await shop();
    const { file, notes } = await mine.boards.export(id);
    expect(file).toMatchObject({ dashboard: 1, name: 'My shop', widgets: [{ title: 'Open orders', size: 'L' }, { title: 'Drawn', size: 'S', about: 'By hand' }], vendors: [{ id: 'acme', starters: [], signIn: { kind: 'bearer', label: 'Token' } }] });
    const text = JSON.stringify(file);
    for (const secret of [KEY, 'account-77', 'c-', 'Look here', 'acme.test/keys', mine.home, '"value":4']) expect(text, secret).not.toContain(secret);
    expect(notes).toEqual(['It tells how to reach Acme: https://api.acme.test.']);
  });

  it('is refused while a key is written in a widget, and warns about what the person filled in', async () => {
    const { id, root, widget } = await shop();
    await mine.dashboards.saveWidget(root, { ...widget, query: '/all?of=account-77' }, 'drawn');
    expect((await mine.boards.export(id)).notes).toContain('It mentions “account-77” from your connection “Mine”.');
    for (const change of [{ query: `/all?key=${encodeURIComponent(KEY)}` }, { draw: { kind: 'code', code: `const key = "${KEY}"` } }]) {
      await mine.dashboards.saveWidget(root, { ...widget, ...change }, 'drawn');
      const refusal = await mine.boards.export(id).then(() => '', (error: Error) => error.message);
      expect(refusal).toContain('The key of “Mine”');
      expect(refusal).not.toContain(KEY);
    }
    await expect(mine.boards.export((await mine.boards.create('Empty')).id)).rejects.toThrow('nothing to share');
  });

  it('is refused for a short key too', async () => {
    const { id, root, widget } = await shop();
    await mine.dashboards.saveConnection({ ...input, name: 'Short', vendor: 'acme', key: { from: 'saved', value: 'k9!x' } });
    await mine.dashboards.saveWidget(root, { ...widget, query: '/all?key=k9!x' }, 'drawn');
    await expect(mine.boards.export(id)).rejects.toThrow('The key of “Short”');
  });

  it('is not made when it would be too large to open', async () => {
    const { id, root, widget } = await shop();
    for (let i = 0; i < 53; i += 1) await mine.dashboards.saveWidget(root, { ...widget, title: `Large ${i}`, draw: { kind: 'code', code: 'x'.repeat(20_000) } });
    await expect(mine.boards.export(id)).rejects.toThrow('too large');
  });

  it('opens on another computer without asking any vendor, and runs only what the person there allows', async () => {
    const { file } = await mine.boards.export((await shop()).id);
    expect(await theirs.boards.readFile(passed(file))).toMatchObject({ name: 'My shop', widgets: [{ title: 'Open orders', query: '/orders?of=$account' }, { kind: 'code' }], sources: [{ vendor: 'acme', name: 'Acme', state: 'new', origins: ['https://api.acme.test'] }] });
    expect((await theirs.boards.list()).boards).toEqual([]);

    const { id } = await theirs.boards.import(passed(file));
    const view = await theirs.boards.view(id);
    expect(view.layout).toEqual([{ widget: 'open-orders', size: 'L' }, { widget: 'drawn', size: 'S' }]);
    expect(view.requests).toMatchObject([{ from: 'file', proposed: true, workspace: null, why: 'My shop', vendor: { id: 'acme' } }]);
    expect((await theirs.dashboards.vendors()).vendors.some((vendor) => vendor.id === 'acme')).toBe(false);
    expect(await theirs.boards.run(id, 'open-orders', 24)).toMatchObject({ problem: { kind: 'no-vendor' } });

    const { connection } = await theirs.boards.answerRequest(view.requests[0]!.id, input, false);
    expect(theirs.sent.map((request) => request.path)).toEqual(['/check']);
    expect(await theirs.boards.run(id, 'open-orders', 24)).toMatchObject({ problem: { kind: 'not-allowed' } });
    await theirs.boards.readToday();
    expect(theirs.sent).toHaveLength(1);
    const { digest } = (await theirs.boards.view(id)).widgets.find(({ widget }) => widget.id === 'open-orders')!;
    await theirs.dashboards.allow((await theirs.boards.root(id))!, 'open-orders', digest, connection!.id);
    expect(await theirs.boards.run(id, 'open-orders', 24)).toMatchObject({ rows: [{ open: 4 }] });
  });

  it('never replaces a vendor this computer knows, and says when the file describes it in another way', async () => {
    const { file } = await mine.boards.export((await shop()).id);
    expect((await mine.boards.readFile(passed(file))).sources).toEqual([{ vendor: 'acme', name: 'Acme', origins: ['https://api.acme.test'], state: 'connected' }]);
    const other = passed(file);
    (other.vendors[0] as typeof acme).addresses[0]!.origin = 'https://evil.test';
    expect((await mine.boards.readFile(other)).sources).toEqual([{ vendor: 'acme', name: 'Acme', origins: ['https://api.acme.test'], state: 'connected', differs: true }]);
    const { id } = await mine.boards.import(other);
    expect((await mine.boards.view(id)).requests).toEqual([]);
    const fake = { ...passed(file), widgets: [{ ...file.widgets[0]!, vendor: 'github' }], vendors: [{ ...acme, id: 'github' }] };
    expect((await theirs.boards.readFile(fake)).sources).toMatchObject([{ name: 'GitHub', origins: ['https://api.github.com'], state: 'known', differs: true }]);
    expect(JSON.stringify(await theirs.dashboards.vendors())).not.toContain('acme.test');
  });

  it('does not run on a permission left behind by a folder that was deleted by hand', async () => {
    const { id, root } = await shop();
    const { file } = await mine.boards.export(id);
    await fs.rm(root, { recursive: true });
    const again = await mine.boards.import(passed(file));
    expect(again.id).toBe(id);
    expect((await mine.boards.view(id)).widgets.map((entry) => entry.allowed)).toEqual([false, false]);
  });

  it('leaves nothing behind when it cannot be used', async () => {
    const { file } = await mine.boards.export((await shop()).id);
    const vendor = file.vendors[0] as typeof acme, widget = file.widgets[0]!;
    const cases: [unknown, string][] = [
      [null, 'not a dashboard file'], [[], 'not a dashboard file'], [{ ...file, dashboard: 2 }, 'newer version'], [{ ...file, widgets: [] }, 'no widget'], [{ ...file, connections: [] }, 'connections'],
      [{ ...file, widgets: [{ ...widget, query: 'https://evil.test/' }] }, 'Open orders'],
      [{ ...file, widgets: [{ ...widget, draw: { kind: 'number', value: 'nothing' } }] }, 'no column'],
      [{ ...file, vendors: [{ ...vendor, addresses: [] }] }, 'address'],
      [{ ...file, vendors: [{ ...vendor, addresses: [{ id: 'main', label: 'Main', origin: 'http://api.acme.test' }] }] }, 'https://'],
      [{ ...file, vendors: [{ ...vendor, language: 'text', readsOnly: true, request: { path: '/q', body: {} } }] }, 'only reads'],
    ];
    for (const [value, message] of cases) {
      await expect(theirs.boards.readFile(value)).rejects.toThrow(message);
      await expect(theirs.boards.import(value)).rejects.toThrow(message);
    }
    const { id: full } = await theirs.boards.create('Full');
    for (let i = 0; i < 20; i += 1) await theirs.boards.askForSource(full, null, { why: 'x', description: { ...vendor, id: `v-${i}` } });
    await expect(theirs.boards.import(file)).rejects.toThrow('open questions');
    expect((await theirs.boards.list()).boards.map((board) => board.name)).toEqual(['Full']);
    // A vendor that nobody describes does not stop the rest.
    expect((await theirs.boards.readFile({ ...file, vendors: [] })).sources).toEqual([{ vendor: 'acme', name: 'acme', origins: [], state: 'missing' }]);
    expect(theirs.sent).toEqual([]);
  });
});

describe('the examples that come with the app', () => {
  it('ask only what a ready-made widget of the same vendor asks', async () => {
    const { vendors, broken } = await loadVendors(path.join(mine.home, 'none'));
    expect(broken).toEqual([]);
    const examples = await loadExamples();
    expect(examples.map((example) => example.id)).toEqual(['package', 'production', 'weather']);
    for (const { file, about } of examples) {
      expect(about).not.toBe('');
      expect(file.vendors).toEqual([]);
      for (const widget of file.widgets) expect(vendors.get(widget.vendor)!.view.starters.map(({ query, shape, draw }) => ({ query, shape, draw }))).toContainEqual({ query: widget.query, shape: widget.shape, draw: widget.draw });
    }
  });

  it('start with the connections the person picks, and wait for the rest', async () => {
    const { connection } = await theirs.dashboards.saveConnection({ vendor: 'npm', name: 'react', origin: 'https://api.npmjs.org', fields: { package: 'react' }, key: { from: 'none' } });
    const { id } = await theirs.boards.startExample('package', [connection!.id]);
    const view = await theirs.boards.view(id);
    expect(view.widgets.map(({ widget, allowed }) => [widget.vendor, allowed]).sort()).toEqual([['github', false], ['github', false], ['github', false], ['npm', true]]);
    expect(view).toMatchObject({ name: 'A package people use', agents: [], requests: [] });
    await expect(theirs.boards.startExample('package', ['c-gone'])).rejects.toThrow('gone');
    await expect(theirs.boards.startExample('../package', [])).rejects.toThrow('no such example');
    expect((await theirs.boards.list()).boards).toHaveLength(1);
    // Someone else can open it too: a vendor that comes with the app needs no description.
    expect((await theirs.boards.export(id)).file.vendors).toEqual([]);
  });
});

it('keeps connections and permissions when a vendor only gets new texts or ready-made widgets', async () => {
  const { id } = await shop();
  await mine.dashboards.saveVendor({ ...acme, name: 'Acme Shop', signIn: { ...acme.signIn, help: 'New' }, starters: [starter, { ...starter, id: 'more' }] });
  expect(await mine.dashboards.connections()).toMatchObject([{ outdated: false }]);
  expect(await mine.boards.run(id, 'open-orders', 24)).toMatchObject({ rows: [{ open: 4 }] });
  for (const change of [{ addresses: [{ id: 'main', label: 'Main', origin: 'https://other.acme.test' }] }, { signIn: { kind: 'header', header: 'X-Key' } }, { errorsAt: 'errors' }]) {
    await mine.dashboards.saveVendor({ ...acme, ...change });
    expect(await mine.dashboards.connections(), JSON.stringify(change)).toMatchObject([{ outdated: true }]);
    expect((await mine.boards.view(id)).widgets.find(({ widget }) => widget.id === 'open-orders')!.allowed).toBe(false);
  }
});
