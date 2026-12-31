import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MAX_FROM_PHONE_BYTES, PhoneEnd, readPairingCode, writePairingCode, type PairingCode } from '../shared/phone-link.js';
import { ComputerLink, HELLO_MS, MAX_AT_ONCE, type PhoneRequest } from './computer-link.js';
import { nodeNoiseCrypto as crypto } from './node-crypto.js';
import { PAIRING_MS, Pairing } from './pairing.js';
import { MAX_PHONES, Phones, type Phone } from './phones.js';

let dir: string;
let phones: Phones;
let pairing: Pairing;
let handle: (phone: Phone, request: PhoneRequest) => Promise<unknown>;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'phones-'));
  phones = await Phones.open(dir);
  pairing = new Pairing(phones);
  handle = async (phone, request) => ({ to: phone.name, ...request });
});
afterEach(async () => {
  vi.useRealTimers();
  pairing.cancel();
  await phones.close();
  await fs.rm(dir, { recursive: true, force: true });
});

/** A connection with nothing in between: `sent` is what the computer gave the carrier. */
function connect() {
  const sent: Uint8Array[] = [];
  const state = { closed: 0 };
  const link = new ComputerLink({
    phones, pairing, computerName: 'Studio PC', handle: (phone, request) => handle(phone, request),
    sendFrame: (frame) => void sent.push(frame), onClose: () => { state.closed += 1; },
  });
  return { link, sent, state };
}

const codeOf = (state = pairing.start('ws://192.168.1.4:4000', ['shop'])): PairingCode => {
  if (state.step !== 'code') throw new Error('No code');
  const code = readPairingCode(state.code);
  if (!code || code === 'other-version') throw new Error('Not readable');
  return code;
};

function askToPair(code: PairingCode, phoneKeys = crypto.generateKeyPair(), phoneName = 'Pixel') {
  const connection = connect();
  const phone = new PhoneEnd({ crypto, phoneKeys, computerKey: code.computerKey, pairing: { secret: code.secret, phoneName } });
  connection.link.receive(phone.hello());
  return { ...connection, phone, phoneKeys };
}

async function pairedPhone(phoneKeys = crypto.generateKeyPair()) {
  const asked = askToPair(codeOf(), phoneKeys);
  const { checkNumber } = asked.phone.open(asked.sent[0]!);
  return { known: await pairing.accept(checkNumber), phoneKeys };
}

function connectKnown(phoneKeys = crypto.generateKeyPair()) {
  const connection = connect();
  const phone = new PhoneEnd({ crypto, phoneKeys, computerKey: phones.computerKeys.publicKey });
  const hello = phone.hello();
  connection.link.receive(hello);
  const say = (message: unknown) => phone.write(message).forEach((frame) => connection.link.receive(frame));
  const heard = () => connection.sent.splice(0).flatMap((frame) => {
    const read = phone.read(frame);
    return read ? [read.message] : [];
  });
  return { ...connection, phone, hello, say, heard, open: () => phone.open(connection.sent.shift()!) };
}

