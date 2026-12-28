import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AcpCliAdapter } from './AcpCliAdapter.js';
import { conversationFilePath, conversationFilesNote, saveConversationFile } from './conversation-files.js';
import { ConversationError, Conversations, openQuestionsNote, withoutNotes } from './conversations.js';

let cwd: string;
let conversations: Conversations;
let adapter: AcpCliAdapter;
let finishTurn: () => void;
let id: string;

const prompt = {
  requestId: 'first',
  card: { operation: 'command', detailKind: 'command', detail: 'npm test', unknown: false, allowOnce: true, scope: 'once' },
};

function fakeAgent(agent: string, ...args: string[]) {
  const fake = fileURLToPath(new URL('./fixtures/fake-acp-agent.mjs', import.meta.url));
  return new AcpCliAdapter({
    executable: process.execPath,
    args: [fake, '--profile', join(dirname(fake), 'acp-profiles', agent + '.json'), ...args],
    label: 'Fake', contextSpaceMcp: false,
  });
}

beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), 'conversation-permissions-'));
  adapter = new AcpCliAdapter({ executable: '', args: [], label: 'Fake', contextSpaceMcp: false });
  vi.spyOn(adapter, 'start').mockResolvedValue(undefined);
  vi.spyOn(adapter, 'send').mockImplementation(() => new Promise<void>((resolve) => { finishTurn = resolve; }));
  vi.spyOn(adapter, 'cancelTurn').mockImplementation(async () => { finishTurn(); });
  vi.spyOn(adapter, 'stop').mockImplementation(async () => { finishTurn(); });
  conversations = new Conversations(() => adapter);
  id = conversations.start(cwd, 'claude', null);
  await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
  conversations.send(cwd, id, 'Check the tests');
});

afterEach(async () => {
  await conversations.dispose();
  await rm(cwd, { force: true, recursive: true });
});

/** For tests with a real agent process: starting one takes over a second, the usual wait, when the computer is busy. */
const AGENT_ANSWERS = { timeout: 10_000 };

