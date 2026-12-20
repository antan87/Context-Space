import { describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import type * as acp from '@agentclientprotocol/sdk/unstable';

import {
  AcpCliAdapter,
  type AcpAdapterClient,
  type AcpConnection,
  type AcpTransportFactory,
} from '../AcpCliAdapter.js';
import type { NormalizedRemainingQuota } from '../../types.js';

const SESSION_ID = '123e4567-e89b-42d3-a456-426614174000';

class FakeChild extends EventEmitter {
  stdin = { write: vi.fn(), end: vi.fn() };
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  killed = false;
  exitCode: number | null = null;
  pid: number | undefined;
}

function makeAcpConnection(overrides: Partial<AcpConnection> = {}): AcpConnection {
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

function makeAcpHarness(connection: AcpConnection) {
  const child = new FakeChild();
  let client: AcpAdapterClient | undefined;
  const factory: AcpTransportFactory = vi.fn((options) => {
    client = options.client;
    return { process: child as unknown as ChildProcess, connection };
  });
  const harness = new AcpCliAdapter({
    executable: process.execPath,
    args: ['--acp'],
    label: 'Fake ACP agent',
    validateSessionId: (id) => id === SESSION_ID,
    transportFactory: factory,
  });
  return { harness, child, factory, getClient: () => client! };
}

describe('ACP quota utilization', () => {
  it('calculates 25% utilization for used: 32000, size: 128000', async () => {
    let client: AcpAdapterClient;
    const connection = makeAcpConnection({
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
            content: { type: 'text', text: 'Prompt finished' },
          },
        });
        return { stopReason: 'end_turn' };
      }),
    });

    const { harness, getClient } = makeAcpHarness(connection);
    const quotas: NormalizedRemainingQuota[] = [];
    harness.on('quota', (q: NormalizedRemainingQuota) => quotas.push(q));

    const start = harness.start('/workspace');
    client = getClient();
    await start;
    await harness.send('check usage update');

    expect(quotas).toHaveLength(1);
    expect(quotas[0].contextWindow).toEqual({
      usedTokens: 32000,
      maxTokens: 128000,
      utilizationPercent: 25,
    });
  });

  it('calculates 0% utilization for used: 0, size: 200000', async () => {
    let client: AcpAdapterClient;
    const connection = makeAcpConnection({
      prompt: vi.fn(async (): Promise<acp.PromptResponse> => {
        await client.sessionUpdate({
          sessionId: SESSION_ID,
          update: {
            sessionUpdate: 'usage_update',
            used: 0,
            size: 200000,
          } as any,
        });
        await client.sessionUpdate({
          sessionId: SESSION_ID,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'Prompt finished' },
          },
        });
        return { stopReason: 'end_turn' };
      }),
    });

    const { harness, getClient } = makeAcpHarness(connection);
    const quotas: NormalizedRemainingQuota[] = [];
    harness.on('quota', (q: NormalizedRemainingQuota) => quotas.push(q));

    const start = harness.start('/workspace');
    client = getClient();
    await start;
    await harness.send('check 0% usage');

    expect(quotas).toHaveLength(1);
    expect(quotas[0].contextWindow?.utilizationPercent).toBe(0);
    expect(quotas[0].contextWindow?.usedTokens).toBe(0);
    expect(quotas[0].contextWindow?.maxTokens).toBe(200000);
  });

  it('calculates 100% utilization when used equals size', async () => {
    let client: AcpAdapterClient;
    const connection = makeAcpConnection({
      prompt: vi.fn(async (): Promise<acp.PromptResponse> => {
        await client.sessionUpdate({
          sessionId: SESSION_ID,
          update: {
            sessionUpdate: 'usage_update',
            used: 128000,
            size: 128000,
          } as any,
        });
        await client.sessionUpdate({
          sessionId: SESSION_ID,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'Prompt finished' },
          },
        });
        return { stopReason: 'end_turn' };
      }),
    });

    const { harness, getClient } = makeAcpHarness(connection);
    const quotas: NormalizedRemainingQuota[] = [];
    harness.on('quota', (q: NormalizedRemainingQuota) => quotas.push(q));

    const start = harness.start('/workspace');
    client = getClient();
    await start;
    await harness.send('check 100% usage');

    expect(quotas).toHaveLength(1);
    expect(quotas[0].contextWindow?.utilizationPercent).toBe(100);
  });

  it('handles over-capacity context window safely (>100%)', async () => {
    let client: AcpAdapterClient;
    const connection = makeAcpConnection({
      prompt: vi.fn(async (): Promise<acp.PromptResponse> => {
        await client.sessionUpdate({
          sessionId: SESSION_ID,
          update: {
            sessionUpdate: 'usage_update',
            used: 160000,
            size: 128000,
          } as any,
        });
        await client.sessionUpdate({
          sessionId: SESSION_ID,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'Prompt finished' },
          },
        });
        return { stopReason: 'end_turn' };
      }),
    });

    const { harness, getClient } = makeAcpHarness(connection);
    const quotas: NormalizedRemainingQuota[] = [];
    harness.on('quota', (q: NormalizedRemainingQuota) => quotas.push(q));

    const start = harness.start('/workspace');
    client = getClient();
    await start;
    await harness.send('check over-capacity usage');

    expect(quotas).toHaveLength(1);
    expect(quotas[0].contextWindow?.usedTokens).toBe(160000);
    expect(quotas[0].contextWindow?.maxTokens).toBe(128000);
    expect(quotas[0].contextWindow?.utilizationPercent).toBe(125);
  });

  it('omits utilizationPercent and prevents NaN when size is 0', async () => {
    let client: AcpAdapterClient;
    const connection = makeAcpConnection({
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
            content: { type: 'text', text: 'Prompt finished' },
          },
        });
        return { stopReason: 'end_turn' };
      }),
    });

    const { harness, getClient } = makeAcpHarness(connection);
    const quotas: NormalizedRemainingQuota[] = [];
    harness.on('quota', (q: NormalizedRemainingQuota) => quotas.push(q));

    const start = harness.start('/workspace');
    client = getClient();
    await start;
    await harness.send('check zero size');

    expect(quotas).toHaveLength(1);
    expect(quotas[0].contextWindow?.usedTokens).toBe(0);
    expect(quotas[0].contextWindow?.maxTokens).toBe(0);
    expect(quotas[0].contextWindow?.utilizationPercent).toBeUndefined();
    expect(Number.isNaN(quotas[0].contextWindow?.utilizationPercent)).toBe(false);
  });

  it('emits quota even if the turn later fails with empty message response', async () => {
    let client: AcpAdapterClient;
    const connection = makeAcpConnection({
      prompt: vi.fn(async (): Promise<acp.PromptResponse> => {
        await client.sessionUpdate({
          sessionId: SESSION_ID,
          update: {
            sessionUpdate: 'usage_update',
            used: 5000,
            size: 50000,
          } as any,
        });
        // Note: No agent_message_chunk emitted!
        return { stopReason: 'end_turn' };
      }),
    });

    const { harness, getClient } = makeAcpHarness(connection);
    const quotas: NormalizedRemainingQuota[] = [];
    const errors: Error[] = [];
    harness.on('quota', (q: NormalizedRemainingQuota) => quotas.push(q));
    harness.on('error', (e: Error) => errors.push(e));

    const start = harness.start('/workspace');
    client = getClient();
    await start;
    await harness.send('check quota on empty turn');

    expect(quotas).toHaveLength(1);
    expect(quotas[0].contextWindow?.utilizationPercent).toBe(10);
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('without a recognizable response');
  });
});

