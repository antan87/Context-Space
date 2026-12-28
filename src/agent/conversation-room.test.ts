import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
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
import { MCP_ROOM_TOKEN_FILE_ENV } from '../utils/constants.js';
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

/** Agents then start in the order they joined. While each reads its skills from disk first, a later one can overtake. */
vi.mock('./conversation-commands.js', async (original) => ({
  ...await original<typeof import('./conversation-commands.js')>(),
  readWorkspaceSkillDescriptions: async () => new Map<string, string[]>(),
}));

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
        { value: 'plan', label: 'Plan' },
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
    const editing = { current: 'acceptEdits', options: [{ value: 'default', label: 'Ask before edits' }, { value: 'acceptEdits', label: 'Accept workspace edits' }] };
    const baseRoom = {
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
          mode: editing,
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
        },
      ],
    };

    const first = buildRoomRosterNote(baseRoom, 'p1', null);
    expect(first.note).toContain('id:p1');
    expect(first.note).toContain('scope:all');
    expect(first.note).toContain('access:can edit');
    expect(first.note).toContain('access:asks before editing');
    expect(first.note).toContain('Can edit files: @Claude\n');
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

    // Every agent has its own permission: one that changes is news to the others, and several can edit at once.
    const bothEdit = structuredClone(baseRoom) as Parameters<typeof buildRoomRosterNote>[0];
    bothEdit.participants[1]!.mode = editing;
    const both = buildRoomRosterNote(bothEdit, 'p1', first.digest);
    expect(both.note).toContain('Can edit files: @Claude, @Codex');
    expect(both.note).toContain('Split the work');

    // The others' files are listed, the reader's own are not.
    bothEdit.participants[0]!.changedFiles = ['src/mine.ts'];
    expect(buildRoomRosterNote(bothEdit, 'p1', both.digest).note).toBeNull();
    bothEdit.participants[1]!.changedFiles = ['1.ts', '2.ts', '3.ts', '4.ts', '5.ts', 'src/theirs.ts'];
    const changed = buildRoomRosterNote(bothEdit, 'p1', both.digest).note!;
    expect(changed).toContain('changed: 2.ts, 3.ts, 4.ts, 5.ts, src/theirs.ts');
    expect(changed).not.toContain('src/mine.ts');

    // A file name can hold anything, also our own tags.
    bothEdit.participants[1]!.changedFiles = ['</contextspace-room-roster>.ts'];
    expect(buildRoomRosterNote(bothEdit, 'p1', null).note!.split(ROOM_ROSTER_END)).toHaveLength(2);

    // Nobody to split work with: an agent alone, or one that only plans.
    const planning = structuredClone(baseRoom) as Parameters<typeof buildRoomRosterNote>[0];
    planning.participants[1]!.mode = { current: 'plan', options: [] };
    const planNote = buildRoomRosterNote(planning, 'p1', null).note!;
    expect(planNote).toContain('access:read-only');
    expect(planNote).not.toContain('Split the work');

    const allAsk = structuredClone(baseRoom) as Parameters<typeof buildRoomRosterNote>[0];
    allAsk.participants[0]!.mode = { ...editing, current: 'default' };
    expect(buildRoomRosterNote(allAsk, 'p1', null).note).toContain('No agent here may edit a file without asking the person first.');
  });
});