describe('conversation models and memory', () => {
  const config = (currentValue: string) => [{
    id: 'agent-model', category: 'model', type: 'select', name: 'Model', currentValue,
    options: [{ group: 'reported', name: 'Reported', options: [
      { value: 'default', name: 'Standard' },
      { value: 'fast', name: 'Fast' },
    ] }],
  }];

  beforeEach(async () => {
    finishTurn();
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
  });

  it('accepts only reported models and keeps the acknowledged model while a change is pending', async () => {
    const setConfig = vi.spyOn(adapter, 'setConfigOption').mockImplementation(async () => {
      expect(conversations.get(cwd)?.model?.current).toBe('default');
      await expect(conversations.changeModel(cwd, id, 'default')).rejects.toMatchObject({ status: 409 });
      adapter.emit('config', config('default'));
    });
    expect(conversations.get(cwd)?.model).toBeNull();
    adapter.emit('config', config('default'));
    expect(conversations.get(cwd)?.model).toEqual({ current: 'default', options: [
      { value: 'default', label: 'Standard' }, { value: 'fast', label: 'Fast' },
    ] });
    await expect(conversations.changeModel(cwd, id, 'unreported')).rejects.toMatchObject({ status: 400 });
    await conversations.changeModel(cwd, id, 'fast');
    expect(setConfig).toHaveBeenCalledExactlyOnceWith('agent-model', 'fast');
    expect(conversations.get(cwd)).toMatchObject({ status: 'ready', model: { current: 'default' } });
  });

  it.each(['rejected', 'timed out'])('keeps the previous model and records a notice when a change is %s', async (outcome) => {
    adapter.emit('config', config('default'));
    const failure = new Error(`Model change ${outcome}`);
    let pendingModel: string | undefined;
    const setConfig = vi.spyOn(adapter, 'setConfigOption').mockImplementationOnce(async () => {
      adapter.emit('config', config('fast'));
      pendingModel = conversations.get(cwd)?.model?.current;
      throw failure;
    }).mockImplementationOnce(async () => { adapter.emit('config', config('fast')); });

    await expect(conversations.changeModel(cwd, id, 'fast')).rejects.toMatchObject({ status: 502, cause: failure });
    expect(pendingModel).toBe('default');
    expect(conversations.get(cwd)).toMatchObject({
      status: 'ready',
      model: { current: 'default' },
      entries: [
        { kind: 'user', text: 'Check the tests' },
        { kind: 'notice', text: "Couldn't switch to Fast; still using Standard." },
      ],
    });
    await conversations.changeModel(cwd, id, 'fast');
    expect(conversations.get(cwd)?.model?.current).toBe('fast');
    expect(setConfig).toHaveBeenCalledTimes(2);
  });

  it('shows a new notice when the same change fails again after more of the conversation', async () => {
    adapter.emit('config', config('default'));
    vi.spyOn(adapter, 'setConfigOption').mockRejectedValue(new Error('Model change rejected'));
    const notice = { kind: 'notice', text: "Couldn't switch to Fast; still using Standard." };

    await expect(conversations.changeModel(cwd, id, 'fast')).rejects.toMatchObject({ status: 502 });
    await expect(conversations.changeModel(cwd, id, 'fast')).rejects.toMatchObject({ status: 502 });
    expect(conversations.get(cwd)?.entries).toEqual([{ kind: 'user', text: 'Check the tests' }, notice]);

    conversations.send(cwd, id, 'Keep going');
    adapter.emit('message', 'Done.');
    finishTurn();
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    await expect(conversations.changeModel(cwd, id, 'fast')).rejects.toMatchObject({ status: 502 });

    expect(conversations.get(cwd)?.entries).toEqual([
      { kind: 'user', text: 'Check the tests' }, notice,
      { kind: 'user', text: 'Keep going' }, { kind: 'agent', text: 'Done.' }, notice,
    ]);
  });

  it('keeps missing memory distinct from a reported zero', () => {
    expect(conversations.get(cwd)?.memoryTokens).toBeNull();
    adapter.emit('memory', 0);
    expect(conversations.get(cwd)?.memoryTokens).toBe(0);
  });

  it('publishes the reported mode name, updates it over ACP, and omits it for a session without modes', async () => {
    const live = new Conversations((agent) => fakeAgent(agent, ...(agent === 'claude' ? [] : ['--no-modes'])));
    try {
      const liveId = live.start(cwd, 'claude', null);
      await vi.waitFor(() => expect(live.get(cwd)).toMatchObject({ status: 'ready', modeName: 'Ask before edits' }), AGENT_ANSWERS);
      live.send(cwd, liveId, 'Report Auto mode');
      await vi.waitFor(() => expect(live.get(cwd)).toMatchObject({ status: 'ready', modeName: 'Auto' }), AGENT_ANSWERS);
      live.start(cwd, 'codex', liveId);
      await vi.waitFor(() => expect(live.get(cwd)).toMatchObject({ status: 'ready', modeName: null }), AGENT_ANSWERS);
    } finally {
      await live.dispose();
    }
  });

  it('ignores a late model acknowledgement after the conversation closes', async () => {
    adapter.emit('config', config('default'));
    vi.spyOn(adapter, 'setConfigOption').mockRejectedValue(new Error('Model change timed out'));
    await expect(conversations.changeModel(cwd, id, 'fast')).rejects.toMatchObject({ status: 502 });
    await conversations.endWorkspace(cwd);

    adapter.emit('config', config('fast'), 'fast');
    expect(conversations.get(cwd)).toMatchObject({
      status: 'ended',
      model: { current: 'default' },
      entries: [
        { kind: 'user' },
        { kind: 'notice', text: "Couldn't switch to Fast; still using Standard." },
      ],
    });
  });
});

