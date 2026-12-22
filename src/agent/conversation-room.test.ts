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

    const opusWeek = structuredClone(baseRoom);
    opusWeek.participants[0]!.limits!.windows.push({ label: 'Weekly Opus limit', usedPercent: 71, resetsAt: null, status: 'ok' });
    expect(buildRoomRosterNote(opusWeek, 'p1', first.digest).note).toContain('5h ~20%, weekly ~80%, weekly Opus ~70%');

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
    await vi.waitFor(() => {
      expect(claude.sent.length).toBe(2);
      expect(codex.sent.length).toBe(2);
    });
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

    // The second Claude reported first; the newest report of the shared account outlives the agent that sent it.
    const week = (usedPercent: number) => ({ status: 'warning' as const, resetsAt: null, windows: [{ label: 'Weekly limit', usedPercent, resetsAt: null, status: 'warning' as const }] });
    handles[3]!.adapter.emit('limits', week(20));
    await new Promise((resolve) => setTimeout(resolve, 5));
    claude.adapter.emit('limits', week(91));
    // Removing actively working Claude cancels its turn AND calls stop().
    await conversations.removeParticipant(cwd, roomId, claudeId);
    expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === claude2Id)?.limits?.windows[0]?.usedPercent).toBe(91);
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

  it('tells an agent that was not asked where the files in a message are, even one without words', () => {
    const file = { id: 'a'.repeat(32), name: 'shot.png', size: 9, picture: 'image/png' as const };
    const entries = [
      { kind: 'user' as const, text: 'Look at this', files: [file] },
      { kind: 'user' as const, text: '', files: [file] },
    ];
    const meta = [
      { entryId: 'e1', authorLabel: 'You', createdAt: 1 },
      { entryId: 'e2', authorLabel: 'You', createdAt: 2 },
    ];
    const { note, batchEntryIds } = buildRoomDeltaNote(entries, meta, new Set(), 'p2', 'current', 12_000, undefined, false, cwd);
    const files = `(files: ${join(cwd, '.contextspace', 'chat-files', file.id, 'shot.png')})`;
    expect(note).toContain(`[You]: Look at this ${files}`);
    expect(note).toContain(`[You]: ${files}`);
    expect(batchEntryIds).toEqual(['e1', 'e2']);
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

  it('gives the Edit Baton back when the only agent in a chat reconnects, so its mode can be changed', async () => {
    const roomId = conversations.start(cwd, 'codex', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const codexId = conversations.get(cwd)!.room!.participants[0]!.id;

    // The connection dropped: ending the agent releases the baton.
    handles[0]!.adapter.emit('connection_error', new Error('gone'));
    expect(conversations.get(cwd)?.room?.writerParticipantId).toBeNull();
    conversations.joinParticipant(cwd, roomId, { agent: 'codex', reconnectParticipantId: codexId });
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    expect(conversations.get(cwd)?.room?.writerParticipantId).toBe(codexId);
    await conversations.changeMode(cwd, roomId, 'agent-full-access', codexId);
    expect(conversations.get(cwd)?.mode?.current).toBe('agent-full-access');

    // The app restarted: the room comes back from its record.
    const fresh = new Conversations(() => makeMockHandle('codex').adapter, 1_000, () => records);
    try {
      expect(fresh.get(cwd)?.status).toBe('ended');
      fresh.joinParticipant(cwd, roomId, { agent: 'codex', reconnectParticipantId: codexId });
      await vi.waitFor(() => expect(fresh.get(cwd)?.status).toBe('ready'));
      expect(fresh.get(cwd)?.room?.writerParticipantId).toBe(codexId);
      await fresh.changeMode(cwd, roomId, 'agent-full-access', codexId);
      expect(fresh.get(cwd)?.mode?.current).toBe('agent-full-access');
    } finally {
      await fresh.dispose();
    }
  });

  it('keeps the history when a power cut damaged the pointer file, and never fails to load', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    conversations.send(cwd, roomId, 'Remember this');
    finishTurn(handles[0]!, 'Remembered');
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;
    await conversations.dispose();

    const pointer = join(records, readdirSync(records).find((name) => name.endsWith('.json'))!);
    writeFileSync(pointer, Buffer.alloc(80));
    const restored = new Conversations(() => makeMockHandle('claude').adapter, 1_000, () => records);
    expect(restored.get(cwd)?.entries.map((entry) => entry.kind)).toEqual(['user', 'agent']);
    restored.joinParticipant(cwd, roomId, { agent: 'claude', reconnectParticipantId: claudeId });
    await vi.waitFor(() => expect(restored.get(cwd)?.status).toBe('ready'));
    await restored.dispose();

    // With both files damaged there is nothing to restore, but a new conversation can start.
    writeFileSync(pointer, Buffer.alloc(80));
    writeFileSync(join(records, 'rooms', readdirSync(join(records, 'rooms')).find((name) => name.endsWith('.json'))!), Buffer.alloc(80));
    const empty = new Conversations(() => makeMockHandle('claude').adapter, 1_000, () => records);
    expect(empty.get(cwd)).toBeNull();
    empty.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(empty.get(cwd)?.status).toBe('ready'));
    await empty.dispose();
  });

  it('passes the Edit Baton to the agent the user switches to an editing mode, straight into that mode', async () => {
    const roomId = conversations.start(cwd, 'codex', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const codexId = conversations.get(cwd)!.room!.participants[0]!.id;
    const claudeId = conversations.joinParticipant(cwd, roomId, { agent: 'claude' });
    const room = () => conversations.get(cwd)!.room!;
    const modeOf = (id: string) => room().participants.find((p) => p.id === id)?.mode?.current;
    await vi.waitFor(() => expect(room().participants.every((p) => p.status === 'ready')).toBe(true));
    const codex = handles[0]!;
    const claude = handles[1]!;

    // Not without the user's say, and not while the holder is working.
    await expect(conversations.changeMode(cwd, roomId, 'bypassPermissions', claudeId)).rejects.toMatchObject({ status: 409 });
    conversations.send(cwd, roomId, 'Edit this', { targetParticipantIds: [codexId] });
    await expect(conversations.changeMode(cwd, roomId, 'bypassPermissions', claudeId, true)).rejects.toMatchObject({ status: 409 });
    expect(room().writerParticipantId).toBe(codexId);
    expect(claude.setModeCalls).toEqual([]);
    finishTurn(codex, 'Done');
    await vi.waitFor(() => expect(room().participants.every((p) => p.status === 'ready')).toBe(true));

    // The holder keeps the baton when it cannot be made read-only.
    codex.setModeImpl = async () => { throw new Error('revoke failed'); };
    await expect(conversations.changeMode(cwd, roomId, 'bypassPermissions', claudeId, true)).rejects.toMatchObject({ status: 502 });
    expect(room().writerParticipantId).toBe(codexId);
    expect(claude.setModeCalls).toEqual([]);
    codex.setModeImpl = undefined;

    await conversations.changeMode(cwd, roomId, 'bypassPermissions', claudeId, true);
    expect(room().writerParticipantId).toBe(claudeId);
    expect(modeOf(codexId)).toBe('read-only');
    expect(claude.setModeCalls).toEqual(['bypassPermissions']);
    expect(modeOf(claudeId)).toBe('bypassPermissions');

    // A mode that cannot edit leaves the baton where it is.
    await conversations.changeMode(cwd, roomId, 'read-only', codexId, true);
    expect(room().writerParticipantId).toBe(claudeId);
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
    const claude = handleFor('claude');
    const codex = handleFor('codex');
    const agy = handleFor('antigravity');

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

  it('advances sequential turns past a failing peer, deduplicates identical streamed error text, and still cancels on stopTurn', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;
    const codexId = conversations.joinParticipant(cwd, roomId, { agent: 'codex' });
    const agyId = conversations.joinParticipant(cwd, roomId, { agent: 'antigravity' });
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));
    const claude = handleFor('claude');
    const codex = handleFor('codex');
    const agy = handleFor('antigravity');

    // Reject codex.send after emitting matching streamed text + error + turn_failed.
    vi.spyOn(codex.adapter, 'send').mockImplementation((text, notes) => new Promise<void>((_, reject) => {
      codex.sent.push({ text, notes, resolve: () => undefined });
      queueMicrotask(() => {
        const msg = 'You hit your usage limit.';
        codex.adapter.emit('message', msg);
        codex.adapter.emit('error', new Error(`Codex failed: ${msg}`));
        codex.adapter.emit('turn_failed');
        reject(new Error(`Codex failed: ${msg}`));
      });
    }));

    conversations.send(cwd, roomId, 'Hi all', { targetParticipantIds: [claudeId, codexId, agyId], turnMode: 'turns' });
    await vi.waitFor(() => expect(claude.sent.length).toBe(1));
    finishTurn(claude, 'Claude says hi');

    await vi.waitFor(() => expect(codex.sent.length).toBe(1));
    await vi.waitFor(() => expect(agy.sent.length).toBe(1));
    finishTurn(agy, 'Antigravity says hi');
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));

    const snap = conversations.get(cwd)!;
    const codexEntries = snap.entries.filter((_, idx) => snap.room?.entryMeta[idx]?.participantId === codexId);
    expect(codexEntries.filter((entry) => entry.kind === 'agent' && entry.text.includes('usage limit'))).toHaveLength(0);
    expect(codexEntries.filter((entry) => entry.kind === 'notice' && entry.text.includes('Codex failed: You hit your usage limit.'))).toHaveLength(1);
    expect(snap.entries.some((entry) => entry.kind === 'agent' && entry.text === 'Claude says hi')).toBe(true);
    expect(snap.entries.some((entry) => entry.kind === 'agent' && entry.text === 'Antigravity says hi')).toBe(true);

    // Calling stopTurn during a sequence still cancels remaining peers.
    conversations.send(cwd, roomId, 'Stop mid-seq', { targetParticipantIds: [claudeId, agyId], turnMode: 'turns' });
    await vi.waitFor(() => expect(claude.sent.length).toBe(2));
    const claudeTurnId = conversations.get(cwd)!.room!.participants.find((p) => p.id === claudeId)!.turnId!;
    await conversations.stopTurn(cwd, roomId, claudeTurnId, claudeId);
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));
    expect(agy.sent.length).toBe(1);
  });

  it('persists custom turn order for @all and switches active speaker mid-sequence', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;
    const codexId = conversations.joinParticipant(cwd, roomId, { agent: 'codex' });
    const agyId = conversations.joinParticipant(cwd, roomId, { agent: 'antigravity' });
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));
    const claude = handleFor('claude');
    const codex = handleFor('codex');
    const agy = handleFor('antigravity');

    // Reorder so Antigravity answers first for @all in turns mode.
    conversations.setTurnOrder(cwd, roomId, [agyId, claudeId, codexId]);
    expect(conversations.get(cwd)?.room?.turnOrder).toEqual([agyId, claudeId, codexId]);
    conversations.send(cwd, roomId, '@all hello');
    await vi.waitFor(() => expect(agy.sent.length).toBe(1));
    expect(claude.sent.length).toBe(0);
    expect(codex.sent.length).toBe(0);
    finishTurn(agy, 'Antigravity first');
    await vi.waitFor(() => expect(claude.sent.length).toBe(1));
    finishTurn(claude, 'Claude second');
    await vi.waitFor(() => expect(codex.sent.length).toBe(1));
    finishTurn(codex, 'Codex third');
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));

    // Start [claude -> codex -> agy], then switch directly from claude to agy mid-turn.
    conversations.send(cwd, roomId, 'Deep review', { targetParticipantIds: [claudeId, codexId, agyId], turnMode: 'turns' });
    await vi.waitFor(() => expect(claude.sent.length).toBe(2));
    const initialSeq = conversations.get(cwd)!.room!.turnSequence!;
    expect(initialSeq).toMatchObject({
      activeParticipantId: claudeId,
      remainingParticipantIds: [codexId, agyId],
    });

    await conversations.switchSequenceTurn(cwd, roomId, agyId, {
      sequenceId: initialSeq.sequenceId,
      activeParticipantId: initialSeq.activeParticipantId,
      activeTurnId: initialSeq.activeTurnId,
    });
    expect(claude.cancelCalls).toBe(1);
    await vi.waitFor(() => expect(agy.sent.length).toBe(2));
    expect(conversations.get(cwd)?.room?.turnSequence).toMatchObject({
      activeParticipantId: agyId,
      remainingParticipantIds: [codexId],
    });
    finishTurn(agy, 'Antigravity jumped in');
    await vi.waitFor(() => expect(codex.sent.length).toBe(2));
    finishTurn(codex, 'Codex wrapped up');
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));
    expect(conversations.get(cwd)?.room?.turnSequence).toBeNull();
  });

  it('focuses newly joined participants, caches observed config, and applies requested model and effort', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));

    const codexId = conversations.joinParticipant(cwd, roomId, { agent: 'codex' });
    expect(conversations.get(cwd)?.room?.focusedParticipantId).toBe(codexId);
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === codexId)?.status).toBe('ready'));

    const cached = conversations.getKnownAgentConfig('codex');
    expect(cached?.model?.options.map((o) => o.value)).toEqual(['default', 'fast']);
    expect(cached?.effort?.options.map((o) => o.value)).toEqual(['low', 'medium', 'high']);

    const codex2Id = conversations.joinParticipant(cwd, roomId, {
      agent: 'codex',
      model: 'fast',
      effort: 'high',
    });
    expect(conversations.get(cwd)?.room?.focusedParticipantId).toBe(codex2Id);
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === codex2Id)?.status).toBe('ready'));
    const codex2Handle = handles[2]!;
    expect(codex2Handle.adapter.setConfigOption).toHaveBeenCalledWith('model', 'fast');
    expect(codex2Handle.adapter.setConfigOption).toHaveBeenCalledWith('effort', 'high');
  });

  it('prevents double-advance on failed cancelTurn, handles disconnect+reconnect, guards stale switches, respects Stop precedence, orders typed/queued @all, deduplicates interleaved errors, refreshes config cache, and freezes reply model labels', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;
    const codexId = conversations.joinParticipant(cwd, roomId, { agent: 'codex' });
    const agyId = conversations.joinParticipant(cwd, roomId, { agent: 'antigravity' });
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));
    const claude = handleFor('claude');
    const codex = handleFor('codex');
    const agy = handleFor('antigravity');

    // 1. Freeze historical reply model label across model change, and refresh knownAgentConfig (clearing effort when omitted).
    conversations.send(cwd, roomId, 'Before model change', { targetParticipantIds: [claudeId] });
    await vi.waitFor(() => expect(claude.sent.length).toBe(1));
    finishTurn(claude, 'Reply on default model');
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === claudeId)?.status).toBe('ready'));
    const beforeMeta = conversations.get(cwd)!.room!.entryMeta.find((_, idx) => conversations.get(cwd)!.entries[idx]?.kind === 'agent')!;
    expect(beforeMeta.authorModelLabel).toBe('Default Model');

    vi.spyOn(claude.adapter, 'setConfigOption').mockImplementationOnce(async () => {
      claude.adapter.emit('config', [
        {
          id: 'model',
          category: 'model',
          type: 'select',
          name: 'Model',
          currentValue: 'fast',
          options: [
            { value: 'default', name: 'Default Model' },
            { value: 'fast', name: 'Fast Model' },
          ],
        },
      ]);
    });
    await conversations.changeModel(cwd, roomId, 'fast', claudeId);
    expect(conversations.getKnownAgentConfig('claude')?.model?.current).toBe('fast');
    expect(conversations.getKnownAgentConfig('claude')?.effort).toBeUndefined();
    const afterMeta = conversations.get(cwd)!.room!.entryMeta.find((m) => m.entryId === beforeMeta.entryId)!;
    expect(afterMeta.authorModelLabel).toBe('Default Model');

    // 2. Typed @all (direct and queued) respects room.turnOrder, while explicit @Codex @Claude preserves typed order.
    conversations.setTurnOrder(cwd, roomId, [agyId, codexId, claudeId]);
    conversations.send(cwd, roomId, '@all ordered');
    await vi.waitFor(() => expect(agy.sent.length).toBe(1));
    expect(codex.sent.length).toBe(0);
    expect(claude.sent.length).toBe(1);
    conversations.enqueue(cwd, roomId, 'q-all-order', '@all queued');
    finishTurn(agy, 'Agy 1');
    await vi.waitFor(() => expect(codex.sent.length).toBe(1));
    finishTurn(codex, 'Codex 1');
    await vi.waitFor(() => expect(claude.sent.length).toBe(2));
    finishTurn(claude, 'Claude 1');
    await vi.waitFor(() => expect(agy.sent.length).toBe(2));
    finishTurn(agy, 'Agy queued');
    await vi.waitFor(() => expect(codex.sent.length).toBe(2));
    finishTurn(codex, 'Codex queued');
    await vi.waitFor(() => expect(claude.sent.length).toBe(3));
    finishTurn(claude, 'Claude queued');
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));

    conversations.send(cwd, roomId, '@Codex @Claude explicit pair');
    await vi.waitFor(() => expect(codex.sent.length).toBe(3));
    expect(claude.sent.length).toBe(3);
    finishTurn(codex, 'Codex first');
    await vi.waitFor(() => expect(claude.sent.length).toBe(4));
    finishTurn(claude, 'Claude second');
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));

    // 3. Interleaved error deduplication: Codex streams error -> Claude replies -> Codex emits matching error event.
    conversations.send(cwd, roomId, 'Parallel err', { targetParticipantIds: [codexId, claudeId], turnMode: 'parallel' });
    await vi.waitFor(() => {
      expect(codex.sent.length).toBe(4);
      expect(claude.sent.length).toBe(5);
    });
    const interleavedMsg = 'Quota exceeded interleaved.';
    codex.adapter.emit('message', interleavedMsg);
    claude.adapter.emit('message', 'Claude reply between');
    codex.adapter.emit('error', new Error(`Codex failed: ${interleavedMsg}`));
    codex.adapter.emit('turn_failed');
    codex.sent.at(-1)?.resolve();
    finishTurn(claude, undefined);
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));
    const codexInterleaved = conversations.get(cwd)!.entries.filter((_, idx) => conversations.get(cwd)!.room?.entryMeta[idx]?.participantId === codexId);
    expect(codexInterleaved.filter((entry) => entry.kind === 'agent' && entry.text.includes(interleavedMsg))).toHaveLength(0);
    expect(codexInterleaved.filter((entry) => entry.kind === 'notice' && entry.text.includes(interleavedMsg))).toHaveLength(1);

    // 4. Stale switchSequenceTurn rejects with 409 without cancelling the active speaker.
    conversations.send(cwd, roomId, 'Seq guard', { targetParticipantIds: [claudeId, codexId, agyId], turnMode: 'turns' });
    await vi.waitFor(() => expect(claude.sent.length).toBe(6));
    const seqSnap = conversations.get(cwd)!.room!.turnSequence!;
    await expect(
      conversations.switchSequenceTurn(cwd, roomId, agyId, {
        sequenceId: 'wrong-seq',
        activeParticipantId: claudeId,
        activeTurnId: seqSnap.activeTurnId,
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(claude.cancelCalls).toBe(0);

    // 5. Explicit Stop during an in-flight preserving switch cancels the remaining sequence.
    let releaseCancel!: () => void;
    vi.spyOn(claude.adapter, 'cancelTurn').mockImplementationOnce(() => new Promise<void>((resolve) => {
      claude.cancelCalls += 1;
      releaseCancel = resolve;
    }));
    const switchPromise = conversations.switchSequenceTurn(cwd, roomId, agyId, {
      sequenceId: seqSnap.sequenceId,
      activeParticipantId: claudeId,
      activeTurnId: seqSnap.activeTurnId,
    });
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === claudeId)?.status).toBe('stopping'));
    await conversations.stopTurn(cwd, roomId, seqSnap.activeTurnId!, claudeId);
    releaseCancel();
    claude.sent.at(-1)?.resolve();
    await switchPromise;
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));
    expect(conversations.get(cwd)?.room?.turnSequence).toBeNull();
    expect(agy.sent.length).toBe(2);

    // 6. Failed cancelTurn during preserving switch + late original send() settlement never double-advances.
    conversations.send(cwd, roomId, 'Double advance check', { targetParticipantIds: [claudeId, codexId, agyId], turnMode: 'turns' });
    await vi.waitFor(() => expect(claude.sent.length).toBe(7));
    const seq2 = conversations.get(cwd)!.room!.turnSequence!;
    const lateClaudeSend = claude.sent.at(-1)!;
    vi.spyOn(claude.adapter, 'cancelTurn').mockImplementationOnce(async () => {
      claude.cancelCalls += 1;
      throw new Error('cancel boom');
    });
    vi.spyOn(claude.adapter, 'stop').mockImplementationOnce(async () => {
      claude.stopCalls += 1;
    });
    await conversations.switchSequenceTurn(cwd, roomId, codexId, {
      sequenceId: seq2.sequenceId,
      activeParticipantId: claudeId,
      activeTurnId: seq2.activeTurnId,
    });
    await vi.waitFor(() => expect(codex.sent.length).toBe(5));
    // Now settle the late Claude send: Antigravity MUST NOT start alongside Codex!
    lateClaudeSend.resolve();
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(agy.sent.length).toBe(2);
    expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === agyId)?.status).toBe('ready');

    // 7. Disconnect during active sequence followed by immediate reconnect advances cleanly to Antigravity instead of stalling.
    codex.adapter.emit('connection_error', new Error('dropped'));
    conversations.joinParticipant(cwd, roomId, { agent: 'codex', reconnectParticipantId: codexId });
    await vi.waitFor(() => expect(agy.sent.length).toBe(3));
    finishTurn(agy, 'Agy took over after reconnect');
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === agyId)?.status).toBe('ready'));
    expect(conversations.get(cwd)?.room?.turnSequence).toBeNull();
  });

  it('defers advancement while stopping, protects replacement adapters on stop timeout, survives write failure on stop, publishes cleared busy speakers, merges split interleaved errors, and keeps explicit mention order on setTurnOrder', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;
    const codexId = conversations.joinParticipant(cwd, roomId, { agent: 'codex' });
    const agyId = conversations.joinParticipant(cwd, roomId, { agent: 'antigravity' });
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));
    const claude = handleFor('claude');
    const codex = handleFor('codex');
    const agy = handleFor('antigravity');

    // 1. send() settling before cancelTurn() resolves during preserving switch does NOT advance before explicit Stop cancels.
    conversations.send(cwd, roomId, 'Stop race', { targetParticipantIds: [claudeId, codexId, agyId], turnMode: 'turns' });
    await vi.waitFor(() => expect(claude.sent.length).toBe(1));
    const seq1 = conversations.get(cwd)!.room!.turnSequence!;
    let releaseCancel1!: () => void;
    vi.spyOn(claude.adapter, 'cancelTurn').mockImplementationOnce(() => new Promise<void>((resolve) => {
      claude.cancelCalls += 1;
      releaseCancel1 = resolve;
    }));
    const switch1 = conversations.switchSequenceTurn(cwd, roomId, agyId, {
      sequenceId: seq1.sequenceId,
      activeParticipantId: seq1.activeParticipantId,
      activeTurnId: seq1.activeTurnId,
    });
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === claudeId)?.status).toBe('stopping'));
    // Original send settles while cancelTurn is still hanging.
    claude.sent.at(-1)?.resolve();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(agy.sent.length).toBe(0);
    await conversations.stopTurn(cwd, roomId, seq1.activeTurnId!, claudeId);
    releaseCancel1();
    await switch1;
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));
    expect(conversations.get(cwd)?.room?.turnSequence).toBeNull();
    expect(agy.sent.length).toBe(0);

    // 2. Deliberate individual mentions keep their order even when setTurnOrder runs mid-sequence.
    conversations.send(cwd, roomId, '@Claude @Antigravity @Codex keep order');
    await vi.waitFor(() => expect(claude.sent.length).toBe(2));
    conversations.setTurnOrder(cwd, roomId, [codexId, agyId, claudeId]);
    finishTurn(claude, 'Claude done');
    await vi.waitFor(() => expect(agy.sent.length).toBe(1));
    expect(codex.sent.length).toBe(0);
    finishTurn(agy, 'Agy second');
    await vi.waitFor(() => expect(codex.sent.length).toBe(1));
    finishTurn(codex, 'Codex third');
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));

    // 3. Split interleaved error chunks collapse into one notice without shifting another participant's tool activity index.
    conversations.send(cwd, roomId, 'Split error', { targetParticipantIds: [claudeId, codexId], turnMode: 'parallel' });
    await vi.waitFor(() => {
      expect(claude.sent.length).toBe(3);
      expect(codex.sent.length).toBe(2);
    });
    claude.adapter.emit('message', 'Quota ');
    // The step's clock starts when it runs, not while it waits, and stops when it ends.
    const clock = vi.spyOn(Date, 'now');
    clock.mockReturnValue(1_000);
    codex.adapter.emit('activity', { id: 'tool-1', title: 'Read src/a.ts', status: 'pending', paths: ['src/a.ts'], kind: 'read' });
    clock.mockReturnValue(5_000);
    codex.adapter.emit('activity', { id: 'tool-1', title: 'Read src/a.ts', status: 'in_progress', paths: ['src/a.ts'], kind: 'read' });
    clock.mockRestore();
    codex.adapter.emit('message', 'Codex between');
    claude.adapter.emit('message', 'exceeded.');
    claude.adapter.emit('error', new Error('Claude failed: Quota exceeded.'));
    claude.adapter.emit('turn_failed');
    claude.sent.at(-1)?.resolve();
    const ended = vi.spyOn(Date, 'now').mockReturnValue(9_000);
    codex.adapter.emit('activity', { id: 'tool-1', title: 'Read src/a.ts', status: 'completed', paths: ['src/a.ts'], kind: 'read' });
    ended.mockRestore();
    finishTurn(codex, undefined);
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));
    const entriesAfterSplit = conversations.get(cwd)!.entries;
    const claudeSplit = entriesAfterSplit.filter((_, idx) => conversations.get(cwd)!.room?.entryMeta[idx]?.participantId === claudeId);
    expect(claudeSplit.filter((e) => e.kind === 'agent' && (e.text.includes('Quota') || e.text.includes('exceeded')))).toHaveLength(0);
    expect(claudeSplit.filter((e) => e.kind === 'notice' && e.text.includes('Quota exceeded.'))).toHaveLength(1);
    const codexToolEntries = entriesAfterSplit.filter((e) => e.kind === 'activity' && e.id === 'tool-1');
    expect(codexToolEntries).toHaveLength(1);
    expect(codexToolEntries[0]).toMatchObject({ kind: 'activity', id: 'tool-1', status: 'completed', startedAt: 5_000, endedAt: 9_000 });

    // 4. Next participant changing-model publishes cleared activeParticipantId/activeTurnId so switchSequenceTurn succeeds.
    conversations.send(cwd, roomId, 'Busy next', { targetParticipantIds: [claudeId, codexId, agyId], turnMode: 'turns' });
    await vi.waitFor(() => expect(claude.sent.length).toBe(4));
    let releaseModel!: () => void;
    vi.spyOn(codex.adapter, 'setConfigOption').mockImplementationOnce(() => new Promise<void>((resolve) => {
      releaseModel = resolve;
    }));
    const modelPromise = conversations.changeModel(cwd, roomId, 'fast', codexId);
    finishTurn(claude, 'Claude finished before busy codex');
    await vi.waitFor(() => {
      const seq = conversations.get(cwd)?.room?.turnSequence;
      expect(seq?.activeParticipantId).toBeNull();
      expect(seq?.activeTurnId).toBeNull();
    });
    const waitingSeq = conversations.get(cwd)!.room!.turnSequence!;
    await conversations.switchSequenceTurn(cwd, roomId, agyId, {
      sequenceId: waitingSeq.sequenceId,
      activeParticipantId: waitingSeq.activeParticipantId,
      activeTurnId: waitingSeq.activeTurnId,
    });
    await vi.waitFor(() => expect(agy.sent.length).toBe(2));
    finishTurn(agy, 'Agy jumped while codex changed model');
    releaseModel();
    await modelPromise;
    await vi.waitFor(() => expect(codex.sent.length).toBe(3));
    finishTurn(codex, 'Codex ran after model change');
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));

    // 5. Mismatched Stop does not cancel sequence; persistence write failure does not prevent stopTurn or disconnect advance.
    conversations.send(cwd, roomId, 'Write fail stop', { targetParticipantIds: [claudeId, agyId], turnMode: 'turns' });
    await vi.waitFor(() => expect(claude.sent.length).toBe(5));
    const seqWrite = conversations.get(cwd)!.room!.turnSequence!;
    await conversations.stopTurn(cwd, roomId, seqWrite.activeTurnId!, codexId);
    expect(conversations.get(cwd)?.room?.turnSequence?.sequenceId).toBe(seqWrite.sequenceId);
    const writeSpy = vi.spyOn(conversations as unknown as { writeRoomRecord: () => void }, 'writeRoomRecord')
      .mockImplementation(() => { throw new Error('disk full'); });
    const cancelsBefore = claude.cancelCalls;
    await conversations.stopTurn(cwd, roomId, seqWrite.activeTurnId!, claudeId);
    writeSpy.mockRestore();
    expect(claude.cancelCalls).toBe(cancelsBefore + 1);
    expect(conversations.get(cwd)?.room?.turnSequence).toBeNull();

    // Persistence failure inside connection_error still advances the sequence to the next peer.
    conversations.send(cwd, roomId, 'Write fail disconnect', { targetParticipantIds: [claudeId, agyId], turnMode: 'turns' });
    await vi.waitFor(() => expect(claude.sent.length).toBe(6));
    const discWriteSpy = vi.spyOn(conversations as unknown as { writeRoomRecord: () => void }, 'writeRoomRecord')
      .mockImplementation(() => { throw new Error('disk full'); });
    claude.adapter.emit('connection_error', new Error('dropped during write fail'));
    discWriteSpy.mockRestore();
    await vi.waitFor(() => expect(agy.sent.length).toBe(3));
    finishTurn(agy, 'Agy advanced despite write failure');
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === agyId)?.status).toBe('ready'));

    // 6. Reconnect during async stop() shutdown after stopTurn timeout never ends the replacement adapter.
    const timedOutConversations = new Conversations((agent) => {
      const handle = makeMockHandle(agent);
      handles.push(handle);
      return handle.adapter;
    }, 50, () => records);
    const prevHandlesLen = handles.length;
    try {
      const room2 = timedOutConversations.start(cwd + '-timeout', 'claude', null);
      await vi.waitFor(() => expect(timedOutConversations.get(cwd + '-timeout')?.status).toBe('ready'));
      const c2Id = timedOutConversations.get(cwd + '-timeout')!.room!.participants[0]!.id;
      const oldClaude = handles[prevHandlesLen]!;
      timedOutConversations.send(cwd + '-timeout', room2, 'Will time out', { targetParticipantIds: [c2Id] });
      await vi.waitFor(() => expect(oldClaude.sent.length).toBe(1));
      const t2 = timedOutConversations.get(cwd + '-timeout')!.room!.participants[0]!.turnId!;
      vi.spyOn(oldClaude.adapter, 'cancelTurn').mockImplementationOnce(() => new Promise<void>(() => {}));
      let releaseOldStop!: () => void;
      vi.spyOn(oldClaude.adapter, 'stop').mockImplementationOnce(() => new Promise<void>((resolve) => {
        oldClaude.stopCalls += 1;
        releaseOldStop = resolve;
      }));
      const stopPromise = timedOutConversations.stopTurn(cwd + '-timeout', room2, t2, c2Id);
      // Wait until timeout calls closeParticipant and marks participant ended while old stop() is still pending.
      await vi.waitFor(() => expect(timedOutConversations.get(cwd + '-timeout')?.room?.participants[0]?.status).toBe('ended'));
      timedOutConversations.joinParticipant(cwd + '-timeout', room2, { agent: 'claude', reconnectParticipantId: c2Id });
      await vi.waitFor(() => expect(timedOutConversations.get(cwd + '-timeout')?.room?.participants[0]?.status).toBe('ready'));
      const newClaude = handles[prevHandlesLen + 1]!;
      releaseOldStop();
      await stopPromise;
      expect(oldClaude.stopCalls).toBe(1);
      expect(newClaude.stopCalls).toBe(0);
      expect(timedOutConversations.get(cwd + '-timeout')?.room?.participants[0]?.status).toBe('ready');
    } finally {
      await timedOutConversations.dispose();
    }
  });

  it('protects replacement turns during pending preserving-switch stop()', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;
    const codexId = conversations.joinParticipant(cwd, roomId, { agent: 'codex' });
    const agyId = conversations.joinParticipant(cwd, roomId, { agent: 'antigravity' });
    await vi.waitFor(() => {
      const participants = conversations.get(cwd)?.room?.participants ?? [];
      expect(participants.every((p) => p.status === 'ready')).toBe(true);
    });
    const oldClaude = handles.find((h) => h.agent === 'claude')!;
    const agy = handles.find((h) => h.agent === 'antigravity')!;

    conversations.send(cwd, roomId, '@all Coordinate', { turnMode: 'turns' });
    await vi.waitFor(() => expect(oldClaude.sent.length).toBe(1));
    const origSeq = conversations.get(cwd)!.room!.turnSequence!;
    expect(origSeq.activeParticipantId).toBe(claudeId);
    expect(origSeq.activeTurnId).toBeTruthy();

    vi.spyOn(oldClaude.adapter, 'cancelTurn').mockRejectedValueOnce(new Error('cancel failed'));
    let releaseOldStop!: () => void;
    vi.spyOn(oldClaude.adapter, 'stop').mockImplementationOnce(() => new Promise<void>((resolve) => {
      oldClaude.stopCalls += 1;
      releaseOldStop = resolve;
    }));

    const firstSwitch = conversations.switchSequenceTurn(cwd, roomId, codexId, {
      sequenceId: origSeq.sequenceId,
      activeParticipantId: origSeq.activeParticipantId,
      activeTurnId: origSeq.activeTurnId,
    });
    await vi.waitFor(() => {
      expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === claudeId)?.status).toBe('ended');
    });

    const handlesBeforeReconnect = handles.length;
    conversations.joinParticipant(cwd, roomId, { agent: 'claude', reconnectParticipantId: claudeId });
    await vi.waitFor(() => {
      expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === claudeId)?.status).toBe('ready');
    });
    const newClaude = handles[handlesBeforeReconnect]!;
    expect(newClaude.agent).toBe('claude');

    conversations.send(cwd, roomId, 'Replacement direct turn', { targetParticipantIds: [claudeId] });
    await vi.waitFor(() => expect(newClaude.sent.length).toBe(1));
    const newTurnId = conversations.get(cwd)!.room!.participants.find((p) => p.id === claudeId)!.turnId!;
    expect(newTurnId).not.toBe(origSeq.activeTurnId);

    // A second switch using the original sequence snapshot must not cancel the replacement turn.
    await conversations.switchSequenceTurn(cwd, roomId, agyId, {
      sequenceId: origSeq.sequenceId,
      activeParticipantId: origSeq.activeParticipantId,
      activeTurnId: origSeq.activeTurnId,
    });
    expect(newClaude.cancelCalls).toBe(0);
    expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === claudeId)?.status).toBe('working');

    // Explicitly stopping the replacement turn must not clear the original pending sequence.
    await conversations.stopTurn(cwd, roomId, newTurnId, claudeId);
    expect(newClaude.cancelCalls).toBe(1);
    expect(conversations.get(cwd)?.room?.turnSequence?.sequenceId).toBe(origSeq.sequenceId);

    releaseOldStop();
    await firstSwitch;
    await vi.waitFor(() => expect(agy.sent.length).toBe(1));
    finishTurn(agy, 'Agy took over after old stop resolved');
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === agyId)?.status).toBe('ready'));
  });

  it('survives writeRoomRecord failure when disconnect releases a queued message for a surviving peer', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;
    const codexId = conversations.joinParticipant(cwd, roomId, { agent: 'codex' });
    await vi.waitFor(() => {
      expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === codexId)?.status).toBe('ready');
    });
    const claude = handles.find((h) => h.agent === 'claude')!;
    const codex = handles.find((h) => h.agent === 'codex')!;

    conversations.send(cwd, roomId, 'Claude working', { targetParticipantIds: [claudeId] });
    await vi.waitFor(() => expect(claude.sent.length).toBe(1));
    conversations.enqueue(cwd, roomId, 'q-codex', 'Surviving peer message', { targetParticipantIds: [codexId] });
    expect(conversations.get(cwd)?.queue).toHaveLength(1);

    const writeSpy = vi.spyOn(conversations as unknown as { writeRoomRecord: () => void }, 'writeRoomRecord')
      .mockImplementation(() => { throw new Error('disk full'); });
    try {
      expect(() => {
        claude.adapter.emit('connection_error', new Error('claude dropped'));
      }).not.toThrow();
    } finally {
      writeSpy.mockRestore();
    }

    await vi.waitFor(() => expect(codex.sent.length).toBe(1));
    expect(codex.sent[0]!.text).toBe('Surviving peer message');
    const snap = conversations.get(cwd)!;
    expect(snap.queue).toHaveLength(0);
    expect(snap.queuePaused).toBe(false);
    expect(snap.entries.some((e) => e.kind === 'notice' && e.text.includes("Couldn't save conversation state: disk full"))).toBe(true);
    finishTurn(codex, 'Codex handled queued message');
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === codexId)?.status).toBe('ready'));
  });

  it('uses splice-adjusted replyStart when replacing Antigravity quota replies after interleaved split errors', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;
    const agyId = conversations.joinParticipant(cwd, roomId, { agent: 'antigravity' });
    await vi.waitFor(() => {
      expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === agyId)?.status).toBe('ready');
    });
    const claude = handles.find((h) => h.agent === 'claude')!;
    const agy = handles.find((h) => h.agent === 'antigravity')!;

    // Stagger turns so Antigravity's initial replyStart sits between Claude's two split fragments.
    conversations.send(cwd, roomId, 'Claude starts first', { targetParticipantIds: [claudeId] });
    await vi.waitFor(() => expect(claude.sent.length).toBe(1));
    claude.adapter.emit('message', 'Rate ');

    conversations.send(cwd, roomId, 'Agy checks quota', { targetParticipantIds: [agyId] });
    await vi.waitFor(() => expect(agy.sent.length).toBe(1));
    agy.adapter.emit('message', 'Individual quota reached');

    // Claude's second fragment is a separate entry after Agy; splicing both shifts Agy left below its initial replyStart.
    claude.adapter.emit('message', 'limit exceeded');
    claude.adapter.emit('error', new Error('Rate limit exceeded'));
    claude.adapter.emit('turn_failed');
    claude.sent.at(-1)?.resolve();
    agy.adapter.emit('reply_complete');
    agy.sent.at(-1)?.resolve();

    await vi.waitFor(() => {
      const participants = conversations.get(cwd)?.room?.participants ?? [];
      expect(participants.every((p) => p.status === 'ready')).toBe(true);
    });
    const snap = conversations.get(cwd)!;
    const agyEntries = snap.entries.filter((_, idx) => snap.room?.entryMeta[idx]?.participantId === agyId);
    expect(agyEntries.filter((e) => e.kind === 'agent')).toHaveLength(0);
    expect(agyEntries.some((e) => e.kind === 'notice' && e.text.toLowerCase().includes('quota'))).toBe(true);
    expect(snap.room?.participants.find((p) => p.id === agyId)?.limits?.status).toBe('reached');
  });

  it('advances a waiting default-order sequence immediately when setTurnOrder puts a ready peer first', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;
    const codexId = conversations.joinParticipant(cwd, roomId, { agent: 'codex' });
    const agyId = conversations.joinParticipant(cwd, roomId, { agent: 'antigravity' });
    await vi.waitFor(() => {
      const participants = conversations.get(cwd)?.room?.participants ?? [];
      expect(participants.every((p) => p.status === 'ready')).toBe(true);
    });
    const claude = handles.find((h) => h.agent === 'claude')!;
    const codex = handles.find((h) => h.agent === 'codex')!;
    const agy = handles.find((h) => h.agent === 'antigravity')!;

    conversations.send(cwd, roomId, '@all Run in order', { turnMode: 'turns' });
    await vi.waitFor(() => expect(claude.sent.length).toBe(1));

    let releaseModel!: () => void;
    vi.spyOn(codex.adapter, 'setConfigOption').mockImplementationOnce(() => new Promise<void>((resolve) => {
      releaseModel = resolve;
    }));
    const modelPromise = conversations.changeModel(cwd, roomId, 'fast', codexId);
    finishTurn(claude, 'Claude done before codex model change');

    await vi.waitFor(() => {
      const seq = conversations.get(cwd)?.room?.turnSequence;
      expect(seq?.activeParticipantId).toBeNull();
      expect(seq?.remainingParticipantIds).toEqual([codexId, agyId]);
    });

    conversations.setTurnOrder(cwd, roomId, [agyId, claudeId, codexId]);
    await vi.waitFor(() => expect(agy.sent.length).toBe(1));
    finishTurn(agy, 'Agy started right after reorder');
    releaseModel();
    await modelPromise;
    await vi.waitFor(() => expect(codex.sent.length).toBe(1));
    finishTurn(codex, 'Codex finished after model change');
    await vi.waitFor(() => {
      const participants = conversations.get(cwd)?.room?.participants ?? [];
      expect(participants.every((p) => p.status === 'ready')).toBe(true);
    });
  });

  it('does not let a pending switch from an old room overwrite a replacement conversation record', async () => {
    const room1 = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;
    const codexId = conversations.joinParticipant(cwd, room1, { agent: 'codex' });
    conversations.joinParticipant(cwd, room1, { agent: 'antigravity' });
    await vi.waitFor(() => {
      const participants = conversations.get(cwd)?.room?.participants ?? [];
      expect(participants.every((p) => p.status === 'ready')).toBe(true);
    });
    const oldClaude = handles.find((h) => h.agent === 'claude')!;
    const oldCodex = handles.find((h) => h.agent === 'codex')!;

    conversations.send(cwd, room1, '@all Old room sequence', { turnMode: 'turns' });
    await vi.waitFor(() => expect(oldClaude.sent.length).toBe(1));
    const origSeq = conversations.get(cwd)!.room!.turnSequence!;

    vi.spyOn(oldClaude.adapter, 'cancelTurn').mockRejectedValueOnce(new Error('cancel failed'));
    let releaseOldStop!: () => void;
    vi.spyOn(oldClaude.adapter, 'stop').mockImplementationOnce(() => new Promise<void>((resolve) => {
      oldClaude.stopCalls += 1;
      releaseOldStop = resolve;
    }));

    const switchPromise = conversations.switchSequenceTurn(cwd, room1, codexId, {
      sequenceId: origSeq.sequenceId,
      activeParticipantId: claudeId,
      activeTurnId: origSeq.activeTurnId,
    });
    try {
      await vi.waitFor(() => {
        expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === claudeId)?.status).toBe('ended');
      });

      // Reconnect before replacing so room2 finishes connecting and writes its record before oldClaude.stop() resolves.
      conversations.joinParticipant(cwd, room1, { agent: 'claude', reconnectParticipantId: claudeId });
      await vi.waitFor(() => {
        expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === claudeId)?.status).toBe('ready');
      });

      const room2 = conversations.start(cwd, 'claude', room1);
      await vi.waitFor(() => {
        expect(conversations.get(cwd)?.id).toBe(room2);
        expect(conversations.get(cwd)?.status).toBe('ready');
      });

      releaseOldStop();
      await switchPromise;

      expect(conversations.get(cwd)?.id).toBe(room2);
      expect(oldCodex.sent).toHaveLength(0);
      const roomDir = join(records, 'rooms');
      const [roomFile] = readdirSync(roomDir).filter((name) => name.endsWith('.json'));
      const persisted = JSON.parse(readFileSync(join(roomDir, roomFile!), 'utf8')) as { id: string };
      expect(persisted.id).toBe(room2);
    } finally {
      releaseOldStop?.();
    }
  });

  it('guards timed-out writable changeMode shutdown against ending a reconnected participant or overwriting a replacement conversation', async () => {
    const room1 = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;
    conversations.joinParticipant(cwd, room1, { agent: 'codex' });
    await vi.waitFor(() => {
      const participants = conversations.get(cwd)?.room?.participants ?? [];
      expect(participants.every((p) => p.status === 'ready')).toBe(true);
    });
    const oldClaude = handles.find((h) => h.agent === 'claude')!;
    vi.spyOn(oldClaude.adapter, 'setMode').mockRejectedValueOnce(new Error('timed out'));
    let releaseOldStop!: () => void;
    vi.spyOn(oldClaude.adapter, 'stop').mockImplementationOnce(() => new Promise<void>((resolve) => {
      oldClaude.stopCalls += 1;
      releaseOldStop = resolve;
    }));

    const modePromise = conversations.changeMode(cwd, room1, 'bypassPermissions', claudeId).catch(() => undefined);
    try {
      await vi.waitFor(() => {
        expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === claudeId)?.status).toBe('ended');
      });

      conversations.joinParticipant(cwd, room1, { agent: 'claude', reconnectParticipantId: claudeId });
      await vi.waitFor(() => {
        expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === claudeId)?.status).toBe('ready');
      });

      const room2 = conversations.start(cwd, 'claude', room1);
      await vi.waitFor(() => {
        expect(conversations.get(cwd)?.id).toBe(room2);
        expect(conversations.get(cwd)?.status).toBe('ready');
      });

      releaseOldStop();
      await modePromise;

      expect(conversations.get(cwd)?.id).toBe(room2);
      const roomDir = join(records, 'rooms');
      const [roomFile] = readdirSync(roomDir).filter((name) => name.endsWith('.json'));
      const persisted = JSON.parse(readFileSync(join(roomDir, roomFile!), 'utf8')) as { id: string };
      expect(persisted.id).toBe(room2);
    } finally {
      releaseOldStop?.();
    }

    // Same-room reconnect case: late completion of timed-out mode switch must not end the reconnected ready participant.
    const sameRoomCwd = `${cwd}-mode-reconnect`;
    const roomB = conversations.start(sameRoomCwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(sameRoomCwd)?.status).toBe('ready'));
    const cBId = conversations.get(sameRoomCwd)!.room!.participants[0]!.id;
    const handlesBeforeB = handles.length;
    conversations.joinParticipant(sameRoomCwd, roomB, { agent: 'codex' });
    await vi.waitFor(() => {
      const participants = conversations.get(sameRoomCwd)?.room?.participants ?? [];
      expect(participants.every((p) => p.status === 'ready')).toBe(true);
    });
    const oldClaudeB = handles[handlesBeforeB - 1]!;
    vi.spyOn(oldClaudeB.adapter, 'setMode').mockRejectedValueOnce(new Error('timed out'));
    let releaseOldStopB!: () => void;
    vi.spyOn(oldClaudeB.adapter, 'stop').mockImplementationOnce(() => new Promise<void>((resolve) => {
      oldClaudeB.stopCalls += 1;
      releaseOldStopB = resolve;
    }));
    const modePromiseB = conversations.changeMode(sameRoomCwd, roomB, 'bypassPermissions', cBId).catch(() => undefined);
    try {
      await vi.waitFor(() => {
        expect(conversations.get(sameRoomCwd)?.room?.participants.find((p) => p.id === cBId)?.status).toBe('ended');
      });
      conversations.joinParticipant(sameRoomCwd, roomB, { agent: 'claude', reconnectParticipantId: cBId });
      await vi.waitFor(() => {
        expect(conversations.get(sameRoomCwd)?.room?.participants.find((p) => p.id === cBId)?.status).toBe('ready');
      });
      releaseOldStopB();
      await modePromiseB;
      expect(conversations.get(sameRoomCwd)?.room?.participants.find((p) => p.id === cBId)?.status).toBe('ready');
    } finally {
      releaseOldStopB?.();
    }
  });

  it('does not let an idle replacement disconnect prematurely advance the original pending sequence', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;
    const codexId = conversations.joinParticipant(cwd, roomId, { agent: 'codex' });
    conversations.joinParticipant(cwd, roomId, { agent: 'antigravity' });
    await vi.waitFor(() => {
      const participants = conversations.get(cwd)?.room?.participants ?? [];
      expect(participants.every((p) => p.status === 'ready')).toBe(true);
    });
    const oldClaude = handles.find((h) => h.agent === 'claude')!;
    const codex = handles.find((h) => h.agent === 'codex')!;
    const agy = handles.find((h) => h.agent === 'antigravity')!;

    conversations.send(cwd, roomId, '@all Wait for real shutdown', { turnMode: 'turns' });
    await vi.waitFor(() => expect(oldClaude.sent.length).toBe(1));
    const origSeq = conversations.get(cwd)!.room!.turnSequence!;

    vi.spyOn(oldClaude.adapter, 'cancelTurn').mockRejectedValueOnce(new Error('cancel failed'));
    let releaseOldStop!: () => void;
    vi.spyOn(oldClaude.adapter, 'stop').mockImplementationOnce(() => new Promise<void>((resolve) => {
      oldClaude.stopCalls += 1;
      releaseOldStop = resolve;
    }));

    const firstSwitch = conversations.switchSequenceTurn(cwd, roomId, codexId, {
      sequenceId: origSeq.sequenceId,
      activeParticipantId: origSeq.activeParticipantId,
      activeTurnId: origSeq.activeTurnId,
    });
    try {
      await vi.waitFor(() => {
        expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === claudeId)?.status).toBe('ended');
      });

      const handlesBeforeReconnect = handles.length;
      conversations.joinParticipant(cwd, roomId, { agent: 'claude', reconnectParticipantId: claudeId });
      await vi.waitFor(() => {
        expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === claudeId)?.status).toBe('ready');
      });
      const newClaude = handles[handlesBeforeReconnect]!;
      expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === claudeId)?.turnId).toBeUndefined();

      newClaude.adapter.emit('connection_error', new Error('replacement dropped'));
      expect(codex.sent).toHaveLength(0);
      expect(agy.sent).toHaveLength(0);
      expect(conversations.get(cwd)?.room?.turnSequence?.sequenceId).toBe(origSeq.sequenceId);

      releaseOldStop();
      await firstSwitch;
      await vi.waitFor(() => expect(codex.sent).toHaveLength(1));
      finishTurn(codex, 'Codex ran after original shutdown');
      await vi.waitFor(() => expect(agy.sent).toHaveLength(1));
      finishTurn(agy, 'Agy finished');
      await vi.waitFor(() => {
        expect(conversations.get(cwd)?.room?.participants.find((p) => p.agent === 'antigravity')?.status).toBe('ready');
      });
    } finally {
      releaseOldStop?.();
    }
  });

  it('cancels the preserved sequence on sendQueuedNow during an in-flight switch and clears queueAfterStop', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;
    const codexId = conversations.joinParticipant(cwd, roomId, { agent: 'codex' });
    conversations.joinParticipant(cwd, roomId, { agent: 'antigravity' });
    await vi.waitFor(() => {
      const participants = conversations.get(cwd)?.room?.participants ?? [];
      expect(participants.every((p) => p.status === 'ready')).toBe(true);
    });
    const claude = handles.find((h) => h.agent === 'claude')!;
    const codex = handles.find((h) => h.agent === 'codex')!;
    const agy = handles.find((h) => h.agent === 'antigravity')!;

    conversations.send(cwd, roomId, '@all Original sequence', { turnMode: 'turns' });
    await vi.waitFor(() => expect(claude.sent).toHaveLength(1));
    const origSeq = conversations.get(cwd)!.room!.turnSequence!;
    conversations.enqueue(cwd, roomId, 'q-prio', 'Priority now', { targetParticipantIds: [claudeId] });

    let releaseCancel!: () => void;
    vi.spyOn(claude.adapter, 'cancelTurn').mockImplementationOnce(() => new Promise<void>((resolve) => {
      claude.cancelCalls += 1;
      releaseCancel = resolve;
    }));
    const switchPromise = conversations.switchSequenceTurn(cwd, roomId, codexId, {
      sequenceId: origSeq.sequenceId,
      activeParticipantId: origSeq.activeParticipantId,
      activeTurnId: origSeq.activeTurnId,
    });
    try {
      await vi.waitFor(() => {
        expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === claudeId)?.status).toBe('stopping');
      });

      await conversations.sendQueuedNow(cwd, roomId, 'q-prio');
      expect(conversations.get(cwd)?.room?.turnSequence).toBeNull();

      releaseCancel();
      claude.sent[0]!.resolve();
      await switchPromise;

      await vi.waitFor(() => expect(claude.sent).toHaveLength(2));
      expect(claude.sent[1]!.text).toBe('Priority now');
      expect(codex.sent).toHaveLength(0);
      expect(agy.sent).toHaveLength(0);

      conversations.enqueue(cwd, roomId, 'q-later', 'After stop', { targetParticipantIds: [claudeId] });
      const prioTurnId = conversations.get(cwd)!.room!.participants.find((p) => p.id === claudeId)!.turnId!;
      await conversations.stopTurn(cwd, roomId, prioTurnId, claudeId);

      expect(conversations.get(cwd)?.queuePaused).toBe(true);
      expect(claude.sent).toHaveLength(2);
    } finally {
      releaseCancel?.();
    }
  });

  it('rolls back default and sequence order when setTurnOrder persistence fails', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;
    const codexId = conversations.joinParticipant(cwd, roomId, { agent: 'codex' });
    const agyId = conversations.joinParticipant(cwd, roomId, { agent: 'antigravity' });
    await vi.waitFor(() => {
      const participants = conversations.get(cwd)?.room?.participants ?? [];
      expect(participants.every((p) => p.status === 'ready')).toBe(true);
    });
    const claude = handles.find((h) => h.agent === 'claude')!;
    const codex = handles.find((h) => h.agent === 'codex')!;
    const agy = handles.find((h) => h.agent === 'antigravity')!;

    conversations.send(cwd, roomId, '@all Original order', { turnMode: 'turns' });
    await vi.waitFor(() => expect(claude.sent).toHaveLength(1));

    const writeSpy = vi.spyOn(conversations as unknown as { writeRoomRecord: () => void }, 'writeRoomRecord')
      .mockImplementationOnce(() => { throw new Error('disk full'); });
    try {
      expect(() => conversations.setTurnOrder(cwd, roomId, [agyId, claudeId, codexId])).toThrow('disk full');
    } finally {
      writeSpy.mockRestore();
    }

    expect(conversations.get(cwd)?.room?.turnOrder).toEqual([claudeId, codexId, agyId]);
    expect(conversations.get(cwd)?.room?.turnSequence?.remainingParticipantIds).toEqual([codexId, agyId]);

    finishTurn(claude, 'Claude finished');
    await vi.waitFor(() => expect(codex.sent).toHaveLength(1));
    expect(agy.sent).toHaveLength(0);

    finishTurn(codex, 'Codex second');
    await vi.waitFor(() => expect(agy.sent).toHaveLength(1));
    finishTurn(agy, 'Agy third');
    await vi.waitFor(() => {
      const participants = conversations.get(cwd)?.room?.participants ?? [];
      expect(participants.every((p) => p.status === 'ready')).toBe(true);
    });

    const roomDir = join(records, 'rooms');
    const [roomFile] = readdirSync(roomDir).filter((name) => name.endsWith('.json'));
    const persisted = JSON.parse(readFileSync(join(roomDir, roomFile!), 'utf8')) as { turnOrder: string[] };
    expect(persisted.turnOrder[0]).toBe(claudeId);
  });

  it('clears queueAfterStop when a disconnect dispatches the priority message before switch shutdown finishes', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const codexId = conversations.joinParticipant(cwd, roomId, { agent: 'codex' });
    conversations.joinParticipant(cwd, roomId, { agent: 'antigravity' });
    await vi.waitFor(() => {
      const participants = conversations.get(cwd)?.room?.participants ?? [];
      expect(participants.every((p) => p.status === 'ready')).toBe(true);
    });
    const claude = handles.find((h) => h.agent === 'claude')!;
    const codex = handles.find((h) => h.agent === 'codex')!;

    conversations.send(cwd, roomId, '@all Original sequence', { turnMode: 'turns' });
    await vi.waitFor(() => expect(claude.sent).toHaveLength(1));
    const origSeq = conversations.get(cwd)!.room!.turnSequence!;

    conversations.enqueue(cwd, roomId, 'q-prio', 'Priority on codex', { targetParticipantIds: [codexId] });
    conversations.enqueue(cwd, roomId, 'q-second', 'Second queued', { targetParticipantIds: [codexId] });

    let releaseCancel!: () => void;
    vi.spyOn(claude.adapter, 'cancelTurn').mockImplementationOnce(() => new Promise<void>((resolve) => {
      claude.cancelCalls += 1;
      releaseCancel = resolve;
    }));
    const switchPromise = conversations.switchSequenceTurn(cwd, roomId, codexId, {
      sequenceId: origSeq.sequenceId,
      activeParticipantId: origSeq.activeParticipantId,
      activeTurnId: origSeq.activeTurnId,
    });
    try {
      await vi.waitFor(() => {
        expect(conversations.get(cwd)?.room?.participants.find((p) => p.agent === 'claude')?.status).toBe('stopping');
      });

      await conversations.sendQueuedNow(cwd, roomId, 'q-prio');
      claude.adapter.emit('connection_error', new Error('claude dropped'));

      await vi.waitFor(() => expect(codex.sent).toHaveLength(1));
      expect(codex.sent[0]!.text).toBe('Priority on codex');

      releaseCancel();
      claude.sent[0]!.resolve();
      await switchPromise;

      const codexTurnId = conversations.get(cwd)!.room!.participants.find((p) => p.id === codexId)!.turnId!;
      await conversations.stopTurn(cwd, roomId, codexTurnId, codexId);

      expect(conversations.get(cwd)?.queuePaused).toBe(true);
      expect(codex.sent).toHaveLength(1);
    } finally {
      releaseCancel?.();
    }
  });

  it('rolls back queue, pause, hold, and pendingSequence when sendQueuedNow persistence fails', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    conversations.joinParticipant(cwd, roomId, { agent: 'codex' });
    const agyId = conversations.joinParticipant(cwd, roomId, { agent: 'antigravity' });
    await vi.waitFor(() => {
      const participants = conversations.get(cwd)?.room?.participants ?? [];
      expect(participants.every((p) => p.status === 'ready')).toBe(true);
    });
    const claude = handles.find((h) => h.agent === 'claude')!;
    const codex = handles.find((h) => h.agent === 'codex')!;
    const agy = handles.find((h) => h.agent === 'antigravity')!;

    conversations.send(cwd, roomId, '@all Original sequence', { turnMode: 'turns' });
    await vi.waitFor(() => expect(claude.sent).toHaveLength(1));
    const origSeq = conversations.get(cwd)!.room!.turnSequence!;

    conversations.enqueue(cwd, roomId, 'q-a', 'Queued A', { targetParticipantIds: [agyId] });
    conversations.enqueue(cwd, roomId, 'q-b', 'Queued B', { targetParticipantIds: [agyId] });
    conversations.holdQueue(cwd, roomId, 'q-a');

    const writeSpy = vi.spyOn(conversations as unknown as { writeRoomRecord: () => void }, 'writeRoomRecord')
      .mockImplementationOnce(() => { throw new Error('disk full'); });
    try {
      await expect(conversations.sendQueuedNow(cwd, roomId, 'q-b')).rejects.toThrow('disk full');
    } finally {
      writeSpy.mockRestore();
    }

    const snap = conversations.get(cwd)!;
    expect(snap.queue.map((q) => q.id)).toEqual(['q-a', 'q-b']);
    expect(snap.queueHold).toBe('q-a');
    expect(snap.room?.turnSequence?.sequenceId).toBe(origSeq.sequenceId);

    finishTurn(claude, 'Claude done');
    await vi.waitFor(() => expect(codex.sent).toHaveLength(1));
    expect(agy.sent).toHaveLength(0);

    finishTurn(codex, 'Codex done');
    await vi.waitFor(() => expect(agy.sent).toHaveLength(1));
    expect(agy.sent[0]!.text).toBe('@all Original sequence');
    finishTurn(agy, 'Agy done');
  });

  it('does not leak queueAfterStop from sendQueuedNow into an unrelated ordinary Stop on another participant', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const codexId = conversations.joinParticipant(cwd, roomId, { agent: 'codex' });
    conversations.joinParticipant(cwd, roomId, { agent: 'antigravity' });
    await vi.waitFor(() => {
      const participants = conversations.get(cwd)?.room?.participants ?? [];
      expect(participants.every((p) => p.status === 'ready')).toBe(true);
    });
    const claude = handles.find((h) => h.agent === 'claude')!;
    const codex = handles.find((h) => h.agent === 'codex')!;

    conversations.send(cwd, roomId, '@all Original sequence', { turnMode: 'turns' });
    await vi.waitFor(() => expect(claude.sent).toHaveLength(1));
    const origSeq = conversations.get(cwd)!.room!.turnSequence!;
    conversations.enqueue(cwd, roomId, 'q-prio', 'Priority later', { targetParticipantIds: [codexId] });

    let releaseCancel!: () => void;
    vi.spyOn(claude.adapter, 'cancelTurn').mockImplementationOnce(() => new Promise<void>((resolve) => {
      claude.cancelCalls += 1;
      releaseCancel = resolve;
    }));
    const switchPromise = conversations.switchSequenceTurn(cwd, roomId, codexId, {
      sequenceId: origSeq.sequenceId,
      activeParticipantId: origSeq.activeParticipantId,
      activeTurnId: origSeq.activeTurnId,
    });
    try {
      await vi.waitFor(() => {
        expect(conversations.get(cwd)?.room?.participants.find((p) => p.agent === 'claude')?.status).toBe('stopping');
      });

      await conversations.sendQueuedNow(cwd, roomId, 'q-prio');

      conversations.send(cwd, roomId, 'Direct codex turn', { targetParticipantIds: [codexId] });
      await vi.waitFor(() => expect(codex.sent).toHaveLength(1));
      expect(codex.sent[0]!.text).toBe('Direct codex turn');

      claude.adapter.emit('connection_error', new Error('claude dropped'));
      const codexTurnId = conversations.get(cwd)!.room!.participants.find((p) => p.id === codexId)!.turnId!;
      await conversations.stopTurn(cwd, roomId, codexTurnId, codexId);

      expect(conversations.get(cwd)?.queuePaused).toBe(true);
      expect(conversations.get(cwd)?.queue.map((q) => q.id)).toEqual(['q-prio']);
      expect(codex.sent).toHaveLength(1);

      releaseCancel();
      claude.sent[0]!.resolve();
      await switchPromise;

      expect(conversations.get(cwd)?.queuePaused).toBe(true);
      expect(codex.sent).toHaveLength(1);
    } finally {
      releaseCancel?.();
    }
  });

  it('pauses the queue upfront on ordinary Stop without overwriting a later resume during cancellation', async () => {
    const roomId = conversations.start(cwd, 'codex', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const codexId = conversations.get(cwd)!.room!.participants[0]!.id;
    const agyId = conversations.joinParticipant(cwd, roomId, { agent: 'antigravity' });
    await vi.waitFor(() => {
      const participants = conversations.get(cwd)?.room?.participants ?? [];
      expect(participants.every((p) => p.status === 'ready')).toBe(true);
    });
    const codex = handles.find((h) => h.agent === 'codex')!;
    const agy = handles.find((h) => h.agent === 'antigravity')!;

    conversations.send(cwd, roomId, 'Direct codex work', { targetParticipantIds: [codexId] });
    await vi.waitFor(() => expect(codex.sent).toHaveLength(1));
    conversations.enqueue(cwd, roomId, 'q-wait', 'Wait for me', { targetParticipantIds: [agyId] });
    const codexTurnId = conversations.get(cwd)!.room!.participants.find((p) => p.id === codexId)!.turnId!;

    let releaseCancel!: () => void;
    vi.spyOn(codex.adapter, 'cancelTurn').mockImplementationOnce(() => new Promise<void>((resolve) => {
      codex.cancelCalls += 1;
      releaseCancel = resolve;
    }));
    const stopPromise = conversations.stopTurn(cwd, roomId, codexTurnId, codexId);

    const cwd2 = `${cwd}-resume-while-stopping`;
    let releaseCancel2!: () => void;
    try {
      await vi.waitFor(() => {
        expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === codexId)?.status).toBe('stopping');
      });
      expect(conversations.get(cwd)?.queuePaused).toBe(true);

      codex.adapter.emit('connection_error', new Error('codex dropped while stopping'));
      expect(agy.sent).toHaveLength(0);
      expect(conversations.get(cwd)?.queuePaused).toBe(true);
      expect(conversations.get(cwd)?.queue.map((q) => q.id)).toEqual(['q-wait']);

      releaseCancel();
      codex.sent[0]!.resolve();
      await stopPromise;
      expect(agy.sent).toHaveLength(0);
      expect(conversations.get(cwd)?.queuePaused).toBe(true);

      // Explicitly resuming while ordinary Stop cancellation is pending must survive settlement.
      const handlesBefore2 = handles.length;
      const room2 = conversations.start(cwd2, 'claude', null);
      await vi.waitFor(() => expect(conversations.get(cwd2)?.status).toBe('ready'));
      const claude2Id = conversations.get(cwd2)!.room!.participants[0]!.id;
      const codex2Id = conversations.joinParticipant(cwd2, room2, { agent: 'codex' });
      await vi.waitFor(() => {
        const participants = conversations.get(cwd2)?.room?.participants ?? [];
        expect(participants.every((p) => p.status === 'ready')).toBe(true);
      });
      const claude2 = handles.slice(handlesBefore2).find((h) => h.agent === 'claude')!;
      const codex2 = handles.slice(handlesBefore2).find((h) => h.agent === 'codex')!;

      conversations.send(cwd2, room2, 'Will stop then resume', { targetParticipantIds: [claude2Id] });
      await vi.waitFor(() => expect(claude2.sent).toHaveLength(1));
      conversations.enqueue(cwd2, room2, 'q-resume', 'Resume me', { targetParticipantIds: [codex2Id] });
      const turn2 = conversations.get(cwd2)!.room!.participants.find((p) => p.id === claude2Id)!.turnId!;

      vi.spyOn(claude2.adapter, 'cancelTurn').mockImplementationOnce(() => new Promise<void>((resolve) => {
        claude2.cancelCalls += 1;
        releaseCancel2 = resolve;
      }));
      const stopPromise2 = conversations.stopTurn(cwd2, room2, turn2, claude2Id);
      await vi.waitFor(() => {
        expect(conversations.get(cwd2)?.room?.participants.find((p) => p.id === claude2Id)?.status).toBe('stopping');
      });
      expect(conversations.get(cwd2)?.queuePaused).toBe(true);

      conversations.resumeQueue(cwd2, room2);
      expect(conversations.get(cwd2)?.queuePaused).toBe(false);

      releaseCancel2();
      claude2.sent[0]!.resolve();
      await stopPromise2;

      await vi.waitFor(() => expect(codex2.sent).toHaveLength(1));
      expect(codex2.sent[0]!.text).toBe('Resume me');
      expect(conversations.get(cwd2)?.queuePaused).toBe(false);
    } finally {
      releaseCancel?.();
      releaseCancel2?.();
    }
  });

  it('covers CodeRabbit fixes: multiline inline code mentions, disconnected mentions, editQueued retargeting, join/startup persistence, baton guard, empty reconnect history, Ask conversion, hop recovery, and legacy coordination', async () => {
    // 1. Multiline inline code span ignores @all.
    expect(parseMentionTargets('Example: `first line\n@all\nlast line`', [{ id: 'a', alias: 'Claude' }, { id: 'b', alias: 'Codex' }]))
      .toEqual({ explicitAll: false, participantIds: [] });

    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;
    const codexId = conversations.joinParticipant(cwd, roomId, { agent: 'codex' });
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));
    const claude = handles.find((h) => h.agent === 'claude')!;
    const codex = handles.find((h) => h.agent === 'codex')!;

    // 2. Fresh join rollback when writeRoomRecord throws.
    const writeSpyJoin = vi.spyOn(conversations as unknown as { writeRoomRecord: () => void }, 'writeRoomRecord')
      .mockImplementationOnce(() => { throw new Error('disk full'); });
    try {
      expect(() => conversations.joinParticipant(cwd, roomId, { agent: 'antigravity' })).toThrow('disk full');
    } finally {
      writeSpyJoin.mockRestore();
    }
    expect(conversations.get(cwd)?.room?.participants).toHaveLength(2);
    expect(conversations.get(cwd)?.room?.focusedParticipantId).toBe(codexId);

    // 3. Startup completion still publishes ready even when writeRoomRecord fails.
    const startFailCwd = `${cwd}-start-fail`;
    const handlesBeforeStartFail = handles.length;
    const startFailRoom = conversations.start(startFailCwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(startFailCwd)?.status).toBe('ready'));
    const sfClaude = handles[handlesBeforeStartFail]!;
    const sfSpy = vi.spyOn(conversations as unknown as { writeRoomRecord: () => void }, 'writeRoomRecord')
      .mockImplementation(() => { throw new Error('disk full'); });
    try {
      conversations.send(startFailCwd, startFailRoom, 'Hello before reconnect');
      await vi.waitFor(() => expect(sfClaude.sent).toHaveLength(1));
      finishTurn(sfClaude, 'Claude earlier self reply');
      await vi.waitFor(() => expect(conversations.get(startFailCwd)?.status).toBe('ready'));
    } finally {
      sfSpy.mockRestore();
    }

    // 4. Empty reconnect relays earlier history including own replies (single-agent room too).
    sfClaude.adapter.emit('connection_error', new Error('dropped'));
    await vi.waitFor(() => expect(conversations.get(startFailCwd)?.status).toBe('ended'));
    const sfClaudeId = conversations.get(startFailCwd)!.room!.participants[0]!.id;
    const handlesBeforeSfReconnect = handles.length;
    conversations.joinParticipant(startFailCwd, startFailRoom, { agent: 'claude', reconnectParticipantId: sfClaudeId });
    await vi.waitFor(() => expect(conversations.get(startFailCwd)?.status).toBe('ready'));
    const sfClaudeNew = handles[handlesBeforeSfReconnect]!;
    conversations.send(startFailCwd, startFailRoom, 'After reconnect');
    await vi.waitFor(() => expect(sfClaudeNew.sent).toHaveLength(1));
    expect(sfClaudeNew.sent[0]!.notes?.join('\n') ?? '').toContain('Claude earlier self reply');
    finishTurn(sfClaudeNew, 'Welcome back');

    // 5. Named mention of disconnected participant rejects instead of redirecting to focused peer.
    conversations.focusParticipant(cwd, roomId, claudeId);
    codex.adapter.emit('connection_error', new Error('codex offline'));
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === codexId)?.status).toBe('ended'));
    expect(() => conversations.send(cwd, roomId, '@Codex check this')).toThrow();
    expect(claude.sent).toHaveLength(0);

    // 6. editQueued recomputes mention targets when no explicit targets exist.
    conversations.joinParticipant(cwd, roomId, { agent: 'codex', reconnectParticipantId: codexId });
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === codexId)?.status).toBe('ready'));
    const codexNew = handles.filter((h) => h.agent === 'codex').at(-1)!;
    conversations.send(cwd, roomId, 'Claude busy', { targetParticipantIds: [claudeId] });
    await vi.waitFor(() => expect(claude.sent).toHaveLength(1));
    conversations.enqueue(cwd, roomId, 'q-edit', '@Claude handle this');
    conversations.editQueued(cwd, roomId, 'q-edit', '@Codex handle this instead');
    finishTurn(claude, 'Claude done');
    await vi.waitFor(() => expect(codexNew.sent).toHaveLength(1));
    expect(codexNew.sent[0]!.text).toBe('@Codex handle this instead');
    finishTurn(codexNew, 'Codex got edited mention');
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));

    // 7. transferBaton timeout + reconnect must not end the replacement session.
    vi.spyOn(codexNew.adapter, 'setMode').mockRejectedValueOnce(new Error('timed out'));
    let releaseBatonStop!: () => void;
    vi.spyOn(codexNew.adapter, 'stop').mockImplementationOnce(() => new Promise<void>((resolve) => {
      codexNew.stopCalls += 1;
      releaseBatonStop = resolve;
    }));
    const batonPromise = conversations.transferBaton(cwd, roomId, codexId).catch(() => undefined);
    try {
      await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === codexId)?.status).toBe('ended'));
      conversations.joinParticipant(cwd, roomId, { agent: 'codex', reconnectParticipantId: codexId });
      await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === codexId)?.status).toBe('ready'));
      releaseBatonStop();
      await batonPromise;
      expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === codexId)?.status).toBe('ready');
    } finally {
      releaseBatonStop?.();
    }

    // 8. Legacy record mismatch ignores stale room record.
    const legacyFiles = readdirSync(records).filter((name) => name.endsWith('.json'));
    const matchingLegacy = legacyFiles.find((f) => (JSON.parse(readFileSync(join(records, f), 'utf8')) as { id: string }).id === roomId);
    expect(matchingLegacy).toBeTruthy();
    writeFileSync(join(records, matchingLegacy!), JSON.stringify({ id: 'newer-legacy-id', agent: 'claude' }), 'utf8');
    const afterMismatch = new Conversations(() => makeMockHandle('claude').adapter, 1_000, () => records);
    expect(afterMismatch.get(cwd)?.id).toBe('newer-legacy-id');
    await afterMismatch.dispose();
  });

  it('converts unapproved queued Auto handoffs to waiting hops on Ask switch and recovers undelivered allowed hops on restart', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;
    const codexId = conversations.joinParticipant(cwd, roomId, { agent: 'codex' });
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));
    const codex = handles.find((h) => h.agent === 'codex')!;
    const internal = conversations as unknown as {
      rooms: Map<string, { participants: Map<string, unknown> }>;
      issueParticipantToken: (c: string, r: unknown, p: unknown) => string;
    };
    const roomObj = internal.rooms.get(cwd)!;
    const claudeTokenFile = internal.issueParticipantToken(cwd, roomObj, roomObj.participants.get(claudeId)!);
    const claudeToken = readFileSync(claudeTokenFile, 'utf8').trim();

    conversations.send(cwd, roomId, 'Hold codex busy', { targetParticipantIds: [codexId] });
    await vi.waitFor(() => expect(codex.sent).toHaveLength(1));

    const autoRes = conversations.dispatchAgentMessageForToken(claudeToken, {
      to: codexId,
      message: 'Auto handoff waiting for codex',
      messageId: 'auto-to-ask-1',
    });
    expect(autoRes.status).toBe('queued');
    expect(conversations.get(cwd)?.room?.activeExchange?.hopsUsed).toBe(1);

    // Switch to Ask while Auto delivery is still queued: convert it to a waiting hop without charging twice.
    conversations.setRoomSettings(cwd, roomId, { agentTalkMode: 'ask' });
    finishTurn(codex, 'Codex ready again');
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === codexId)?.status).toBe('ready'));
    expect(codex.sent).toHaveLength(1);
    const waitingHops = conversations.get(cwd)!.room!.pendingHops.filter((h) => h.status === 'waiting');
    expect(waitingHops).toHaveLength(1);
    expect(conversations.get(cwd)?.room?.activeExchange?.hopsUsed).toBe(0);

    // Allow once while codex is busy so delivery hasn't started yet; simulate restart before dispatch.
    conversations.send(cwd, roomId, 'Hold codex busy again', { targetParticipantIds: [codexId] });
    await vi.waitFor(() => expect(codex.sent).toHaveLength(2));
    const askRes = conversations.dispatchAgentMessageForToken(claudeToken, {
      to: codexId,
      message: 'Ask handoff waiting for restart',
      messageId: 'ask-restart-1',
    });
    expect(askRes.status).toBe('awaiting_approval');
    const askHopId = askRes.hopIds![0]!;
    conversations.answerAgentHop(cwd, roomId, askHopId, 'allow');
    expect(conversations.get(cwd)?.room?.activeExchange?.hopsUsed).toBe(1);

    const fresh = new Conversations(() => makeMockHandle('claude').adapter, 1_000, () => records);
    try {
      const recovered = fresh.get(cwd);
      expect(recovered?.room?.activeExchange?.hopsUsed).toBe(0);
      expect(recovered?.room?.pendingHops.some((h) => h.hopId === askHopId && h.status === 'waiting')).toBe(true);
    } finally {
      await fresh.dispose();
    }
    finishTurn(codex, 'Codex done');
  });

  it('covers CodeRabbit round-2 fixes: All Hands mention priority, Continue hopId delivery, start rollback, self-history boundary, reconnect queue pause, and enqueue rollback', async () => {
    // 1. Registered longer alias matching @all prefix wins over @all; standalone @all still works.
    const team = [{ id: 'p-all-hands', alias: 'All Hands' }, { id: 'p-other', alias: 'Codex' }];
    expect(parseMentionTargets('@All Hands review this', team)).toEqual({ explicitAll: false, participantIds: ['p-all-hands'] });
    expect(parseMentionTargets('@all review this', team)).toEqual({ explicitAll: true, participantIds: ['p-all-hands', 'p-other'] });

    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;
    const codexId = conversations.joinParticipant(cwd, roomId, { agent: 'codex' });
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));
    const claude = handles.find((h) => h.agent === 'claude')!;
    const codex = handles.find((h) => h.agent === 'codex')!;

    // 2. Continue-promoted hop carries hopId so delivered handoffs stay settled across restart.
    const internal = conversations as unknown as {
      rooms: Map<string, { participants: Map<string, unknown> }>;
      issueParticipantToken: (c: string, r: unknown, p: unknown) => string;
    };
    const roomObj = internal.rooms.get(cwd)!;
    const claudeToken = readFileSync(internal.issueParticipantToken(cwd, roomObj, roomObj.participants.get(claudeId)!), 'utf8').trim();
    conversations.setRoomSettings(cwd, roomId, { agentTalkMode: 'auto' });
    for (let i = 1; i <= 3; i += 1) {
      const h = conversations.dispatchAgentMessageForToken(claudeToken, { to: codexId, message: `Hop ${i}`, messageId: `cont-${i}` });
      expect(h.status).toBe('queued');
      await vi.waitFor(() => expect(codex.sent).toHaveLength(i));
      finishTurn(codex, `Hop ${i} done`);
      await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === codexId)?.status).toBe('ready'));
    }

    const paused = conversations.dispatchAgentMessageForToken(claudeToken, { to: codexId, message: 'Fourth hop paused', messageId: 'cont-4' });
    expect(paused.status).toBe('paused');
    const pausedHopId = paused.hopIds![0]!;
    conversations.continueAgentTalk(cwd, roomId, 2);
    await vi.waitFor(() => expect(codex.sent).toHaveLength(4));
    finishTurn(codex, 'Fourth done');
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === codexId)?.status).toBe('ready'));

    const afterContinue = new Conversations(() => makeMockHandle('claude').adapter, 1_000, () => records);
    try {
      const recovered = afterContinue.get(cwd);
      expect(recovered?.room?.pendingHops.find((h) => h.hopId === pausedHopId)?.status).toBe('allowed');
      expect(recovered?.room?.activeExchange?.hopsUsed).toBe(4);
    } finally {
      await afterContinue.dispose();
    }

    // 3. start() restores the previous legacy pointer if writeRoomRecord fails.
    const writeSpyStart = vi.spyOn(conversations as unknown as { writeRoomRecord: () => void }, 'writeRoomRecord')
      .mockImplementationOnce(() => { throw new Error('room disk full'); });
    try {
      expect(() => conversations.start(cwd, 'antigravity', roomId)).toThrow('room disk full');
    } finally {
      writeSpyStart.mockRestore();
    }
    const afterFailedStart = new Conversations(() => makeMockHandle('claude').adapter, 1_000, () => records);
    try {
      expect(afterFailedStart.get(cwd)?.id).toBe(roomId);
      expect(afterFailedStart.get(cwd)?.room?.participants).toHaveLength(2);
    } finally {
      await afterFailedStart.dispose();
    }

    // 4. enqueue() rolls back queue and target snapshot on write failure so retry succeeds and dispatches.
    const writeSpyEnqueue = vi.spyOn(conversations as unknown as { writeRoomRecord: () => void }, 'writeRoomRecord')
      .mockImplementationOnce(() => { throw new Error('enqueue disk full'); });
    try {
      expect(() => conversations.enqueue(cwd, roomId, 'q-retry', 'Retry after failure', { targetParticipantIds: [claudeId] })).toThrow('enqueue disk full');
    } finally {
      writeSpyEnqueue.mockRestore();
    }
    expect(conversations.get(cwd)?.queue).toHaveLength(0);
    conversations.enqueue(cwd, roomId, 'q-retry', 'Retry after failure', { targetParticipantIds: [claudeId] });
    await vi.waitFor(() => expect(claude.sent).toHaveLength(1));
    expect(claude.sent[0]!.text).toBe('Retry after failure');
    finishTurn(claude, 'Claude reply');
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === claudeId)?.status).toBe('ready'));

    // 5. Self-history recovery relays pre-reconnect self replies once and does not echo post-reconnect replies.
    const singleCwd = `${cwd}-self-boundary`;
    const handlesBeforeSingle = handles.length;
    const singleRoom = conversations.start(singleCwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(singleCwd)?.status).toBe('ready'));
    const sClaude1 = handles[handlesBeforeSingle]!;
    conversations.send(singleCwd, singleRoom, 'Before disconnect');
    await vi.waitFor(() => expect(sClaude1.sent).toHaveLength(1));
    finishTurn(sClaude1, 'Pre-reconnect self text');
    await vi.waitFor(() => expect(conversations.get(singleCwd)?.status).toBe('ready'));

    sClaude1.adapter.emit('connection_error', new Error('dropped'));
    await vi.waitFor(() => expect(conversations.get(singleCwd)?.status).toBe('ended'));
    const sClaudeId = conversations.get(singleCwd)!.room!.participants[0]!.id;
    const handlesBeforeSingleRec = handles.length;
    conversations.joinParticipant(singleCwd, singleRoom, { agent: 'claude', reconnectParticipantId: sClaudeId });
    await vi.waitFor(() => expect(conversations.get(singleCwd)?.status).toBe('ready'));
    const sClaude2 = handles[handlesBeforeSingleRec]!;
    conversations.send(singleCwd, singleRoom, 'Turn 1 after reconnect');
    await vi.waitFor(() => expect(sClaude2.sent).toHaveLength(1));
    expect(sClaude2.sent[0]!.notes?.join('\n') ?? '').toContain('Pre-reconnect self text');
    finishTurn(sClaude2, 'Post-reconnect reply one');
    await vi.waitFor(() => expect(conversations.get(singleCwd)?.status).toBe('ready'));
    conversations.send(singleCwd, singleRoom, 'Turn 2 after reconnect');
    await vi.waitFor(() => expect(sClaude2.sent).toHaveLength(2));
    expect(sClaude2.sent[1]!.notes?.join('\n') ?? '').not.toContain('Post-reconnect reply one');
    finishTurn(sClaude2, 'Post-reconnect reply two');
    await vi.waitFor(() => expect(conversations.get(singleCwd)?.status).toBe('ready'));

    // 6. Reconnecting without resume while messages are queued pauses the queue.
    conversations.send(singleCwd, singleRoom, 'Busy before queue');
    await vi.waitFor(() => expect(sClaude2.sent).toHaveLength(3));
    conversations.enqueue(singleCwd, singleRoom, 'q-after-drop', 'Wait for confirmation');
    sClaude2.adapter.emit('connection_error', new Error('dropped again'));
    await vi.waitFor(() => expect(conversations.get(singleCwd)?.status).toBe('ended'));
    conversations.joinParticipant(singleCwd, singleRoom, { agent: 'claude', reconnectParticipantId: sClaudeId });
    await vi.waitFor(() => expect(conversations.get(singleCwd)?.status).toBe('ready'));
    expect(conversations.get(singleCwd)?.queuePaused).toBe(true);
    expect(handles.at(-1)!.sent).toHaveLength(0);
  });

  it('covers CodeRabbit round-3 fixes: deferred user relay boundary, editQueued explicit-target retarget/rollback, and allowed-hop refund on disconnect', async () => {
    // 1. Single-agent empty reconnect keeps relay enabled while a >12k pre-reconnect user prompt remains deferred.
    const longCwd = `${cwd}-deferred-user`;
    const handlesBeforeLong = handles.length;
    const longRoom = conversations.start(longCwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(longCwd)?.status).toBe('ready'));
    const lClaude1 = handles[handlesBeforeLong]!;
    conversations.send(longCwd, longRoom, 'Short opener');
    await vi.waitFor(() => expect(lClaude1.sent).toHaveLength(1));
    finishTurn(lClaude1, 'Short reply');
    await vi.waitFor(() => expect(conversations.get(longCwd)?.status).toBe('ready'));
    const bigPrompt = `DEFERRED_USER_MARKER ${'x'.repeat(13_000)}`;
    conversations.send(longCwd, longRoom, bigPrompt);
    await vi.waitFor(() => expect(lClaude1.sent).toHaveLength(2));
    lClaude1.adapter.emit('connection_error', new Error('dropped before reply'));
    await vi.waitFor(() => expect(conversations.get(longCwd)?.status).toBe('ended'));

    const lClaudeId = conversations.get(longCwd)!.room!.participants[0]!.id;
    const handlesBeforeLongRec = handles.length;
    conversations.joinParticipant(longCwd, longRoom, { agent: 'claude', reconnectParticipantId: lClaudeId });
    await vi.waitFor(() => expect(conversations.get(longCwd)?.status).toBe('ready'));
    const lClaude2 = handles[handlesBeforeLongRec]!;
    conversations.send(longCwd, longRoom, 'First turn after reconnect');
    await vi.waitFor(() => expect(lClaude2.sent).toHaveLength(1));
    expect(lClaude2.sent[0]!.notes?.join('\n') ?? '').toContain('Short opener');
    expect(lClaude2.sent[0]!.notes?.join('\n') ?? '').not.toContain('DEFERRED_USER_MARKER');
    finishTurn(lClaude2, 'First reply back');
    await vi.waitFor(() => expect(conversations.get(longCwd)?.status).toBe('ready'));
    conversations.send(longCwd, longRoom, 'Second turn after reconnect');
    await vi.waitFor(() => expect(lClaude2.sent).toHaveLength(2));
    expect(lClaude2.sent[1]!.notes?.join('\n') ?? '').toContain('DEFERRED_USER_MARKER');
    finishTurn(lClaude2, 'Got deferred prompt');

    // 2. editQueued retargets items created with explicit targetParticipantIds and rolls them back on write failure.
    const handlesBeforeEdit = handles.length;
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;
    const codexId = conversations.joinParticipant(cwd, roomId, { agent: 'codex' });
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));
    const claude = handles.slice(handlesBeforeEdit).find((h) => h.agent === 'claude')!;
    const codex = handles.slice(handlesBeforeEdit).find((h) => h.agent === 'codex')!;

    conversations.send(cwd, roomId, 'Hold claude busy', { targetParticipantIds: [claudeId] });
    await vi.waitFor(() => expect(claude.sent).toHaveLength(1));
    conversations.enqueue(cwd, roomId, 'q-retarget', 'Original for Claude', { targetParticipantIds: [claudeId] });

    const writeSpyEdit = vi.spyOn(conversations as unknown as { writeRoomRecord: () => void }, 'writeRoomRecord')
      .mockImplementationOnce(() => { throw new Error('edit disk full'); });
    try {
      expect(() => conversations.editQueued(cwd, roomId, 'q-retarget', '@Codex take this')).toThrow('edit disk full');
    } finally {
      writeSpyEdit.mockRestore();
    }
    expect(conversations.get(cwd)?.queue[0]?.targetParticipantIds).toEqual([claudeId]);
    expect(conversations.get(cwd)?.queue[0]?.text).toBe('Original for Claude');

    conversations.editQueued(cwd, roomId, 'q-retarget', '@Codex take this');
    expect(conversations.get(cwd)?.queue[0]?.targetParticipantIds).toBeUndefined();
    finishTurn(claude, 'Claude done');
    await vi.waitFor(() => expect(codex.sent).toHaveLength(1));
    expect(codex.sent[0]!.text).toBe('@Codex take this');

    // 3. Disconnecting a participant with an undelivered allowed hop cancels the hop and refunds hopsUsed.
    const askCwd = `${cwd}-ask-refund`;
    const handlesBeforeAsk = handles.length;
    const askRoomId = conversations.start(askCwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(askCwd)?.status).toBe('ready'));
    const aClaudeId = conversations.get(askCwd)!.room!.participants[0]!.id;
    const aCodexId = conversations.joinParticipant(askCwd, askRoomId, { agent: 'codex' });
    await vi.waitFor(() => expect(conversations.get(askCwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));
    const aCodex = handles.slice(handlesBeforeAsk).find((h) => h.agent === 'codex')!;

    conversations.send(askCwd, askRoomId, 'Hold codex busy', { targetParticipantIds: [aCodexId] });
    await vi.waitFor(() => expect(aCodex.sent).toHaveLength(1));
    conversations.setRoomSettings(askCwd, askRoomId, { agentTalkMode: 'ask' });
    const internal = conversations as unknown as {
      rooms: Map<string, { participants: Map<string, unknown> }>;
      issueParticipantToken: (c: string, r: unknown, p: unknown) => string;
    };
    const roomObj = internal.rooms.get(askCwd)!;
    const claudeToken = readFileSync(internal.issueParticipantToken(askCwd, roomObj, roomObj.participants.get(aClaudeId)!), 'utf8').trim();
    const askRes = conversations.dispatchAgentMessageForToken(claudeToken, {
      to: aCodexId,
      message: 'Allowed then dropped',
      messageId: 'drop-allowed-1',
    });
    expect(askRes.status).toBe('awaiting_approval');
    const hopId = askRes.hopIds![0]!;
    conversations.answerAgentHop(askCwd, askRoomId, hopId, 'allow');
    expect(conversations.get(askCwd)?.room?.activeExchange?.hopsUsed).toBe(1);

    aCodex.adapter.emit('connection_error', new Error('codex dropped'));
    await vi.waitFor(() => expect(conversations.get(askCwd)?.room?.participants.find((p) => p.id === aCodexId)?.status).toBe('ended'));
    expect(conversations.get(askCwd)?.room?.pendingHops.find((h) => h.hopId === hopId)?.status).toBe('cancelled');
    expect(conversations.get(askCwd)?.room?.activeExchange?.hopsUsed).toBe(0);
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
