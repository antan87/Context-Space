import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AcpCliAdapter } from '../agent/AcpCliAdapter.js';
import { CHAT_HARNESSES } from '../agent/acp/catalogue.js';
import { cacheChatAgents, inspectChatAgents } from '../agent/acp/installation.js';
import type { ChatHarness } from '../agent/acp/types.js';
import { applyChanges, CHAT_CHANGES } from '../agent/conversation-changes.js';
import type { ConversationSnapshot } from '../agent/conversation-types.js';
import { Conversations } from '../agent/conversations.js';
import { TerminalAccess } from '../terminal/routes.js';
import * as sessionFinder from '../core/sessions/session-finder.js';
import { upgradeWorkspaceToRunningVersion } from '../workspaces/refresh.js';
import { registerConversationRoutes } from './conversation-routes.js';

vi.mock('../workspaces/refresh.js', () => ({ upgradeWorkspaceToRunningVersion: vi.fn(async () => false) }));

const route = '/api/workspace/demo/conversation';
let cwd: string;
let app: Hono;
let conversations: Conversations;
let access: TerminalAccess;
let sessionHeaders: Record<string, string>;
const fixture = fileURLToPath(new URL('../agent/fixtures/fake-acp-agent.mjs', import.meta.url));

beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), 'conversation-'));
  for (const harness of ['.claude', '.agents']) {
    const dir = join(cwd, harness, 'skills', 'grill-me');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'SKILL.md'), '---\nname: grill-me\ndescription: Interview the user about a design.\n---\n');
  }
  access = new TerminalAccess();
  const { owner, token } = access.bootstrap();
  sessionHeaders = { cookie: `contextspace_terminal_owner=${owner}`, 'x-contextspace-terminal': token, 'sec-fetch-site': 'same-origin' };
  conversations = new Conversations((agent) => new AcpCliAdapter({
    executable: process.execPath, args: [fixture, '--profile', join(dirname(fixture), 'acp-profiles', agent + '.json')],
    label: agent, harness: agent, formElicitation: true, urlElicitation: true, modelSelectionTimeoutMs: 2_000,
  }), undefined, () => cwd);
  app = new Hono();
  registerConversationRoutes(app, async (id) => id === 'demo' ? cwd : null, conversations, access);
});

afterEach(async () => {
  await conversations.dispose();
  await rm(cwd, { force: true, recursive: true, maxRetries: 5, retryDelay: 100 });
});