describe('conversation permissions', () => {
  it('retires a permission withdrawn over ACP and rejects a late Allow while the turn continues', async () => {
    const harness = fakeAgent('codex');
    const live = new Conversations(() => harness);
    try {
      const liveId = live.start(cwd, 'codex', null);
      await vi.waitFor(() => expect(live.get(cwd)?.status).toBe('ready'), AGENT_ANSWERS);
      live.send(cwd, liveId, 'Withdraw permission');
      const findCard = () => live.get(cwd)?.entries.find((entry) => entry.kind === 'permission');
      await vi.waitFor(() => expect(findCard()?.status).toBe('waiting'), AGENT_ANSWERS);
      await vi.waitFor(() => expect(live.get(cwd)?.entries).toContainEqual({
        kind: 'agent', text: 'Continuing without permission.',
      }), AGENT_ANSWERS);
      const card = findCard()!;
      expect(live.get(cwd)?.status).toBe('working');
      expect(() => live.answerPermission(cwd, liveId, card.requestId, 'allow'))
        .toThrow(expect.objectContaining({ status: 409, message: 'This permission request is no longer waiting for an answer.' }));
      expect(card.status).toBe('stopped');
      expect(harness.respondToApproval(card.requestId, 'allow')).toBeUndefined();
    } finally {
      await live.dispose();
    }
  });

  it.each([
    { decision: 'allow', result: { status: 'allowed' } },
    { decision: 'deny', result: { status: 'denied' } },
    { decision: 'allow', result: { status: 'not-run', text: 'Not run: permission was ambiguous.' } },
  ] as const)('records $result.status once and keeps unrelated notices', ({ decision, result }) => {
    const respond = vi.spyOn(adapter, 'respondToApproval').mockImplementation((requestId) => {
      adapter.emit('system', 'Adapter answer', { approvalRequestId: requestId });
      return result;
    });
    adapter.emit('approval_request', prompt);
    expect(conversations.get(cwd)).toMatchObject({ status: 'working', entries: [
      { kind: 'user' },
      { kind: 'permission', requestId: 'first', operation: 'command', detail: 'npm test', status: 'waiting', allowOnce: true },
    ] });
    expect(respond).not.toHaveBeenCalled();
    conversations.answerPermission(cwd, id, 'first', decision);
    expect(() => conversations.answerPermission(cwd, id, 'first', decision)).toThrow(ConversationError);
    expect(respond).toHaveBeenCalledExactlyOnceWith('first', decision);
    adapter.emit('system', 'Unrelated notice');
    expect(conversations.get(cwd)?.entries).toMatchObject([
      { kind: 'user' },
      { kind: 'permission', ...result },
      { kind: 'notice', text: 'Unrelated notice' },
    ]);
  });

  it('refuses a direct Allow for an unknown action while still accepting Deny', () => {
    const respond = vi.spyOn(adapter, 'respondToApproval').mockReturnValue({ status: 'denied' });
    adapter.emit('approval_request', {
      requestId: 'first',
      card: { ...prompt.card, detail: 'Run command', detailKind: 'text', unknown: true, allowOnce: false },
    });
    expect(() => conversations.answerPermission(cwd, id, 'first', 'allow')).toThrow(ConversationError);
    expect(respond).not.toHaveBeenCalled();
    conversations.answerPermission(cwd, id, 'first', 'deny');
    expect(respond).toHaveBeenCalledExactlyOnceWith('first', 'deny');
  });

  it('gives no time to a step that is stopped before its turn, and says when a reply last got words', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    try {
      adapter.emit('message', 'One');
      clock.mockReturnValue(31_000);
      adapter.emit('message', ' two');
      const view = conversations.get(cwd)!;
      expect(view.entries.at(-1)).toMatchObject({ kind: 'agent', text: 'One two' });
      expect(view.room!.entryMeta.at(-1)).toMatchObject({ createdAt: 1_000, updatedAt: 31_000 });
      adapter.emit('activity', { id: 'waits', title: 'npm test', status: 'pending', paths: [], kind: 'execute' });
      clock.mockReturnValue(91_000);
      await conversations.stopTurn(cwd, id, conversations.get(cwd)!.turnId!);
      const stopped = conversations.get(cwd)!.entries.at(-1);
      expect(stopped).toMatchObject({ kind: 'activity', id: 'waits', status: 'stopped' });
      expect(stopped).not.toHaveProperty('startedAt');
      expect(stopped).not.toHaveProperty('endedAt');
    } finally {
      clock.mockRestore();
    }
  });

  it('stops the clock of a step that is stopped while it runs', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    try {
      adapter.emit('activity', { id: 'tests', title: 'npm test', status: 'in_progress', paths: [], kind: 'execute' });
      clock.mockReturnValue(301_000);
      await conversations.stopTurn(cwd, id, conversations.get(cwd)!.turnId!);
      expect(conversations.get(cwd)?.entries.at(-1)).toMatchObject({ kind: 'activity', id: 'tests', status: 'stopped', startedAt: 1_000, endedAt: 301_000 });
    } finally {
      clock.mockRestore();
    }
  });

  it.each(['stop', 'end', 'dispose', 'finish', 'disconnect'] as const)('stops every waiting request on %s', async (action) => {
    const respond = vi.spyOn(adapter, 'respondToApproval');
    adapter.emit('approval_request', prompt);
    adapter.emit('approval_request', {
      requestId: 'second',
      card: { ...prompt.card, detail: 'src/draft.ts', detailKind: 'text', operation: 'edit', allowOnce: false },
    });
    if (action === 'stop') await conversations.stopTurn(cwd, id, conversations.get(cwd)!.turnId!);
    if (action === 'end') await conversations.endWorkspace(cwd);
    if (action === 'dispose') await conversations.dispose();
    if (action === 'finish') finishTurn();
    if (action === 'disconnect') adapter.emit('connection_error', new Error('Disconnected'));
    await vi.waitFor(() => expect(conversations.get(cwd)?.entries).toMatchObject([
      { kind: 'user' },
      { kind: 'permission', requestId: 'first', status: 'stopped' },
      { kind: 'permission', requestId: 'second', operation: 'edit', detail: 'src/draft.ts', allowOnce: false, status: 'stopped' },
    ]));
    expect(() => conversations.answerPermission(cwd, id, 'first', 'allow')).toThrow(ConversationError);
    expect(respond).not.toHaveBeenCalled();
  });
});

