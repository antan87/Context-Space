import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AcpCliAdapter } from './AcpCliAdapter.js';
import { Conversations } from './conversations.js';
import type { ConversationLimits, ConversationSnapshot } from './conversation-types.js';
import { CONTINUE_MESSAGE, RESUME_GRACE_MS, RESUME_MISSED_MS, resumeStep } from './limit-resume.js';

const HOUR = 3_600_000;
const start = Date.UTC(2026, 11, 21, 22, 0);
const reset = start + 2 * HOUR;
const reached = (resetsAt: number | null = reset): ConversationLimits => ({
  status: 'reached', resetsAt, windows: [{ label: 'Five-hour limit', usedPercent: 100, resetsAt, status: 'reached' }],
});

describe('resumeStep', () => {
  it('waits in short steps, goes a little after the reset, and is missed when much later', () => {
    expect(resumeStep(reset, start)).toEqual({ do: 'wait', ms: 30_000 });
    expect(resumeStep(reset, reset + RESUME_GRACE_MS - 5)).toEqual({ do: 'wait', ms: 5 });
    expect(resumeStep(reset, reset + RESUME_GRACE_MS)).toEqual({ do: 'go' });
    expect(resumeStep(reset, reset + RESUME_MISSED_MS + 1)).toEqual({ do: 'missed' });
  });
});

