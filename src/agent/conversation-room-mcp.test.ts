import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import type * as http from 'node:http';
import { readFileSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AcpCliAdapter } from './AcpCliAdapter.js';
import { Conversations } from './conversations.js';
import { getAcpMcpServer } from './acp-mcp-config.js';
import type { ConversationAgent } from './acp/catalogue.js';
import { registerConversationRoutes } from '../http/conversation-routes.js';
import { TerminalAccess } from '../terminal/routes.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../mcp/server.js';
import { MCP_ROLE_CEILING_ENV, MCP_ROOM_TOKEN_ENV, MCP_ROOM_TOKEN_FILE_ENV, MCP_ROOM_URL_ENV } from '../utils/constants.js';
import { enabledTools, type ToolContext } from '../mcp/tools.js';
import { roomTools, queryCallerMayChange } from '../mcp/room-tools.js';
import type { NexusFlowConfig } from '../types.js';

interface MockHandle {
  agent: ConversationAgent;
  adapter: AcpCliAdapter;
  sent: { text: string; notes?: string[]; resolve: () => void }[];
  startExtraEnvs: (Record<string, string> | undefined)[];
}

/** Agents then start in the order they joined. While each reads its skills from disk first, a later one can overtake. */
vi.mock('./conversation-commands.js', async (original) => ({
  ...await original<typeof import('./conversation-commands.js')>(),
  readWorkspaceSkillDescriptions: async () => new Map<string, string[]>(),
}));

function makeMockHandle(agent: ConversationAgent): MockHandle {
  const adapter = new AcpCliAdapter({ executable: '', args: [], label: agent, contextSpaceMcp: false });
  const handle: MockHandle = {
    agent,
    adapter,
    sent: [],
    startExtraEnvs: [],
  };
  const modes = agent === 'codex'
    ? [
      { value: 'read-only', label: 'Ask before edits' },
      { value: 'workspace-write', label: 'Accept workspace edits' },
    ]
    : [
      { value: 'default', label: 'Ask before edits' },
      { value: 'acceptEdits', label: 'Accept workspace edits' },
      { value: 'plan', label: 'Plan' },
    ];

  vi.spyOn(adapter, 'start').mockImplementation(async (...args) => {
    handle.startExtraEnvs.push(args[4]);
    const initialMode = agent === 'codex'
      ? (args[2] === 'workspace-write' ? 'workspace-write' : 'read-only')
      : (args[2] === 'workspace-write' ? 'acceptEdits' : 'default');
    adapter.emit('modes', { current: initialMode, options: modes });
    adapter.emit('mode', modes.find((m) => m.value === initialMode)?.label ?? initialMode);
  });
  vi.spyOn(adapter, 'send').mockImplementation((text, notes) => new Promise<void>((resolve) => {
    handle.sent.push({ text, notes, resolve });
  }));
  vi.spyOn(adapter, 'setMode').mockImplementation(async (modeId) => {
    adapter.emit('modes', { current: modeId, options: modes });
    adapter.emit('mode', modes.find((m) => m.value === modeId)?.label ?? modeId);
  });
  vi.spyOn(adapter, 'cancelTurn').mockImplementation(async () => {
    handle.sent.at(-1)?.resolve();
  });
  vi.spyOn(adapter, 'stop').mockImplementation(async () => {
    handle.sent.at(-1)?.resolve();
  });
  return handle;
}

function finishTurn(handle: MockHandle, reply?: string) {
  if (reply) handle.adapter.emit('message', reply);
  handle.adapter.emit('reply_complete');
  handle.sent.at(-1)?.resolve();
}

const mockConfig = {
  workspacesDir: '/tmp',
  projectsDir: '/tmp',
  defaultAssistant: 'claude',
  editor: 'code',
  repos: [],
} as unknown as NexusFlowConfig;