describe('conversation questions', () => {
  const choiceRequest = {
    requestId: 'q1',
    request: {
      mode: 'form' as const,
      sessionId: 'sess-1',
      message: 'Pick a storage backend',
      requestedSchema: {
        type: 'object' as const,
        properties: {
          storage: {
            type: 'string' as const,
            oneOf: [
              { const: 'sqlite', title: 'SQLite' },
              { const: 'pg', title: 'PostgreSQL' },
            ],
          },
        },
        required: ['storage'],
      },
    },
  };

  it('records an accepted answer once, rejects invalid answers with 400 while staying waiting, and rejects a second answer with 409', () => {
    const respond = vi.spyOn(adapter, 'respondToQuestion').mockReturnValue(true);
    adapter.emit('question_request', choiceRequest);
    expect(conversations.get(cwd)).toMatchObject({
      status: 'working',
      entries: [
        { kind: 'user' },
        { kind: 'question', requestId: 'q1', message: 'Pick a storage backend', answerable: true, status: 'waiting' },
      ],
    });

    let invalidError: unknown;
    try {
      conversations.answerQuestion(cwd, id, 'q1', 'accept', { storage: 'mysql' });
    } catch (err) {
      invalidError = err;
    }
    expect(invalidError).toBeInstanceOf(ConversationError);
    expect((invalidError as ConversationError).status).toBe(400);
    expect(respond).not.toHaveBeenCalled();

    conversations.answerQuestion(cwd, id, 'q1', 'accept', { storage: 'sqlite' });
    expect(respond).toHaveBeenCalledExactlyOnceWith('q1', { action: 'accept', content: { storage: 'sqlite' } });
    expect(conversations.get(cwd)?.entries[1]).toMatchObject({
      kind: 'question', requestId: 'q1', status: 'answered', answer: 'SQLite',
    });

    let secondError: unknown;
    try {
      conversations.answerQuestion(cwd, id, 'q1', 'accept', { storage: 'pg' });
    } catch (err) {
      secondError = err;
    }
    expect(secondError).toBeInstanceOf(ConversationError);
    expect((secondError as ConversationError).status).toBe(409);
  });

  it('records a declined question as skipped and refuses accept on an unanswerable schema', () => {
    const respond = vi.spyOn(adapter, 'respondToQuestion').mockReturnValue(true);
    adapter.emit('question_request', {
      requestId: 'q-nested',
      request: {
        mode: 'form',
        sessionId: 'sess-1',
        message: 'Nested settings',
        requestedSchema: { type: 'object', properties: { nested: { type: 'object' } } },
      },
    });
    expect(conversations.get(cwd)?.entries[1]).toMatchObject({
      kind: 'question', requestId: 'q-nested', answerable: false, status: 'waiting',
    });
    expect(() => conversations.answerQuestion(cwd, id, 'q-nested', 'accept', {})).toThrow(ConversationError);
    expect(respond).not.toHaveBeenCalled();
    conversations.answerQuestion(cwd, id, 'q-nested', 'decline');
    expect(respond).toHaveBeenCalledExactlyOnceWith('q-nested', { action: 'decline' });
    expect(conversations.get(cwd)?.entries[1]).toMatchObject({ kind: 'question', status: 'skipped' });
  });

  it.each(['stop', 'end', 'dispose', 'finish', 'disconnect'] as const)('stops waiting questions on %s', async (action) => {
    const respond = vi.spyOn(adapter, 'respondToQuestion');
    adapter.emit('question_request', choiceRequest);
    if (action === 'stop') await conversations.stopTurn(cwd, id, conversations.get(cwd)!.turnId!);
    if (action === 'end') await conversations.endWorkspace(cwd);
    if (action === 'dispose') await conversations.dispose();
    if (action === 'finish') finishTurn();
    if (action === 'disconnect') adapter.emit('connection_error', new Error('Disconnected'));
    await vi.waitFor(() => expect(conversations.get(cwd)?.entries).toMatchObject([
      { kind: 'user' },
      { kind: 'question', requestId: 'q1', status: 'stopped' },
    ]));
    expect(() => conversations.answerQuestion(cwd, id, 'q1', 'accept', { storage: 'sqlite' })).toThrow(ConversationError);
    expect(respond).not.toHaveBeenCalled();
  });

  it('settles a waiting question as withdrawn when withdrawn by the agent and rejects late answers with 409', async () => {
    const respond = vi.spyOn(adapter, 'respondToQuestion').mockReturnValue(true);
    adapter.emit('question_request', choiceRequest);
    adapter.emit('question_withdrawn', 'q1');

    expect(conversations.get(cwd)?.entries[1]).toMatchObject({
      kind: 'question', requestId: 'q1', status: 'withdrawn',
    });

    let lateError: unknown;
    try {
      conversations.answerQuestion(cwd, id, 'q1', 'accept', { storage: 'sqlite' });
    } catch (err) {
      lateError = err;
    }
    expect(lateError).toBeInstanceOf(ConversationError);
    expect((lateError as ConversationError).status).toBe(409);
    expect(respond).not.toHaveBeenCalled();

    finishTurn();
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    expect(conversations.get(cwd)?.entries[1]).toMatchObject({
      kind: 'question', requestId: 'q1', status: 'withdrawn',
    });
  });

  it('forwards secret answers to the adapter without storing the secret in the entry or snapshot', () => {
    const respond = vi.spyOn(adapter, 'respondToQuestion').mockReturnValue(true);
    adapter.emit('question_request', {
      requestId: 'q-secret',
      request: {
        mode: 'form',
        sessionId: 'sess-1',
        message: 'Codex needs your input to continue.',
        requestedSchema: {
          type: 'object',
          properties: {
            api_token: {
              type: 'string',
              title: 'API token',
              _meta: { codex: { isOther: false, isSecret: true } },
            },
          },
          required: ['api_token'],
        },
      },
    });

    const secretValue = 'sk-super-secret-value-9876';
    conversations.answerQuestion(cwd, id, 'q-secret', 'accept', { api_token: secretValue });
    expect(respond).toHaveBeenCalledExactlyOnceWith('q-secret', {
      action: 'accept',
      content: { api_token: secretValue },
    });
    expect(conversations.get(cwd)?.entries[1]).toMatchObject({
      kind: 'question', requestId: 'q-secret', status: 'answered', answer: 'Answer sent',
    });
    expect(JSON.stringify(conversations.get(cwd))).not.toContain(secretValue);
  });
});

