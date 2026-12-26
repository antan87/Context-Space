import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { AcpCliAdapter, type AcpConnection } from '../AcpCliAdapter.js';
import { CHAT_HARNESSES } from './catalogue.js';
import {
  clearCliStatusCache,
  detectClaudeCliStatus,
  detectCodexCliStatus,
  findExecutable,
  formatInstalledAgentError,
  getInstalledCliPath,
  resolveInstalledAgent,
  resolveInstalledAgentAsync,
  setAppRootsForTests,
} from '../../harnesses/cliAvailability.js';
import { inspectAgentMcp, registerAgentMcp } from '../../core/app/agent-mcp.js';
import { resolveLaunch } from '../../terminal/targets.js';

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

async function writeFakeNativeCli(dir: string, name: string, status = 0, stdout = ''): Promise<string> {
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
  clearCliStatusCache();
  nativeProbeResults.clear();
  vi.unstubAllEnvs();
  setAppRootsForTests(null);
  await fs.rm(tmpRoot, { recursive: true, force: true });
});

describe('ACP and shared executable lookup', () => {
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

  it('detectClaudeCliStatus and detectCodexCliStatus ignore node_modules/.bin even when env is supplied', async () => {
    await writeFakeCli(bundledBin, 'claude', 0, '{"loggedIn":true}');
    await writeFakeCli(bundledBin, 'codex', 0);

    const claudeStatus = await detectClaudeCliStatus({ env: { PATH: bundledBin, ANTHROPIC_API_KEY: 'sk-ant-test' } });
    expect(claudeStatus.usable).toBe(false);
    expect(claudeStatus.message).toMatch(/Install Claude Code/i);

    const codexStatus = await detectCodexCliStatus({ env: { PATH: bundledBin, OPENAI_API_KEY: 'sk-openai-test' } });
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
  it('Finding 1: Windows npm shim layout prefers .exe then .cmd/.bat (never extensionless sh shim), resolves Claude JS entry & Codex native .exe, and runs auth probes with the same launch', async () => {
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
    const claudeResolved = await resolveInstalledAgentAsync('claude', {
      env: winEnv,
      platform: 'win32',
      arch: 'x64',
      augmentPath: false,
      requireUsable: true,
      fs: winFs,
      probeFn: async (cmd, args, opts) => {
        claudeProbeCalls.push({ cmd, args, shell: opts.shell });
        return { exitCode: 0, stdout: '{"loggedIn":true}', stderr: '' };
      },
    });
    expect(claudeResolved.executable).toBe(claudeJs);
    expect(claudeResolved.launch).toEqual({ command: nodeExe, args: [claudeJs], shell: false });
    expect(claudeResolved.status.usable).toBe(true);
    expect(claudeProbeCalls).toEqual([{ cmd: nodeExe, args: [claudeJs, 'auth', 'status', '--json'], shell: false }]);

    // 3. Codex npm shim resolves through @openai/codex to the real codex.exe binary (no shell)
    const codexProbeCalls: Array<{ cmd: string; args: string[]; shell?: boolean }> = [];
    const codexResolved = await resolveInstalledAgentAsync('codex', {
      env: winEnv,
      platform: 'win32',
      arch: 'x64',
      augmentPath: false,
      requireUsable: true,
      fs: winFs,
      probeFn: async (cmd, args, opts) => {
        codexProbeCalls.push({ cmd, args, shell: opts.shell });
        return { exitCode: 0, stdout: 'Logged in', stderr: '' };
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

  it('Finding 4: ACP executable overrides outside PATH win and drive auth probes', async () => {
    const customDir = path.join(tmpRoot, 'outside-path');
    const customClaude = await writeFakeNativeCli(customDir, 'claude', 0, '{"loggedIn":true}');
    const customCodex = await writeFakeNativeCli(customDir, 'codex', 0);
    const otherSignedOutClaude = await writeFakeNativeCli(installedBin, 'claude', 1, '{"loggedIn":false}');
    const otherSignedOutCodex = await writeFakeNativeCli(installedBin, 'codex', 1);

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

  it.each(['claude', 'codex'] as const)('Astra 1 refuses an unknown Windows batch wrapper for %s SDK sessions even with credentials', async (agent) => {
    const bin = 'C:\\Dev & Tools\\npm';
    const fs = makeVirtualWinFs({ [`${bin}\\${agent}.cmd`]: '@echo off\r\nexit /b 0\r\n' });
    const probe = vi.fn(async () => ({ exitCode: 0, stdout: '', stderr: '' }));
    const options = {
      platform: 'win32' as const, env: { Path: bin, ANTHROPIC_API_KEY: 'test', OPENAI_API_KEY: 'test' },
      augmentPath: false, fs, requireUsable: true, probeFn: probe, sdk: true,
    };
    expect(await resolveInstalledAgentAsync(agent, options)).toMatchObject({
      executable: null, launch: null, status: { usable: false, message: expect.stringMatching(/Windows batch.*SDK/i) },
    });
    expect(probe).not.toHaveBeenCalled();
  });

  it('Astra 3 anchors relative override and PATH executables before probing or handing them to ACP', async () => {
    const bin = './portable tools';
    const expected = path.posix.resolve(bin, 'claude');
    const fs = {
      statSync: (file: string) => ({ isFile: () => [expected, 'portable tools/claude', './portable tools/claude'].includes(file) }),
      readFileSync: () => '',
    };
    const seen: string[] = [];
    const options = {
      platform: 'linux' as const, augmentPath: false, fs, requireUsable: true,
      probeFn: async (command: string) => {
        seen.push(command);
        return { exitCode: 0, stdout: '{"loggedIn":true}', stderr: '' };
      },
    };
    expect((await resolveInstalledAgentAsync('claude', { ...options, env: { PATH: '', CLAUDE_CODE_EXECUTABLE: `${bin}/claude` } })).executable).toBe(expected);
    expect((await resolveInstalledAgentAsync('claude', { ...options, env: { PATH: bin } })).executable).toBe(expected);
    expect(seen).toEqual([expected, expected]);
  });
});
