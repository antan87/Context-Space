import type * as acp from '@agentclientprotocol/sdk/unstable';
import type { ChildProcess } from 'node:child_process';
import * as childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execa } from 'execa';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AcpCliAdapter,
  createAcpTransport,
  decideReadOnlyPermission,
  extractAcpUsage,
  isSafeAcpSessionId,
  signInPage,
  type AcpActivity,
  type AcpAdapterClient,
  type AcpCliAdapterOptions,
  type AcpConnection,
  type AcpHistoryEntry,
  type AcpTransportFactory,
} from './AcpCliAdapter.js';
import type { NormalizedUsage, NormalizedRemainingQuota } from '../types.js';
import { getLocalMcpServerConfig } from './mcp-config.js';
import { MCP_ROLE_CEILING_CAPABILITY, MCP_ROLE_CEILING_ENV } from '../utils/constants.js';

vi.mock('execa', { spy: true });
vi.mock('node:child_process', { spy: true });

const SESSION_ID = '123e4567-e89b-12d3-a456-426614174000';
const permission = (toolCallId: string, options: acp.PermissionOption[]): acp.RequestPermissionRequest => ({
  sessionId: SESSION_ID, toolCall: { toolCallId, kind: 'execute', rawInput: { command: 'npm test' } }, options,
});

class FakeChild extends EventEmitter {
  stdin = { end: vi.fn() };
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  killed = false;
  exitCode: number | null = null;
  pid: number | undefined;

  /** Ends when its input closes, as a real agent does. Without this, stop() waits its full five seconds. */
  endsWithItsInput() {
    this.stdin.end.mockImplementation(() => { this.exitCode = 0; this.emit('exit', 0); });
    return this;
  }
}

function makeConnection(overrides: Partial<AcpConnection> = {}): AcpConnection {
  return {
    initialize: vi.fn().mockResolvedValue({
      protocolVersion: 1,
      agentCapabilities: { loadSession: true },
    }),
    newSession: vi.fn().mockResolvedValue({ sessionId: SESSION_ID }),
    loadSession: vi.fn().mockResolvedValue({}),
    prompt: vi.fn().mockResolvedValue({ stopReason: 'end_turn' }),
    cancel: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
    closed: new Promise<void>(() => {}),
    ...overrides,
  };
}

function makeHarness(connection: AcpConnection, options?: Partial<AcpCliAdapterOptions>) {
  const child = new FakeChild();
  let client: AcpAdapterClient | undefined;
  const factory: AcpTransportFactory = vi.fn((options) => {
    client = options.client;
    return { process: child as unknown as ChildProcess, connection };
  });
  const harness = new AcpCliAdapter({
    executable: 'copilot',
    args: [],
    label: 'GitHub Copilot CLI',
    loginCommand: 'copilot login',
    validateSessionId: (id) => id === SESSION_ID,
    transportFactory: factory,
    ...options,
  });
  return { harness, child, factory, getClient: () => client! };
}

describe('mode switch after its timeout', () => {
  it('still switches the menu when the agent acknowledges late', async () => {
    const response = Promise.withResolvers<acp.SetSessionModeResponse>();
    const connection = makeConnection({
      newSession: vi.fn().mockResolvedValue({ sessionId: SESSION_ID, modes: {
        currentModeId: 'ask', availableModes: [{ id: 'ask', name: 'Ask' }, { id: 'full', name: 'Full access' }],
      } }),
      setSessionMode: () => response.promise,
    });
    const { harness, child } = makeHarness(connection, { modelSelectionTimeoutMs: 100 });
    child.endsWithItsInput();
    const modes = vi.fn();
    harness.on('modes', modes);
    await harness.start('/workspace');
    expect(modes).toHaveBeenLastCalledWith(expect.objectContaining({ current: 'ask' }));
    vi.useFakeTimers();
    try {
      const timedOut = expect(harness.setMode('full')).rejects.toThrow('timed out');
      await vi.advanceTimersByTimeAsync(100);
      await timedOut;
      response.resolve({});
      await vi.waitFor(() => expect(modes).toHaveBeenLastCalledWith(expect.objectContaining({ current: 'full' })));
    } finally {
      vi.useRealTimers();
      await harness.stop();
    }
  });
});

