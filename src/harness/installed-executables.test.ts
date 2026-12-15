import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Options, query } from '@anthropic-ai/claude-agent-sdk';
import type { Codex, CodexOptions } from '@openai/codex-sdk';
import { ClaudeCodeAdapter } from './claude.js';
import { CodexAdapter } from './codex.js';
import { AuthRequiredError } from './interface.js';
import type { HarnessEvent } from './types.js';
import { AcpCliAdapter, type AcpConnection } from '../agent/AcpCliAdapter.js';
import { CHAT_HARNESSES } from '../agent/acp/catalogue.js';
import { ClaudeCliAdapter } from '../agent/ClaudeCliAdapter.js';
import { CodexCliAdapter } from '../agent/CodexCliAdapter.js';
import { ProviderRegistry } from '../agent/adapters.js';
import {
  detectClaudeCliStatus,
  detectCodexCliStatus,
  findExecutable,
  formatInstalledAgentError,
  getInstalledCliPath,
  resolveInstalledAgent,
  setAppRootsForTests,
} from '../agent/cliAvailability.js';
import { inspectAgentMcp, registerAgentMcp } from '../core/agent-mcp.js';
import { resolveLaunch } from '../terminal/targets.js';

const ext = process.platform === 'win32' ? '.cmd' : '';
const nativeProbeResults = new Map<string, { status: number; stdout: string }>();

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawnSync: (command: string, args: string[], options: Parameters<typeof spawnSync>[2]) =>
      nativeProbeResults.get(command) ?? actual.spawnSync(command, args, options),
  };
});

async function writeFakeSdkCli(dir: string, name: string, status = 0, stdout = ''): Promise<string> {
  if (process.platform !== 'win32') return writeFakeCli(dir, name, status, stdout);
  await fs.mkdir(dir, { recursive: true });
  const executable = path.join(dir, `${name}.exe`);
  await fs.writeFile(executable, '');
  nativeProbeResults.set(executable, { status, stdout });
  return executable;
}

async function writeFakeCli(dir: string, name: string, exitCode = 0, stdout = ''): Promise<string> {
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, name + ext);
  const body = process.platform === 'win32'
    ? `@echo off\r\n${stdout ? `echo ${stdout}\r\n` : ''}exit /b ${exitCode}\r\n`
    : `#!/bin/sh\n${stdout ? `printf '%s\\n' '${stdout.replace(/'/g, "'\\''")}'\n` : ''}exit ${exitCode}\n`;
  await fs.writeFile(file, body, { mode: 0o755 });
  if (process.platform !== 'win32') await fs.chmod(file, 0o755);
  return file;
}

function makeVirtualWinFs(files: Record<string, string>) {
  const normalized = new Map<string, string>();
  for (const [k, v] of Object.entries(files)) {
    normalized.set(path.win32.normalize(k).toLowerCase(), v);
  }
  return {
    statSync(filePath: string) {
      const key = path.win32.normalize(filePath).toLowerCase();
      if (normalized.has(key)) return { isFile: () => true };
      const err = new Error(`ENOENT: ${filePath}`) as NodeJS.ErrnoException;
      err.code = 'ENOENT';
      throw err;
    },
    readFileSync(filePath: string, _encoding: 'utf8') {
      const key = path.win32.normalize(filePath).toLowerCase();
      const content = normalized.get(key);
      if (content === undefined) {
        const err = new Error(`ENOENT: ${filePath}`) as NodeJS.ErrnoException;
        err.code = 'ENOENT';
        throw err;
      }
      return content;
    },
  };
}

let tmpRoot: string;
let installedBin: string;
let bundledBin: string;
let emptyBin: string;

beforeEach(async () => {
  vi.stubEnv('CLAUDE_CODE_EXECUTABLE', undefined);
  vi.stubEnv('CODEX_PATH', undefined);
  tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cs-installed-exec-'));
  installedBin = path.join(tmpRoot, 'bin');
  const appRoot = path.join(tmpRoot, 'app');
  setAppRootsForTests([appRoot]);
  bundledBin = path.join(appRoot, 'node_modules', '.bin');
  emptyBin = path.join(tmpRoot, 'empty');
  await fs.mkdir(installedBin, { recursive: true });
  await fs.mkdir(bundledBin, { recursive: true });
  await fs.mkdir(emptyBin, { recursive: true });
});

afterEach(async () => {
  nativeProbeResults.clear();
  vi.unstubAllEnvs();
  setAppRootsForTests(null);
  await fs.rm(tmpRoot, { recursive: true, force: true });
});