describe('continuing when a limit resets', () => {
  const cwd = '/work';
  let records: string;
  let adapter: AcpCliAdapter;
  let sent: string[];
  let finish: (() => void)[];
  let conversations: Conversations;
  let id: string;
  let onQuota: (() => void) | undefined;
  let always: boolean;

  const view = () => conversations.get(cwd) as ConversationSnapshot;
  const agentId = () => view().room!.participants[0]!.id;
  const notices = () => view().entries.flatMap((entry) => (entry.kind === 'notice' ? [entry.text] : []));
  const plan = (then: 'continue' | 'notify' = 'continue') => conversations.planLimitResume(cwd, id, agentId(), then);
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  beforeEach(async () => {
    records = await mkdtemp(join(tmpdir(), 'limit-resume-'));
    vi.useFakeTimers({ now: start });
    sent = [];
    finish = [];
    onQuota = undefined;
    always = false;
    conversations = new Conversations(() => {
      adapter = new AcpCliAdapter({ executable: '', args: [], label: 'Claude', contextSpaceMcp: false });
      vi.spyOn(adapter, 'start').mockImplementation(async () => { adapter.emit('session', 'session-1'); });
      vi.spyOn(adapter, 'send').mockImplementation((text) => {
        sent.push(text);
        return new Promise<void>((resolve) => finish.push(() => { adapter.emit('reply_complete'); resolve(); }));
      });
      vi.spyOn(adapter, 'stop').mockResolvedValue(undefined);
      vi.spyOn(adapter, 'refreshQuota').mockImplementation(async () => onQuota?.());
      return adapter;
    }, 1_000, () => records, undefined, async () => always);
    id = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(view().status).toBe('ready'));
    adapter.emit('limits', reached());
  });

  afterEach(async () => {
    await conversations.dispose();
    vi.useRealTimers();
    await rm(records, { recursive: true, force: true });
  });

  it('continues once, shortly after the reset, and says so', async () => {
    plan();
    expect(view().limitResume).toMatchObject({ action: 'continue', state: 'waiting', limit: 'Five-hour limit', resetsAt: reset });
    await pass(2 * HOUR);
    expect(sent).toEqual([]);
    await pass(RESUME_GRACE_MS);
    expect(sent).toEqual([CONTINUE_MESSAGE]);
    expect(view().limitResume).toBeUndefined();
    expect(notices().at(-1)).toMatch(/^Continued at .+, after the five-hour limit reset\.$/);
    // The limit is reached again: nothing more happens by itself.
    adapter.emit('limits', reached(Date.now() + 5 * HOUR));
    finish.shift()!();
    await pass(12 * HOUR);
    expect(sent).toHaveLength(1);
  });

  it('sends what was queued, in order, instead of the continue message', async () => {
    conversations.send(cwd, id, 'work');
    conversations.enqueue(cwd, id, 'q1', 'first');
    conversations.enqueue(cwd, id, 'q2', 'second');
    adapter.emit('turn_failed');
    finish.shift()!();
    await vi.waitFor(() => expect(view().status).toBe('ready'));
    expect(view().queuePaused).toBe(true);
    plan();
    await pass(2 * HOUR + RESUME_GRACE_MS);
    expect(sent).toEqual(['work', 'first']);
    finish.shift()!();
    await pass(10);
    expect(sent).toEqual(['work', 'first', 'second']);
  });

  it('only tells when that was chosen, and continues on the click after it', async () => {
    plan('notify');
    await pass(3 * HOUR);
    expect(sent).toEqual([]);
    expect(view().limitResume?.state).toBe('reset');
    await conversations.continueAfterLimit(cwd, id);
    expect(sent).toEqual([CONTINUE_MESSAGE]);
  });

  it('asks instead of starting late when the computer slept through the reset', async () => {
    plan();
    await pass(HOUR);
    vi.setSystemTime(reset + 5 * HOUR);
    await pass(30_000);
    expect(sent).toEqual([]);
    expect(view().limitResume?.state).toBe('missed');
    await conversations.continueAfterLimit(cwd, id);
    expect(sent).toEqual([CONTINUE_MESSAGE]);
  });

  it('is cancelled by the person: by the cross, or by writing', async () => {
    plan();
    conversations.cancelLimitResume(cwd, id);
    expect(view().limitResume).toBeUndefined();
    plan();
    conversations.send(cwd, id, 'my own message');
    expect(view().limitResume).toBeUndefined();
    finish.shift()!();
    await pass(4 * HOUR);
    expect(sent).toEqual(['my own message']);
  });

  it('does not continue while the agent still reports the limit as reached', async () => {
    plan();
    onQuota = () => adapter.emit('limits', reached(reset + 48 * HOUR));
    await pass(3 * HOUR);
    expect(sent).toEqual([]);
    expect(view().limitResume).toBeUndefined();
    expect(notices().at(-1)).toBe("Did not continue: Claude's five-hour limit is still reached.");
  });

  it('waits for no reset it does not know, and not without a reached limit', () => {
    adapter.emit('limits', reached(null));
    expect(() => plan()).toThrow('did not say when');
    adapter.emit('limits', { status: 'ok', resetsAt: null, windows: [] });
    expect(() => plan()).toThrow('not reached any more');
  });

  it('gives up with a notice when the agent disconnects, or the app closes', async () => {
    plan();
    adapter.emit('connection_error');
    expect(view().limitResume).toBeUndefined();
    expect(notices().at(-1)).toBe('Will not continue at the reset: Claude disconnected.');
    await pass(3 * HOUR);
    expect(sent).toEqual([]);
  });

  /** A turn the limit refuses, as the real agents end it. */
  const stopAtLimit = async (text: string, resetsAt = reset) => {
    conversations.send(cwd, id, text);
    adapter.emit('limits', reached(resetsAt));
    adapter.emit('turn_failed');
    finish.pop()!();
    await pass(10);
  };

  it('asks each time unless "Always continue" is on', async () => {
    await stopAtLimit('work');
    expect(view().limitResume).toBeUndefined();
    always = true;
    await stopAtLimit('work again');
    expect(view().limitResume).toMatchObject({ action: 'continue', state: 'waiting', resetsAt: reset });
    await pass(2 * HOUR + RESUME_GRACE_MS);
    expect(sent).toEqual(['work', 'work again', CONTINUE_MESSAGE]);
  });

  it('always continues at each new reset, but not again for a reset that was wrong', async () => {
    always = true;
    await stopAtLimit('work');
    await pass(2 * HOUR + RESUME_GRACE_MS);
    expect(sent).toHaveLength(2);
    adapter.emit('limits', reached(Date.now() + 60_000));
    adapter.emit('turn_failed');
    finish.pop()!();
    await pass(10);
    expect(view().limitResume).toBeUndefined();
    await stopAtLimit('work', Date.now() + 5 * HOUR);
    expect(view().limitResume?.state).toBe('waiting');
  });

  it('always continue leaves other failures, finished turns and a cancelled plan alone', async () => {
    always = true;
    conversations.send(cwd, id, 'done at the limit');
    finish.pop()!();
    await pass(10);
    expect(view().limitResume).toBeUndefined();
    await stopAtLimit('work');
    conversations.cancelLimitResume(cwd, id);
    await pass(4 * HOUR);
    expect(view().limitResume).toBeUndefined();
    adapter.emit('limits', { status: 'ok', resetsAt: null, windows: [] });
    conversations.send(cwd, id, 'crash');
    adapter.emit('turn_failed');
    finish.pop()!();
    await pass(10);
    expect(view().limitResume).toBeUndefined();
    expect(sent).toEqual(['done at the limit', 'work', 'crash']);
  });

  it('starts nothing, and plans nothing, in a workspace that began to close while the limit was read', async () => {
    let close = () => {};
    let closing: Promise<void> | undefined;
    onQuota = () => {
      closing ??= conversations.whileClosingWorkspace(cwd, () => new Promise<void>((resolve) => { close = resolve; }));
    };
    plan();
    await pass(2 * HOUR + RESUME_GRACE_MS);
    expect(closing).toBeDefined();
    expect(sent).toEqual([]);
    expect(notices().at(-1)).toMatch(/^Could not continue: /);
    close();
    await closing;

    closing = undefined;
    always = true;
    conversations.send(cwd, id, 'work');
    adapter.emit('limits', reached(Date.now() + HOUR));
    adapter.emit('turn_failed');
    finish.shift()!();
    await vi.waitFor(() => expect(closing).toBeDefined());
    await pass(10);
    expect(view().limitResume).toBeUndefined();
    close();
    await closing;
  });

  it('leaves the reason in the saved chat when the app closes', async () => {
    plan();
    await conversations.dispose();
    const later = new Conversations(() => adapter, 1_000, () => records);
    const saved = later.get(cwd) as ConversationSnapshot;
    expect(saved.limitResume).toBeUndefined();
    expect(saved.entries.at(-1)).toEqual({ kind: 'notice', text: 'Will not continue at the reset: the app was closed.' });
  });
});