describe('participant-scoped room MCP tools and broker', () => {
  let cwd: string;
  let handles: MockHandle[];
  let conversations: Conversations;
  let app: Hono;
  let access: TerminalAccess;
  let sessionHeaders: Record<string, string>;

  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), 'room-mcp-'));
    handles = [];
    conversations = new Conversations((agent) => {
      const handle = makeMockHandle(agent);
      handles.push(handle);
      return handle.adapter;
    });
    conversations.setRoomBrokerUrl('http://127.0.0.1:43123/api/internal/conversation-room');
    access = new TerminalAccess();
    const { owner, token } = access.bootstrap();
    sessionHeaders = {
      cookie: `contextspace_terminal_owner=${owner}`,
      'x-contextspace-terminal': token,
      'sec-fetch-site': 'same-origin',
    };
    app = new Hono();
    registerConversationRoutes(app, async (id) => (id === 'demo' ? cwd : null), conversations, access);
  });

  afterEach(async () => {
    await conversations.dispose();
    await rm(cwd, { force: true, recursive: true });
    delete process.env[MCP_ROOM_URL_ENV];
    delete process.env[MCP_ROOM_TOKEN_ENV];
    delete process.env[MCP_ROOM_TOKEN_FILE_ENV];
  });

  const tokenOf = (handle: MockHandle) => {
    const file = handle.startExtraEnvs[0]![MCP_ROOM_TOKEN_FILE_ENV]!;
    expect(handle.startExtraEnvs[0]![MCP_ROOM_TOKEN_ENV]).toBeUndefined();
    return readFileSync(file, 'utf8').trim();
  };

  const postDashboard = (body: object) => app.request('/api/workspace/demo/conversation', {
    method: 'POST',
    headers: { ...sessionHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const getAgents = (token?: string) => app.request('/api/internal/conversation-room/agents', {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  const postMessage = (token: string | undefined, body: object) => app.request('/api/internal/conversation-room/message', {
    method: 'POST',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  it('authenticates participants strictly by ephemeral token, reports what each agent may do right now, and rejects revoked/stale tokens', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;
    const codexId = conversations.joinParticipant(cwd, roomId, { agent: 'codex', role: 'reviewer' });
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));

    const claudeTokenFile = handles[0]!.startExtraEnvs[0]![MCP_ROOM_TOKEN_FILE_ENV]!;
    const claudeToken = tokenOf(handles[0]!);
    const codexTokenFile = handles[1]!.startExtraEnvs[0]![MCP_ROOM_TOKEN_FILE_ENV]!;
    const codexToken = tokenOf(handles[1]!);
    expect(claudeToken).not.toBe(codexToken);
    expect(existsSync(claudeTokenFile)).toBe(true);

    expect((await getAgents()).status).toBe(401);
    expect((await getAgents('bogus')).status).toBe(401);

    const claudeListing = await (await getAgents(claudeToken)).json() as {
      callerParticipantId: string;
      callerMayChange: boolean;
      agents: { id: string; access: string }[];
    };
    expect(claudeListing.callerParticipantId).toBe(claudeId);
    expect(claudeListing.callerMayChange).toBe(true);
    expect(claudeListing.agents.map((agent) => [agent.id, agent.access])).toEqual([[claudeId, 'edits'], [codexId, 'asks']]);

    // Each agent has its own permission, and the answer follows it without a restart. One that asks first may change
    // the workspace (its harness asks the person); a read-only one may not.
    const mayChange = async (token: string) => (await (await getAgents(token)).json() as { callerMayChange: boolean }).callerMayChange;
    expect(await mayChange(codexToken)).toBe(true);
    await conversations.changeMode(cwd, roomId, 'plan', claudeId);
    expect([await mayChange(claudeToken), await mayChange(codexToken)]).toEqual([false, true]);
    await conversations.changeMode(cwd, roomId, 'acceptEdits', claudeId);
    expect([await mayChange(claudeToken), await mayChange(codexToken)]).toEqual([true, true]);

    // Disconnect + reconnect rotates token and invalidates the old generation token & file.
    handles[1]!.adapter.emit('connection_error', new Error('dropped'));
    expect((await getAgents(codexToken)).status).toBe(401);
    expect(existsSync(codexTokenFile)).toBe(false);
    conversations.joinParticipant(cwd, roomId, { agent: 'codex', reconnectParticipantId: codexId });
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === codexId)?.status).toBe('ready'));
    const nextCodexToken = tokenOf(handles[2]!);
    expect(nextCodexToken).not.toBe(codexToken);
    expect((await getAgents(codexToken)).status).toBe(401);
    expect((await getAgents(nextCodexToken)).status).toBe(200);

    // Removal permanently revokes the token.
    await conversations.removeParticipant(cwd, roomId, codexId);
    expect((await getAgents(nextCodexToken)).status).toBe(401);
  });

  it('holds an agent alone in the chat to its permission too', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const token = tokenOf(handles[0]!);
    const mayChange = async () => (await (await getAgents(token)).json() as { callerMayChange: boolean }).callerMayChange;
    expect(await mayChange()).toBe(true);
    await conversations.changeMode(cwd, roomId, 'plan');
    expect(await mayChange()).toBe(false);
    await conversations.changeMode(cwd, roomId, 'default');
    expect(await mayChange()).toBe(true);
  });

  it('deduplicates messageId, rejects mismatched payload collisions, enforces Auto (3) hop cap + Continue (+3), counts broadcast recipients, and isolates human exchanges', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const codexId = conversations.joinParticipant(cwd, roomId, { agent: 'codex' });
    const agyId = conversations.joinParticipant(cwd, roomId, { agent: 'antigravity' });
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));

    const claudeToken = tokenOf(handles[0]!);
    const codexToken = tokenOf(handles[1]!);

    // Coarsens reported usage limits and memory inside list_room_agents.
    handles[0]!.adapter.emit('memory', 47_000);
    handles[0]!.adapter.emit('quota', { contextWindow: { usedTokens: 47_000, maxTokens: 100_000 } });
    handles[0]!.adapter.emit('limits', {
      status: 'warning',
      resetsAt: null,
      windows: [{ label: 'Weekly limit', usedPercent: 84, resetsAt: null, status: 'warning' }],
    });
    const listing = await (await getAgents(claudeToken)).json() as {
      agents: { alias: string; memoryTokens: number | null; limits: { windows: { usedPercent: number | null }[] } | null }[];
    };
    const claudeSummary = listing.agents.find((a) => a.alias === 'Claude')!;
    expect(claudeSummary.memoryTokens).toBe(40_000);
    expect(claudeSummary.limits?.windows[0]?.usedPercent).toBe(80);

    // First message uses hop 1; repeating same messageId returns cached result; different payload returns 409.
    const r1 = await (await postMessage(claudeToken, { to: 'Codex', message: 'Hop 1', messageId: 'm-1' })).json();
    const r1Dup = await (await postMessage(claudeToken, { to: 'Codex', message: 'Hop 1', messageId: 'm-1' })).json();
    expect(r1).toMatchObject({ status: 'queued', hop: 1, hopsRemaining: 2 });
    // Codex reports no limits: nothing to say. (Claude, at 84% of its week, is not the recipient.)
    expect(r1).not.toHaveProperty('limitNote');
    expect(r1Dup).toEqual(r1);
    expect((await postMessage(claudeToken, { to: 'Codex', message: 'Different text', messageId: 'm-1' })).status).toBe(409);
    await vi.waitFor(() => expect(handles[1]!.sent).toHaveLength(1));
    finishTurn(handles[1]!, 'Got hop 1');
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === codexId)?.status).toBe('ready'));

    // Broadcast to 'all' counts 2 recipients (hops 2 and 3).
    const rAll = await (await postMessage(claudeToken, { to: 'all', message: 'Broadcast', messageId: 'm-all' })).json();
    expect(rAll).toMatchObject({ status: 'queued', hop: 3, hopsRemaining: 0 });
    await vi.waitFor(() => {
      expect(handles[1]!.sent).toHaveLength(2);
      expect(handles[2]!.sent).toHaveLength(1);
    });
    finishTurn(handles[1]!, 'Codex broadcast');
    finishTurn(handles[2]!, 'Agy broadcast');
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === agyId)?.status).toBe('ready'));

    // Continue rejects when exchange is not paused.
    expect((await postDashboard({ action: 'continue-agent-talk', id: roomId, extraHops: 3 })).status).toBe(409);

    // 4th hop pauses at the cap.
    const rPausedRes = await postMessage(claudeToken, { to: 'Codex', message: 'Hop 4 paused', messageId: 'm-4' });
    expect(rPausedRes.status).toBe(200);
    const rPaused = await rPausedRes.json() as { status: string; hopsRemaining: number };
    expect(rPaused).toMatchObject({ status: 'paused', hopsRemaining: 0 });
    expect(handles[1]!.sent).toHaveLength(2);

    // Switching Auto -> Ask before Continue must NOT auto-approve paused hops.
    expect((await postDashboard({ action: 'room-settings', id: roomId, agentTalkMode: 'ask' })).status).toBe(200);
    expect((await postDashboard({ action: 'continue-agent-talk', id: roomId, extraHops: 3 })).status).toBe(200);
    expect(handles[1]!.sent).toHaveLength(2);
    const askHop = conversations.get(cwd)!.room!.pendingHops.find((h) => h.status === 'waiting')!;
    expect(askHop.reason).toBe('ask');
    // A page outside the chat sees the same: three delivered, one that waits for the person.
    const feed = conversations.agentMessages(cwd);
    expect(feed.items.map(({ text, to, status }) => [text, to, status])).toEqual([
      ['Hop 1', 'Codex', 'delivered'], ['Broadcast', 'Codex', 'delivered'], ['Broadcast', 'Antigravity', 'delivered'], ['Hop 4 paused', 'Codex', 'waiting'],
    ]);
    expect(new Set(feed.items.map(({ exchangeId }) => exchangeId))).toEqual(new Set([feed.activeExchange!.exchangeId]));
    expect(feed.items.at(-1)).toMatchObject({ id: askHop.hopId, kind: 'waiting', reason: 'ask', at: expect.any(Number) });
    expect(feed.waitingCount).toBe(1);
    expect((await postDashboard({ action: 'hop-decision', id: roomId, hopId: askHop.hopId, decision: 'allow' })).status).toBe(200);
    await vi.waitFor(() => expect(handles[1]!.sent).toHaveLength(3));
    expect(handles[1]!.sent[2]!.text).toContain('Hop 4 paused');
    finishTurn(handles[1]!, 'Got hop 4');
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === codexId)?.status).toBe('ready'));

    // Human send starts a new exchange with a fresh hop budget; an agent still working on the earlier message joins it.
    expect((await postDashboard({ action: 'room-settings', id: roomId, agentTalkMode: 'auto' })).status).toBe(200);
    conversations.send(cwd, roomId, 'Old exchange turn', { targetParticipantIds: [codexId] });
    conversations.send(cwd, roomId, 'Human interrupt', { targetParticipantIds: [agyId] });
    expect(conversations.get(cwd)?.room?.activeExchange).toMatchObject({ hopsUsed: 0, hopLimit: 3, paused: false });
    const whileWorking = await (await postMessage(codexToken, { to: 'Claude', message: 'My part is ready', messageId: 'm-working' })).json();
    expect(whileWorking).toMatchObject({ status: 'queued', hop: 1, hopsRemaining: 2 });
    await vi.waitFor(() => expect(handles[0]!.sent.at(-1)!.text).toContain('My part is ready'));
    finishTurn(handles[0]!, 'Good');
    finishTurn(handles[1]!, 'Old done');
    finishTurn(handles[2]!, 'Human ack');
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));
    const rReset = await (await postMessage(claudeToken, { to: 'Codex', message: 'Fresh exchange', messageId: 'm-new' })).json();
    expect(rReset).toMatchObject({ status: 'queued', hop: 2, hopsRemaining: 1 });
    // The sender hears that the recipient is close to its limit, and a retry gets the same answer.
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === codexId)?.status).toBe('working'));
    const toClaude = await (await postMessage(codexToken, { to: 'Claude', message: 'Please check', messageId: 'm-near' })).json();
    expect(toClaude).toMatchObject({ status: 'queued', limitNote: 'Claude has used ~80% of its weekly limit.' });
    expect(await (await postMessage(codexToken, { to: 'Claude', message: 'Please check', messageId: 'm-near' })).json()).toEqual(toClaude);
  });

  it('supports Ask approval, invalidates waiting gates when switching to Off, handles non-blocking ping-pong, and drops cancelled queued messages without leaking them into deltas', async () => {
    const roomId = conversations.start(cwd, 'claude', null);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;
    const codexId = conversations.joinParticipant(cwd, roomId, { agent: 'codex' });
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));
    const claudeToken = tokenOf(handles[0]!);
    const codexToken = tokenOf(handles[1]!);

    // Ask mode holds hop until approved.
    expect((await postDashboard({ action: 'room-settings', id: roomId, agentTalkMode: 'ask' })).status).toBe(200);
    const ask1 = await (await postMessage(claudeToken, { to: 'Codex', message: 'Needs ok', messageId: 'ask-1' })).json() as { status: string; hopIds: string[] };
    expect(ask1.status).toBe('awaiting_approval');
    expect(handles[1]!.sent).toHaveLength(0);
    expect((await postDashboard({ action: 'hop-decision', id: roomId, hopId: ask1.hopIds[0], decision: 'allow' })).status).toBe(200);
    await vi.waitFor(() => expect(handles[1]!.sent).toHaveLength(1));
    finishTurn(handles[1]!, 'Approved');
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === codexId)?.status).toBe('ready'));

    // Switching Ask -> Off cancels waiting gates and rejects stale allow with 409.
    const ask2 = await (await postMessage(claudeToken, { to: 'Codex', message: 'Cancel me', messageId: 'ask-2' })).json() as { hopIds: string[] };
    expect((await postDashboard({ action: 'room-settings', id: roomId, agentTalkMode: 'off' })).status).toBe(200);
    expect((await postDashboard({ action: 'hop-decision', id: roomId, hopId: ask2.hopIds[0], decision: 'allow' })).status).toBe(409);
    const blocked = await (await postMessage(claudeToken, { to: 'Codex', message: 'Blocked', messageId: 'off-1' })).json();
    expect(blocked).toMatchObject({ status: 'blocked' });

    // Agent prose @mentions never auto-dispatch.
    expect((await postDashboard({ action: 'room-settings', id: roomId, agentTalkMode: 'auto' })).status).toBe(200);
    conversations.send(cwd, roomId, 'Talk prose only', { targetParticipantIds: [claudeId] });
    finishTurn(handles[0]!, '@Codex please check this prose mention');
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(handles[1]!.sent).toHaveLength(1);

    // Non-blocking ping-pong: both agents are working when calling message_agent and neither deadlocks.
    conversations.send(cwd, roomId, 'Start Claude', { targetParticipantIds: [claudeId] });
    const ping1 = await (await postMessage(claudeToken, { to: 'Codex', message: 'Ping Codex', messageId: 'pp-1' })).json();
    expect(ping1).toMatchObject({ status: 'queued' });
    await vi.waitFor(() => expect(handles[1]!.sent).toHaveLength(2));
    // While Claude is still working, Codex replies back via message_agent -> returns queued immediately.
    const ping2 = await (await postMessage(codexToken, { to: 'Claude', message: 'Pong Claude', messageId: 'pp-2' })).json();
    expect(ping2).toMatchObject({ status: 'queued' });
    // Before Claude finishes, Codex's queued message must NOT already be in room.entries.
    expect(conversations.get(cwd)?.entries.some((e) => e.kind === 'agent' && e.text === 'Pong Claude')).toBe(false);
    finishTurn(handles[1]!, 'Codex done');
    finishTurn(handles[0]!, 'Claude done');
    await vi.waitFor(() => expect(handles[0]!.sent).toHaveLength(3));
    expect(handles[0]!.sent[2]!.text).toContain('Pong Claude');
    // Subsequent Claude prose must not merge into an agent-to-agent entry.
    finishTurn(handles[0]!, 'Claude reply after pong');
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true));

    // Ask mode 4th-hop allow sets paused=true so Continue (+3) unblocks cleanly instead of deadlocking.
    expect((await postDashboard({ action: 'room-settings', id: roomId, agentTalkMode: 'ask' })).status).toBe(200);
    conversations.send(cwd, roomId, 'Fresh ask exchange', { targetParticipantIds: [conversations.get(cwd)!.room!.participants[0]!.id] });
    finishTurn(handles[0]!, 'Ready');
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const h1 = await (await postMessage(claudeToken, { to: 'Codex', message: 'Ask 1', messageId: 'ah-1' })).json() as { hopIds: string[] };
    const h2 = await (await postMessage(claudeToken, { to: 'Codex', message: 'Ask 2', messageId: 'ah-2' })).json() as { hopIds: string[] };
    const h3 = await (await postMessage(claudeToken, { to: 'Codex', message: 'Ask 3', messageId: 'ah-3' })).json() as { hopIds: string[] };
    const h4 = await (await postMessage(claudeToken, { to: 'Codex', message: 'Ask 4', messageId: 'ah-4' })).json() as { hopIds: string[] };
    expect((await postDashboard({ action: 'hop-decision', id: roomId, hopId: h1.hopIds[0], decision: 'allow' })).status).toBe(200);
    expect((await postDashboard({ action: 'hop-decision', id: roomId, hopId: h2.hopIds[0], decision: 'allow' })).status).toBe(200);
    expect((await postDashboard({ action: 'hop-decision', id: roomId, hopId: h3.hopIds[0], decision: 'allow' })).status).toBe(200);
    expect((await postDashboard({ action: 'hop-decision', id: roomId, hopId: h4.hopIds[0], decision: 'allow' })).status).toBe(409);
    expect(conversations.get(cwd)?.room?.activeExchange?.paused).toBe(true);
    expect((await postDashboard({ action: 'continue-agent-talk', id: roomId, extraHops: 3 })).status).toBe(200);
    expect((await postDashboard({ action: 'hop-decision', id: roomId, hopId: h4.hopIds[0], decision: 'allow' })).status).toBe(200);
  });

  it('registers roomTools conditionally by env, rejects spoofed "from", and never lets extraEnv override MCP_ROLE_CEILING_ENV', async () => {
    const namesWithoutEnv = enabledTools(mockConfig, 'developer').map((t) => t.name);
    expect(namesWithoutEnv).not.toContain('list_room_agents');
    expect(namesWithoutEnv).not.toContain('message_agent');

    process.env[MCP_ROOM_URL_ENV] = 'http://127.0.0.1:43123/api/internal/conversation-room';
    process.env[MCP_ROOM_TOKEN_ENV] = 'token-123';
    expect(enabledTools(mockConfig, 'developer').map((t) => t.name)).toEqual(expect.arrayContaining(['list_room_agents', 'message_agent']));
    expect(enabledTools(mockConfig, 'review').map((t) => t.name)).toEqual(expect.arrayContaining(['list_room_agents', 'message_agent']));
    expect(enabledTools(mockConfig, 'readonly').map((t) => t.name)).toContain('list_room_agents');
    expect(enabledTools(mockConfig, 'readonly').map((t) => t.name)).not.toContain('message_agent');

    const msgTool = roomTools.find((t) => t.name === 'message_agent')!;
    const spoofed = await msgTool.handler(
      { to: 'Codex', message: 'spoof', messageId: 'sp-1', from: 'Codex' },
      { config: mockConfig, workspacePath: cwd } as ToolContext,
    );
    expect(spoofed.isError).toBe(true);

    const serverConfig = getAcpMcpServer(cwd, 'review', {
      [MCP_ROLE_CEILING_ENV]: 'developer',
      [MCP_ROOM_URL_ENV]: 'http://127.0.0.1:9999/api/internal/conversation-room',
      [MCP_ROOM_TOKEN_ENV]: 'tok',
    }) as { env: { name: string; value: string }[] };
    expect(serverConfig.env).toEqual(expect.arrayContaining([
      { name: MCP_ROLE_CEILING_ENV, value: 'review' },
      { name: MCP_ROOM_URL_ENV, value: 'http://127.0.0.1:9999/api/internal/conversation-room' },
      { name: MCP_ROOM_TOKEN_ENV, value: 'tok' },
    ]));

    // Reject non-loopback broker URLs and non-token file contents.
    const listTool = roomTools.find((t) => t.name === 'list_room_agents')!;
    process.env[MCP_ROOM_URL_ENV] = 'https://evil.example/api/internal/conversation-room';
    expect(enabledTools(mockConfig, 'developer').map((t) => t.name)).not.toContain('list_room_agents');
    const nonLoopback = await listTool.handler({}, { config: mockConfig, workspacePath: cwd } as ToolContext);
    expect(nonLoopback.isError).toBe(true);

    const bogusFile = join(cwd, 'not-a-token.txt');
    writeFileSync(bogusFile, 'root:x:0:0:root:/root:/bin/bash\n', 'utf8');
    delete process.env[MCP_ROOM_TOKEN_ENV];
    process.env[MCP_ROOM_URL_ENV] = 'http://127.0.0.1:43123/api/internal/conversation-room';
    process.env[MCP_ROOM_TOKEN_FILE_ENV] = bogusFile;
    expect(enabledTools(mockConfig, 'developer').map((t) => t.name)).not.toContain('list_room_agents');
    const bogusToken = await listTool.handler({}, { config: mockConfig, workspacePath: cwd } as ToolContext);
    expect(bogusToken.isError).toBe(true);
  });

  it('delivers room broker env to Claude fake-acp-agent on session/new and round-trips roomTools over real loopback HTTP', async () => {
    const fake = fileURLToPath(new URL('./fixtures/fake-acp-agent.mjs', import.meta.url));
    const adapters: AcpCliAdapter[] = [];
    const liveConversations = new Conversations((agent) => {
      const adapter = new AcpCliAdapter({
        executable: process.execPath,
        args: [fake, '--profile', join(dirname(fake), 'acp-profiles', agent + '.json')],
        label: agent,
        harness: agent,
      });
      adapters.push(adapter);
      return adapter;
    });
    const liveApp = new Hono();
    registerConversationRoutes(liveApp, async (id) => (id === 'demo' ? cwd : null), liveConversations, access);
    let server: http.Server | undefined;
    try {
      const bound = await new Promise<{ port: number; server: http.Server }>((resolve) => {
        const s = serve({ fetch: liveApp.fetch, port: 0, hostname: '127.0.0.1' }, (info) => {
          resolve({ port: info.port, server: s as http.Server });
        });
      });
      server = bound.server;
      const brokerUrl = `http://127.0.0.1:${bound.port}/api/internal/conversation-room`;
      liveConversations.setRoomBrokerUrl(brokerUrl);

      const roomId = liveConversations.start(cwd, 'claude', null);
      await vi.waitFor(() => expect(liveConversations.get(cwd)?.status).toBe('ready'), { timeout: 10_000 });
      const claudeId = liveConversations.get(cwd)!.room!.participants[0]!.id;
      liveConversations.joinParticipant(cwd, roomId, { agent: 'codex' });
      await vi.waitFor(() => expect(liveConversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true), { timeout: 10_000 });

      liveConversations.send(cwd, roomId, 'Report session delivery', { targetParticipantIds: [claudeId] });
      await vi.waitFor(() => {
        expect(liveConversations.get(cwd)?.entries.some((e) => e.kind === 'agent' && e.text.includes(MCP_ROOM_TOKEN_FILE_ENV))).toBe(true);
      }, { timeout: 10_000 });

      const deliveryText = liveConversations.get(cwd)!.entries.find((e) => e.kind === 'agent')!.text;
      const delivery = JSON.parse(deliveryText) as { mcpServers: { env: { name: string; value: string }[] }[] };
      const envEntries = delivery.mcpServers[0]!.env;
      const injectedUrl = envEntries.find((e) => e.name === MCP_ROOM_URL_ENV)?.value;
      const injectedTokenFile = envEntries.find((e) => e.name === MCP_ROOM_TOKEN_FILE_ENV)?.value;
      expect(envEntries.find((e) => e.name === MCP_ROOM_TOKEN_ENV)).toBeUndefined();
      expect(injectedUrl).toBe(brokerUrl);
      expect(injectedTokenFile).toBeTruthy();
      expect(readFileSync(injectedTokenFile!, 'utf8').trim()).toMatch(/^[0-9a-f]{64}$/);

      process.env[MCP_ROOM_URL_ENV] = injectedUrl!;
      process.env[MCP_ROOM_TOKEN_FILE_ENV] = injectedTokenFile!;
      const listTool = roomTools.find((t) => t.name === 'list_room_agents')!;
      const listResult = await listTool.handler({}, { config: mockConfig, workspacePath: cwd } as ToolContext);
      expect(listResult.isError).toBeUndefined();
      const parsed = JSON.parse(listResult.content[0]!.text) as { agents: { alias: string }[]; callerMayChange: boolean };
      expect(parsed.callerMayChange).toBe(true);
      expect(parsed.agents.map((a) => a.alias)).toEqual(expect.arrayContaining(['Claude', 'Codex']));

      const msgTool = roomTools.find((t) => t.name === 'message_agent')!;
      const msgResult = await msgTool.handler(
        { to: 'Codex', message: 'Hello over loopback MCP', messageId: 'loop-1' },
        { config: mockConfig, workspacePath: cwd } as ToolContext,
      );
      expect(msgResult.isError).toBeUndefined();
      expect(JSON.parse(msgResult.content[0]!.text)).toMatchObject({ status: 'queued', hop: 1, hopsRemaining: 2 });

      // What the agent may do follows its permission in the chat rather than the launch-time MCP profile.
      expect(await queryCallerMayChange()).toBe(true);
      await vi.waitFor(() => {
        expect(liveConversations.get(cwd)?.room?.participants.every((p) => p.status === 'ready')).toBe(true);
      }, { timeout: 10_000 });

      // Room-bound MCP server of an agent that may edit still blocks global skill writes.
      const roomMcp = createMcpServer({ workspacePath: cwd, role: 'developer' });
      const roomClient = new Client({ name: 'room-policy-test', version: '1' });
      const [roomClientTransport, roomServerTransport] = InMemoryTransport.createLinkedPair();
      try {
        await roomMcp.connect(roomServerTransport);
        await roomClient.connect(roomClientTransport);
        const globalSkill = await roomClient.callTool({
          name: 'create_skill',
          arguments: { title: 'Global', description: 'Should fail', content: 'Body', id: 'g-skill', scope: 'global' },
        });
        expect(globalSkill).toMatchObject({
          isError: true,
          content: [{ text: expect.stringContaining('workspace-scoped skills') }],
        });

        // A read-only agent cannot change the workspace through our tools.
        adapters[0]!.emit('modes', { current: 'plan', options: [{ value: 'default', label: 'Ask' }, { value: 'plan', label: 'Plan' }] });
        expect(await queryCallerMayChange()).toBe(false);
        expect(await roomClient.callTool({ name: 'sync_workspace', arguments: {} })).toMatchObject({
          isError: true,
          content: [{ text: expect.stringContaining('does not let this agent') }],
        });
        // It can still reach the person, and still read.
        for (const name of ['request_user_input', 'show_in_reader', 'suggest_next', 'get_screen_context', 'read_plan']) {
          expect(JSON.stringify(await roomClient.callTool({ name, arguments: {} })), name).not.toContain('does not let this agent');
        }
        for (const name of ['change_plan', 'add_knowledge', 'commit_workspace', 'annotate_document', 'set_current_step']) {
          expect(JSON.stringify(await roomClient.callTool({ name, arguments: {} })), name).toContain('does not let this agent');
        }
        adapters[0]!.emit('modes', { current: 'default', options: [{ value: 'default', label: 'Ask' }, { value: 'plan', label: 'Plan' }] });
        expect(await queryCallerMayChange()).toBe(true);

        // Without its token the agent cannot be told apart, so the tools stay closed.
        rmSync(injectedTokenFile!, { force: true });
        const afterRevoke = await roomClient.callTool({ name: 'sync_workspace', arguments: {} });
        expect(afterRevoke).toMatchObject({
          isError: true,
          content: [{ text: expect.stringContaining('does not let this agent') }],
        });
      } finally {
        await roomClient.close();
        await roomMcp.close();
      }

      // Standalone MCP server without room env vars is unaffected by the chat's permissions.
      delete process.env[MCP_ROOM_URL_ENV];
      delete process.env[MCP_ROOM_TOKEN_FILE_ENV];
      const standaloneMcp = createMcpServer({ role: 'developer' });
      const standaloneClient = new Client({ name: 'standalone-policy-test', version: '1' });
      const [standaloneClientTransport, standaloneServerTransport] = InMemoryTransport.createLinkedPair();
      try {
        await standaloneMcp.connect(standaloneServerTransport);
        await standaloneClient.connect(standaloneClientTransport);
        const standaloneResult = await standaloneClient.callTool({ name: 'sync_workspace', arguments: {} });
        expect(JSON.stringify(standaloneResult)).not.toContain('does not let this agent');
      } finally {
        await standaloneClient.close();
        await standaloneMcp.close();
      }
    } finally {
      liveConversations.setRoomBrokerUrl(null);
      await liveConversations.dispose();
      if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
  });
});