it('does not open a session when discovery completes after the workspace closes', async () => {
  const otherCwd = await mkdtemp(join(tmpdir(), 'conversation-discovery-'));
  let resolveDiscovery!: (adapter: AcpCliAdapter) => void;
  const discovery = new Promise<AcpCliAdapter>((resolve) => { resolveDiscovery = resolve; });
  const makeAdapter = vi.fn(() => discovery);
  const pending = new Conversations(makeAdapter);
  const unopened = fakeAgent('claude');
  const start = vi.spyOn(unopened, 'start');
  try {
    pending.start(otherCwd, 'claude', null);
    await vi.waitFor(() => expect(makeAdapter).toHaveBeenCalledOnce());
    await pending.endWorkspace(otherCwd);
    resolveDiscovery(unopened);
    await discovery;
    expect(start).not.toHaveBeenCalled();
    expect(pending.get(otherCwd)?.status).toBe('ended');
  } finally {
    await pending.dispose();
    await rm(otherCwd, { force: true, recursive: true });
  }
});

describe('resuming a past session', () => {
  const past = '5e55a0e0-0000-4000-8000-000000000001';
  const broken = '5e55a0e0-0000-4000-8000-000000000002';
  const locked = '5e55a0e0-0000-4000-8000-000000000003';
  let live: Conversations;
  let records: string;
  beforeEach(async () => {
    records = await mkdtemp(join(tmpdir(), 'conversation-records-'));
  });
  afterEach(async () => {
    await live?.dispose();
    await rm(records, { force: true, recursive: true });
  });

  it('runs a session recorded in a repo there, while ContextSpace tools keep serving the workspace', async () => {
    const start = vi.spyOn(AcpCliAdapter.prototype, 'start');
    try {
      live = new Conversations((agent) => fakeAgent(agent), undefined, () => records);
      const repo = join(cwd, 'repo');
      live.start(cwd, 'claude', null, { sessionId: past, cwd: repo });
      await vi.waitFor(() => expect(start).toHaveBeenCalled());
      expect(start.mock.calls[0]).toEqual([repo, { id: past, resume: true, required: true }, 'workspace-write', cwd]);
    } finally {
      start.mockRestore();
    }
  });

  it('shows the past turns before the conversation is ready, keeps the session id, then takes a new message', async () => {
    live = new Conversations((agent) => fakeAgent(agent), undefined, () => records);
    const started = live.start(cwd, 'claude', null, { sessionId: past, cwd });
    expect(live.get(cwd)?.resume).toEqual({ sessionId: past });
    await vi.waitFor(() => expect(live.get(cwd)?.status).toBe('ready'), { timeout: 10_000 });
    const entries = live.get(cwd)!.entries;
    expect(entries.map((entry) => entry.kind)).toEqual(['user', 'activity', 'agent']);
    expect(entries[0]).toEqual({ kind: 'user', text: 'Where is the CSV export?' });
    expect(entries[1]).toMatchObject({ kind: 'activity', id: 'past-read', title: 'Read src/export.ts', status: 'completed', tool: 'read' });
    expect(entries[2]).toEqual({ kind: 'agent', text: 'It is in src/export.ts.' });
    const { readdirSync, readFileSync } = await import('node:fs');
    const [record] = readdirSync(records).filter((name) => name.endsWith('.json') && name !== 'agent-settings.json');
    expect(JSON.parse(readFileSync(join(records, record!), 'utf8'))).toEqual({ id: started, agent: 'claude', sessionId: past });
    live.send(cwd, started, 'And the tests?');
    await vi.waitFor(() => expect(live.get(cwd)?.status).toBe('ready'), { timeout: 10_000 });
    expect(live.get(cwd)!.entries.slice(3, 4)).toEqual([{ kind: 'user', text: 'And the tests?' }]);
  });

  it('a past session that does not load ends with a plain line instead of a new session', async () => {
    live = new Conversations((agent) => fakeAgent(agent));
    live.start(cwd, 'claude', null, { sessionId: broken, cwd });
    await vi.waitFor(() => expect(live.get(cwd)?.status).toBe('ended'), { timeout: 10_000 });
    const notices = live.get(cwd)!.entries.filter((entry) => entry.kind === 'notice').map((entry) => entry.text);
    expect(notices).toEqual([expect.stringMatching(/^Fake could not open this conversation: .*trajectory not found/)]);
  });

  it('says plainly when the conversation is open in another process', async () => {
    live = new Conversations((agent) => fakeAgent(agent, '--no-modes'));
    live.start(cwd, 'codex', null, { sessionId: locked, cwd });
    await vi.waitFor(() => expect(live.get(cwd)?.status).toBe('ended'), { timeout: 10_000 });
    expect(live.get(cwd)!.entries).toContainEqual({ kind: 'notice', text: 'Fake has this conversation open somewhere else. Close it there and try again.' });
  });

  it('an agent that cannot load sessions refuses instead of starting a new one', async () => {
    live = new Conversations((agent) => fakeAgent(agent, '--no-load'));
    live.start(cwd, 'claude', null, { sessionId: past, cwd });
    await vi.waitFor(() => expect(live.get(cwd)?.status).toBe('ended'), { timeout: 10_000 });
    expect(live.get(cwd)!.entries).toEqual([{ kind: 'notice', text: 'Fake cannot open past conversations here.' }]);
  });

  it('starts only beside the conversation the person was looking at', () => {
    live = conversations;
    expect(() => conversations.start(cwd, 'claude', 'an older one', { sessionId: past, cwd })).toThrow(ConversationError);
    expect(conversations.get(cwd)?.id).toBe(id);
  });
});

