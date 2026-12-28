import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join, win32 } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { resolveDirectExecutable } from '../../harnesses/cliAvailability.js';
import { CHAT_HARNESSES, isConversationAgent } from './catalogue.js';
import { findBridged, runProbe } from './launch.js';

let home: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'acp-launch-'));
});

afterEach(async () => {
  await rm(home, { force: true, recursive: true });
});

it('finds installed CLIs, skips bundled shims and optionally checks sign-in', async () => {
  const bin = join(home, 'bin');
  const app = join(home, 'app');
  const bundled = join(app, 'node_modules', '.bin');
  await mkdir(bin);
  await mkdir(bundled, { recursive: true });
  const suffix = process.platform === 'win32' ? '.cmd' : '';
  const command = (exit: number, output = '') => suffix
    ? `@echo off\r\n${output ? `echo ${output}\r\n` : ''}exit /b ${exit}\r\n`
    : `#!/bin/sh\n${output ? `echo '${output}'\n` : ''}exit ${exit}\n`;
  const claude = join(bin, 'claude' + suffix);
  const codex = join(bin, 'codex' + suffix);
  await writeFile(claude, command(0, '{"loggedIn":true}'), { mode: 0o700 });
  await writeFile(codex, command(0), { mode: 0o700 });
  await writeFile(join(bundled, 'codex' + suffix), command(0), { mode: 0o700 });
  const ctx = { env: { PATH: [bundled, bin].join(delimiter) }, home, appRoots: [app], augmentPath: false };
  await expect(CHAT_HARNESSES.claude.find(ctx, true)).resolves.toMatchObject({
    ok: true, launch: { command: process.execPath, env: { CLAUDE_CODE_EXECUTABLE: claude, PATH: bin } },
  });
  await expect(CHAT_HARNESSES.codex.find(ctx, true)).resolves.toMatchObject({
    ok: true, launch: { command: process.execPath, env: { CODEX_PATH: codex, PATH: bin } },
  });
  await writeFile(codex, command(1));
  await expect(CHAT_HARNESSES.codex.find(ctx, false)).resolves.toMatchObject({ ok: true });
  await expect(CHAT_HARNESSES.codex.find(ctx, true)).resolves.toMatchObject({
    ok: false, failure: {
      issue: 'signed-out', message: expect.stringMatching(/codex login/i), recoveryCommand: 'codex login',
    },
  });
  await rm(codex);
  await expect(CHAT_HARNESSES.codex.find(ctx, true)).resolves.toMatchObject({
    ok: false, failure: { issue: 'missing-cli', message: expect.stringMatching(/Install Codex/i) },
  });
  await writeFile(claude, command(1, '{"loggedIn":false}'));
  await expect(CHAT_HARNESSES.claude.find(ctx, true)).resolves.toMatchObject({
    ok: false, failure: {
      issue: 'signed-out', message: expect.stringMatching(/claude \/login/i), recoveryCommand: 'claude auth login',
    },
  });
  await rm(claude);
  await expect(CHAT_HARNESSES.claude.find(ctx, true)).resolves.toMatchObject({
    ok: false, failure: { issue: 'missing-cli', message: expect.stringMatching(/Install Claude Code/i) },
  });
});

it('preserves the bridge resolution diagnosis without exposing local paths', async () => {
  const bridgeEntry = () => {
    throw Object.assign(new Error('Cannot find module /private/app/bridge.js'), { code: 'MODULE_NOT_FOUND' });
  };
  await expect(findBridged('codex', 'CODEX_PATH', bridgeEntry, {
    resolveInstalled: () => ({
      executable: 'fixture', launch: { command: 'fixture', args: [], shell: false },
      path: '', status: { usable: true },
    }),
  })).resolves.toMatchObject({
    ok: false, failure: {
      issue: 'probe-failed',
      message: 'The ACP bridge is missing from the ContextSpace installation (MODULE_NOT_FOUND). Reinstall ContextSpace, then try again.',
    },
  });
});

it('honors executable overrides and bypasses sign-in probes for existing auth env', async () => {
  const executable = join(home, process.platform === 'win32' ? 'custom.exe' : 'custom');
  await writeFile(executable, '', { mode: 0o700 });
  const probe = vi.fn();
  const lookup = { home, augmentPath: false, probe };
  const clauses = [
    { agent: 'claude', executableVar: 'CLAUDE_CODE_EXECUTABLE', auth: 'ANTHROPIC_AUTH_TOKEN' },
    { agent: 'codex', executableVar: 'CODEX_PATH', auth: 'CODEX_API_KEY' },
  ] as const;
  for (const { agent, executableVar, auth } of clauses) {
    await expect(CHAT_HARNESSES[agent].find({
      ...lookup, env: { [executableVar]: executable, [auth]: 'fixture' },
    }, true)).resolves.toMatchObject({ ok: true, launch: { env: { [executableVar]: executable } } });
  }
  expect(probe).not.toHaveBeenCalled();
});