describe('ClaudeCodeAdapter installed executable resolution', () => {
  it('keeps the explicit Claude SDK environment isolated and gives the session key precedence', async () => {
    const installedClaude = await writeFakeSdkCli(installedBin, 'claude', 1, '{"loggedIn":false}');
    vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'parent-token');
    vi.stubEnv('SDK_PARENT_SENTINEL', 'parent-only');
    const mockQuery = vi.fn((_options: Parameters<typeof query>[0]) => (async function* () {
      yield { type: 'system', subtype: 'init', session_id: '11111111-1111-1111-1111-111111111111' };
    })());
    const adapter = new ClaudeCodeAdapter(undefined, mockQuery as unknown as typeof query);
    const handle = await adapter.start({
      prompt: 'hi',
      workspace: { workspaceId: 'ws', rootPath: tmpRoot },
      env: { ANTHROPIC_API_KEY: 'session-key' },
      nativeOptions: {
        pathToClaudeCodeExecutable: installedClaude,
        env: { PATH: installedBin, ANTHROPIC_API_KEY: 'explicit-key' },
      },
    });
    await handle.sessionId();
    await handle.dispose();

    const env = mockQuery.mock.calls[0]?.[0].options?.env;
    expect({
      key: env?.ANTHROPIC_API_KEY,
      inheritedToken: Object.hasOwn(env ?? {}, 'ANTHROPIC_AUTH_TOKEN'),
      inheritedSentinel: Object.hasOwn(env ?? {}, 'SDK_PARENT_SENTINEL'),
    }).toEqual({ key: 'session-key', inheritedToken: false, inheritedSentinel: false });
  });

  it('rejects signed-out Claude sessions when the parent token is outside the explicit SDK environment', async () => {
    const installedClaude = await writeFakeSdkCli(installedBin, 'claude', 1, '{"loggedIn":false}');
    vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'parent-token');
    const mockQuery = vi.fn(() => (async function* () {
      yield { type: 'system', subtype: 'init', session_id: '11111111-1111-1111-1111-111111111111' };
    })());
    const adapter = new ClaudeCodeAdapter(undefined, mockQuery as unknown as typeof query);

    await expect(adapter.start({
      prompt: 'hi',
      workspace: { workspaceId: 'ws', rootPath: tmpRoot },
      nativeOptions: {
        pathToClaudeCodeExecutable: installedClaude,
        env: { PATH: installedBin },
      },
    })).rejects.toThrow(AuthRequiredError);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('passes the installed claude executable as pathToClaudeCodeExecutable on start() and ignores node_modules/.bin', async () => {
    const installedClaude = await writeFakeSdkCli(installedBin, 'claude', 0, '{"loggedIn":true}');
    await writeFakeSdkCli(bundledBin, 'claude', 0, '{"loggedIn":true}');

    let capturedOptions: Options | undefined;
    const mockQuery = vi.fn(({ options }: { options?: Options }) => {
      capturedOptions = options;
      return (async function* () {
        yield { type: 'system', subtype: 'init', session_id: '11111111-1111-1111-1111-111111111111' };
        yield { type: 'result', subtype: 'success', result: 'ok' };
      })();
    }) as unknown as typeof query;

    const adapter = new ClaudeCodeAdapter(undefined, mockQuery);
    const handle = await adapter.start({
      prompt: 'hi',
      workspace: { workspaceId: 'ws', rootPath: tmpRoot },
      env: {
        ANTHROPIC_API_KEY: 'sk-ant-test',
        PATH: [bundledBin, installedBin].join(path.delimiter),
      },
    });

    await handle.sessionId();
    await handle.dispose();

    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(capturedOptions?.pathToClaudeCodeExecutable).toBe(installedClaude);
  });

  it('passes the installed claude executable as pathToClaudeCodeExecutable on resume()', async () => {
    const installedClaude = await writeFakeSdkCli(installedBin, 'claude', 0, '{"loggedIn":true}');

    let capturedOptions: Options | undefined;
    const mockQuery = vi.fn(({ options }: { options?: Options }) => {
      capturedOptions = options;
      return (async function* () {
        yield { type: 'system', subtype: 'init', session_id: '11111111-1111-1111-1111-111111111111' };
        yield { type: 'result', subtype: 'success', result: 'ok' };
      })();
    }) as unknown as typeof query;

    const adapter = new ClaudeCodeAdapter(undefined, mockQuery);
    const handle = await adapter.resume({
      sessionId: '11111111-1111-1111-1111-111111111111',
      mode: 'resume',
      workspace: { workspaceId: 'ws', rootPath: tmpRoot },
      env: {
        ANTHROPIC_API_KEY: 'sk-ant-test',
        PATH: installedBin,
      },
    });

    await handle.sessionId();
    await handle.dispose();

    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(capturedOptions?.pathToClaudeCodeExecutable).toBe(installedClaude);
  });

  it('fails with a plain install message and never calls query() when claude is missing on start()', async () => {
    await writeFakeSdkCli(bundledBin, 'claude', 0, '{"loggedIn":true}');
    const mockQuery = vi.fn() as unknown as typeof query;
    const adapter = new ClaudeCodeAdapter(undefined, mockQuery);

    await expect(
      adapter.start({
        prompt: 'hi',
        workspace: { workspaceId: 'ws', rootPath: tmpRoot },
        env: {
          ANTHROPIC_API_KEY: 'sk-ant-test',
          PATH: [bundledBin, emptyBin].join(path.delimiter),
        },
      }),
    ).rejects.toThrow(/Install Claude Code/i);

    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('fails with a plain install message and never calls query() when claude is missing on resume()', async () => {
    const mockQuery = vi.fn() as unknown as typeof query;
    const adapter = new ClaudeCodeAdapter(undefined, mockQuery);

    await expect(
      adapter.resume({
        sessionId: '11111111-1111-1111-1111-111111111111',
        mode: 'resume',
        workspace: { workspaceId: 'ws', rootPath: tmpRoot },
        env: {
          ANTHROPIC_API_KEY: 'sk-ant-test',
          PATH: emptyBin,
        },
      }),
    ).rejects.toThrow(/Install Claude Code/i);

    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('tells the user to sign in with claude /login when installed claude is signed out', async () => {
    await writeFakeSdkCli(installedBin, 'claude', 1, '{"loggedIn":false}');
    const mockQuery = vi.fn() as unknown as typeof query;
    const adapter = new ClaudeCodeAdapter(undefined, mockQuery);

    await expect(
      adapter.start({
        prompt: 'hi',
        workspace: { workspaceId: 'ws', rootPath: tmpRoot },
        env: {
          PATH: installedBin,
          ANTHROPIC_API_KEY: '',
          ANTHROPIC_AUTH_TOKEN: '',
          CLAUDE_CODE_OAUTH_TOKEN: '',
          CLAUDE_CODE_USE_BEDROCK: '',
          CLAUDE_CODE_USE_VERTEX: '',
          CLAUDE_CODE_USE_FOUNDRY: '',
          AWS_ACCESS_KEY_ID: '',
          GOOGLE_APPLICATION_CREDENTIALS: '',
        },
      }),
    ).rejects.toThrow(AuthRequiredError);

    const auth = await adapter.authStatus(undefined, {
      PATH: installedBin,
      ANTHROPIC_API_KEY: '',
      ANTHROPIC_AUTH_TOKEN: '',
      CLAUDE_CODE_OAUTH_TOKEN: '',
      CLAUDE_CODE_USE_BEDROCK: '',
      CLAUDE_CODE_USE_VERTEX: '',
      CLAUDE_CODE_USE_FOUNDRY: '',
      AWS_ACCESS_KEY_ID: '',
      GOOGLE_APPLICATION_CREDENTIALS: '',
    });
    expect(auth.configured).toBe(false);
    expect(auth.message).toMatch(/claude \/login/i);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('surfaces a plain update message when Claude SDK reports an outdated CLI', async () => {
    await writeFakeSdkCli(installedBin, 'claude', 0, '{"loggedIn":true}');
    const mockQuery = vi.fn(() => {
      throw new Error('This Claude Code (version 2.1.323) is too old to read MCP servers over stdin.');
    }) as unknown as typeof query;

    const adapter = new ClaudeCodeAdapter(undefined, mockQuery);
    const handle = await adapter.start({
      prompt: 'hi',
      workspace: { workspaceId: 'ws', rootPath: tmpRoot },
      env: { ANTHROPIC_API_KEY: 'sk-ant-test', PATH: installedBin },
    });

    const events: HarnessEvent[] = [];
    for await (const ev of handle.events) events.push(ev);
    await handle.dispose();

    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'turn_failed',
        error: expect.objectContaining({ message: expect.stringMatching(/Update Claude Code/i) }),
      }),
    );
  });

  it('authStatus ignores node_modules/.bin/claude when no API key is set', async () => {
    await writeFakeSdkCli(bundledBin, 'claude', 0, '{"loggedIn":true}');
    const adapter = new ClaudeCodeAdapter();

    const auth = await adapter.authStatus(undefined, {
      PATH: bundledBin,
      ANTHROPIC_API_KEY: '',
      ANTHROPIC_AUTH_TOKEN: '',
      CLAUDE_CODE_OAUTH_TOKEN: '',
      CLAUDE_CODE_USE_BEDROCK: '',
      CLAUDE_CODE_USE_VERTEX: '',
      CLAUDE_CODE_USE_FOUNDRY: '',
      AWS_ACCESS_KEY_ID: '',
      GOOGLE_APPLICATION_CREDENTIALS: '',
    });

    expect(auth.configured).toBe(false);
    expect(auth.message).toMatch(/Install Claude Code/i);
  });

  it.skipIf(process.platform === 'win32')('authStatus augments PATH to find ~/.local/bin/claude when spec.env omits PATH', async () => {
    const localBin = path.join(tmpRoot, '.local', 'bin');
    await writeFakeSdkCli(localBin, 'claude', 0, '{"loggedIn":true}');

    const savedPath = process.env.PATH;
    const savedHome = process.env.HOME;
    try {
      process.env.PATH = emptyBin;
      process.env.HOME = tmpRoot;
      const adapter = new ClaudeCodeAdapter();
      const auth = await adapter.authStatus(undefined, {
        CTXSPACE_HARNESS: 'claude',
        ANTHROPIC_API_KEY: '',
        ANTHROPIC_AUTH_TOKEN: '',
        CLAUDE_CODE_OAUTH_TOKEN: '',
        CLAUDE_CODE_USE_BEDROCK: '',
        CLAUDE_CODE_USE_VERTEX: '',
        CLAUDE_CODE_USE_FOUNDRY: '',
        AWS_ACCESS_KEY_ID: '',
        GOOGLE_APPLICATION_CREDENTIALS: '',
      });
      expect(auth).toEqual({
        configured: true,
        method: 'subscription-oauth',
        hasApiKeyFallback: false,
      });
    } finally {
      if (savedPath === undefined) delete process.env.PATH;
      else process.env.PATH = savedPath;
      if (savedHome === undefined) delete process.env.HOME;
      else process.env.HOME = savedHome;
    }
  });
});

describe('CodexAdapter installed executable resolution', () => {
  it('uses the explicit Codex key and keeps the SDK environment isolated', async () => {
    const installedCodex = await writeFakeSdkCli(installedBin, 'codex', 1);
    vi.stubEnv('OPENAI_API_KEY', 'parent-key');
    vi.stubEnv('SDK_PARENT_SENTINEL', 'parent-only');
    const factory = vi.fn((_options?: CodexOptions) => ({ resumeThread: () => ({}) }) as unknown as Codex);
    const adapter = new CodexAdapter({
      codexPathOverride: installedCodex,
      env: { PATH: installedBin, CODEX_API_KEY: 'explicit-key' },
    }, factory);
    const handle = await adapter.resume({
      sessionId: 'codex-key', mode: 'resume', workspace: { workspaceId: 'ws', rootPath: tmpRoot },
    });
    await handle.dispose();

    const options = factory.mock.calls[0]?.[0];
    expect({
      key: options?.apiKey,
      envKey: options?.env?.CODEX_API_KEY,
      inheritedKey: Object.hasOwn(options?.env ?? {}, 'OPENAI_API_KEY'),
      inheritedSentinel: Object.hasOwn(options?.env ?? {}, 'SDK_PARENT_SENTINEL'),
    }).toEqual({ key: 'explicit-key', envKey: 'explicit-key', inheritedKey: false, inheritedSentinel: false });
  });

  it('rejects signed-out Codex sessions when the parent key is outside the explicit SDK environment', async () => {
    const installedCodex = await writeFakeSdkCli(installedBin, 'codex', 1);
    vi.stubEnv('OPENAI_API_KEY', 'parent-key');
    const factory = vi.fn(() => ({ resumeThread: () => ({}) }) as unknown as Codex);
    const adapter = new CodexAdapter({
      codexPathOverride: installedCodex,
      env: { PATH: installedBin, CODEX_HOME: emptyBin },
    }, factory);

    expect(await adapter.authStatus()).toMatchObject({ configured: false });
    await expect(adapter.resume({
      sessionId: 'codex-key', mode: 'resume', workspace: { workspaceId: 'ws', rootPath: tmpRoot },
    })).rejects.toThrow(AuthRequiredError);
    expect(factory).not.toHaveBeenCalled();
  });

  it('does not eagerly construct a Codex client in the constructor', () => {
    const factory = vi.fn();
    new CodexAdapter({}, factory as unknown as (opts: CodexOptions | undefined) => Codex);
    expect(factory).not.toHaveBeenCalled();
  });

  it('passes the installed codex executable as codexPathOverride on start() and ignores node_modules/.bin', async () => {
    const installedCodex = await writeFakeSdkCli(installedBin, 'codex', 0);
    await writeFakeSdkCli(bundledBin, 'codex', 0);

    let capturedOptions: CodexOptions | undefined;
    const mockThread = {
      id: 'codex-thread-1',
      runStreamed: vi.fn().mockResolvedValue({
        events: (async function* () {
          yield { type: 'thread.started', thread_id: 'codex-thread-1' };
          yield { type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } };
        })(),
      }),
    };
    const mockClient = { startThread: vi.fn().mockReturnValue(mockThread) };
    const factory = vi.fn((opts?: CodexOptions) => {
      capturedOptions = opts;
      return mockClient as unknown as Codex;
    });

    const adapter = new CodexAdapter({}, factory);
    const handle = await adapter.start({
      prompt: 'hi',
      workspace: { workspaceId: 'ws', rootPath: tmpRoot },
      env: {
        OPENAI_API_KEY: 'sk-test',
        PATH: [bundledBin, installedBin].join(path.delimiter),
      },
    });

    await handle.sessionId();
    await handle.dispose();

    expect(factory).toHaveBeenCalledTimes(1);
    expect(capturedOptions?.codexPathOverride).toBe(installedCodex);
  });

  it('passes the installed codex executable as codexPathOverride on resume()', async () => {
    const installedCodex = await writeFakeSdkCli(installedBin, 'codex', 0);

    let capturedOptions: CodexOptions | undefined;
    const mockThread = { id: 'codex-thread-2', runStreamed: vi.fn() };
    const mockClient = { resumeThread: vi.fn().mockReturnValue(mockThread) };
    const factory = vi.fn((opts?: CodexOptions) => {
      capturedOptions = opts;
      return mockClient as unknown as Codex;
    });

    const adapter = new CodexAdapter({}, factory);
    const handle = await adapter.resume({
      sessionId: 'codex-thread-2',
      mode: 'resume',
      workspace: { workspaceId: 'ws', rootPath: tmpRoot },
      env: { OPENAI_API_KEY: 'sk-test', PATH: installedBin },
    });

    await handle.dispose();

    expect(factory).toHaveBeenCalledTimes(1);
    expect(capturedOptions?.codexPathOverride).toBe(installedCodex);
  });

  it('fails with a plain install message and never constructs Codex when codex is missing on start()', async () => {
    await writeFakeSdkCli(bundledBin, 'codex', 0);
    const factory = vi.fn();
    const adapter = new CodexAdapter({}, factory as unknown as (opts: CodexOptions | undefined) => Codex);

    await expect(
      adapter.start({
        prompt: 'hi',
        workspace: { workspaceId: 'ws', rootPath: tmpRoot },
        env: {
          OPENAI_API_KEY: 'sk-test',
          PATH: [bundledBin, emptyBin].join(path.delimiter),
        },
      }),
    ).rejects.toThrow(/Install Codex/i);

    expect(factory).not.toHaveBeenCalled();
  });

  it('fails with a plain install message and never constructs Codex when codex is missing on resume()', async () => {
    const factory = vi.fn();
    const adapter = new CodexAdapter({}, factory as unknown as (opts: CodexOptions | undefined) => Codex);

    await expect(
      adapter.resume({
        sessionId: 'codex-thread-3',
        mode: 'resume',
        workspace: { workspaceId: 'ws', rootPath: tmpRoot },
        env: { OPENAI_API_KEY: 'sk-test', PATH: emptyBin },
      }),
    ).rejects.toThrow(/Install Codex/i);

    expect(factory).not.toHaveBeenCalled();
  });

  it('fails with Install Codex (not codex login) when codex is missing and no credentials exist', async () => {
    const factory = vi.fn();
    const adapter = new CodexAdapter({}, factory as unknown as (opts: CodexOptions | undefined) => Codex);

    await expect(
      adapter.start({
        prompt: 'hi',
        workspace: { workspaceId: 'ws', rootPath: tmpRoot },
        env: {
          PATH: [bundledBin, emptyBin].join(path.delimiter),
          OPENAI_API_KEY: '',
          CODEX_API_KEY: '',
          CODEX_HOME: emptyBin,
        },
      }),
    ).rejects.toThrow(/Install Codex/i);

    await expect(
      adapter.resume({
        sessionId: 'codex-thread-missing',
        mode: 'resume',
        workspace: { workspaceId: 'ws', rootPath: tmpRoot },
        env: {
          PATH: emptyBin,
          OPENAI_API_KEY: '',
          CODEX_API_KEY: '',
          CODEX_HOME: emptyBin,
        },
      }),
    ).rejects.toThrow(/Install Codex/i);

    expect(factory).not.toHaveBeenCalled();
  });

  it('surfaces a plain update message when Codex fails due to an outdated CLI', async () => {
    await writeFakeSdkCli(installedBin, 'codex', 0);
    const mockThread = {
      id: 'codex-thread-old',
      runStreamed: vi.fn().mockRejectedValue(new Error("Codex Exec exited with code 2: error: unknown option '--experimental-json'")),
    };
    const mockClient = { startThread: vi.fn().mockReturnValue(mockThread) };
    const adapter = new CodexAdapter({}, () => mockClient as unknown as Codex);

    const handle = await adapter.start({
      prompt: 'hi',
      workspace: { workspaceId: 'ws', rootPath: tmpRoot },
      env: { OPENAI_API_KEY: 'sk-test', PATH: installedBin },
    });

    const events: HarnessEvent[] = [];
    for await (const ev of handle.events) events.push(ev);
    await handle.dispose();

    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'turn_failed',
        error: expect.objectContaining({ message: expect.stringMatching(/Update Codex/i) }),
      }),
    );
  });
});

