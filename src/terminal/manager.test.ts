import { afterEach, describe, expect, it, vi } from 'vitest';
import { serverEventBus } from '../core/app/event-bus.js';
import { TerminalManager, TerminalNotFoundError, applyTerminalInput, type PtyProcess, type TerminalClient } from './manager.js';

function fixture(grace = 5000) {
  let output: (data: string) => void = () => {};
  let exit: (event: { exitCode: number }) => void = () => {};
  const pty = { pid: 123456, write: vi.fn(), resize: vi.fn(), pause: vi.fn(), resume: vi.fn(), kill: vi.fn(), onData: vi.fn(fn => { output = fn; return { dispose() {} }; }), onExit: vi.fn(fn => { exit = fn; return { dispose() {} }; }) } as unknown as PtyProcess;
  const factory = vi.fn(async () => pty), terminate = vi.fn();
  const manager = new TerminalManager(factory, terminate, grace);
  const input = { owner: 'alice', workspace: 'workspace', cwd: '/workspace', target: 'shell', launchId: 'nonce', launch: { file: '/bin/sh', args: [], env: {}, label: 'Shell' } };
  const messages: Record<string, any>[] = [];
  const client: TerminalClient = { send: data => messages.push(JSON.parse(data)), close: vi.fn() };
  return { manager, input, client, factory, pty, terminate, messages, output: (data: string) => output(data), exit: (code: number) => exit({ exitCode: code }) };
}
afterEach(() => vi.useRealTimers());
describe('backend-owned terminals', () => {
  it('makes concurrent duplicate starts idempotent and prevents foreign control', async () => {
    const f = fixture();
    const [a, b] = await Promise.all([f.manager.create(f.input), f.manager.create(f.input)]);
    expect(a.id).toBe(b.id); expect(f.factory).toHaveBeenCalledTimes(1);
    expect(Date.parse(a.startedAt)).not.toBeNaN();
    expect(f.manager.list('alice', 'workspace')[0]?.startedAt).toBe(a.startedAt);
    expect(() => f.manager.attach('bob', 'workspace', a.id, f.client)).toThrow('not found');
    expect(() => f.manager.stop('alice', 'other', a.id)).toThrow('not found');
    expect(f.manager.list('bob', 'workspace')).toEqual([]);
    f.manager.dispose();
  });
  it('ignores idle CLI launches and non-prompt input, and records work once a prompt is submitted', async () => {
    vi.useFakeTimers(); vi.setSystemTime(1_000);
    const f = fixture(); const heard = vi.fn(); f.manager.onCliWork = heard;
    const cli = { ...f.input, root: '/workspace', target: 'claude' };
    const idle = await f.manager.create({ ...cli, cwd: '/workspace/repo' });
    vi.setSystemTime(1_500); f.output('Welcome to Claude\r\n> ');
    expect(heard).not.toHaveBeenCalled();
    expect(f.manager.running('alice')[0]).toMatchObject({ id: idle.id, idleStart: true, lastOutputAt: new Date(1_500).toISOString() });
    expect(f.manager.running('alice')[0]?.lastWorkAt).toBeUndefined();

    // Focus/mouse/arrow sequences, partial typing, backspace-to-empty, and exit commands are not prompts.
    f.manager.attach('alice', 'workspace', idle.id, f.client);
    for (const data of ['\x1b[I', '\x1b[O', '\x1b[<0;12;34M', '\x1b[A', 'hi', '\x7f\x7f\r', '\x03', '/exit\r', 'exit\r', 'quit\r', '/quit\r']) {
      f.manager.control('alice', 'workspace', idle.id, f.client, { type: 'input', data });
    }
    expect(heard).not.toHaveBeenCalled();
    expect(f.manager.running('alice')[0]?.idleStart).toBe(true);
    vi.setSystemTime(1_800); f.exit(0);
    expect(heard).not.toHaveBeenCalled();

    // Stopping or disposing an idle CLI never records work either.
    const stoppedIdle = await f.manager.create({ ...cli, launchId: 'idle-stop' });
    f.manager.stop('alice', 'workspace', stoppedIdle.id);
    await f.manager.create({ ...cli, launchId: 'idle-dispose' });
    f.manager.dispose();
    expect(heard).not.toHaveBeenCalled();

    // Submitting a prompt via keystrokes marks work, clears idleStart, and updates on exit/stop/dispose.
    const active = fixture(); const heardActive = vi.fn(); active.manager.onCliWork = heardActive;
    const prompted = vi.fn(); active.manager.onCliPrompt = prompted;
    vi.setSystemTime(2_000);
    const first = await active.manager.create({ ...cli, cwd: '/workspace/repo', launchId: 'first' });
    active.manager.attach('alice', 'workspace', first.id, active.client);
    vi.setSystemTime(2_500);
    active.manager.control('alice', 'workspace', first.id, active.client, { type: 'input', data: 'fix ' });
    active.manager.control('alice', 'workspace', first.id, active.client, { type: 'input', data: 'it\r' });
    expect(heardActive).toHaveBeenLastCalledWith('/workspace', 2_500);
    expect(active.manager.running('alice')[0]?.idleStart).toBeUndefined();
    expect(active.manager.running('alice')[0]?.lastWorkAt).toBe(new Date(2_500).toISOString());
    vi.setSystemTime(3_000); active.output('working...'); vi.setSystemTime(9_000); active.exit(0);
    expect(heardActive).toHaveBeenLastCalledWith('/workspace', 3_000);
    // What the CLI does by itself is not a word from the person.
    expect(prompted.mock.calls).toEqual([['/workspace', 2_500]]);

    // Bracketed paste + Enter counts as a submitted prompt.
    vi.setSystemTime(9_500);
    const pasted = await active.manager.create({ ...cli, launchId: 'pasted' });
    active.manager.attach('alice', 'workspace', pasted.id, active.client);
    active.manager.control('alice', 'workspace', pasted.id, active.client, { type: 'input', data: '\x1b[200~review PR\x1b[201~\r' });
    expect(heardActive).toHaveBeenLastCalledWith('/workspace', 9_500);
    vi.setSystemTime(10_000); active.output('more'); active.manager.stop('alice', 'workspace', pasted.id);
    expect(heardActive).toHaveBeenLastCalledWith('/workspace', 10_000);

    // Launching with hasPrompt counts as work straight away.
    vi.setSystemTime(10_500);
    await active.manager.create({ ...cli, launchId: 'prompted', hasPrompt: true });
    expect(heardActive).toHaveBeenLastCalledWith('/workspace', 10_500);
    expect(active.manager.running('alice')[0]?.idleStart).toBeUndefined();
    vi.setSystemTime(11_000); active.output('more'); active.manager.dispose();
    expect(heardActive).toHaveBeenLastCalledWith('/workspace', 11_000);

    // Shells never record CLI work even with prompts.
    const shell = fixture(); const quiet = vi.fn(); shell.manager.onCliWork = quiet;
    const s = await shell.manager.create({ ...shell.input, root: '/workspace', hasPrompt: true });
    shell.manager.attach('alice', 'workspace', s.id, shell.client);
    shell.manager.control('alice', 'workspace', s.id, shell.client, { type: 'input', data: 'ls\r' });
    shell.exit(0); shell.manager.dispose();
    expect(quiet).not.toHaveBeenCalled();

    expect(applyTerminalInput('', '\x1b]0;title\x07\x1bOAhello\x08\x15')).toEqual({ pendingLine: '', submitted: false });
    expect(applyTerminalInput('plan', '\r')).toEqual({ pendingLine: '', submitted: true });
  });
  it('does not take a redraw, the echo of a draft or a goodbye for work', async () => {
    vi.useFakeTimers(); vi.setSystemTime(1_000);
    const f = fixture(); const heard = vi.fn(); f.manager.onCliWork = heard;
    const { id } = await f.manager.create({ ...f.input, root: '/workspace', target: 'claude', hasPrompt: true });
    const worked = () => f.manager.running('alice')[0]?.lastWorkAt;
    vi.setSystemTime(2_000); f.output('answer');
    expect(worked()).toBe(new Date(2_000).toISOString());

    // Looking at it again: the window takes the terminal, gives it another size, and the CLI draws itself again.
    vi.setSystemTime(60_000); f.manager.attach('alice', 'workspace', id, f.client);
    f.manager.control('alice', 'workspace', id, f.client, { type: 'resize', cols: 120, rows: 40 });
    vi.setSystemTime(60_300); f.output('redraw');
    vi.setSystemTime(70_000); f.manager.control('alice', 'workspace', id, f.client, { type: 'input', data: 'a draft' });
    vi.setSystemTime(70_050); f.output('a draft');
    expect(worked()).toBe(new Date(2_000).toISOString());

    // An answer that goes on after the keys is work, and so is one that follows a sent message at once.
    vi.setSystemTime(75_000); f.output('more of the answer');
    expect(worked()).toBe(new Date(75_000).toISOString());
    f.manager.control('alice', 'workspace', id, f.client, { type: 'input', data: '\r' });
    vi.setSystemTime(75_100); f.output('on it');
    expect(worked()).toBe(new Date(75_100).toISOString());

    vi.setSystemTime(90_000); f.manager.stop('alice', 'workspace', id); f.output('Goodbye'); f.exit(0);
    expect(heard).toHaveBeenLastCalledWith('/workspace', 75_100);
  });
  it('does not take the goodbye of a CLI that nobody looks at any more for work', async () => {
    vi.useFakeTimers(); vi.setSystemTime(1_000);
    const f = fixture(5_000); const heard = vi.fn(); f.manager.onCliWork = heard;
    await f.manager.create({ ...f.input, root: '/workspace', target: 'claude', hasPrompt: true });
    vi.advanceTimersByTime(5_000);
    expect(f.terminate).toHaveBeenCalled();
    f.output('Goodbye'); f.exit(0);
    expect(heard).toHaveBeenLastCalledWith('/workspace', 1_000);
  });
  it('preserves process and output through detach/reconnect, with one writer', async () => {
    const f = fixture(); const { id } = await f.manager.create(f.input);
    f.manager.attach('alice', 'workspace', id, f.client);
    const other = { send: vi.fn(), close: vi.fn() };
    f.output('hello'); f.manager.attach('alice', 'workspace', id, other);
    expect(f.client.close).toHaveBeenCalledOnce();
    expect(() => f.manager.control('alice', 'workspace', id, f.client, { type: 'input', data: 'stale' })).toThrow('no longer owns');
    f.manager.detach('alice', 'workspace', id, other); f.output(' while hidden');
    expect(f.terminate).not.toHaveBeenCalled();
    const returned = { send: vi.fn(), close: vi.fn() };
    f.manager.attach('alice', 'workspace', id, returned);
    expect(returned.send.mock.calls.flat().join('')).toContain(' while hidden');
    expect(() => f.manager.control('alice', 'workspace', id, other, { type: 'input', data: 'stale' })).toThrow('no longer owns');
    f.manager.control('alice', 'workspace', id, returned, { type: 'input', data: 'pwd\r' });
    expect(f.pty.write).toHaveBeenCalledWith('pwd\r');
    expect(f.factory).toHaveBeenCalledTimes(1); f.manager.dispose();
  });
  it('bounds replay and pauses a slow client until its output is acknowledged', async () => {
    const f = fixture(); const { id } = await f.manager.create(f.input);
    f.output('x'.repeat(600_000));
    f.manager.attach('alice', 'workspace', id, f.client);
    expect(f.messages[0].truncated).toBe(true);
    const chunks = f.messages.filter(m => m.type === 'output');
    const length = chunks.reduce((n, m) => n + m.data.length, 0);
    expect(length).toBeLessThanOrEqual(512 * 1024); expect(f.pty.pause).toHaveBeenCalledOnce();
    for (const chunk of chunks) f.manager.control('alice', 'workspace', id, f.client, { type: 'ack', count: chunk.data.length });
    expect(f.pty.resume).toHaveBeenCalledOnce();
    expect(() => f.manager.control('alice', 'workspace', id, f.client, { type: 'resize', cols: 999999, rows: -1 })).toThrow();
    expect(() => f.manager.control('alice', 'workspace', id, f.client, { type: 'input', data: 'x'.repeat(20_000) })).toThrow();
    f.manager.dispose();
  });
  it('lists one owner\'s running terminals in every workspace, with whether a window shows them and when they stop', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-04T10:00:00.000Z'));
    const outputs: ((data: string) => void)[] = [], exits: ((event: { exitCode: number }) => void)[] = [];
    const factory = vi.fn(async () => ({ pid: 1, write: vi.fn(), resize: vi.fn(), pause: vi.fn(), resume: vi.fn(), kill: vi.fn(),
      onData: vi.fn(fn => { outputs.push(fn); return { dispose() {} }; }), onExit: vi.fn(fn => { exits.push(fn); return { dispose() {} }; }) }) as unknown as PtyProcess);
    const manager = new TerminalManager(factory, vi.fn(), 5 * 60_000);
    const launch = { file: '/bin/sh', args: [], env: {}, label: 'Claude Code' };
    const shown = await manager.create({ owner: 'alice', workspace: 'alpha', cwd: '/alpha', target: 'claude', launchId: 'a', launch });
    const hidden = await manager.create({ owner: 'alice', workspace: 'beta', cwd: '/beta', target: 'claude', launchId: 'b', launch });
    await manager.create({ owner: 'bob', workspace: 'alpha', cwd: '/alpha', target: 'shell', launchId: 'c', launch });
    const client = { send: vi.fn(), close: vi.fn() };
    manager.attach('alice', 'alpha', shown.id, client);
    vi.setSystemTime(new Date('2026-10-04T10:00:05.000Z'));
    outputs[0]!('thinking...');

    const byWorkspace = (owner: string) => Object.fromEntries(manager.running(owner).map(terminal => [terminal.workspace, terminal]));
    expect(Object.keys(byWorkspace('alice')).sort()).toEqual(['alpha', 'beta']);
    expect(byWorkspace('alice').alpha).toMatchObject({ id: shown.id, target: 'claude', attached: true, lastOutputAt: '2026-10-04T10:00:05.000Z', stopsAt: undefined });
    // Never shown in a window: it stops when the grace period started at launch runs out.
    expect(byWorkspace('alice').beta).toMatchObject({ id: hidden.id, attached: false, lastOutputAt: undefined, stopsAt: '2026-10-04T10:05:00.000Z' });
    expect(Object.keys(byWorkspace('bob'))).toEqual(['alpha']);
    expect(manager.running('mallory')).toEqual([]);

    // Its chat closes: still running, and it says when it will stop.
    vi.setSystemTime(new Date('2026-10-04T10:01:00.000Z'));
    manager.detach('alice', 'alpha', shown.id, client);
    expect(byWorkspace('alice').alpha).toMatchObject({ attached: false, stopsAt: '2026-10-04T10:06:00.000Z' });
    // Shown again: no stop time.
    manager.attach('alice', 'alpha', shown.id, client);
    expect(byWorkspace('alice').alpha).toMatchObject({ attached: true, stopsAt: undefined });

    // An exited terminal is no longer running, though it is kept a while for its output.
    exits[1]!({ exitCode: 0 });
    expect(Object.keys(byWorkspace('alice'))).toEqual(['alpha']);
    expect(manager.list('alice', 'beta')).toHaveLength(1);
    manager.dispose();
  });
  it('expires abandoned sessions and terminates live processes on shutdown', async () => {
    vi.useFakeTimers(); const f = fixture(1000); const { id } = await f.manager.create(f.input);
    f.manager.attach('alice', 'workspace', id, f.client); await vi.advanceTimersByTimeAsync(1200);
    expect(f.terminate).not.toHaveBeenCalled();
    f.manager.detach('alice', 'workspace', id, f.client); await vi.advanceTimersByTimeAsync(1200);
    expect(f.terminate).toHaveBeenCalledOnce(); expect(f.manager.list('alice', 'workspace')).toEqual([]);
    await f.manager.create({ ...f.input, launchId: 'second' }); f.manager.dispose(); expect(f.terminate).toHaveBeenCalledTimes(2);
  });
  it('renews expiration timer for running sessions while owner is active', async () => {
    vi.useFakeTimers();
    let ownerActive = true;
    const f = fixture(1000);
    f.manager.setOwnerActiveChecker((owner) => owner === 'alice' && ownerActive);
    const { id } = await f.manager.create(f.input);
    f.manager.attach('alice', 'workspace', id, f.client);
    f.manager.detach('alice', 'workspace', id, f.client);
    // After 1 grace period (1000ms), owner is still active, so session should NOT terminate
    await vi.advanceTimersByTimeAsync(1200);
    expect(f.terminate).not.toHaveBeenCalled();
    expect(f.manager.list('alice', 'workspace')).toHaveLength(1);

    // After another grace period, still active
    await vi.advanceTimersByTimeAsync(1200);
    expect(f.terminate).not.toHaveBeenCalled();
    expect(f.manager.list('alice', 'workspace')).toHaveLength(1);

    // Now owner becomes inactive
    ownerActive = false;
    await vi.advanceTimersByTimeAsync(1200);
    expect(f.terminate).toHaveBeenCalledOnce();
    expect(f.manager.list('alice', 'workspace')).toEqual([]);
    f.manager.dispose();
  });
  it('does not renew expiration for exited sessions even if owner is active', async () => {
    vi.useFakeTimers();
    const f = fixture(1000);
    f.manager.setOwnerActiveChecker(() => true);
    const { id } = await f.manager.create(f.input);
    f.manager.attach('alice', 'workspace', id, f.client);
    f.exit(0);
    expect(f.manager.list('alice', 'workspace')[0]?.state).toBe('exited');
    // After grace period, exited session should expire and be deleted despite active owner
    await vi.advanceTimersByTimeAsync(1200);
    expect(f.manager.list('alice', 'workspace')).toEqual([]);
    f.manager.dispose();
  });
  it('reports whether an owner has any attached terminal sessions', async () => {
    const f = fixture();
    expect(f.manager.hasAttached('alice')).toBe(false);
    const { id } = await f.manager.create(f.input);
    expect(f.manager.hasAttached('alice')).toBe(false);
    f.manager.attach('alice', 'workspace', id, f.client);
    expect(f.manager.hasAttached('alice')).toBe(true);
    expect(f.manager.hasAttached('bob')).toBe(false);
    f.manager.detach('alice', 'workspace', id, f.client);
    expect(f.manager.hasAttached('alice')).toBe(false);
    f.manager.dispose();
  });
  it('does not renew expiration when manager is closing', async () => {
    vi.useFakeTimers();
    const f = fixture(1000);
    f.manager.setOwnerActiveChecker(() => true);
    const { id } = await f.manager.create(f.input);
    f.manager.attach('alice', 'workspace', id, f.client);
    f.manager.detach('alice', 'workspace', id, f.client);
    f.manager.dispose();
    await vi.advanceTimersByTimeAsync(1200);
    expect(f.manager.list('alice', 'workspace')).toEqual([]);
  });
  it('releases failed launches and rejects concurrent resumes by another owner', async () => {
    const f = fixture(); f.factory.mockRejectedValueOnce(new Error('native load failed'));
    await expect(f.manager.create(f.input)).rejects.toThrow('native load');
    await expect(f.manager.create(f.input)).resolves.toHaveProperty('id');
    const resume = { ...f.input, target: 'codex', sessionId: 'saved', launchId: 'resume' };
    const starting = f.manager.create(resume);
    await expect(f.manager.create({ ...resume, owner: 'bob', launchId: 'other' })).rejects.toThrow('already starting');
    const saved = await starting;
    expect((await f.manager.create({ ...resume, launchId: 'again' })).id).toBe(saved.id);
    f.manager.dispose();
  });
  it('binds a conversation to the one fresh terminal that created it, so resume reuses that process', async () => {
    vi.useFakeTimers({ now: new Date('2026-09-29T10:00:00Z') });
    const f = fixture(); const fresh = { ...f.input, target: 'claude', launchId: 'fresh' };
    const started = await f.manager.create(fresh);
    const claim = { owner: 'alice', workspace: 'workspace', target: 'claude', cwd: '/workspace', sessionId: 'conversation', createdAt: '2026-09-29T10:01:00Z', others: [] };
    // An idle terminal cannot have created a conversation that was recorded later.
    expect(f.manager.claimSession(claim)).toBeUndefined();
    f.manager.attach('alice', 'workspace', started.id, f.client);
    f.manager.control('alice', 'workspace', started.id, f.client, { type: 'input', data: 'hello\r' });
    expect(f.manager.claimSession({ ...claim, cwd: '/elsewhere' })).toBeUndefined();
    expect(f.manager.claimSession({ ...claim, target: 'codex' })).toBeUndefined();
    expect(f.manager.claimSession({ ...claim, createdAt: '2026-09-29T09:00:00Z' })).toBeUndefined();
    // Another browser's resume never rebinds this owner's terminal.
    expect(f.manager.claimSession({ ...claim, owner: 'bob' })).toBeUndefined();
    // Another conversation here since the terminal started makes ownership ambiguous.
    expect(f.manager.claimSession({ ...claim, others: [{ cwd: '/workspace', createdAt: '2026-09-29T10:02:00Z' }] })).toBeUndefined();
    const older = [{ cwd: '/workspace', createdAt: '2026-09-28T10:00:00Z' }, { cwd: '/elsewhere', createdAt: '2026-09-29T10:02:00Z' }];
    expect(f.manager.claimSession({ ...claim, others: older })).toMatchObject({ id: started.id, sessionId: 'conversation' });
    const resumed = await f.manager.create({ ...fresh, sessionId: 'conversation', launchId: 'resume' });
    expect(resumed.id).toBe(started.id); expect(f.factory).toHaveBeenCalledTimes(1);
    await expect(f.manager.create({ ...fresh, owner: 'bob', sessionId: 'conversation', launchId: 'foreign' })).rejects.toThrow('already has a running terminal');
    f.manager.dispose();
  });
  it('leaves an ambiguous or exited fresh terminal unbound', async () => {
    const f = fixture(); const fresh = { ...f.input, target: 'claude', launchId: 'a' };
    const typeInto = (m: typeof f, id: string) => { m.manager.attach('alice', 'workspace', id, m.client); m.manager.control('alice', 'workspace', id, m.client, { type: 'input', data: 'x' }); };
    typeInto(f, (await f.manager.create(fresh)).id);
    const second = { send: vi.fn(), close: vi.fn() }; const b = await f.manager.create({ ...fresh, launchId: 'b' });
    f.manager.attach('alice', 'workspace', b.id, second); f.manager.control('alice', 'workspace', b.id, second, { type: 'input', data: 'x' });
    const claim = { owner: 'alice', workspace: 'workspace', target: 'claude', cwd: '/workspace', sessionId: 'conversation', createdAt: new Date(Date.now() + 60_000).toISOString(), others: [] };
    expect(f.manager.claimSession(claim)).toBeUndefined();
    const single = fixture(); typeInto(single, (await single.manager.create(fresh)).id); single.exit(0);
    expect(single.manager.claimSession(claim)).toBeUndefined();
    f.manager.dispose(); single.manager.dispose();
  });
  it('counts a recently exited terminal as a possible owner of the conversation', async () => {
    const exits: ((event: { exitCode: number }) => void)[] = [];
    const makePty = () => ({ pid: 1, write: vi.fn(), resize: vi.fn(), pause: vi.fn(), resume: vi.fn(), kill: vi.fn(), onData: vi.fn(), onExit: vi.fn(fn => { exits.push(fn); }) }) as unknown as PtyProcess;
    const manager = new TerminalManager(vi.fn(async () => makePty()), vi.fn(), 60_000);
    const base = { owner: 'alice', workspace: 'workspace', cwd: '/workspace', target: 'claude', launch: { file: 'claude', args: [], env: {}, label: 'Claude' } };
    await manager.create({ ...base, launchId: 'first' });
    const second = await manager.create({ ...base, launchId: 'second' });
    exits[0]({ exitCode: 0 });
    const client = { send: vi.fn(), close: vi.fn() };
    manager.attach('alice', 'workspace', second.id, client); manager.control('alice', 'workspace', second.id, client, { type: 'input', data: 'x' });
    expect(manager.claimSession({ owner: 'alice', workspace: 'workspace', target: 'claude', cwd: '/workspace', sessionId: 'conversation', createdAt: new Date(Date.now() + 60_000).toISOString(), others: [] })).toBeUndefined();
    manager.dispose();
  });
  it('reuses a running conversation even at the terminal limit', async () => {
    const f = fixture(); const resume = { ...f.input, target: 'codex', sessionId: 'saved', launchId: 'resume' };
    const saved = await f.manager.create(resume);
    for (let i = 0; i < 7; i++) await f.manager.create({ ...f.input, launchId: `shell-${i}` });
    await expect(f.manager.create({ ...f.input, launchId: 'one-more' })).rejects.toThrow('limit');
    expect((await f.manager.create({ ...resume, launchId: 'again' })).id).toBe(saved.id);
    f.manager.dispose();
  });
  it('reports a missing terminal with a stable code', async () => {
    const f = fixture();
    expect(() => f.manager.attach('alice', 'workspace', 'gone', f.client)).toThrow(TerminalNotFoundError);
    let error: unknown; try { f.manager.stop('alice', 'workspace', 'gone'); } catch (caught) { error = caught; }
    expect(error).toMatchObject({ code: 'terminal_not_found' });
  });
  it('does not write to an exited process', async () => {
    const f = fixture(); const { id } = await f.manager.create(f.input); f.manager.attach('alice', 'workspace', id, f.client);
    f.exit(7); expect(f.messages.at(-1)).toMatchObject({ type: 'exit', exitCode: 7 });
    expect(() => f.manager.control('alice', 'workspace', id, f.client, { type: 'input', data: 'lost' })).toThrow('exited');
    f.manager.dispose(); expect(f.terminate).not.toHaveBeenCalled();
  });
  it('does not let stdout output delay a terminal exit event on the server EventBus', async () => {
    serverEventBus.dispose();
    vi.useFakeTimers();
    const f = fixture();
    await f.manager.create(f.input);
    vi.advanceTimersByTime(300);
    const events: string[] = [];
    const unsub = serverEventBus.subscribeAppEvents((ev) => {
      if (ev.type === 'terminals' && ev.workspace === 'workspace') events.push(ev.type);
    });
    try {
      f.output('chunk 1');
      f.output('chunk 2');
      // Stdout alone does not schedule a 2 s EventBus timer (running terminals poll every 4 s).
      vi.advanceTimersByTime(100);
      expect(events).toEqual([]);
      // An exit right after output still emits promptly at 150 ms instead of waiting 2 s.
      f.exit(0);
      vi.advanceTimersByTime(150);
      expect(events).toEqual(['terminals']);
    } finally {
      unsub();
      serverEventBus.dispose();
      f.manager.dispose();
    }
  });
});