describe('pairing', () => {
  it('lets a phone in after the person says yes, for the chosen workspaces only', async () => {
    const { phone, sent, state } = askToPair(codeOf());
    const { checkNumber } = phone.open(sent[0]!);
    expect(checkNumber).toMatch(/^\d{6}$/);
    expect(pairing.state()).toMatchObject({ step: 'asking', phone: { name: 'Pixel', checkNumber } });
    expect(phones.list()).toEqual([]);
    const known = await pairing.accept(checkNumber);
    expect(phone.read(sent[1]!)).toEqual({ message: { paired: true, computerName: 'Studio PC' } });
    expect(state.closed).toBe(1);
    expect(phones.mayUse(known.id, 'shop')).toBe(true);
    expect(phones.mayUse(known.id, 'other')).toBe(false);
    expect(pairing.state()).toEqual({ step: 'closed' });
  });

  it('tells the phone no, and keeps nothing', () => {
    const { phone, sent } = askToPair(codeOf());
    phone.open(sent[0]!);
    pairing.cancel();
    expect(phone.read(sent[1]!)).toEqual({ message: { paired: false } });
    expect(phones.list()).toEqual([]);
  });

  it('takes a code once', () => {
    const code = codeOf();
    askToPair(code);
    const second = askToPair(code);
    expect(second.sent).toEqual([]);
    expect(second.state.closed).toBe(1);
    expect(pairing.state()).toMatchObject({ step: 'asking' });
  });

  it('is not used up by a phone with a wrong secret', () => {
    const code = codeOf();
    const wrong = askToPair({ ...code, secret: new Uint8Array(32) });
    expect(wrong.sent).toEqual([]);
    expect(wrong.state.closed).toBe(1);
    expect(askToPair(code).sent).toHaveLength(1);
  });

  it('refuses a code whose time is up, also when the timer is late', () => {
    vi.useFakeTimers();
    const code = codeOf();
    vi.setSystemTime(Date.now() + PAIRING_MS);
    expect(askToPair(code).sent).toEqual([]);
    expect(pairing.state()).toEqual({ step: 'closed' });
  });

  it('refuses the older of two codes', () => {
    const old = codeOf();
    codeOf();
    expect(askToPair(old).sent).toEqual([]);
  });

  it('says yes only to the phone the person saw', async () => {
    askToPair(codeOf());
    await expect(pairing.accept('not it')).rejects.toThrow('no longer waiting');
    expect(phones.list()).toEqual([]);
  });

  it('stops asking when the phone goes away', async () => {
    const { link, phone, sent } = askToPair(codeOf());
    const { checkNumber } = phone.open(sent[0]!);
    link.close();
    expect(pairing.state()).toEqual({ step: 'closed' });
    await expect(pairing.accept(checkNumber)).rejects.toThrow('no longer waiting');
  });

  it('answers nothing to a phone that asks before it is let in', () => {
    const asked = askToPair(codeOf());
    asked.phone.open(asked.sent[0]!);
    asked.phone.write({ id: 1, ask: 'turns' }).forEach((frame) => asked.link.receive(frame));
    expect(asked.state.closed).toBe(1);
    expect(asked.sent).toHaveLength(1);
  });

  it('shows a name without characters that change how it reads', () => {
    askToPair(codeOf(), undefined, `\u202eevil\n\u0007${'x'.repeat(200)}`);
    const state = pairing.state();
    const name = state.step === 'asking' ? state.phone.name : '';
    expect(name).toMatch(/^evil x+$/);
    expect(name.length).toBeLessThanOrEqual(30);
  });
});

