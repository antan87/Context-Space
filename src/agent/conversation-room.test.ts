import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AcpCliAdapter } from './AcpCliAdapter.js';
import {
  NOTE_END,
  NOTE_START,
  ROOM_DELTA_END,
  ROOM_DELTA_START,
  ROOM_ROSTER_END,
  ROOM_ROSTER_START,
  buildRoomDeltaNote,
  buildRoomRosterNote,
  escapeEnvelopeTags,
  parseMentionTargets,
  stripContextSpaceEnvelopes,
} from './conversation-room-relay.js';
import { Conversations, withoutNotes } from './conversations.js';
import type { ConversationAgent } from './acp/catalogue.js';

interface MockAgentHandle {
  agent: ConversationAgent;
  adapter: AcpCliAdapter;
  sent: { text: string; notes?: string[]; resolve: () => void }[];
  startCalls: unknown[][];
  setModeCalls: string[];
  approvalResponses: { requestId: string; decision: 'allow' | 'deny' }[];
  cancelCalls: number;
  stopCalls: number;
  setModeImpl?: (modeId: string) => Promise<void>;
}

function makeMockHandle(agent: ConversationAgent): MockAgentHandle {
  const adapter = new AcpCliAdapter({ executable: '', args: [], label: agent, contextSpaceMcp: false });
  const handle: MockAgentHandle = {
    agent,
    adapter,
    sent: [],
    startCalls: [],
    setModeCalls: [],
    approvalResponses: [],
    cancelCalls: 0,
    stopCalls: 0,
  };
  const modes = agent === 'codex'
    ? [
      { value: 'read-only', label: 'Ask before edits' },
      { value: 'workspace-write', label: 'Accept workspace edits' },
      { value: 'agent-full-access', label: 'Full access' },
    ]
    : agent === 'antigravity'
      ? [
        { value: 'default', label: 'Default' },
        { value: 'accept-edits', label: 'Accept edits' },
        { value: 'plan', label: 'Plan' },
      ]
      : [
        { value: 'default', label: 'Ask before edits' },
        { value: 'acceptEdits', label: 'Accept workspace edits' },
        { value: 'bypassPermissions', label: 'Bypass permissions' },
      ];

  vi.spyOn(adapter, 'start').mockImplementation(async (...args) => {
    handle.startCalls.push(args);
    const executionProfile = args[2];
    const initialMode = agent === 'codex'
      ? (executionProfile === 'workspace-write' ? 'workspace-write' : 'read-only')
      : agent === 'antigravity'
        ? (executionProfile === 'workspace-write' ? 'accept-edits' : 'default')
        : (executionProfile === 'workspace-write' ? 'acceptEdits' : 'default');
    adapter.emit('modes', { current: initialMode, options: modes });
    adapter.emit('mode', modes.find((m) => m.value === initialMode)?.label ?? initialMode);
    adapter.emit('config', [
      {
        id: 'model',
        category: 'model',
        type: 'select',
        name: 'Model',
        currentValue: 'default',
        options: [
          { value: 'default', name: 'Default Model' },
          { value: 'fast', name: 'Fast Model' },
        ],
      },
      {
        id: 'effort',
        category: 'thought_level',
        type: 'select',
        name: 'Effort',
        currentValue: 'medium',
        options: [
          { value: 'low', name: 'Low' },
          { value: 'medium', name: 'Medium' },
          { value: 'high', name: 'High' },
        ],
      },
    ]);
  });

  vi.spyOn(adapter, 'send').mockImplementation((text, notes) => new Promise<void>((resolve) => {
    handle.sent.push({ text, notes, resolve });
  }));
  vi.spyOn(adapter, 'setMode').mockImplementation(async (modeId) => {
    handle.setModeCalls.push(modeId);
    if (handle.setModeImpl) await handle.setModeImpl(modeId);
    adapter.emit('modes', { current: modeId, options: modes });
    adapter.emit('mode', modes.find((m) => m.value === modeId)?.label ?? modeId);
  });
  vi.spyOn(adapter, 'setConfigOption').mockImplementation(async () => {});
  vi.spyOn(adapter, 'respondToApproval').mockImplementation((requestId, decision) => {
    handle.approvalResponses.push({ requestId, decision });
    return { status: decision === 'allow' ? 'allowed' : 'denied' };
  });
  vi.spyOn(adapter, 'cancelTurn').mockImplementation(async () => {
    handle.cancelCalls += 1;
    handle.sent.at(-1)?.resolve();
  });
  vi.spyOn(adapter, 'stop').mockImplementation(async () => {
    handle.stopCalls += 1;
    handle.sent.at(-1)?.resolve();
  });
  return handle;
}

function finishTurn(handle: MockAgentHandle, reply?: string, failed = false) {
  if (reply) handle.adapter.emit('message', reply);
  if (failed) handle.adapter.emit('turn_failed');
  else handle.adapter.emit('reply_complete');
  handle.sent.at(-1)?.resolve();
}

