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
    conversations = new Conversations((name) => {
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
});