describe('late model selection responses', () => {
  it.each(['rejection', 'success after stop'])('ignores a late %s', async (outcome) => {
    const response = Promise.withResolvers<acp.SetSessionConfigOptionResponse>();
    const connection = makeConnection({ setConfigOption: () => response.promise });
    const { harness, child } = makeHarness(connection, { modelSelectionTimeoutMs: 100 });
    const config = vi.fn();
    harness.on('config', config);
    await harness.start('/workspace');

    vi.useFakeTimers();
    try {
      const timedOut = expect(harness.setConfigOption('model', 'fast')).rejects.toThrow('timed out');
      await vi.advanceTimersByTimeAsync(100);
      await timedOut;

      if (outcome === 'rejection') {
        response.reject(new Error('Model rejected'));
      } else {
        child.exitCode = 0;
        await harness.stop();
        response.resolve({ configOptions: [] });
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(config).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      child.exitCode = 0;
      await harness.stop();
    }
  });
});

describe('conversation workspace edit mode', () => {
  function makeSession(
    agent: string,
    currentModeId?: string,
    targets: string[] = ['acceptEdits', 'workspace-write'],
    acceptWorkspaceEdits = true,
  ) {
    const modes = currentModeId === undefined ? undefined : {
      currentModeId,
      availableModes: [...new Set([currentModeId, ...targets])].map((id) => ({
        id, name: id, description: id,
      })),
    };
    const setSessionMode = vi.fn().mockResolvedValue({});
    const overrides = {
      newSession: vi.fn().mockResolvedValue({ sessionId: SESSION_ID, modes }),
      loadSession: vi.fn().mockResolvedValue({ modes }),
      setSessionMode,
    };
    const connection = makeConnection(overrides);
    const options = { harness: agent, label: agent === 'claude' ? 'Claude' : 'Codex', acceptWorkspaceEdits };
    const { harness, child, getClient } = makeHarness(connection, options);
    const session = vi.fn();
    const system = vi.fn();
    harness.on('session', session);
    harness.on('system', system);
    return { harness, child, getClient, connection, setSessionMode, session, system };
  }

  it.each([
    ['claude', 'default', 'acceptEdits'],
    ['codex', 'read-only', 'workspace-write'],
  ])('switches %s from %s to %s before announcing a new session', async (agent, from, to) => {
    const { harness, setSessionMode, session } = makeSession(agent, from, [to]);
    await harness.start('C:\\workspace', undefined, 'workspace-write');
    expect(setSessionMode).toHaveBeenCalledExactlyOnceWith({ sessionId: SESSION_ID, modeId: to });
    expect(setSessionMode).toHaveBeenCalledBefore(session);
    expect(session).toHaveBeenCalledExactlyOnceWith(SESSION_ID);
  });

  it.each([
    ['claude', 'plan'],
    ['claude', 'auto'],
    ['claude', 'bypassPermissions'],
    ['claude', 'acceptEdits'],
    ['codex', 'agent'],
    ['codex', 'agent-full-access'],
    ['codex', 'workspace-write'],
    ['other', 'default'],
    ['claude', 'read-only'],
    ['codex', 'default'],
    ['claude', undefined],
  ])('does not request a mode change for %s in %s', async (agent, currentModeId) => {
    const { harness, setSessionMode, session } = makeSession(agent, currentModeId);
    await harness.start('C:\\workspace', undefined, 'workspace-write');
    expect(setSessionMode).not.toHaveBeenCalled();
    expect(session).toHaveBeenCalledExactlyOnceWith(SESSION_ID);
  });

  it('does not request a mode that the agent did not offer', async () => {
    const { harness, setSessionMode } = makeSession('codex', 'read-only', ['agent']);
    await harness.start('C:\\workspace', undefined, 'workspace-write');
    expect(setSessionMode).not.toHaveBeenCalled();
  });

  it('does not request a mode change for a non-conversation adapter', async () => {
    const { harness, setSessionMode } = makeSession('claude', 'default', ['acceptEdits'], false);
    await harness.start('C:\\workspace', undefined, 'workspace-write');
    expect(setSessionMode).not.toHaveBeenCalled();
  });

  it('switches the mode reported by a resumed session', async () => {
    const { harness, connection, setSessionMode, session } = makeSession('claude', 'default', ['acceptEdits']);
    await harness.start('C:\\workspace', { id: SESSION_ID, resume: true }, 'workspace-write');
    expect(connection.loadSession).toHaveBeenCalledOnce();
    expect(connection.newSession).not.toHaveBeenCalled();
    expect(setSessionMode).toHaveBeenCalledExactlyOnceWith({ sessionId: SESSION_ID, modeId: 'acceptEdits' });
    expect(setSessionMode).toHaveBeenCalledBefore(session);
  });

  it.each(['rejection', 'timeout'])('starts and accepts prompts after a mode change %s', async (failure) => {
    vi.useFakeTimers();
    try {
      const { harness, getClient, connection, setSessionMode, session, system } = makeSession('claude', 'default', ['acceptEdits']);
      if (failure === 'rejection') setSessionMode.mockRejectedValue(new Error('Mode denied'));
      else setSessionMode.mockImplementation(() => new Promise(() => {}));
      const permission = vi.fn(({ requestId }) => harness.respondToApproval(requestId, 'deny'));
      harness.on('approval_request', permission);
      vi.mocked(connection.prompt).mockImplementation(async () => {
        expect(await getClient().requestPermission({
          sessionId: SESSION_ID,
          toolCall: { toolCallId: 'edit', kind: 'edit' },
          options: [{ optionId: 'deny', name: 'Deny', kind: 'reject_once' }],
        })).toEqual({ outcome: { outcome: 'selected', optionId: 'deny' } });
        await getClient().sessionUpdate({
          sessionId: SESSION_ID,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Edit skipped.' } },
        });
        return { stopReason: 'end_turn' };
      });

      const start = harness.start('C:\\workspace', undefined, 'workspace-write');
      await vi.advanceTimersByTimeAsync(0);
      if (failure === 'timeout') {
        expect(session).not.toHaveBeenCalled();
        await vi.advanceTimersToNextTimerAsync();
      }
      await start;
      expect(setSessionMode).toHaveBeenCalledOnce();
      expect(system).toHaveBeenCalledExactlyOnceWith('Could not switch Claude to accept workspace edits.');
      expect(session).toHaveBeenCalledExactlyOnceWith(SESSION_ID);
      await harness.send('Edit a file');
      expect(permission).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['config update first', 'acknowledgement first'] as const)(
    'reports a late workspace edit switch with the %s',
    async (order) => {
      vi.useFakeTimers();
      const { harness, child, getClient, connection, setSessionMode, system } = makeSession('claude', 'default', ['acceptEdits']);
      const acknowledgement = Promise.withResolvers<acp.SetSessionModeResponse>();
      setSessionMode.mockReturnValue(acknowledgement.promise);
      vi.mocked(connection.prompt).mockImplementation(async () => {
        await getClient().sessionUpdate({
          sessionId: SESSION_ID,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done' } },
        });
        return { stopReason: 'end_turn' };
      });
      const mode = vi.fn();
      harness.on('mode', mode);
      const reportMode = () => getClient().sessionUpdate({
        sessionId: SESSION_ID,
        update: {
          sessionUpdate: 'config_option_update',
          configOptions: [{
            id: 'permission-mode', type: 'select', category: 'mode', name: 'Permission mode',
            currentValue: 'acceptEdits',
            options: [{ value: 'acceptEdits', name: 'Accept edits' }],
          }],
        },
      });
      const acknowledge = async () => {
        acknowledgement.resolve({});
        await vi.advanceTimersByTimeAsync(0);
      };
      try {
        const start = harness.start('/workspace', undefined, 'workspace-write');
        await vi.advanceTimersByTimeAsync(10_000);
        await start;
        expect(mode).toHaveBeenLastCalledWith('default');
        expect(system).toHaveBeenCalledExactlyOnceWith('Could not switch Claude to accept workspace edits.');

        if (order === 'config update first') await reportMode();
        else await acknowledge();
        expect.soft(mode).toHaveBeenLastCalledWith('acceptEdits');

        if (order === 'config update first') await acknowledge();
        else await reportMode();
        await harness.send('Keep working');
        expect.soft(mode).toHaveBeenLastCalledWith('acceptEdits');
        expect(system.mock.calls).toEqual([
          ['Could not switch Claude to accept workspace edits.'],
          ['Claude switched to accept workspace edits after all.'],
        ]);
      } finally {
        vi.useRealTimers();
        child.exitCode = 0;
        await harness.stop();
      }
    },
  );

  it.each(['the agent reports Auto', 'the session stops', 'the agent rejects the switch'] as const)(
    'keeps the mode and failure notice when %s after the switch times out',
    async (outcome) => {
      vi.useFakeTimers();
      const { harness, child, getClient, setSessionMode, system } = makeSession('claude', 'default', ['acceptEdits', 'auto']);
      const acknowledgement = Promise.withResolvers<acp.SetSessionModeResponse>();
      setSessionMode.mockReturnValue(acknowledgement.promise);
      const mode = vi.fn();
      harness.on('mode', mode);
      try {
        const start = harness.start('/workspace', undefined, 'workspace-write');
        await vi.advanceTimersByTimeAsync(10_000);
        await start;

        if (outcome === 'the agent reports Auto') {
          await getClient().sessionUpdate({
            sessionId: SESSION_ID,
            update: { sessionUpdate: 'current_mode_update', currentModeId: 'auto' },
          });
        } else if (outcome === 'the session stops') {
          child.exitCode = 0;
          await harness.stop();
        }
        if (outcome === 'the agent rejects the switch') acknowledgement.reject(new Error('Mode denied'));
        else acknowledgement.resolve({});
        await vi.advanceTimersByTimeAsync(0);

        expect(mode).toHaveBeenLastCalledWith(outcome === 'the agent reports Auto' ? 'auto' : 'default');
        expect(system).toHaveBeenCalledExactlyOnceWith('Could not switch Claude to accept workspace edits.');
      } finally {
        vi.useRealTimers();
        child.exitCode = 0;
        await harness.stop();
      }
    },
  );
});

describe('read-only ACP permissions', () => {
  const options: acp.PermissionOption[] = [
    { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
    { optionId: 'reject', name: 'Reject once', kind: 'reject_once' },
  ];

  it.each(['read', 'search', 'edit', 'delete', 'move', 'execute', 'fetch', 'other'] as const)(
    'rejects every escalated %s operation',
    (kind) => {
      expect(decideReadOnlyPermission({
        sessionId: SESSION_ID,
        toolCall: { toolCallId: 'tool', kind },
        options,
      })).toEqual({ outcome: { outcome: 'selected', optionId: 'reject' } });
    },
  );

  it('cancels when the provider offers no policy-compatible option', () => {
    expect(decideReadOnlyPermission({
      sessionId: SESSION_ID,
      toolCall: { toolCallId: 'tool', kind: 'edit' },
      options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_always' }],
    })).toEqual({ outcome: { outcome: 'cancelled' } });
  });

  it.each([
    ['only permanent rejection', [{ optionId: 'reject', name: 'Always reject', kind: 'reject_always' }]],
    ['a conflicting id', [...options, { optionId: 'reject', name: 'Always allow', kind: 'allow_always' }]],
    ['a duplicated id', [...options, options[1]]],
  ] satisfies [string, acp.PermissionOption[]][])('cancels a listener-free request with %s', async (_label, choices) => {
    const { harness, getClient } = makeHarness(makeConnection());
    await harness.start(process.cwd());
    await expect(getClient().requestPermission(permission('test', choices))).resolves.toEqual({
      outcome: { outcome: 'cancelled' },
    });
  });

  it('uses an unambiguous one-time rejection when an earlier choice has a conflicting id', () => {
    expect(decideReadOnlyPermission(permission('test', [
      ...options,
      { optionId: 'reject', name: 'Always allow', kind: 'allow_always' },
      { optionId: 'safe', name: 'Reject this time', kind: 'reject_once' },
    ]))).toEqual({ outcome: { outcome: 'selected', optionId: 'safe' } });
  });

  it('answers two simultaneous permission requests in reverse order', async () => {
    const { harness, getClient } = makeHarness(makeConnection());
    await harness.start(process.cwd());
    const ids: string[] = [];
    harness.on('approval_request', ({ requestId }) => ids.push(requestId));
    const first = getClient().requestPermission(permission('first', options));
    const second = getClient().requestPermission(permission('second', [
      { optionId: 'second-allow', name: 'Allow once', kind: 'allow_once' },
    ]));
    expect(ids).toHaveLength(2);
    expect(harness.respondToApproval(ids[1], 'allow')).toEqual({ status: 'allowed' });
    await expect(second).resolves.toEqual({ outcome: { outcome: 'selected', optionId: 'second-allow' } });
    expect(harness.respondToApproval(ids[0], 'deny')).toEqual({ status: 'denied' });
    await expect(first).resolves.toEqual({ outcome: { outcome: 'selected', optionId: 'reject' } });
    expect(harness.respondToApproval(ids[1], 'allow')).toBeUndefined();
  });
});

describe('Antigravity ACP', () => {
  let home: string;
  let registry: string;

  beforeEach(() => {
    home = mkdtempSync(path.join(tmpdir(), 'acp-agy-'));
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    registry = path.join(home, '.gemini', 'config', 'mcp_config.json');
    mkdirSync(path.dirname(registry), { recursive: true });
    vi.mocked(execa).mockResolvedValue({ stdout: '[]' } as Awaited<ReturnType<typeof execa>>);
  });

  afterEach(() => {
    vi.mocked(execa).mockReset();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  function writeRegistration(ceilingAware: boolean, env?: Record<string, string>, file = registry, name = 'contextspace-mcp') {
    // A stdio server fixture only responds to MCP initialize. The capability
    // comes from the child process environment, as in the production server.
    const script = `
      const readline = require('node:readline');
      readline.createInterface({ input: process.stdin }).on('line', line => {
        const request = JSON.parse(line);
        if (request.method !== 'initialize') return;
        const capabilities = ${ceilingAware}
          ? { experimental: { '${MCP_ROLE_CEILING_CAPABILITY}': { role: process.env.${MCP_ROLE_CEILING_ENV} } } }
          : {};
        console.log(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: {
          capabilities, protocolVersion: request.params.protocolVersion,
          serverInfo: { name: 'contextspace-mcp', version: 'test' },
        } }));
      });
    `;
    mkdirSync(path.dirname(file), { recursive: true });
    // A renamed entry is recognised by the package.json above its entry script.
    mkdirSync(path.join(home, 'engine', 'dist'), { recursive: true });
    writeFileSync(path.join(home, 'engine', 'package.json'), JSON.stringify({ name: '@mrpatronz/nexusflow', version: '9.9.9' }));
    writeFileSync(file, JSON.stringify({
      // Extra args after -e only reach process.argv; they make a renamed entry
      // look like a real ContextSpace launch (entry script, then `mcp run`).
      mcpServers: { [name]: { command: process.execPath, args: ['-e', script, path.join(home, 'engine', 'dist', 'index.js'), 'mcp', 'run'], env } },
    }));
  }

  function makeAntigravity(transportFactory?: AcpTransportFactory) {
    const harness = new AcpCliAdapter({
      executable: process.execPath,
      args: [fileURLToPath(new URL('./fixtures/fake-acp-agent.mjs', import.meta.url)), 'acp'],
      label: 'Antigravity',
      harness: 'antigravity',
      transportFactory,
    });
    const error = vi.fn();
    harness.on('error', error);
    return { harness, error };
  }

  it.each(['missing registry', 'unrelated server'])('starts a reviewer with no ContextSpace registration (%s) and passes no profile argument', async (scenario) => {
    if (scenario === 'unrelated server') {
      writeFileSync(registry, JSON.stringify({ mcpServers: { external: { command: 'external-test-only' } } }));
    }
    const { harness, error } = makeAntigravity();
    const output = vi.fn();
    harness.on('data', output);
    try {
      await harness.start(home);
      await harness.send('argv');
      expect(error).not.toHaveBeenCalled();
      expect(output).toHaveBeenCalledWith('["acp"]');
    } finally {
      await harness.stop();
    }
  });

  it('starts a reviewer with a ceiling-aware registration', async () => {
    writeRegistration(true);
    const connection = makeConnection();
    const { harness, error } = makeAntigravity(() => ({
      process: new FakeChild().endsWithItsInput() as unknown as ChildProcess, connection,
    }));
    try {
      await harness.start(home);
      expect(error).not.toHaveBeenCalled();
      expect(connection.newSession).toHaveBeenCalledOnce();
    } finally {
      await harness.stop();
    }
  });

  it.each(['old server', 'ceiling override', 'invalid registry', 'workspace alias', 'plugin server'])(
    'refuses a reviewer with an unverified registration (%s)',
    async (issue) => {
      if (issue === 'old server') writeRegistration(false);
      if (issue === 'ceiling override') writeRegistration(true, { [MCP_ROLE_CEILING_ENV]: 'developer' });
      if (issue === 'invalid registry') writeFileSync(registry, '{');
      if (issue === 'workspace alias') {
        writeRegistration(false, undefined, path.join(home, '.agents', 'mcp_config.json'), 'alias');
      }
      if (issue === 'plugin server') {
        const plugin = path.join(home, 'plugin');
        writeRegistration(false, undefined, path.join(plugin, 'mcp_config.json'));
        vi.mocked(execa).mockResolvedValueOnce({
          stdout: JSON.stringify([{ enabled: true, path: plugin }]),
        } as Awaited<ReturnType<typeof execa>>);
      }
      const factory = vi.fn();
      const { harness, error } = makeAntigravity(factory);
      try {
        await harness.start(home, { id: SESSION_ID, resume: true });
        expect(factory).not.toHaveBeenCalled();
        expect(error).toHaveBeenCalledExactlyOnceWith(new Error(
          'Antigravity failed: Update ContextSpace and replace its Antigravity MCP registration with the current ctxspace mcp run command, then try the reviewer again.',
        ));
      } finally {
        await harness.stop();
      }
    },
  );

  it('starts a builder with an old registration', async () => {
    writeRegistration(false);
    const connection = makeConnection();
    const { harness, error } = makeAntigravity(() => ({
      process: new FakeChild().endsWithItsInput() as unknown as ChildProcess, connection,
    }));
    try {
      await harness.start(home, undefined, 'workspace-write');
      expect(error).not.toHaveBeenCalled();
      expect(connection.newSession).toHaveBeenCalledOnce();
      expect(execa).not.toHaveBeenCalled();
    } finally {
      await harness.stop();
    }
  });
});

describe('AcpCliAdapter', () => {
  it('exchanges a streamed turn with a real ACP subprocess', async () => {
    const fixturePath = fileURLToPath(new URL('./fixtures/fake-acp-agent.mjs', import.meta.url));
    const harness = new AcpCliAdapter({
      executable: process.execPath,
      args: [fixturePath],
      label: 'Fake ACP',
      validateSessionId: (id) => id === SESSION_ID,
    });
    const output: string[] = [];
    harness.on('data', (text) => output.push(text));

    await harness.start(process.cwd());
    await harness.send('hello');
    harness.stop();

    expect(output).toEqual(['real ACP response']);
  });

  it('creates a provider session and streams only agent text', async () => {
    let client: AcpAdapterClient;
    const connection = makeConnection({
      prompt: vi.fn(async (): Promise<acp.PromptResponse> => {
        await client.sessionUpdate({
          sessionId: SESSION_ID,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'Hello from Copilot' },
          },
        });
        return { stopReason: 'end_turn' };
      }),
    });
    const fixture = makeHarness(connection);
    const sessions: string[] = [];
    const output: string[] = [];
    fixture.harness.on('session', (id) => sessions.push(id));
    fixture.harness.on('data', (text) => output.push(text));

    const start = fixture.harness.start('C:\\workspace');
    client = fixture.getClient();
    await start;
    await fixture.harness.send('Explain this repo');

    expect(sessions).toEqual([SESSION_ID]);
    expect(output).toEqual(['Hello from Copilot']);
    expect(connection.newSession).toHaveBeenCalledWith({
      cwd: 'C:\\workspace',
      mcpServers: [{
        name: 'contextspace-session',
        ...getLocalMcpServerConfig('C:\\workspace', 'review'),
        env: expect.arrayContaining([{ name: MCP_ROLE_CEILING_ENV, value: 'review' }]),
      }],
    });
    expect(fixture.factory).toHaveBeenCalledWith(expect.objectContaining({ mcpRole: 'review' }));
    expect(connection.prompt).toHaveBeenCalledWith({
      sessionId: SESSION_ID,
      prompt: [{ type: 'text', text: 'Explain this repo' }],
    });
  });

  it.each([undefined, { CTXSPACE_ROOM_URL: 'http://127.0.0.1:1/room' }])('tells its tool server which AI tool calls it, in a room or alone (%o)', async (roomEnv) => {
    const connection = makeConnection();
    const { harness } = makeHarness(connection, { harness: 'codex' });
    await harness.start('/workspace', undefined, 'workspace-write', '/workspace', roomEnv);
    expect(connection.newSession).toHaveBeenCalledWith(expect.objectContaining({ mcpServers: [expect.objectContaining({
      env: expect.arrayContaining([{ name: 'CTXSPACE_HARNESS', value: 'codex' }, ...Object.entries(roomEnv ?? {}).map(([name, value]) => ({ name, value }))]),
    })] }));
  });

  it('loads an existing session without replaying its history into the persisted chat', async () => {
    let client: AcpAdapterClient;
    const connection = makeConnection({
      loadSession: vi.fn(async () => {
        await client.sessionUpdate({
          sessionId: SESSION_ID,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'old replayed answer' },
          },
        });
        return {};
      }),
    });
    const fixture = makeHarness(connection);
    const output: string[] = [];
    fixture.harness.on('data', (text) => output.push(text));

    const start = fixture.harness.start('C:\\workspace', { id: SESSION_ID, resume: true }, 'workspace-write');
    client = fixture.getClient();
    await start;

    expect(connection.loadSession).toHaveBeenCalledWith({
      sessionId: SESSION_ID,
      cwd: 'C:\\workspace',
      mcpServers: [{
        name: 'contextspace-session',
        ...getLocalMcpServerConfig('C:\\workspace', 'developer'),
        env: expect.arrayContaining([{ name: MCP_ROLE_CEILING_ENV, value: 'developer' }]),
      }],
    });
    expect(fixture.factory).toHaveBeenCalledWith(expect.objectContaining({ mcpRole: 'developer' }));
    expect(connection.newSession).not.toHaveBeenCalled();
    expect(output).toEqual([]);
  });

  it('turns ACP authentication failures into login guidance', async () => {
    const connection = makeConnection({
      newSession: vi.fn().mockRejectedValue(new Error('auth_required')),
    });
    const { harness } = makeHarness(connection);
    const errors: string[] = [];
    harness.on('error', (error: Error) => errors.push(error.message));

    await harness.start('C:\\workspace');

    expect(errors).toEqual([
      'GitHub Copilot CLI is not signed in. Run `copilot login` in a terminal, then try again.',
    ]);
  });

  it('rejects invalid provider session ids before exposing them to the renderer', async () => {
    const connection = makeConnection({
      newSession: vi.fn().mockResolvedValue({ sessionId: 'not-the-expected-id' }),
    });
    const { harness } = makeHarness(connection);
    const errors: string[] = [];
    harness.on('error', (error: Error) => errors.push(error.message));

    await harness.start('C:\\workspace');

    expect(errors[0]).toMatch(/invalid session id/i);
  });

  it('handles agent_thought_chunk as active turn activity and streams thought tokens', async () => {
    let client: AcpAdapterClient;
    const connection = makeConnection({
      prompt: vi.fn(async (): Promise<acp.PromptResponse> => {
        await client.sessionUpdate({
          sessionId: SESSION_ID,
          update: {
            sessionUpdate: 'agent_thought_chunk',
            content: { type: 'text', text: 'Thinking about the solution...' },
          },
        });
        return { stopReason: 'end_turn' };
      }),
    });
    const fixture = makeHarness(connection);
    const output: string[] = [];
    const errors: string[] = [];
    fixture.harness.on('data', (text) => output.push(text));
    fixture.harness.on('error', (error: Error) => errors.push(error.message));

    const start = fixture.harness.start('C:\\workspace');
    client = fixture.getClient();
    await start;
    await fixture.harness.send('Think about this');

    expect(output).toEqual(['Thinking about the solution...']);
    expect(errors).toEqual([]);
  });

  it('reports a successful turn with no recognizable message', async () => {
    const { harness } = makeHarness(makeConnection());
    const errors: string[] = [];
    harness.on('error', (error: Error) => errors.push(error.message));
    await harness.start('C:\\workspace');

    await harness.send('Say something');

    expect(errors).toEqual([
      'GitHub Copilot CLI ended without a recognizable response. Update the harness and try again.',
    ]);
  });

  it('cancels the active ACP turn before closing the transport', async () => {
    let finishPrompt!: (response: acp.PromptResponse) => void;
    const connection = makeConnection({
      prompt: vi.fn(() => new Promise<acp.PromptResponse>((resolve) => {
        finishPrompt = resolve;
      })),
    });
    const { harness } = makeHarness(connection);
    await harness.start('C:\\workspace');
    const sending = harness.send('Long task');
    await vi.waitFor(() => expect(connection.prompt).toHaveBeenCalled());

    harness.stop();
    await vi.waitFor(() => expect(connection.cancel).toHaveBeenCalledWith({ sessionId: SESSION_ID }));
    finishPrompt({ stopReason: 'cancelled' });
    await sending;
  });

  it('does not publish idle for a process failure until the active prompt settles', async () => {
    let rejectPrompt!: (error: Error) => void;
    const connection = makeConnection({
      prompt: vi.fn(() => new Promise<acp.PromptResponse>((_resolve, reject) => {
        rejectPrompt = reject;
      })),
    });
    const { harness, child } = makeHarness(connection);
    const errors: string[] = [];
    const idle: number[] = [];
    harness.on('error', (error: Error) => errors.push(error.message));
    harness.on('idle', () => idle.push(1));
    await harness.start('C:\\workspace');
    const sending = harness.send('Long task');
    await vi.waitFor(() => expect(connection.prompt).toHaveBeenCalled());

    child.emit('error', new Error('transport broke'));

    expect(errors).toEqual(['GitHub Copilot CLI failed: transport broke']);
    expect(idle).toEqual([]);

    rejectPrompt(new Error('connection closed'));
    await sending;

    expect(errors).toEqual(['GitHub Copilot CLI failed: transport broke']);
    expect(idle).toHaveLength(1);
  });

  it('emits approval_request and resolves via respondToApproval when listener is attached', async () => {
    const connection = makeConnection();
    const { harness, getClient } = makeHarness(connection);
    await harness.start('C:\\workspace');

    const client = getClient();
    const requests: any[] = [];
    harness.on('approval_request', (req) => {
      requests.push(req);
      harness.respondToApproval(req.requestId, 'allow');
    });

    const permissionPromise = client.requestPermission({
      options: [
        { kind: 'allow_once', optionId: 'opt-allow' },
        { kind: 'reject_once', optionId: 'opt-deny' },
      ],
      toolCall: { title: 'Terminal Command', kind: 'execute', rawInput: { command: 'npm test' } } as any,
    } as any);

    const response = await permissionPromise;
    expect(requests).toHaveLength(1);
    expect(requests[0].tool).toBe('Terminal Command');
    expect(response).toEqual({
      outcome: { outcome: 'selected', optionId: 'opt-allow' },
    });
  });

  it('passes the permission payload and finds the earlier activity by tool call id', async () => {
    let finish!: (response: acp.PromptResponse) => void;
    const connection = makeConnection({
      prompt: vi.fn(() => new Promise<acp.PromptResponse>(resolve => { finish = resolve; })),
    });
    const { harness, getClient } = makeHarness(connection);
    await harness.start('C:\\workspace');
    const sending = harness.send('Look up a document');
    await vi.waitFor(() => expect(connection.prompt).toHaveBeenCalled());

    const client = getClient();
    for (const [toolCallId, title] of [['selected', 'docs: lookup'], ['other', 'docs: write']]) {
      await client.sessionUpdate({
        sessionId: SESSION_ID,
        update: { sessionUpdate: 'tool_call', toolCallId, title, kind: 'execute', status: 'pending' },
      });
    }
    const request: acp.RequestPermissionRequest = {
      sessionId: SESSION_ID,
      toolCall: { toolCallId: 'selected', kind: 'execute' },
      options: [{ kind: 'reject_once', optionId: 'decline', name: 'Decline' }],
      _meta: { is_mcp_tool_approval: true },
    };
    const seen = vi.fn(({ requestId }: { requestId: string }) => harness.respondToApproval(requestId, 'deny'));
    harness.on('approval_request', seen);
    await client.requestPermission(request);
    finish({ stopReason: 'end_turn' });
    await sending;

    expect(seen).toHaveBeenCalledWith(expect.objectContaining({
      request,
      earlierTool: expect.objectContaining({ title: 'docs: lookup', kind: 'execute' }),
    }));
  });

  describe('a single answer applies to one request only', () => {
    async function answer(options: acp.PermissionOption[], decision: 'allow' | 'deny', rawInput: unknown = { command: 'npm test' }) {
      const { harness, getClient } = makeHarness(makeConnection());
      await harness.start('C:\\workspace');
      const system: string[] = [];
      harness.on('system', (text: string) => system.push(text));
      harness.on('approval_request', (req) => harness.respondToApproval(req.requestId, decision));
      const response = await getClient().requestPermission({
        sessionId: SESSION_ID,
        options,
        toolCall: { toolCallId: 'tool', title: 'npm test', kind: 'execute', rawInput },
      });
      return { response, system };
    }

    it('cancels a direct Allow when the operation is unknown', async () => {
      const { response, system } = await answer([
        { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
      ], 'allow', {});
      expect(response).toEqual({ outcome: { outcome: 'cancelled' } });
      expect(system.join(' ')).toMatch(/did not describe what would be allowed/i);
    });

    it('never turns Allow into a permanent grant when only allow_always is offered', async () => {
      const { response, system } = await answer([
        { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
        { optionId: 'no', name: 'Reject', kind: 'reject_once' },
      ], 'allow');
      expect(response).toEqual({ outcome: { outcome: 'cancelled' } });
      expect(system.join(' ')).toMatch(/only offered a permanent permission/i);
    });

    it('picks the one-time option even when it is listed after the permanent one', async () => {
      const { response } = await answer([
        { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
        { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
      ], 'allow');
      expect(response).toEqual({ outcome: { outcome: 'selected', optionId: 'once' } });
    });

    it('never turns Deny into a permanent rule when only reject_always is offered', async () => {
      const { response } = await answer([
        { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'never', name: 'Always reject', kind: 'reject_always' },
      ], 'deny');
      expect(response).toEqual({ outcome: { outcome: 'cancelled' } });
    });

    it('denies with the one-time reject option when it is offered', async () => {
      const { response } = await answer([
        { optionId: 'never', name: 'Always reject', kind: 'reject_always' },
        { optionId: 'no', name: 'Reject once', kind: 'reject_once' },
      ], 'deny');
      expect(response).toEqual({ outcome: { outcome: 'selected', optionId: 'no' } });
    });

    it('says so when the agent offers no way to allow at all', async () => {
      const { response, system } = await answer([
        { optionId: 'no', name: 'Reject once', kind: 'reject_once' },
      ], 'allow');
      expect(response).toEqual({ outcome: { outcome: 'cancelled' } });
      expect(system.join(' ')).toMatch(/did not offer a one-time permission/i);
    });

    it('cancels an unanswered request when the agent is stopped, so it cannot be allowed later', async () => {
      const { harness, getClient } = makeHarness(makeConnection());
      await harness.start('C:\\workspace');
      const ids: string[] = [];
      harness.on('approval_request', (req) => ids.push(req.requestId));
      const pending = getClient().requestPermission({
        sessionId: SESSION_ID,
        options: [{ optionId: 'once', name: 'Allow once', kind: 'allow_once' }],
        toolCall: { toolCallId: 'tool', title: 'npm test', kind: 'execute' },
      });
      await vi.waitFor(() => expect(ids).toHaveLength(1));
      harness.stop();
      await expect(pending).resolves.toEqual({ outcome: { outcome: 'cancelled' } });
      harness.respondToApproval(ids[0], 'allow');
      await expect(pending).resolves.toEqual({ outcome: { outcome: 'cancelled' } });
    });

    it('refuses a request that arrives after the agent was stopped, without asking', async () => {
      const { harness, getClient } = makeHarness(makeConnection());
      await harness.start('C:\\workspace');
      const asked: string[] = [];
      harness.on('approval_request', (req) => {
        asked.push(req.requestId);
        harness.respondToApproval(req.requestId, 'allow');
      });
      harness.stop();
      await expect(getClient().requestPermission({
        sessionId: SESSION_ID,
        options: [{ optionId: 'once', name: 'Allow once', kind: 'allow_once' }],
        toolCall: { toolCallId: 'tool', title: 'npm test', kind: 'execute' },
      })).resolves.toEqual({ outcome: { outcome: 'cancelled' } });
      expect(asked).toEqual([]);
    });

    it('cancels an unanswered request when the connection closes, and a late Allow does nothing', async () => {
      let close!: () => void;
      const closed = new Promise<void>((resolve) => { close = resolve; });
      const { harness, getClient } = makeHarness(makeConnection({ closed }));
      const errors: string[] = [];
      harness.on('error', (error: Error) => errors.push(error.message));
      await harness.start('C:\\workspace');
      const ids: string[] = [];
      harness.on('approval_request', (req) => ids.push(req.requestId));
      const pending = getClient().requestPermission({
        sessionId: SESSION_ID,
        options: [{ optionId: 'once', name: 'Allow once', kind: 'allow_once' }],
        toolCall: { toolCallId: 'tool', title: 'npm test', kind: 'execute' },
      });
      await vi.waitFor(() => expect(ids).toHaveLength(1));
      close();
      await expect(pending).resolves.toEqual({ outcome: { outcome: 'cancelled' } });
      harness.respondToApproval(ids[0], 'allow');
      await expect(pending).resolves.toEqual({ outcome: { outcome: 'cancelled' } });

      // A new request after the disconnect is refused without asking.
      await expect(getClient().requestPermission({
        sessionId: SESSION_ID,
        options: [{ optionId: 'once', name: 'Allow once', kind: 'allow_once' }],
        toolCall: { toolCallId: 'tool', title: 'npm test', kind: 'execute' },
      })).resolves.toEqual({ outcome: { outcome: 'cancelled' } });
      expect(ids).toHaveLength(1);
      // The person hears that the agent is gone.
      await vi.waitFor(() => expect(errors).toEqual(['GitHub Copilot CLI failed: ACP connection closed']), { timeout: 5_000 });
    });

    it('ignores a failure from an old connection after a restart', async () => {
      let failOld!: (error: Error) => void;
      const oldClosed = new Promise<void>((_, reject) => { failOld = reject; });
      oldClosed.catch(() => {});
      const connections = [makeConnection({ closed: oldClosed }), makeConnection()];
      const child = new FakeChild();
      const harness = new AcpCliAdapter({
        executable: 'copilot',
        args: [],
        label: 'GitHub Copilot CLI',
        validateSessionId: (id) => id === SESSION_ID,
        transportFactory: vi.fn(() => ({ process: child as unknown as ChildProcess, connection: connections.shift()! })),
      });
      const errors: string[] = [];
      harness.on('error', (e: unknown) => errors.push(String(e)));
      await harness.start('C:\\workspace');
      await harness.start('C:\\workspace');
      failOld(new Error('old connection broke'));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(errors).toEqual([]);
    });

    it('uses an answer once and asks again for a repeated request', async () => {
      const { harness, getClient } = makeHarness(makeConnection());
      await harness.start('C:\\workspace');
      const ids: string[] = [];
      harness.on('approval_request', (req) => ids.push(req.requestId));
      const request = () => getClient().requestPermission({
        sessionId: SESSION_ID,
        options: [{ optionId: 'once', name: 'Allow once', kind: 'allow_once' }],
        toolCall: { toolCallId: 'tool', title: 'npm test', kind: 'execute', rawInput: { command: 'npm test' } },
      });

      const first = request();
      await vi.waitFor(() => expect(ids).toHaveLength(1));
      const system: string[] = [];
      harness.on('system', (text: string) => system.push(text));
      harness.respondToApproval(ids[0], 'allow');
      harness.respondToApproval(ids[0], 'deny');
      await expect(first).resolves.toEqual({ outcome: { outcome: 'selected', optionId: 'once' } });
      expect(system).toEqual(['Approved tool execution.']);

      const second = request();
      await vi.waitFor(() => expect(ids).toHaveLength(2));
      expect(ids[1]).not.toBe(ids[0]);
      harness.respondToApproval(ids[1], 'deny');
      await expect(second).resolves.toEqual({ outcome: { outcome: 'cancelled' } });
    });
  });

  describe('an answer covers one request, on the connection that made it', () => {
    const NO_MESSAGE_LEFT = /tell the agent what to do instead/i;
    const askFor = (client: AcpAdapterClient, options: acp.PermissionOption[]) => client.requestPermission({
      sessionId: SESSION_ID,
      options,
      toolCall: { toolCallId: 'tool', title: 'npm test', kind: 'execute', rawInput: { command: 'npm test' } },
    });
    const ONCE: acp.PermissionOption[] = [
      { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
      { optionId: 'no', name: 'Reject once', kind: 'reject_once' },
    ];
    async function started() {
      const made = makeHarness(makeConnection());
      await made.harness.start('C:\\workspace');
      const ids: string[] = [];
      const system: string[] = [];
      made.harness.on('approval_request', (req) => ids.push(req.requestId));
      made.harness.on('system', (text: string) => system.push(text));
      return { ...made, ids, system };
    }
    const settled = (promise: Promise<unknown>) => Promise.race([
      promise.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 20)),
    ]);

    it('does nothing for a second Deny, or an Allow after a Deny, on the same request', async () => {
      const { harness, getClient, ids, system } = await started();
      const pending = askFor(getClient(), ONCE);
      await vi.waitFor(() => expect(ids).toHaveLength(1));
      harness.respondToApproval(ids[0], 'deny');
      harness.respondToApproval(ids[0], 'deny');
      harness.respondToApproval(ids[0], 'allow');
      await expect(pending).resolves.toEqual({ outcome: { outcome: 'selected', optionId: 'no' } });
      expect(system).toEqual(["Denied. That request didn't run. You can tell the agent what to do instead."]);
    });

    it('gives a request the agent repeats after a Deny a new id, and waits for a new answer', async () => {
      const { harness, getClient, ids, system } = await started();
      const first = askFor(getClient(), ONCE);
      await vi.waitFor(() => expect(ids).toHaveLength(1));
      harness.respondToApproval(ids[0], 'deny');
      await first;

      const second = askFor(getClient(), ONCE);
      await vi.waitFor(() => expect(ids).toHaveLength(2));
      expect(ids[1]).not.toBe(ids[0]);
      expect(await settled(second)).toBe(false);
      harness.respondToApproval(ids[0], 'allow');
      expect(await settled(second)).toBe(false);
      expect(system).toHaveLength(1);

      harness.respondToApproval(ids[1], 'allow');
      await expect(second).resolves.toEqual({ outcome: { outcome: 'selected', optionId: 'once' } });
    });

    it('ignores an answer for a request of an old connection after a reconnect', async () => {
      const { harness, getClient, ids, system } = await started();
      const oldClient = getClient();
      const oldRequest = askFor(oldClient, ONCE);
      await vi.waitFor(() => expect(ids).toHaveLength(1));

      await harness.start('C:\\workspace');
      await expect(oldRequest).resolves.toEqual({ outcome: { outcome: 'cancelled' } });
      harness.respondToApproval(ids[0], 'allow');
      harness.respondToApproval(ids[0], 'deny');
      expect(system).toEqual([]);

      // The old connection can't ask for anything more; the new one asks with a new id.
      await expect(askFor(oldClient, ONCE)).resolves.toEqual({ outcome: { outcome: 'cancelled' } });
      expect(ids).toHaveLength(1);
      const fresh = askFor(getClient(), ONCE);
      await vi.waitFor(() => expect(ids).toHaveLength(2));
      expect(ids[1]).not.toBe(ids[0]);
      harness.respondToApproval(ids[0], 'allow');
      expect(await settled(fresh)).toBe(false);
    });

    describe('a request still waiting when the turn ends is cancelled', () => {
      const endings: Array<[string, (connection: AcpConnection) => Promise<acp.PromptResponse>]> = [
        ['end_turn', async () => ({ stopReason: 'end_turn' })],
        ['cancelled', async () => ({ stopReason: 'cancelled' })],
        ['refusal', async () => ({ stopReason: 'refusal' })],
        ['an error', async () => { throw new Error('agent crashed'); }],
      ];
      it.each(endings)('after %s', async (_name, finish) => {
        let end!: () => void;
        const turnEnds = new Promise<void>((resolve) => { end = resolve; });
        const connection = makeConnection({
          prompt: vi.fn(async () => { await turnEnds; return finish(connection); }),
        });
        const made = makeHarness(connection);
        await made.harness.start('C:\\workspace');
        const ids: string[] = [];
        const system: string[] = [];
        made.harness.on('approval_request', (req) => ids.push(req.requestId));
        made.harness.on('system', (text: string) => system.push(text));
        made.harness.on('error', () => {});

        const turn = made.harness.send('run the tests');
        const pending = askFor(made.getClient(), ONCE);
        await vi.waitFor(() => expect(ids).toHaveLength(1));
        end();
        await turn;

        await expect(pending).resolves.toEqual({ outcome: { outcome: 'cancelled' } });
        made.harness.respondToApproval(ids[0], 'allow');
        expect(system.join(' ')).not.toMatch(/Approved tool execution/);
        expect(system.join(' ')).not.toMatch(/Denied/);
      });
    });

    describe('a turn from before a restart leaves the new turn alone', () => {
      async function twoTurns() {
        let endA!: () => void;
        const turnA = new Promise<void>((resolve) => { endA = resolve; });
        const connA = makeConnection({ prompt: vi.fn(async () => { await turnA; return { stopReason: 'cancelled' as const }; }) });
        const connB = makeConnection({ prompt: vi.fn(() => new Promise<acp.PromptResponse>(() => {})) });
        const childA = new FakeChild();
        const childB = new FakeChild();
        const clients: AcpAdapterClient[] = [];
        const made = [
          { process: childA as unknown as ChildProcess, connection: connA },
          { process: childB as unknown as ChildProcess, connection: connB },
        ];
        const harness = new AcpCliAdapter({
          executable: 'copilot',
          args: [],
          label: 'GitHub Copilot CLI',
          validateSessionId: (id) => id === SESSION_ID,
          transportFactory: vi.fn((options) => { clients.push(options.client); return made.shift()!; }),
        });
        const ids: string[] = [];
        const idle: number[] = [];
        const errors: string[] = [];
        harness.on('approval_request', (req) => ids.push(req.requestId));
        harness.on('idle', () => idle.push(1));
        harness.on('error', (e: unknown) => errors.push(String(e)));

        await harness.start('C:\\workspace');
        void harness.send('first turn');
        await vi.waitFor(() => expect(connA.prompt).toHaveBeenCalled());
        await harness.start('C:\\workspace');
        void harness.send('second turn');
        await vi.waitFor(() => expect(connB.prompt).toHaveBeenCalled());
        idle.length = 0;
        const pending = askFor(clients[1], ONCE);
        await vi.waitFor(() => expect(ids).toHaveLength(1));
        return { harness, connB, childA, endA, pending, ids, idle, errors };
      }

      it('when the old turn settles: its request stays, no idle, and no third turn gets in', async () => {
        const { harness, connB, endA, pending, ids, idle } = await twoTurns();
        endA();
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(await settled(pending)).toBe(false);
        expect(idle).toEqual([]);
        await harness.send('third turn');
        expect(connB.prompt).toHaveBeenCalledTimes(1);
        harness.respondToApproval(ids[0], 'allow');
        await expect(pending).resolves.toEqual({ outcome: { outcome: 'selected', optionId: 'once' } });
      });

      it.each(['close', 'error'])("when the old process emits %s: no failure, and its request stays", async (event) => {
        const { harness, childA, pending, ids, errors } = await twoTurns();
        childA.emit(event, event === 'close' ? 1 : new Error('old process broke'));
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(errors).toEqual([]);
        expect(await settled(pending)).toBe(false);
        harness.respondToApproval(ids[0], 'allow');
        await expect(pending).resolves.toEqual({ outcome: { outcome: 'selected', optionId: 'once' } });
      });
    });

    describe('whatever an old connection started ends quietly once it was replaced', () => {
      function deferred<T>() {
        let resolve!: (value: T) => void;
        let reject!: (error: Error) => void;
        const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
        promise.catch(() => {});
        return { promise, resolve, reject };
      }
      async function replaced(oldStage: 'starting' | 'prompting') {
        const init = deferred<acp.InitializeResponse>();
        const promptA = deferred<acp.PromptResponse>();
        const connA = makeConnection({
          initialize: vi.fn(() => (oldStage === 'starting' ? init.promise : Promise.resolve({ protocolVersion: 1 } as acp.InitializeResponse))),
          prompt: vi.fn(() => promptA.promise),
        });
        const connB = makeConnection({ prompt: vi.fn(() => new Promise<acp.PromptResponse>(() => {})) });
        const childA = new FakeChild();
        const childB = new FakeChild();
        const clients: AcpAdapterClient[] = [];
        const made = [
          { process: childA as unknown as ChildProcess, connection: connA },
          { process: childB as unknown as ChildProcess, connection: connB },
        ];
        const harness = new AcpCliAdapter({
          executable: 'copilot',
          args: [],
          label: 'GitHub Copilot CLI',
          validateSessionId: (id) => id === SESSION_ID,
          transportFactory: vi.fn((options) => { clients.push(options.client); return made.shift()!; }),
        });
        const ids: string[] = [];
        const errors: string[] = [];
        const sessions: string[] = [];
        harness.on('approval_request', (req) => ids.push(req.requestId));
        harness.on('error', (e: unknown) => errors.push(String(e)));
        harness.on('session', (id: string) => sessions.push(id));

        const startA = harness.start('C:\\workspace');
        let queued: Promise<void> | undefined;
        if (oldStage === 'starting') {
          await vi.waitFor(() => expect(connA.initialize).toHaveBeenCalled());
          queued = harness.send('queued on the old connection');
        } else {
          await startA;
          void harness.send('old turn');
          await vi.waitFor(() => expect(connA.prompt).toHaveBeenCalled());
        }
        await harness.start('C:\\workspace');
        void harness.send('new turn');
        await vi.waitFor(() => expect(connB.prompt).toHaveBeenCalled());
        const pending = askFor(clients[1], ONCE);
        await vi.waitFor(() => expect(ids).toHaveLength(1));
        const still = async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
          expect(await settled(pending)).toBe(false);
          harness.respondToApproval(ids[0], 'allow');
          await expect(pending).resolves.toEqual({ outcome: { outcome: 'selected', optionId: 'once' } });
        };
        return { harness, clients, init, promptA, connA, connB, childB, errors, sessions, queued, startA, still };
      }

      it('a send queued on the old connection never reaches the replacement', async () => {
        const { init, connA, connB, errors, queued, startA, still } = await replaced('starting');
        init.resolve({ protocolVersion: 1 } as acp.InitializeResponse);
        await queued;
        await startA;
        expect(connA.prompt).not.toHaveBeenCalled();
        expect(connB.prompt).toHaveBeenCalledTimes(1);
        expect(connB.prompt).toHaveBeenCalledWith(expect.objectContaining({ prompt: [{ type: 'text', text: 'new turn' }] }));
        expect(errors).toEqual([]);
        await still();
      });

      it('text from the old connection never shows up in the replacement turn', async () => {
        const { harness, clients, errors, still } = await replaced('prompting');
        const said: string[] = [];
        harness.on('data', (text: string) => said.push(text));
        const chunk = (text: string) => ({ sessionId: SESSION_ID, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } as acp.SessionNotification);
        await clients[0].sessionUpdate(chunk('from the old connection'));
        await clients[1].sessionUpdate(chunk('from the new connection'));
        expect(said).toEqual(['from the new connection']);
        expect(errors).toEqual([]);
        await still();
      });

      it('an old connection that fails to start does not tear down the replacement', async () => {
        const { init, childB, errors, sessions, startA, still } = await replaced('starting');
        init.reject(new Error('ACP connection closed'));
        await startA;
        expect(errors).toEqual([]);
        expect(childB.stdin.end).not.toHaveBeenCalled();
        await still();
        // Nor does an old connection that starts fine announce its session over the new one's.
        expect(sessions).toEqual([SESSION_ID]);
      });

      it('an old prompt that fails stays quiet while the replacement runs', async () => {
        const { promptA, errors, still } = await replaced('prompting');
        promptA.reject(new Error('ACP connection closed'));
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(errors).toEqual([]);
        await still();
      });
    });

    describe('missing or odd options', () => {
      const opt = (kind: acp.PermissionOptionKind, optionId = kind): acp.PermissionOption => ({ optionId, name: kind, kind });
      const ALWAYS = new Set(['allow_always', 'reject_always']);
      type Case = [string, acp.PermissionOption[], { allow: string | null; deny: string | null }];
      const cases: Case[] = [
        ['no options at all', [], { allow: null, deny: null }],
        ['only reject_always', [opt('reject_always')], { allow: null, deny: null }],
        ['only allow_always', [opt('allow_always')], { allow: null, deny: null }],
        ['both permanent options', [opt('allow_always'), opt('reject_always')], { allow: null, deny: null }],
        ['only a one-time reject', [opt('reject_once')], { allow: null, deny: 'reject_once' }],
        ['allow_once and reject_once sharing one id', [opt('allow_once', 'x'), opt('reject_once', 'x')], { allow: null, deny: null }],
        ['duplicate one-time ids', [opt('allow_once'), opt('allow_once'), opt('reject_once'), opt('reject_once')],
          { allow: null, deny: null }],
        ['a one-time option sharing its id with a permanent one', [
          opt('allow_always', 'same-a'), opt('allow_once', 'same-a'), opt('reject_always', 'same-r'), opt('reject_once', 'same-r'),
        ], { allow: null, deny: null }],
        ['only a one-time allow', [opt('allow_once')], { allow: 'allow_once', deny: null }],
        ['reversed order', [opt('reject_always'), opt('allow_always'), opt('reject_once'), opt('allow_once')],
          { allow: 'allow_once', deny: 'reject_once' }],
        ['duplicate kinds', [
          opt('allow_always', 'aa1'), opt('allow_once', 'ao1'), opt('allow_once', 'ao2'), opt('allow_always', 'aa2'),
          opt('reject_always', 'ra1'), opt('reject_once', 'ro1'), opt('reject_once', 'ro2'), opt('reject_always', 'ra2'),
        ], { allow: 'ao1', deny: 'ro1' }],
      ];
      const decisions = ['allow', 'deny'] as const;
      const table = cases.flatMap(([name, options, expected]) => decisions.map((decision) => (
        [name, decision, options, expected[decision]] as const
      )));

      it.each(table)('%s, answered %s: never a permanent option', async (_name, decision, options, expectedId) => {
        const { harness, getClient, ids, system } = await started();
        const pending = askFor(getClient(), options);
        await vi.waitFor(() => expect(ids).toHaveLength(1));
        harness.respondToApproval(ids[0], decision);
        const response = await pending;

        if (expectedId === null) {
          expect(response).toEqual({ outcome: { outcome: 'cancelled' } });
        } else {
          expect(response).toEqual({ outcome: { outcome: 'selected', optionId: expectedId } });
        }
        if (response.outcome.outcome === 'selected') {
          const chosen = options.find((o) => o.optionId === (response.outcome as { optionId: string }).optionId);
          expect(chosen && ALWAYS.has(chosen.kind)).toBe(false);
        }
        expect(system).toHaveLength(1);
        if (decision === 'deny' || expectedId === null) expect(system[0]).toMatch(NO_MESSAGE_LEFT);
        if (decision === 'allow' && expectedId === null) expect(system[0]).toMatch(/^Not run: /);
        if (decision === 'deny' && expectedId !== null) expect(system[0]).toMatch(/^Denied\. That request didn't run\./);
        if (decision === 'deny' && expectedId === null) expect(system[0]).toMatch(/^Denied: .*cancelled and didn't run/);
        expect(system[0]).not.toMatch(/Nothing ran/);
      });
    });
  });

  describe('memory use the agent did not report stays unknown', () => {
    async function quotasFor(update: Record<string, unknown>) {
      const { harness, getClient } = makeHarness(makeConnection());
      await harness.start('C:\\workspace');
      const quotas: NormalizedRemainingQuota[] = [];
      harness.on('quota', (q: NormalizedRemainingQuota) => quotas.push(q));
      await getClient().sessionUpdate({
        sessionId: SESSION_ID,
        update: { sessionUpdate: 'usage_update', ...update } as any,
      });
      return quotas;
    }

    it('does not report 0% when the amount used is missing', async () => {
      expect(await quotasFor({ size: 128000 })).toEqual([]);
    });

    it('does not report 0 of 0 tokens when the window size is missing', async () => {
      expect(await quotasFor({ used: 32000 })).toEqual([]);
    });

    it('does not report anything when both are missing', async () => {
      expect(await quotasFor({ used: 'lots', size: null })).toEqual([]);
    });
  });
});

describe('isSafeAcpSessionId', () => {
  it('accepts bounded opaque ids and rejects control characters', () => {
    expect(isSafeAcpSessionId('ses_abc-123')).toBe(true);
    expect(isSafeAcpSessionId('ses_abc\n123')).toBe(false);
    expect(isSafeAcpSessionId('x'.repeat(201))).toBe(false);
  });
});

describe('ACP usage extraction', () => {
  it('extracts complete ACP token telemetry including thoughts and cache', () => {
    const usage = extractAcpUsage({
      totalTokens: 2200,
      inputTokens: 1500,
      outputTokens: 700,
      thoughtTokens: 250,
      cachedReadTokens: 500,
      cachedWriteTokens: 100,
    });

    expect(usage).toEqual({
      inputTokens: 1500,
      outputTokens: 700,
      cachedInputTokens: 600,
      cacheReadInputTokens: 500,
      cacheWriteInputTokens: 100,
      reasoningOutputTokens: 250,
      totalTokens: 2200,
      costConfidence: 'absent',
    });
  });

  it('handles nullable thought and cache fields safely', () => {
    const usage = extractAcpUsage({
      totalTokens: 300,
      inputTokens: 200,
      outputTokens: 100,
      thoughtTokens: null,
      cachedReadTokens: null,
      cachedWriteTokens: null,
    });

    expect(usage).toEqual({
      inputTokens: 200,
      outputTokens: 100,
      totalTokens: 300,
      costConfidence: 'absent',
    });
  });
});

describe('AcpCliAdapter usage and quota events', () => {
  it('emits usage event when prompt response includes usage telemetry', async () => {
    let client: AcpAdapterClient;
    const connection = makeConnection({
      prompt: vi.fn(async (): Promise<acp.PromptResponse> => {
        await client.sessionUpdate({
          sessionId: SESSION_ID,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'Response with usage' },
          },
        });
        return {
          stopReason: 'end_turn',
          usage: {
            totalTokens: 1250,
            inputTokens: 1000,
            outputTokens: 250,
            thoughtTokens: 50,
            cachedReadTokens: 200,
            cachedWriteTokens: 50,
          },
        };
      }),
    });

    const fixture = makeHarness(connection);
    const usages: NormalizedUsage[] = [];
    fixture.harness.on('usage', (u: NormalizedUsage) => usages.push(u));

    const start = fixture.harness.start('C:\\workspace');
    client = fixture.getClient();
    await start;
    await fixture.harness.send('Prompt needing usage');

    expect(usages).toHaveLength(1);
    expect(usages[0]).toEqual({
      inputTokens: 1000,
      outputTokens: 250,
      cachedInputTokens: 250,
      cacheReadInputTokens: 200,
      cacheWriteInputTokens: 50,
      reasoningOutputTokens: 50,
      totalTokens: 1250,
      costConfidence: 'absent',
    });
  });

  it('emits quota event when receiving usage_update notification', async () => {
    let client: AcpAdapterClient;
    const connection = makeConnection({
      prompt: vi.fn(async (): Promise<acp.PromptResponse> => {
        await client.sessionUpdate({
          sessionId: SESSION_ID,
          update: {
            sessionUpdate: 'usage_update',
            used: 32000,
            size: 128000,
          } as any,
        });
        await client.sessionUpdate({
          sessionId: SESSION_ID,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'Turn completed' },
          },
        });
        return { stopReason: 'end_turn' };
      }),
    });

    const fixture = makeHarness(connection);
    const quotas: NormalizedRemainingQuota[] = [];
    fixture.harness.on('quota', (q: NormalizedRemainingQuota) => quotas.push(q));

    const start = fixture.harness.start('C:\\workspace');
    client = fixture.getClient();
    await start;
    await fixture.harness.send('Check quota notification');

    expect(quotas).toHaveLength(1);
    expect(quotas[0]).toEqual({
      contextWindow: {
        usedTokens: 32000,
        maxTokens: 128000,
        utilizationPercent: 25,
      },
    });
  });

  it('handles usage_update with size=0 safely without NaN utilizationPercent', async () => {
    let client: AcpAdapterClient;
    const connection = makeConnection({
      prompt: vi.fn(async (): Promise<acp.PromptResponse> => {
        await client.sessionUpdate({
          sessionId: SESSION_ID,
          update: {
            sessionUpdate: 'usage_update',
            used: 0,
            size: 0,
          } as any,
        });
        await client.sessionUpdate({
          sessionId: SESSION_ID,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'Zero size check' },
          },
        });
        return { stopReason: 'end_turn' };
      }),
    });

    const fixture = makeHarness(connection);
    const quotas: NormalizedRemainingQuota[] = [];
    fixture.harness.on('quota', (q: NormalizedRemainingQuota) => quotas.push(q));

    const start = fixture.harness.start('C:\\workspace');
    client = fixture.getClient();
    await start;
    await fixture.harness.send('Test zero size');

    expect(quotas).toHaveLength(1);
    expect(quotas[0].contextWindow?.utilizationPercent).toBeUndefined();
    expect(quotas[0].contextWindow?.usedTokens).toBe(0);
    expect(quotas[0].contextWindow?.maxTokens).toBe(0);
  });
});