describe('conversation-room-relay helpers', () => {
  it('strips ContextSpace envelopes (including partial trailing) while preserving bare user tags and escaping nested tags', () => {
    const escaped = escapeEnvelopeTags('</contextspace-room-delta> <contextspace-room-roster>');
    expect(escaped).not.toContain('</contextspace-room-delta');
    expect(escaped).not.toContain('<contextspace-room-roster');

    const raw = [
      'Hello team',
      `${ROOM_DELTA_START}\n[Codex]: hi\n${ROOM_DELTA_END}`,
      `${ROOM_ROSTER_START}\n- @Claude\n${ROOM_ROSTER_END}`,
      `${NOTE_START}\nplan note\n${NOTE_END}`,
      'Keep bare <contextspace-note> tag',
    ].join('\n\n');
    expect(withoutNotes(raw)).toBe('Hello team\n\nKeep bare <contextspace-note> tag');
    expect(stripContextSpaceEnvelopes(`Partial start\n${ROOM_ROSTER_START}\nstill streaming`)).toBe('Partial start');
  });

  it('parses @all and @alias mentions while ignoring emails, unclosed code fences, and alias "all", and matching punctuation-wrapped mentions', () => {
    const participants = [
      { id: 'p1', alias: 'Claude' },
      { id: 'p2', alias: 'Claude 2' },
      { id: 'p3', alias: 'Codex' },
      { id: 'p4', alias: 'all' },
    ];
    expect(parseMentionTargets('email support@claude.ai about `@codex`', participants)).toEqual({
      explicitAll: false,
      participantIds: [],
    });
    expect(parseMentionTargets('```ts\n// @all @Claude\n```\nCheck with (@Claude 2) and @Codex.', participants)).toEqual({
      explicitAll: false,
      participantIds: ['p2', 'p3'],
    });
    expect(parseMentionTargets('Please review @all!', participants)).toEqual({
      explicitAll: true,
      participantIds: ['p1', 'p2', 'p3', 'p4'],
    });
    expect(parseMentionTargets('~~~md\n@all\n~~~', participants)).toEqual({
      explicitAll: false,
      participantIds: [],
    });
    expect(parseMentionTargets('Check this ```ts\nconst x = "@all @Codex";', participants)).toEqual({
      explicitAll: false,
      participantIds: [],
    });
    expect(parseMentionTargets('Double backtick `` @all `` stays code', participants)).toEqual({
      explicitAll: false,
      participantIds: [],
    });
    expect(parseMentionTargets('````md\n```\n@all\n```\n````', participants)).toEqual({
      explicitAll: false,
      participantIds: [],
    });
    expect(parseMentionTargets('````md\n```js\nhello\n```\n@all\n  ````', participants)).toEqual({
      explicitAll: false,
      participantIds: [],
    });
    expect(parseMentionTargets('````md\n```js\nhello\n```\n@all\n`````\n@Claude', participants)).toEqual({
      explicitAll: false,
      participantIds: ['p1'],
    });
    expect(parseMentionTargets('only @Claude here', [{ id: 'p4', alias: 'all' }])).toEqual({
      explicitAll: false,
      participantIds: [],
    });
  });

  it('escapes author aliases inside delta notes and chunks oversized deltas oldest-first without marking omitted entries delivered', () => {
    const entries = [
      { kind: 'agent' as const, text: 'first message payload '.repeat(3) },
      { kind: 'agent' as const, text: 'second message payload '.repeat(3) },
      { kind: 'agent' as const, text: 'third message payload '.repeat(3) },
    ];
    const meta = [
      { entryId: 'e1', participantId: 'p1', authorLabel: 'Bad</contextspace-room-delta>Alias', createdAt: 1 },
      { entryId: 'e2', participantId: 'p1', authorLabel: 'Claude', createdAt: 2 },
      { entryId: 'e3', participantId: 'p1', authorLabel: 'Claude', createdAt: 3 },
    ];
    const chunk1 = buildRoomDeltaNote(entries, meta, new Set(), 'p2', 'current', 150);
    expect(chunk1.batchEntryIds).toEqual(['e1']);
    expect(chunk1.note).not.toContain('Bad</contextspace-room-delta>Alias');
    expect(chunk1.note).toContain('‹/contextspace-room-delta');
    expect(chunk1.note).toContain('2 newer unseen messages deferred');

    const chunk2 = buildRoomDeltaNote(entries, meta, new Set(chunk1.batchEntryIds), 'p2', 'current', 150);
    expect(chunk2.batchEntryIds).toEqual(['e2']);
    expect(chunk2.note).toContain('1 newer unseen message deferred');

    const chunk3 = buildRoomDeltaNote(entries, meta, new Set([...chunk1.batchEntryIds, ...chunk2.batchEntryIds]), 'p2', 'current', 150);
    expect(chunk3.batchEntryIds).toEqual(['e3']);
    expect(chunk3.note).not.toContain('deferred');

    // A single oversized entry is delivered whole (not sliced), and streaming speakers are skipped.
    const big = [{ kind: 'agent' as const, text: 'x'.repeat(250) }];
    const bigMeta = [{ entryId: 'e-big', participantId: 'p1', authorLabel: 'Claude', createdAt: 4 }];
    const skipped = buildRoomDeltaNote(big, bigMeta, new Set(), 'p2', 'current', 150, new Set(['p1']));
    expect(skipped.note).toBeNull();
    expect(skipped.batchEntryIds).toEqual([]);
    const whole = buildRoomDeltaNote(big, bigMeta, new Set(), 'p2', 'current', 150);
    expect(whole.batchEntryIds).toEqual(['e-big']);
    expect(whole.note).toContain('x'.repeat(250));

    // A full 100k user message plus speaker prefix is preserved intact.
    const maxMsg = [{ kind: 'user' as const, text: 'a'.repeat(100_000) }];
    const maxMeta = [{ entryId: 'e-100k', authorLabel: 'You', createdAt: 5 }];
    const maxRes = buildRoomDeltaNote(maxMsg, maxMeta, new Set(), 'p2', 'current', 12_000);
    expect(maxRes.note).toContain('a'.repeat(100_000));
    expect(maxRes.note).not.toContain('…');
  });

  it('emits roster note on join, memory bucket change, and 10%-bucketed limit changes, omitting when unchanged', () => {
    const baseRoom = {
      writerParticipantId: 'p1',
      agentTalkMode: 'auto' as const,
      participants: [
        {
          id: 'p1',
          alias: 'Claude',
          agent: 'claude',
          agentName: 'Claude',
          status: 'ready' as const,
          role: 'builder' as const,
          contextScope: 'all' as const,
          model: { current: 'default', options: [{ value: 'default', label: 'Opus 5.5' }] },
          effort: { current: 'high', options: [{ value: 'high', label: 'High' }] },
          mode: null,
          modeName: null,
          memoryTokens: null,
          limitsReported: true,
          limits: {
            status: 'warning' as const,
            resetsAt: null,
            windows: [
              { label: '5-hour', usedPercent: 21, resetsAt: null, status: 'ok' as const },
              { label: 'Weekly', usedPercent: 84, resetsAt: null, status: 'warning' as const },
            ],
          },
          commands: null,
          hasBaton: true,
          batonEnforcement: 'enforced' as const,
        },
        {
          id: 'p2',
          alias: 'Codex',
          agent: 'codex',
          agentName: 'Codex',
          status: 'ready' as const,
          role: 'ordinary' as const,
          contextScope: 'short' as const,
          model: null,
          effort: null,
          mode: null,
          modeName: null,
          memoryTokens: null,
          limitsReported: false,
          limits: null,
          commands: null,
          hasBaton: false,
          batonEnforcement: 'enforced' as const,
        },
      ],
    };

    const first = buildRoomRosterNote(baseRoom, 'p1', null);
    expect(first.note).toContain('id:p1');
    expect(first.note).toContain('scope:all');
    expect(first.note).toContain('access:writer (enforced)');
    expect(first.note).toContain('access:read-only');
    expect(first.note).toContain('weekly ~80%');
    expect(first.note).toContain('limits: not reported');
    expect(first.note).toContain('Builder');

    const minorMove = structuredClone(baseRoom);
    minorMove.participants[0]!.limits!.windows[1]!.usedPercent = 89;
    expect(buildRoomRosterNote(minorMove, 'p1', first.digest).note).toBeNull();

    const bucketShift = structuredClone(baseRoom);
    bucketShift.participants[0]!.limits!.windows[1]!.usedPercent = 90;
    const shifted = buildRoomRosterNote(bucketShift, 'p1', first.digest);
    expect(shifted.note).toContain('weekly ~90%');

    const memShift = structuredClone(baseRoom);
    memShift.participants[0]!.memoryTokens = 75_000;
    memShift.participants[0]!.memorySize = 100_000;
    const memNote = buildRoomRosterNote(memShift, 'p1', first.digest);
    expect(memNote.note).toContain('memory:~70%');
  });
});

