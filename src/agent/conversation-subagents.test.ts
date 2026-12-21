import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AcpCliAdapter } from './AcpCliAdapter.js';
import { Conversations } from './conversations.js';

describe('subagent helpers visibility', () => {
  let cwd: string;
  let recordsDir: string;
  let extraDirs: string[];
  let conversations: Conversations;
  const fake = fileURLToPath(new URL('./fixtures/fake-acp-agent.mjs', import.meta.url));

  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), 'ctxspace-subagents-'));
    recordsDir = await mkdtemp(join(tmpdir(), 'ctxspace-subagents-records-'));
    extraDirs = [];
    conversations = new Conversations(
      (agent) => new AcpCliAdapter({
        executable: process.execPath,
        args: [fake, '--profile', join(dirname(fake), 'acp-profiles', `${agent}.json`)],
        label: agent,
        harness: agent,
        contextSpaceMcp: false,
      }),
      undefined,
      () => recordsDir,
    );
  });

  afterEach(async () => {
    await conversations.dispose();
    for (const dir of [cwd, recordsDir, ...extraDirs]) {
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it('tracks live subagents, deduplicates paired session_message, and isolates parent state', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'), { timeout: 10_000 });
    const initialCommands = conversations.get(cwd)?.commands;
    expect(conversations.get(cwd)?.subagentsReported).toBe(true);

    conversations.send(cwd, roomId, 'Run subagents');
    await vi.waitFor(() => {
      const snap = conversations.get(cwd);
      expect(snap?.status).toBe('ready');
      expect(snap?.entries.some((entry) => entry.kind === 'agent' && entry.text.includes('Subagent audit finished.'))).toBe(true);
    }, { timeout: 10_000 });

    const snap = conversations.get(cwd)!;
    // Child usage_update, available_commands_update, tool_call, and agent_message_chunk must not leak to parent.
    expect(snap.memoryTokens).toBeNull();
    expect(snap.commands).toEqual(initialCommands);
    expect(snap.entries.some((entry) => entry.kind === 'activity' && entry.id === 'sub-read-1')).toBe(false);
    expect(snap.entries.some((entry) => entry.kind === 'agent' && entry.text.includes('Auth middleware checks token expiry cleanly.'))).toBe(false);

    expect(snap.subagents).toHaveLength(1);
    const helper = snap.subagents![0]!;
    expect(helper.sessionId).toBe('sub-1');
    expect(helper.title).toBe('Audit auth middleware');
    expect(helper.description).toBe('Inspect token verification and expiry.');
    expect(helper.status).toBe('done');
    expect(helper.latestAction).toBe('Read src/auth.ts');
    expect(helper.finding).toBe('Auth middleware checks token expiry cleanly.');
    expect(helper.endedAt).toBeTypeOf('number');
    // Outgoing and incoming paired session_message must collapse into one task trace entry.
    expect(helper.trace.filter((entry) => entry.kind === 'task')).toHaveLength(1);
    expect(helper.trace.some((entry) => entry.kind === 'activity' && entry.paths.includes('src/auth.ts'))).toBe(true);
  });

  it('surfaces child requestPermission in the main conversation and toggles helper needs-input', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'), { timeout: 10_000 });

    conversations.send(cwd, roomId, 'Run subagent approval');
    await vi.waitFor(() => {
      const snap = conversations.get(cwd);
      expect(snap?.entries.some((entry) => entry.kind === 'permission' && entry.status === 'waiting')).toBe(true);
      expect(snap?.subagents?.find((sub) => sub.sessionId === 'sub-2')?.status).toBe('needs-input');
    }, { timeout: 10_000 });

    const perm = conversations.get(cwd)!.entries.find((entry) => entry.kind === 'permission' && entry.status === 'waiting');
    expect(perm?.kind).toBe('permission');
    if (perm?.kind === 'permission') {
      conversations.answerPermission(cwd, roomId, perm.requestId, 'allow');
    }

    await vi.waitFor(() => {
      const snap = conversations.get(cwd);
      expect(snap?.status).toBe('ready');
      expect(snap?.subagents?.find((sub) => sub.sessionId === 'sub-2')?.status).toBe('done');
    }, { timeout: 10_000 });
  });

  it('honors RFD null-clearing patches and caps trace length with truncated flag', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'), { timeout: 10_000 });

    conversations.send(cwd, roomId, 'Run subagent patches');
    await vi.waitFor(() => {
      const snap = conversations.get(cwd);
      expect(snap?.status).toBe('ready');
      expect(snap?.subagents?.find((sub) => sub.sessionId === 'sub-3')?.status).toBe('done');
    }, { timeout: 10_000 });

    const helper = conversations.get(cwd)!.subagents!.find((sub) => sub.sessionId === 'sub-3')!;
    expect(helper.title).toBe('');
    expect(helper.description).toBeUndefined();
    expect(helper.truncated).toBe(true);
    expect(helper.trace.length).toBeLessThanOrEqual(120);
    // Trimming must not shift shared message ref objects twice and corrupt the wrong trace entry.
    const taskEntries = helper.trace.filter((entry) => entry.kind === 'task');
    expect(taskEntries).toHaveLength(1);
    expect(taskEntries[0]?.text).toBe('Patched trim-safe message');
    expect(helper.trace.filter((entry) => entry.kind === 'activity' && entry.title.startsWith('After step '))).toHaveLength(5);
  });

  it('keeps background helper requestPermission alive after parent end_turn', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'), { timeout: 10_000 });

    conversations.send(cwd, roomId, 'Run background subagent approval');
    await vi.waitFor(() => {
      const snap = conversations.get(cwd);
      expect(snap?.status).toBe('ready');
      expect(snap?.entries.some((entry) => entry.kind === 'permission' && entry.status === 'waiting' && entry.childSessionId === 'sub-bg-approval')).toBe(true);
      expect(snap?.subagents?.find((sub) => sub.sessionId === 'sub-bg-approval')?.status).toBe('needs-input');
    }, { timeout: 10_000 });

    const perm = conversations.get(cwd)!.entries.find((entry) => entry.kind === 'permission' && entry.status === 'waiting');
    expect(perm?.kind).toBe('permission');
    if (perm?.kind === 'permission') {
      conversations.answerPermission(cwd, roomId, perm.requestId, 'allow');
    }

    await vi.waitFor(() => {
      expect(conversations.get(cwd)?.subagents?.find((sub) => sub.sessionId === 'sub-bg-approval')?.status).toBe('done');
    }, { timeout: 10_000 });
  });

  it('maps idle stopReason error to failed, deduplicates incoming-first recipientMessageId, and isolates session/load replay', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'), { timeout: 10_000 });

    conversations.send(cwd, roomId, 'Run failed subagent');
    await vi.waitFor(() => {
      const snap = conversations.get(cwd);
      expect(snap?.status).toBe('ready');
      expect(snap?.subagents?.find((sub) => sub.sessionId === 'sub-failed')?.status).toBe('failed');
    }, { timeout: 10_000 });

    const failedHelper = conversations.get(cwd)!.subagents!.find((sub) => sub.sessionId === 'sub-failed')!;
    expect(failedHelper.error).toBe('Helper crashed cleanly');
    expect(failedHelper.trace.filter((entry) => entry.kind === 'task')).toHaveLength(1);

    // Resume a session that replays child updates during session/load (before sessionId returns).
    const replayCwd = await mkdtemp(join(tmpdir(), 'ctxspace-subagents-replay-'));
    extraDirs.push(replayCwd);
    conversations.start(replayCwd, 'claude', null, { sessionId: '5e55a0e0-0000-4000-8000-000000000004', cwd: replayCwd });
    await vi.waitFor(() => expect(conversations.get(replayCwd)?.status).toBe('ready'), { timeout: 10_000 });
    const snap = conversations.get(replayCwd)!;
    expect(snap.memoryTokens).toBeNull();
    expect(snap.entries.some((entry) => entry.kind === 'activity' && entry.id === 'sub-replayed-tool')).toBe(false);
    expect(snap.entries.some((entry) => entry.kind === 'agent' && entry.text.includes('Child replay output.'))).toBe(false);
    expect(snap.entries.some((entry) => entry.kind === 'agent' && entry.text.includes('Parent replay done.'))).toBe(true);
    expect(snap.subagents?.find((sub) => sub.sessionId === 'sub-replayed-1')?.status).toBe('done');
  });

  it('reports subagentsReported per harness and finalizes stuck running helpers and steps on disconnect/removal', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'), { timeout: 10_000 });
    const codexId = conversations.joinParticipant(cwd, roomId, { agent: 'codex', contextScope: 'fresh' });
    const agyId = conversations.joinParticipant(cwd, roomId, { agent: 'antigravity', contextScope: 'fresh' });
    await vi.waitFor(() => {
      const parts = conversations.get(cwd)?.room?.participants ?? [];
      expect(parts.length).toBe(3);
      expect(parts.every((p) => p.status === 'ready')).toBe(true);
    }, { timeout: 10_000 });

    const parts = conversations.get(cwd)!.room!.participants;
    expect(parts.find((p) => p.agent === 'claude')?.subagentsReported).toBe(true);
    expect(parts.find((p) => p.id === codexId)?.subagentsReported).toBe(true);
    expect(parts.find((p) => p.id === agyId)?.subagentsReported).toBe(false);

    const claudeId = parts.find((p) => p.agent === 'claude')!.id;
    conversations.send(cwd, roomId, 'Run stuck subagent', { targetParticipantIds: [claudeId] });
    await vi.waitFor(() => {
      const stuck = conversations.get(cwd)?.subagents?.find((sub) => sub.sessionId === 'sub-stuck');
      expect(stuck?.status).toBe('running');
      expect(stuck?.trace.some((entry) => entry.kind === 'activity' && entry.status === 'in_progress')).toBe(true);
    }, { timeout: 10_000 });

    // Disconnect should flip stuck helper to unknown and mark its in_progress trace step stopped.
    const internalRooms = (conversations as unknown as { rooms: Map<string, { participants: Map<string, { adapter?: AcpCliAdapter }> }> }).rooms;
    internalRooms.get(cwd)?.participants.get(claudeId)?.adapter?.emit('connection_error', new Error('dropped'));
    await vi.waitFor(() => {
      const stuck = conversations.get(cwd)?.subagents?.find((sub) => sub.sessionId === 'sub-stuck');
      expect(stuck?.status).toBe('unknown');
      expect(stuck?.trace.some((entry) => entry.kind === 'activity' && entry.status === 'stopped')).toBe(true);
    }, { timeout: 10_000 });

    await conversations.removeParticipant(cwd, roomId, claudeId);
    expect(conversations.get(cwd)?.subagents?.some((sub) => sub.status === 'running')).toBeFalsy();
  });

  it('evicts the oldest finished helper from both adapter and room snapshot at 50 helpers', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'), { timeout: 10_000 });

    conversations.send(cwd, roomId, 'Run 51 subagents');
    await vi.waitFor(() => {
      const snap = conversations.get(cwd);
      expect(snap?.status).toBe('ready');
      expect(snap?.entries.some((entry) => entry.kind === 'agent' && entry.text.includes('Eviction test done.'))).toBe(true);
    }, { timeout: 10_000 });

    const subagents = conversations.get(cwd)!.subagents ?? [];
    expect(subagents).toHaveLength(50);
    expect(subagents.some((sub) => sub.sessionId === 'sub-evict-0')).toBe(false);
    expect(subagents.some((sub) => sub.sessionId === 'sub-evict-50')).toBe(true);
  });

  it('buffers chunks arriving before metadata, retains empty metadata upserts, and cancels pending requests on child cancel', () => {
    const adapter = new AcpCliAdapter({ executable: '', args: [], label: 'claude', contextSpaceMcp: false });
    const internal = adapter as unknown as {
      subagents: Map<string, {
        sessionId: string;
        parentSessionId: string;
        status: string;
        preInputStatus: string;
        pendingInputs: number;
        title: string;
        description?: string;
        finding?: string;
        latestAction?: string;
        error?: string;
        trace: { kind: string; text?: string }[];
        activities: Map<string, unknown>;
        sawRunning: boolean;
        startedAt: number;
        updatedAt: number;
        endedAt?: number;
        anchorEntryIndex: number;
      }>;
      pendingSubagentChunks: Map<string, { text: string; updatedAt: number }>;
      pendingPermissions: Map<string, {
        resolve: (response: { outcome: { outcome: string } }) => void;
        plan: Record<string, never>;
        childSessionId?: string;
        transport: unknown;
      }>;
      handleSubagentUpdate: (parentSessionId: string, update: Record<string, unknown>) => void;
      handleSubagentSessionMessage: (notificationSessionId: string, kindName: 'session_message' | 'session_message_chunk', update: Record<string, unknown>) => void;
    };

    const withdrawn: string[] = [];
    adapter.on('approval_withdrawn', (id: string) => withdrawn.push(id));

    // Register root child and grandchild, plus an unrelated sibling.
    internal.handleSubagentUpdate('root', { sessionId: 'c-parent', state: { state: 'running' } });
    internal.handleSubagentUpdate('c-parent', { sessionId: 'c-grand', state: { state: 'running' } });
    internal.handleSubagentUpdate('root', { sessionId: 'c-other', state: { state: 'running' } });

    // Metadata-only upsert followed by content chunk routes cleanly.
    internal.handleSubagentSessionMessage('root', 'session_message', {
      messageId: 'm-meta-first',
      recipientSessionId: 'c-parent',
    });
    internal.handleSubagentSessionMessage('root', 'session_message_chunk', {
      messageId: 'm-meta-first',
      content: { type: 'text', text: 'Task after empty metadata' },
    });
    expect(internal.subagents.get('c-parent')?.trace.some((t) => t.kind === 'task' && t.text === 'Task after empty metadata')).toBe(true);

    // Chunk arriving before metadata is buffered and flushed once metadata arrives.
    internal.handleSubagentSessionMessage('root', 'session_message_chunk', {
      messageId: 'm-chunk-first',
      content: { type: 'text', text: 'Early chunk ' },
    });
    internal.handleSubagentSessionMessage('root', 'session_message', {
      messageId: 'm-chunk-first',
      recipientSessionId: 'c-other',
      content: [{ type: 'text', text: 'final' }],
    });
    expect(internal.subagents.get('c-other')?.trace.some((t) => t.kind === 'task' && t.text === 'final')).toBe(true);

    const outcomes: Record<string, string> = {};
    internal.pendingPermissions.set('perm-grand', {
      resolve: (r) => { outcomes['perm-grand'] = r.outcome.outcome; },
      plan: {},
      childSessionId: 'c-grand',
      transport: {},
    });
    internal.pendingPermissions.set('perm-other', {
      resolve: (r) => { outcomes['perm-other'] = r.outcome.outcome; },
      plan: {},
      childSessionId: 'c-other',
      transport: {},
    });

    internal.handleSubagentUpdate('root', { sessionId: 'c-parent', state: { state: 'idle', stopReason: 'cancelled' } });
    expect(withdrawn).toEqual(['perm-grand']);
    expect(outcomes['perm-grand']).toBe('cancelled');
    expect(outcomes['perm-other']).toBeUndefined();
    expect(internal.pendingPermissions.has('perm-other')).toBe(true);

    // Explicit clear discards buffered chunk text without creating a trace entry.
    internal.handleSubagentSessionMessage('root', 'session_message_chunk', {
      messageId: 'm-clear-buf',
      content: { type: 'text', text: 'Should be discarded' },
    });
    internal.handleSubagentSessionMessage('root', 'session_message', {
      messageId: 'm-clear-buf',
      recipientSessionId: 'c-other',
      content: null,
    });
    expect(internal.subagents.get('c-other')?.trace.some((t) => t.text?.includes('Should be discarded'))).toBe(false);

    // Streamed task chunks refresh derived description, while explicit description stays preserved.
    internal.handleSubagentUpdate('root', { sessionId: 'c-derived', state: { state: 'running' } });
    internal.handleSubagentSessionMessage('root', 'session_message', {
      messageId: 'm-derived',
      recipientSessionId: 'c-derived',
      content: [{ type: 'text', text: 'Inspect ' }],
    });
    internal.handleSubagentSessionMessage('root', 'session_message_chunk', {
      messageId: 'm-derived',
      content: { type: 'text', text: 'auth' },
    });
    expect(internal.subagents.get('c-derived')?.description).toBe('Inspect auth');

    internal.handleSubagentUpdate('root', { sessionId: 'c-explicit', description: 'Pinned title', state: { state: 'running' } });
    internal.handleSubagentSessionMessage('root', 'session_message', {
      messageId: 'm-explicit',
      recipientSessionId: 'c-explicit',
      content: [{ type: 'text', text: 'Longer task text' }],
    });
    expect(internal.subagents.get('c-explicit')?.description).toBe('Pinned title');

    // Expired chunk buffers are discarded before replay when routing metadata arrives.
    internal.pendingSubagentChunks.set('root:stale-replay', { text: 'Expired chunk', updatedAt: Date.now() - 60_000 });
    internal.handleSubagentSessionMessage('root', 'session_message', {
      messageId: 'stale-replay',
      recipientSessionId: 'c-other',
    });
    expect(internal.subagents.get('c-other')?.trace.some((t) => t.text?.includes('Expired chunk'))).toBe(false);

    // TTL expiry removes stale entries even while below the 32-entry cap.
    internal.pendingSubagentChunks.set('stale-msg', { text: 'stale', updatedAt: Date.now() - 60_000 });
    internal.handleSubagentSessionMessage('root', 'session_message_chunk', {
      messageId: 'unowned-fresh',
      content: { type: 'text', text: 'fresh' },
    });
    expect(internal.pendingSubagentChunks.size).toBeLessThan(32);
    expect(internal.pendingSubagentChunks.has('stale-msg')).toBe(false);
    expect(internal.pendingSubagentChunks.has('root:unowned-fresh')).toBe(true);

    // Unowned pendingSubagentChunks stay bounded to 32 entries under bursty unowned traffic.
    for (let i = 0; i < 40; i += 1) {
      internal.handleSubagentSessionMessage('root', 'session_message_chunk', {
        messageId: `unowned-${i}`,
        content: { type: 'text', text: `chunk-${i}` },
      });
    }
    expect(internal.pendingSubagentChunks.size).toBeLessThanOrEqual(32);
    expect(internal.pendingSubagentChunks.has('root:unowned-39')).toBe(true);
  });
});
