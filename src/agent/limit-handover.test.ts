import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AcpCliAdapter } from './AcpCliAdapter.js';
import { Conversations } from './conversations.js';
import type { ConversationLimits, ConversationSnapshot } from './conversation-types.js';
import { handoverMessage } from './limit-handover.js';
import { saveConversationFile } from './conversation-files.js';
import { CONTINUE_MESSAGE } from './limit-resume.js';

const HOUR = 3_600_000;
const start = Date.UTC(2026, 11, 27, 10, 0);
const reached = (resetsAt: number | null = start + 2 * HOUR): ConversationLimits => ({
  status: 'reached', resetsAt, windows: [{ label: 'Five-hour limit', usedPercent: 100, resetsAt, status: 'reached' }],
});
const free: ConversationLimits = { status: 'ok', resetsAt: null, windows: [] };

describe('handoverMessage', () => {
  it('names the agent, the request and the files, and cuts a long request', () => {
    const text = handoverMessage({ from: 'Claude', limit: 'Five-hour limit', request: 'Add the discount\nand test it', files: ['api/price.js'] });
    expect(text).toContain('Claude reached its five-hour limit and stopped.');
    expect(text).toContain('> Add the discount\n> and test it');
    expect(text).toContain('- api/price.js');
    expect(handoverMessage({ from: 'Claude', limit: null, request: 'x'.repeat(9_000), files: [] }).length).toBeLessThan(5_000);
  });

  it('leaves out what it does not know', () => {
    const text = handoverMessage({ from: 'Antigravity', limit: null, request: null, files: [] });
    expect(text).toContain('reached its usage limit');
    expect(text).not.toContain('last request');
    expect(text).not.toContain('changed these files');
  });
});