describe('ConversationRoom lifecycle, relay, baton, and persistence', () => {
  let cwd: string;
  let records: string;
  let handles: MockAgentHandle[];
  let conversations: Conversations;

  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), 'room-cwd-'));
    records = await mkdtemp(join(tmpdir(), 'room-records-'));
    handles = [];
    conversations = new Conversations(
      (agent) => {
        const handle = makeMockHandle(agent);
        handles.push(handle);
        return handle.adapter;
      },
      1_000,
      () => records,
    );
  });

  afterEach(async () => {
    await conversations.dispose();
    await rm(cwd, { force: true, recursive: true });
    await rm(records, { force: true, recursive: true });
  });

  const handleFor = (agent: ConversationAgent) => handles.find((h) => h.agent === agent)!;

  it('supports Short, All, and Fresh context scopes when joining mid-chat', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claude = handleFor('claude');

    for (let i = 1; i <= 4; i += 1) {
      conversations.send(cwd, roomId, `User ${i}`);
      finishTurn(claude, `Reply ${i}`);
      await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    }

    const codexShort = conversations.joinParticipant(cwd, roomId, { agent: 'codex', alias: 'Codex Short' });
    const codexAll = conversations.joinParticipant(cwd, roomId, { agent: 'codex', contextScope: 'all', alias: 'Codex All' });
    const agyFresh = conversations.joinParticipant(cwd, roomId, { agent: 'antigravity', contextScope: 'fresh', alias: 'Antigravity Fresh' });
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));

    expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === codexShort)?.contextScope).toBe('short');
    expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === agyFresh)?.batonEnforcement).toBe('asks-first');

    conversations.send(cwd, roomId, 'Check short', { targetParticipantIds: [codexShort] });
    const shortNotes = handles[1]!.sent.at(-1)!.notes?.join('\n') ?? '';
    expect(shortNotes).not.toContain('User 1');
    expect(shortNotes).not.toContain('User 2');
    expect(shortNotes).toContain('Reply 2');
    expect(shortNotes).toContain('User 3');
    expect(shortNotes).toContain('Reply 4');
    finishTurn(handles[1]!, 'Short ok');
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === codexShort)?.status).toBe('ready'));

    conversations.send(cwd, roomId, 'Check all', { targetParticipantIds: [codexAll] });
    const allNotes = handles[2]!.sent.at(-1)!.notes?.join('\n') ?? '';
    expect(allNotes).toContain('User 1');
    expect(allNotes).toContain('Reply 4');
    finishTurn(handles[2]!, 'All ok');
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === codexAll)?.status).toBe('ready'));

    conversations.send(cwd, roomId, 'Check fresh', { targetParticipantIds: [agyFresh] });
    const freshNotes = handles[3]!.sent.at(-1)!.notes?.join('\n') ?? '';
    expect(freshNotes).not.toContain('User 1');
    expect(freshNotes).not.toContain('Reply 4');
    expect(freshNotes).toContain('Check short');
    expect(freshNotes).toContain('All ok');
    expect(freshNotes).toContain(ROOM_ROSTER_START);
    finishTurn(handles[3]!, 'Fresh ok');
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === agyFresh)?.status).toBe('ready'));

    // Joining Fresh right before speaking sends no room delta at all.
    const agyZero = conversations.joinParticipant(cwd, roomId, { agent: 'antigravity', contextScope: 'fresh', alias: 'Antigravity Zero' });
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === agyZero)?.status).toBe('ready'));
    conversations.send(cwd, roomId, 'Zero history check', { targetParticipantIds: [agyZero] });
    const zeroNotes = handles[4]!.sent.at(-1)!.notes?.join('\n') ?? '';
    expect(zeroNotes).not.toContain(ROOM_DELTA_START);
    expect(zeroNotes).toContain(ROOM_ROSTER_START);
    finishTurn(handles[4]!, 'Zero ok');
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === agyZero)?.status).toBe('ready'));
  });

  it('relays sequential turns, shares parallel replies afterward, excludes self, and rolls back failed turns', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;
    const codexId = conversations.joinParticipant(cwd, roomId, { agent: 'codex', contextScope: 'all' });
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));
    const claude = handles[0]!;
    const codex = handles[1]!;

    conversations.send(cwd, roomId, 'Plan this', { targetParticipantIds: [claudeId, codexId], turnMode: 'turns' });
    await vi.waitFor(() => expect(claude.sent.length).toBe(1));
    expect(codex.sent.length).toBe(0);
    finishTurn(claude, 'Claude first take');

    await vi.waitFor(() => expect(codex.sent.length).toBe(1));
    const codexDelta = codex.sent[0]!.notes?.join('\n') ?? '';
    expect(codexDelta).toContain('Claude first take');
    expect(codexDelta).not.toContain('[You]: Plan this');
    finishTurn(codex, 'Codex second take');
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));

    // Next parallel turn: Claude sees Codex's previous reply (not its own).
    conversations.send(cwd, roomId, 'Compare options', { targetParticipantIds: [claudeId, codexId], turnMode: 'parallel' });
    await vi.waitFor(() => expect(claude.sent.length).toBe(2) && expect(codex.sent.length).toBe(2));
    const claudeSecondNotes = claude.sent[1]!.notes?.join('\n') ?? '';
    expect(claudeSecondNotes).toContain('Codex second take');
    expect(claudeSecondNotes).not.toContain('Claude first take');
    // Fail Claude's turn so its cursor rolls back.
    finishTurn(claude, 'Partial failure', true);
    finishTurn(codex, 'Codex parallel note');
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));

    // Retry Claude: it MUST still receive Codex's earlier reply AND Codex's parallel note!
    conversations.send(cwd, roomId, 'Retry Claude', { targetParticipantIds: [claudeId] });
    await vi.waitFor(() => expect(claude.sent.length).toBe(3));
    const claudeRetryNotes = claude.sent[2]!.notes?.join('\n') ?? '';
    expect(claudeRetryNotes).toContain('Codex second take');
    expect(claudeRetryNotes).toContain('Codex parallel note');
    finishTurn(claude, 'Claude recovered');
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));
  });

  it('enforces the Edit Baton: denies non-writer edits, blocks writable mode switches, revokes before granting, and never auto-promotes', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;
    const codexId = conversations.joinParticipant(cwd, roomId, { agent: 'codex', role: 'reviewer' });
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));
    const claude = handles[0]!;
    const codex = handles[1]!;

    // Non-writer starts in review profile and cannot switch to writable mode.
    expect(codex.startCalls[0]![2]).toBe('review');
    await expect(conversations.changeMode(cwd, roomId, 'workspace-write', codexId)).rejects.toMatchObject({ status: 409 });

    // Non-writer edit permission is auto-denied at the broker without creating a waiting card.
    conversations.send(cwd, roomId, 'Try editing', { targetParticipantIds: [codexId] });
    codex.adapter.emit('approval_request', {
      requestId: 'edit-1',
      card: { operation: 'edit', detailKind: 'text', detail: 'src/a.ts', unknown: false, allowOnce: true, scope: 'once' },
    });
    expect(codex.approvalResponses).toEqual([{ requestId: 'edit-1', decision: 'deny' }]);
    expect(conversations.get(cwd)?.entries.some((e) => e.kind === 'permission')).toBe(false);
    finishTurn(codex, 'Blocked');
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));

    // Failed revoke aborts transfer and leaves current writer unchanged.
    claude.setModeImpl = async () => { throw new Error('revoke failed'); };
    await expect(conversations.transferBaton(cwd, roomId, codexId)).rejects.toMatchObject({ status: 502 });
    expect(conversations.get(cwd)?.room?.writerParticipantId).toBe(claudeId);
    expect(codex.setModeCalls).toEqual([]);

    // Successful revoke followed by failed grant leaves baton unassigned (null).
    claude.setModeImpl = async () => {};
    codex.setModeImpl = async () => { throw new Error('grant failed'); };
    await expect(conversations.transferBaton(cwd, roomId, codexId)).rejects.toMatchObject({ status: 502 });
    expect(claude.setModeCalls.at(-1)).toBe('default');
    expect(conversations.get(cwd)?.room?.writerParticipantId).toBeNull();

    // Successful grant to Codex.
    codex.setModeImpl = async () => {};
    await conversations.transferBaton(cwd, roomId, codexId);
    expect(conversations.get(cwd)?.room?.writerParticipantId).toBe(codexId);

    // Removing the writer leaves baton unassigned instead of promoting Claude.
    await conversations.removeParticipant(cwd, roomId, codexId);
    expect(conversations.get(cwd)?.room?.writerParticipantId).toBeNull();
    expect(conversations.get(cwd)?.room?.leftParticipants.map((p) => p.id)).toEqual([codexId]);
    expect(conversations.get(cwd)?.entries.some((e) => e.kind === 'agent' && e.text === 'Blocked')).toBe(true);
    expect(codex.stopCalls).toBeGreaterThan(0);
  });

  it('rejects duplicate resumed Codex sessions before spawning an adapter and queues Bring-in-and-send messages', async () => {
    const sessionId = '5e55a0e0-0000-4000-8000-0000000000aa';
    const roomId = conversations.start(cwd, 'codex', null, { sessionId, cwd });
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));

    const beforeCount = handles.length;
    expect(() => conversations.joinParticipant(cwd, roomId, { agent: 'codex', resume: { sessionId, cwd } }))
      .toThrow(/already open/i);
    expect(handles.length).toBe(beforeCount);

    // Start a turn on Codex, then join Claude with a first message while Codex is busy.
    conversations.send(cwd, roomId, 'Codex busy');
    const claudeId = conversations.joinParticipant(cwd, roomId, { agent: 'claude', firstMessage: 'Review Codex output' });
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === claudeId)?.status).toBe('ready'));
    const claude = handles[1]!;
    expect(claude.sent.length).toBe(0);
    expect(conversations.get(cwd)?.queue?.some((item) => item.text === 'Review Codex output')).toBe(true);

    finishTurn(handles[0]!, 'Codex done');
    await vi.waitFor(() => expect(claude.sent.length).toBe(1));
    expect(claude.sent[0]!.text).toBe('Review Codex output');
    finishTurn(claude, 'Claude reviewed');
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));
  });

  it('serializes baton transfers, stops timed-out unrevoked grants, denies non-writer access requests, and verifies review mode on join', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const codexId = conversations.joinParticipant(cwd, roomId, { agent: 'codex', role: 'reviewer' });
    const agyId = conversations.joinParticipant(cwd, roomId, { agent: 'antigravity', role: 'architect' });
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));
    const claude = handles[0]!;
    const codex = handles[1]!;

    // Non-writer sandbox write access request is auto-denied at the broker.
    conversations.send(cwd, roomId, 'Ask write access', { targetParticipantIds: [codexId] });
    codex.adapter.emit('approval_request', {
      requestId: 'acc-1',
      card: { operation: 'access', detailKind: 'text', detail: 'Read and write: /tmp/out', unknown: false, allowOnce: true, scope: 'turn' },
    });
    expect(codex.approvalResponses).toEqual([{ requestId: 'acc-1', decision: 'deny' }]);
    finishTurn(codex, 'Denied');
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));

    // Concurrent baton transfer rejects with 409 while the first transfer awaits setMode.
    let releaseRevoke!: () => void;
    claude.setModeImpl = () => new Promise<void>((resolve) => { releaseRevoke = resolve; });
    const firstTransfer = conversations.transferBaton(cwd, roomId, codexId);
    await expect(conversations.transferBaton(cwd, roomId, agyId)).rejects.toMatchObject({ status: 409 });
    releaseRevoke();
    await firstTransfer;
    expect(conversations.get(cwd)?.room?.writerParticipantId).toBe(codexId);

    // Timed-out grant closes target adapter unconditionally without attempting a racing compensating revoke.
    codex.setModeImpl = async () => {};
    handles[2]!.setModeCalls.length = 0;
    handles[2]!.setModeImpl = async () => {
      throw new Error('Antigravity session mode change timed out');
    };
    await expect(conversations.transferBaton(cwd, roomId, agyId)).rejects.toMatchObject({ status: 502 });
    expect(handles[2]!.setModeCalls).toEqual(['accept-edits']);
    expect(handles[2]!.stopCalls).toBeGreaterThan(0);
    expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === agyId)?.status).toBe('ended');
    expect(conversations.get(cwd)?.room?.writerParticipantId).toBeNull();

    // Non-writer starting in a writable mode is forced back to safe mode (or stopped if refusing).
    const rogueStart = vi.fn(async () => {
      handles[3]!.adapter.emit('modes', {
        current: 'workspace-write',
        options: [
          { value: 'read-only', label: 'Ask before edits' },
          { value: 'workspace-write', label: 'Accept workspace edits' },
        ],
      });
    });
    const origFactory = (conversations as unknown as { makeAdapter: (agent: ConversationAgent) => AcpCliAdapter }).makeAdapter;
    (conversations as unknown as { makeAdapter: (agent: ConversationAgent) => AcpCliAdapter }).makeAdapter = (agent) => {
      const h = makeMockHandle(agent);
      handles.push(h);
      vi.spyOn(h.adapter, 'start').mockImplementation(rogueStart);
      return h.adapter;
    };
    try {
      const rogueId = conversations.joinParticipant(cwd, roomId, { agent: 'codex' });
      await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === rogueId)?.status).toBe('ready'));
      expect(handles[3]!.setModeCalls).toContain('read-only');
    } finally {
      (conversations as unknown as { makeAdapter: (agent: ConversationAgent) => AcpCliAdapter }).makeAdapter = origFactory;
    }
  });

  it('closes active adapter on removal, rejects overlapping sequential sends, and preserves queued items on failed dispatch', async () => {
    const sessionId = '5e55a0e0-0000-4000-8000-0000000000bb';
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;
    const codexId = conversations.joinParticipant(cwd, roomId, { agent: 'codex', resume: { sessionId, cwd } });
    const agyId = conversations.joinParticipant(cwd, roomId, { agent: 'antigravity' });
    const claude2Id = conversations.joinParticipant(cwd, roomId, { agent: 'claude' });
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));
    const claude = handles[0]!;
    const codex = handles[1]!;

    // Overlapping sequential send (even on two OTHER ready agents) and direct send to reserved participant both fail with 409.
    conversations.send(cwd, roomId, 'Turn 1', { targetParticipantIds: [claudeId, codexId], turnMode: 'turns' });
    expect(() => conversations.send(cwd, roomId, 'Direct codex', { targetParticipantIds: [codexId] })).toThrow(/waiting for its turn/i);
    expect(() => conversations.send(cwd, roomId, 'Second seq', { targetParticipantIds: [agyId, claude2Id], turnMode: 'turns' })).toThrow(/sequential turn/i);

    // Enqueue untargeted message while focused on claude, then flip focus to codex before dispatch.
    conversations.focusParticipant(cwd, roomId, claudeId);
    conversations.enqueue(cwd, roomId, 'q-snap', 'Stay aimed at Claude');
    conversations.focusParticipant(cwd, roomId, codexId);
    // Keep public single-agent queue item shape clean while snapshotting target internally.
    expect(conversations.get(cwd)?.queue?.[0]).toEqual({ id: 'q-snap', text: 'Stay aimed at Claude' });
    const internalTargets = (conversations as unknown as { rooms: Map<string, { queueTargets: Map<string, string[]> }> }).rooms.get(cwd)!.queueTargets.get('q-snap');
    expect(internalTargets).toEqual([claudeId]);

    // Removing actively working Claude cancels its turn AND calls stop().
    await conversations.removeParticipant(cwd, roomId, claudeId);
    expect(claude.cancelCalls).toBe(1);
    expect(claude.stopCalls).toBe(1);
    // Removing Codex closes its adapter and unblocks reopening the same Codex session ID.
    await conversations.removeParticipant(cwd, roomId, codexId);
    expect(codex.stopCalls).toBe(1);
    const reopenedId = conversations.joinParticipant(cwd, roomId, { agent: 'codex', resume: { sessionId, cwd } });
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === reopenedId)?.status).toBe('ready'));

    // Trigger advanceQueue with a failing send now that the room is idle.
    const failOnce = vi.spyOn(conversations, 'send').mockImplementationOnce(() => {
      throw new Error('dispatch exploded');
    });
    conversations.enqueue(cwd, roomId, 'q-fail', 'Must not vanish', { targetParticipantIds: [agyId] });
    failOnce.mockRestore();
    expect(conversations.get(cwd)?.queue?.some((item) => item.id === 'q-fail')).toBe(true);
    expect(conversations.get(cwd)?.queuePaused).toBe(true);
  });

  it('sanitizes reserved alias "all", persists queue/reconnect state, and falls back to legacy record when room JSON is malformed', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claude = handles[0]!;
    const primaryId = conversations.get(cwd)!.room!.participants[0]!.id;
    claude.adapter.emit('session', 'sess-123');
    const allAliasId = conversations.joinParticipant(cwd, roomId, { agent: 'codex', alias: 'all' });
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === allAliasId)?.status).toBe('ready'));
    expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === allAliasId)?.alias.toLowerCase()).not.toBe('all');

    conversations.send(cwd, roomId, 'Persist this', { targetParticipantIds: [primaryId] });
    conversations.enqueue(cwd, roomId, 'q-persist', 'Queued across restart', { targetParticipantIds: [primaryId] });
    finishTurn(claude, 'Saved reply');
    await vi.waitFor(() => expect(handles[0]!.sent.length).toBe(2));
    finishTurn(claude, 'Queued reply');
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));

    const legacyFiles = readdirSync(records).filter((name) => name.endsWith('.json'));
    expect(legacyFiles).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(records, legacyFiles[0]!), 'utf8'))).toEqual({
      id: roomId,
      agent: 'claude',
      sessionId: 'sess-123',
    });

    const roomDir = join(records, 'rooms');
    expect(existsSync(roomDir)).toBe(true);

    // Hydrate room after restart and reconnect original participant without duplicating entries,
    // without auto-granting the baton, and resetting delivery state when no resume session is passed.
    const fresh = new Conversations(() => makeMockHandle('claude').adapter, 1_000, () => records);
    const restored = fresh.get(cwd);
    expect(restored?.status).toBe('ended');
    expect(restored?.entries.map((entry) => entry.kind)).toEqual(['user', 'agent', 'user', 'agent']);
    expect(restored?.room?.participants).toHaveLength(2);
    const reconnectedId = fresh.joinParticipant(cwd, roomId, { agent: 'claude', reconnectParticipantId: primaryId });
    expect(reconnectedId).toBe(primaryId);
    await vi.waitFor(() => expect(fresh.get(cwd)?.room?.participants.find((p) => p.id === primaryId)?.status).toBe('ready'));
    expect(fresh.get(cwd)?.room?.writerParticipantId).toBeNull();
    expect(fresh.get(cwd)?.entries).toHaveLength(4);
    await fresh.dispose();

    // Malformed room JSON and structurally corrupt room entries both fall back gracefully to legacy <hash>.json.
    const [roomFile] = readdirSync(roomDir).filter((name) => name.endsWith('.json'));
    writeFileSync(join(roomDir, roomFile!), JSON.stringify({ version: 1, id: roomId, participants: [], entries: [{ kind: 'user' }], entryMeta: [{ entryId: 'e1', authorLabel: 'You', createdAt: 1 }] }), 'utf8');
    const corrupt = new Conversations(() => makeMockHandle('claude').adapter, 1_000, () => records);
    expect(corrupt.get(cwd)).toMatchObject({ id: roomId, agent: 'claude', status: 'ended', entries: [] });
    await corrupt.dispose();

    writeFileSync(join(roomDir, roomFile!), '{corrupt json', 'utf8');
    const fallback = new Conversations(() => makeMockHandle('claude').adapter, 1_000, () => records);
    expect(fallback.get(cwd)).toMatchObject({ id: roomId, agent: 'claude', status: 'ended' });
    await fallback.dispose();
  });

  it('allows clearing persisted queues after restart, keeps mentions targeting disconnected agents, and closes timed-out writable changeMode', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;
    const codexId = conversations.joinParticipant(cwd, roomId, { agent: 'codex' });
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));
    const claude = handles[0]!;
    const codex = handles[1]!;

    // Writable changeMode timeout in a multi-agent room closes the participant so a late ack cannot create two writers.
    claude.setModeImpl = async () => { throw new Error('Claude session mode change timed out'); };
    await expect(conversations.changeMode(cwd, roomId, 'bypassPermissions', claudeId)).rejects.toMatchObject({ status: 502 });
    expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === claudeId)?.status).toBe('ended');
    expect(claude.stopCalls).toBeGreaterThan(0);

    // Reconnect claude; queue mentioning disconnected codex locks onto codex and pauses instead of redirecting to claude.
    conversations.joinParticipant(cwd, roomId, { agent: 'claude', reconnectParticipantId: claudeId });
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === claudeId)?.status).toBe('ready'));
    codex.adapter.emit('connection_error', new Error('gone'));
    conversations.enqueue(cwd, roomId, 'q-mention-disc', '@Codex review this');
    expect(conversations.get(cwd)?.queuePaused).toBe(true);
    expect(handles[2]!.sent.length).toBe(0);

    // Fresh service can remove the persisted queued message and then start a new room.
    const fresh = new Conversations(() => makeMockHandle('claude').adapter, 1_000, () => records);
    expect(fresh.get(cwd)?.queue).toHaveLength(1);
    fresh.removeQueued(cwd, roomId, 'q-mention-disc');
    expect(fresh.get(cwd)?.queue).toEqual([]);
    const nextRoomId = fresh.start(cwd, 'claude', roomId);
    expect(nextRoomId).not.toBe(roomId);
    await fresh.dispose();
  });

  it('persists queue deletions, preserves disconnected targets, and does not lose pending sequences on unrelated stops or mode changes', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;
    const codexId = conversations.joinParticipant(cwd, roomId, { agent: 'codex' });
    const agyId = conversations.joinParticipant(cwd, roomId, { agent: 'antigravity' });
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));
    const claude = handles[0]!;
    const codex = handles[1]!;
    const agy = handles[2]!;

    // Single-agent-style queued deletion persists across restart.
    conversations.send(cwd, roomId, 'Hold busy', { targetParticipantIds: [claudeId] });
    conversations.enqueue(cwd, roomId, 'q-del', 'Delete me', { targetParticipantIds: [claudeId] });
    conversations.removeQueued(cwd, roomId, 'q-del');
    const checkRestart = new Conversations(() => makeMockHandle('claude').adapter, 1_000, () => records);
    expect(checkRestart.get(cwd)?.queue).toEqual([]);
    await checkRestart.dispose();

    finishTurn(claude, 'Done holding');
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));

    // Sequential turn [claude -> codex]; unrelated parallel turn on agy is stopped; codex changes mode while waiting.
    conversations.send(cwd, roomId, 'Seq msg', { targetParticipantIds: [claudeId, codexId], turnMode: 'turns' });
    conversations.send(cwd, roomId, 'Parallel agy', { targetParticipantIds: [agyId] });
    const agyTurnId = conversations.get(cwd)!.room!.participants.find((p) => p.id === agyId)!.turnId!;
    await conversations.stopTurn(cwd, roomId, agyTurnId, agyId);

    let releaseMode!: () => void;
    codex.setModeImpl = () => new Promise<void>((resolve) => { releaseMode = resolve; });
    const modeChange = conversations.changeMode(cwd, roomId, 'read-only', codexId);
    finishTurn(claude, 'Claude seq reply');
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === claudeId)?.status).toBe('ready'));
    // Codex is still changing-model so it must NOT have been skipped.
    expect(codex.sent.length).toBe(0);
    releaseMode();
    await modeChange;
    await vi.waitFor(() => expect(codex.sent.length).toBe(1));
    finishTurn(codex, 'Codex seq reply');
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));

    // Disconnected target pauses queue instead of dropping its message.
    conversations.send(cwd, roomId, 'Busy claude', { targetParticipantIds: [claudeId] });
    conversations.enqueue(cwd, roomId, 'q-disc', 'Wait for codex', { targetParticipantIds: [codexId] });
    codex.adapter.emit('connection_error', new Error('gone'));
    finishTurn(claude, 'Claude finished');
    await vi.waitFor(() => expect(conversations.get(cwd)?.queuePaused).toBe(true));
    expect(conversations.get(cwd)?.queue?.some((item) => item.id === 'q-disc')).toBe(true);
  });

  it('works with fake-acp-agent.mjs for multi-agent join and send', async () => {
    const fake = fileURLToPath(new URL('./fixtures/fake-acp-agent.mjs', import.meta.url));
    const live = new Conversations((agent) => new AcpCliAdapter({
      executable: process.execPath,
      args: [fake, '--profile', join(dirname(fake), 'acp-profiles', agent + '.json')],
      label: agent,
      harness: agent,
      contextSpaceMcp: false,
    }));
    try {
      const roomId = live.start(cwd, 'claude', null);
      await vi.waitFor(() => expect(live.get(cwd)?.status).toBe('ready'), { timeout: 10_000 });
      const claudeId = live.get(cwd)!.room!.participants[0]!.id;
      const codexId = live.joinParticipant(cwd, roomId, { agent: 'codex', role: 'reviewer', contextScope: 'short' });
      await vi.waitFor(() => expect(live.get(cwd)?.room?.participants.find((p) => p.id === codexId)?.status).toBe('ready'), { timeout: 10_000 });
      expect(live.get(cwd)?.room?.participants).toHaveLength(2);
      expect(live.get(cwd)?.room?.writerParticipantId).not.toBe(codexId);

      live.send(cwd, roomId, 'Say hello', { targetParticipantIds: [claudeId, codexId], turnMode: 'turns' });
      await vi.waitFor(() => {
        const snap = live.get(cwd);
        const agentMeta = snap?.room?.entryMeta.filter((_, idx) => snap.entries[idx]?.kind === 'agent') ?? [];
        expect(new Set(agentMeta.map((m) => m.participantId))).toEqual(new Set([claudeId, codexId]));
      }, { timeout: 10_000 });
    } finally {
      await live.dispose();
    }
  });
});