describe('a known phone', () => {
  it('asks and gets its answer', async () => {
    const { phoneKeys } = await pairedPhone();
    const known = connectKnown(phoneKeys);
    known.open();
    known.say({ id: 1, ask: 'turns' });
    await vi.waitFor(() => expect(known.sent).toHaveLength(1));
    expect(known.heard()).toEqual([{ id: 1, result: { to: 'Pixel', ask: 'turns' } }]);
  });

  it('gets a long answer whole', async () => {
    const { phoneKeys } = await pairedPhone();
    const text = 'å'.repeat(100_000);
    handle = async () => text;
    const known = connectKnown(phoneKeys);
    known.open();
    known.say({ id: 1, ask: 'read' });
    await vi.waitFor(() => expect(known.sent.length).toBeGreaterThan(3));
    expect(known.heard()).toEqual([{ id: 1, result: text }]);
  });

  it('learns only that something failed, and the connection goes on', async () => {
    const { phoneKeys } = await pairedPhone();
    const known = connectKnown(phoneKeys);
    known.open();
    handle = async () => { throw new Error('/home/me/secret'); };
    known.say({ id: 1, ask: 'read' });
    await vi.waitFor(() => expect(known.sent).toHaveLength(1));
    handle = async () => 'x'.repeat(2_000_000);
    known.say({ id: 2, ask: 'read' });
    await vi.waitFor(() => expect(known.sent).toHaveLength(2));
    expect(known.heard()).toEqual([{ id: 1, failed: 'error' }, { id: 2, failed: 'error' }]);
    expect(known.state.closed).toBe(0);
  });

  it('is not answered when this computer does not know it', () => {
    const stranger = connectKnown();
    expect(stranger.sent).toEqual([]);
    expect(stranger.state.closed).toBe(1);
  });

  it('cannot use a pairing hello without an open code', async () => {
    const { phoneKeys } = await pairedPhone();
    const again = askToPair({ computerKey: phones.computerKeys.publicKey, secret: new Uint8Array(32), address: 'x' }, phoneKeys);
    expect(again.sent).toEqual([]);
  });

  it('gets no news until it has shown it is really there', async () => {
    const { phoneKeys } = await pairedPhone();
    const first = connectKnown(phoneKeys);
    // A recording of its first message opens a connection, but whoever plays it can say and read nothing.
    const recorded = connect();
    recorded.link.receive(first.hello);
    expect(recorded.link.tell({ news: 'turns' })).toBe(false);
    first.open();
    first.say({ id: 1, ask: 'turns' });
    expect(first.link.tell({ news: 'turns' })).toBe(true);
  });

  it('is cut off when it sends too much, something broken, or another form', async () => {
    const { phoneKeys } = await pairedPhone();
    const broken = connectKnown(phoneKeys);
    broken.link.receive(new Uint8Array(50));
    expect(broken.state.closed).toBe(1);
    const form = connectKnown(phoneKeys);
    form.open();
    form.say({ id: 1, ask: 'turns', also: 'this' });
    expect(form.state.closed).toBe(1);
    const long = connectKnown(phoneKeys);
    long.open();
    expect(() => long.phone.write('x'.repeat(MAX_FROM_PHONE_BYTES))).toThrow('too long');
  });

  it('is told to wait when it asks too much at once', async () => {
    const { phoneKeys } = await pairedPhone();
    handle = () => new Promise(() => undefined);
    const known = connectKnown(phoneKeys);
    known.open();
    for (let id = 0; id <= MAX_AT_ONCE; id += 1) known.say({ id, ask: 'read' });
    expect(known.heard()).toEqual([{ id: MAX_AT_ONCE, failed: 'busy' }]);
  });

  it('is closed when it says nothing at first', () => {
    vi.useFakeTimers();
    const { state } = connect();
    vi.advanceTimersByTime(HELLO_MS);
    expect(state.closed).toBe(1);
  });

  it('closes once when the carrier fails', async () => {
    const { phoneKeys } = await pairedPhone();
    let closed = 0;
    let fail = false;
    const sent: Uint8Array[] = [];
    const link = new ComputerLink({
      phones, pairing, computerName: 'Studio PC', handle: async () => 1, onClose: () => { closed += 1; },
      sendFrame: (frame) => { if (fail) throw new Error('gone'); sent.push(frame); },
    });
    const phone = new PhoneEnd({ crypto, phoneKeys, computerKey: phones.computerKeys.publicKey });
    link.receive(phone.hello());
    phone.open(sent[0]!);
    fail = true;
    phone.write({ id: 1, ask: 'turns' }).forEach((frame) => link.receive(frame));
    await vi.waitFor(() => expect(closed).toBe(1));
    link.close();
    expect(closed).toBe(1);
  });
});

describe('removing a phone', () => {
  it('cuts it off at once, also in the middle of an answer, and does not let it back', async () => {
    const { known, phoneKeys } = await pairedPhone();
    let finish = (_: unknown) => undefined as void;
    handle = () => new Promise((resolve) => { finish = resolve; });
    const connected = connectKnown(phoneKeys);
    connected.open();
    connected.say({ id: 1, ask: 'read' });
    const removing = phones.remove(known.id);
    expect(connected.state.closed).toBe(1);
    expect(phones.mayUse(known.id, 'shop')).toBe(false);
    finish('private');
    await removing;
    expect(connected.sent).toEqual([]);
    expect(connectKnown(phoneKeys).sent).toEqual([]);
  });

  it('wins over a change that is being saved, and stays after a restart', async () => {
    const { known } = await pairedPhone();
    const saving = phones.setWorkspaces(known.id, ['shop', 'docs']);
    const inLine = phones.setWorkspaces(known.id, ['shop', 'more']);
    // Far enough for the first change to be on its way to the disk; it would throw if the phone were gone before that.
    await Promise.resolve();
    const removing = phones.remove(known.id);
    const refused = expect(inLine).rejects.toThrow('no longer connected');
    await saving;
    expect(phones.has(known.id)).toBe(false);
    await Promise.all([refused, removing]);
    expect(phones.list()).toEqual([]);
    await phones.close();
    phones = await Phones.open(dir);
    expect(phones.list()).toEqual([]);
  });

  it('that cannot be saved keeps it out, stays in sight, and can be done again', async () => {
    const { known, phoneKeys } = await pairedPhone();
    const file = path.join(dir, 'phones.json');
    const before = await fs.readFile(file, 'utf8');
    // A folder in its place: the file cannot be replaced, on any system.
    await fs.rm(file);
    await fs.mkdir(path.join(file, 'in the way'), { recursive: true });
    await expect(phones.remove(known.id)).rejects.toThrow('It can connect again after ContextSpace restarts');
    expect(phones.list()).toEqual([]);
    expect(phones.removedButNotSaved()).toEqual([known]);
    expect(connectKnown(phoneKeys).sent).toEqual([]);

    await expect(phones.remove(known.id)).rejects.toThrow('Try again');
    expect(phones.removedButNotSaved()).toEqual([known]);
    await fs.rm(file, { recursive: true });
    await fs.writeFile(file, before);
    await phones.remove(known.id);
    expect(phones.removedButNotSaved()).toEqual([]);
    await phones.close();
    phones = await Phones.open(dir);
    expect(phones.list()).toEqual([]);
  });

  it('that could not be saved is saved when ContextSpace stops', async () => {
    const { known } = await pairedPhone();
    const file = path.join(dir, 'phones.json');
    const before = await fs.readFile(file, 'utf8');
    await fs.rm(file);
    await fs.mkdir(path.join(file, 'in the way'), { recursive: true });
    await expect(phones.remove(known.id)).rejects.toThrow('Try again');
    await fs.rm(file, { recursive: true });
    await fs.writeFile(file, before);
    await phones.close();
    phones = await Phones.open(dir);
    expect(phones.list()).toEqual([]);
  });
});