describe('AcpCliAdapter activity events', () => {
  it('emits activity for tool_call and merges partial tool_call_update updates', async () => {
    let client: AcpAdapterClient;
    const connection = makeConnection({
      prompt: vi.fn(async (): Promise<acp.PromptResponse> => {
        await client.sessionUpdate({
          sessionId: SESSION_ID,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'tc-1',
            title: 'Edit file',
            kind: 'edit',
            status: 'in_progress',
            locations: [{ path: 'src/a.ts', line: 10 }],
          },
        });
        await client.sessionUpdate({
          sessionId: SESSION_ID,
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'tc-1',
            status: 'completed',
          },
        });
        return { stopReason: 'end_turn' };
      }),
    });

    const fixture = makeHarness(connection);
    const activities: AcpActivity[] = [];
    const errors: string[] = [];
    fixture.harness.on('activity', (act: AcpActivity) => activities.push(act));
    fixture.harness.on('error', (err: Error) => errors.push(err.message));

    const start = fixture.harness.start('C:\\workspace');
    client = fixture.getClient();
    await start;
    await fixture.harness.send('Edit a file');

    expect(activities).toEqual([
      {
        id: 'tc-1',
        title: 'Edit file',
        kind: 'edit',
        status: 'in_progress',
        paths: ['src/a.ts'],
      },
      {
        id: 'tc-1',
        title: 'Edit file',
        kind: 'edit',
        status: 'completed',
        paths: ['src/a.ts'],
      },
    ]);
    // A turn that produced activity is not treated as an empty response even without text.
    expect(errors).toEqual([]);
  });

  it('defaults missing kind/status/locations and replaces paths when locations are updated', async () => {
    let client: AcpAdapterClient;
    const connection = makeConnection({
      prompt: vi.fn(async (): Promise<acp.PromptResponse> => {
        await client.sessionUpdate({
          sessionId: SESSION_ID,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'tc-2',
            title: 'Run step',
          },
        });
        await client.sessionUpdate({
          sessionId: SESSION_ID,
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'tc-2',
            kind: 'execute',
            status: 'failed',
            locations: [{ path: 'src/b.ts' }, { path: 'src/c.ts' }],
          },
        });
        // locations: null preserves paths; locations: [] replaces paths with empty array.
        await client.sessionUpdate({
          sessionId: SESSION_ID,
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'tc-2',
            locations: null,
          },
        });
        await client.sessionUpdate({
          sessionId: SESSION_ID,
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'tc-2',
            locations: [],
          },
        });
        return { stopReason: 'end_turn' };
      }),
    });

    const fixture = makeHarness(connection);
    const activities: AcpActivity[] = [];
    fixture.harness.on('activity', (act: AcpActivity) => activities.push(act));

    const start = fixture.harness.start('C:\\workspace');
    client = fixture.getClient();
    await start;
    await fixture.harness.send('Run step');

    expect(activities).toEqual([
      { id: 'tc-2', title: 'Run step', kind: 'other', status: 'pending', paths: [] },
      { id: 'tc-2', title: 'Run step', kind: 'execute', status: 'failed', paths: ['src/b.ts', 'src/c.ts'] },
      { id: 'tc-2', title: 'Run step', kind: 'execute', status: 'failed', paths: ['src/b.ts', 'src/c.ts'] },
      { id: 'tc-2', title: 'Run step', kind: 'execute', status: 'failed', paths: [] },
    ]);
  });

  it('keeps a command\'s description, which can come after the call began, and ignores one on other tools', async () => {
    let client: AcpAdapterClient;
    const connection = makeConnection({
      prompt: vi.fn(async (): Promise<acp.PromptResponse> => {
        const send = (update: Record<string, unknown>) => client.sessionUpdate({ sessionId: SESSION_ID, update: update as acp.SessionUpdate });
        await send({ sessionUpdate: 'tool_call', toolCallId: 'cmd', title: 'Terminal', kind: 'execute', status: 'pending', rawInput: {} });
        await send({ sessionUpdate: 'tool_call_update', toolCallId: 'cmd', title: 'npm test', rawInput: { command: 'npm test', description: ' Run all\n tests ' } });
        await send({ sessionUpdate: 'tool_call_update', toolCallId: 'cmd', status: 'completed' });
        await send({ sessionUpdate: 'tool_call', toolCallId: 'other', title: 'Fetch', kind: 'fetch', status: 'completed', rawInput: { description: 'Not a command' } });
        await send({ sessionUpdate: 'tool_call', toolCallId: 'odd', title: 'ls', kind: 'execute', status: 'completed', rawInput: { description: 7 } });
        return { stopReason: 'end_turn' };
      }),
    });
    const fixture = makeHarness(connection);
    const activities: AcpActivity[] = [];
    fixture.harness.on('activity', (act: AcpActivity) => activities.push(act));
    const start = fixture.harness.start('C:\\workspace');
    client = fixture.getClient();
    await start;
    await fixture.harness.send('Test it');

    expect(activities.map(({ id, status, description }) => [id, status, description])).toEqual([
      ['cmd', 'pending', undefined], ['cmd', 'pending', 'Run all tests'], ['cmd', 'completed', 'Run all tests'],
      ['other', 'completed', undefined], ['odd', 'completed', undefined],
    ]);
  });

  it('hands on what a command writes, and never takes more output for a step', async () => {
    let client: AcpAdapterClient;
    const connection = makeConnection({
      prompt: vi.fn(async (): Promise<acp.PromptResponse> => {
        const send = (update: Record<string, unknown>) => client.sessionUpdate({ sessionId: SESSION_ID, update: update as acp.SessionUpdate });
        const wrote = (toolCallId: string, _meta: object, rest = {}) => send({ sessionUpdate: 'tool_call_update', toolCallId, _meta, ...rest });
        await send({ sessionUpdate: 'tool_call', toolCallId: 'cmd', title: 'npm test', kind: 'execute', status: 'in_progress' });
        await wrote('cmd', { terminal_output_delta: { terminal_id: 'cmd', data: 'one\n' } });
        await wrote('cmd', { terminal_output: { terminal_id: 'cmd', data: 'one\ntwo\n' } });
        await wrote('cmd', { terminal_output_delta: { terminal_id: 'cmd', data: 'three\n' }, terminal_exit: { exit_code: 0 } }, { status: 'completed' });
        await wrote('cmd', { terminal_exit: { terminal_id: 'cmd', exit_code: null } });
        await wrote('unknown', { terminal_output_delta: { data: 'whose?' } });
        await wrote('cmd', { terminal_output_delta: { data: 7 } });
        await send({ sessionUpdate: 'tool_call', toolCallId: 'file', title: 'Read a.ts', kind: 'read', status: 'in_progress' });
        await wrote('file', { terminal_output_delta: { data: 'the whole file' } });
        return { stopReason: 'end_turn' };
      }),
    });
    const fixture = makeHarness(connection);
    const seen: unknown[] = [];
    fixture.harness.on('activity', ({ id, status }: AcpActivity) => seen.push([id, status]));
    fixture.harness.on('step_output', ({ id, text, replaces }) => seen.push([id, text, replaces]));
    const start = fixture.harness.start('C:\\workspace');
    client = fixture.getClient();
    await start;
    await fixture.harness.send('Test it');

    expect(seen).toEqual([
      ['cmd', 'in_progress'], ['cmd', 'one\n', false], ['cmd', 'one\ntwo\n', true],
      ['cmd', 'completed'], ['cmd', 'three\n', false], ['file', 'in_progress'],
    ]);
  });

  it('ignores tool_call_update for an unknown id when it has no title, and accepts one with a title', async () => {
    let client: AcpAdapterClient;
    const connection = makeConnection({
      prompt: vi.fn(async (): Promise<acp.PromptResponse> => {
        await client.sessionUpdate({
          sessionId: SESSION_ID,
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'unknown-no-title',
            status: 'completed',
          },
        });
        return { stopReason: 'end_turn' };
      }),
    });

    const fixture = makeHarness(connection);
    const activities: AcpActivity[] = [];
    const errors: string[] = [];
    fixture.harness.on('activity', (act: AcpActivity) => activities.push(act));
    fixture.harness.on('error', (err: Error) => errors.push(err.message));

    const start = fixture.harness.start('C:\\workspace');
    client = fixture.getClient();
    await start;
    await fixture.harness.send('Only unknown update');

    expect(activities).toEqual([]);
    // An ignored update does not count as a recognizable response.
    expect(errors).toEqual([
      'GitHub Copilot CLI ended without a recognizable response. Update the harness and try again.',
    ]);

    // Now send a tool_call_update for an unknown id WITH a title.
    await client.sessionUpdate({
      sessionId: SESSION_ID,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'unknown-with-title',
        title: 'Created from update',
        kind: 'read',
        status: 'completed',
      },
    });
    expect(activities).toEqual([
      {
        id: 'unknown-with-title',
        title: 'Created from update',
        kind: 'read',
        status: 'completed',
        paths: [],
      },
    ]);
  });

  it('ignores non-string paths, unknown kinds, and caps paths at 50 per call', async () => {
    const fixture = makeHarness(makeConnection());
    await fixture.harness.start('C:\\workspace');
    const activities: AcpActivity[] = [];
    fixture.harness.on('activity', (act: AcpActivity) => activities.push(act));

    const locations = [
      { path: 123 },
      { path: null },
      null,
      {},
      ...Array.from({ length: 65 }, (_, i) => ({ path: `src/file-${i}.ts` })),
    ];

    await fixture.getClient().sessionUpdate({
      sessionId: SESSION_ID,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'tc-cap',
        title: 'Many files',
        kind: 'made_up_kind' as any,
        locations: locations as any,
      },
    });

    expect(activities).toHaveLength(1);
    expect(activities[0].kind).toBe('other');
    expect(activities[0].paths).toHaveLength(50);
    expect(activities[0].paths[0]).toBe('src/file-0.ts');
    expect(activities[0].paths[49]).toBe('src/file-49.ts');
  });

  it('clears the activity map when a turn ends and when the connection is replaced', async () => {
    let client!: AcpAdapterClient;
    let turnCount = 0;
    const connectionA = makeConnection({
      prompt: vi.fn(async (): Promise<acp.PromptResponse> => {
        turnCount += 1;
        if (turnCount === 1) {
          await client.sessionUpdate({
            sessionId: SESSION_ID,
            update: {
              sessionUpdate: 'tool_call',
              toolCallId: 'tc-shared',
              title: 'First turn call',
              kind: 'read',
              status: 'in_progress',
            },
          });
        } else {
          await client.sessionUpdate({
            sessionId: SESSION_ID,
            update: {
              sessionUpdate: 'tool_call_update',
              toolCallId: 'tc-shared',
              status: 'completed',
            },
          });
          await client.sessionUpdate({
            sessionId: SESSION_ID,
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: 'Done' },
            },
          });
        }
        return { stopReason: 'end_turn' };
      }),
    });
    const connectionB = makeConnection();
    const clients: AcpAdapterClient[] = [];
    const conns = [connectionA, connectionB];
    const harness = new AcpCliAdapter({
      executable: 'copilot',
      args: [],
      label: 'GitHub Copilot CLI',
      validateSessionId: (id) => id === SESSION_ID,
      transportFactory: vi.fn((options) => {
        clients.push(options.client);
        return { process: new FakeChild() as unknown as ChildProcess, connection: conns.shift()! };
      }),
    });

    const activities: AcpActivity[] = [];
    harness.on('activity', (act: AcpActivity) => activities.push(act));

    const startA = harness.start('C:\\workspace');
    client = clients[0];
    await startA;

    await harness.send('Turn 1');
    expect(activities).toHaveLength(1);

    // Turn 2 sends a titleless update for 'tc-shared': must be ignored because map cleared at end of Turn 1.
    await harness.send('Turn 2');
    expect(activities).toHaveLength(1);

    // Replace connection: old connection updates are dropped, and new connection does not inherit old map.
    await harness.start('C:\\workspace');
    await clients[0].sessionUpdate({
      sessionId: SESSION_ID,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'tc-old-conn',
        title: 'Stale',
      },
    });
    await clients[1].sessionUpdate({
      sessionId: SESSION_ID,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'tc-shared',
        status: 'completed',
      },
    });
    expect(activities).toHaveLength(1);
  });
});

