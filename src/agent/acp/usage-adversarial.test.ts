import { describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';

import {
  extractAcpUsage,
  AcpCliAdapter,
  type AcpConnection,
  type AcpTransportFactory,
} from '../AcpCliAdapter.js';
import type { NormalizedRemainingQuota } from '../../types.js';

const SESSION_UUID = '123e4567-e89b-42d3-a456-426614174000';

class FakeChild extends EventEmitter {
  stdin = { write: vi.fn(), end: vi.fn() };
  stdout = Object.assign(new EventEmitter(), { setEncoding: vi.fn() });
  stderr = new EventEmitter();
  killed = false;
  exitCode: number | null = null;
  pid: number | undefined;
}

function makeAcpHarness(connection: AcpConnection) {
  const child = new FakeChild();
  let client: any;
  const factory: AcpTransportFactory = vi.fn((options) => {
    client = options.client;
    return { process: child as unknown as ChildProcess, connection };
  });
  const harness = new AcpCliAdapter({
    executable: process.execPath,
    args: ['--acp'],
    label: 'Fake ACP agent',
    validateSessionId: () => true,
    transportFactory: factory,
  });
  return { harness, child, getClient: () => client };
}

describe('ACP usage and session updates', () => {
  it('handles empty and partial records safely without crash', () => {
    const res = extractAcpUsage({} as any);
    expect(res.inputTokens).toBe(0);
    expect(res.outputTokens).toBe(0);
    expect(res.totalTokens).toBe(0);
    expect(res.costConfidence).toBe('absent');
  });

  it('handles non-number and unexpected types in ACP usage', () => {
    const malformed = {
      inputTokens: "500",
      outputTokens: null,
      thoughtTokens: false,
      cachedReadTokens: [],
      cachedWriteTokens: {},
      totalTokens: "unknown",
    };
    const res = extractAcpUsage(malformed as any);
    expect(res.inputTokens).toBe(0);
    expect(res.outputTokens).toBe(0);
    expect(res.totalTokens).toBe(0);
    expect(res.cacheReadInputTokens).toBeUndefined();
    expect(res.cacheWriteInputTokens).toBeUndefined();
    expect(res.reasoningOutputTokens).toBeUndefined();
  });

  it('handles massive numbers (>10^9 tokens) in ACP usage', () => {
    const massive = extractAcpUsage({
      inputTokens: 10_000_000_000,
      outputTokens: 5_000_000_000,
      thoughtTokens: 2_000_000_000,
      cachedReadTokens: 3_000_000_000,
      cachedWriteTokens: 1_000_000_000,
      totalTokens: 15_000_000_000,
    } as any);
    expect(massive.inputTokens).toBe(10_000_000_000);
    expect(massive.outputTokens).toBe(5_000_000_000);
    expect(massive.cachedInputTokens).toBe(4_000_000_000);
    expect(massive.reasoningOutputTokens).toBe(2_000_000_000);
    expect(massive.totalTokens).toBe(15_000_000_000);
  });

  it('handles context window size=0 and used=0 in usage_update without NaN', async () => {
    let client: any;
    const connection: AcpConnection = {
      initialize: vi.fn().mockResolvedValue({ protocolVersion: 1 }),
      newSession: vi.fn().mockResolvedValue({ sessionId: SESSION_UUID }),
      loadSession: vi.fn().mockResolvedValue({}),
      prompt: vi.fn(async (): Promise<any> => {
        await client.sessionUpdate({
          sessionId: SESSION_UUID,
          update: {
            sessionUpdate: 'usage_update',
            used: 0,
            size: 0,
          } as any,
        });
        await client.sessionUpdate({
          sessionId: SESSION_UUID,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'ack' },
          },
        });
        return { stopReason: 'end_turn' };
      }),
      cancel: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
      closed: new Promise<void>(() => {}),
    };

    const { harness, getClient } = makeAcpHarness(connection);
    const quotas: NormalizedRemainingQuota[] = [];
    harness.on('quota', (q: NormalizedRemainingQuota) => quotas.push(q));

    await harness.start('/workspace');
    client = getClient();
    await harness.send('test zero');

    expect(quotas).toHaveLength(1);
    expect(quotas[0].contextWindow?.maxTokens).toBe(0);
    expect(quotas[0].contextWindow?.usedTokens).toBe(0);
    expect(quotas[0].contextWindow?.utilizationPercent).toBeUndefined();
  });

  it('prevents NaN in AcpCliAdapter: NaN or Infinity usage is unknown, never NaN or 0%', () => {
    const adapter = new AcpCliAdapter({
      executable: process.execPath,
      args: [],
      label: 'Fake ACP agent',
    });
    const quotas: NormalizedRemainingQuota[] = [];
    adapter.on('quota', (q) => quotas.push(q));

    // used: NaN with a valid size is not a real amount, so nothing is reported (no NaN and no false 0%).
    (adapter as any).handleSessionUpdate({
      sessionId: 'test',
      update: {
        sessionUpdate: 'usage_update',
        used: NaN,
        size: 1000,
      },
    });
    expect(quotas).toHaveLength(0);

    // Infinity / Infinity is not a real amount either.
    (adapter as any).handleSessionUpdate({
      sessionId: 'test',
      update: {
        sessionUpdate: 'usage_update',
        used: Infinity,
        size: Infinity,
      },
    });
    expect(quotas).toHaveLength(0);

    // Real numbers are still reported.
    (adapter as any).handleSessionUpdate({
      sessionId: 'test',
      update: { sessionUpdate: 'usage_update', used: 250, size: 1000 },
    });
    expect(quotas).toEqual([{ contextWindow: { usedTokens: 250, maxTokens: 1000, utilizationPercent: 25 } }]);
  });

  it('probes negative size or used tokens in usage_update', async () => {
    let client: any;
    const connection: AcpConnection = {
      initialize: vi.fn().mockResolvedValue({ protocolVersion: 1 }),
      newSession: vi.fn().mockResolvedValue({ sessionId: SESSION_UUID }),
      loadSession: vi.fn().mockResolvedValue({}),
      prompt: vi.fn(async (): Promise<any> => {
        await client.sessionUpdate({
          sessionId: SESSION_UUID,
          update: {
            sessionUpdate: 'usage_update',
            used: -100,
            size: -500,
          } as any,
        });
        await client.sessionUpdate({
          sessionId: SESSION_UUID,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'ack' },
          },
        });
        return { stopReason: 'end_turn' };
      }),
      cancel: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
      closed: new Promise<void>(() => {}),
    };

    const { harness, getClient } = makeAcpHarness(connection);
    const quotas: NormalizedRemainingQuota[] = [];
    harness.on('quota', (q: NormalizedRemainingQuota) => quotas.push(q));

    await harness.start('/workspace');
    client = getClient();
    await harness.send('test negative');

    expect(quotas).toHaveLength(1);
    expect(quotas[0].contextWindow?.utilizationPercent).toBeUndefined();
  });
});