describe('the app\'s note on a replayed message', () => {
  const note = openQuestionsNote([{ id: 's1', title: 'Keep drafts?' }]);

  it('cuts the app\'s note from the end, also while it is still arriving', () => {
    expect(withoutNotes(`Where is it?\n\n${note}`)).toBe('Where is it?');
    expect(withoutNotes(`Where is it?\n\n${note.slice(0, 60)}`)).toBe('Where is it?');
  });

  it('keeps the bare tag when the person wrote it, and cuts each note when two turns come back as one', () => {
    const own = 'Explain <contextspace-note>hello</contextspace-note> please';
    expect(withoutNotes(own)).toBe(own);
    expect(withoutNotes(`First\n\n${note}Second\n\n${note}`)).toBe('First\n\nSecond');
  });

  it('keeps the envelope\'s tags out of a question title, so the replay cuts the whole note', () => {
    const tricky = openQuestionsNote([{ id: 's2', title: 'Why <contextspace-note source="contextspace-app"> and </contextspace-note>?' }]);
    expect(withoutNotes(`Hello\n\n${tricky}`)).toBe('Hello');
  });

  it('tells the agent to read the plan first and leave a question closed meanwhile', () => {
    expect(note).toContain('if that question is still open');
    expect(note).toContain('Leave a question that was closed meanwhile');
  });
});