describe('AcpCliAdapter history replay on session/load', () => {
  it('emits history events during session/load and history_end afterwards without emitting data or activity', async () => {
    let client!: AcpAdapterClient;
    const connection = makeConnection({
      loadSession: vi.fn(async () => {
        await client.sessionUpdate({
          sessionId: SESSION_ID,
          update: {
            sessionUpdate: 'user_message_chunk',
            content: { type: 'text', text: 'What is in foo.ts?' },
          },
        });
        await client.sessionUpdate({
          sessionId: SESSION_ID,
          update: {
            sessionUpdate: 'agent_thought_chunk',
            content: { type: 'text', text: 'Let me read it.' },
          },
        });
        await client.sessionUpdate({
          sessionId: SESSION_ID,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'hist-tc-1',
            title: 'Read foo.ts',
            kind: 'read',
            status: 'in_progress',
            locations: [{ path: 'foo.ts' }],
          },
        });
        await client.sessionUpdate({
          sessionId: SESSION_ID,
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'hist-tc-1',
            status: 'completed',
          },
        });
        await client.sessionUpdate({
          sessionId: SESSION_ID,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'It exports bar.' },
          },
        });
        return {};
      }),
    });

    const fixture = makeHarness(connection);
    const history: AcpHistoryEntry[] = [];
    const data: string[] = [];
    const activities: AcpActivity[] = [];
    const events: string[] = [];
    fixture.harness.on('history', (entry: AcpHistoryEntry) => {
      history.push(entry);
      events.push('history');
    });
    fixture.harness.on('history_end', () => events.push('history_end'));
    fixture.harness.on('session', () => events.push('session'));
    fixture.harness.on('data', (text: string) => data.push(text));
    fixture.harness.on('activity', (act: AcpActivity) => activities.push(act));

    const start = fixture.harness.start('C:\\workspace', { id: SESSION_ID, resume: true });
    client = fixture.getClient();
    await start;

    expect(history).toEqual([
      { role: 'user', text: 'What is in foo.ts?' },
      { role: 'thought', text: 'Let me read it.' },
      {
        role: 'activity',
        activity: {
          id: 'hist-tc-1',
          title: 'Read foo.ts',
          kind: 'read',
          status: 'in_progress',
          paths: ['foo.ts'],
        },
      },
      {
        role: 'activity',
        activity: {
          id: 'hist-tc-1',
          title: 'Read foo.ts',
          kind: 'read',
          status: 'completed',
          paths: ['foo.ts'],
        },
      },
      { role: 'agent', text: 'It exports bar.' },
    ]);
    expect(events).toEqual(['history', 'history', 'history', 'history', 'history', 'history_end', 'session']);
    expect(data).toEqual([]);
    expect(activities).toEqual([]);

    // Replayed activity ids are cleared once load finishes, so a titleless update in a live turn is ignored.
    await client.sessionUpdate({
      sessionId: SESSION_ID,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'hist-tc-1',
        status: 'failed',
      },
    });
    expect(activities).toEqual([]);
  });

  it('emits history_end when session/load replays nothing', async () => {
    const fixture = makeHarness(makeConnection());
    const history: AcpHistoryEntry[] = [];
    let ended = 0;
    fixture.harness.on('history', (entry: AcpHistoryEntry) => history.push(entry));
    fixture.harness.on('history_end', () => { ended += 1; });

    await fixture.harness.start('C:\\workspace', { id: SESSION_ID, resume: true });

    expect(history).toEqual([]);
    expect(ended).toBe(1);
  });

  it('emits no history or history_end when creating a new session', async () => {
    const fixture = makeHarness(makeConnection());
    const history: AcpHistoryEntry[] = [];
    let ended = 0;
    fixture.harness.on('history', (entry: AcpHistoryEntry) => history.push(entry));
    fixture.harness.on('history_end', () => { ended += 1; });

    await fixture.harness.start('C:\\workspace');

    expect(history).toEqual([]);
    expect(ended).toBe(0);
  });

  it('drops replayed history and suppresses history_end from a replaced connection', async () => {
    let finishLoadA!: () => void;
    const loadA = new Promise<void>((resolve) => { finishLoadA = resolve; });
    const clients: AcpAdapterClient[] = [];
    const connA = makeConnection({
      loadSession: vi.fn(async () => {
        await clients[0].sessionUpdate({
          sessionId: SESSION_ID,
          update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'old-1' } },
        });
        await loadA;
        await clients[0].sessionUpdate({
          sessionId: SESSION_ID,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'old-2' } },
        });
        return {};
      }),
    });
    const connB = makeConnection();
    const conns = [connA, connB];
    const harness = new AcpCliAdapter({
      executable: 'copilot',
      args: [],
      label: 'GitHub Copilot CLI',
      validateSessionId: (id) => id === SESSION_ID,
      transportFactory: vi.fn((options) => {
        clients.push(options.client);
        return { process: new FakeChild() as unknown as ChildProcess, connection: conns.shift()! };
      }),
    });

    const history: AcpHistoryEntry[] = [];
    let ended = 0;
    harness.on('history', (entry: AcpHistoryEntry) => history.push(entry));
    harness.on('history_end', () => { ended += 1; });

    const startA = harness.start('C:\\workspace', { id: SESSION_ID, resume: true });
    await vi.waitFor(() => expect(connA.loadSession).toHaveBeenCalled());

    await harness.start('C:\\workspace');
    finishLoadA();
    await startA;

    expect(history).toEqual([{ role: 'user', text: 'old-1' }]);
    expect(ended).toBe(0);
  });

  it('does not emit history_end or session when stopped while session/load is pending, or when load fails', async () => {
    let finishLoad!: () => void;
    const loadPending = new Promise<void>((resolve) => { finishLoad = resolve; });
    const loadSession = vi.fn(async () => {
      await loadPending;
      return {};
    });
    const fixture = makeHarness(makeConnection({ loadSession }));
    const events: string[] = [];
    fixture.harness.on('history_end', () => events.push('history_end'));
    fixture.harness.on('session', () => events.push('session'));
    fixture.harness.on('close', () => events.push('close'));

    const start = fixture.harness.start('C:\\workspace', { id: SESSION_ID, resume: true });
    await vi.waitFor(() => expect(loadSession).toHaveBeenCalled());
    const stopping = fixture.harness.stop();
    finishLoad();
    await start;
    fixture.child.emit('exit', 0);
    await stopping;

    expect(events).toEqual(['close']);

    const failing = makeHarness(makeConnection({
      loadSession: vi.fn().mockRejectedValue(new Error('load failed')),
    }));
    let failEnded = 0;
    const errors: string[] = [];
    failing.harness.on('history_end', () => { failEnded += 1; });
    failing.harness.on('error', (err: Error) => errors.push(err.message));

    await failing.harness.start('C:\\workspace', { id: SESSION_ID, resume: true });
    expect(failEnded).toBe(0);
    expect(errors).toEqual(['GitHub Copilot CLI failed: load failed']);
  });
});

