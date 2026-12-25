import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AcpCliAdapter } from './AcpCliAdapter.js';
import type { ConversationSubagentStep } from './conversation-types.js';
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
    expect(helper.trace.at(-1)).toMatchObject({ kind: 'agent', text: 'Auth middleware checks token expiry cleanly.' });
    expect(helper.startedAt).toBeTypeOf('number');
    expect(helper.endedAt).toBeTypeOf('number');
    // Outgoing and incoming paired session_message must collapse into one task trace entry.
    expect(helper.trace.filter((entry) => entry.kind === 'task')).toHaveLength(1);
    expect(helper.trace.some((entry) => entry.kind === 'activity' && entry.paths.includes('src/auth.ts'))).toBe(true);
  });

  it('keeps what a helper is, and what each of its steps was for, wrote and took', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'), { timeout: 10_000 });
    const helper = (sessionId: string) => conversations.get(cwd)!.subagents!.find((sub) => sub.sessionId === sessionId)!;
    const command = () => helper('sub-expiry').trace.find((entry) => entry.kind === 'activity' && entry.tool === 'execute') as ConversationSubagentStep;
    const waiting = () => conversations.get(cwd)?.entries.find((entry) => entry.kind === 'permission' && entry.status === 'waiting');

    conversations.send(cwd, roomId, 'Ask three helpers');
    await vi.waitFor(() => expect(waiting()).toBeDefined(), { timeout: 10_000 });
    expect(helper('sub-expiry')).toMatchObject({ title: 'Check token expiry', description: 'general-purpose', model: 'Sonnet 5.6', status: 'needs-input' });
    expect(helper('sub-expiry').trace[0]).toMatchObject({ kind: 'task', text: expect.stringContaining('also when a clock is a little off') });
    // The model of the agent itself is not the one of its helper.
    expect(JSON.stringify(conversations.get(cwd)!.model ?? {})).not.toContain('Sonnet 5.6');
    expect(command()).toMatchObject({ title: 'cd app && npx vitest run src/auth', description: 'Run the sign-in tests', status: 'pending' });
    expect(helper('sub-other')).toMatchObject({ status: 'failed', error: 'the account reached its limit' });
    // What it thought is left out, and its answer is one piece.
    expect(helper('sub-ends').trace.map((entry) => entry.kind)).toEqual(['task', 'activity', 'agent']);

    const asked = waiting();
    if (asked?.kind === 'permission') conversations.answerPermission(cwd, roomId, asked.requestId, 'allow');
    await vi.waitFor(() => expect(command().output).toBe(2), { timeout: 10_000 });
    expect(command()).toMatchObject({ status: 'in_progress', startedAt: expect.any(Number) });
    expect(conversations.stepOutput(cwd, command().outputId)?.text).toBe('✓ refuses a missing token\n✓ accepts a fresh token');
    expect(JSON.stringify(conversations.get(cwd))).not.toContain('refuses a missing token');

    await conversations.stopTurn(cwd, roomId, conversations.get(cwd)!.turnId!);
    // The command went away with its helper.
    await vi.waitFor(() => expect(helper('sub-expiry').status).toBe('stopped'), { timeout: 10_000 });
    expect(command()).toMatchObject({ status: 'stopped', endedAt: expect.any(Number) });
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
    // Nobody knows when a helper of an earlier session worked.
    const replayed = snap.subagents!.find((sub) => sub.sessionId === 'sub-replayed-1')!;
    expect(replayed).not.toHaveProperty('startedAt');
    expect(replayed).not.toHaveProperty('endedAt');
    expect(replayed.trace.find((entry) => entry.kind === 'activity')).not.toHaveProperty('startedAt');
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
    const { updates: { subagents }, requests } = adapter as unknown as {
      updates: { subagents: {
        byId: Map<string, {
          sessionId: string;
          parentSessionId: string;
          status: string;
          preInputStatus: string;
          pendingInputs: number;
          title: string;
          description?: string;
          error?: string;
          trace: { kind: string; text?: string }[];
          activities: Map<string, unknown>;
          sawRunning: boolean;
          startedAt: number;
          updatedAt: number;
          endedAt?: number;
          anchorEntryIndex: number;
        }>;
        pendingChunks: Map<string, { text: string; updatedAt: number }>;
        update: (parentSessionId: string, update: Record<string, unknown>) => void;
        ownUpdate: (sessionId: string, update: Record<string, unknown>) => void;
        message: (notificationSessionId: string, kindName: 'session_message' | 'session_message_chunk', update: Record<string, unknown>) => void;
      } };
      requests: { permissions: Map<string, {
        resolve: (response: { outcome: { outcome: string } }) => void;
        plan: Record<string, never>;
        childSessionId?: string;
        transport: unknown;
      }> };
    };

    const withdrawn: string[] = [];
    adapter.on('approval_withdrawn', (id: string) => withdrawn.push(id));

    // Register root child and grandchild, plus an unrelated sibling.
    subagents.update('root', { sessionId: 'c-parent', state: { state: 'running' } });
    subagents.update('c-parent', { sessionId: 'c-grand', state: { state: 'running' } });
    subagents.update('root', { sessionId: 'c-other', state: { state: 'running' } });

    // Metadata-only upsert followed by content chunk routes cleanly.
    subagents.message('root', 'session_message', {
      messageId: 'm-meta-first',
      recipientSessionId: 'c-parent',
    });
    subagents.message('root', 'session_message_chunk', {
      messageId: 'm-meta-first',
      content: { type: 'text', text: 'Task after empty metadata' },
    });
    expect(subagents.byId.get('c-parent')?.trace.some((t) => t.kind === 'task' && t.text === 'Task after empty metadata')).toBe(true);

    // Chunk arriving before metadata is buffered and flushed once metadata arrives.
    subagents.message('root', 'session_message_chunk', {
      messageId: 'm-chunk-first',
      content: { type: 'text', text: 'Early chunk ' },
    });
    subagents.message('root', 'session_message', {
      messageId: 'm-chunk-first',
      recipientSessionId: 'c-other',
      content: [{ type: 'text', text: 'final' }],
    });
    expect(subagents.byId.get('c-other')?.trace.some((t) => t.kind === 'task' && t.text === 'final')).toBe(true);

    const outcomes: Record<string, string> = {};
    requests.permissions.set('perm-grand', {
      resolve: (r) => { outcomes['perm-grand'] = r.outcome.outcome; },
      plan: {},
      childSessionId: 'c-grand',
      transport: {},
    });
    requests.permissions.set('perm-other', {
      resolve: (r) => { outcomes['perm-other'] = r.outcome.outcome; },
      plan: {},
      childSessionId: 'c-other',
      transport: {},
    });

    subagents.update('root', { sessionId: 'c-parent', state: { state: 'idle', stopReason: 'cancelled' } });
    expect(withdrawn).toEqual(['perm-grand']);
    expect(outcomes['perm-grand']).toBe('cancelled');
    expect(outcomes['perm-other']).toBeUndefined();
    expect(requests.permissions.has('perm-other')).toBe(true);

    // Explicit clear discards buffered chunk text without creating a trace entry.
    subagents.message('root', 'session_message_chunk', {
      messageId: 'm-clear-buf',
      content: { type: 'text', text: 'Should be discarded' },
    });
    subagents.message('root', 'session_message', {
      messageId: 'm-clear-buf',
      recipientSessionId: 'c-other',
      content: null,
    });
    expect(subagents.byId.get('c-other')?.trace.some((t) => t.text?.includes('Should be discarded'))).toBe(false);

    // Streamed task chunks go to the task, and never stand in for what kind of helper it is.
    subagents.update('root', { sessionId: 'c-derived', state: { state: 'running' } });
    subagents.message('root', 'session_message', {
      messageId: 'm-derived',
      recipientSessionId: 'c-derived',
      content: [{ type: 'text', text: 'Inspect ' }],
    });
    subagents.message('root', 'session_message_chunk', {
      messageId: 'm-derived',
      content: { type: 'text', text: 'auth' },
    });
    expect(subagents.byId.get('c-derived')?.trace).toMatchObject([{ kind: 'task', text: 'Inspect auth' }]);
    expect(subagents.byId.get('c-derived')?.description).toBeUndefined();

    subagents.update('root', { sessionId: 'c-explicit', description: 'Pinned title', state: { state: 'running' } });
    subagents.message('root', 'session_message', {
      messageId: 'm-explicit',
      recipientSessionId: 'c-explicit',
      content: [{ type: 'text', text: 'Longer task text' }],
    });
    expect(subagents.byId.get('c-explicit')?.description).toBe('Pinned title');

    // A helper that was only announced has not ended, and one its agent lost sight of has, with what it was doing.
    subagents.update('root', { sessionId: 'c-lost', title: 'Lost' });
    expect(subagents.byId.get('c-lost')).toMatchObject({ status: 'unknown', startedAt: expect.any(Number) });
    expect(subagents.byId.get('c-lost')).not.toHaveProperty('endedAt');
    subagents.ownUpdate('c-lost', { sessionUpdate: 'tool_call', toolCallId: 'scan', title: 'Scan', kind: 'search', status: 'in_progress' });
    subagents.update('root', { sessionId: 'c-lost', state: { state: 'unknown' } });
    expect(subagents.byId.get('c-lost')).toMatchObject({ status: 'unknown', endedAt: expect.any(Number), trace: [{ status: 'stopped' }] });

    // A long history lets go of what is over, never of a task or of a command that still runs: its output stays one.
    const steps = (sessionId: string, id: string) => (subagents.byId.get(sessionId)!.trace as { kind: string; id?: string; outputId?: string; output?: number; status?: string }[])
      .filter((entry) => entry.kind === 'activity' && entry.id === id);
    const write = (id: string, data: string, sessionId = 'c-long') => subagents.ownUpdate(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: id, _meta: { terminal_output_delta: { data } } });
    const call = (id: string, status: string, sessionId = 'c-long') => subagents.ownUpdate(sessionId, { sessionUpdate: 'tool_call', toolCallId: id, title: id, kind: 'execute', status });
    subagents.update('root', { sessionId: 'c-long', state: { state: 'running' } });
    call('server', 'in_progress');
    write('server', 'starting');
    const [server] = steps('c-long', 'server');
    for (let i = 0; i < 130; i += 1) call(`short-${i}`, 'completed');
    write('server', 'ready');
    expect(steps('c-long', 'server')).toMatchObject([{ outputId: server!.outputId, output: 2 }]);
    expect(subagents.byId.get('c-long')!.trace).toHaveLength(120);

    // The same id for another command is another step, and what it writes goes to that one, also when the first makes room for it.
    subagents.ownUpdate('c-long', { sessionUpdate: 'tool_call_update', toolCallId: 'server', status: 'completed' });
    call('server', 'in_progress');
    write('server', 'again');
    expect(steps('c-long', 'server')).toMatchObject([{ status: 'in_progress', output: 1 }]);
    expect(steps('c-long', 'server')[0]!.outputId).not.toBe(server!.outputId);
    subagents.update('root', { sessionId: 'c-again', state: { state: 'running' } });
    call('build', 'in_progress', 'c-again');
    write('build', 'one', 'c-again');
    write('build', 'two', 'c-again');
    subagents.ownUpdate('c-again', { sessionUpdate: 'tool_call_update', toolCallId: 'build', status: 'completed' });
    call('build', 'in_progress', 'c-again');
    write('build', 'three', 'c-again');
    const both = steps('c-again', 'build');
    expect(both).toMatchObject([{ status: 'completed', output: 2 }, { status: 'in_progress', output: 1 }]);
    expect(both[1]!.outputId).not.toBe(both[0]!.outputId);

    // With nothing but tasks, the oldest of them goes, and an answer that is still written does not run into one.
    subagents.update('root', { sessionId: 'c-asked', state: { state: 'running' } });
    const ask = (id: string, fields: Record<string, unknown>, text: string) =>
      subagents.message('root', 'session_message', { messageId: id, ...fields, content: [{ type: 'text', text }] });
    for (let i = 0; i < 120; i += 1) ask(`asked-${i}`, { recipientSessionId: 'c-asked' }, `Task ${i}`);
    ask('found', { senderSessionId: 'c-asked' }, 'Found ');
    subagents.message('root', 'session_message_chunk', { messageId: 'found', content: { type: 'text', text: 'it.' } });
    expect(subagents.byId.get('c-asked')!.trace.slice(-2)).toMatchObject([{ kind: 'task', text: 'Task 119' }, { kind: 'finding', text: 'Found it.' }]);
    expect(subagents.byId.get('c-asked')!.trace[0]).toMatchObject({ text: 'Task 1' });

    // Expired chunk buffers are discarded before replay when routing metadata arrives.
    subagents.pendingChunks.set('root:stale-replay', { text: 'Expired chunk', updatedAt: Date.now() - 60_000 });
    subagents.message('root', 'session_message', {
      messageId: 'stale-replay',
      recipientSessionId: 'c-other',
    });
    expect(subagents.byId.get('c-other')?.trace.some((t) => t.text?.includes('Expired chunk'))).toBe(false);

    // TTL expiry removes stale entries even while below the 32-entry cap.
    subagents.pendingChunks.set('stale-msg', { text: 'stale', updatedAt: Date.now() - 60_000 });
    subagents.message('root', 'session_message_chunk', {
      messageId: 'unowned-fresh',
      content: { type: 'text', text: 'fresh' },
    });
    expect(subagents.pendingChunks.size).toBeLessThan(32);
    expect(subagents.pendingChunks.has('stale-msg')).toBe(false);
    expect(subagents.pendingChunks.has('root:unowned-fresh')).toBe(true);

    // Unowned pendingSubagentChunks stay bounded to 32 entries under bursty unowned traffic.
    for (let i = 0; i < 40; i += 1) {
      subagents.message('root', 'session_message_chunk', {
        messageId: `unowned-${i}`,
        content: { type: 'text', text: `chunk-${i}` },
      });
    }
    expect(subagents.pendingChunks.size).toBeLessThanOrEqual(32);
    expect(subagents.pendingChunks.has('root:unowned-39')).toBe(true);
  });
});