describe('handing over when a limit stops an agent', () => {
  const cwd = '/work';
  let records: string;
  let always: boolean;
  let conversations: Conversations;
  let id: string;
  let claude: string;
  let codex: string;
  /** By agent: its adapter, what it was sent, and how to end its running turns. */
  let agents: Record<string, { adapter: AcpCliAdapter; sent: string[]; notes: string[]; finish: (() => void)[] }>;

  const view = () => conversations.get(cwd) as ConversationSnapshot;
  const status = (participantId: string) => view().room!.participants.find((each) => each.id === participantId)?.status;
  const notices = () => view().entries.flatMap((entry) => (entry.kind === 'notice' ? [entry.text] : []));
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const chooseBackup = (participantId: string | null) => conversations.setRoomSettings(cwd, id, { backupParticipantId: participantId });
  const end = async (agent: string) => { agents[agent]!.finish.shift()!(); await pass(10); };
  /** A turn the limit refuses, as the real agents end it. */
  const stopAtLimit = async (text: string, agent = 'claude', limits = reached()) => {
    conversations.send(cwd, id, text, { targetParticipantIds: [agent === 'claude' ? claude : codex] });
    await pass(1);
    agents[agent]!.adapter.emit('limits', limits);
    agents[agent]!.adapter.emit('turn_failed');
    await end(agent);
  };
  const open = () => new Conversations((agent) => {
    const adapter = new AcpCliAdapter({ executable: '', args: [], label: agent, contextSpaceMcp: false });
    const own = { adapter, sent: [] as string[], notes: [] as string[], finish: [] as (() => void)[] };
    agents[agent] = own;
    vi.spyOn(adapter, 'start').mockImplementation(async () => { adapter.emit('session', `session-${agent}`); });
    vi.spyOn(adapter, 'send').mockImplementation((text, notes) => {
      own.sent.push(text);
      own.notes.push((notes ?? []).join('\n'));
      return new Promise<void>((resolve) => own.finish.push(() => { adapter.emit('reply_complete'); resolve(); }));
    });
    vi.spyOn(adapter, 'stop').mockResolvedValue(undefined);
    vi.spyOn(adapter, 'refreshQuota').mockResolvedValue(undefined);
    return adapter;
  }, 1_000, () => records, undefined, async () => always);

  beforeEach(async () => {
    records = await mkdtemp(join(tmpdir(), 'limit-handover-'));
    vi.useFakeTimers({ now: start });
    always = false;
    agents = {};
    conversations = open();
    id = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(view().status).toBe('ready'));
    claude = view().room!.participants[0]!.id;
    codex = conversations.joinParticipant(cwd, id, { agent: 'codex', contextScope: 'short' });
    await vi.waitFor(() => expect(status(codex)).toBe('ready'));
  });

  afterEach(async () => {
    await conversations.dispose();
    vi.useRealTimers();
    await rm(records, { recursive: true, force: true });
  });

  it('does nothing by itself until the person chose a backup', async () => {
    await stopAtLimit('Add the discount');
    await pass(HOUR);
    expect(agents.codex!.sent).toEqual([]);
    expect(notices()).toEqual([]);
  });

  it('gives the backup the request, says so in the chat, and makes it the one the person writes to', async () => {
    chooseBackup(codex);
    await stopAtLimit('Add the discount');
    expect(agents.codex!.sent).toHaveLength(1);
    expect(agents.codex!.sent[0]).toContain('> Add the discount');
    expect(notices()).toEqual(['Claude reached its five-hour limit. Codex takes over.']);
    expect(conversations.agentMessages(cwd).items).toMatchObject([{
      kind: 'handover', from: 'Claude', fromHarness: 'claude', to: 'Codex', toHarness: 'codex', limitLabel: 'five-hour limit', at: expect.any(Number),
    }]);
    expect(view().room!.entryMeta.find((meta) => meta.handover)?.handover).toMatchObject({ limit: 'five-hour limit' });
    expect(view().room!.focusedParticipantId).toBe(codex);
    expect(status(codex)).toBe('working');
    await end('codex');
    await pass(5 * HOUR);
    expect(agents.codex!.sent).toHaveLength(1);
    expect(agents.claude!.sent).toEqual(['Add the discount']);
  });

  it('works for an agent that does not say when its limit resets', async () => {
    chooseBackup(codex);
    await stopAtLimit('work', 'claude', { status: 'reached', resetsAt: null, windows: [] });
    expect(agents.codex!.sent).toHaveLength(1);
    expect(notices()).toEqual(['Claude reached its usage limit. Codex takes over.']);
  });

  it('takes over instead of continuing at the reset, so the two never do the same work', async () => {
    always = true;
    chooseBackup(codex);
    await stopAtLimit('work');
    expect(view().limitResume).toBeUndefined();
    await end('codex');
    await pass(4 * HOUR);
    expect(agents.claude!.sent).toEqual(['work']);
  });

  it('never hands work back when the backup reaches its own limit', async () => {
    chooseBackup(codex);
    await stopAtLimit('work');
    agents.codex!.adapter.emit('limits', reached());
    agents.codex!.adapter.emit('turn_failed');
    await end('codex');
    await pass(HOUR);
    expect(agents.claude!.sent).toEqual(['work']);
    expect(agents.codex!.sent).toHaveLength(1);
  });

  it('says why when the backup is at its limit too, and then waits for the reset if that is always on', async () => {
    always = true;
    chooseBackup(codex);
    agents.codex!.adapter.emit('limits', reached());
    await stopAtLimit('work');
    expect(agents.codex!.sent).toEqual([]);
    expect(notices()).toEqual(['Codex did not take over. Codex has reached its limit too.']);
    expect(view().limitResume).toMatchObject({ participantId: claude, action: 'continue' });
  });

  it('leaves other failures, finished turns and the Stop button alone', async () => {
    chooseBackup(codex);
    conversations.send(cwd, id, 'crash', { targetParticipantIds: [claude] });
    await pass(1);
    agents.claude!.adapter.emit('turn_failed');
    await end('claude');
    agents.claude!.adapter.emit('limits', reached());
    conversations.send(cwd, id, 'finished at the limit', { targetParticipantIds: [claude] });
    await pass(1);
    await end('claude');
    expect(agents.codex!.sent).toEqual([]);
    expect(notices()).toEqual([]);
  });

  /** Claude stops at its limit while Codex still answers something else. */
  const stopWhileCodexWorks = async () => {
    conversations.send(cwd, id, 'the task', { targetParticipantIds: [claude] });
    conversations.send(cwd, id, 'a side question', { targetParticipantIds: [codex] });
    await pass(1);
    agents.claude!.adapter.emit('limits', reached());
    agents.claude!.adapter.emit('turn_failed');
    await end('claude');
  };

  it('waits while the backup is busy, says so, and hands over the stopped agent\'s own request', async () => {
    chooseBackup(codex);
    await stopWhileCodexWorks();
    await pass(60_000);
    expect(agents.codex!.sent).toEqual(['a side question']);
    expect(notices()).toEqual(['Claude reached its five-hour limit. Codex takes over as soon as the chat is free.']);
    await end('codex');
    await pass(5_000);
    expect(agents.codex!.sent).toHaveLength(2);
    expect(agents.codex!.sent[1]).toContain('> the task');
    expect(agents.codex!.sent[1]).not.toContain('side question');
  });

  it('gives up after ten minutes, and after the person wrote or pressed Stop', async () => {
    chooseBackup(codex);
    await stopWhileCodexWorks();
    await pass(11 * 60_000);
    expect(notices().at(-1)).toBe('Codex did not take over. The chat was busy for too long.');
    await end('codex');

    await stopWhileCodexWorks();
    await end('codex');
    conversations.send(cwd, id, 'my own message', { targetParticipantIds: [codex] });
    await pass(1);
    await end('codex');
    await pass(HOUR);
    expect(notices().at(-1)).toContain('does not take over any more');
    expect(agents.codex!.sent.at(-1)).toBe('my own message');

    await stopWhileCodexWorks();
    vi.spyOn(agents.codex!.adapter, 'cancelTurn').mockImplementation(async () => { agents.codex!.finish.shift()!(); });
    await conversations.stopTurn(cwd, id, view().room!.participants.find((each) => each.id === codex)!.turnId!, codex);
    await pass(HOUR);
    expect(status(codex)).toBe('ready');
    expect(agents.codex!.sent.at(-1)).toBe('a side question');
    expect(notices().at(-1)).toContain('does not take over any more');
  });

  it.each(['turns', 'parallel'] as const)('does not give the backup a request it got itself (%s)', async (turnMode) => {
    chooseBackup(codex);
    conversations.send(cwd, id, 'both of you', { targetParticipantIds: [claude, codex], turnMode });
    await pass(1);
    agents.claude!.adapter.emit('limits', reached());
    agents.claude!.adapter.emit('turn_failed');
    await end('claude');
    await pass(10);
    await end('codex');
    await pass(HOUR);
    expect(agents.codex!.sent).toEqual(['both of you']);
  });

  it('asks the backup for its limits first, so one used up elsewhere does not get the work', async () => {
    always = true;
    chooseBackup(codex);
    vi.spyOn(agents.codex!.adapter, 'refreshQuota').mockImplementation(async () => { agents.codex!.adapter.emit('limits', reached()); });
    await stopAtLimit('work');
    expect(agents.codex!.sent).toEqual([]);
    expect(notices()).toEqual(['Codex did not take over. Codex has reached its limit too.']);
    expect(view().limitResume).toMatchObject({ participantId: claude, action: 'continue' });
  });

  it('tries a backup again hours after it reached a limit without a reset time', async () => {
    chooseBackup(codex);
    agents.codex!.adapter.emit('limits', { status: 'reached', resetsAt: null, windows: [] });
    await pass(4 * HOUR);
    await stopAtLimit('early', 'claude', reached(start + 9 * HOUR));
    expect(agents.codex!.sent).toEqual([]);
    await pass(HOUR);
    await stopAtLimit('later', 'claude', reached(start + 9 * HOUR));
    expect(agents.codex!.sent).toHaveLength(1);
  });

  it('says which agent asked, and keeps the request when it is handed on once more', async () => {
    await stopAtLimit('Add the discount');
    await conversations.handOverAfterLimit(cwd, id, claude, codex);
    agents.codex!.adapter.emit('limits', reached());
    agents.codex!.adapter.emit('turn_failed');
    await end('codex');
    const antigravity = conversations.joinParticipant(cwd, id, { agent: 'antigravity', contextScope: 'fresh' });
    await vi.waitFor(() => expect(status(antigravity)).toBe('ready'));
    await conversations.handOverAfterLimit(cwd, id, codex, antigravity);
    expect(agents.antigravity!.sent[0]).toContain('Codex reached its five-hour limit');
    expect(agents.antigravity!.sent[0]).toContain('Add the discount');
    expect(handoverMessage({ from: 'Claude', limit: null, request: 'Review it', askedBy: 'Codex', files: [] })).toContain('The last request, from Codex, was:');
  });

  it('hands over what another agent asked the stopped one, and says who asked', async () => {
    chooseBackup(codex);
    conversations.send(cwd, id, 'an old request', { targetParticipantIds: [claude] });
    await pass(1);
    await end('claude');
    conversations.send(cwd, id, 'build it', { targetParticipantIds: [codex] });
    await pass(1);
    const internal = conversations as unknown as {
      rooms: { get(cwd: string): { participants: Map<string, unknown> } };
      issueParticipantToken(cwd: string, room: unknown, participant: unknown): string;
    };
    const room = internal.rooms.get(cwd);
    const token = readFileSync(internal.issueParticipantToken(cwd, room, room.participants.get(codex)), 'utf8').trim();
    conversations.dispatchAgentMessageForToken(token, { to: claude, message: 'Review the discount', messageId: 'm1' });
    await end('codex');
    expect(agents.claude!.sent).toHaveLength(2);
    agents.claude!.adapter.emit('limits', reached());
    agents.claude!.adapter.emit('turn_failed');
    await end('claude');
    expect(agents.codex!.sent.at(-1)).toContain('The last request, from Codex, was:\n\n> Review the discount');
  });

  it('sends the pictures and files of the request along, even without words', async () => {
    const root = await mkdtemp(join(tmpdir(), 'limit-handover-files-'));
    try {
      const file = saveConversationFile(root, 'drawing.txt', Buffer.from('a drawing'));
      const other = conversations.start(root, 'claude', null);
      const room = () => (conversations.get(root) as ConversationSnapshot).room!;
      await vi.waitFor(() => expect(room().participants[0]!.status).toBe('ready'));
      const from = room().participants[0]!.id;
      const own = agents.claude!;
      const to = conversations.joinParticipant(root, other, { agent: 'codex' });
      await vi.waitFor(() => expect(room().participants.find((each) => each.id === to)?.status).toBe('ready'));
      conversations.send(root, other, '', { targetParticipantIds: [from], files: [file] });
      await pass(1);
      own.adapter.emit('limits', reached());
      own.adapter.emit('turn_failed');
      own.finish.shift()!();
      await pass(10);
      await conversations.handOverAfterLimit(root, other, from, to);
      expect(agents.codex!.sent[0]).toContain('The files that came with the request are attached.');
      expect(agents.codex!.notes[0]).toContain('drawing.txt');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('sends the backup what waited for the stopped agent', async () => {
    chooseBackup(codex);
    conversations.send(cwd, id, 'work', { targetParticipantIds: [claude] });
    await pass(1);
    conversations.enqueue(cwd, id, 'q1', 'then this', { targetParticipantIds: [claude] });
    agents.claude!.adapter.emit('limits', reached());
    agents.claude!.adapter.emit('turn_failed');
    await end('claude');
    expect(view().queuePaused).toBeFalsy();
    await end('codex');
    expect(agents.codex!.sent.at(-1)).toBe('then this');
    expect(agents.claude!.sent).toEqual(['work']);
  });

  it('takes the stopped agent out of a queued message for both, so it is not asked again', async () => {
    chooseBackup(codex);
    conversations.send(cwd, id, 'work', { targetParticipantIds: [claude] });
    await pass(1);
    conversations.enqueue(cwd, id, 'q1', 'both of you', { targetParticipantIds: [claude, codex] });
    agents.claude!.adapter.emit('limits', reached());
    agents.claude!.adapter.emit('turn_failed');
    await end('claude');
    await end('codex');
    expect(agents.codex!.sent.at(-1)).toBe('both of you');
    expect(agents.claude!.sent).toEqual(['work']);
  });

  it('leaves a queue paused that something else had paused', async () => {
    conversations.send(cwd, id, 'work', { targetParticipantIds: [claude] });
    await pass(1);
    conversations.enqueue(cwd, id, 'q1', 'then this', { targetParticipantIds: [claude] });
    vi.spyOn(agents.claude!.adapter, 'cancelTurn').mockImplementation(async () => { agents.claude!.finish.shift()!(); });
    await conversations.stopTurn(cwd, id, view().room!.participants[0]!.turnId!, claude);
    expect(view().queuePaused).toBe(true);
    chooseBackup(codex);
    await stopAtLimit('something else');
    await end('codex');
    expect(view().queuePaused).toBe(true);
    expect(agents.codex!.sent).toHaveLength(1);
  });

  it('hands over once on a click, and explains when it cannot', async () => {
    const click = (to: string) => conversations.handOverAfterLimit(cwd, id, claude, to);
    await expect(click(codex)).rejects.toThrow('not reached any more');
    await stopAtLimit('work');
    await expect(click(claude)).rejects.toThrow('shares its limit');
    await expect(click('gone')).rejects.toThrow('no longer in the chat');
    agents.codex!.adapter.emit('limits', reached());
    await expect(click(codex)).rejects.toThrow('reached its limit too');
    agents.codex!.adapter.emit('limits', free);
    conversations.planLimitResume(cwd, id, claude, 'continue');
    // Two quick clicks are one handover.
    const clicks = await Promise.allSettled([click(codex), click(codex)]);
    expect(clicks.map((each) => each.status)).toEqual(['fulfilled', 'rejected']);
    expect(view().limitResume).toBeUndefined();
    expect(agents.codex!.sent).toHaveLength(1);
    await expect(click(codex)).rejects.toThrow('not ready');
  });

  it('passes on what the person asked, not what the app wrote for them', async () => {
    await stopAtLimit('Add the discount');
    await stopAtLimit(CONTINUE_MESSAGE);
    await conversations.handOverAfterLimit(cwd, id, claude, codex);
    expect(agents.codex!.sent[0]).toContain('> Add the discount');
    expect(agents.codex!.sent[0]).not.toContain('has reset');
  });

  it('keeps the choice when the app starts again', async () => {
    chooseBackup(codex);
    await conversations.dispose();
    conversations = open();
    expect(view().room!.backupParticipantId).toBe(codex);
  });

  it('is still told, once, by the saved chat: beside another chat and after the app starts again', async () => {
    chooseBackup(codex);
    await stopAtLimit('Add the discount');
    await end('codex');
    const told = (shownRoom: boolean) => [expect.objectContaining({ kind: 'handover', roomId: id, roomTitle: 'Add the discount', shownRoom })];
    expect(conversations.agentMessages(cwd).items).toEqual(told(true));
    const other = conversations.start(cwd, 'claude', id);
    expect(conversations.agentMessages(cwd).items).toEqual(told(false));
    await conversations.dispose();
    conversations = open();
    expect(conversations.get(cwd)!.id).toBe(other);
    expect(conversations.agentMessages(cwd)).toEqual({ items: told(false), waitingCount: 0, activeExchange: null });
    conversations.show(cwd, id);
    expect(conversations.agentMessages(cwd).items).toEqual(told(true));
    expect(conversations.agentMessages('/elsewhere').items).toEqual([]);
  });

  it('accepts only an agent in the chat, and forgets it when that agent leaves', async () => {
    expect(() => chooseBackup('someone')).toThrow('not in the chat');
    chooseBackup(codex);
    await conversations.removeParticipant(cwd, id, codex);
    expect(view().room!.backupParticipantId).toBeUndefined();
    await stopAtLimit('work');
    expect(notices()).toEqual([]);
  });

  it('does not accept an agent that is disconnected', async () => {
    vi.spyOn(agents.codex!.adapter, 'cancelTurn').mockRejectedValue(new Error('gone'));
    conversations.send(cwd, id, 'work', { targetParticipantIds: [codex] });
    await pass(1);
    await conversations.stopTurn(cwd, id, view().room!.participants.find((each) => each.id === codex)!.turnId!, codex);
    expect(status(codex)).toBe('ended');
    expect(() => chooseBackup(codex)).toThrow('Codex is not connected.');
  });

  it('can be turned off again', async () => {
    chooseBackup(codex);
    chooseBackup(null);
    await stopAtLimit('work');
    expect(agents.codex!.sent).toEqual([]);
  });

  it('counts the backup as busy until it took over, so no update starts in between', async () => {
    chooseBackup(codex);
    const free: string[] = [];
    let stopped = false;
    const unsubscribe = conversations.subscribeActivity(() => {
      if (stopped && !agents.codex!.sent.length && !conversations.busyAgents('codex').length) free.push('codex');
    });
    conversations.send(cwd, id, 'work', { targetParticipantIds: [claude] });
    await pass(1);
    agents.claude!.adapter.emit('limits', reached());
    agents.claude!.adapter.emit('turn_failed');
    stopped = true;
    await end('claude');
    expect(agents.codex!.sent).toHaveLength(1);
    expect(free).toEqual([]);
    await end('codex');
    expect(conversations.busyAgents()).toEqual([]);
    unsubscribe();
  });

  it('does not keep updates waiting when nobody takes over', async () => {
    chooseBackup(codex);
    const busy: number[] = [];
    const unsubscribe = conversations.subscribeActivity(() => { busy.push(conversations.busyAgents().length); });
    conversations.send(cwd, id, 'work', { targetParticipantIds: [claude] });
    await pass(1);
    agents.claude!.adapter.emit('turn_failed');
    await end('claude');
    expect(agents.codex!.sent).toEqual([]);
    expect(conversations.busyAgents()).toEqual([]);
    // Whoever waits for this is told.
    expect(busy.at(-1)).toBe(0);
    unsubscribe();
  });

  it('keeps an opening message back that was held because its model could not be set', async () => {
    conversations.send(cwd, id, 'work', { targetParticipantIds: [claude] });
    await pass(1);
    conversations.enqueue(cwd, id, 'q1', 'then this', { targetParticipantIds: [claude] });
    agents.claude!.adapter.emit('limits', reached());
    agents.claude!.adapter.emit('turn_failed');
    await end('claude');
    const helper = conversations.joinParticipant(cwd, id, {
      agent: 'antigravity', contextScope: 'short', canEdit: true, model: 'not-offered', firstMessage: 'Only with that model',
    });
    await vi.waitFor(() => expect(status(helper)).toBe('ready'));
    expect(view().queue?.map(({ text }) => text)).toEqual(['then this', 'Only with that model']);
    await conversations.handOverAfterLimit(cwd, id, claude, helper);
    await end('antigravity');
    expect(agents.antigravity!.sent).toHaveLength(1);
    expect(view().queuePaused).toBe(true);
  });

  it('preserves quota-reply reached state across ok refreshQuota reports while keeping refreshed windows', async () => {
    const antigravity = conversations.joinParticipant(cwd, id, { agent: 'antigravity', contextScope: 'fresh' });
    await vi.waitFor(() => expect(status(antigravity)).toBe('ready'));
    const allOk: ConversationLimits = {
      status: 'ok',
      resetsAt: null,
      windows: [{ label: 'Five-hour Gemini limit', usedPercent: 12, resetsAt: start + 2 * HOUR, status: 'ok' }],
    };
    const oneGroupReached: ConversationLimits = {
      status: 'ok',
      resetsAt: null,
      windows: [
        { label: 'Five-hour Gemini limit', usedPercent: 16, resetsAt: start + 2 * HOUR, status: 'ok' },
        { label: 'Weekly Claude and GPT limit', usedPercent: 100, resetsAt: start + 24 * HOUR, status: 'reached' },
      ],
    };
    let refreshed: ConversationLimits = allOk;
    vi.spyOn(agents.antigravity!.adapter, 'refreshQuota').mockImplementation(async () => {
      agents.antigravity!.adapter.emit('limits', refreshed);
    });

    // Automatic handover when refreshed windows are all ok.
    chooseBackup(codex);
    conversations.send(cwd, id, 'Do the task', { targetParticipantIds: [antigravity] });
    await pass(1);
    agents.antigravity!.adapter.emit('message', 'Individual quota reached');
    await end('antigravity');
    expect(agents.codex!.sent).toHaveLength(1);
    expect(agents.codex!.sent[0]).toContain('Antigravity reached its usage limit and stopped.');
    const agyView = () => view().room!.participants.find((each) => each.id === antigravity);
    expect(agyView()?.limits).toMatchObject({ status: 'reached', resetsAt: null, windows: allOk.windows });
    await end('codex');

    // Manual handover when refresh returns one exhausted model-group window.
    refreshed = oneGroupReached;
    await agents.antigravity!.adapter.refreshQuota();
    expect(agyView()?.limits).toMatchObject({ status: 'reached', resetsAt: null, windows: oneGroupReached.windows });
    await conversations.handOverAfterLimit(cwd, id, antigravity, codex);
    expect(agents.codex!.sent).toHaveLength(2);
    expect(agents.codex!.sent[1]).toContain('Antigravity reached its weekly claude and gpt limit and stopped.');
    await end('codex');
  });

  it('clears the quota-reply reached override after a normal completed turn', async () => {
    const antigravity = conversations.joinParticipant(cwd, id, { agent: 'antigravity', contextScope: 'fresh' });
    await vi.waitFor(() => expect(status(antigravity)).toBe('ready'));
    const agyView = () => view().room!.participants.find((each) => each.id === antigravity);
    const geminiOk: ConversationLimits = {
      status: 'ok',
      resetsAt: null,
      windows: [{ label: 'Five-hour Gemini limit', usedPercent: 12, resetsAt: start + 2 * HOUR, status: 'ok' }],
    };

    // Without windows: clears to null on a normal completed turn.
    conversations.send(cwd, id, 'First', { targetParticipantIds: [antigravity] });
    await pass(1);
    agents.antigravity!.adapter.emit('message', 'Individual quota reached');
    await end('antigravity');
    expect(agyView()?.limits?.status).toBe('reached');

    conversations.send(cwd, id, 'Retry', { targetParticipantIds: [antigravity] });
    await pass(1);
    agents.antigravity!.adapter.emit('message', 'Done.');
    await end('antigravity');
    expect(agyView()?.limits).toBeNull();

    // With windows: clears status back to ok and accepts subsequent ok refreshes normally.
    conversations.send(cwd, id, 'Second', { targetParticipantIds: [antigravity] });
    await pass(1);
    agents.antigravity!.adapter.emit('message', 'Individual quota reached');
    await end('antigravity');
    agents.antigravity!.adapter.emit('limits', geminiOk);
    expect(agyView()?.limits).toMatchObject({ status: 'reached', windows: geminiOk.windows });

    conversations.send(cwd, id, 'Retry again', { targetParticipantIds: [antigravity] });
    await pass(1);
    agents.antigravity!.adapter.emit('message', 'All good.');
    await end('antigravity');
    expect(agyView()?.limits).toMatchObject({ status: 'ok', windows: geminiOk.windows });

    const laterOk: ConversationLimits = {
      status: 'ok',
      resetsAt: null,
      windows: [{ label: 'Five-hour Gemini limit', usedPercent: 25, resetsAt: start + 3 * HOUR, status: 'ok' }],
    };
    agents.antigravity!.adapter.emit('limits', laterOk);
    expect(agyView()?.limits).toMatchObject({ status: 'ok', windows: laterOk.windows });
  });

  it('clears the quota-reply override after five hours so Antigravity can back up again', async () => {
    const antigravity = conversations.joinParticipant(cwd, id, { agent: 'antigravity', contextScope: 'fresh' });
    await vi.waitFor(() => expect(status(antigravity)).toBe('ready'));
    const okLimits: ConversationLimits = {
      status: 'ok',
      resetsAt: null,
      windows: [{ label: 'Five-hour Gemini limit', usedPercent: 10, resetsAt: start + 6 * HOUR, status: 'ok' }],
    };
    vi.spyOn(agents.antigravity!.adapter, 'refreshQuota').mockImplementation(async () => {
      agents.antigravity!.adapter.emit('limits', okLimits);
    });

    conversations.send(cwd, id, 'Try Antigravity', { targetParticipantIds: [antigravity] });
    await pass(1);
    agents.antigravity!.adapter.emit('message', 'Individual quota reached');
    await end('antigravity');
    await agents.antigravity!.adapter.refreshQuota();

    chooseBackup(antigravity);
    await pass(4 * HOUR);
    await stopAtLimit('too early', 'claude', reached(start + 9 * HOUR));
    expect(agents.antigravity!.sent).toHaveLength(1);

    await pass(HOUR);
    await stopAtLimit('after expiry', 'claude', reached(start + 9 * HOUR));
    expect(agents.antigravity!.sent).toHaveLength(2);
    expect(view().room!.participants.find((each) => each.id === antigravity)?.limits?.status).toBe('ok');
  });
});