describe('ACP non-rate-limit events', () => {
  it('does NOT emit quota event on normal agent chunks or prompt completions', async () => {
    let client: AcpAdapterClient;
    const connection = makeAcpConnection({
      prompt: vi.fn(async (): Promise<acp.PromptResponse> => {
        await client.sessionUpdate({
          sessionId: SESSION_ID,
          update: {
            sessionUpdate: 'agent_thought_chunk',
            content: { type: 'text', text: 'Thinking about the architecture...' },
          },
        });
        await client.sessionUpdate({
          sessionId: SESSION_ID,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'Here is the response.' },
          },
        });
        return {
          stopReason: 'end_turn',
          usage: {
            totalTokens: 100,
            inputTokens: 80,
            outputTokens: 20,
          },
        };
      }),
    });

    const { harness, getClient } = makeAcpHarness(connection);
    const quotas: NormalizedRemainingQuota[] = [];
    const data: string[] = [];
    const usages: NormalizedUsage[] = [];

    harness.on('quota', (q) => quotas.push(q));
    harness.on('data', (d) => data.push(d));
    harness.on('usage', (u) => usages.push(u));

    const start = harness.start('/workspace');
    client = getClient();
    await start;
    await harness.send('normal prompt');

    expect(quotas).toHaveLength(0);
    expect(data).toEqual(['Thinking about the architecture...', 'Here is the response.']);
    expect(usages).toHaveLength(1);
  });

  it('does NOT emit quota event on connection crashes or errors', async () => {
    const connection = makeAcpConnection({
      prompt: vi.fn().mockRejectedValue(new Error('Subprocess pipe broken: EPIPE')),
    });

    const { harness } = makeAcpHarness(connection);
    const quotas: NormalizedRemainingQuota[] = [];
    const errors: Error[] = [];

    harness.on('quota', (q) => quotas.push(q));
    harness.on('error', (e) => errors.push(e));

    await harness.start('/workspace');
    await harness.send('failing prompt');

    expect(quotas).toHaveLength(0);
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('Subprocess pipe broken');
  });
});