it('keeps the Windows shim and its Node interpreter for probes, then resolves the bridge', async () => {
  const bin = 'C:\\tools';
  const shim = win32.join(bin, 'claude.cmd');
  const script = win32.join(bin, 'node_modules', 'claude', 'cli.js');
  const node = win32.join(bin, 'node.exe');
  const files = new Set([shim, script, node]);
  const probe = vi.fn(async () => ({ exitCode: 0, stdout: '{"loggedIn":true}' }));
  const fs = {
    statSync: (file: string) => ({ isFile: () => files.has(file) }),
    readFileSync: () => '"%dp0%\\node_modules\\claude\\cli.js" %*\r\n',
  };
  await expect(CHAT_HARNESSES.claude.find({
    platform: 'win32', augmentPath: false, env: { path: bin, PATHEXT: '.EXE;.CMD' },
    fs, probe, bridgeArgs: ['bridge-fixture.js'],
  }, true)).resolves.toMatchObject({
    ok: true, launch: {
      command: process.execPath, args: ['bridge-fixture.js'], shell: false,
      env: { PATH: bin, Path: bin, CLAUDE_CODE_EXECUTABLE: script },
    },
  });
  expect(probe).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    command: node, args: [script], shell: false,
  }), ['auth', 'status', '--json']);
});

it('uses Electron in Node mode for the bridge', async () => {
  const versions = Object.getOwnPropertyDescriptor(process, 'versions')!;
  Object.defineProperty(process, 'versions', { ...versions, value: { ...process.versions, electron: 'fixture' } });
  try {
    await expect(CHAT_HARNESSES.codex.find({
      resolveInstalled: () => ({
        executable: 'fixture', launch: { command: 'fixture', args: [], shell: false },
        path: '', status: { usable: true },
      }),
      bridgeArgs: ['bridge-fixture.js'],
    }, false)).resolves.toMatchObject({ ok: true, launch: { env: { ELECTRON_RUN_AS_NODE: '1' } } });
  } finally {
    Object.defineProperty(process, 'versions', versions);
  }
});

it('can resolve a direct executable without widening the installed-agent resolver', async () => {
  const binary = 'direct-agent';
  const executable = join(home, process.platform === 'win32' ? binary + '.exe' : binary);
  await writeFile(executable, '', { mode: 0o700 });
  expect(resolveDirectExecutable(binary, {
    env: { PATH: home, PATHEXT: '.EXE' }, augmentPath: false,
  })).toEqual({ path: home, launch: { command: executable, args: [], shell: false } });
  expect(isConversationAgent('antigravity')).toBe(true);
  expect(isConversationAgent('toString')).toBe(false);
});

it('coalesces concurrent runProbe calls into a single subprocess execution', async () => {
  const counterFile = join(home, 'probe-count.log');
  const script = join(home, 'slow-probe.js');
  await writeFile(
    script,
    `const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(counterFile)}, '1\\n');
setTimeout(() => { process.stdout.write('ok'); }, 150);
`,
  );
  const launch = { command: process.execPath, args: [script], shell: false, env: { PATH: process.env.PATH ?? '' } };
  const [first, second] = await Promise.all([runProbe(launch, ['--check']), runProbe(launch, ['--check'])]);
  expect(first).toMatchObject({ exitCode: 0, stdout: 'ok' });
  expect(second).toMatchObject({ exitCode: 0, stdout: 'ok' });
  const { readFile } = await import('node:fs/promises');
  const lines = (await readFile(counterFile, 'utf8')).split('\n').filter(Boolean);
  expect(lines).toHaveLength(1);
});

it.skipIf(process.platform === 'win32')(
  'kills a hung runProbe subprocess tree on timeout',
  async () => {
    const pidFile = join(home, 'grandchild.pid');
    const grandchildCode = `
      const fs = require('node:fs');
      process.on('SIGTERM', () => {});
      fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
      setInterval(() => {}, 1000);
    `;
    const parentCode = `
      const { spawn } = require('node:child_process');
      process.on('SIGTERM', () => {});
      spawn(process.execPath, ['-e', ${JSON.stringify(grandchildCode)}], { stdio: ['ignore', 'inherit', 'inherit'] });
      setInterval(() => {}, 1000);
    `;
    const result = await runProbe(
      { command: process.execPath, args: ['-e', parentCode], shell: false, env: { PATH: process.env.PATH ?? '' } },
      [],
    );
    expect(result.exitCode).toBeNull();
    expect(result.error).toMatch(/timed out/i);

    const { readFile } = await import('node:fs/promises');
    const grandchildPid = Number((await readFile(pidFile, 'utf8')).trim());
    const deadline = Date.now() + 1_000;
    let alive = true;
    while (alive && Date.now() < deadline) {
      try {
        process.kill(grandchildPid, 0);
        if (process.platform === 'linux') {
          try {
            const stat = await readFile(`/proc/${grandchildPid}/stat`, 'utf8');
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
  },
  10_000,
);