describe('the list of phones', () => {
  it('is the same after a restart, with the same key, and only this user can read it', async () => {
    const { known, phoneKeys } = await pairedPhone();
    const key = phones.computerKeys.publicKey;
    await phones.close();
    phones = await Phones.open(dir);
    pairing = new Pairing(phones);
    expect(phones.computerKeys.publicKey).toEqual(key);
    expect(phones.list()).toEqual([known]);
    expect(connectKnown(phoneKeys).sent).toHaveLength(1);
    if (process.platform !== 'win32') expect((await fs.stat(path.join(dir, 'phones.json'))).mode & 0o777).toBe(0o600);
  });

  it('keeps one place for a phone that pairs again', async () => {
    const { known, phoneKeys } = await pairedPhone();
    const again = await pairedPhone(phoneKeys);
    expect(again.known.id).toBe(known.id);
    expect(phones.list()).toHaveLength(1);
  });

  it('is used by one process at a time', async () => {
    await expect(Phones.open(dir)).rejects.toThrow('Another ContextSpace');
  });

  it('refuses a change for a phone that is gone', async () => {
    const { known } = await pairedPhone();
    await phones.remove(known.id);
    await expect(phones.setWorkspaces(known.id, ['shop'])).rejects.toThrow('no longer connected');
  });

  it('stays as it is when it cannot be read', async () => {
    await phones.close();
    const file = path.join(dir, 'phones.json');
    await fs.writeFile(file, '{"version":1');
    await expect(Phones.open(dir)).rejects.toThrow('cannot be read');
    expect(await fs.readFile(file, 'utf8')).toBe('{"version":1');
    await fs.rm(file);
    phones = await Phones.open(dir);
  });

  it('has a limit', async () => {
    for (let index = 0; index < MAX_PHONES; index += 1) await phones.add({ name: `Phone ${index}`, publicKey: crypto.generateKeyPair().publicKey, workspaces: [] });
    await expect(pairedPhone()).rejects.toThrow('Remove one first');
    expect(phones.list()).toHaveLength(MAX_PHONES);
  });
});

describe('the code', () => {
  const code: PairingCode = { computerKey: new Uint8Array(32).fill(251), secret: new Uint8Array(32).fill(254), address: 'wss://relay.example/c?x=1&y=2' };

  it('comes back as it was written', () => {
    expect(readPairingCode(writePairingCode(code))).toEqual(code);
  });

  it('is not mistaken for another one', () => {
    const text = writePairingCode(code);
    expect(readPairingCode('https://example.com')).toBeNull();
    expect(readPairingCode(text.replace('v=1', 'v=2'))).toBe('other-version');
    expect(readPairingCode(text.replace(/s=[^&]+/, 's=abc'))).toBeNull();
    expect(readPairingCode(text.replace(/a=.+/, 'a=%'))).toBeNull();
  });
});