describe('Shared lookup, provider status, CLI adapters, and ACP error messages', () => {
  it('ACP lookup gives plain install and sign-in messages for Claude and Codex', async () => {
    const emptyEnv = {
      PATH: [bundledBin, emptyBin].join(path.delimiter),
      CLAUDE_CODE_EXECUTABLE: path.join(emptyBin, 'missing-claude'),
      CODEX_PATH: path.join(emptyBin, 'missing-codex'),
    };
    const lookup = { home: emptyBin, augmentPath: false };
    await expect(CHAT_HARNESSES.claude.find({ ...lookup, env: emptyEnv }, true)).resolves.toMatchObject({
      ok: false, failure: { message: expect.stringMatching(/Install Claude Code/i) },
    });
    await expect(CHAT_HARNESSES.codex.find({ ...lookup, env: emptyEnv }, true)).resolves.toMatchObject({
      ok: false, failure: { message: expect.stringMatching(/Install Codex/i) },
    });

    await writeFakeCli(installedBin, 'claude', 1, '{"loggedIn":false}');
    await writeFakeCli(installedBin, 'codex', 1);
    const signedOutEnv = { PATH: installedBin };
    await expect(CHAT_HARNESSES.claude.find({ ...lookup, env: signedOutEnv }, true)).resolves.toMatchObject({
      ok: false, failure: { message: expect.stringMatching(/claude \/login/i) },
    });
    await expect(CHAT_HARNESSES.codex.find({ ...lookup, env: signedOutEnv }, true)).resolves.toMatchObject({
      ok: false, failure: { message: expect.stringMatching(/codex login/i) },
    });
  });

  it('claude-sdk and codex-sdk providers are not configured when binaries are missing even with API keys set', () => {
    const saved = {
      PATH: process.env.PATH,
      Path: process.env.Path,
      HOME: process.env.HOME,
      USERPROFILE: process.env.USERPROFILE,
      NVM_DIR: process.env.NVM_DIR,
      CLAUDE_CODE_EXECUTABLE: process.env.CLAUDE_CODE_EXECUTABLE,
      CODEX_PATH: process.env.CODEX_PATH,
      ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
      OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    };
    const claudeSdk = ProviderRegistry.getProvider('claude-sdk')!;
    const codexSdk = ProviderRegistry.getProvider('codex-sdk')!;
    try {
      process.env.PATH = emptyBin;
      if (process.platform === 'win32') process.env.Path = emptyBin;
      process.env.HOME = emptyBin;
      process.env.USERPROFILE = emptyBin;
      process.env.NVM_DIR = emptyBin;
      process.env.CLAUDE_CODE_EXECUTABLE = path.join(emptyBin, 'missing-claude');
      process.env.CODEX_PATH = path.join(emptyBin, 'missing-codex');
      process.env.ANTHROPIC_API_KEY = 'sk-ant-test';
      process.env.OPENAI_API_KEY = 'sk-openai-test';
      claudeSdk.invalidateStatus?.();
      codexSdk.invalidateStatus?.();

      expect(claudeSdk.isConfigured()).toBe(false);
      expect(claudeSdk.getStatusMessage?.()).toMatch(/Install Claude Code/i);
      expect(codexSdk.isConfigured()).toBe(false);
      expect(codexSdk.getStatusMessage?.()).toMatch(/Install Codex/i);
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      claudeSdk.invalidateStatus?.();
      codexSdk.invalidateStatus?.();
    }
  });

  it('AcpCliAdapter turns outdated Claude and Codex startup errors into plain update guidance without mentioning bundled copies', async () => {
    const runOutdated = async (harness: 'claude' | 'codex', label: string, rawError: string): Promise<string> => {
      const connection: AcpConnection = {
        initialize: vi.fn().mockRejectedValue(new Error(rawError)),
        newSession: vi.fn(),
        loadSession: vi.fn(),
        prompt: vi.fn(),
        cancel: vi.fn().mockResolvedValue(undefined),
        close: vi.fn().mockResolvedValue(undefined),
        closed: new Promise<void>(() => {}),
      };
      const fakeProcess = Object.assign(new EventEmitter(), {
        stdin: { end: vi.fn() },
        stderr: new EventEmitter(),
        exitCode: 0,
      });
      const adapter = new AcpCliAdapter({
        executable: process.execPath,
        args: [],
        label,
        harness,
        contextSpaceMcp: false,
        transportFactory: () => ({ process: fakeProcess as never, connection }),
      });
      const errors: Error[] = [];
      adapter.on('error', (err: Error) => errors.push(err));
      await adapter.start(tmpRoot);
      await adapter.stop();
      return errors.map((e) => e.message).join('\n');
    };

    const claudeMsg = await runOutdated(
      'claude',
      'Claude',
      'The Claude Code that CLAUDE_CODE_EXECUTABLE names (/usr/bin/claude) is too old: it cannot take a session\'s MCP servers and settings over stdin. Update it to 2.1.328 or newer, or unset CLAUDE_CODE_EXECUTABLE to use the Claude Code that comes with the adapter.',
    );
    expect(claudeMsg).toMatch(/Update Claude Code/i);
    expect(claudeMsg).not.toMatch(/unset CLAUDE_CODE_EXECUTABLE|comes with the adapter/i);

    const codexMsg = await runOutdated(
      'codex',
      'Codex',
      "error: unrecognized subcommand 'app-server'",
    );
    expect(codexMsg).toMatch(/Update Codex/i);
  });

  it('ClaudeCliAdapter and CodexCliAdapter skip node_modules/.bin when resolving binaries', async () => {
    const installedClaude = await writeFakeCli(installedBin, 'claude', 0);
    const installedCodex = await writeFakeCli(installedBin, 'codex', 0);
    await writeFakeCli(bundledBin, 'claude', 0);
    await writeFakeCli(bundledBin, 'codex', 0);

    const savedPath = process.env.PATH;
    const savedWinPath = process.env.Path;
    try {
      const testPath = [bundledBin, installedBin].join(path.delimiter);
      process.env.PATH = testPath;
      if (process.platform === 'win32') process.env.Path = testPath;

      class InspectClaudeCli extends ClaudeCliAdapter {
        getBinary() { return this.binary; }
      }
      class InspectCodexCli extends CodexCliAdapter {
        getBinary() { return this.binary; }
      }

      expect(new InspectClaudeCli().getBinary()).toBe(installedClaude);
      expect(new InspectCodexCli().getBinary()).toBe(installedCodex);
    } finally {
      if (savedPath === undefined) delete process.env.PATH;
      else process.env.PATH = savedPath;
      if (savedWinPath === undefined) delete process.env.Path;
      else process.env.Path = savedWinPath;
    }
  });

  it('detectClaudeCliStatus and detectCodexCliStatus ignore node_modules/.bin even when env is supplied', async () => {
    await writeFakeCli(bundledBin, 'claude', 0, '{"loggedIn":true}');
    await writeFakeCli(bundledBin, 'codex', 0);

    const claudeStatus = detectClaudeCliStatus({ env: { PATH: bundledBin, ANTHROPIC_API_KEY: 'sk-ant-test' } });
    expect(claudeStatus.usable).toBe(false);
    expect(claudeStatus.message).toMatch(/Install Claude Code/i);

    const codexStatus = detectCodexCliStatus({ env: { PATH: bundledBin, OPENAI_API_KEY: 'sk-openai-test' } });
    expect(codexStatus.usable).toBe(false);
    expect(codexStatus.message).toMatch(/Install Codex/i);
  });

  it('getInstalledCliPath strips quoted app-owned .bin entries on POSIX and Windows', () => {
    const posixRoot = '/opt/app';
    const posixResult = getInstalledCliPath(
      { PATH: `"${posixRoot}/node_modules/.bin":/usr/local/bin` },
      undefined,
      'linux',
      false,
      [posixRoot],
    );
    expect(posixResult).toBe('/usr/local/bin');

    const winResult = getInstalledCliPath(
      { Path: '"C:\\repo\\node_modules\\.bin";C:\\Users\\dev\\AppData\\Roaming\\npm' },
      undefined,
      'win32',
      false,
      ['c:\\Repo'],
    );
    expect(winResult).toBe('C:\\Users\\dev\\AppData\\Roaming\\npm');
  });

  it('formatInstalledAgentError maps Claude SDK native binary errors and preserves missing-cwd ENOENT', () => {
    expect(
      formatInstalledAgentError(
        'claude',
        new Error('Native CLI binary for linux-x64 not found. Reinstall @anthropic-ai/claude-agent-sdk without --omit=optional.'),
      ),
    ).toMatch(/Install Claude Code/i);

    expect(
      formatInstalledAgentError(
        'claude',
        new Error('Claude Code native binary not found at /missing/claude.'),
      ),
    ).toMatch(/Install Claude Code/i);

    expect(
      formatInstalledAgentError(
        'claude',
        new Error('Claude Code native binary at /usr/bin/claude exists but failed to launch. The spawn failed (ENOENT) because its working directory does not exist: /missing. Check options.cwd.'),
      ),
    ).toBeNull();
  });

  it('CliAdapterBase formats outdated-CLI stderr on non-zero exit for Claude and Codex', async () => {
    class FakeOutdatedCodexCli extends CodexCliAdapter {
      protected override spawnProcess() {
        const fake = Object.assign(new EventEmitter(), {
          stdin: Object.assign(new EventEmitter(), { write: vi.fn(), end: vi.fn() }),
          stdout: Object.assign(new EventEmitter(), { setEncoding: vi.fn() }),
          stderr: new EventEmitter(),
          exitCode: null,
        });
        queueMicrotask(() => {
          fake.stderr.emit('data', Buffer.from("error: unknown option '--experimental-json'\n"));
          fake.emit('close', 2);
        });
        return fake as never;
      }
    }

    const adapter = new FakeOutdatedCodexCli();
    await adapter.start(tmpRoot);
    const errors: Error[] = [];
    const idlePromise = new Promise<void>((resolve) => adapter.once('idle', resolve));
    adapter.on('error', (err: Error) => errors.push(err));
    await adapter.send('hello');
    await idlePromise;

    expect(errors.map((e) => e.message).join('\n')).toMatch(/Update Codex/i);
  });

  it('embedded terminal resolveLaunch ignores node_modules/.bin for claude and codex', async () => {
    await writeFakeCli(bundledBin, 'codex', 0);
    await writeFakeCli(bundledBin, 'claude', 0);

    expect(() => resolveLaunch('codex', undefined, { PATH: bundledBin }, process.platform)).toThrow(/Install Codex/i);
    expect(() => resolveLaunch('claude', undefined, { PATH: bundledBin }, process.platform)).toThrow(/Install Claude Code/i);

    const installedCodex = await writeFakeCli(installedBin, 'codex', 0);
    const powerShell = path.join(installedBin, 'pwsh.exe');
    if (process.platform === 'win32') await fs.writeFile(powerShell, 'stub');
    const launch = resolveLaunch(
      'codex',
      undefined,
      { PATH: [bundledBin, installedBin].join(path.delimiter) },
      process.platform,
    );
    if (process.platform === 'win32') {
      expect(launch.file).toBe(powerShell);
      expect(launch.args.slice(0, 3)).toEqual(['-NoLogo', '-NoProfile', '-EncodedCommand']);
      expect(Buffer.from(launch.args[3]!, 'base64').toString('utf16le')).toContain(installedCodex);
    } else {
      expect(launch.file).toBe(installedCodex);
    }
  });
});

