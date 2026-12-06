import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execa } from 'execa';

const cliEntry = path.resolve(__dirname, '..', 'index.ts');

describe('ctxspace create / add-repo / quick / --help CLI integration', () => {
  let loaderDir: string;
  let loaderUrl: string;
  let root: string;
  let userHome: string;
  let homeDir: string;
  let devDir: string;
  let workspacesDir: string;

  beforeAll(async () => {
    // Run the live TypeScript CLI entrypoint via Node 24's built-in transform-types +
    // module.registerHooks so tests never depend on (or accidentally test) a stale dist/index.js.
    loaderDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cs-ts-loader-'));
    const loaderPath = path.join(loaderDir, 'ts-js-hook.mjs');
    await fs.writeFile(
      loaderPath,
      [
        "import { registerHooks } from 'node:module';",
        "import { existsSync } from 'node:fs';",
        "import { fileURLToPath, pathToFileURL } from 'node:url';",
        "import path from 'node:path';",
        'registerHooks({',
        '  resolve(specifier, context, nextResolve) {',
        "    if ((specifier.startsWith('./') || specifier.startsWith('../')) && specifier.endsWith('.js') && context.parentURL?.startsWith('file:')) {",
        '      const parentDir = path.dirname(fileURLToPath(context.parentURL));',
        "      const tsCandidate = path.resolve(parentDir, specifier.slice(0, -3) + '.ts');",
        '      if (existsSync(tsCandidate)) {',
        '        return { url: pathToFileURL(tsCandidate).href, shortCircuit: true };',
        '      }',
        '    }',
        '    return nextResolve(specifier, context);',
        '  },',
        '});',
      ].join('\n'),
      'utf8',
    );
    loaderUrl = pathToFileURL(loaderPath).href;
  });

  afterAll(async () => {
    if (loaderDir) {
      await fs.rm(loaderDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  function nodeCliArgs(args: string[]): string[] {
    return ['--no-warnings', '--experimental-transform-types', '--import', loaderUrl, cliEntry, ...args];
  }

  async function initCommittedRepo(name: string): Promise<string> {
    const repoPath = path.join(devDir, name);
    await fs.mkdir(repoPath, { recursive: true });
    await execa('git', ['init', '-b', 'main'], { cwd: repoPath });
    await execa('git', ['config', 'user.name', 'Test User'], { cwd: repoPath });
    await execa('git', ['config', 'user.email', 'test@example.com'], { cwd: repoPath });
    await fs.writeFile(path.join(repoPath, 'README.md'), `# ${name}\n`, 'utf8');
    await execa('git', ['add', 'README.md'], { cwd: repoPath });
    await execa('git', ['commit', '-m', 'Initial commit'], { cwd: repoPath });
    return repoPath;
  }

  function cliEnv(): NodeJS.ProcessEnv {
    return {
      ...process.env,
      HOME: userHome,
      USERPROFILE: userHome,
      CONTEXTSPACE_HOME: homeDir,
      NEXUSFLOW_HOME: homeDir,
      PM2_HOME: path.join(os.tmpdir(), 'cs-cli-it-pm2'),
      NO_COLOR: '1',
      FORCE_COLOR: '0',
    };
  }

  beforeEach(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cs-create-cli-')));
    userHome = path.join(root, 'user-home');
    homeDir = path.join(root, 'cs-home');
    devDir = path.join(root, 'dev');
    workspacesDir = path.join(root, 'workspaces');
    await fs.mkdir(userHome, { recursive: true });
    await fs.mkdir(homeDir, { recursive: true });
    await fs.mkdir(devDir, { recursive: true });
    await fs.mkdir(workspacesDir, { recursive: true });
    await fs.writeFile(
      path.join(homeDir, 'config.json'),
      JSON.stringify({
        version: '1.0',
        devDir,
        workspacesDir,
        defaultAssistant: 'claude',
        scanDepth: 2,
        plugins: [],
      }),
      'utf8',
    );
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('prints a short Start here guide at the top of ctxspace --help without repeating it on subcommands', async () => {
    const topHelp = await execa(process.execPath, nodeCliArgs(['--help']), { cwd: root, env: cliEnv(), reject: false });
    expect(topHelp.exitCode).toBe(0);
    expect(topHelp.stdout).toContain('Start here:');
    expect(topHelp.stdout).toContain('ctxspace create --branch <name> --yes');
    expect(topHelp.stdout).toContain('ctxspace dashboard');
    expect(topHelp.stdout.indexOf('Start here:')).toBeLessThan(topHelp.stdout.indexOf('Commands:'));

    const subHelp = await execa(process.execPath, nodeCliArgs(['status', '--help']), { cwd: root, env: cliEnv(), reject: false });
    expect(subHelp.exitCode).toBe(0);
    expect(subHelp.stdout).not.toContain('Start here:');
  });

  it('exits non-zero with flag guidance when create or add-repo is invoked without a TTY (never Cancelled exit 0)', async () => {
    const createRes = await execa(process.execPath, nodeCliArgs(['create']), {
      cwd: root,
      env: cliEnv(),
      input: '',
      reject: false,
    });
    expect(createRes.exitCode).toBe(1);
    const createCombined = `${createRes.stdout}\n${createRes.stderr}`;
    expect(createCombined).toContain('TTY');
    expect(createCombined).toContain('--branch');
    expect(createCombined).not.toContain('Cancelled.');

    const addRepoRes = await execa(process.execPath, nodeCliArgs(['add-repo']), {
      cwd: root,
      env: cliEnv(),
      input: '',
      reject: false,
    });
    expect(addRepoRes.exitCode).toBe(1);
    expect(`${addRepoRes.stdout}\n${addRepoRes.stderr}`).toContain('TTY');
  });

  it('exits 1 immediately without spinning in a real 0x0 PTY (POSIX)', async () => {
    if (process.platform === 'win32') return;
    const pyCheck = await execa('python3', ['--version'], { reject: false });
    if (pyCheck.exitCode !== 0) return;

    const pyScript = [
      'import os, pty, fcntl, struct, termios, subprocess, select, sys, time',
      'master, slave = pty.openpty()',
      'fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 0, 0, 0, 0))',
      'proc = subprocess.Popen(sys.argv[1:], stdin=slave, stdout=slave, stderr=slave, close_fds=True)',
      'os.close(slave)',
      'chunks = []',
      't0 = time.monotonic()',
      'while True:',
      '    r, _, _ = select.select([master], [], [], 0.1)',
      '    if r:',
      '        try:',
      '            data = os.read(master, 4096)',
      '            if not data: break',
      '            chunks.append(data)',
      '        except OSError: break',
      '    if proc.poll() is not None and not r: break',
      '    if time.monotonic() - t0 > 5:',
      '        proc.kill()',
      '        sys.exit(99)',
      'os.close(master)',
      'sys.stdout.write(b"".join(chunks).decode("utf-8", "replace"))',
      'sys.exit(proc.wait())',
    ].join('\n');

    const ptyRes = await execa(
      'python3',
      ['-c', pyScript, process.execPath, ...nodeCliArgs(['create'])],
      {
        cwd: root,
        env: cliEnv(),
        timeout: 15_000,
        reject: false,
      },
    );
    expect(ptyRes.exitCode).toBe(1);
    expect(ptyRes.stdout).toContain('0x0 terminal');
  });

  it('supports quick --branch --strategy none --yes and rejects non-git directories or nested repo subdirs', async () => {
    const quickRes = await execa(
      process.execPath,
      nodeCliArgs(['quick', '--branch', 'quick-notes', '--strategy', 'none', '--assistants', 'claude', '--yes']),
      { cwd: root, env: cliEnv(), input: '', reject: false },
    );
    expect(quickRes.exitCode, quickRes.stderr || quickRes.stdout).toBe(0);
    const quickAgents = await fs.readFile(path.join(workspacesDir, 'quick-notes', 'AGENTS.md'), 'utf8');
    expect(quickAgents).toContain('no repositories yet');

    const plainDir = path.join(devDir, 'plain-folder');
    await fs.mkdir(plainDir, { recursive: true });
    const plainRes = await execa(
      process.execPath,
      nodeCliArgs(['create', '--branch', 'feat/bad-plain', '--repos', 'plain-folder', '--assistants', 'claude', '--yes']),
      { cwd: root, env: cliEnv(), input: '', reject: false },
    );
    expect(plainRes.exitCode).toBe(1);
    expect(`${plainRes.stdout}\n${plainRes.stderr}`).toMatch(/not a git repository/i);

    const repo = await initCommittedRepo('ledger-api');
    const subDir = path.join(repo, 'packages', 'sub');
    await fs.mkdir(subDir, { recursive: true });
    const subRes = await execa(
      process.execPath,
      nodeCliArgs(['create', '--branch', 'feat/bad-sub', '--repos', subDir, '--assistants', 'claude', '--yes']),
      { cwd: root, env: cliEnv(), input: '', reject: false },
    );
    expect(subRes.exitCode).toBe(1);
    expect(`${subRes.stdout}\n${subRes.stderr}`).toMatch(/inside another git repository/i);
  });

  it('creates a repo-less workspace with --yes and later adds a repository by name with add-repo', async () => {
    await initCommittedRepo('ledger-sdk');

    const createRes = await execa(
      process.execPath,
      nodeCliArgs([
        'create',
        '--branch', 'feat/no-repo-start',
        '--description', 'Think through billing before touching code',
        '--assistants', 'claude',
        '--strategy', 'none',
        '--yes',
      ]),
      { cwd: root, env: cliEnv(), input: '', reject: false },
    );
    expect(createRes.exitCode, createRes.stderr || createRes.stdout).toBe(0);

    const wsPath = path.join(workspacesDir, 'feat', 'no-repo-start');
    const agentsBefore = await fs.readFile(path.join(wsPath, 'AGENTS.md'), 'utf8');
    expect(agentsBefore).toContain('no repositories yet');
    expect(agentsBefore).toContain('list_available_repos');
    expect(agentsBefore).toContain('ctxspace add-repo');

    const addRes = await execa(
      process.execPath,
      nodeCliArgs(['add-repo', 'ledger-sdk', wsPath]),
      { cwd: root, env: cliEnv(), input: '', reject: false },
    );
    expect(addRes.exitCode, addRes.stderr || addRes.stdout).toBe(0);

    const agentsAfter = await fs.readFile(path.join(wsPath, 'AGENTS.md'), 'utf8');
    expect(agentsAfter).toContain('`ledger-sdk`');
    expect(agentsAfter).not.toContain('no repositories yet');
  });
});