describe('AcpCliAdapter stop() lifecycle', () => {
  it.each(['exit', 'close'] as const)('waits for child %s event before settling', async (eventName) => {
    const { harness, child } = makeHarness(makeConnection());
    await harness.start('C:\\workspace');

    let settled = false;
    const stopPromise = harness.stop().then(() => { settled = true; });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);

    child.emit(eventName, 0);
    await stopPromise;
    expect(settled).toBe(true);
  });

  it('settles immediately if the process has already exited or was never started', async () => {
    const unstarted = makeHarness(makeConnection());
    const unstartedStop = unstarted.harness.stop();
    expect(unstartedStop).toBeInstanceOf(Promise);
    await expect(unstartedStop).resolves.toBeUndefined();

    const exitedByCode = makeHarness(makeConnection());
    await exitedByCode.harness.start('C:\\workspace');
    exitedByCode.child.exitCode = 0;
    const codeStop = exitedByCode.harness.stop();
    expect(codeStop).toBeInstanceOf(Promise);
    await expect(codeStop).resolves.toBeUndefined();

    const exitedByEvent = makeHarness(makeConnection());
    await exitedByEvent.harness.start('C:\\workspace');
    exitedByEvent.child.emit('exit', 0);
    const eventStop = exitedByEvent.harness.stop();
    expect(eventStop).toBeInstanceOf(Promise);
    await expect(eventStop).resolves.toBeUndefined();
  });

  it('returns the exact same promise when stop() is called twice', async () => {
    const { harness, child } = makeHarness(makeConnection());
    await harness.start('C:\\workspace');

    const first = harness.stop();
    const second = harness.stop();
    expect(first).toBeInstanceOf(Promise);
    expect(second).toBe(first);

    child.emit('exit', 0);
    await first;
    expect(harness.stop()).toBe(first);
  });

  it('settles after 5 seconds and emits error if the process never exits', async () => {
    vi.useFakeTimers();
    try {
      const { harness } = makeHarness(makeConnection());
      await harness.start('C:\\workspace');
      const errors: string[] = [];
      harness.on('error', (err: Error) => errors.push(err.message));

      let settled = false;
      const stopPromise = harness.stop().then(() => { settled = true; });

      await vi.advanceTimersByTimeAsync(4999);
      expect(settled).toBe(false);
      expect(errors).toEqual([]);

      await vi.advanceTimersByTimeAsync(1);
      await stopPromise;
      expect(settled).toBe(true);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatch(/did not stop/i);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['win32', 'linux'] as const)('keeps shutdown order on %s: cancel pending permissions, cancel turn, close stdin, force-kill after 500ms', async (platform) => {
    vi.useFakeTimers();
    const originalPlatform = process.platform;
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true);
    const spawnSpy = vi.spyOn(childProcess, 'spawn');
    try {
      const events: string[] = [];
      let finishPrompt!: (response: acp.PromptResponse) => void;
      const connection = makeConnection({
        prompt: vi.fn(() => new Promise<acp.PromptResponse>((resolve) => {
          finishPrompt = resolve;
        })),
        cancel: vi.fn(async () => {
          await new Promise<void>((r) => setTimeout(r, 10));
          events.push('cancel_turn');
        }),
        close: vi.fn(async () => {
          events.push('close_connection');
        }),
      });
      const { harness, child, getClient } = makeHarness(connection);
      child.pid = 999999;
      child.stdin.end = vi.fn(() => { events.push('stdin_end'); });
      harness.on('approval_request', () => {});

      await harness.start('C:\\workspace');
      const sending = harness.send('Long turn');
      await vi.waitFor(() => expect(connection.prompt).toHaveBeenCalled());

      const pendingApproval = getClient().requestPermission({
        sessionId: SESSION_ID,
        options: [{ optionId: 'once', name: 'Allow once', kind: 'allow_once' }],
        toolCall: { toolCallId: 'tc-perm', title: 'Run cmd', kind: 'execute' },
      });
      void pendingApproval.then(() => events.push('cancel_pending'));

      spawnSpy.mockClear().mockReturnValue(child as unknown as ChildProcess);
      Object.defineProperty(process, 'platform', { value: platform });
      const terminateSpy = platform === 'win32' ? spawnSpy : killSpy;
      const stopPromise = harness.stop();
      expect(stopPromise).toBeInstanceOf(Promise);
      // Pending permissions cancel immediately; stdin closes only after cancel_turn finishes.
      await vi.advanceTimersByTimeAsync(0);
      expect(events).toEqual(['cancel_pending']);
      expect(terminateSpy).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(10);
      expect(events).toEqual(['cancel_pending', 'cancel_turn', 'stdin_end', 'close_connection']);
      expect(terminateSpy).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(499);
      expect(terminateSpy).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      expect(terminateSpy).toHaveBeenCalledTimes(1);
      if (platform === 'win32') {
        expect(spawnSpy).toHaveBeenCalledWith(
          'taskkill',
          ['/pid', String(child.pid), '/T', '/F'],
          { stdio: 'ignore', windowsHide: true },
        );
        expect(killSpy).not.toHaveBeenCalled();
      } else {
        expect(killSpy).toHaveBeenCalledWith(-child.pid, 'SIGTERM');
        expect(spawnSpy).not.toHaveBeenCalled();
      }

      child.emit('exit', 0);
      await stopPromise;
      finishPrompt({ stopReason: 'cancelled' });
      await sending;
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform });
      spawnSpy.mockRestore();
      killSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('awaits real ACP subprocess exit on stop()', async () => {
    const fixturePath = fileURLToPath(new URL('./fixtures/fake-acp-agent.mjs', import.meta.url));
    const harness = new AcpCliAdapter({
      executable: process.execPath,
      args: [fixturePath],
      label: 'Fake ACP',
      validateSessionId: (id) => id === SESSION_ID,
    });

    await harness.start(process.cwd());
    await harness.send('hello');
    const child = (harness as unknown as { transport: { process: ChildProcess } }).transport.process;
    const stopPromise = harness.stop();
    expect(stopPromise).toBeInstanceOf(Promise);
    await stopPromise;
    expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
  });

  it('waits when child.exitCode is undefined, settles immediately on signalCode, and survives synchronous cancel/close/stdin throws', async () => {
    const undefExit = makeHarness(makeConnection());
    delete (undefExit.child as { exitCode?: number | null }).exitCode;
    await undefExit.harness.start('C:\\workspace');
    let undefSettled = false;
    const undefStop = undefExit.harness.stop().then(() => { undefSettled = true; });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(undefSettled).toBe(false);
    undefExit.child.emit('exit', 0);
    await undefStop;
    expect(undefSettled).toBe(true);

    const signaled = makeHarness(makeConnection());
    await signaled.harness.start('C:\\workspace');
    (signaled.child as { signalCode?: string | null }).signalCode = 'SIGTERM';
    await expect(signaled.harness.stop()).resolves.toBeUndefined();

    const throwingConn = makeConnection({
      prompt: vi.fn(() => new Promise<acp.PromptResponse>(() => {})),
      cancel: vi.fn(() => { throw new Error('sync cancel throw'); }),
      close: vi.fn(() => { throw new Error('sync close throw'); }),
    });
    const throwing = makeHarness(throwingConn);
    throwing.child.stdin.end = vi.fn(() => { throw new Error('sync stdin throw'); });
    await throwing.harness.start('C:\\workspace');
    void throwing.harness.send('turn');
    await vi.waitFor(() => expect(throwingConn.prompt).toHaveBeenCalled());

    const throwingStop = throwing.harness.stop();
    await new Promise((resolve) => setTimeout(resolve, 10));
    throwing.child.emit('exit', 0);
    await expect(throwingStop).resolves.toBeUndefined();
  });

  it('waits for both A and B to exit when restarted while A is still shutting down and stop() is called while B initializes', async () => {
    let resolveInitB!: (res: acp.InitializeResponse) => void;
    const initB = new Promise<acp.InitializeResponse>((resolve) => { resolveInitB = resolve; });
    const connA = makeConnection();
    const connB = makeConnection({
      initialize: vi.fn(() => initB),
    });
    const childA = new FakeChild();
    const childB = new FakeChild();
    const transports = [
      { process: childA as unknown as ChildProcess, connection: connA },
      { process: childB as unknown as ChildProcess, connection: connB },
    ];
    const harness = new AcpCliAdapter({
      executable: 'copilot',
      args: [],
      label: 'GitHub Copilot CLI',
      validateSessionId: (id) => id === SESSION_ID,
      transportFactory: vi.fn(() => transports.shift()!),
    });

    await harness.start('C:\\workspace');
    const stopA = harness.stop();

    // Restart while A is still shutting down (has not exited yet), then stop while B initializes.
    const startB = harness.start('C:\\workspace');
    await vi.waitFor(() => expect(connB.initialize).toHaveBeenCalled());

    let stopBSettled = false;
    const stopB = harness.stop().then(() => { stopBSettled = true; });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(stopBSettled).toBe(false);

    // B exits first: stop() must still wait for A.
    childB.emit('exit', 0);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(stopBSettled).toBe(false);

    // Once A also exits, stop() settles.
    childA.emit('exit', 0);
    await stopB;
    expect(stopBSettled).toBe(true);

    resolveInitB({ protocolVersion: 1 } as acp.InitializeResponse);
    await startB;
    await stopA;
  });

  it('waits for child exit on stop() after session/load is rejected', async () => {
    const connection = makeConnection({
      loadSession: vi.fn().mockRejectedValue(new Error('load failed')),
    });
    const { harness, child } = makeHarness(connection);
    const errors: string[] = [];
    harness.on('error', (err: Error) => errors.push(err.message));

    await harness.start('C:\\workspace', { id: SESSION_ID, resume: true });
    expect(errors).toEqual(['GitHub Copilot CLI failed: load failed']);

    let settled = false;
    const stopPromise = harness.stop().then(() => { settled = true; });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);

    child.emit('exit', 0);
    await stopPromise;
    expect(settled).toBe(true);
  });

  it('does not emit an error when an old shutdown timeout fires after a newer connection has started', async () => {
    vi.useFakeTimers();
    try {
      const childA = new FakeChild();
      const childB = new FakeChild();
      const transports = [
        { process: childA as unknown as ChildProcess, connection: makeConnection() },
        { process: childB as unknown as ChildProcess, connection: makeConnection() },
      ];
      const harness = new AcpCliAdapter({
        executable: 'copilot',
        args: [],
        label: 'GitHub Copilot CLI',
        validateSessionId: (id) => id === SESSION_ID,
        transportFactory: vi.fn(() => transports.shift()!),
      });
      const errors: string[] = [];
      const sessions: string[] = [];
      harness.on('error', (err: Error) => errors.push(err.message));
      harness.on('session', (id: string) => sessions.push(id));

      await harness.start('C:\\workspace');
      const stopA = harness.stop();

      await vi.advanceTimersByTimeAsync(1_000);
      await harness.start('C:\\workspace');
      expect(sessions).toEqual([SESSION_ID, SESSION_ID]);

      // Advance past A's 5-second stop timeout while B is running and A still hasn't exited.
      await vi.advanceTimersByTimeAsync(4_000);
      await stopA;
      expect(errors).toEqual([]);

      childA.emit('exit', 0);
      childB.emit('exit', 0);
      await harness.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('emits one timeout error when an older replaced process fails to exit within 5 seconds of stop()', async () => {
    vi.useFakeTimers();
    try {
      const childA = new FakeChild();
      const childB = new FakeChild();
      const transports = [
        { process: childA as unknown as ChildProcess, connection: makeConnection() },
        { process: childB as unknown as ChildProcess, connection: makeConnection() },
      ];
      const harness = new AcpCliAdapter({
        executable: 'copilot',
        args: [],
        label: 'GitHub Copilot CLI',
        validateSessionId: (id) => id === SESSION_ID,
        transportFactory: vi.fn(() => transports.shift()!),
      });
      const errors: string[] = [];
      harness.on('error', (err: Error) => errors.push(err.message));

      await harness.start('C:\\workspace');
      await harness.start('C:\\workspace');

      let settled = false;
      const stopPromise = harness.stop().then(() => { settled = true; });
      childB.emit('exit', 0);

      await vi.advanceTimersByTimeAsync(4_999);
      expect(settled).toBe(false);
      expect(errors).toEqual([]);

      await vi.advanceTimersByTimeAsync(1);
      await stopPromise;
      expect(settled).toBe(true);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatch(/did not stop/i);
    } finally {
      vi.useRealTimers();
    }
  });

  describe('a turn the agent begins by itself', () => {
    const open = async (harness: 'claude' | 'codex' = 'claude', connection = makeConnection()) => {
      const fixture = makeHarness(connection, { harness });
      const seen: string[] = [];
      fixture.harness.on('own_turn_started', () => seen.push('started'));
      fixture.harness.on('message', (text: string) => seen.push(text));
      fixture.harness.on('own_turn_ended', () => seen.push('ended'));
      const start = fixture.harness.start('C:\\workspace');
      const client = fixture.getClient();
      await start;
      const send = (update: Record<string, unknown>) => client.sessionUpdate({ sessionId: SESSION_ID, update: update as acp.SessionUpdate });
      const says = (text: string, messageId: string | undefined = 'msg_1') => send({ sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text } });
      const cost = () => send({ sessionUpdate: 'usage_update', used: 1, size: 10, cost: { amount: 1, currency: 'USD' } });
      return { seen, send, says, cost, adapter: fixture.harness, child: fixture.child };
    };

    it('lasts from its first words to its cost, and a notice begins none', async () => {
      const { seen, send, says, cost } = await open();
      await send({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'notice' } });
      await cost();
      expect(seen).toEqual(['notice']);
      await says('It ');
      await says('ended.');
      await cost();
      expect(seen).toEqual(['notice', 'started', 'It ', 'ended.', 'ended']);
    });

    it('is only known of Claude, and a message is no turn of its own', async () => {
      const codex = await open('codex');
      await codex.says('late');
      expect(codex.seen).toEqual(['late']);
    });

    it('is over when the agent closes the connection and its process goes on', async () => {
      const closed = Promise.withResolvers<void>();
      const { send, adapter } = await open('claude', makeConnection({ closed: closed.promise }));
      adapter.on('error', () => undefined);
      const broken = vi.fn();
      adapter.on('connection_error', broken);
      vi.useFakeTimers();
      try {
        await send({ sessionUpdate: 'tool_call', toolCallId: 'a', title: 'npm test', kind: 'execute', status: 'in_progress' });
        closed.resolve();
        await vi.advanceTimersByTimeAsync(300_000);
        expect(broken).toHaveBeenCalledOnce();
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });

    it('leaves no timer behind when the connection breaks in the middle of a step', async () => {
      vi.useFakeTimers();
      try {
        const { send, adapter, child } = await open();
        adapter.on('error', () => undefined);
        const before = vi.getTimerCount();
        await send({ sessionUpdate: 'tool_call', toolCallId: 'a', title: 'npm test', kind: 'execute', status: 'in_progress' });
        expect(vi.getTimerCount()).toBe(before + 1);
        child.emit('error', new Error('broken'));
        await vi.advanceTimersByTimeAsync(300_000);
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });

    it('is over after a long silence, but not while a step runs', async () => {
      const { seen, send, says } = await open();
      vi.useFakeTimers();
      try {
        const step = { toolCallId: 'a', title: 'npm test', kind: 'execute' };
        await send({ sessionUpdate: 'tool_call', ...step, status: 'in_progress' });
        await vi.advanceTimersByTimeAsync(200_000);
        expect(seen).toEqual(['started']);
        await send({ sessionUpdate: 'tool_call_update', ...step, status: 'completed' });
        await says('Done.');
        await vi.advanceTimersByTimeAsync(61_000);
        expect(seen).toEqual(['started', 'Done.', 'ended']);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('a command the agent leaves running', () => {
    type Send = (update: Record<string, unknown>) => Promise<void>;
    const claudeLeaves = async (send: Send, id: string) => {
      await send({ sessionUpdate: 'tool_call', toolCallId: id, title: 'npm run dev', kind: 'execute', status: 'pending', _meta: { terminal_info: { terminal_id: id } } });
      await send({ sessionUpdate: 'tool_call_update', toolCallId: id, _meta: { claudeCode: { toolResponse: { backgroundTaskId: 'b1' } } } });
      await send({ sessionUpdate: 'tool_call_update', toolCallId: id, _meta: { terminal_output_delta: { terminal_id: id, data: 'Command running in background with ID: b1. Output is being written to: /tmp/b1.output.' } } });
      await send({ sessionUpdate: 'tool_call_update', toolCallId: id, status: 'completed' });
    };
    const exit = (id: string, exit_code: number | null) => ({ terminal_exit: { terminal_id: id, exit_code, signal: null } });
    const run = async (turn: (send: Send) => Promise<void>, stopReason: acp.StopReason = 'end_turn') => {
      let client: AcpAdapterClient;
      const send: Send = async (update) => { await client.sessionUpdate({ sessionId: SESSION_ID, update: update as acp.SessionUpdate }); };
      const fixture = makeHarness(makeConnection({ prompt: vi.fn(async (): Promise<acp.PromptResponse> => { await turn(send); return { stopReason }; }) }));
      const seen: unknown[] = [];
      fixture.harness.on('activity', ({ id, status, background }: AcpActivity) => seen.push([id, status, background]));
      fixture.harness.on('step_output', ({ id, text }) => seen.push([id, text]));
      fixture.harness.on('background_ended', ({ id, status }) => seen.push(['ended', id, status]));
      const start = fixture.harness.start('C:\\workspace');
      client = fixture.getClient();
      await start;
      await fixture.harness.send('Go');
      return { seen, send, adapter: fixture.harness };
    };
    const output = (id: string, data: string) => ({ sessionUpdate: 'tool_call_update', toolCallId: id, _meta: { terminal_output: { terminal_id: id, data } } });
    const ends = (id: string, code: number | null, rest = {}) => ({ sessionUpdate: 'tool_call_update', toolCallId: id, _meta: exit(id, code), ...rest });

    it('is still running when Claude calls it completed, and ends after the turn as its output says', async () => {
      const { seen, send } = await run((send) => claudeLeaves(send, 'cmd'));
      expect(seen).toEqual([['cmd', 'pending', undefined], ['cmd', 'in_progress', true]]);
      seen.length = 0;
      await send(output('cmd', 'tick\n\n[exited with code 3]\n'));
      await send(ends('cmd', null));
      await send(ends('cmd', null));
      expect(seen).toEqual([['cmd', 'tick\n\n[exited with code 3]\n'], ['ended', 'cmd', 'failed']]);
    });

    it.each([['[exited with code 0]', 'completed'], ['[killed]', 'stopped']])('ends with %s as %s', async (last, status) => {
      const { seen, send } = await run((send) => claudeLeaves(send, 'cmd'));
      await send(output('cmd', `tick\n\n${last}\n`));
      await send(ends('cmd', null));
      expect(seen.at(-1)).toEqual(['ended', 'cmd', status]);
    });

    it('is what Codex has open at the end of its turn, and still writes in later turns', async () => {
      const { seen, send, adapter } = await run((send) => send({
        sessionUpdate: 'tool_call', toolCallId: 'cmd', title: 'npm run dev', kind: 'execute', status: 'in_progress', _meta: { terminal_info: { terminal_id: 'cmd' } },
      }));
      expect(seen).toEqual([['cmd', 'in_progress', undefined], ['cmd', 'in_progress', true]]);
      seen.length = 0;
      await adapter.send('Go on');
      seen.length = 0;
      await send({ sessionUpdate: 'tool_call_update', toolCallId: 'cmd', _meta: { terminal_output_delta: { terminal_id: 'cmd', data: 'ready\n' } } });
      await send(ends('cmd', 0, { status: 'completed' }));
      expect(seen).toEqual([['cmd', 'ready\n'], ['ended', 'cmd', 'completed']]);
    });

    it('is not one of a turn that was stopped, one that ended, or a step without a terminal', async () => {
      const open = { sessionUpdate: 'tool_call', toolCallId: 'cmd', title: 'npm test', kind: 'execute', status: 'in_progress', _meta: { terminal_info: { terminal_id: 'cmd' } } };
      expect((await run((send) => send(open), 'cancelled')).seen).toEqual([['cmd', 'in_progress', undefined]]);
      expect((await run((send) => send({ ...open, _meta: {} }))).seen).toEqual([['cmd', 'in_progress', undefined]]);
      expect((await run(async (send) => { await send(open); await send(ends('cmd', 0, { status: 'completed' })); })).seen)
        .toEqual([['cmd', 'in_progress', undefined], ['cmd', 'completed', undefined]]);
    });
  });

  it('advertises form elicitation on initialize only when formElicitation is enabled', async () => {
    const defaultConn = makeConnection();
    const defaultFixture = makeHarness(defaultConn);
    defaultFixture.child.endsWithItsInput();
    await defaultFixture.harness.start('C:\\workspace');
    expect(defaultConn.initialize).toHaveBeenCalledWith(expect.objectContaining({
      clientCapabilities: { _meta: { terminal_output_delta: true } },
    }));
    await defaultFixture.harness.stop();

    const formConn = makeConnection();
    let client: AcpAdapterClient | undefined;
    const formHarness = new AcpCliAdapter({
      executable: 'fake',
      args: [],
      label: 'Fake',
      formElicitation: true,
      validateSessionId: (id) => id === SESSION_ID,
      transportFactory: (options) => {
        client = options.client;
        return { process: new FakeChild().endsWithItsInput() as unknown as ChildProcess, connection: formConn };
      },
    });
    await formHarness.start('C:\\workspace');
    expect(formConn.initialize).toHaveBeenCalledWith(expect.objectContaining({
      clientCapabilities: { elicitation: { form: {} }, _meta: { terminal_output_delta: true } },
    }));
    // URL mode is never advertised and always declined, even when listening.
    formHarness.on('question_request', () => {});
    await expect(client!.createElicitation!({
      mode: 'url',
      sessionId: SESSION_ID,
      elicitationId: 'e1',
      url: 'https://example.com/auth',
      message: 'Sign in',
    })).resolves.toEqual({ action: 'decline' });
    await formHarness.stop();
  });

  it('offers only web pages to open, with the host shown as the browser reads it', () => {
    expect(signInPage('https://auth.example.com/authorize?state=x')).toEqual({
      url: 'https://auth.example.com/authorize?state=x', host: 'auth.example.com',
    });
    expect(signInPage('http://auth.example.com:8443/a')).toEqual({ url: 'http://auth.example.com:8443/a', host: 'auth.example.com:8443' });
    // A look-alike name shows in its punycode form, so it can't pass for the real site.
    expect(signInPage('https://аpple.com/')?.host).toBe('xn--pple-43d.com');
    // Only this computer is refused, not every address that looks a little like it.
    expect(signInPage('https://[::ffff:808:808]/')?.host).toBe('[::ffff:808:808]');
    expect(signInPage('https://localhost.example.com/')?.host).toBe('localhost.example.com');
    expect(signInPage('https://127.example.com/')?.host).toBe('127.example.com');
    expect(signInPage('https://127.0.0.1.example.com/')?.host).toBe('127.0.0.1.example.com');
  });

  it('checks a host of many dots quickly', () => {
    const started = performance.now();
    expect(signInPage(`https://a${'.'.repeat(40_000)}a/`)).not.toBeNull();
    expect(signInPage(`https://localhost${'.'.repeat(40_000)}/`)).toBeNull();
    expect(performance.now() - started).toBeLessThan(100);
    for (const url of [
      'javascript:alert(1)', 'file:///etc/hosts', 'data:text/html,hi', 'ftp://example.com/', 'vscode://open', 'not a url', '',
      // A page on this computer could be ContextSpace's own API; a password in the address can hide where it goes.
      'http://localhost:3100/api/x', 'http://app.localhost/', 'http://127.0.0.1:8123/', 'http://[::1]:80/', 'http://0.0.0.0/',
      'http://localhost.:3100/', 'http://LOCALHOST../', 'http://app.localhost./', 'http://127.1/', 'http://0x7f.1/', 'http://2130706433/',
      'http://[::ffff:127.0.0.1]:3100/', 'http://[::ffff:7f12:3456]/', 'http://[::ffff:0.0.0.0]/', 'http://[::]/', 'http://[0:0:0:0:0:0:0:1]/',
      'https://accounts.example.com@evil.example/', 'https://user:pass@auth.example.com/',
    ]) {
      expect(signInPage(url)).toBeNull();
    }
  });

  it('asks to open a sign-in page outside a turn, says when it is over, and ends it with the connection', async () => {
    const connection = makeConnection();
    let client: AcpAdapterClient | undefined;
    const harness = new AcpCliAdapter({
      executable: 'fake',
      args: [],
      label: 'Fake',
      formElicitation: true,
      urlElicitation: true,
      validateSessionId: (id) => id === SESSION_ID,
      transportFactory: (options) => {
        client = options.client;
        return { process: new FakeChild().endsWithItsInput() as unknown as ChildProcess, connection };
      },
    });
    await harness.start('C:\\workspace');
    expect(connection.initialize).toHaveBeenCalledWith(expect.objectContaining({
      clientCapabilities: { elicitation: { form: {}, url: {} }, _meta: { terminal_output_delta: true } },
    }));
    const page = (url: string, elicitationId = 'e1'): acp.CreateElicitationRequest => ({
      mode: 'url', sessionId: SESSION_ID, elicitationId, url, message: 'Authenticate with MCP server tracker',
    });
    // Nobody to show it to: declined.
    await expect(client!.createElicitation!(page('https://auth.example.com/a'))).resolves.toEqual({ action: 'decline' });

    const requests: { requestId: string; message: string; url: string; host: string }[] = [];
    const completed: string[] = [];
    const withdrawn: string[] = [];
    const notices: string[] = [];
    harness.on('sign_in_request', (request) => requests.push(request));
    harness.on('sign_in_complete', (requestId: string) => completed.push(requestId));
    harness.on('sign_in_withdrawn', (requestId: string) => withdrawn.push(requestId));
    harness.on('system', (text: string) => notices.push(text));

    await expect(client!.createElicitation!(page('file:///etc/hosts'))).resolves.toEqual({ action: 'decline' });
    expect(requests).toEqual([]);
    expect(notices).toEqual(["Fake asked you to open an address that isn't a web page elsewhere, so it was refused."]);

    const opened = client!.createElicitation!(page('https://auth.example.com/a'));
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0]).toMatchObject({ message: 'Authenticate with MCP server tracker', url: 'https://auth.example.com/a', host: 'auth.example.com' });
    expect(harness.respondToSignIn(requests[0].requestId, 'accept')).toBe(true);
    expect(harness.respondToSignIn(requests[0].requestId, 'accept')).toBe(false);
    await expect(opened).resolves.toEqual({ action: 'accept' });
    await client!.completeElicitation!({ elicitationId: 'other' });
    expect(completed).toEqual([]);
    await client!.completeElicitation!({ elicitationId: 'e1' });
    await client!.completeElicitation!({ elicitationId: 'e1' });
    expect(completed).toEqual([requests[0].requestId]);

    const cancelled = client!.createElicitation!(page('https://auth.example.com/b', 'e2'));
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    harness.respondToSignIn(requests[1].requestId, 'decline');
    await expect(cancelled).resolves.toEqual({ action: 'decline' });
    await client!.completeElicitation!({ elicitationId: 'e2' });
    expect(completed).toHaveLength(1);

    // Over before the person opened it: released as cancelled, and no longer answerable.
    const early = client!.createElicitation!(page('https://auth.example.com/d', 'e4'));
    await vi.waitFor(() => expect(requests).toHaveLength(3));
    await client!.completeElicitation!({ elicitationId: 'e4' });
    await expect(early).resolves.toEqual({ action: 'cancel' });
    expect(completed).toEqual([requests[0].requestId, requests[2].requestId]);
    expect(harness.respondToSignIn(requests[2].requestId, 'accept')).toBe(false);

    const waiting = client!.createElicitation!(page('https://auth.example.com/c', 'e3'));
    await vi.waitFor(() => expect(requests).toHaveLength(4));
    await harness.stop();
    await expect(waiting).resolves.toEqual({ action: 'cancel' });
    expect(withdrawn).toEqual([]);
  });

  it('declines form elicitations without a listener, answers once with a listener, and cancels pending questions on stop', async () => {
    const connection = makeConnection();
    let client: AcpAdapterClient | undefined;
    const harness = new AcpCliAdapter({
      executable: 'fake',
      args: [],
      label: 'Fake',
      formElicitation: true,
      validateSessionId: (id) => id === SESSION_ID,
      transportFactory: (options) => {
        client = options.client;
        return { process: new FakeChild().endsWithItsInput() as unknown as ChildProcess, connection };
      },
    });
    await harness.start('C:\\workspace');

    const formReq: acp.CreateElicitationRequest = {
      mode: 'form',
      sessionId: SESSION_ID,
      message: 'Pick one',
      requestedSchema: { type: 'object', properties: { pick: { type: 'string', enum: ['a', 'b'] } } },
    };

    // No listener -> decline immediately.
    await expect(client!.createElicitation!(formReq)).resolves.toEqual({ action: 'decline' });

    // With listener -> answers once, second response returns false.
    const received: string[] = [];
    harness.on('question_request', ({ requestId }) => { received.push(requestId); });
    const firstPromise = client!.createElicitation!(formReq);
    expect(received).toHaveLength(1);
    expect(harness.respondToQuestion(received[0], { action: 'accept', content: { pick: 'a' } })).toBe(true);
    expect(harness.respondToQuestion(received[0], { action: 'decline' })).toBe(false);
    await expect(firstPromise).resolves.toEqual({ action: 'accept', content: { pick: 'a' } });

    // Pending question is cancelled on stop().
    const secondPromise = client!.createElicitation!(formReq);
    expect(received).toHaveLength(2);
    await harness.stop();
    await expect(secondPromise).resolves.toEqual({ action: 'cancel' });
    expect(harness.respondToQuestion(received[1], { action: 'accept', content: { pick: 'b' } })).toBe(false);
  });

  it('sends no prompt for a turn stopped while its pictures were read, and still takes the next one', async () => {
    const prompt = vi.fn().mockResolvedValue({ stopReason: 'end_turn' });
    const harness = new AcpCliAdapter({
      executable: 'fake',
      args: [],
      label: 'Fake',
      validateSessionId: (id) => id === SESSION_ID,
      transportFactory: () => ({
        process: new FakeChild() as unknown as ChildProcess,
        connection: makeConnection({
          prompt,
          initialize: vi.fn().mockResolvedValue({ protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true } } }),
        }),
      }),
    });
    harness.on('error', () => {});
    await harness.start('C:\\workspace');
    const picture = { data: 'AAAA', mimeType: 'image/png' };
    await harness.send('Look', [], async () => {
      await harness.cancelTurn();
      return [picture];
    });
    expect(prompt).not.toHaveBeenCalled();
    await harness.send('Look again', [], async () => [picture]);
    expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ prompt: [{ type: 'text', text: 'Look again' }, { type: 'image', ...picture }] }));
  });

  it('cancels pending questions on cancelTurn, transport close, and start replace', async () => {
    const clients: AcpAdapterClient[] = [];
    const closeResolvers: Array<() => void> = [];
    let releasePrompt: (() => void) | undefined;
    const makeConn = () => {
      let resolveClose!: () => void;
      const closed = new Promise<void>((resolve) => { resolveClose = resolve; });
      closeResolvers.push(resolveClose);
      return makeConnection({
        closed,
        prompt: vi.fn().mockImplementation(() => new Promise((resolve) => {
          releasePrompt = () => resolve({ stopReason: 'cancelled' });
        })),
      });
    };
    const harness = new AcpCliAdapter({
      executable: 'fake',
      args: [],
      label: 'Fake',
      formElicitation: true,
      validateSessionId: (id) => id === SESSION_ID,
      transportFactory: (options) => {
        clients.push(options.client);
        return { process: new FakeChild().endsWithItsInput() as unknown as ChildProcess, connection: makeConn() };
      },
    });
    const received: string[] = [];
    harness.on('question_request', ({ requestId }) => { received.push(requestId); });

    const formReq: acp.CreateElicitationRequest = {
      mode: 'form',
      sessionId: SESSION_ID,
      message: 'Pick one',
      requestedSchema: { type: 'object', properties: { pick: { type: 'string', enum: ['a', 'b'] } } },
    };

    // 1. cancelTurn cancels pending question during an active turn.
    await harness.start('C:\\workspace');
    const turn = harness.send('ask');
    const q1 = clients[0].createElicitation!(formReq);
    await harness.cancelTurn();
    await expect(q1).resolves.toEqual({ action: 'cancel' });
    expect(harness.respondToQuestion(received[0], { action: 'accept', content: { pick: 'a' } })).toBe(false);
    releasePrompt?.();
    await turn;

    // 2. start() replace cancels pending question from previous transport, and old transport cannot ask again.
    const q2 = clients[0].createElicitation!(formReq);
    await harness.start('C:\\workspace');
    await expect(q2).resolves.toEqual({ action: 'cancel' });
    await expect(clients[0].createElicitation!(formReq)).resolves.toEqual({ action: 'cancel' });

    // 3. transport connection close cancels pending question.
    const q3 = clients[1].createElicitation!(formReq);
    closeResolvers[1]();
    await expect(q3).resolves.toEqual({ action: 'cancel' });

    await harness.stop();
  });

  it('withdraws a pending question immediately when its request abort signal fires', async () => {
    const connection = makeConnection();
    let client: {
      createElicitation?: (
        params: acp.CreateElicitationRequest,
        signal?: AbortSignal,
      ) => acp.MaybePromise<acp.CreateElicitationResponse>;
    } | undefined;
    const harness = new AcpCliAdapter({
      executable: 'fake',
      args: [],
      label: 'Fake',
      formElicitation: true,
      validateSessionId: (id) => id === SESSION_ID,
      transportFactory: (options) => {
        client = options.client;
        return { process: new FakeChild().endsWithItsInput() as unknown as ChildProcess, connection };
      },
    });
    await harness.start('C:\\workspace');

    const received: string[] = [];
    const withdrawn: string[] = [];
    harness.on('question_request', ({ requestId }) => { received.push(requestId); });
    harness.on('question_withdrawn', (requestId: string) => { withdrawn.push(requestId); });

    const formReq: acp.CreateElicitationRequest = {
      mode: 'form',
      sessionId: SESSION_ID,
      message: 'Confirm?',
      requestedSchema: { type: 'object', properties: { pick: { type: 'string', enum: ['a', 'b'] } } },
    };

    const preAborted = new AbortController();
    preAborted.abort();
    await expect(client!.createElicitation!(formReq, preAborted.signal)).resolves.toEqual({ action: 'cancel' });
    expect(received).toHaveLength(0);

    const controller = new AbortController();
    const pending = client!.createElicitation!(formReq, controller.signal);
    expect(received).toHaveLength(1);

    controller.abort();
    await expect(pending).resolves.toEqual({ action: 'cancel' });
    expect(withdrawn).toEqual([received[0]]);
    expect(harness.respondToQuestion(received[0], { action: 'accept', content: { pick: 'a' } })).toBe(false);

    await harness.stop();
  });

  it('distinguishes real $/cancel_request withdrawal from abrupt subprocess exit over FluentAcpConnection', async () => {
    const fixturePath = fileURLToPath(new URL('./fixtures/fake-acp-agent.mjs', import.meta.url));
    const harness = new AcpCliAdapter({
      executable: process.execPath,
      args: [fixturePath, '--profile', fileURLToPath(new URL('./fixtures/acp-profiles/codex.json', import.meta.url))],
      label: 'Codex',
      contextSpaceMcp: false,
      formElicitation: true,
    });
    const received: string[] = [];
    const withdrawn: string[] = [];
    harness.on('question_request', ({ requestId }) => { received.push(requestId); });
    harness.on('question_withdrawn', (requestId: string) => { withdrawn.push(requestId); });
    harness.on('error', () => {});

    await harness.start(process.cwd());

    // 1. Real $/cancel_request from fake agent emits question_withdrawn.
    await harness.send('Please ask withdraw');
    expect(received).toHaveLength(1);
    expect(withdrawn).toEqual([received[0]]);

    // 2. Abrupt subprocess crash while a question waits must NOT emit question_withdrawn.
    let childProcess: ChildProcess | undefined;
    const crashingHarness = new AcpCliAdapter({
      executable: process.execPath,
      args: [fixturePath, '--profile', fileURLToPath(new URL('./fixtures/acp-profiles/codex.json', import.meta.url))],
      label: 'Codex',
      contextSpaceMcp: false,
      formElicitation: true,
      transportFactory: (options) => {
        const transport = createAcpTransport(options);
        childProcess = transport.process;
        return transport;
      },
    });
    const crashReceived: string[] = [];
    const crashWithdrawn: string[] = [];
    const connectionErrors: number[] = [];
    crashingHarness.on('question_request', ({ requestId }) => { crashReceived.push(requestId); });
    crashingHarness.on('question_withdrawn', (requestId: string) => { crashWithdrawn.push(requestId); });
    crashingHarness.on('connection_error', () => { connectionErrors.push(1); });
    crashingHarness.on('error', () => {});

    await crashingHarness.start(process.cwd());
    const turn = crashingHarness.send('Please ask me');
    await vi.waitFor(() => expect(crashReceived).toHaveLength(1), { timeout: 3_000 });
    childProcess?.kill('SIGKILL');
    await turn;

    await vi.waitFor(() => expect(connectionErrors.length).toBeGreaterThanOrEqual(1), { timeout: 3_000 });
    expect(crashWithdrawn).toEqual([]);
    expect(crashingHarness.respondToQuestion(crashReceived[0], { action: 'accept', content: { storage: 'sqlite' } })).toBe(false);

    await harness.stop();
    await crashingHarness.stop();
  });
});

describe('a process that dies', () => {
  const run = async (script: string, startTimeoutMs?: number) => {
    const adapter = new AcpCliAdapter({ executable: process.execPath, args: ['-e', script], label: 'Claude', contextSpaceMcp: false, startTimeoutMs });
    const errors: string[] = [];
    adapter.on('error', (error: Error) => errors.push(error.message));
    const quiet = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await adapter.start(process.cwd());
      await vi.waitFor(() => expect(errors).toHaveLength(1), { timeout: 5_000 });
      await new Promise((resolve) => setTimeout(resolve, 50));
      return errors;
    } finally {
      quiet.mockRestore();
      await adapter.stop();
    }
  };

  it('says once why it stopped instead of only that the connection closed', async () => {
    expect(await run("console.error('settings file is damaged'); process.exit(3)"))
      .toEqual(['Claude failed: Claude ACP process exited with code 3: settings file is damaged']);
  });

  it('says what a process printed when it hangs at the start', async () => {
    const [error] = await run("console.error('waiting for a lock'); setInterval(() => {}, 1000)", 2_000);
    expect(error).toMatch(/^Claude failed: Claude ACP initialization timed out after 2000ms\. It printed: waiting for a lock$/);
  });

  it('gives the exit code when it printed nothing', async () => {
    expect(await run('process.exit(4)')).toEqual(['Claude failed: Claude ACP process exited with code 4']);
  });
});