describe('seq9vp fix round 1 regressions', () => {
  it('Finding 1: Windows npm shim layout prefers .exe then .cmd/.bat (never extensionless sh shim), resolves Claude JS entry & Codex native .exe, and runs auth probes with the same launch', () => {
    const npmDir = 'C:\\Users\\dev\\AppData\\Roaming\\npm';
    const claudeCmd = `${npmDir}\\claude.cmd`;
    const claudeJs = `${npmDir}\\node_modules\\@anthropic-ai\\claude-code\\cli.js`;
    const codexCmd = `${npmDir}\\codex.cmd`;
    const codexJs = `${npmDir}\\node_modules\\@openai\\codex\\bin\\codex.js`;
    const codexExe = `${npmDir}\\node_modules\\@openai\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\bin\\codex.exe`;
    const nodeExe = 'C:\\Program Files\\nodejs\\node.exe';

    const makeNpmCmd = (relTarget: string) =>
      '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n'
      + 'IF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\n'
      + `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${relTarget}" %*\r\n`;

    const winFs = makeVirtualWinFs({
      // Real npm layout: extensionless sh shim + .cmd + .ps1
      [`${npmDir}\\claude`]: '#!/bin/sh\nexec node "$basedir/node_modules/@anthropic-ai/claude-code/cli.js" "$@"\n',
      [claudeCmd]: makeNpmCmd('node_modules\\@anthropic-ai\\claude-code\\cli.js'),
      [`${npmDir}\\claude.ps1`]: '& "node.exe" "$basedir/node_modules/@anthropic-ai/claude-code/cli.js" $args\n',
      [claudeJs]: '#!/usr/bin/env node\nconsole.log("claude");\n',
      [`${npmDir}\\codex`]: '#!/bin/sh\nexec node "$basedir/node_modules/@openai/codex/bin/codex.js" "$@"\n',
      [codexCmd]: makeNpmCmd('node_modules\\@openai\\codex\\bin\\codex.js'),
      [`${npmDir}\\codex.ps1`]: '& "node.exe" "$basedir/node_modules/@openai/codex/bin/codex.js" $args\n',
      [codexJs]: '#!/usr/bin/env node\n// @openai/codex wrapper\n',
      [codexExe]: 'MZ-fake-pe-binary',
      // Native .exe alongside .cmd to verify .exe beats .cmd
      ['C:\\native-bin\\claude']: '#!/bin/sh\n',
      ['C:\\native-bin\\claude.cmd']: makeNpmCmd('other.js'),
      ['C:\\native-bin\\claude.exe']: 'MZ-fake-claude-exe',
      [nodeExe]: 'MZ-fake-node-exe',
    });

    const winEnv = {
      Path: `${npmDir};C:\\Program Files\\nodejs`,
      PATHEXT: '.COM;.EXE;.BAT;.CMD',
    };

    // 1. findExecutable must pick .cmd (never extensionless sh shim), and prefer .exe over .cmd
    expect(findExecutable('claude', winEnv, 'win32', winFs)).toBe(claudeCmd);
    expect(findExecutable('codex', winEnv, 'win32', winFs)).toBe(codexCmd);
    expect(findExecutable('claude', { Path: 'C:\\native-bin', PATHEXT: '.COM;.EXE;.BAT;.CMD' }, 'win32', winFs)).toBe('C:\\native-bin\\claude.exe');

    // 2. Claude npm shim resolves to JS entry for SDK/ACP and launches via node.exe (no shell) for auth probes
    const claudeProbeCalls: Array<{ cmd: string; args: string[]; shell?: boolean }> = [];
    const claudeResolved = resolveInstalledAgent('claude', {
      env: winEnv,
      platform: 'win32',
      arch: 'x64',
      augmentPath: false,
      requireUsable: true,
      fs: winFs,
      spawnSyncFn: (cmd, args, opts) => {
        claudeProbeCalls.push({ cmd, args, shell: opts.shell });
        return { status: 0, stdout: '{"loggedIn":true}', stderr: '' };
      },
    });
    expect(claudeResolved.executable).toBe(claudeJs);
    expect(claudeResolved.launch).toEqual({ command: nodeExe, args: [claudeJs], shell: false });
    expect(claudeResolved.status.usable).toBe(true);
    expect(claudeProbeCalls).toEqual([{ cmd: nodeExe, args: [claudeJs, 'auth', 'status', '--json'], shell: false }]);

    // 3. Codex npm shim resolves through @openai/codex to the real codex.exe binary (no shell)
    const codexProbeCalls: Array<{ cmd: string; args: string[]; shell?: boolean }> = [];
    const codexResolved = resolveInstalledAgent('codex', {
      env: winEnv,
      platform: 'win32',
      arch: 'x64',
      augmentPath: false,
      requireUsable: true,
      fs: winFs,
      spawnSyncFn: (cmd, args, opts) => {
        codexProbeCalls.push({ cmd, args, shell: opts.shell });
        return { status: 0, stdout: 'Logged in', stderr: '' };
      },
    });
    expect(codexResolved.executable).toBe(codexExe);
    expect(codexResolved.launch).toEqual({ command: codexExe, args: [], shell: false });
    expect(codexResolved.status.usable).toBe(true);
    expect(codexProbeCalls).toEqual([{ cmd: codexExe, args: ['login', 'status'], shell: false }]);
  });

  it('Finding 3: terminal starts the resolved Node command for a Claude JS entry point', async () => {
    const script = path.join(tmpRoot, 'cli.js');
    await fs.writeFile(script, 'console.log(JSON.stringify(process.argv.slice(2)))');
    const launch = resolveLaunch('claude', undefined, {
      PATH: path.dirname(process.execPath),
      CLAUDE_CODE_EXECUTABLE: script,
    }, process.platform, 'hello world');
    expect(launch.file).toBe(process.execPath);
    expect(launch.args[0]).toBe(script);
    const result = spawnSync(launch.file, launch.args, { env: launch.env, encoding: 'utf8' });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toContain('hello world');
  });

  it('Finding 4: explicit CLAUDE_CODE_EXECUTABLE / CODEX_PATH / nativeOptions.pathToClaudeCodeExecutable / codexPathOverride outside PATH win and drive auth probes', async () => {
    const customDir = path.join(tmpRoot, 'outside-path');
    const customClaude = await writeFakeSdkCli(customDir, 'claude', 0, '{"loggedIn":true}');
    const customCodex = await writeFakeSdkCli(customDir, 'codex', 0);
    const otherSignedOutClaude = await writeFakeSdkCli(installedBin, 'claude', 1, '{"loggedIn":false}');
    const otherSignedOutCodex = await writeFakeSdkCli(installedBin, 'codex', 1);

    // 1. ACP lookup honors overrides outside PATH, including for its sign-in probes.
    const lookup = { home: emptyBin, augmentPath: false };
    // The Windows .exe fixtures are placeholders with simulated probe results.
    const probe = process.platform === 'win32' ? async ({ command }: { command: string }) => {
      const result = nativeProbeResults.get(command);
      if (!result) throw new Error(`Unexpected probe command: ${command}`);
      return { exitCode: result.status, stdout: result.stdout };
    } : undefined;
    const claude = await CHAT_HARNESSES.claude.find({
      ...lookup, probe, env: { PATH: installedBin, CLAUDE_CODE_EXECUTABLE: customClaude },
    }, true);
    if (!claude.ok) throw new Error(claude.failure.message);
    const claudeConvEnv = claude.launch.env;
    expect(claudeConvEnv.CLAUDE_CODE_EXECUTABLE).toBe(customClaude);
    expect(claudeConvEnv.CLAUDE_CODE_EXECUTABLE).not.toBe(otherSignedOutClaude);

    const codex = await CHAT_HARNESSES.codex.find({
      ...lookup, probe, env: { PATH: installedBin, CODEX_PATH: customCodex },
    }, true);
    if (!codex.ok) throw new Error(codex.failure.message);
    const codexConvEnv = codex.launch.env;
    expect(codexConvEnv.CODEX_PATH).toBe(customCodex);
    expect(codexConvEnv.CODEX_PATH).not.toBe(otherSignedOutCodex);

    // 2. ClaudeCodeAdapter.start() and resume() run the auth probe against nativeOptions.pathToClaudeCodeExecutable
    let capturedClaudePath: string | undefined;
    const mockQuery = vi.fn(({ options }: { options?: Options }) => {
      capturedClaudePath = options?.pathToClaudeCodeExecutable;
      return (async function* () {
        yield { type: 'system', subtype: 'init', session_id: '22222222-2222-2222-2222-222222222222' };
        yield { type: 'result', subtype: 'success', result: 'ok' };
      })();
    }) as unknown as typeof query;

    const noCredsEnv = {
      PATH: emptyBin,
      ANTHROPIC_API_KEY: '',
      ANTHROPIC_AUTH_TOKEN: '',
      CLAUDE_CODE_OAUTH_TOKEN: '',
      CLAUDE_CODE_USE_BEDROCK: '',
      CLAUDE_CODE_USE_VERTEX: '',
      CLAUDE_CODE_USE_FOUNDRY: '',
      AWS_ACCESS_KEY_ID: '',
      GOOGLE_APPLICATION_CREDENTIALS: '',
    };

    const claudeAdapter = new ClaudeCodeAdapter(undefined, mockQuery);
    const startHandle = await claudeAdapter.start({
      prompt: 'hi',
      workspace: { workspaceId: 'ws', rootPath: tmpRoot },
      env: noCredsEnv,
      nativeOptions: { pathToClaudeCodeExecutable: customClaude },
    });
    await startHandle.sessionId();
    await startHandle.dispose();
    expect(capturedClaudePath).toBe(customClaude);

    capturedClaudePath = undefined;
    const resumeHandle = await claudeAdapter.resume({
      sessionId: '22222222-2222-2222-2222-222222222222',
      mode: 'resume',
      workspace: { workspaceId: 'ws', rootPath: tmpRoot },
      env: noCredsEnv,
      nativeOptions: { pathToClaudeCodeExecutable: customClaude },
    });
    await resumeHandle.sessionId();
    await resumeHandle.dispose();
    expect(capturedClaudePath).toBe(customClaude);

    // 3. A signed-out nativeOptions.pathToClaudeCodeExecutable is rejected even when a signed-in claude is on PATH
    const signedInPathBin = path.join(tmpRoot, 'signed-in-path');
    await writeFakeSdkCli(signedInPathBin, 'claude', 0, '{"loggedIn":true}');
    await expect(
      claudeAdapter.start({
        prompt: 'hi',
        workspace: { workspaceId: 'ws', rootPath: tmpRoot },
        env: { ...noCredsEnv, PATH: signedInPathBin },
        nativeOptions: { pathToClaudeCodeExecutable: otherSignedOutClaude },
      }),
    ).rejects.toThrow(AuthRequiredError);
  });

  it('Finding 5: CodexAdapter.start() and resume() accept keyring logins (codex login status exit 0 without auth.json) and CodexOptions.apiKey', async () => {
    const installedCodex = await writeFakeSdkCli(path.join(tmpRoot, 'outside-path'), 'codex', 0);
    const signedOutCodex = await writeFakeSdkCli(installedBin, 'codex', 1);
    const noAuthHome = path.join(tmpRoot, 'no-auth-codex-home');
    await fs.mkdir(noAuthHome, { recursive: true });

    const mockThread = {
      id: 'codex-keyring-thread',
      runStreamed: vi.fn().mockImplementation(async () => ({
        events: (async function* () {
          yield { type: 'thread.started', thread_id: 'codex-keyring-thread' };
          yield { type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } };
        })(),
      })),
    };
    const mockClient = {
      startThread: vi.fn().mockReturnValue(mockThread),
      resumeThread: vi.fn().mockReturnValue(mockThread),
    };
    let capturedOpts: CodexOptions | undefined;
    const factory = vi.fn((opts?: CodexOptions) => {
      capturedOpts = opts;
      return mockClient as unknown as Codex;
    });

    // 1. Keyring login: no OPENAI_API_KEY, no CODEX_API_KEY, no auth.json, but codex login status exits 0
    const keyringAdapter = new CodexAdapter({ codexPathOverride: installedCodex }, factory);
    const startHandle = await keyringAdapter.start({
      prompt: 'hi',
      workspace: { workspaceId: 'ws', rootPath: tmpRoot },
      env: {
        PATH: installedBin,
        OPENAI_API_KEY: '',
        CODEX_API_KEY: '',
        CODEX_HOME: noAuthHome,
      },
    });
    await startHandle.sessionId();
    await startHandle.dispose();
    expect(capturedOpts?.codexPathOverride).toBe(installedCodex);

    const resumeHandle = await keyringAdapter.resume({
      sessionId: 'codex-keyring-thread',
      mode: 'resume',
      prompt: 'continue',
      workspace: { workspaceId: 'ws', rootPath: tmpRoot },
      env: {
        PATH: installedBin,
        OPENAI_API_KEY: '',
        CODEX_API_KEY: '',
        CODEX_HOME: noAuthHome,
      },
    });
    await resumeHandle.sessionId();
    await resumeHandle.dispose();
    expect(capturedOpts?.codexPathOverride).toBe(installedCodex);

    // 2. CodexOptions.apiKey counts as signed in even when codex login status exits 1 and no env key or auth.json exists
    const apiKeyAdapter = new CodexAdapter({ apiKey: 'sk-direct-option', codexPathOverride: signedOutCodex }, factory);
    const apiKeyHandle = await apiKeyAdapter.start({
      prompt: 'hi',
      workspace: { workspaceId: 'ws', rootPath: tmpRoot },
      env: {
        PATH: emptyBin,
        OPENAI_API_KEY: '',
        CODEX_API_KEY: '',
        CODEX_HOME: noAuthHome,
      },
    });
    await apiKeyHandle.sessionId();
    await apiKeyHandle.dispose();
    expect(capturedOpts?.apiKey).toBe('sk-direct-option');
    expect(capturedOpts?.codexPathOverride).toBe(signedOutCodex);
  });

  it('Finding 6: MCP Connect skips the app own node_modules/.bin and narrowed filter preserves a developer project-local node_modules/.bin', async () => {
    const repoOwnBin = bundledBin;
    await writeFakeCli(repoOwnBin, 'codex', 0);
    const userProjectBin = path.join(tmpRoot, 'user-project', 'node_modules', '.bin');
    const projectCodex = await writeFakeCli(userProjectBin, 'codex', 0);

    // 1. Narrowed filter: drops app's own node_modules/.bin, keeps developer's project-local node_modules/.bin
    const filtered = getInstalledCliPath(
      { PATH: [repoOwnBin, userProjectBin].join(path.delimiter) },
      emptyBin,
      process.platform,
      false,
    );
    expect(filtered.split(path.delimiter)).not.toContain(repoOwnBin);
    expect(filtered.split(path.delimiter)).toContain(userProjectBin);

    // 2. Terminal resolveLaunch preserves developer's project-local node_modules/.bin/codex
    const projectLaunchEnv: NodeJS.ProcessEnv = { PATH: userProjectBin };
    if (process.platform === 'win32') {
      await fs.writeFile(path.join(userProjectBin, 'pwsh.exe'), 'stub');
    }
    const projectLaunch = resolveLaunch('codex', undefined, projectLaunchEnv, process.platform);
    if (process.platform === 'win32') {
      const encodedIdx = projectLaunch.args.indexOf('-EncodedCommand');
      expect(Buffer.from(projectLaunch.args[encodedIdx + 1]!, 'base64').toString('utf16le')).toContain(projectCodex);
    } else {
      expect(projectLaunch.file).toBe(projectCodex);
    }

    // 3. MCP Connect ignores the app's own node_modules/.bin/codex (even when ahead of installed codex on PATH)
    const mcpHome = path.join(tmpRoot, 'mcp-home');
    await fs.mkdir(mcpHome, { recursive: true });
    const inspectedOwnOnly = await inspectAgentMcp({
      env: { PATH: repoOwnBin },
      home: mcpHome,
      platform: process.platform,
    });
    expect(inspectedOwnOnly.find((a) => a.id === 'codex')?.status).toEqual({ state: 'not-installed' });

    const ranFiles: string[] = [];
    await registerAgentMcp({
      env: { PATH: [repoOwnBin, userProjectBin].join(path.delimiter) },
      home: mcpHome,
      platform: process.platform,
      only: ['codex'],
      run: async (file) => {
        ranFiles.push(file);
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    });
    expect(ranFiles).toEqual([projectCodex]);
  });
});

