import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CLI_PROBE_NEGATIVE_TTL_MS,
  CLI_PROBE_POSITIVE_TTL_MS,
  clearCliStatusCache,
  detectAntigravityCliStatus,
  detectClaudeCliStatus,
  detectCodexCliStatus,
  detectCopilotCliStatus,
  findExecutable,
} from './cliAvailability.js';

let home = '';

beforeEach(async () => {
  clearCliStatusCache();
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'nexusflow-cliavail-'));
});

afterEach(async () => {
  clearCliStatusCache();
  vi.useRealTimers();
  await fs.rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

describe('findExecutable', () => {
  it('finds a file on PATH', async () => {
    const name = process.platform === 'win32' ? 'thing.cmd' : 'thing';
    const targetFile = path.join(home, name);
    await fs.writeFile(targetFile, '', { mode: 0o755 });
    try { await fs.chmod(targetFile, 0o755); } catch {}

    expect(findExecutable('thing', { PATH: home, PATHEXT: '.CMD' })).not.toBeNull();
  });

  it('returns null when the name is not on PATH', () => {
    expect(findExecutable('definitely-not-here', { PATH: home })).toBeNull();
  });

  it('returns null when PATH is empty', () => {
    expect(findExecutable('claude', {})).toBeNull();
  });

  it('handles quoted directory paths in PATH', async () => {
    const name = process.platform === 'win32' ? 'quoted.cmd' : 'quoted';
    const targetFile = path.join(home, name);
    await fs.writeFile(targetFile, '', { mode: 0o755 });
    try { await fs.chmod(targetFile, 0o755); } catch {}

    const quotedPath = `"${home}"`;
    expect(findExecutable('quoted', { PATH: quotedPath, PATHEXT: '.CMD' })).not.toBeNull();
  });

  it.skipIf(process.platform === 'win32')('returns null for non-executable files on POSIX', async () => {
    const nonExec = path.join(home, 'non-exec');
    await fs.writeFile(nonExec, '', { mode: 0o644 });
    try { await fs.chmod(nonExec, 0o644); } catch {}

    expect(findExecutable('non-exec', { PATH: home })).toBeNull();
  });
});

describe('detectClaudeCliStatus', () => {
  it('is unusable when the binary is missing, and says so', async () => {
    const status = await detectClaudeCliStatus({ hasBinary: false, env: {} });

    expect(status.usable).toBe(false);
    expect(status.message).toMatch(/not found on PATH/);
    expect(status).toMatchObject({
      setupIssue: 'missing-cli',
      recoveryCommand: 'npm install -g @anthropic-ai/claude-code',
    });
  });

  it('is usable when an API key is set without inspecting auth status', async () => {
    const status = await detectClaudeCliStatus({
      hasBinary: true,
      env: { ANTHROPIC_API_KEY: 'sk-test' },
      authStatus: { exitCode: 1, stdout: '{not json', error: 'must not leak' },
    });

    expect(status).toEqual({ usable: true });
  });

  it.each([
    { ANTHROPIC_AUTH_TOKEN: 'gateway-token' },
    { CLAUDE_CODE_USE_BEDROCK: '1' },
    { CLAUDE_CODE_USE_VERTEX: '1' },
    { CLAUDE_CODE_USE_FOUNDRY: '1' },
  ])('accepts a declared provider-owned external auth mode', async (externalEnv) => {
    expect(await detectClaudeCliStatus({
      hasBinary: true,
      env: externalEnv,
      authStatus: { exitCode: 1, stdout: JSON.stringify({ loggedIn: false }) },
    })).toEqual({ usable: true });
  });

  it('accepts provider-owned subscription login without returning account metadata', async () => {
    const status = await detectClaudeCliStatus({
      hasBinary: true,
      env: {},
      authStatus: {
        exitCode: 0,
        stdout: JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', email: 'private@example.test' }),
      },
    });

    expect(status).toEqual({ usable: true });
  });

  it('maps a parsed signed-out response to keyless Claude login recovery', async () => {
    const status = await detectClaudeCliStatus({
      hasBinary: true,
      env: {},
      authStatus: { exitCode: 1, stdout: JSON.stringify({ loggedIn: false }) },
    });

    expect(status).toMatchObject({
      usable: false,
      setupIssue: 'signed-out',
      recoveryCommand: 'claude auth login',
      recoveryLabel: 'Copy sign-in command',
    });
    expect(status.message).toMatch(/no API key is required/i);
  });

  it.each([
    { name: 'malformed output', authStatus: { exitCode: 0, stdout: '{ not json' } },
    { name: 'unknown schema', authStatus: { exitCode: 0, stdout: '{"authenticated":true}' } },
    { name: 'timeout', authStatus: { exitCode: null, stdout: '', error: 'timed out at C:\\private\\path' } },
  ])('sanitizes a $name auth probe failure', async ({ authStatus }) => {
    const status = await detectClaudeCliStatus({ hasBinary: true, env: {}, authStatus });

    expect(status).toMatchObject({
      usable: false,
      setupIssue: 'probe-failed',
      recoveryCommand: 'claude auth status --json',
    });
    expect(status.message).not.toContain('private');
    expect(status).not.toHaveProperty('stdout');
  });
});

describe('detectAntigravityCliStatus', () => {
  it('is usable when agy is on PATH', () => {
    expect(detectAntigravityCliStatus({ hasBinary: true }).usable).toBe(true);
  });

  it.each([
    ['linux', 'curl -fsSL https://antigravity.google/cli/install.sh | bash'],
    ['darwin', 'curl -fsSL https://antigravity.google/cli/install.sh | bash'],
    ['win32', 'irm https://antigravity.google/cli/install.ps1 | iex'],
  ] as const)('says how to install a missing agy on %s', (platform, recoveryCommand) => {
    const status = detectAntigravityCliStatus({ hasBinary: false, platform });

    expect(status.usable).toBe(false);
    expect(status.message).toMatch(/Antigravity was not found/);
    expect(status).toMatchObject({
      setupIssue: 'missing-cli',
      recoveryCommand,
      recoveryLabel: 'Copy install command',
    });
  });
});

describe('detectCodexCliStatus', () => {
  it('is unusable when the binary is missing', async () => {
    const status = await detectCodexCliStatus({ hasBinary: false, env: {} });
    expect(status.usable).toBe(false);
    expect(status.message).toMatch(/not found on PATH/i);
    expect(status).toMatchObject({
      setupIssue: 'missing-cli',
      recoveryCommand: 'npm install -g @openai/codex',
    });
  });

  it('accepts a saved ChatGPT or API login reported by the CLI', async () => {
    const status = await detectCodexCliStatus({
      hasBinary: true,
      env: {},
      loginStatus: { exitCode: 0 },
    });
    expect(status).toEqual({ usable: true });
  });

  it('directs signed-out users to ChatGPT login without demanding an API key', async () => {
    const status = await detectCodexCliStatus({
      hasBinary: true,
      env: {},
      loginStatus: { exitCode: 1 },
    });
    expect(status.usable).toBe(false);
    expect(status.message).toMatch(/no API key is required/i);
    expect(status).toMatchObject({
      setupIssue: 'signed-out',
      recoveryCommand: 'codex login',
    });
  });

  it('reports a timed-out or failed auth probe actionably', async () => {
    const status = await detectCodexCliStatus({
      hasBinary: true,
      env: {},
      loginStatus: { exitCode: null, error: 'timed out' },
    });
    expect(status.usable).toBe(false);
    expect(status).toMatchObject({
      setupIssue: 'probe-failed',
      recoveryCommand: 'codex login status',
    });
    expect(status.message).not.toMatch(/timed out/);
  });
});

describe('detectCopilotCliStatus', () => {
  it('is unusable when the binary is missing', async () => {
    const status = await detectCopilotCliStatus({ hasBinary: false, env: {} });
    expect(status.usable).toBe(false);
    expect(status.message).toMatch(/not found on PATH/i);
    expect(status).toMatchObject({
      setupIssue: 'missing-cli',
      recoveryCommand: 'copilot login',
      recoveryLabel: 'Copy sign-in command',
    });
  });

  it('accepts an installation whose help advertises ACP', async () => {
    expect(await detectCopilotCliStatus({
      hasBinary: true,
      env: {},
      helpStatus: { exitCode: 0, output: '  --acp  Start Agent Client Protocol server' },
    })).toEqual({ usable: true });
  });

  it('asks users with an older CLI to update it', async () => {
    const status = await detectCopilotCliStatus({
      hasBinary: true,
      env: {},
      helpStatus: { exitCode: 0, output: 'Usage: copilot' },
    });
    expect(status.usable).toBe(false);
    expect(status.message).toMatch(/does not expose ACP/i);
    expect(status).toMatchObject({
      setupIssue: 'probe-failed',
      recoveryCommand: 'copilot login',
      recoveryLabel: 'Copy sign-in command',
    });
  });

  it('reports a failed or timed-out capability probe', async () => {
    const status = await detectCopilotCliStatus({
      hasBinary: true,
      env: {},
      helpStatus: { exitCode: null, error: 'timed out' },
    });
    expect(status.usable).toBe(false);
    expect(status.message).toMatch(/timed out/);
    expect(status).toMatchObject({
      setupIssue: 'probe-failed',
      recoveryCommand: 'copilot help',
      recoveryLabel: 'Copy status command',
    });
  });

  it('rejects an overriding classic PAT that Copilot cannot use', async () => {
    const status = await detectCopilotCliStatus({
      hasBinary: true,
      env: { COPILOT_GITHUB_TOKEN: 'ghp_classic' },
      helpStatus: { exitCode: 0, output: '--acp' },
    });
    expect(status.usable).toBe(false);
    expect(status.message).toMatch(/classic/i);
    expect(status).toMatchObject({
      setupIssue: 'signed-out',
      recoveryCommand: 'copilot login',
      recoveryLabel: 'Copy sign-in command',
    });
  });
});

describe('async CLI probe coalescing, caching, and timeout behavior', () => {
  it('coalesces concurrent probes for Claude, Codex, and Copilot into a single invocation each', async () => {
    let releaseClaude!: (value: { exitCode: number; stdout: string; stderr: string }) => void;
    const claudeProbe = vi.fn(() => new Promise<{ exitCode: number; stdout: string; stderr: string }>((resolve) => {
      releaseClaude = resolve;
    }));
    const claudeCalls = [
      detectClaudeCliStatus({ hasBinary: true, env: { PATH: home }, probeFn: claudeProbe }),
      detectClaudeCliStatus({ hasBinary: true, env: { PATH: home }, probeFn: claudeProbe }),
    ];
    expect(claudeProbe).toHaveBeenCalledTimes(1);
    releaseClaude({ exitCode: 0, stdout: '{"loggedIn":true}', stderr: '' });
    await expect(Promise.all(claudeCalls)).resolves.toEqual([{ usable: true }, { usable: true }]);

    let releaseCodex!: (value: { exitCode: number; stdout: string; stderr: string }) => void;
    const codexProbe = vi.fn(() => new Promise<{ exitCode: number; stdout: string; stderr: string }>((resolve) => {
      releaseCodex = resolve;
    }));
    const codexCalls = [
      detectCodexCliStatus({ hasBinary: true, env: { PATH: home }, probeFn: codexProbe }),
      detectCodexCliStatus({ hasBinary: true, env: { PATH: home }, probeFn: codexProbe }),
    ];
    expect(codexProbe).toHaveBeenCalledTimes(1);
    releaseCodex({ exitCode: 0, stdout: '', stderr: '' });
    await expect(Promise.all(codexCalls)).resolves.toEqual([{ usable: true }, { usable: true }]);

    let releaseCopilot!: (value: { exitCode: number; stdout: string; stderr: string }) => void;
    const copilotProbe = vi.fn(() => new Promise<{ exitCode: number; stdout: string; stderr: string }>((resolve) => {
      releaseCopilot = resolve;
    }));
    const copilotCalls = [
      detectCopilotCliStatus({ hasBinary: true, env: { PATH: home }, probeFn: copilotProbe }),
      detectCopilotCliStatus({ hasBinary: true, env: { PATH: home }, probeFn: copilotProbe }),
    ];
    expect(copilotProbe).toHaveBeenCalledTimes(1);
    releaseCopilot({ exitCode: 0, stdout: '--acp', stderr: '' });
    await expect(Promise.all(copilotCalls)).resolves.toEqual([{ usable: true }, { usable: true }]);
  });

  it('never caches missing-cli so a newly installed tool is seen immediately', async () => {
    const env = { PATH: `${home}${path.delimiter}${path.dirname(process.execPath)}` };
    const first = await detectClaudeCliStatus({ env });
    expect(first).toMatchObject({ usable: false, setupIssue: 'missing-cli' });

    const name = process.platform === 'win32' ? 'claude.cmd' : 'claude';
    const file = path.join(home, name);
    const body = process.platform === 'win32'
      ? '@echo off\r\necho {"loggedIn":true}\r\nexit /b 0\r\n'
      : '#!/bin/sh\necho \'{"loggedIn":true}\'\nexit 0\n';
    await fs.writeFile(file, body, { mode: 0o755 });
    if (process.platform !== 'win32') await fs.chmod(file, 0o755);

    const second = await detectClaudeCliStatus({ env });
    expect(second).toEqual({ usable: true });
  });

  it('uses a shorter TTL for negative results than positive ones and honors refresh: true', async () => {
    vi.useFakeTimers();
    const probeFn = vi.fn()
      .mockResolvedValueOnce({ exitCode: 1, stdout: '{"loggedIn":false}', stderr: '' })
      .mockResolvedValueOnce({ exitCode: 0, stdout: '{"loggedIn":true}', stderr: '' })
      .mockResolvedValueOnce({ exitCode: 1, stdout: '{"loggedIn":false}', stderr: '' });

    const env = { PATH: home };
    expect(await detectClaudeCliStatus({ hasBinary: true, env, probeFn })).toMatchObject({ usable: false, setupIssue: 'signed-out' });
    expect(probeFn).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(CLI_PROBE_NEGATIVE_TTL_MS - 1);
    expect(await detectClaudeCliStatus({ hasBinary: true, env, probeFn })).toMatchObject({ usable: false, setupIssue: 'signed-out' });
    expect(probeFn).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1);
    expect(await detectClaudeCliStatus({ hasBinary: true, env, probeFn })).toEqual({ usable: true });
    expect(probeFn).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(CLI_PROBE_POSITIVE_TTL_MS - 1);
    expect(await detectClaudeCliStatus({ hasBinary: true, env, probeFn })).toEqual({ usable: true });
    expect(probeFn).toHaveBeenCalledTimes(2);

    expect(await detectClaudeCliStatus({ hasBinary: true, env, probeFn, refresh: true })).toMatchObject({ usable: false, setupIssue: 'signed-out' });
    expect(probeFn).toHaveBeenCalledTimes(3);
  });

  it.skipIf(process.platform === 'win32')(
    'keeps the event loop responsive during a slow probe and kills a hung probe tree on timeout',
    async () => {
      const pidFile = path.join(home, 'grandchild.pid');
      const claudeFile = path.join(home, 'claude');
      await fs.writeFile(
        claudeFile,
        `#!${process.execPath}
const { spawn } = require('node:child_process');
const fs = require('node:fs');
process.on('SIGTERM', () => {});
spawn(process.execPath, ['-e', ${JSON.stringify(`
  const fs = require('node:fs');
  process.on('SIGTERM', () => {});
  fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
  setInterval(() => {}, 1000);
`)}], { stdio: ['ignore', 'inherit', 'inherit'] });
setInterval(() => {}, 1000);
`,
        { mode: 0o755 },
      );
      await fs.chmod(claudeFile, 0o755);

      let ticks = 0;
      const timer = setInterval(() => { ticks += 1; }, 10);
      let grandchildPid = 0;
      try {
        const status = await detectClaudeCliStatus({
          env: { PATH: home },
          timeoutMs: 800,
        });
        expect(status).toMatchObject({ usable: false, setupIssue: 'probe-failed' });
        expect(ticks).toBeGreaterThanOrEqual(5);

        grandchildPid = Number((await fs.readFile(pidFile, 'utf8')).trim());
        const deadline = Date.now() + 1_000;
        let alive = true;
        while (alive && Date.now() < deadline) {
          try {
            process.kill(grandchildPid, 0);
            if (process.platform === 'linux') {
              try {
                const stat = await fs.readFile(`/proc/${grandchildPid}/stat`, 'utf8');
                const closeParen = stat.lastIndexOf(')');
                if (closeParen !== -1 && stat[closeParen + 2] === 'Z') {
                  alive = false;
                  break;
                }
              } catch {
                alive = false;
                break;
              }
            }
            await new Promise((r) => setTimeout(r, 20));
          } catch (err) {
            alive = (err as NodeJS.ErrnoException).code === 'EPERM';
          }
        }
        expect(alive).toBe(false);
      } finally {
        clearInterval(timer);
        if (grandchildPid > 0) {
          try { process.kill(grandchildPid, 'SIGKILL'); } catch {}
        }
      }
    },
  );

  it('invalidates pre-clear in-flight probes when clearCliStatusCache is called', async () => {
    let releaseFirst!: (value: { exitCode: number; stdout: string; stderr: string }) => void;
    let releaseSecond!: (value: { exitCode: number; stdout: string; stderr: string }) => void;
    const probeFn = vi.fn()
      .mockImplementationOnce(() => new Promise((resolve) => { releaseFirst = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { releaseSecond = resolve; }))
      .mockResolvedValue({ exitCode: 0, stdout: '{"loggedIn":true}', stderr: '' });

    const env = { PATH: home };
    const first = detectClaudeCliStatus({ hasBinary: true, env, probeFn });
    clearCliStatusCache();

    const second = detectClaudeCliStatus({ hasBinary: true, env, probeFn });
    expect(probeFn).toHaveBeenCalledTimes(2);

    // Settling the pre-clear probe must not poison statusCache or evict `second` from inFlightProbes.
    releaseFirst({ exitCode: 1, stdout: '{"loggedIn":false}', stderr: '' });
    await expect(first).resolves.toMatchObject({ usable: false, setupIssue: 'signed-out' });

    const third = detectClaudeCliStatus({ hasBinary: true, env, probeFn });
    expect(probeFn).toHaveBeenCalledTimes(2);

    releaseSecond({ exitCode: 0, stdout: '{"loggedIn":true}', stderr: '' });
    await expect(Promise.all([second, third])).resolves.toEqual([{ usable: true }, { usable: true }]);

    // Also verify a pre-clear probe settling with no replacement in flight does not populate statusCache.
    let releaseStale!: (value: { exitCode: number; stdout: string; stderr: string }) => void;
    const staleProbeFn = vi.fn()
      .mockImplementationOnce(() => new Promise((resolve) => { releaseStale = resolve; }))
      .mockResolvedValueOnce({ exitCode: 0, stdout: '{"loggedIn":true}', stderr: '' });
    clearCliStatusCache();
    const stale = detectClaudeCliStatus({ hasBinary: true, env, probeFn: staleProbeFn });
    clearCliStatusCache();
    releaseStale({ exitCode: 1, stdout: '{"loggedIn":false}', stderr: '' });
    await expect(stale).resolves.toMatchObject({ usable: false, setupIssue: 'signed-out' });
    await expect(detectClaudeCliStatus({ hasBinary: true, env, probeFn: staleProbeFn })).resolves.toEqual({ usable: true });
    expect(staleProbeFn).toHaveBeenCalledTimes(2);
  });
});