const post = (body: object, url = route) => app.request(url, {
  method: 'POST', headers: { ...sessionHeaders, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

async function start(agent: 'claude' | 'codex' | 'antigravity', id: string | null = null) {
  const response = await post({ action: 'start', agent, id });
  expect(response.status).toBe(202);
  const started = (await response.json()).id as string;
  await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'), { timeout: 5_000 });
  return started;
}

async function readReconnectedSnapshot() {
  const stream = await app.request(route, { headers: sessionHeaders });
  const reader = stream.body!.getReader();
  try {
    const { value } = await reader.read();
    const line = new TextDecoder().decode(value).split('\n').find((row) => row.startsWith('data: '));
    return JSON.parse(line!.slice(6));
  } finally {
    await reader.cancel();
  }
}

/** A chat of any length, edited in place like a live one, and the messages a reader of its stream gets. */
async function followChat(messages: number, headers: Record<string, string>) {
  const chat = {
    id: 'room', agent: 'claude', agentName: 'Claude', status: 'working', commands: null, model: null, effort: null, modeName: null, mode: null, memoryTokens: null,
    entries: Array.from({ length: messages }, (_, n) => ({ kind: n % 2 ? 'agent' : 'user', text: `Message ${n} ${'words '.repeat(150)}` })),
  } as ConversationSnapshot & { entries: { kind: 'user' | 'agent'; text: string }[] };
  let publish = () => {};
  const picker = new Hono();
  registerConversationRoutes(picker, async () => cwd, {
    get: () => chat, subscribe: (_cwd: string, listener: () => void) => { publish = listener; return () => {}; },
  } as unknown as Conversations, access);
  const reader = (await picker.request(route, { headers: { ...sessionHeaders, ...headers } })).body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  const next = async (): Promise<string> => {
    for (;;) {
      const end = buffer.indexOf('\n\n');
      if (end >= 0) {
        const event = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (event.startsWith('data: ')) return event.slice(6);
        continue;
      }
      const { value, done } = await reader.read();
      if (done) throw new Error('The stream ended.');
      buffer += value;
    }
  };
  return { chat, next, publish: () => publish(), close: () => reader.cancel() };
}

describe('the chat stream', () => {
  it.each([10, 100, 1_000])('sends one more character in under 2 KB with %i messages', async (messages) => {
    const { chat, next, publish, close } = await followChat(messages, { Accept: `text/event-stream; ${CHAT_CHANGES}` });
    try {
      let page = JSON.parse(await next());
      expect(page).toEqual(chat);
      chat.entries.at(-1)!.text += 'x';
      publish();
      const message = await next();
      expect(message.length).toBeLessThan(2_000);
      page = applyChanges(page, JSON.parse(message));
      expect(page).toEqual(chat);
      // Another conversation in the same workspace is a new chat, not a change to this one.
      Object.assign(chat, { id: 'next', entries: [] });
      publish();
      expect(JSON.parse(await next())).toEqual(chat);
    } finally {
      await close();
    }
  });

  it('says which conversation a new one took the place of, so its unsent text can come along', async () => {
    const unused = await start('claude');
    const next = await (await post({ action: 'start', agent: 'claude', id: unused })).json();
    expect(next).toEqual({ id: expect.any(String), replacedId: unused });
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'), { timeout: 5_000 });
    expect((await post({ action: 'send', id: next.id, text: 'Rename the first step' })).status).toBe(202);
    expect(await (await post({ action: 'start', agent: 'claude', id: next.id })).json()).toEqual({ id: expect.any(String) });
  });

  it('leaves a page with the chat the server has, through approvals, two agents, helpers, Stop and a new conversation', async () => {
    const stream = await app.request(route, { headers: { ...sessionHeaders, Accept: `text/event-stream; ${CHAT_CHANGES}` } });
    const reader = stream.body!.pipeThrough(new TextDecoderStream()).getReader();
    let page: ConversationSnapshot | null = null;
    let changes = 0;
    let wholes = 0;
    const reading = (async () => {
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        const lines = (buffer + value).split('\n');
        buffer = lines.pop()!;
        for (const line of lines.filter((row) => row.startsWith('data: '))) {
          const message = JSON.parse(line.slice(6));
          if (Array.isArray(message)) { page = applyChanges(page, message); changes++; } else { page = message; wholes++; }
        }
      }
    })();
    const settled = (check: (chat: ConversationSnapshot) => boolean) => vi.waitFor(() => {
      const chat = conversations.get(cwd);
      expect(chat && check(chat)).toBe(true);
      expect(page).toEqual(JSON.parse(JSON.stringify(chat)));
    }, { timeout: 10_000 });
    const idle = (chat: ConversationSnapshot) => chat.room!.participants.every((participant) => participant.status === 'ready');
    try {
      const id = await start('claude');
      await settled(idle);
      await post({ action: 'send', id, text: 'Run: run the tests' });
      const waiting = (chat: ConversationSnapshot) => chat.entries.find((entry) => entry.kind === 'permission' && entry.status === 'waiting');
      await settled((chat) => Boolean(waiting(chat)));
      const permission = waiting(conversations.get(cwd)!) as { requestId: string };
      await post({ action: 'permission', id, requestId: permission.requestId, decision: 'allow' });
      await settled((chat) => !waiting(chat));
      expect((await post({ action: 'join', id, agent: 'codex' })).ok).toBe(true);
      await settled((chat) => chat.room!.participants.length === 2);
      await post({ action: 'stop', id, turnId: conversations.get(cwd)?.turnId });
      await settled(idle);
      const everyone = conversations.get(cwd)!.room!.participants.map((participant) => participant.id);
      for (const text of ['Write a report', 'Run subagents', 'Run 51 subagents', 'Send a picture']) {
        expect((await post({ action: 'send', id, text, targetParticipantIds: everyone })).status).toBe(202);
        await settled((chat) => idle(chat) && chat.entries.at(-1)!.kind !== 'user');
      }
      expect((await post({ action: 'start', agent: 'claude', id })).status).toBe(202);
      await settled((chat) => chat.id !== id && idle(chat));
      // Whole only for the empty workspace, the first conversation and the second one.
      expect(wholes).toBe(3);
      expect(changes).toBeGreaterThan(10);
    } finally {
      await reader.cancel();
      await reading.catch(() => undefined);
    }
  });

  it('keeps sending the whole chat to a page that does not ask for changes', async () => {
    const { chat, next, publish, close } = await followChat(10, { Accept: '*/*' });
    try {
      await next();
      chat.entries.at(-1)!.text += 'x';
      publish();
      expect(JSON.parse(await next())).toEqual(chat);
    } finally {
      await close();
    }
  });
});

describe('workspace conversation API', () => {
  it('gives what the agents told each other to the local dashboard only', async () => {
    const url = `${route}/agent-messages`;
    expect((await app.request(url, { headers: { 'sec-fetch-site': 'same-origin' } })).status).toBe(403);
    expect((await app.request(url.replace('demo', 'missing'), { headers: sessionHeaders })).status).toBe(404);
    const response = await app.request(url, { headers: sessionHeaders });
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ items: [], waitingCount: 0, activeExchange: null });
  });

  it('sums up a chat for a list without its messages, and only for the local dashboard', async () => {
    const summary = `${route}/summary`;
    expect((await app.request(summary, { headers: { 'sec-fetch-site': 'same-origin' } })).status).toBe(403);
    expect((await app.request(summary.replace('demo', 'missing'), { headers: sessionHeaders })).status).toBe(404);
    const read = async () => (await app.request(summary, { headers: sessionHeaders })).text();
    expect(await read()).toBe('null');

    const id = await start('claude');
    expect(JSON.parse(await read())).toEqual({ id, title: 'Claude', agent: 'Claude', status: 'ready' });
    const later = 'and this part belongs to the chat only '.repeat(500);
    expect((await post({ action: 'send', id, text: `Rename the first step\n${later}` })).status).toBe(202);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'), { timeout: 5_000 });
    expect(JSON.stringify(conversations.get(cwd))).toContain(later);
    expect(JSON.parse(await read())).toEqual({ id, title: 'Rename the first step', agent: 'Claude', status: 'ready', startedAt: expect.any(Number), lastAt: expect.any(Number), saidAt: expect.any(Number) });
  });

  it('sums up the chats of many workspaces in one answer, and leaves out the ones without a chat', async () => {
    const api = new Hono();
    registerConversationRoutes(api, async (id) => {
      if (id === 'broken') throw new Error('Unreadable');
      return id === 'demo' ? cwd : id === 'empty' || id === 'damaged' ? `${cwd}-${id}` : null;
    }, conversations, access);
    const summary = conversations.summary.bind(conversations);
    vi.spyOn(conversations, 'summary').mockImplementation((folder) => {
      if (folder.endsWith('-damaged')) throw new Error('EACCES');
      return summary(folder);
    });
    const url = '/api/conversations/summaries?' + ['demo', 'demo', 'empty', 'missing', 'broken', 'damaged'].map((id) => 'workspace=' + id).join('&');
    expect((await api.request(url)).status).toBe(403);
    const id = await start('claude');
    const response = await api.request(url, { headers: sessionHeaders });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ demo: { id, title: 'Claude', agent: 'Claude', status: 'ready' } });
  });

  it('says when a CLI last worked and was last given a prompt, with or without a chat', async () => {
    const api = new Hono();
    registerConversationRoutes(api, async (id) => id === 'demo' ? cwd : `${cwd}-${id}`, conversations, access, undefined, undefined,
      () => new Map([[cwd, 5], [`${cwd}-cli`, 7]]), () => new Map([[`${cwd}-cli`, 6]]));
    const id = await start('claude');
    const response = await api.request('/api/conversations/summaries?workspace=demo&workspace=cli&workspace=empty', { headers: sessionHeaders });
    expect(await response.json()).toEqual({ demo: { id, title: 'Claude', agent: 'Claude', status: 'ready', cliAt: 5 }, cli: { cliAt: 7, saidAt: 6 } });
  });

  it('keeps workedAt from another conversation when the shown conversation is blank', async () => {
    const api = new Hono();
    registerConversationRoutes(api, async (id) => id === 'demo' ? cwd : null, conversations, access);
    const firstId = await start('claude');
    expect((await post({ action: 'send', id: firstId, text: 'Build the export' })).status).toBe(202);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'), { timeout: 5_000 });
    const firstSummary = await (await api.request('/api/conversations/summaries?workspace=demo', { headers: sessionHeaders })).json() as Record<string, { lastAt?: number }>;
    const workedAt = firstSummary.demo?.lastAt;
    expect(workedAt).toBeTypeOf('number');

    expect((await post({ action: 'start', agent: 'claude', id: firstId })).status).toBe(202);
    await vi.waitFor(() => {
      const current = conversations.get(cwd);
      expect(current?.id).not.toBe(firstId);
      expect(current?.status).toBe('ready');
    }, { timeout: 5_000 });

    const afterSummary = await (await api.request('/api/conversations/summaries?workspace=demo', { headers: sessionHeaders })).json() as Record<string, { id?: string; lastAt?: number; workedAt?: number }>;
    expect(afterSummary.demo?.id).not.toBe(firstId);
    expect(afterSummary.demo?.lastAt).toBeUndefined();
    expect(afterSummary.demo?.workedAt).toBe(workedAt);
  });

  it('discovers choices on demand outside the room and reuses them after restarting', async () => {
    const url = route + '/agent-options/codex';
    const find = vi.spyOn(CHAT_HARNESSES.codex, 'find').mockResolvedValue({
      ok: true, launch: { command: process.execPath, args: [fixture, '--profile', join(dirname(fixture), 'acp-profiles', 'codex.json')], env: {}, shell: false },
    });
    try {
      expect((await app.request(url, { method: 'POST' })).status).toBe(403);
      expect((await post({}, route + '/agent-options/constructor')).status).toBe(400);
      expect(find).not.toHaveBeenCalled();
      const responses = await Promise.all([post({}, url), post({}, url)]);
      for (const response of responses) {
        expect(response.status).toBe(200);
        const data = await response.json();
        expect(data.model.options).toContainEqual({ value: 'fast', label: 'GPT-6.2 Swift' });
        expect(data.effort.options.length).toBeGreaterThan(0);
        expect(data.preferred).toEqual({});
      }
      expect(conversations.get(cwd)).toBeNull();
      const reopened = new Conversations(undefined, undefined, () => cwd);
      const picker = new Hono();
      registerConversationRoutes(picker, async () => cwd, reopened, access);
      expect((await picker.request(url, { method: 'POST', headers: sessionHeaders })).ok).toBe(true);
      expect(find).toHaveBeenCalledTimes(1);
      find.mockRejectedValueOnce(new Error('private details'));
      const retry = await picker.request(url + '?refresh=1', { method: 'POST', headers: sessionHeaders });
      expect(retry.status).toBe(503);
      expect(await retry.text()).not.toContain('private details');
      expect(reopened.getKnownAgentConfig('codex')?.model?.options).toHaveLength(2);
      await reopened.dispose();
    } finally {
      find.mockRestore();
    }
  });

  it('recalls confirmed choices in a new chat after restart and respects a later explicit selection', async () => {
    const id = await start('codex');
    expect((await post({ action: 'effort', id, value: 'high' })).ok).toBe(true);
    await conversations.dispose();
    const reopened = new Conversations(agent => new AcpCliAdapter({
      executable: process.execPath, args: [fixture, '--profile', join(dirname(fixture), 'acp-profiles', agent + '.json')],
      label: agent, harness: agent,
    }), undefined, () => cwd);
    try {
      const picker = new Hono();
      registerConversationRoutes(picker, async () => cwd, reopened, access, async () => [
        { id: 'codex', name: 'Codex', installed: true },
      ]);
      const list = await picker.request(route + '/agents', { headers: sessionHeaders });
      expect(await list.json()).toMatchObject([{ suggested: 'last', preferred: { model: 'default', effort: 'high' } }]);
      const next = reopened.start(cwd, 'codex', reopened.get(cwd)?.id ?? null);
      await vi.waitFor(() => expect(reopened.get(cwd)).toMatchObject({
        status: 'ready', effort: { current: 'high' },
      }), { timeout: 5000 });
      const response = await picker.request(route, {
        method: 'POST', headers: { ...sessionHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'start', id: next, agent: 'codex', model: 'fast' }),
      });
      expect(response.status).toBe(202);
      await vi.waitFor(() => expect(reopened.get(cwd)).toMatchObject({
        status: 'ready', model: { current: 'fast' }, effort: null,
      }), { timeout: 5000 });
      expect(reopened.preferredAgentConfig('codex')).toEqual({ model: 'fast' });
    } finally {
      await reopened.dispose();
    }
  });

  it('guards catalogue reads with both the local dashboard origin and a session', async () => {
    const list = vi.fn(async () => []);
    const picker = new Hono();
    registerConversationRoutes(picker, async () => cwd, conversations, access, list);
    const url = 'http://localhost:3496' + route + '/agents';
    expect((await picker.request(url, { headers: { 'sec-fetch-site': 'same-origin' } })).status).toBe(403);
    expect((await picker.request(url, { headers: { ...sessionHeaders, origin: 'http://localhost:3497' } })).status).toBe(403);
    expect(list).not.toHaveBeenCalled();
    const response = await picker.request(url, { headers: sessionHeaders });
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(list).toHaveBeenCalledOnce();
  });

  it.each(['constructor', 'invented'])('rejects %s as a start agent', async (agent) => {
    expect((await post({ action: 'start', id: null, agent })).status).toBe(400);
    expect(conversations.get(cwd)).toBeNull();
  });

  it('serves the ordered catalogue, including new entries, and briefly caches installation only', async () => {
    const catalogue: Record<string, ChatHarness> = CHAT_HARNESSES;
    const find = vi.fn(async () => ({ ok: false as const, failure: {
      issue: 'missing-cli' as const, message: 'Fourth agent was not found.', recoveryCommand: 'install-fourth',
    } }));
    const clock = vi.spyOn(Date, 'now').mockReturnValue(100);
    Object.assign(catalogue, {
      third: { ...CHAT_HARNESSES.claude, name: 'Third agent' },
      fourth: { ...CHAT_HARNESSES.codex, name: 'Fourth agent', permissionNote: 'Uses your settings.', find },
    });
    try {
      const inspect = vi.fn(() => inspectChatAgents({
        bridgeArgs: [fixture],
        resolveInstalled: () => ({ executable: fixture,
          launch: { command: process.execPath, args: [], shell: false }, path: '', status: { usable: true } }),
        resolveDirect: () => ({ launch: { command: process.execPath, args: [], shell: false }, path: '' }),
        probe: async (_launch, args) => {
          expect(args).toEqual(['acp', '--help']);
          return { exitCode: 0, stdout: '' };
        },
      }));
      const picker = new Hono();
      registerConversationRoutes(picker, async (id) => id === 'demo' ? cwd : null, conversations, access, cacheChatAgents(inspect));
      const request = () => picker.request(route + '/agents', { headers: sessionHeaders });
      expect((await picker.request('/api/workspace/missing/conversation/agents', { headers: sessionHeaders })).status).toBe(404);
      expect(inspect).not.toHaveBeenCalled();
      const responses = await Promise.all([request(), request()]);
      for (const response of responses) {
        expect(await response.json()).toEqual([
          { id: 'claude', name: 'Claude', installed: true },
          { id: 'codex', name: 'Codex', installed: true },
          { id: 'antigravity', name: 'Antigravity', installed: true,
            permissionNote: 'Antigravity uses your own Antigravity settings. With "always proceed" it runs commands without asking.' },
          { id: 'third', name: 'Third agent', installed: true },
          { id: 'fourth', name: 'Fourth agent', installed: false, problem: 'Fourth agent was not found.',
            recoveryCommand: 'install-fourth', permissionNote: 'Uses your settings.' },
        ]);
      }
      expect(inspect).toHaveBeenCalledOnce();
      expect(find).toHaveBeenCalledWith(expect.anything(), false);
      const refresh = () => picker.request(route + '/agents?refresh=1', { headers: sessionHeaders });
      expect((await Promise.all([refresh(), refresh()])).every(({ ok }) => ok)).toBe(true);
      expect(inspect).toHaveBeenCalledTimes(2);
      clock.mockReturnValue(5_101);
      expect((await request()).ok).toBe(true);
      expect(inspect).toHaveBeenCalledTimes(3);
    } finally {
      delete catalogue.third;
      delete catalogue.fourth;
      clock.mockRestore();
    }
  });

  it('recovers after a failed installation check', async () => {
    const inspect = vi.fn<() => Promise<[]>>().mockRejectedValueOnce(new Error('private path')).mockResolvedValue([]);
    const picker = new Hono();
    registerConversationRoutes(picker, async () => cwd, conversations, access, cacheChatAgents(inspect));
    const first = await picker.request(route + '/agents', { headers: sessionHeaders });
    expect(first.status).toBe(503);
    expect(await first.text()).not.toContain('private path');
    expect((await picker.request(route + '/agents', { headers: sessionHeaders })).ok).toBe(true);
  });

  it.each(['claude', 'codex'] as const)('streams %s activities and memory, stops a turn, and sends again in the same session', async (agent) => {
    const id = await start(agent);
    expect(conversations.get(cwd)?.memoryTokens).toBeNull();
    await vi.waitFor(() => expect(conversations.get(cwd)?.commands).toHaveLength(agent === 'claude' ? 5 : 4)); // Both list /mcp; Claude also lists /compact.
    const skill = conversations.get(cwd)?.commands?.find((command) => command.kind === 'workspace');
    expect(skill).toMatchObject({ invocation: agent === 'claude' ? '/grill-me' : '$grill-me', clash: true });
    expect((await post({ action: 'model', id, value: 'unknown' })).status).toBe(400);
    expect((await post({ action: 'model', id, value: 'fast' })).ok).toBe(true);
    expect(conversations.get(cwd)?.model?.current).toBe('fast');
    expect((await post({ action: 'send', id, text: 'Wait here' })).status).toBe(202);
    await vi.waitFor(() => expect(conversations.get(cwd)?.entries).toContainEqual(
      expect.objectContaining({ kind: 'activity', status: 'in_progress' }),
    ));
    expect(conversations.get(cwd)?.memoryTokens).toBe(1432);
    expect((await post({ action: 'send', id, text: 'Overlapping message' })).status).toBe(409);
    expect((await post({ action: 'stop', id, turnId: conversations.get(cwd)?.turnId })).ok).toBe(true);
    expect(conversations.get(cwd)).toMatchObject({ id, status: 'ready' });
    expect(conversations.get(cwd)?.entries).toContainEqual(expect.objectContaining({ kind: 'activity', status: 'stopped' }));
    expect((await post({ action: 'send', id, text: 'Continue' })).status).toBe(202);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'), { timeout: 3_000 });
    expect(conversations.get(cwd)?.entries).toContainEqual({
      kind: 'agent', text: 'The draft stays with the conversation. I used the selected model.',
    });
    expect(await readReconnectedSnapshot()).toEqual(conversations.get(cwd));
  });

  it('streams only reported choices, the acknowledged model, and unknown or zero usage on reconnect', async () => {
    const id = await start('claude');
    expect(await readReconnectedSnapshot()).toMatchObject({
      memoryTokens: null,
      model: { current: 'default', options: [
        { value: 'default', label: 'Opus 5.5' }, { value: 'fast', label: 'Sonnet 5.5' },
      ] },
    });
    expect((await post({ action: 'send', id, text: 'Keep current model on next change' })).status).toBe(202);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    expect((await post({ action: 'model', id, value: 'fast' })).status).toBe(200);
    expect(await readReconnectedSnapshot()).toMatchObject({ model: { current: 'default' } });

    expect((await post({ action: 'send', id, text: 'Report zero usage' })).status).toBe(202);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    expect((await post({ action: 'model', id, value: 'fast' })).status).toBe(200);
    expect(await readReconnectedSnapshot()).toMatchObject({ memoryTokens: 0, model: { current: 'fast' } });
  });

  it.each(['Reject', 'Time out'])('refuses a second change and streams a notice when the agent will %s', async (outcome) => {
    const id = await start('claude');
    expect((await post({ action: 'send', id, text: `${outcome} next model change` })).status).toBe(202);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    const first = post({ action: 'model', id, value: 'fast' });
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('changing-model'));
    expect((await post({ action: 'model', id, value: 'default' })).status).toBe(409);
    const response = await first;
    expect(response.status).toBe(502);
    const message = "Couldn't switch to Sonnet 5.5; still using Opus 5.5.";
    expect(await response.json()).toEqual({ error: message, reported: true });
    const snapshot = await readReconnectedSnapshot();
    expect(snapshot).toMatchObject({ status: 'ready', model: { current: 'default' } });
    expect(snapshot.entries.filter((entry: { kind: string }) => entry.kind === 'notice'))
      .toEqual([{ kind: 'notice', text: message }]);
  });

  it('validates, answers and rejects stale permission requests', async () => {
    const id = await start('claude');
    const answer = { action: 'permission', id, requestId: 'unknown', decision: 'allow' };
    expect((await post({ ...answer, decision: 'always' })).status).toBe(400);
    expect((await post(answer)).status).toBe(409);
    expect((await post({ action: 'send', id, text: 'Run: run the tests' })).status).toBe(202);
    await vi.waitFor(() => expect(conversations.get(cwd)?.entries).toContainEqual(
      expect.objectContaining({ kind: 'permission', status: 'waiting' }),
    ));
    const entry = conversations.get(cwd)?.entries.find((entry) => entry.kind === 'permission');
    if (entry?.kind !== 'permission') throw new Error('Missing permission');
    const request = { ...answer, requestId: entry.requestId };
    expect((await post({ ...request, id: 'other-conversation' })).status).toBe(409);
    // Letting it edit goes with an edit request only, and refusing that leaves the request open.
    expect((await post({ ...request, letEdit: 'yes' })).status).toBe(400);
    expect((await post({ ...request, letEdit: true })).status).toBe(409);
    expect((await post(request)).status).toBe(200);
    expect((await post(request)).status).toBe(409);
  });

  it('validates, opens and rejects stale sign-in answers', async () => {
    const id = await start('claude');
    const answer = { action: 'sign-in', id, requestId: 'unknown', decision: 'accept' };
    expect((await post({ ...answer, decision: 'open' })).status).toBe(400);
    expect((await post(answer)).status).toBe(409);
    expect((await post({ action: 'send', id, text: 'Sign in during the reply' })).status).toBe(202);
    await vi.waitFor(() => expect(conversations.get(cwd)?.entries).toContainEqual(
      expect.objectContaining({ kind: 'sign-in', status: 'waiting', host: 'auth.example.test' }),
    ));
    const entry = conversations.get(cwd)?.entries.find((entry) => entry.kind === 'sign-in');
    if (entry?.kind !== 'sign-in') throw new Error('Missing sign-in');
    const request = { ...answer, requestId: entry.requestId };
    expect((await post({ ...request, id: 'other-conversation' })).status).toBe(409);
    expect((await post(request)).status).toBe(200);
    expect((await post(request)).status).toBe(409);
    await vi.waitFor(() => expect(conversations.get(cwd)?.entries).toContainEqual(
      expect.objectContaining({ kind: 'sign-in', status: 'finished' }),
    ));
  });

  it('only lists live prompts for matching workspaces in an authenticated dashboard', async () => {
    const id = await start('claude');
    const api = new Hono();
    const name = cwd.split(/[\\/]/).at(-1)!;
    registerConversationRoutes(api, async key => key === name ? cwd : null, conversations, access);
    const url = '/api/conversations/waiting?workspace=' + name + '&workspace=other/' + name;
    expect((await api.request(url)).status).toBe(403);
    const read = async () => (await api.request(url, { headers: sessionHeaders })).json();
    expect(await read()).toEqual([]);
    await post({ action: 'send', id, text: 'Please ask me' });
    await vi.waitFor(async () => expect(await read()).toEqual([expect.objectContaining({ workspaceId: name, conversationId: id, kind: 'question' })]));
    const [prompt] = await read();
    expect(prompt).not.toHaveProperty('fields');
    expect(prompt.at).toBeGreaterThan(0);
    expect((await post({ action: 'answer', id, requestId: prompt.requestId, decision: 'decline' })).status).toBe(200);
    expect(await read()).toEqual([]);
  });

  it('validates, answers, declines and rejects invalid or stale question answers', async () => {
    const id = await start('claude');
    expect((await post({ action: 'answer', id, requestId: 'unknown', decision: 'accept', content: {} })).status).toBe(409);
    expect((await post({ action: 'answer', id, requestId: 'unknown', decision: 'maybe' })).status).toBe(400);

    // Single-choice question: bad inputs get 400 while staying waiting; valid answer gets 200; second gets 409.
    expect((await post({ action: 'send', id, text: 'Please ask me' })).status).toBe(202);
    await vi.waitFor(() => expect(conversations.get(cwd)?.entries).toContainEqual(
      expect.objectContaining({ kind: 'question', status: 'waiting' }),
    ));
    const single = conversations.get(cwd)?.entries.find((e) => e.kind === 'question');
    if (single?.kind !== 'question') throw new Error('Missing question');

    expect((await post({ action: 'answer', id, requestId: single.requestId, decision: 'accept', content: { storage: 123 } })).status).toBe(400);
    expect((await post({ action: 'answer', id, requestId: single.requestId, decision: 'accept', content: { storage: 'oracle' } })).status).toBe(400);
    expect((await post({ action: 'answer', id, requestId: single.requestId, decision: 'accept', content: { storage: 'sqlite', extra: 'x' } })).status).toBe(400);
    expect((await post({ action: 'answer', id, requestId: single.requestId, decision: 'accept', content: {} })).status).toBe(400);
    expect((await post({ action: 'answer', id: 'other-conv', requestId: single.requestId, decision: 'accept', content: { storage: 'sqlite' } })).status).toBe(409);

    expect((await post({ action: 'answer', id, requestId: single.requestId, decision: 'accept', content: { storage: 'sqlite' } })).status).toBe(200);
    expect((await post({ action: 'answer', id, requestId: single.requestId, decision: 'accept', content: { storage: 'postgres' } })).status).toBe(409);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    expect(conversations.get(cwd)?.entries).toContainEqual({ kind: 'agent', text: 'You chose sqlite.' });

    // Decline path on form question.
    expect((await post({ action: 'send', id, text: 'Please ask a form' })).status).toBe(202);
    await vi.waitFor(() => expect(conversations.get(cwd)?.entries).toContainEqual(
      expect.objectContaining({ kind: 'question', status: 'waiting', message: 'Configure the test run before I start.' }),
    ));
    const form = conversations.get(cwd)?.entries.findLast((e) => e.kind === 'question');
    if (form?.kind !== 'question') throw new Error('Missing form question');
    expect((await post({ action: 'answer', id, requestId: form.requestId, decision: 'accept', content: { branch: 'a'.repeat(4001) } })).status).toBe(400);
    expect((await post({ action: 'answer', id, requestId: form.requestId, decision: 'decline' })).status).toBe(200);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    expect(conversations.get(cwd)?.entries).toContainEqual({ kind: 'agent', text: 'Skipped.' });
  });

  it('settles a withdrawn question over ACP while the turn continues and returns 409 for a late answer', async () => {
    const id = await start('codex');
    expect((await post({ action: 'send', id, text: 'Please ask withdraw' })).status).toBe(202);
    await vi.waitFor(() => expect(conversations.get(cwd)?.entries).toContainEqual(
      expect.objectContaining({ kind: 'question', status: 'waiting' }),
    ), { timeout: 3_000 });
    const entry = conversations.get(cwd)?.entries.find((e) => e.kind === 'question');
    if (entry?.kind !== 'question') throw new Error('Missing withdrawn question');

    await vi.waitFor(() => expect(conversations.get(cwd)?.entries).toContainEqual(
      { kind: 'agent', text: 'Continuing without waiting for an answer.' },
    ), { timeout: 3_000 });
    expect(conversations.get(cwd)?.status).toBe('working');
    expect(entry.status).toBe('withdrawn');
    expect((await post({ action: 'answer', id, requestId: entry.requestId, decision: 'accept', content: { cleanup: 'yes' } })).status).toBe(409);

    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'), { timeout: 3_000 });
    expect(entry.status).toBe('withdrawn');
  });

  it('omits secret answers from the conversation snapshot and enforces pattern/format rules on the route', async () => {
    const id = await start('codex');
    expect((await post({ action: 'send', id, text: 'Please ask secret' })).status).toBe(202);
    await vi.waitFor(() => expect(conversations.get(cwd)?.entries).toContainEqual(
      expect.objectContaining({ kind: 'question', status: 'waiting' }),
    ), { timeout: 3_000 });
    const secretEntry = conversations.get(cwd)?.entries.find((e) => e.kind === 'question');
    if (secretEntry?.kind !== 'question') throw new Error('Missing secret question');

    const secretValue = 'sk-live-secret-999';
    expect((await post({ action: 'answer', id, requestId: secretEntry.requestId, decision: 'accept', content: { api_token: secretValue } })).status).toBe(200);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'), { timeout: 3_000 });
    expect(secretEntry).toMatchObject({ status: 'answered', answer: 'Answer sent' });
    expect(conversations.get(cwd)?.entries).toContainEqual({ kind: 'agent', text: 'Secret received (18 chars).' });
    expect(JSON.stringify(conversations.get(cwd))).not.toContain(secretValue);

    expect((await post({ action: 'send', id, text: 'Please ask rules' })).status).toBe(202);
    await vi.waitFor(() => expect(conversations.get(cwd)?.entries).toContainEqual(
      expect.objectContaining({ kind: 'question', status: 'waiting', message: 'Enter release branch details.' }),
    ), { timeout: 3_000 });
    const rulesEntry = conversations.get(cwd)?.entries.findLast((e) => e.kind === 'question');
    if (rulesEntry?.kind !== 'question') throw new Error('Missing rules question');

    expect((await post({ action: 'answer', id, requestId: rulesEntry.requestId, decision: 'accept', content: { branch: 'main', contact: 'dev@example.com' } })).status).toBe(400);
    expect((await post({ action: 'answer', id, requestId: rulesEntry.requestId, decision: 'accept', content: { branch: 'feat/fix1', contact: 'not-an-email' } })).status).toBe(400);
    expect(rulesEntry.status).toBe('waiting');
    expect((await post({ action: 'answer', id, requestId: rulesEntry.requestId, decision: 'accept', content: { branch: 'feat/fix1', contact: 'dev@example.com' } })).status).toBe(200);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'), { timeout: 3_000 });
    expect(conversations.get(cwd)?.entries).toContainEqual({
      kind: 'agent', text: 'You chose branch: feat/fix1; contact: dev@example.com.',
    });
  });

  it('refuses unknown workspaces, overlapping starts and stale mutations', async () => {
    expect((await post({ action: 'start', id: null, agent: 'claude' }, route.replace('demo', 'missing'))).status).toBe(404);
    const first = await start('claude');
    expect((await post({ action: 'start', id: null, agent: 'codex' })).status).toBe(409);
    const second = await start('codex', first);
    expect(second).not.toBe(first);
    expect((await post({ action: 'send', id: first, text: 'Old window' })).status).toBe(409);
    expect(conversations.get(cwd)?.entries).toEqual([]);
  });

  it('ends visibly when the adapter cannot start, allowing a new conversation', async () => {
    await conversations.dispose();
    conversations = new Conversations(() => { throw new Error('Bridge unavailable'); });
    app = new Hono();
    registerConversationRoutes(app, async () => cwd, conversations, access);
    const response = await post({ action: 'start', id: null, agent: 'claude' });
    expect(response.status).toBe(202);
    await vi.waitFor(() => expect(conversations.get(cwd)).toMatchObject({
      status: 'ended', entries: [{ kind: 'notice', text: 'Bridge unavailable' }],
    }));
  });

  it('closes an unresponsive agent after waiting and leaves the conversation visibly ended', async () => {
    await conversations.dispose();
    conversations = new Conversations((agent) => new AcpCliAdapter({
      executable: process.execPath, args: [fixture, '--profile', join(dirname(fixture), 'acp-profiles', agent + '.json'), '--ignore-cancel'],
      label: agent, contextSpaceMcp: false,
    }), 50);
    app = new Hono();
    registerConversationRoutes(app, async () => cwd, conversations, access);
    const id = await start('claude');
    expect((await post({ action: 'send', id, text: 'Wait here' })).status).toBe(202);
    await vi.waitFor(() => expect(conversations.get(cwd)?.entries).toContainEqual(
      expect.objectContaining({ kind: 'activity', status: 'in_progress' }),
    ));
    expect((await post({ action: 'stop', id, turnId: conversations.get(cwd)?.turnId })).ok).toBe(true);
    expect(conversations.get(cwd)?.status).toBe('ended');
    expect(conversations.get(cwd)?.entries.at(-1)).toMatchObject({ kind: 'notice', text: 'The agent did not finish stopping.' });
    await start('codex', id);
  });
});