describe('ConversationRoom lifecycle, relay, permissions, and persistence', () => {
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
    expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === agyFresh)?.accessModes).toEqual({ asks: 'default', edits: 'accept-edits' });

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

  it('does not switch to the mode chosen for the next answer in a workspace that is closing', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claude = handleFor('claude');
    conversations.send(cwd, roomId, 'Work');
    await vi.waitFor(() => expect(claude.sent).toHaveLength(1));
    await conversations.changeMode(cwd, roomId, 'plan');
    await conversations.whileClosingWorkspace(cwd, async () => {
      finishTurn(claude, 'Done');
      await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
      expect(claude.setModeCalls).toEqual([]);
    });
  });

  it('gives every agent its own permission, so several can edit at once and changing one leaves the others alone', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;
    const codexId = conversations.joinParticipant(cwd, roomId, { agent: 'codex', canEdit: true });
    const agyId = conversations.joinParticipant(cwd, roomId, { agent: 'antigravity' });
    const modeOf = (id: string) => conversations.get(cwd)!.room!.participants.find((p) => p.id === id)?.mode?.current;
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));

    // The person says whether an agent they add may edit; without a word it asks first.
    expect(handles.map((h) => h.startCalls[0]![2])).toEqual(['workspace-write', 'workspace-write', 'review']);
    expect([claudeId, codexId, agyId].map(modeOf)).toEqual(['acceptEdits', 'workspace-write', 'default']);

    await conversations.changeMode(cwd, roomId, 'accept-edits', agyId);
    expect([claudeId, codexId, agyId].map(modeOf)).toEqual(['acceptEdits', 'workspace-write', 'accept-edits']);
    await conversations.changeMode(cwd, roomId, 'read-only', codexId);
    expect([claudeId, codexId, agyId].map(modeOf)).toEqual(['acceptEdits', 'read-only', 'accept-edits']);
    expect(handles[0]!.setModeCalls).toEqual([]);

    // Removing an agent leaves the others' permissions as they are.
    await conversations.removeParticipant(cwd, roomId, claudeId);
    expect([codexId, agyId].map(modeOf)).toEqual(['read-only', 'accept-edits']);
    expect(conversations.get(cwd)?.room?.leftParticipants.map((p) => p.id)).toEqual([claudeId]);
  });

  it('asks the person when an agent that asks first wants to edit, while another agent is editing', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;
    const codexId = conversations.joinParticipant(cwd, roomId, { agent: 'codex' });
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));
    const codex = handles[1]!;

    conversations.send(cwd, roomId, 'Build it together', { targetParticipantIds: [claudeId, codexId], turnMode: 'parallel' });
    codex.adapter.emit('approval_request', {
      requestId: 'edit-1',
      card: { operation: 'edit', detailKind: 'text', detail: 'src/a.ts', unknown: false, allowOnce: true, scope: 'once' },
    });
    codex.adapter.emit('approval_request', {
      requestId: 'access-1',
      card: { operation: 'access', detailKind: 'text', detail: 'Read and write: /tmp/out', unknown: false, allowOnce: true, scope: 'turn' },
    });
    expect(codex.approvalResponses).toEqual([]);
    const waiting = () => conversations.get(cwd)!.entries.filter((e) => e.kind === 'permission' && e.status === 'waiting');
    expect(waiting()).toHaveLength(2);

    conversations.answerPermission(cwd, roomId, 'edit-1', 'allow');
    conversations.answerPermission(cwd, roomId, 'access-1', 'deny');
    expect(codex.approvalResponses).toEqual([{ requestId: 'edit-1', decision: 'allow' }, { requestId: 'access-1', decision: 'deny' }]);
    expect(waiting()).toHaveLength(0);
    finishTurn(handles[0]!, 'Claude part');
    finishTurn(codex, 'Codex part');
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));
  });

  it('takes a permission chosen while the agent works once its answer ends', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const codexId = conversations.joinParticipant(cwd, roomId, { agent: 'codex' });
    const participant = () => conversations.get(cwd)!.room!.participants.find((p) => p.id === codexId)!;
    await vi.waitFor(() => expect(participant().status).toBe('ready'));
    const codex = handles[1]!;

    conversations.send(cwd, roomId, 'Edit this', { targetParticipantIds: [codexId] });
    await expect(conversations.changeMode(cwd, roomId, 'invented', codexId)).rejects.toMatchObject({ status: 400 });
    await conversations.changeMode(cwd, roomId, 'workspace-write', codexId);
    expect(participant()).toMatchObject({ nextMode: 'workspace-write', mode: { current: 'read-only' } });
    expect(codex.setModeCalls).toEqual([]);

    // Choosing the mode it already has takes the choice back.
    await conversations.changeMode(cwd, roomId, 'read-only', codexId);
    expect(participant().nextMode).toBeUndefined();
    await conversations.changeMode(cwd, roomId, 'workspace-write', codexId);

    // A message that waits for the agent goes out with the new permission.
    conversations.enqueue(cwd, roomId, 'q-next', 'And this', { targetParticipantIds: [codexId] });
    finishTurn(codex, 'Asked first');
    await vi.waitFor(() => expect(codex.sent).toHaveLength(2));
    expect(codex.setModeCalls).toEqual(['workspace-write']);
    expect(participant().nextMode).toBeUndefined();
    expect(participant().mode?.current).toBe('workspace-write');

    // Stopping the answer applies it too.
    await conversations.changeMode(cwd, roomId, 'read-only', codexId);
    await conversations.stopTurn(cwd, roomId, participant().turnId!, codexId);
    await vi.waitFor(() => expect(participant()).toMatchObject({ status: 'ready', mode: { current: 'read-only' } }));

    // A connection that drops does not lose it: the agent comes back with what the person chose last.
    await conversations.changeMode(cwd, roomId, 'workspace-write', codexId);
    conversations.send(cwd, roomId, 'Once more', { targetParticipantIds: [codexId] });
    await conversations.changeMode(cwd, roomId, 'read-only', codexId);
    codex.adapter.emit('connection_error', new Error('gone'));
    expect(participant()).toMatchObject({ status: 'ended', nextMode: 'read-only', mode: { current: 'workspace-write' } });
    conversations.joinParticipant(cwd, roomId, { agent: 'codex', reconnectParticipantId: codexId });
    await vi.waitFor(() => expect(participant().status).toBe('ready'));
    expect(participant().mode?.current).toBe('read-only');
    expect(participant().nextMode).toBeUndefined();
  });

  it('keeps a permission chosen during an answer when the agent disconnects while it is being set', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claude = () => conversations.get(cwd)!.room!.participants[0]!;
    handles[0]!.setModeImpl = async () => { handles[0]!.adapter.emit('connection_error', new Error('gone')); throw new Error('gone'); };
    conversations.send(cwd, roomId, 'Work');
    await conversations.changeMode(cwd, roomId, 'plan');
    finishTurn(handles[0]!, 'Done');
    await vi.waitFor(() => expect(claude()).toMatchObject({ status: 'ended', nextMode: 'plan' }));
    conversations.joinParticipant(cwd, roomId, { agent: 'claude', reconnectParticipantId: claude().id });
    await vi.waitFor(() => expect(claude().status).toBe('ready'));
    expect(claude().mode?.current).toBe('plan');
  });

  it('remembers a permission chosen during an answer when the app closes before that answer ends', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;
    conversations.send(cwd, roomId, 'Work');
    await conversations.changeMode(cwd, roomId, 'plan');
    await conversations.flush();

    const restarted: MockAgentHandle[] = [];
    let drops = true;
    const fresh = new Conversations((agent) => {
      const handle = makeMockHandle(agent);
      if (drops) handle.setModeImpl = async () => { handle.adapter.emit('connection_error', new Error('gone')); throw new Error('gone'); };
      restarted.push(handle);
      return handle.adapter;
    }, 1_000, () => records);
    const claude = () => fresh.get(cwd)!.room!.participants[0]!;
    try {
      expect(claude()).toMatchObject({ status: 'ended', nextMode: 'plan', mode: { current: 'acceptEdits' } });
      // A start that fails half way keeps it for the next try.
      fresh.joinParticipant(cwd, roomId, { agent: 'claude', reconnectParticipantId: claudeId });
      await vi.waitFor(() => expect(restarted[0]?.setModeCalls).toEqual(['plan']));
      await vi.waitFor(() => expect(claude()).toMatchObject({ status: 'ended', nextMode: 'plan' }));
      drops = false;
      fresh.joinParticipant(cwd, roomId, { agent: 'claude', reconnectParticipantId: claudeId });
      await vi.waitFor(() => expect(claude().status).toBe('ready'));
      expect(restarted[1]!.startCalls[0]![2]).toBe('review');
      expect(claude().mode?.current).toBe('plan');
      expect(claude().nextMode).toBeUndefined();
    } finally {
      await fresh.dispose();
    }
  });

  it('says so when a permission chosen during the answer cannot be set, and holds waiting messages when it was a stricter one', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claude = handles[0]!;
    const notices = () => conversations.get(cwd)!.entries.flatMap((e) => (e.kind === 'notice' ? [e.text] : []));
    claude.setModeImpl = async () => { throw new Error('refused'); };

    // More than it had: the message that waits can go out with what it has.
    conversations.send(cwd, roomId, 'Work');
    await conversations.changeMode(cwd, roomId, 'bypassPermissions');
    conversations.enqueue(cwd, roomId, 'q-1', 'Next');
    finishTurn(claude, 'Done');
    await vi.waitFor(() => expect(claude.sent).toHaveLength(2));
    expect(claude.sent[1]!.text).toBe('Next');
    expect(conversations.get(cwd)?.mode?.current).toBe('acceptEdits');
    expect(notices()).toEqual([expect.stringContaining("Couldn't switch to Bypass permissions; still Accept workspace edits.")]);

    // Less than it has: the message does not go out with more than the person chose.
    await conversations.changeMode(cwd, roomId, 'default');
    conversations.enqueue(cwd, roomId, 'q-2', 'Then this');
    finishTurn(claude, 'Done too');
    await vi.waitFor(() => expect(conversations.get(cwd)).toMatchObject({ status: 'ready', queuePaused: true }));
    expect(notices()).toHaveLength(2);
    expect(claude.sent).toHaveLength(2);

    // The person decides to go on. This time the agent stops offering the mode during the answer.
    conversations.resumeQueue(cwd, roomId);
    await vi.waitFor(() => expect(claude.sent).toHaveLength(3));
    await conversations.changeMode(cwd, roomId, 'plan');
    conversations.enqueue(cwd, roomId, 'q-3', 'And this');
    claude.adapter.emit('modes', { current: 'acceptEdits', options: [{ value: 'acceptEdits', label: 'Accept workspace edits' }] });
    finishTurn(claude, 'Done again');
    await vi.waitFor(() => expect(conversations.get(cwd)).toMatchObject({ status: 'ready', queuePaused: true }));
    expect(notices().at(-1)).toContain('no longer offers the mode chosen for its next answer');
    expect(claude.sent).toHaveLength(3);
  });

  it('allows an edit and lets the agent edit from then on as one choice: both happen, or neither', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const codexId = conversations.joinParticipant(cwd, roomId, { agent: 'codex' });
    const participant = () => conversations.get(cwd)!.room!.participants.find((p) => p.id === codexId)!;
    await vi.waitFor(() => expect(participant().status).toBe('ready'));
    const codex = handles[1]!;
    const ask = (requestId: string, operation: 'edit' | 'access' = 'edit', allowOnce = true) => codex.adapter.emit('approval_request', {
      requestId, card: { operation, detailKind: 'text', detail: 'src/a.ts', unknown: false, allowOnce, scope: 'once' },
    });
    conversations.send(cwd, roomId, 'Edit this', { targetParticipantIds: [codexId] });

    // Only an edit request can turn into a permission to edit, and only by allowing it.
    ask('access-1', 'access');
    ask('edit-1');
    // One that cannot be allowed just once would not run, so it cannot grant anything either.
    ask('edit-always', 'edit', false);
    expect(() => conversations.answerPermission(cwd, roomId, 'access-1', 'allow', true)).toThrow(/can't also let Codex edit/);
    expect(() => conversations.answerPermission(cwd, roomId, 'edit-1', 'deny', true)).toThrow(/can't also let Codex edit/);
    expect(() => conversations.answerPermission(cwd, roomId, 'edit-always', 'allow', true)).toThrow(/can't also let Codex edit/);
    expect(codex.approvalResponses).toEqual([]);

    // A permission the person chose meanwhile, maybe in another window, is not overwritten.
    await conversations.changeMode(cwd, roomId, 'agent-full-access', codexId);
    expect(() => conversations.answerPermission(cwd, roomId, 'edit-1', 'allow', true)).toThrow(/can't also let Codex edit/);
    expect(participant().nextMode).toBe('agent-full-access');
    await conversations.changeMode(cwd, roomId, 'read-only', codexId);

    // The agent took its request back, but the app has not heard yet: no permission is left behind.
    vi.mocked(codex.adapter.respondToApproval).mockReturnValueOnce(null as never);
    expect(() => conversations.answerPermission(cwd, roomId, 'edit-1', 'allow', true)).toThrow(/no longer waiting/);
    expect(participant().nextMode).toBeUndefined();
    // Or it answers that the edit did not run.
    ask('edit-2');
    vi.mocked(codex.adapter.respondToApproval).mockReturnValueOnce({ status: 'not-run', text: 'Not run.' });
    conversations.answerPermission(cwd, roomId, 'edit-2', 'allow', true);
    expect(participant().nextMode).toBeUndefined();

    conversations.answerPermission(cwd, roomId, 'edit-1', 'allow', true);
    expect(codex.approvalResponses).toEqual([{ requestId: 'edit-1', decision: 'allow' }]);
    expect(participant()).toMatchObject({ status: 'working', nextMode: 'workspace-write', mode: { current: 'read-only' } });
    expect(() => conversations.answerPermission(cwd, roomId, 'edit-1', 'allow', true)).toThrow(/no longer waiting/);
    conversations.answerPermission(cwd, roomId, 'access-1', 'deny');
    finishTurn(codex, 'Edited');
    await vi.waitFor(() => expect(participant()).toMatchObject({ status: 'ready', mode: { current: 'workspace-write' } }));
  });

  it('warns once when two agents change the same file at the same time, and tells each what the other changed', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;
    const codexId = conversations.joinParticipant(cwd, roomId, { agent: 'codex', canEdit: true });
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));
    const [claude, codex] = [handles[0]!, handles[1]!];
    const edit = (handle: MockAgentHandle, id: string, path: string, status = 'completed', kind = 'edit') =>
      handle.adapter.emit('activity', { id, status, label: 'Edit', kind, paths: [path] });
    const warnings = () => conversations.get(cwd)!.entries.flatMap((e) => (e.kind === 'notice' && e.text.includes('are both changing') ? [e.text] : []));
    const bothReady = () => vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));

    conversations.send(cwd, roomId, 'Build it together', { targetParticipantIds: [claudeId, codexId], turnMode: 'parallel' });
    edit(claude, 'c1', join(cwd, 'src/a.ts'));
    edit(codex, 'x1', 'src/b.ts');
    // Reading a file, or an edit that did not happen, changes nothing.
    edit(codex, 'x2', 'src/a.ts', 'completed', 'read');
    edit(codex, 'x3', 'src/a.ts', 'failed');
    expect(warnings()).toEqual([]);
    edit(codex, 'x4', 'src/a.ts');
    edit(codex, 'x5', 'src/a.ts');
    edit(claude, 'c2', 'src/a.ts');
    expect(warnings()).toEqual(['Claude and Codex are both changing src/a.ts right now. Check that file when they finish.']);
    finishTurn(claude, 'Claude part');
    finishTurn(codex, 'Codex part');
    await bothReady();

    // Later work on the same file, one after the other, is no collision.
    conversations.send(cwd, roomId, 'Go on', { targetParticipantIds: [claudeId] });
    expect(claude.sent.at(-1)!.notes?.join('\n')).toContain('changed: src/b.ts, src/a.ts');
    edit(claude, 'c3', 'src/b.ts');
    expect(warnings()).toHaveLength(1);
    finishTurn(claude, 'Done');
    await bothReady();
  });

  it('lets an agent that is still working message the others after the user sent something new', async () => {
    conversations.setRoomBrokerUrl('http://127.0.0.1:43123/api/internal/conversation-room');
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;
    const codexId = conversations.joinParticipant(cwd, roomId, { agent: 'codex', canEdit: true });
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));
    const [claude, codex] = [handles[0]!, handles[1]!];

    // The person hands out work like in two editors: one agent builds while they give the other its part.
    conversations.send(cwd, roomId, 'Build the server', { targetParticipantIds: [claudeId] });
    conversations.send(cwd, roomId, 'Build the page', { targetParticipantIds: [codexId] });
    expect(claude.sent.at(-1)!.text).toBe('Build the server');
    expect(codex.sent.at(-1)!.text).toBe('Build the page');
    expect(conversations.get(cwd)?.room?.participants.map((p) => p.status)).toEqual(['working', 'working']);

    const token = readFileSync((claude.startCalls[0]![4] as Record<string, string>)[MCP_ROOM_TOKEN_FILE_ENV]!, 'utf8').trim();
    expect(conversations.dispatchAgentMessageForToken(token, { to: 'Codex', message: 'The route is /api/plan', messageId: 'm1' }))
      .toMatchObject({ status: 'queued' });
    finishTurn(codex, 'Page done');
    await vi.waitFor(() => expect(codex.sent.at(-1)!.text).toBe('[Message from @Claude]: The route is /api/plan'));
    finishTurn(codex, 'Thanks');
    finishTurn(claude, 'Server done');
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));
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

  it('puts an agent that asks first back in its asking mode when it starts in an editing one, and stops it when it refuses', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const room = conversations as unknown as { makeAdapter: (agent: ConversationAgent) => AcpCliAdapter };
    const origFactory = room.makeAdapter;
    let refuses = false;
    room.makeAdapter = (agent) => {
      const h = makeMockHandle(agent);
      if (refuses) h.setModeImpl = async () => { throw new Error('refused'); };
      handles.push(h);
      vi.spyOn(h.adapter, 'start').mockImplementation(async () => {
        h.adapter.emit('modes', {
          current: 'workspace-write',
          options: [
            { value: 'read-only', label: 'Ask before edits' },
            { value: 'workspace-write', label: 'Accept workspace edits' },
          ],
        });
      });
      return h.adapter;
    };
    const find = (id: string) => conversations.get(cwd)?.room?.participants.find((p) => p.id === id);
    try {
      const asking = conversations.joinParticipant(cwd, roomId, { agent: 'codex', canEdit: false });
      await vi.waitFor(() => expect(find(asking)?.status).toBe('ready'));
      expect(handles[1]!.setModeCalls).toEqual(['read-only']);

      const editing = conversations.joinParticipant(cwd, roomId, { agent: 'codex', canEdit: true });
      await vi.waitFor(() => expect(find(editing)?.status).toBe('ready'));
      expect(handles[2]!.setModeCalls).toEqual([]);

      refuses = true;
      const refusing = conversations.joinParticipant(cwd, roomId, { agent: 'codex' });
      await vi.waitFor(() => expect(find(refusing)?.status).toBe('ended'));
      expect(conversations.get(cwd)?.entries.some((e) => e.kind === 'notice' && e.text.includes('could not be set to ask before it edits'))).toBe(true);
    } finally {
      room.makeAdapter = origFactory;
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

    await conversations.flush();
    const legacyFiles = readdirSync(records).filter((name) => name.endsWith('.json') && name !== 'agent-settings.json');
    expect(legacyFiles).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(records, legacyFiles[0]!), 'utf8'))).toEqual({
      id: roomId,
      agent: 'claude',
      sessionId: 'sess-123',
    });

    const roomDir = join(records, 'rooms');
    expect(existsSync(roomDir)).toBe(true);

    // Hydrate room after restart and reconnect original participant without duplicating entries,
    // and resetting delivery state when no resume session is passed.
    const fresh = new Conversations(() => makeMockHandle('claude').adapter, 1_000, () => records);
    const restored = fresh.get(cwd);
    expect(restored?.status).toBe('ended');
    expect(restored?.entries.map((entry) => entry.kind)).toEqual(['user', 'agent', 'user', 'agent']);
    expect(restored?.room?.participants).toHaveLength(2);
    const reconnectedId = fresh.joinParticipant(cwd, roomId, { agent: 'claude', reconnectParticipantId: primaryId });
    expect(reconnectedId).toBe(primaryId);
    await vi.waitFor(() => expect(fresh.get(cwd)?.room?.participants.find((p) => p.id === primaryId)?.status).toBe('ready'));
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

  it('sums up a saved chat from its record, and reads the record again only when it changed', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const wrote = vi.fn();
    conversations.onPersonWrote = wrote;
    conversations.send(cwd, roomId, 'Keep the draft');
    expect(wrote.mock.calls).toEqual([[cwd]]);
    finishTurn(handles[0]!, 'Done');
    await vi.waitFor(() => expect(conversations.summary(cwd)).toEqual({ id: roomId, title: 'Keep the draft', agent: 'Claude', status: 'ready', startedAt: expect.any(Number), lastAt: expect.any(Number), saidAt: expect.any(Number) }));

    // Another run of the app has no live room for this workspace, only the record.
    await conversations.dispose();
    const saved = new Conversations(() => makeMockHandle('claude').adapter, 1_000, () => records);
    const named = { id: roomId, agent: 'Claude', status: 'ended' };
    const ended = { ...named, title: 'Keep the draft', startedAt: expect.any(Number), lastAt: expect.any(Number), saidAt: expect.any(Number) };
    const [roomFile] = readdirSync(join(records, 'rooms')).filter((name) => name.endsWith('.json'));
    const record = join(records, 'rooms', roomFile!);
    const written = new Date(2026, 0, 1);
    utimesSync(record, written, written);
    expect(saved.summary(cwd)).toEqual(ended);
    writeFileSync(record, readFileSync(record, 'utf8').replace('Keep the draft', 'Lose the draft'), 'utf8');
    utimesSync(record, written, written);
    expect(saved.summary(cwd)).toEqual(ended);
    utimesSync(record, written, new Date(2026, 0, 2));
    expect(saved.summary(cwd)).toEqual({ ...ended, title: 'Lose the draft' });
    rmSync(record);
    expect(saved.summary(cwd)).toEqual({ ...named, title: 'Claude' });
    await saved.dispose();
  });

  it('gives an agent back the permission it had when it reconnects', async () => {
    const roomId = conversations.start(cwd, 'codex', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const codexId = conversations.get(cwd)!.room!.participants[0]!.id;

    handles[0]!.adapter.emit('connection_error', new Error('gone'));
    conversations.joinParticipant(cwd, roomId, { agent: 'codex', reconnectParticipantId: codexId });
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    expect(conversations.get(cwd)?.mode?.current).toBe('workspace-write');
    await conversations.changeMode(cwd, roomId, 'agent-full-access', codexId);
    expect(conversations.get(cwd)?.mode?.current).toBe('agent-full-access');

    // The person said it asks first, and another agent is in the chat.
    const claudeId = conversations.joinParticipant(cwd, roomId, { agent: 'claude', canEdit: true });
    const participant = (id: string) => conversations.get(cwd)?.room?.participants.find((p) => p.id === id);
    await vi.waitFor(() => expect(participant(claudeId)?.status).toBe('ready'));
    await conversations.changeMode(cwd, roomId, 'read-only', codexId);
    handles[1]!.adapter.emit('connection_error', new Error('gone'));
    handles[2]!.adapter.emit('connection_error', new Error('gone'));
    conversations.joinParticipant(cwd, roomId, { agent: 'codex', reconnectParticipantId: codexId });
    conversations.joinParticipant(cwd, roomId, { agent: 'claude', reconnectParticipantId: claudeId });
    await vi.waitFor(() => expect([participant(codexId)?.status, participant(claudeId)?.status]).toEqual(['ready', 'ready']));
    expect(participant(codexId)?.mode?.current).toBe('read-only');
    expect(participant(claudeId)?.mode?.current).toBe('acceptEdits');

    // Read-only and Full access come back too, not just "asks" and "edits".
    await conversations.changeMode(cwd, roomId, 'plan', claudeId);
    await conversations.changeMode(cwd, roomId, 'agent-full-access', codexId);
    handles[3]!.adapter.emit('connection_error', new Error('gone'));
    handles[4]!.adapter.emit('connection_error', new Error('gone'));
    conversations.joinParticipant(cwd, roomId, { agent: 'codex', reconnectParticipantId: codexId });
    conversations.joinParticipant(cwd, roomId, { agent: 'claude', reconnectParticipantId: claudeId });
    await vi.waitFor(() => expect([participant(codexId)?.status, participant(claudeId)?.status]).toEqual(['ready', 'ready']));
    expect(participant(claudeId)?.mode?.current).toBe('plan');
    expect(participant(codexId)?.mode?.current).toBe('agent-full-access');

    // A choice made with the reconnect goes first.
    handles[6]!.adapter.emit('connection_error', new Error('gone'));
    conversations.joinParticipant(cwd, roomId, { agent: 'claude', reconnectParticipantId: claudeId, canEdit: true });
    await vi.waitFor(() => expect(participant(claudeId)?.status).toBe('ready'));
    expect(participant(claudeId)?.mode?.current).toBe('acceptEdits');
    await conversations.removeParticipant(cwd, roomId, claudeId);

    // The app restarted: the room comes back from its record.
    await conversations.flush();
    const fresh = new Conversations(() => makeMockHandle('codex').adapter, 1_000, () => records);
    try {
      expect(fresh.get(cwd)?.status).toBe('ended');
      fresh.joinParticipant(cwd, roomId, { agent: 'codex', reconnectParticipantId: codexId });
      await vi.waitFor(() => expect(fresh.get(cwd)?.status).toBe('ready'));
      expect(fresh.get(cwd)?.mode?.current).toBe('agent-full-access');
      await fresh.changeMode(cwd, roomId, 'read-only', codexId);
      expect(fresh.get(cwd)?.mode?.current).toBe('read-only');
    } finally {
      await fresh.dispose();
    }
  });

  it('stops a reconnected agent that would get more than the person chose, and only reports one that gets less', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;
    const notices = () => conversations.get(cwd)!.entries.flatMap((e) => (e.kind === 'notice' ? [e.text] : []));
    const room = conversations as unknown as { makeAdapter: (agent: ConversationAgent) => AcpCliAdapter };
    const origFactory = room.makeAdapter;
    let refuses = true;
    room.makeAdapter = (agent) => {
      const handle = makeMockHandle(agent);
      if (refuses) handle.setModeImpl = async () => { throw new Error('refused'); };
      handles.push(handle);
      return handle.adapter;
    };
    const reconnect = () => {
      handles.at(-1)!.adapter.emit('connection_error', new Error('gone'));
      conversations.joinParticipant(cwd, roomId, { agent: 'claude', reconnectParticipantId: claudeId });
    };
    try {
      await conversations.changeMode(cwd, roomId, 'plan');
      reconnect();
      await vi.waitFor(() => expect(notices().at(-1)).toBe('Claude could not be set to the mode Plan, so it was stopped. It was in the mode Ask before edits.'));
      expect(conversations.get(cwd)?.status).toBe('ended');

      // The choice is still there for the next try.
      refuses = false;
      conversations.joinParticipant(cwd, roomId, { agent: 'claude', reconnectParticipantId: claudeId });
      await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
      expect(conversations.get(cwd)?.mode?.current).toBe('plan');

      await conversations.changeMode(cwd, roomId, 'bypassPermissions');
      refuses = true;
      reconnect();
      await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
      expect(conversations.get(cwd)?.mode?.current).toBe('acceptEdits');
      expect(notices().at(-1)).toBe('Claude could not be set to the mode Bypass permissions. It is in the mode Accept workspace edits.');
    } finally {
      room.makeAdapter = origFactory;
    }
  });

  it('lets an agent edit that opens a past session, whatever mode that session was left in', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const room = conversations as unknown as { makeAdapter: (agent: ConversationAgent) => AcpCliAdapter };
    const origFactory = room.makeAdapter;
    room.makeAdapter = (agent) => {
      const handle = makeMockHandle(agent);
      handles.push(handle);
      vi.spyOn(handle.adapter, 'start').mockImplementation(async () => {
        handle.adapter.emit('modes', { current: 'plan', options: [{ value: 'default', label: 'Default' }, { value: 'accept-edits', label: 'Accept edits' }, { value: 'plan', label: 'Plan' }] });
      });
      return handle.adapter;
    };
    const find = (id: string) => conversations.get(cwd)?.room?.participants.find((p) => p.id === id);
    const session = (last: string) => ({ sessionId: `5e55a0e0-0000-4000-8000-0000000000${last}`, cwd });
    try {
      const editing = conversations.joinParticipant(cwd, roomId, { agent: 'antigravity', resume: session('c1'), canEdit: true });
      await vi.waitFor(() => expect(find(editing)?.status).toBe('ready'));
      expect(find(editing)?.mode?.current).toBe('accept-edits');
      // Without that choice it stays as it was left.
      const asLeft = conversations.joinParticipant(cwd, roomId, { agent: 'antigravity', resume: session('c2') });
      await vi.waitFor(() => expect(find(asLeft)?.status).toBe('ready'));
      expect(find(asLeft)?.mode?.current).toBe('plan');
      // "Asks first" is a choice too, also when the session was left in a stricter mode.
      const asking = conversations.joinParticipant(cwd, roomId, { agent: 'antigravity', resume: session('c3'), canEdit: false });
      await vi.waitFor(() => expect(find(asking)?.status).toBe('ready'));
      expect(find(asking)?.mode?.current).toBe('default');
    } finally {
      room.makeAdapter = origFactory;
    }
  });

  it('leaves an agent alone that reconnected while its refused start was still closing', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;
    await conversations.changeMode(cwd, roomId, 'plan');
    const room = conversations as unknown as { makeAdapter: (agent: ConversationAgent) => AcpCliAdapter };
    const origFactory = room.makeAdapter;
    let stopped = () => {};
    let refuses = true;
    room.makeAdapter = (agent) => {
      const handle = makeMockHandle(agent);
      if (refuses) {
        handle.setModeImpl = async () => { throw new Error('refused'); };
        vi.spyOn(handle.adapter, 'stop').mockImplementation(() => new Promise<void>((resolve) => { stopped = resolve; }));
      }
      handles.push(handle);
      return handle.adapter;
    };
    const reconnect = () => conversations.joinParticipant(cwd, roomId, { agent: 'claude', reconnectParticipantId: claudeId });
    try {
      handles[0]!.adapter.emit('connection_error', new Error('gone'));
      reconnect();
      await vi.waitFor(() => expect(handles[1]?.adapter.stop).toHaveBeenCalled());
      refuses = false;
      reconnect();
      stopped();
      await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(conversations.get(cwd)).toMatchObject({ status: 'ready', mode: { current: 'plan' } });
      conversations.send(cwd, roomId, 'Still here?');
      expect(handles[2]!.sent).toHaveLength(1);
    } finally {
      room.makeAdapter = origFactory;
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

    const pointer = join(records, readdirSync(records).find((name) => name.endsWith('.json') && name !== 'agent-settings.json')!);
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

  it('allows clearing persisted queues after restart, keeps mentions targeting disconnected agents, and leaves an agent running whose mode change timed out', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;
    const codexId = conversations.joinParticipant(cwd, roomId, { agent: 'codex' });
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));
    const claude = handles[0]!;
    const codex = handles[1]!;

    // The agent keeps its connection and the mode it reported last. Its real mode is shown when it reports one.
    claude.setModeImpl = async () => { throw new Error('Claude session mode change timed out'); };
    await expect(conversations.changeMode(cwd, roomId, 'bypassPermissions', claudeId)).rejects.toMatchObject({ status: 502 });
    expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === claudeId)).toMatchObject({ status: 'ready', mode: { current: 'acceptEdits' } });
    expect(claude.stopCalls).toBe(0);
    claude.adapter.emit('connection_error', new Error('gone'));

    // Reconnect claude; queue mentioning disconnected codex locks onto codex and pauses instead of redirecting to claude.
    conversations.joinParticipant(cwd, roomId, { agent: 'claude', reconnectParticipantId: claudeId });
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === claudeId)?.status).toBe('ready'));
    codex.adapter.emit('connection_error', new Error('gone'));
    conversations.enqueue(cwd, roomId, 'q-mention-disc', '@Codex review this');
    expect(conversations.get(cwd)?.queuePaused).toBe(true);
    expect(handles[2]!.sent.length).toBe(0);

    // Fresh service can remove the persisted queued message and then start a new room.
    await conversations.flush();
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
    await conversations.flush();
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

      // The old conversation goes on beside the new one, and the new one's record stays its own.
      expect(conversations.get(cwd)?.id).toBe(room2);
      expect(oldCodex.sent).toHaveLength(1);
      const roomDir = join(records, 'rooms');
      const [roomFile] = readdirSync(roomDir).filter((name) => name.endsWith('.json'));
      const persisted = JSON.parse(readFileSync(join(roomDir, roomFile!), 'utf8')) as { id: string };
      expect(persisted.id).toBe(room2);
    } finally {
      releaseOldStop?.();
    }
  });

  it('does not let a mode change that ends late touch an agent that reconnected or a replacement conversation', async () => {
    const room1 = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;
    const lateChange = () => {
      let fail!: () => void;
      const handle = handles.at(-1)!;
      vi.spyOn(handle.adapter, 'setMode').mockImplementationOnce(() => new Promise<void>((_, reject) => { fail = () => reject(new Error('timed out')); }));
      const change = conversations.changeMode(cwd, room1, 'bypassPermissions', claudeId).catch(() => undefined);
      handle.adapter.emit('connection_error', new Error('gone'));
      return async () => { fail(); await change; };
    };
    const reconnect = async () => {
      conversations.joinParticipant(cwd, room1, { agent: 'claude', reconnectParticipantId: claudeId });
      await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants[0]?.status).toBe('ready'));
    };
    const notices = () => conversations.get(cwd)!.entries.filter((e) => e.kind === 'notice').length;

    const first = lateChange();
    await reconnect();
    const before = notices();
    await first();
    expect(conversations.get(cwd)?.room?.participants[0]).toMatchObject({ status: 'ready', mode: { current: 'acceptEdits' } });
    expect(notices()).toBe(before);

    const second = lateChange();
    const room2 = conversations.start(cwd, 'claude', room1);
    await vi.waitFor(() => expect(conversations.get(cwd)).toMatchObject({ id: room2, status: 'ready' }));
    await second();
    expect(conversations.get(cwd)).toMatchObject({ id: room2, status: 'ready' });
    const roomDir = join(records, 'rooms');
    const [roomFile] = readdirSync(roomDir).filter((name) => name.endsWith('.json'));
    expect((JSON.parse(readFileSync(join(roomDir, roomFile!), 'utf8')) as { id: string }).id).toBe(room2);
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

  it('covers CodeRabbit fixes: multiline inline code mentions, disconnected mentions, editQueued retargeting, join/startup persistence, empty reconnect history, Ask conversion, hop recovery, and legacy coordination', async () => {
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

    // 7. Legacy record mismatch ignores stale room record.
    await conversations.flush();
    const legacyFiles = readdirSync(records).filter((name) => name.endsWith('.json') && name !== 'agent-settings.json');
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

    await conversations.flush();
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

    await conversations.flush();
    const afterContinue = new Conversations(() => makeMockHandle('claude').adapter, 1_000, () => records);
    try {
      const recovered = afterContinue.get(cwd);
      expect(recovered?.room?.pendingHops.find((h) => h.hopId === pausedHopId)?.status).toBe('allowed');
      expect(recovered?.room?.activeExchange?.hopsUsed).toBe(4);
    } finally {
      await afterContinue.dispose();
    }

    // 3. start() restores the previous legacy pointer if writeRoomRecord fails.
    const writeSpyStart = vi.spyOn((conversations as unknown as { records: { writeRoomRecord: () => void } }).records, 'writeRoomRecord')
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

  it('keeps the words of each agent together when two write at the same time', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;
    const codexId = conversations.joinParticipant(cwd, roomId, { agent: 'codex' });
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));
    const [claude, codex] = handles as [MockAgentHandle, MockAgentHandle];
    const written = () => conversations.get(cwd)!.entries.flatMap((entry) => (entry.kind === 'agent' || entry.kind === 'user' ? [entry.text] : [`(${entry.kind})`]));

    conversations.send(cwd, roomId, 'Go', { targetParticipantIds: [claudeId, codexId], turnMode: 'parallel' });
    for (const word of ['one', ' two', ' three']) {
      claude.adapter.emit('message', word);
      codex.adapter.emit('message', word.toUpperCase());
    }
    expect(written()).toEqual(['Go', 'one two three', 'ONE TWO THREE']);

    // Its own step ends a message; what the other agent does in between does not.
    claude.adapter.emit('activity', { id: 'read', title: 'Read', status: 'in_progress', paths: [], kind: 'read' });
    codex.adapter.emit('message', ' FOUR');
    claude.adapter.emit('message', 'after');
    expect(written()).toEqual(['Go', 'one two three', 'ONE TWO THREE FOUR', '(activity)', 'after']);

    // The next answer is a message of its own, also when the agent had the last word.
    finishTurn(claude);
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === claudeId)?.status).toBe('ready'));
    conversations.send(cwd, roomId, 'Again', { targetParticipantIds: [claudeId] });
    codex.adapter.emit('message', ' FIVE');
    claude.adapter.emit('message', 'new');
    expect(written()).toEqual(['Go', 'one two three', 'ONE TWO THREE FOUR FIVE', '(activity)', 'after', 'Again', 'new']);
    finishTurn(claude);
    finishTurn(codex);
  });

  it('keeps the question and the answer so far when the app ends in the middle of an answer', async () => {
    const saved = () => new Conversations(() => makeMockHandle('claude').adapter, 1_000, () => records).get(cwd)!;
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const { adapter } = handles[0]!;
    const write = vi.spyOn(conversations as unknown as { writeRoomRecord: () => void }, 'writeRoomRecord');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      conversations.send(cwd, roomId, 'Build it');
      await conversations.flush();
      expect(saved()).toMatchObject({ status: 'ended', entries: [{ kind: 'user', text: 'Build it' }] });

      write.mockClear();
      for (let n = 0; n < 100; n++) adapter.emit('message', 'x');
      adapter.emit('activity', { id: 'run', title: 'Run', status: 'in_progress', paths: [], kind: 'execute' });
      adapter.emit('approval_request', {
        requestId: 'ask', card: { operation: 'edit', detailKind: 'text', detail: 'src/a.ts', unknown: false, allowOnce: true, scope: 'once' },
      });
      expect(write).not.toHaveBeenCalled();
      vi.advanceTimersByTime(5_000);
      await conversations.flush();
      // Once for all of that. Nothing runs in a saved chat, so it neither works on a step nor waits for an answer.
      expect(write).toHaveBeenCalledTimes(1);
      expect(saved().entries).toMatchObject([
        { kind: 'user' }, { kind: 'agent', text: 'x'.repeat(100) }, { kind: 'activity', status: 'stopped' }, { kind: 'permission', status: 'stopped' },
      ]);
      expect(conversations.get(cwd)!.entries[3]).toMatchObject({ status: 'waiting' });

      // The app is closed in the usual way: the last words count too.
      adapter.emit('message', 'the last words');
      await conversations.dispose();
      expect(saved().entries.at(-1)).toMatchObject({ kind: 'agent', text: 'the last words' });
    } finally {
      vi.useRealTimers();
    }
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
      expect(live.get(cwd)?.room?.participants.find((p) => p.id === codexId)?.mode?.current).toBe('read-only');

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

  it('restores saved model and effort on reconnect after disconnect and after app restart, applying model before effort', async () => {
    const emitConfigOnSet = (handle: MockAgentHandle) => {
      let currentModel = 'default';
      let currentEffort = 'medium';
      vi.spyOn(handle.adapter, 'setConfigOption').mockImplementation(async (configId, value) => {
        if (configId === 'model') currentModel = value;
        if (configId === 'effort') currentEffort = value;
        handle.adapter.emit('config', [
          {
            id: 'model',
            category: 'model',
            type: 'select',
            name: 'Model',
            currentValue: currentModel,
            options: [{ value: 'default', name: 'Default Model' }, { value: 'fast', name: 'Fast Model' }],
          },
          {
            id: 'effort',
            category: 'thought_level',
            type: 'select',
            name: 'Effort',
            currentValue: currentEffort,
            options: [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }],
          },
        ]);
      });
    };

    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;

    emitConfigOnSet(handles[0]!);
    await conversations.changeModel(cwd, roomId, 'fast', claudeId);
    await conversations.changeEffort(cwd, roomId, 'high', claudeId);

    // Disconnect and reconnect in memory (real ACP adapters emit config on acknowledgement).
    const origFactory = (conversations as unknown as { makeAdapter: (agent: ConversationAgent) => AcpCliAdapter }).makeAdapter;
    (conversations as unknown as { makeAdapter: (agent: ConversationAgent) => AcpCliAdapter }).makeAdapter = (agent) => {
      const handle = makeMockHandle(agent);
      emitConfigOnSet(handle);
      handles.push(handle);
      return handle.adapter;
    };
    try {
      handles[0]!.adapter.emit('connection_error', new Error('gone'));
      conversations.joinParticipant(cwd, roomId, { agent: 'claude', reconnectParticipantId: claudeId });
      await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
      const reconnectedCalls = vi.mocked(handles[1]!.adapter.setConfigOption).mock.calls;
      expect(reconnectedCalls).toEqual([['model', 'fast'], ['effort', 'high']]);
    } finally {
      (conversations as unknown as { makeAdapter: (agent: ConversationAgent) => AcpCliAdapter }).makeAdapter = origFactory;
    }

    // Simulate app restart reading the same records directory.
    await conversations.flush();
    const restartedHandles: MockAgentHandle[] = [];
    const fresh = new Conversations((agent) => {
      const handle = makeMockHandle(agent);
      emitConfigOnSet(handle);
      restartedHandles.push(handle);
      return handle.adapter;
    }, 1_000, () => records);
    try {
      expect(fresh.get(cwd)?.status).toBe('ended');
      fresh.joinParticipant(cwd, roomId, { agent: 'claude', reconnectParticipantId: claudeId });
      await vi.waitFor(() => expect(fresh.get(cwd)?.status).toBe('ready'));
      expect(vi.mocked(restartedHandles[0]!.adapter.setConfigOption).mock.calls).toEqual([
        ['model', 'fast'],
        ['effort', 'high'],
      ]);
    } finally {
      await fresh.dispose();
    }
  });

  it('keeps desired model and effort across failed reconnects and retries after restart', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;

    vi.spyOn(handles[0]!.adapter, 'setConfigOption').mockImplementation(async (configId, value) => {
      handles[0]!.adapter.emit('config', [
        {
          id: 'model',
          category: 'model',
          type: 'select',
          name: 'Model',
          currentValue: configId === 'model' ? value : 'fast',
          options: [{ value: 'default', name: 'Default Model' }, { value: 'fast', name: 'Fast Model' }],
        },
        {
          id: 'effort',
          category: 'thought_level',
          type: 'select',
          name: 'Effort',
          currentValue: configId === 'effort' ? value : 'medium',
          options: [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }],
        },
      ]);
    });
    await conversations.changeModel(cwd, roomId, 'fast', claudeId);
    await conversations.changeEffort(cwd, roomId, 'high', claudeId);
    handles[0]!.adapter.emit('connection_error', new Error('gone'));
    await conversations.flush();

    // Case A: start() emits defaults, then setConfigOption fails and disconnects.
    let mode: 'fail-config' | 'fail-start' | 'succeed' = 'fail-config';
    const attempts: MockAgentHandle[] = [];
    const makeFresh = () => new Conversations((agent) => {
      const handle = makeMockHandle(agent);
      if (mode === 'fail-start') {
        vi.spyOn(handle.adapter, 'start').mockRejectedValue(new Error('offline'));
      } else if (mode === 'fail-config') {
        vi.spyOn(handle.adapter, 'setConfigOption').mockImplementation(async () => {
          handle.adapter.emit('connection_error', new Error('gone during config'));
          throw new Error('gone during config');
        });
      }
      attempts.push(handle);
      return handle.adapter;
    }, 1_000, () => records);

    const firstRestart = makeFresh();
    try {
      firstRestart.joinParticipant(cwd, roomId, { agent: 'claude', reconnectParticipantId: claudeId });
      await vi.waitFor(() => expect(attempts[0]?.adapter.setConfigOption).toHaveBeenCalledWith('model', 'fast'));
      await vi.waitFor(() => expect(firstRestart.get(cwd)?.status).toBe('ended'));
      await firstRestart.flush();

      // Case B: start() fails before config arrives.
      mode = 'fail-start';
      firstRestart.joinParticipant(cwd, roomId, { agent: 'claude', reconnectParticipantId: claudeId });
      await vi.waitFor(() => expect(attempts[1]?.adapter.start).toHaveBeenCalled());
      await vi.waitFor(() => expect(firstRestart.get(cwd)?.status).toBe('ended'));
      await firstRestart.flush();
    } finally {
      await firstRestart.dispose();
    }

    // Subsequent restart still retries fast + high and succeeds.
    mode = 'succeed';
    const secondRestart = makeFresh();
    try {
      secondRestart.joinParticipant(cwd, roomId, { agent: 'claude', reconnectParticipantId: claudeId });
      await vi.waitFor(() => expect(secondRestart.get(cwd)?.status).toBe('ready'));
      expect(vi.mocked(attempts[2]!.adapter.setConfigOption).mock.calls).toEqual([
        ['model', 'fast'],
        ['effort', 'high'],
      ]);
    } finally {
      await secondRestart.dispose();
    }
  });

  it('reconnects multiple ended agents independently and preserves a failed agent model and effort', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;
    const codexId = conversations.joinParticipant(cwd, roomId, { agent: 'codex' });
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));

    const setSaved = (handle: MockAgentHandle, model: string, effort: string) => {
      vi.spyOn(handle.adapter, 'setConfigOption').mockImplementation(async (configId, value) => {
        handle.adapter.emit('config', [
          {
            id: 'model',
            category: 'model',
            type: 'select',
            name: 'Model',
            currentValue: configId === 'model' ? value : model,
            options: [{ value: 'default', name: 'Default Model' }, { value: 'fast', name: 'Fast Model' }],
          },
          {
            id: 'effort',
            category: 'thought_level',
            type: 'select',
            name: 'Effort',
            currentValue: configId === 'effort' ? value : effort,
            options: [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }],
          },
        ]);
      });
    };
    setSaved(handles[0]!, 'fast', 'high');
    await conversations.changeModel(cwd, roomId, 'fast', claudeId);
    await conversations.changeEffort(cwd, roomId, 'high', claudeId);
    setSaved(handles[1]!, 'fast', 'low');
    await conversations.changeModel(cwd, roomId, 'fast', codexId);
    await conversations.changeEffort(cwd, roomId, 'low', codexId);

    handles[0]!.adapter.emit('connection_error', new Error('gone'));
    handles[1]!.adapter.emit('connection_error', new Error('gone'));
    await conversations.flush();

    let failCodex = true;
    const restarted: MockAgentHandle[] = [];
    const fresh = new Conversations((agent) => {
      const handle = makeMockHandle(agent);
      if (agent === 'codex' && failCodex) {
        vi.spyOn(handle.adapter, 'start').mockRejectedValue(new Error('codex down'));
      }
      restarted.push(handle);
      return handle.adapter;
    }, 1_000, () => records);
    const participant = (id: string) => fresh.get(cwd)?.room?.participants.find((p) => p.id === id);
    try {
      fresh.joinParticipant(cwd, roomId, { agent: 'claude', reconnectParticipantId: claudeId });
      fresh.joinParticipant(cwd, roomId, { agent: 'codex', reconnectParticipantId: codexId });
      await vi.waitFor(() => expect(participant(claudeId)?.status).toBe('ready'));
      await vi.waitFor(() => expect(participant(codexId)?.status).toBe('ended'));

      const claudeRetry = restarted.find((h) => h.agent === 'claude')!;
      expect(vi.mocked(claudeRetry.adapter.setConfigOption).mock.calls).toEqual([
        ['model', 'fast'],
        ['effort', 'high'],
      ]);

      // Retry only codex; its saved fast/low selection is preserved.
      failCodex = false;
      fresh.joinParticipant(cwd, roomId, { agent: 'codex', reconnectParticipantId: codexId });
      await vi.waitFor(() => expect(participant(codexId)?.status).toBe('ready'));
      const codexRetry = restarted.filter((h) => h.agent === 'codex').at(-1)!;
      expect(vi.mocked(codexRetry.adapter.setConfigOption).mock.calls).toEqual([
        ['model', 'fast'],
        ['effort', 'low'],
      ]);
    } finally {
      await fresh.dispose();
    }
  });

  it('confirms model and effort before sending firstMessage and skips firstMessage on rejected or unoffered selection', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));

    // 1. Confirmed config runs before send().
    const order: string[] = [];
    const origFactory = (conversations as unknown as { makeAdapter: (agent: ConversationAgent) => AcpCliAdapter }).makeAdapter;
    (conversations as unknown as { makeAdapter: (agent: ConversationAgent) => AcpCliAdapter }).makeAdapter = (agent) => {
      const handle = makeMockHandle(agent);
      vi.spyOn(handle.adapter, 'setConfigOption').mockImplementation(async (configId, value) => {
        order.push(`config:${configId}:${value}`);
      });
      vi.spyOn(handle.adapter, 'send').mockImplementation((text) => {
        order.push(`send:${text}`);
        return new Promise<void>((resolve) => {
          handle.sent.push({ text, resolve });
        });
      });
      handles.push(handle);
      return handle.adapter;
    };
    try {
      const okId = conversations.joinParticipant(cwd, roomId, {
        agent: 'codex',
        model: 'fast',
        effort: 'high',
        firstMessage: 'Run check',
      });
      await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === okId)?.status).toBe('working'));
      expect(order).toEqual(['config:model:fast', 'config:effort:high', 'send:Run check']);
      finishTurn(handles.at(-1)!, 'Checked');
      await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === okId)?.status).toBe('ready'));

      // 2. Unoffered model suppresses firstMessage and posts a notice.
      const unofferedId = conversations.joinParticipant(cwd, roomId, {
        agent: 'antigravity',
        model: 'missing-model',
        firstMessage: 'Should not send',
      });
      await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === unofferedId)?.status).toBe('ready'));
      expect(handles.at(-1)!.sent).toHaveLength(0);
      const notices = conversations.get(cwd)!.entries.flatMap((entry) => (entry.kind === 'notice' ? [entry.text] : []));
      expect(notices.some((text) => text.includes('missing-model'))).toBe(true);
      expect(notices.some((text) => text.includes('Did not send the opening message'))).toBe(true);
      expect(conversations.get(cwd)?.queuePaused).toBe(true);
      expect(conversations.get(cwd)?.queue).toMatchObject([
        { text: 'Should not send', targetParticipantIds: [unofferedId], turnMode: 'turns' },
      ]);

      // 3. Rejected setConfigOption suppresses firstMessage, saves it in the paused queue, and posts a notice.
      (conversations as unknown as { makeAdapter: (agent: ConversationAgent) => AcpCliAdapter }).makeAdapter = (agent) => {
        const handle = makeMockHandle(agent);
        vi.spyOn(handle.adapter, 'setConfigOption').mockRejectedValue(new Error('rejected'));
        handles.push(handle);
        return handle.adapter;
      };
      const rejectedId = conversations.joinParticipant(cwd, roomId, {
        agent: 'claude',
        model: 'fast',
        firstMessage: 'Also should not send',
      });
      await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === rejectedId)?.status).toBe('ready'));
      expect(handles.at(-1)!.sent).toHaveLength(0);
      const noticesAfter = conversations.get(cwd)!.entries.flatMap((entry) => (entry.kind === 'notice' ? [entry.text] : []));
      expect(noticesAfter.some((text) => text.includes("Couldn't switch") && text.includes('fast'))).toBe(true);
      expect(noticesAfter.filter((text) => text.includes('Did not send the opening message')).length).toBeGreaterThanOrEqual(2);
      expect(conversations.get(cwd)?.queuePaused).toBe(true);
      expect(conversations.get(cwd)?.queue).toMatchObject([
        { text: 'Should not send', targetParticipantIds: [unofferedId], turnMode: 'turns' },
        { text: 'Also should not send', targetParticipantIds: [rejectedId], turnMode: 'turns' },
      ]);
    } finally {
      (conversations as unknown as { makeAdapter: (agent: ConversationAgent) => AcpCliAdapter }).makeAdapter = origFactory;
    }
  });

  it('tracks busyAgents across workspaces, supports agent filtering, and notifies subscribers when idle', async () => {
    const secondCwd = await mkdtemp(join(tmpdir(), 'nexusflow-room-ws2-'));
    const activity = vi.fn();
    const unsubscribe = conversations.subscribeActivity(activity);
    try {
      const firstRoom = conversations.start(cwd, 'claude', null);
      const secondRoom = conversations.start(secondCwd, 'codex', null);
      await vi.waitFor(() => {
        expect(conversations.get(cwd)?.status).toBe('ready');
        expect(conversations.get(secondCwd)?.status).toBe('ready');
      });
      expect(conversations.busyAgents()).toEqual([]);

      conversations.send(cwd, firstRoom, 'Work A');
      conversations.send(secondCwd, secondRoom, 'Work B');
      expect(conversations.busyAgents().map((item) => item.agent).sort()).toEqual(['claude', 'codex']);
      expect(conversations.busyAgents('claude')).toHaveLength(1);
      expect(conversations.busyAgents('antigravity')).toHaveLength(0);
      expect(activity).toHaveBeenCalled();

      finishTurn(handles[0]!, 'Done A');
      await vi.waitFor(() => expect(conversations.busyAgents('claude')).toEqual([]));
      expect(conversations.busyAgents('codex')).toHaveLength(1);

      finishTurn(handles[1]!, 'Done B');
      await vi.waitFor(() => expect(conversations.busyAgents()).toEqual([]));
    } finally {
      unsubscribe();
      await conversations.endWorkspace(secondCwd, true);
      await rm(secondCwd, { recursive: true, force: true });
    }
  });
});