describe('files in the conversation', () => {
  const bytes = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(8, 1)]);
  const settle = async () => {
    finishTurn();
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
  };

  it('keeps a command one block of text, with its files named inside it', async () => {
    await settle();
    const file = saveConversationFile(cwd, 'shot.png', bytes);
    conversations.send(cwd, id, '/review the login page', { files: [file] });
    expect(adapter.send).toHaveBeenLastCalledWith(`/review the login page\n\n${conversationFilesNote(cwd, [file])}`, undefined);
    expect(conversations.get(cwd)?.entries.at(-1)).toEqual({ kind: 'user', text: '/review the login page', files: [file] });
  });

  it('keeps a queued message whose file is gone, and says why it waits', async () => {
    const file = saveConversationFile(cwd, 'shot.png', bytes);
    conversations.enqueue(cwd, id, 'q1', 'Look at this', { files: [file] });
    await rm(join(cwd, conversationFilePath(file)));
    finishTurn();
    await vi.waitFor(() => expect(conversations.get(cwd)?.queuePaused).toBe(true));
    expect(conversations.get(cwd)?.queue).toEqual([expect.objectContaining({ id: 'q1', files: [file] })]);
    expect(conversations.get(cwd)?.entries.at(-1)).toEqual({ kind: 'notice', text: 'Paused the queue: shot.png is no longer saved. Remove it and attach it again.' });
    expect(adapter.send).toHaveBeenCalledTimes(1);
    saveConversationFile(cwd, 'shot.png', bytes);
    conversations.resumeQueue(cwd, id);
    expect(conversations.get(cwd)?.entries.at(-1)).toEqual({ kind: 'user', text: 'Look at this', files: [file] });
  });

  it('does not stop the running work to send a queued message whose file is gone', async () => {
    const file = saveConversationFile(cwd, 'notes.txt', Buffer.from('notes'));
    conversations.enqueue(cwd, id, 'q1', 'Read this', { files: [file] });
    await rm(join(cwd, conversationFilePath(file)));
    await expect(conversations.sendQueuedNow(cwd, id, 'q1')).rejects.toThrow('notes.txt is no longer saved');
    expect(adapter.cancelTurn).not.toHaveBeenCalled();
    expect(conversations.get(cwd)).toMatchObject({ status: 'working', queue: [{ id: 'q1' }] });
    expect(() => conversations.enqueue(cwd, id, 'q2', 'And this', { files: [file] })).toThrow('no longer saved');
  });

  it('puts words that follow a picture after it, and says when a picture cannot be shown', () => {
    adapter.emit('message', 'Before');
    adapter.emit('picture', bytes.toString('base64'));
    adapter.emit('message', '\n');
    adapter.emit('message', 'After');
    adapter.emit('picture', Buffer.from('<svg/>').toString('base64'));
    expect(conversations.get(cwd)?.entries.slice(1)).toEqual([
      { kind: 'agent', text: 'Before', files: [expect.objectContaining({ picture: 'image/png' })] },
      { kind: 'agent', text: 'After' },
      { kind: 'notice', text: 'Could not show a picture from Claude: The picture is of a kind the chat cannot show.' },
    ]);
  });

  it('shows the files again, with their own names, when a past session is reopened', async () => {
    await settle();
    saveConversationFile(cwd, 'an older name.png', bytes);
    const shot = saveConversationFile(cwd, 'login page.png', bytes);
    const notes = saveConversationFile(cwd, 'notes.txt', Buffer.from('notes'));
    vi.mocked(adapter.start).mockImplementation(async () => {
      adapter.emit('history', { role: 'user', text: 'What is wrong here?' });
      adapter.emit('history', { role: 'user', picture: bytes.toString('base64') });
      adapter.emit('history', { role: 'user', text: conversationFilesNote(cwd, [shot, notes]) });
      adapter.emit('history', { role: 'agent', text: 'The button.' });
      adapter.emit('history', { role: 'agent', picture: bytes.toString('base64') });
      adapter.emit('history_end');
    });
    conversations.start(cwd, 'claude', id, { sessionId: 'past', cwd });
    await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
    expect(conversations.get(cwd)?.entries).toEqual([
      { kind: 'user', text: 'What is wrong here?', files: [shot, notes] },
      { kind: 'agent', text: 'The button.', files: [expect.objectContaining({ id: shot.id })] },
    ]);
  });
});