describe('round 1 regressions', () => {
  it('rejects reads and starts without the dashboard session boundary', async () => {
    const headers = { ...sessionHeaders, origin: 'http://localhost:3479' };
    const read = await app.request('http://localhost:3470' + route, { headers });
    await read.body?.cancel();
    expect(read.status).toBe(403);
    expect((await app.request(route, { headers: { 'sec-fetch-site': 'same-origin' } })).status).toBe(403);
    expect((await app.request(route, { method: 'POST', headers, body: JSON.stringify({ action: 'start', id: null, agent: 'claude' }) })).status).toBe(403);
  });

  it('ignores a delayed Stop from the preceding turn', async () => {
    const id = await start('claude');
    await post({ action: 'send', id, text: 'First prompt' });
    const first = conversations.get(cwd)?.turnId;
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    await post({ action: 'send', id, text: 'Wait here' });
    expect((await post({ action: 'stop', id, turnId: first })).ok).toBe(true);
    expect(conversations.get(cwd)?.status).toBe('working');
  });

  it.each([['claude', 'Claude'], ['antigravity', 'Antigravity']] as const)('remembers an ended %s conversation in a fresh service', async (agent, agentName) => {
    const id = await start(agent);
    await conversations.dispose();
    expect(new Conversations(undefined, undefined, () => cwd).get(cwd)).toMatchObject({ id, agentName, status: 'ended' });
  });

  it('ends a working conversation on archive and forgets it on delete', async () => {
    const id = await start('claude');
    await post({ action: 'send', id, text: 'Wait here' });
    await vi.waitFor(() => expect(conversations.get(cwd)?.entries).toContainEqual(
      expect.objectContaining({ kind: 'activity', status: 'in_progress' }),
    ));
    await conversations.endWorkspace(cwd);
    await writeFile(join(cwd, 'contextspace.json'), JSON.stringify({ archivedAt: '2026-12-13T00:00:00.000Z' }));
    expect((await post({ action: 'start', id, agent: 'codex' })).status).toBe(409);
    expect(conversations.get(cwd)).toMatchObject({ id, status: 'ended' });
    expect(conversations.get(cwd)?.entries).toContainEqual(expect.objectContaining({ kind: 'activity', status: 'stopped' }));
    expect((await post({ action: 'stop', id, turnId: 'stale' })).ok).toBe(true);
    await conversations.endWorkspace(cwd, true);
    expect(conversations.get(cwd)).toBeNull();
  });

  it('waits for the replaced adapter to close during shutdown', async () => {
    const id = await start('claude');
    let release!: () => void;
    const close = new Promise<void>((resolve) => { release = resolve; });
    const original = AcpCliAdapter.prototype.stop;
    const spy = vi.spyOn(AcpCliAdapter.prototype, 'stop').mockImplementation(async function (this: AcpCliAdapter) {
      await close;
      await original.call(this);
    });
    try {
      conversations.start(cwd, 'codex', id);
      const drained = vi.fn();
      const disposal = conversations.dispose().then(drained);
      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(drained).not.toHaveBeenCalled();
      release();
      await disposal;
    } finally {
      release();
      await spy.mock.results[0]?.value;
      spy.mockRestore();
    }
  });
});

