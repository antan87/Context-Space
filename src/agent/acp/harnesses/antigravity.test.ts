import { RequestError } from '@agentclientprotocol/sdk/unstable';
import { describe, expect, it, vi } from 'vitest';
import { antigravity } from './antigravity.js';

const launch = { command: '/fixture/agy', args: [], shell: false };
const resolveDirect = vi.fn(() => ({ launch, path: '/fixture' }));
const env = { PATH: '/original', HOME: '/fixture/home' };

describe('Antigravity chat', () => {
  it('checks ACP support and launches agy with its own settings', async () => {
    const probe = vi.fn(async () => ({ exitCode: 0, stdout: 'Usage: agy acp [flags]' }));
    await expect(antigravity.find({ env, platform: 'linux', resolveDirect, probe }, true)).resolves.toEqual({
      ok: true, launch: { ...launch, args: ['acp'], env: { ...env, PATH: '/fixture' } },
    });
    expect(resolveDirect).toHaveBeenCalledWith('agy', expect.objectContaining({ env }));
    expect(probe).toHaveBeenCalledExactlyOnceWith(
      { ...launch, env: { ...env, PATH: '/fixture' } }, ['acp', '--help'],
    );
  });

  it('reports a missing CLI without attempting a probe', async () => {
    const probe = vi.fn();
    await expect(antigravity.find({ platform: 'win32', resolveDirect: () => null, probe }, false)).resolves.toMatchObject({
      ok: false, failure: { issue: 'missing-cli', recoveryCommand: 'irm https://antigravity.google/cli/install.ps1 | iex' },
    });
    expect(probe).not.toHaveBeenCalled();
  });

  it('offers an update if agy rejects the acp subcommand', async () => {
    const probe = vi.fn(async () => ({ exitCode: 1, stdout: '', stderr: "Unknown command 'acp'" }));
    await expect(antigravity.find({ resolveDirect, probe }, false)).resolves.toMatchObject({
      ok: false, failure: { issue: 'outdated', recoveryCommand: 'agy update' },
    });
  });

  it('offers a diagnostic command if the capability probe is inconclusive', async () => {
    const probe = vi.fn(async () => ({ exitCode: null, stdout: '', error: 'timed out' }));
    await expect(antigravity.find({ resolveDirect, probe }, false)).resolves.toMatchObject({
      ok: false, failure: { issue: 'probe-failed', recoveryCommand: 'agy acp --help' },
    });
  });

  it('recognises the ACP sign-in and missing-session errors', () => {
    expect(antigravity.explainError?.(new RequestError(-32000, 'Authentication required'), 'connection'))
      .toMatchObject({ issue: 'signed-out', recoveryCommand: 'agy' });
    expect(antigravity.explainError?.(new RequestError(-32000, 'Unexpected failure'), 'connection'))
      .toBeUndefined();
    expect(antigravity.explainError?.(new RequestError(-32002, 'Session not found'), 'connection'))
      .toMatchObject({ issue: 'session-missing', message: 'This Antigravity session could not be found.' });
  });

  it('classifies only the exact complete quota reply', () => {
    expect(antigravity.quotaReply?.('Individual quota reached')).toContain('individual quota');
    expect(antigravity.quotaReply?.('Individual quota reached.')).toBeUndefined();
    expect(antigravity.quotaReply?.('The CLI says Individual quota reached')).toBeUndefined();
  });
});
