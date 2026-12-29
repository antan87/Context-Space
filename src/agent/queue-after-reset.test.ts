import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AcpCliAdapter } from './AcpCliAdapter.js';
import { Conversations } from './conversations.js';
import type { ConversationLimits, ConversationSnapshot } from './conversation-types.js';
import { CONTINUE_MESSAGE, RESUME_GRACE_MS } from './limit-resume.js';

const HOUR = 3_600_000;
const start = Date.UTC(2026, 11, 21, 22, 0);
const reset = start + 2 * HOUR;
const reached = (resetsAt: number | null = reset, label = 'Five-hour limit'): ConversationLimits => ({
  status: 'reached', resetsAt, windows: [{ label, usedPercent: 100, resetsAt, status: 'reached' }],
});

describe('a message that waits for a limit to reset', () => {
  const cwd = '/work';
  let records: string;
  let conversations: Conversations;
  let id: string;
  let sent: [string, string][];
  let agents: Record<string, { adapter: AcpCliAdapter; finish: (failed?: boolean) => void; onQuota?: () => void }>;

  const createConversations = () => new Conversations((name) => {
    const label = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' }[name as string]!;
    const adapter = new AcpCliAdapter({ executable: '', args: [], label, contextSpaceMcp: false });
    const mine = agents[label] = { adapter, finish: () => {} } as (typeof agents)[string];
    vi.spyOn(adapter, 'start').mockImplementation(async () => { adapter.emit('session', `session-${label}`); });
    vi.spyOn(adapter, 'send').mockImplementation((text) => {
      sent.push([label, text]);
      return new Promise<void>((resolve) => {
        mine.finish = (failed) => { adapter.emit(failed ? 'turn_failed' : 'reply_complete'); resolve(); };
      });
    });
    vi.spyOn(adapter, 'cancelTurn').mockImplementation(async () => { mine.finish(); });
    vi.spyOn(adapter, 'stop').mockResolvedValue(undefined);
    vi.spyOn(adapter, 'refreshQuota').mockImplementation(async () => mine.onQuota?.());
    return adapter;
  }, 1_000, () => records);

  const view = () => conversations.get(cwd) as ConversationSnapshot;
  const idOf = (alias: string) => view().room!.participants.find((each) => each.alias === alias)!.id;
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const later = (text: string, to: string[], queuedId = 'q1') =>
    conversations.enqueue(cwd, id, queuedId, text, { targetParticipantIds: to.map(idOf), turnMode: 'parallel' }, true);

  beforeEach(async () => {
    records = await mkdtemp(join(tmpdir(), 'queue-reset-'));
    vi.useFakeTimers({ now: start });
    sent = [];
    agents = {};
    conversations = createConversations();
    id = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(view().status).toBe('ready'));
    conversations.joinParticipant(cwd, id, { agent: 'codex', contextScope: 'short' });
    await vi.waitFor(() => expect(view().room!.participants.map(({ status }) => status)).toEqual(['ready', 'ready']));
    agents.Codex!.adapter.emit('limits', reached());
  });

  afterEach(async () => {
    await conversations.dispose();
    vi.useRealTimers();
    await rm(records, { recursive: true, force: true });
  });

  it('goes shortly after the reset, once', async () => {
    later('review this', ['Codex']);
    later('review this', ['Codex']);
    expect(view().queue).toMatchObject([{ id: 'q1', text: 'review this', waitsUntil: reset }]);
    await pass(2 * HOUR);
    expect(sent).toEqual([]);
    await pass(RESUME_GRACE_MS);
    expect(sent).toEqual([['Codex', 'review this']]);
    expect(view().queue).toEqual([]);
    agents.Codex!.finish();
    await pass(HOUR);
    later('review this', ['Codex']);
    expect(sent).toHaveLength(1);
  });

  it('gives the others their part at once, and lets later messages past', async () => {
    later('all of you', ['Claude', 'Codex']);
    expect(sent).toEqual([['Claude', 'all of you']]);
    expect(view().queue).toMatchObject([{ targetParticipantIds: [idOf('Codex')], waitsUntil: reset }]);
    conversations.enqueue(cwd, id, 'q2', 'and then', { targetParticipantIds: [idOf('Claude')] });
    agents.Claude!.finish();
    await pass(10);
    expect(sent).toEqual([['Claude', 'all of you'], ['Claude', 'and then']]);
    expect(view().queue).toHaveLength(1);
  });

  it('keeps waiting for its reset when another agent is stopped or fails', async () => {
    later('for later', ['Codex']);
    conversations.send(cwd, id, 'work', { targetParticipantIds: [idOf('Claude')] });
    await conversations.stopTurn(cwd, id, view().room!.participants[0]!.turnId!, idOf('Claude'));
    expect(view().queuePaused).toBe(false);
    conversations.send(cwd, id, 'again', { targetParticipantIds: [idOf('Claude')] });
    agents.Claude!.finish(true);
    await pass(10);
    expect(view().queuePaused).toBe(false);
    expect(conversations.busyAgents()).toEqual([]);
    await pass(2 * HOUR + RESUME_GRACE_MS);
    expect(sent.at(-1)).toEqual(['Codex', 'for later']);
  });

  it('waits on when the agent says at the reset that it is still at a limit', async () => {
    agents.Codex!.onQuota = () => agents.Codex!.adapter.emit('limits', reached(reset + 3 * HOUR, 'Weekly limit'));
    later('for later', ['Codex']);
    await pass(2 * HOUR + RESUME_GRACE_MS);
    expect(sent).toEqual([]);
    expect(view().queue).toMatchObject([{ waitsUntil: reset + 3 * HOUR }]);
    agents.Codex!.onQuota = undefined;
    await pass(3 * HOUR);
    expect(sent).toEqual([['Codex', 'for later']]);
  });

  it('goes early when the limit is lifted, and at once with Send now', async () => {
    later('first', ['Codex']);
    await conversations.sendQueuedNow(cwd, id, 'q1');
    expect(sent).toEqual([['Codex', 'first']]);
    agents.Codex!.finish();
    await pass(10);
    later('second', ['Codex'], 'q2');
    agents.Codex!.adapter.emit('limits', { status: 'ok', resetsAt: null, windows: [] });
    await pass(31_000);
    expect(sent.at(-1)).toEqual(['Codex', 'second']);
  });

  it('is sent instead of "continue" when both were planned', async () => {
    conversations.planLimitResume(cwd, id, idOf('Codex'), 'continue');
    later('do this instead', ['Codex']);
    expect(view().queuePaused).toBe(false);
    await pass(2 * HOUR + RESUME_GRACE_MS + 30_000);
    expect(sent).toEqual([['Codex', 'do this instead']]);
    expect(sent.flat()).not.toContain(CONTINUE_MESSAGE);
  });

  it('does not wait without a known reset, or for a limit of one model', () => {
    agents.Codex!.adapter.emit('limits', reached(null));
    later('now', ['Codex']);
    expect(sent).toEqual([['Codex', 'now']]);
    agents.Claude!.adapter.emit('limits', reached(reset, 'Weekly Opus limit'));
    later('now too', ['Claude'], 'q2');
    expect(view().queue).toMatchObject([{ id: 'q2' }]);
    expect(view().queue![0]!.waitsUntil).toBeUndefined();
  });

  it('goes to another agent at once when it is edited to name that one, or when that one takes over', async () => {
    later('review this', ['Codex']);
    conversations.editQueued(cwd, id, 'q1', '@Claude review this');
    expect(sent).toEqual([['Claude', '@Claude review this']]);
    agents.Claude!.finish();
    await pass(10);
    later('and this', ['Codex'], 'q2');
    await conversations.handOverAfterLimit(cwd, id, idOf('Codex'), idOf('Claude'));
    agents.Claude!.finish();
    await pass(10);
    expect(sent.at(-1)).toEqual(['Claude', 'and this']);
  });

  it('is saved with the time it waits for', async () => {
    later('for later', ['Codex']);
    vi.useRealTimers();
    await vi.waitFor(async () => {
      const files = (await readdir(records, { recursive: true })).filter((name) => name.endsWith('.json'));
      const all = await Promise.all(files.map((name) => readFile(join(records, name), 'utf8')));
      expect(all.some((text) => text.includes(`"waitsUntil":${reset}`))).toBe(true);
    });
  });

  it('releases staggered resets independently without spinning inside the grace window', async () => {
    conversations.joinParticipant(cwd, id, { agent: 'antigravity', contextScope: 'short' });
    await vi.waitFor(() => expect(view().room!.participants.map(({ status }) => status)).toEqual(['ready', 'ready', 'ready']));
    agents.Antigravity!.adapter.emit('limits', reached(reset + 30_000));
    const codexRefresh = vi.mocked(agents.Codex!.adapter.refreshQuota!).mockClear();
    const agyRefresh = vi.mocked(agents.Antigravity!.adapter.refreshQuota!).mockClear();

    later('codex first', ['Codex'], 'q1');
    later('agy second', ['Antigravity'], 'q2');

    await pass(2 * HOUR + RESUME_GRACE_MS);
    expect(sent).toEqual([['Codex', 'codex first']]);
    expect(view().queue).toMatchObject([{ id: 'q2', text: 'agy second', waitsUntil: reset + 30_000 }]);
    expect(codexRefresh).toHaveBeenCalledTimes(1);
    expect(agyRefresh).toHaveBeenCalledTimes(0);

    agents.Codex!.finish();
    await pass(30_000);
    expect(sent).toEqual([['Codex', 'codex first'], ['Antigravity', 'agy second']]);
    expect(view().queue).toEqual([]);
    expect(agyRefresh).toHaveBeenCalledTimes(1);
  });

  it('keeps split messages in FIFO order when the queue is paused, held, or already has a normal item', async () => {
    conversations.send(cwd, id, 'work', { targetParticipantIds: [idOf('Claude')] });
    conversations.enqueue(cwd, id, 'q0', 'earlier', { targetParticipantIds: [idOf('Claude')] });
    await conversations.stopTurn(cwd, id, view().room!.participants[0]!.turnId!, idOf('Claude'));
    expect(view().queuePaused).toBe(true);

    later('split', ['Claude', 'Codex'], 'q1');
    expect(sent).toEqual([['Claude', 'work']]);
    expect(view().queue!.map(({ text, waitsUntil }) => [text, waitsUntil])).toEqual([
      ['earlier', undefined],
      ['split', undefined],
      ['split', reset],
    ]);

    conversations.resumeQueue(cwd, id);
    expect(sent).toEqual([['Claude', 'work'], ['Claude', 'earlier']]);
    agents.Claude!.finish();
    await pass(10);
    expect(sent).toEqual([['Claude', 'work'], ['Claude', 'earlier'], ['Claude', 'split']]);
    expect(view().queue).toMatchObject([{ text: 'split', waitsUntil: reset }]);
  });

  it('queues the free part of a split message while the queue is held', () => {
    later('for later', ['Codex'], 'q0');
    conversations.holdQueue(cwd, id, 'q0');
    later('split while held', ['Claude', 'Codex'], 'q1');
    expect(sent).toEqual([]);
    expect(view().queue!.map(({ text, waitsUntil }) => [text, waitsUntil])).toEqual([
      ['for later', reset],
      ['split while held', undefined],
      ['split while held', reset],
    ]);
  });

  it('allows a split message at 9 waiting items when the free part goes right away', () => {
    for (let i = 1; i <= 9; i += 1) later(`wait ${i}`, ['Codex'], `w${i}`);
    later('split ready', ['Claude', 'Codex'], 'w10');
    expect(sent).toEqual([['Claude', 'split ready']]);
    expect(view().queue).toHaveLength(10);
  });

  it('pauses instead of auto-sending when a waiting message missed its reset', async () => {
    later('stale', ['Codex']);
    await pass(HOUR);
    vi.setSystemTime(reset + 5 * HOUR);
    await pass(30_000);
    expect(sent).toEqual([]);
    expect(view().queuePaused).toBe(true);
    expect(view().queue).toMatchObject([{ id: 'q1', text: 'stale' }]);
    expect(view().queue![0]!.waitsUntil).toBeUndefined();
    expect(view().entries.some((entry) => entry.kind === 'notice' && entry.text.includes('missed its reset'))).toBe(true);

    conversations.resumeQueue(cwd, id);
    expect(sent).toEqual([['Codex', 'stale']]);
  });

  it('keeps waiting without pausing when a missed reset reports a new future limit on wake', async () => {
    agents.Codex!.onQuota = () => agents.Codex!.adapter.emit('limits', reached(reset + 8 * HOUR, 'Weekly limit'));
    later('deferred', ['Codex']);
    vi.setSystemTime(reset + 5 * HOUR);
    await pass(30_000);
    expect(sent).toEqual([]);
    expect(view().queuePaused).toBe(false);
    expect(view().queue).toMatchObject([{ id: 'q1', text: 'deferred', waitsUntil: reset + 8 * HOUR }]);
  });

  it('sends a persisted waiting message at reset after reopening and resuming the same session before reset', async () => {
    later('after reopen', ['Codex']);
    await conversations.flush(cwd);
    await conversations.dispose();

    conversations = createConversations();
    const codexId = idOf('Codex');
    conversations.joinParticipant(cwd, id, {
      agent: 'codex',
      reconnectParticipantId: codexId,
      resume: { sessionId: 'session-Codex', cwd },
    });
    await vi.waitFor(() => expect(view().room!.participants.find((each) => each.id === codexId)?.status).toBe('ready'));
    expect(view().queuePaused).toBe(false);

    await pass(2 * HOUR + RESUME_GRACE_MS);
    expect(sent).toEqual([['Codex', 'after reopen']]);
  });

  it('pauses a persisted waiting message with a notice when reopened after missing its reset', async () => {
    later('missed after reopen', ['Codex']);
    await conversations.flush(cwd);
    await conversations.dispose();

    vi.setSystemTime(reset + 5 * HOUR);
    conversations = createConversations();
    const codexId = idOf('Codex');
    conversations.joinParticipant(cwd, id, {
      agent: 'codex',
      reconnectParticipantId: codexId,
      resume: { sessionId: 'session-Codex', cwd },
    });
    await vi.waitFor(() => expect(view().room!.participants.find((each) => each.id === codexId)?.status).toBe('ready'));
    await pass(30_000);
    expect(sent).toEqual([]);
    expect(view().queuePaused).toBe(true);
    expect(view().entries.some((entry) => entry.kind === 'notice' && entry.text.includes('missed its reset'))).toBe(true);
  });

  it('does not pause a waiting message for Codex when Claude reconnects without resuming', async () => {
    later('for codex only', ['Codex']);
    await conversations.flush(cwd);
    await conversations.dispose();

    conversations = createConversations();
    const claudeId = idOf('Claude');
    conversations.joinParticipant(cwd, id, {
      agent: 'claude',
      reconnectParticipantId: claudeId,
    });
    await vi.waitFor(() => expect(view().room!.participants.find((each) => each.id === claudeId)?.status).toBe('ready'));
    expect(view().queuePaused).toBe(false);
    expect(view().queue).toMatchObject([{ id: 'q1', text: 'for codex only', waitsUntil: reset }]);
  });

  it('stops waiting reset timers when the workspace ends without forgetting', async () => {
    later('for later', ['Codex']);
    const codexRefresh = vi.mocked(agents.Codex!.adapter.refreshQuota!).mockClear();
    await conversations.endWorkspace(cwd, false);
    const noticesBefore = view().entries.filter((entry) => entry.kind === 'notice').length;

    await pass(2 * HOUR + RESUME_GRACE_MS + 30_000);
    expect(sent).toEqual([]);
    expect(codexRefresh).not.toHaveBeenCalled();
    expect(view().entries.filter((entry) => entry.kind === 'notice')).toHaveLength(noticesBefore);
  });
});