describe('resuming a past session from the start route', () => {
  const past = '5e55a0e0-0000-4000-8000-000000000001';
  const other = '5e55a0e0-0000-4000-8000-0000000000ff';
  let resumeApp: Hono;
  const asked: unknown[][] = [];
  beforeEach(() => {
    asked.length = 0;
    resumeApp = new Hono();
    registerConversationRoutes(resumeApp, async (id) => id === 'demo' ? cwd : null, conversations, access, undefined,
      async (...args) => { asked.push(args); return args[1] === 'claude' && args[2] === past ? { cwd } : null; });
  });
  const postResume = (body: object) => resumeApp.request(route, {
    method: 'POST', headers: { ...sessionHeaders, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });

  it('loads a session this workspace lists for that agent and shows its turns', async () => {
    const response = await postResume({ action: 'start', agent: 'claude', id: null, resume: { sessionId: past } });
    expect(response.status).toBe(202);
    expect(asked).toEqual([[cwd, 'claude', past]]);
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'), { timeout: 5_000 });
    expect(conversations.get(cwd)?.entries[0]).toEqual({ kind: 'user', text: 'Where is the CSV export?' });
  });

  it('by default resumes only a main session recorded inside this workspace, as the terminal does', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'conversation-outside-'));
    const [mainId, subagentId, outsideId] = ['5e55a0e0-0000-4000-8000-000000000001', '5e55a0e0-0000-4000-8000-0000000000a1', '5e55a0e0-0000-4000-8000-0000000000a2'];
    const listed = (id: string, recordedCwd: string, threadKind: 'main' | 'subagent' = 'main') => ({
      id, assistant: 'claude', title: id, createdAt: '2026-12-16T10:00:00.000Z', updatedAt: '2026-12-16T10:00:00.000Z',
      messageCount: 2, workspacePath: cwd, recordedCwd, threadKind,
    });
    const find = vi.spyOn(sessionFinder, 'findSessions').mockResolvedValue([
      listed(mainId, cwd), listed(subagentId, cwd, 'subagent'), listed(outsideId, outside),
    ] as never);
    const owns = vi.spyOn(sessionFinder, 'canTransferClaudeSessionInWorkspace').mockResolvedValue(true);
    try {
      const app = new Hono();
      registerConversationRoutes(app, async (id) => id === 'demo' ? cwd : null, conversations, access);
      const post = (sessionId: string) => app.request(route, {
        method: 'POST', headers: { ...sessionHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'start', agent: 'claude', id: null, resume: { sessionId } }),
      });
      expect((await post(subagentId)).status).toBe(400);
      expect((await post(outsideId)).status).toBe(400);
      owns.mockResolvedValueOnce(false);
      expect((await post(mainId)).status).toBe(400);
      expect(conversations.get(cwd)).toBeNull();
      expect((await post(mainId)).status).toBe(202);
    } finally {
      find.mockRestore();
      owns.mockRestore();
      await rm(outside, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it('refuses an invalid id, and a session that is not listed for this workspace and agent', async () => {
    expect((await postResume({ action: 'start', agent: 'claude', id: null, resume: { sessionId: '../etc' } })).status).toBe(400);
    expect((await postResume({ action: 'start', agent: 'claude', id: null, resume: {} })).status).toBe(400);
    expect((await postResume({ action: 'start', agent: 'claude', id: null, resume: { sessionId: other } })).status).toBe(400);
    expect((await postResume({ action: 'start', agent: 'codex', id: null, resume: { sessionId: past } })).status).toBe(400);
    expect(conversations.get(cwd)).toBeNull();
  });
});

describe('a workspace an older version wrote', () => {
  const upgrade = vi.mocked(upgradeWorkspaceToRunningVersion);
  afterEach(() => { upgrade.mockReset().mockResolvedValue(false); });
  const agents = () => conversations.get(cwd)?.room?.participants.length ?? (conversations.get(cwd) ? 1 : 0);

  it('is brought up to date before a conversation starts, and before an agent joins one', async () => {
    const seen: number[] = [];
    upgrade.mockImplementation(async (root) => { expect(root).toBe(cwd); seen.push(agents()); return true; });
    const id = await start('claude');
    expect(seen).toEqual([0]);
    expect((await post({ action: 'join', id, agent: 'codex' })).status).toBe(202);
    expect(seen).toEqual([0, 1]);
    expect(agents()).toBe(2);
    // Nothing else does it: the agents have read their instructions.
    expect((await post({ action: 'show', id })).status).toBe(200);
    expect(seen).toHaveLength(2);
  });

  it('starts nothing when it was archived meanwhile', async () => {
    upgrade.mockImplementation(async (root) => {
      await writeFile(join(root, 'contextspace.json'), JSON.stringify({ id: 'demo', branchName: 'demo', repos: [], assistants: [], archivedAt: '2026-12-24T00:00:00Z' }));
      return false;
    });
    const response = await post({ action: 'start', agent: 'claude', id: null });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(conversations.get(cwd)).toBeNull();
  });
});

describe('multi-agent room routes', () => {
  it('validates and executes join, focus, role, room-settings, mode, and remove actions', async () => {
    const id = await start('claude');
    expect((await post({ action: 'join', id, agent: 'invented' })).status).toBe(400);
    expect((await post({ action: 'join', id, agent: 'codex', role: 'invalid' })).status).toBe(400);
    expect((await post({ action: 'join', id, agent: 'codex', contextScope: 'huge' })).status).toBe(400);

    expect((await post({ action: 'join', id, agent: 'codex', canEdit: 'yes' })).status).toBe(400);

    const joinResponse = await post({
      action: 'join',
      id,
      agent: 'codex',
      role: 'reviewer',
      contextScope: 'short',
      canEdit: false,
    });
    expect(joinResponse.status).toBe(202);
    const { participantId: codexId } = await joinResponse.json() as { participantId: string };
    await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === codexId)?.status).toBe('ready'), { timeout: 5_000 });

    expect((await post({ action: 'focus', id, participantId: codexId })).status).toBe(200);
    expect(conversations.get(cwd)?.room?.focusedParticipantId).toBe(codexId);

    expect((await post({ action: 'role', id, participantId: codexId, role: 'architect' })).status).toBe(200);
    expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === codexId)?.role).toBe('architect');

    expect((await post({ action: 'room-settings', id, agentTalkMode: 'ask', turnMode: 'parallel' })).status).toBe(200);
    expect(conversations.get(cwd)?.room).toMatchObject({ agentTalkMode: 'ask', turnMode: 'parallel' });

    // Every agent has its own permission; the action that passed one editor's permission on is gone.
    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;
    const modeOf = (participantId: string) => conversations.get(cwd)?.room?.participants.find((p) => p.id === participantId)?.mode?.current;
    const claudeMode = modeOf(claudeId);
    expect(modeOf(codexId)).toBe('read-only');
    expect((await post({ action: 'mode', id, participantId: codexId, value: 'agent-full-access' })).status).toBe(200);
    expect(modeOf(codexId)).toBe('agent-full-access');
    expect(modeOf(claudeId)).toBe(claudeMode);
    expect((await post({ action: 'baton', id, participantId: codexId })).status).toBe(400);

    expect((await post({ action: 'remove', id, participantId: codexId })).status).toBe(200);
    expect(conversations.get(cwd)?.room?.participants.some((p) => p.id === codexId)).toBe(false);
    expect(conversations.get(cwd)?.room?.leftParticipants.some((p) => p.id === codexId)).toBe(true);
  });

  it('hands the work to the backup agent when a limit stops one, by itself or on a click', async () => {
    const id = await start('claude');
    const join = async (agent: string) => {
      const { participantId } = await (await post({ action: 'join', id, agent, contextScope: 'short', canEdit: true })).json() as { participantId: string };
      await vi.waitFor(() => expect(conversations.get(cwd)?.room?.participants.find((p) => p.id === participantId)?.status).toBe('ready'), { timeout: 5_000 });
      return participantId;
    };
    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;
    const codexId = await join('codex');
    const antigravityId = await join('antigravity');

    for (const backupParticipantId of ['', '  ', 7, {}]) {
      expect((await post({ action: 'room-settings', id, backupParticipantId })).status).toBe(400);
    }
    expect((await post({ action: 'room-settings', id, backupParticipantId: 'gone' })).status).toBe(409);
    expect((await post({ action: 'limit-handover', id, participantId: claudeId })).status).toBe(400);
    const early = await post({ action: 'limit-handover', id, participantId: claudeId, toParticipantId: codexId });
    expect(early.status).toBe(409);
    expect((await early.json()).error).toContain('not reached any more');

    expect((await post({ action: 'room-settings', id, backupParticipantId: codexId })).status).toBe(200);
    expect((await readReconnectedSnapshot()).room.backupParticipantId).toBe(codexId);
    expect((await post({ action: 'send', id, text: 'Stop at the limit', targetParticipantIds: [claudeId] })).status).toBe(202);
    const requests = () => conversations.get(cwd)!.entries.filter((entry) => entry.kind === 'user' && entry.text.includes('Take over and finish its work.'));
    await vi.waitFor(() => expect(requests()).toHaveLength(1), { timeout: 5_000 });
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'), { timeout: 5_000 });
    expect(conversations.get(cwd)?.entries).toContainEqual(expect.objectContaining({ kind: 'notice', text: 'Claude reached its five-hour limit. Codex takes over.' }));

    expect((await post({ action: 'room-settings', id, backupParticipantId: null })).status).toBe(200);
    expect((await post({ action: 'limit-handover', id, participantId: claudeId, toParticipantId: antigravityId })).status).toBe(202);
    await vi.waitFor(() => expect(requests()).toHaveLength(2), { timeout: 5_000 });
    expect(conversations.get(cwd)?.entries).toContainEqual(expect.objectContaining({ kind: 'notice', text: 'Claude reached its five-hour limit. Antigravity takes over.' }));
  });

  it('rejects empty targetParticipantIds and invalid optional participantId with 400 and forwards queue targeting', async () => {
    const id = await start('claude');
    expect((await post({ action: 'send', id, text: 'hi', targetParticipantIds: [] })).status).toBe(400);
    expect((await post({ action: 'queue', id, queuedId: 'q1', text: 'hi', targetParticipantIds: [] })).status).toBe(400);
    expect((await post({ action: 'model', id, value: 'default', participantId: '' })).status).toBe(400);
    expect((await post({ action: 'effort', id, value: 'medium', participantId: '   ' })).status).toBe(400);
    expect((await post({ action: 'mode', id, value: 'default', participantId: 123 })).status).toBe(400);
    expect((await post({ action: 'stop', id, turnId: 't1', participantId: '' })).status).toBe(400);
    expect((await post({ action: 'join', id, agent: 'codex', reconnectParticipantId: '' })).status).toBe(400);
    expect((await post({ action: 'remove', id, participantId: '   ' })).status).toBe(400);
    expect((await post({ action: 'focus', id, participantId: '   ' })).status).toBe(400);
    expect((await post({ action: 'role', id, participantId: '   ', role: 'reviewer' })).status).toBe(400);

    const claudeId = conversations.get(cwd)!.room!.participants[0]!.id;
    expect((await post({ action: 'switch-turn', id, participantId: claudeId })).status).toBe(400);
    expect((await post({ action: 'switch-turn', id, participantId: claudeId, expectedSequenceId: 's1' })).status).toBe(400);
    expect((await post({ action: 'switch-turn', id, participantId: claudeId, expectedSequenceId: 's1', expectedActiveParticipantId: null })).status).toBe(400);
    expect((await post({ action: 'switch-turn', id, participantId: claudeId, expectedSequenceId: '', expectedActiveParticipantId: null, expectedActiveTurnId: null })).status).toBe(400);
    expect((await post({ action: 'queue', id, queuedId: 'q-ok', text: 'Wait here', targetParticipantIds: [claudeId], turnMode: 'turns' })).status).toBe(202);
  });
});
