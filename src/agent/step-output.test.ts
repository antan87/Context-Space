import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AcpCliAdapter } from './AcpCliAdapter.js';
import { Conversations } from './conversations.js';
import { MAX_STEP_OUTPUT, readableOutput, StepOutputs } from './step-output.js';

let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'step-output-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

describe('what a step wrote', () => {
  it('reads as a terminal would have left it', () => {
    expect(readableOutput({ text: '\u001b[32mok\u001b[39m\r\n10%\r50%\r100%\ndone\r\n\n', cut: false }).text).toBe('ok\n100%\ndone');
    expect(readableOutput({ text: 'lf a line\nwhole\n', cut: true })).toEqual({ text: 'whole', cut: true });
  });

  it('is added to, also after it was saved, and is replaced when all of it comes again', () => {
    const outputs = new StepOutputs(() => join(dir, 'output'));
    outputs.write('/w', 'a', 'one\n', false);
    outputs.saveAll();
    outputs.write('/w', 'a', 'two\n', false);
    expect(outputs.read('/w', 'a')).toEqual({ text: 'one\ntwo', cut: false });
    outputs.write('/w', 'a', 'all\n', true);
    outputs.saveAll();
    expect(new StepOutputs(() => join(dir, 'output')).read('/w', 'a')).toEqual({ text: 'all', cut: false });
  });

  it('keeps the end of a long one', () => {
    const outputs = new StepOutputs(() => undefined);
    outputs.write('/w', 'a', 'line\n'.repeat(MAX_STEP_OUTPUT), false);
    outputs.write('/w', 'a', 'the end\n', false);
    const { text, cut } = outputs.read('/w', 'a')!;
    expect(cut).toBe(true);
    expect(text.length).toBeLessThanOrEqual(MAX_STEP_OUTPUT);
    expect(text.endsWith('line\nthe end')).toBe(true);
  });

  it('is read only in its own workspace, by a plain id, and from an intact file', async () => {
    const outputs = new StepOutputs(() => dir);
    outputs.write('/w', 'a', 'mine', false);
    expect(outputs.read('/other', 'a')).toBeNull();
    await writeFile(join(dir, 'broken.json'), '{');
    expect(outputs.read('/w', 'broken')).toBeNull();
    expect(outputs.read('/w', '../broken')).toBeNull();
    outputs.forget('/w');
    outputs.saveAll();
    expect(existsSync(join(dir, 'a.json'))).toBe(false);
  });

  it('stays in memory while it cannot be saved', async () => {
    await writeFile(join(dir, 'file'), '');
    const outputs = new StepOutputs(() => join(dir, 'file', 'output'));
    outputs.write('/w', 'a', 'kept', false);
    outputs.saveAll();
    expect(outputs.read('/w', 'a')?.text).toBe('kept');
  });

  it('persists outputs asynchronously via flush and keeps newer mid-save writes', async () => {
    const folder = join(dir, 'output');
    const outputs = new StepOutputs(() => folder);
    outputs.write('/w', 'step-1', 'first\n', false);
    const flushing = outputs.flush('/w');
    outputs.write('/w', 'step-1', 'second\n', false);
    await flushing;
    await outputs.flush('/w');
    expect(new StepOutputs(() => folder).read('/w', 'step-1')).toEqual({ text: 'first\nsecond', cut: false });

    outputs.write('/w', 'step-2', 'gone\n', false);
    outputs.forget('/w');
    await outputs.flush('/w');
    expect(existsSync(join(folder, 'step-2.json'))).toBe(false);
  });

  it('saves via async timer without blocking and handles unwritable disks in flush', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const folder = join(dir, 'timer-output');
      const outputs = new StepOutputs(() => folder);
      outputs.write('/w', 'timed', 'hello\n', false);
      vi.advanceTimersByTime(1_000);
      await vi.waitFor(() => {
        expect(existsSync(join(folder, 'timed.json'))).toBe(true);
      });
      expect(new StepOutputs(() => folder).read('/w', 'timed')).toEqual({ text: 'hello', cut: false });
    } finally {
      vi.useRealTimers();
    }

    await writeFile(join(dir, 'blocked'), '');
    const failing = new StepOutputs(() => join(dir, 'blocked', 'output'));
    failing.write('/w', 'keep-me', 'still here', false);
    await failing.flush('/w');
    expect(failing.read('/w', 'keep-me')?.text).toBe('still here');
  });

  it('uses monotonic versions across eviction and prevents stale async writes from overwriting saveAll()', async () => {
    const folder = join(dir, 'mono-output');
    const outputs = new StepOutputs(() => folder);
    outputs.write('/w', 'entry-a', 'a1\n', false);
    outputs.write('/w', 'entry-b', 'b1\n', false);
    await outputs.flush('/w');
    // Re-add entry-a after eviction and flush again; must persist even though it is freshly inserted.
    outputs.write('/w', 'entry-a', 'a2\n', false);
    await outputs.flush('/w');
    expect(new StepOutputs(() => folder).read('/w', 'entry-a')).toEqual({ text: 'a1\na2', cut: false });

    // Trigger an async save, immediately append more text and call saveAll(), then flush and confirm newest wins.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      outputs.write('/w', 'race', 'first\n', true);
      vi.advanceTimersByTime(1_000);
      outputs.write('/w', 'race', 'second\n', false);
      outputs.saveAll();
      await outputs.flush('/w');
      expect(new StepOutputs(() => folder).read('/w', 'race')).toEqual({ text: 'first\nsecond', cut: false });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the output of a conversation\'s steps', () => {
  it('belongs to its step, also when a command of an earlier turn goes on writing, and goes with the workspace', async () => {
    const adapter = new AcpCliAdapter({ executable: '', args: [], label: 'Fake', contextSpaceMcp: false });
    let finishTurn = () => {};
    vi.spyOn(adapter, 'start').mockResolvedValue(undefined);
    vi.spyOn(adapter, 'stop').mockResolvedValue(undefined);
    vi.spyOn(adapter, 'send').mockImplementation(() => new Promise<void>((resolve) => { finishTurn = resolve; }));
    const conversations = new Conversations(() => adapter, undefined, () => dir);
    const cwd = join(dir, 'workspace');
    const ready = () => vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const step = (status: string) => adapter.emit('activity', { id: 'server', title: 'npm run dev', kind: 'execute', status, paths: [] });
    const steps = () => conversations.get(cwd)!.entries.flatMap((entry, index) =>
      entry.kind === 'activity' ? [{ output: entry.output, id: conversations.get(cwd)!.room!.entryMeta[index]!.entryId }] : []);
    try {
      const id = conversations.start(cwd, 'claude', null);
      await ready();
      conversations.send(cwd, id, 'Start the server');
      step('pending');
      adapter.emit('step_output', { id: 'server', text: 'starting\n', replaces: false });
      // Claude says that a command runs only by sending what it writes.
      expect(conversations.get(cwd)!.entries.at(-1)).toMatchObject({ kind: 'activity', status: 'in_progress', startedAt: expect.any(Number) });
      step('completed');
      expect(steps()).toEqual([{ output: 1, id: expect.any(String) }]);
      adapter.emit('idle');
      finishTurn();
      await ready();
      conversations.send(cwd, id, 'And now?');
      adapter.emit('step_output', { id: 'server', text: 'ready\n', replaces: false });
      adapter.emit('step_output', { id: 'nobody', text: 'lost\n', replaces: false });
      expect(steps()).toHaveLength(1);
      expect(steps()[0]!.output).toBe(2);
      const entryId = steps()[0]!.id;
      expect(conversations.stepOutput(cwd, entryId)?.text).toBe('starting\nready');
      expect(JSON.stringify(conversations.get(cwd))).not.toContain('starting');
      finishTurn();
      await ready();
      await conversations.endWorkspace(cwd, true);
      expect(conversations.stepOutput(cwd, entryId)).toBeNull();
    } finally {
      finishTurn();
      await conversations.dispose();
    }
  });
});