describe('seq9vp fix round 2', () => {
  it('Astra 1 resolves the pnpm Windows Codex shim to a native launch', () => {
    const bin = 'C:\\Dev & Tools\\npm';
    const target = '%~dp0\\node_modules\\@openai\\codex\\bin\\codex.js';
    const store = `${bin}\\node_modules\\.pnpm\\@openai+codex@0.172.0\\node_modules\\@openai`;
    const native = `${store}\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\bin\\codex.exe`;
    const fs = makeVirtualWinFs({
      [`${bin}\\codex.cmd`]: [
        '@SETLOCAL',
        '@IF EXIST "%~dp0\\node.exe" (',
        `  "%~dp0\\node.exe" "${target}" %*`,
        ') ELSE (',
        '  @SET PATHEXT=%PATHEXT:;.JS;=%',
        `  node "${target}" %*`,
        ')',
        '',
      ].join('\r\n'),
      [target.replace('%~dp0', bin)]: '',
      [native]: '',
    });
    const options = {
      platform: 'win32' as const, arch: 'x64', env: { Path: bin }, augmentPath: false, sdk: true,
      fs: { ...fs, realpathSync: () => `${store}\\codex\\bin\\codex.js` },
    };
    expect(resolveInstalledAgent('codex', options).launch).toEqual({ command: native, args: [], shell: false });
  });

  it.each(['claude', 'codex'] as const)('Astra 1 refuses an unknown Windows batch wrapper for %s SDK sessions even with credentials', (agent) => {
    const bin = 'C:\\Dev & Tools\\npm';
    const fs = makeVirtualWinFs({ [`${bin}\\${agent}.cmd`]: '@echo off\r\nexit /b 0\r\n' });
    const probe = vi.fn(() => ({ status: 0 }));
    const options = {
      platform: 'win32' as const, env: { Path: bin, ANTHROPIC_API_KEY: 'test', OPENAI_API_KEY: 'test' },
      augmentPath: false, fs, requireUsable: true, spawnSyncFn: probe, sdk: true,
    };
    expect(resolveInstalledAgent(agent, options)).toMatchObject({
      executable: null, launch: null, status: { usable: false, message: expect.stringMatching(/Windows batch.*SDK/i) },
    });
    expect(probe).not.toHaveBeenCalled();
  });

  it('Astra 1 gives the Claude SDK the resolved Node command and script as separate arguments', async () => {
    const script = path.join(tmpRoot, 'claude script.js');
    await fs.writeFile(script, '');
    const mockQuery = vi.fn((_options: Parameters<typeof query>[0]) => (async function* () {
      yield { type: 'system', subtype: 'init', session_id: '11111111-1111-1111-1111-111111111111' };
    })());
    const adapter = new ClaudeCodeAdapter(undefined, mockQuery as unknown as typeof query);
    const handle = await adapter.start({
      prompt: 'hi',
      workspace: { workspaceId: 'ws', rootPath: tmpRoot },
      env: { ANTHROPIC_API_KEY: 'test', PATH: path.dirname(process.execPath) },
      nativeOptions: { pathToClaudeCodeExecutable: script, executableArgs: ['--no-warnings'] },
    });
    await handle.sessionId();
    await handle.dispose();
    expect(mockQuery.mock.calls[0]?.[0].options).toMatchObject({
      pathToClaudeCodeExecutable: process.execPath,
      executableArgs: ['--no-warnings', script],
    });
  });

  it('Astra 3 anchors relative override and PATH executables before probing or handing them to ACP', () => {
    const bin = './portable tools';
    const expected = path.posix.resolve(bin, 'claude');
    const fs = {
      statSync: (file: string) => ({ isFile: () => [expected, 'portable tools/claude', './portable tools/claude'].includes(file) }),
      readFileSync: () => '',
    };
    const seen: string[] = [];
    const options = {
      platform: 'linux' as const, augmentPath: false, fs, requireUsable: true,
      spawnSyncFn: (command: string) => {
        seen.push(command);
        return { status: 0, stdout: '{"loggedIn":true}' };
      },
    };
    expect(resolveInstalledAgent('claude', { ...options, env: { PATH: '', CLAUDE_CODE_EXECUTABLE: `${bin}/claude` } }).executable).toBe(expected);
    expect(resolveInstalledAgent('claude', { ...options, env: { PATH: bin } }).executable).toBe(expected);
    expect(seen).toEqual([expected, expected]);
  });

  it.each([
    { inherited: { OPENAI_API_KEY: 'inherited-openai' }, session: {}, expected: 'inherited-openai' },
    { inherited: { CODEX_API_KEY: 'inherited-codex' }, session: {}, expected: 'inherited-codex' },
    { inherited: { OPENAI_API_KEY: 'inherited-openai' }, session: { CODEX_API_KEY: 'session' }, expected: 'session' },
    { inherited: { CODEX_API_KEY: 'inherited-codex' }, session: { OPENAI_API_KEY: 'session' }, explicit: 'constructor', expected: 'constructor' },
  ])('Astra 5 gives the Codex SDK the effective key ($expected)', async ({ inherited, session, explicit, expected }) => {
    const installedCodex = process.platform === 'win32'
      ? path.join(installedBin, 'codex.exe')
      : await writeFakeCli(installedBin, 'codex');
    if (process.platform === 'win32') await fs.writeFile(installedCodex, '');
    vi.stubEnv('OPENAI_API_KEY', inherited.OPENAI_API_KEY);
    vi.stubEnv('CODEX_API_KEY', inherited.CODEX_API_KEY);
    const factory = vi.fn((_options?: CodexOptions) => ({ resumeThread: () => ({}) }) as unknown as Codex);
    try {
      const adapter = new CodexAdapter({ apiKey: explicit, codexPathOverride: installedCodex }, factory);
      const handle = await adapter.resume({
        sessionId: 'codex-key', mode: 'resume', workspace: { workspaceId: 'ws', rootPath: tmpRoot },
        env: { ...session, CODEX_HOME: emptyBin, PATH: emptyBin },
      });
      await handle.dispose();
      expect(factory.mock.calls[0]?.[0]?.apiKey).toBe(expected);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
