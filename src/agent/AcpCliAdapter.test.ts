import type * as acp from '@agentclientprotocol/sdk';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

import {
  AcpCliAdapter,
  decideReadOnlyPermission,
  extractAcpUsage,
  isSafeAcpSessionId,
  type AcpConnection,
  type AcpTransportFactory,
} from './AcpCliAdapter.js';
import type { NormalizedUsage, NormalizedRemainingQuota } from '../harness/types.js';
import { buildCopilotAcpArgs, CopilotAcpAdapter } from './CopilotAcpAdapter.js';

const SESSION_ID = '123e4567-e89b-12d3-a456-426614174000';

class FakeChild extends EventEmitter {
  stdin = { end: vi.fn() };
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  killed = false;
  exitCode: number | null = null;
  pid: number | undefined;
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

function makeHarness(connection: AcpConnection) {
  const child = new FakeChild();
  let client: acp.Client | undefined;
  const factory: AcpTransportFactory = vi.fn((options) => {
    client = options.client;
    return { process: child as unknown as ChildProcess, connection };
  });
  const harness = new AcpCliAdapter({
    executable: 'copilot',
    args: buildCopilotAcpArgs(),
    label: 'GitHub Copilot CLI',
    loginCommand: 'copilot login',
    validateSessionId: (id) => id === SESSION_ID,
    transportFactory: factory,
  });
  return { harness, child, factory, getClient: () => client! };
}

describe('Copilot ACP profile', () => {
  it('starts stdio ACP with only read/search tools and no remote or MCP surface', () => {
    expect(buildCopilotAcpArgs()).toEqual([
      '--acp',
      '--stdio',
      '--available-tools=view,glob,grep',
      '--disable-builtin-mcps',
      '--no-ask-user',
      '--no-auto-update',
      '--no-remote',
      '--no-remote-export',
    ]);
  });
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
    let client: acp.Client;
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
    expect(connection.newSession).toHaveBeenCalledWith({ cwd: 'C:\\workspace', mcpServers: [] });
    expect(connection.prompt).toHaveBeenCalledWith({
      sessionId: SESSION_ID,
      prompt: [{ type: 'text', text: 'Explain this repo' }],
    });
  });

  it('loads an existing session without replaying its history into the persisted chat', async () => {
    let client: acp.Client;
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

    const start = fixture.harness.start('C:\\workspace', { id: SESSION_ID, resume: true });
    client = fixture.getClient();
    await start;

    expect(connection.loadSession).toHaveBeenCalledWith({
      sessionId: SESSION_ID,
      cwd: 'C:\\workspace',
      mcpServers: [],
    });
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
    let client: acp.Client;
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
      toolCall: { title: 'Terminal Command', kind: 'execute' } as any,
    } as any);

    const response = await permissionPromise;
    expect(requests).toHaveLength(1);
    expect(requests[0].tool).toBe('Terminal Command');
    expect(response).toEqual({
      outcome: { outcome: 'selected', optionId: 'opt-allow' },
    });
  });

  describe('a single answer applies to one request only', () => {
    async function answer(options: acp.PermissionOption[], decision: 'allow' | 'deny') {
      const { harness, getClient } = makeHarness(makeConnection());
      await harness.start('C:\\workspace');
      const system: string[] = [];
      harness.on('system', (text: string) => system.push(text));
      harness.on('approval_request', (req) => harness.respondToApproval(req.requestId, decision));
      const response = await getClient().requestPermission({
        sessionId: SESSION_ID,
        options,
        toolCall: { toolCallId: 'tool', title: 'npm test', kind: 'execute' },
      });
      return { response, system };
    }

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
    });

    it('ignores a failure from an old connection after a restart', async () => {
      let failOld!: (error: Error) => void;
      const oldClosed = new Promise<void>((_, reject) => { failOld = reject; });
      oldClosed.catch(() => {});
      const connections = [makeConnection({ closed: oldClosed }), makeConnection()];
      const child = new FakeChild();
      const harness = new AcpCliAdapter({
        executable: 'copilot',
        args: buildCopilotAcpArgs(),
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
        toolCall: { toolCallId: 'tool', title: 'npm test', kind: 'execute' },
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

describe('CopilotAcpAdapter session id validation', () => {
  it('accepts UUID and safe opaque ACP session IDs, rejecting unsafe IDs', () => {
    const adapter = new CopilotAcpAdapter();
    const validate = (adapter as any).options.validateSessionId;
    expect(validate('123e4567-e89b-12d3-a456-426614174000')).toBe(true);
    expect(validate('ses_abc-123')).toBe(true);
    expect(validate('session-xyz_999')).toBe(true);
    expect(validate('invalid\nsession')).toBe(false);
    expect(validate('')).toBe(false);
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
    let client: acp.Client;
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
    let client: acp.Client;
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
    let client: acp.Client;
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

