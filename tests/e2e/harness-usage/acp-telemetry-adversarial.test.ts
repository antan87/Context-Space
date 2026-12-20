import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import type * as acp from '@agentclientprotocol/sdk/unstable';

import {
  AcpCliAdapter,
  extractAcpUsage,
  decideReadOnlyPermission,
  type AcpAdapterClient,
  type AcpConnection,
} from '../../../src/agent/AcpCliAdapter.js';
import type { NormalizedRemainingQuota } from '../../../src/types.js';

const VALID_UUID_A = '11111111-1111-4111-8111-111111111111';

class MockSubprocess extends EventEmitter {
  public stdin = { write: vi.fn(), end: vi.fn() };
  public stdout = Object.assign(new EventEmitter(), { setEncoding: vi.fn() });
  public stderr = Object.assign(new EventEmitter(), { setEncoding: vi.fn() });
  public killed = false;
  public exitCode: number | null = null;
}

function createMockAcpConnection(overrides: Partial<AcpConnection> = {}): {
  connection: AcpConnection;
  closedPromise: { resolve: () => void; reject: (err: any) => void };
} {
  let resolveClosed!: () => void;
  let rejectClosed!: (err: any) => void;
  const closedPromise = new Promise<void>((res, rej) => {
    resolveClosed = res;
    rejectClosed = rej;
  });

  const connection: AcpConnection = {
    initialize: vi.fn().mockResolvedValue({
      protocolVersion: 1,
      agentCapabilities: { loadSession: true },
    }),
    newSession: vi.fn().mockResolvedValue({ sessionId: VALID_UUID_A }),
    loadSession: vi.fn().mockResolvedValue({}),
    prompt: vi.fn().mockResolvedValue({ stopReason: 'end_turn' }),
    cancel: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockImplementation(async () => {
      resolveClosed();
    }),
    closed: closedPromise,
    ...overrides,
  };

  return { connection, closedPromise: { resolve: resolveClosed, reject: rejectClosed } };
}

describe('ACP telemetry and subprocess handling', () => {

  describe('extractAcpUsage Boundary & NaN Resilience', () => {
    it('handles non-finite values (NaN, Infinity, -Infinity) and calculates cached sum safely', () => {
      const u = extractAcpUsage({
        inputTokens: NaN as any,
        outputTokens: Infinity as any,
        cachedReadTokens: 400,
        cachedWriteTokens: 100,
        thoughtTokens: 250,
      } as any);

      expect(u.inputTokens).toBe(0); // NaN fallback to 0
      expect(u.outputTokens).toBe(0); // Infinity fallback to 0
      expect(u.cachedInputTokens).toBe(500); // 400 + 100
      expect(u.cacheReadInputTokens).toBe(400);
      expect(u.cacheWriteInputTokens).toBe(100);
      expect(u.reasoningOutputTokens).toBe(250);
      expect(u.costConfidence).toBe('absent');
    });
  });

  describe('ACP Context Window Usage Updates & Zero Size Protection', () => {
    it('omits utilizationPercent when context window size is 0 to prevent 0/0 = NaN', async () => {
      const { connection } = createMockAcpConnection();
      let capturedClient: AcpAdapterClient | undefined;

      const harness = new AcpCliAdapter({
        executable: process.execPath,
        args: ['--acp'],
        label: 'Fake ACP agent',
        transportFactory: (opts) => {
          capturedClient = opts.client;
          return {
            process: new MockSubprocess() as unknown as ChildProcess,
            connection,
          };
        },
      });

      const emittedQuotas: NormalizedRemainingQuota[] = [];
      harness.on('quota', (q) => emittedQuotas.push(q));

      await harness.start('/ws/acp-zero');

      // Dispatch usage_update notification with size: 0
      await capturedClient!.sessionUpdate({
        sessionId: VALID_UUID_A,
        update: {
          sessionUpdate: 'usage_update',
          used: 0,
          size: 0,
        } as any,
      });

      expect(emittedQuotas).toHaveLength(1);
      expect(emittedQuotas[0].contextWindow?.usedTokens).toBe(0);
      expect(emittedQuotas[0].contextWindow?.maxTokens).toBe(0);
      expect(emittedQuotas[0].contextWindow?.utilizationPercent).toBeUndefined(); // NO NaN!
    });

    it('calculates over-100% utilization cleanly when context window is exceeded', async () => {
      const { connection } = createMockAcpConnection();
      let capturedClient: AcpAdapterClient | undefined;

      const harness = new AcpCliAdapter({
        executable: process.execPath,
        args: ['--acp'],
        label: 'Fake ACP agent',
        transportFactory: (opts) => {
          capturedClient = opts.client;
          return {
            process: new MockSubprocess() as unknown as ChildProcess,
            connection,
          };
        },
      });

      const emittedQuotas: NormalizedRemainingQuota[] = [];
      harness.on('quota', (q) => emittedQuotas.push(q));

      await harness.start('/ws/acp-over');

      await capturedClient!.sessionUpdate({
        sessionId: VALID_UUID_A,
        update: {
          sessionUpdate: 'usage_update',
          used: 150_000,
          size: 100_000,
        } as any,
      });

      expect(emittedQuotas).toHaveLength(1);
      expect(emittedQuotas[0].contextWindow?.utilizationPercent).toBe(150);
    });
  });

  describe('ACP Permission Gating & Subprocess Error Tail Capture', () => {
    it('decideReadOnlyPermission fails closed by selecting reject_once/reject_always', () => {
      const decisionReject = decideReadOnlyPermission({
        sessionId: VALID_UUID_A,
        toolCall: { kind: 'execute' } as any,
        options: [
          { optionId: 'opt-allow', kind: 'allow_once', title: 'Allow' },
          { optionId: 'opt-reject', kind: 'reject_once', title: 'Reject' },
        ],
      });
      expect(decisionReject).toEqual({
        outcome: { outcome: 'selected', optionId: 'opt-reject' },
      });

      // If no reject options offered, returns cancelled
      const decisionCancel = decideReadOnlyPermission({
        sessionId: VALID_UUID_A,
        toolCall: { kind: 'read' } as any,
        options: [{ optionId: 'opt-allow', kind: 'allow_once', title: 'Allow' }],
      });
      expect(decisionCancel).toEqual({ outcome: { outcome: 'cancelled' } });
    });

    it('captures stderr tail and attaches to error event when ACP subprocess crashes', async () => {
      const child = new MockSubprocess();
      const { connection } = createMockAcpConnection();

      const harness = new AcpCliAdapter({
        executable: process.execPath,
        args: ['--acp'],
        label: 'Fake ACP agent',
        transportFactory: () => ({
          process: child as unknown as ChildProcess,
          connection,
        }),
      });

      let capturedError: Error | null = null;
      harness.on('error', (err) => { capturedError = err; });

      await harness.start('/ws/acp-crash');

      // Subprocess outputs error to stderr and dies
      child.stderr.emit('data', Buffer.from('fatal: authentication token expired\n'));
      child.emit('close', 1);

      expect(capturedError).not.toBeNull();
      expect(capturedError!.message).toContain('ACP process exited with code 1');
      expect(capturedError!.message).toContain('authentication token expired');
    });
  });
});
