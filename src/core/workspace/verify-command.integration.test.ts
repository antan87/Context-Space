import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execa } from 'execa';
import { detectTechStack } from '../../analyzers/tech-stack.js';
import { handoffCommand } from '../../commands/handoff.js';
import { verifyCommand } from '../../commands/verify.js';
import { resolveTestCommand, workspaceTestCommand } from './test-command.js';
import { PRIMARY_HANDOFF_FILE } from '../../utils/constants.js';
import { runDoctor } from '../health/doctor.js';
import { refreshWorkspace } from '../../workspaces/refresh.js';
import { listRepositoryChanges } from '../commits/repository-changes.js';
import { verifyRepo, verifyWorkspace } from './verify.js';
import { loadFeatureConfig, saveFeatureConfig } from './workspace.js';
import type { Feature } from '../../types.js';

describe('workspace verification commands', () => {
  let root: string;
  let repo: string;
  let feature: Feature;
  let oldExitCode: typeof process.exitCode;
  const python = process.platform === 'win32' ? 'python' : 'python3';
  const pytest = `${python} -m pytest -p no:cacheprovider`;
  const git = (...args: string[]) => execa('git', args, { cwd: repo });
  const commands = () => runDoctor(root).then((report) =>
    report.checks.filter((check) => check.category === 'Test Commands').map((check) => check.message));

  beforeEach(async () => {
    oldExitCode = process.exitCode;
    process.exitCode = 0;
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'ctx-verify-command-'));
    repo = path.join(root, 'pantry-api');
    await fs.mkdir(path.join(repo, 'tests'), { recursive: true });
    const bin = path.join(root, 'bin');
    await fs.mkdir(bin);
    vi.stubEnv('PATH', bin + path.delimiter + process.env.PATH);
    await fs.writeFile(path.join(bin, python), [
      '#!/bin/sh',
      'test "$PYTHONDONTWRITEBYTECODE" = 1 || exit 11',
      'test "$*" = "-m pytest -p no:cacheprovider" || exit 12',
      'echo fake pytest passed',
    ].join('\n'), { mode: 0o755 });
    await fs.writeFile(path.join(repo, '.gitignore'), 'ignored/\n');
    await fs.writeFile(path.join(repo, 'pantry.py'), 'items = []\n');
    await fs.writeFile(path.join(repo, 'tests', 'test_pantry.py'), 'from pantry import items\n');
    await fs.writeFile(path.join(repo, 'README.md'), 'Run tests with python3 -m pytest -q\n');
    await fs.writeFile(path.join(repo, 'tracked.pyc'), 'tracked fixture\n');
    await git('init', '-q', '-b', 'main');
    await git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'add', '.');
    await git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'Fixture');
    feature = {
      id: path.basename(root), branchName: 'main', description: 'Verify the pantry API',
      mode: 'in-place', repos: [repo], assistants: ['claude'], workspacePath: root,
      createdAt: new Date().toISOString(),
    };
    await saveFeatureConfig(root, feature);
  });

  afterEach(async () => {
    process.exitCode = oldExitCode;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await fs.rm(root, { force: true, recursive: true });
  });

  it.skipIf(process.platform === 'win32')('recognizes Python from source and tests, then runs the module without bytecode or cache', async () => {
    const stack = await detectTechStack(repo);
    const report = await verifyWorkspace(root);
    expect(stack.languages).toEqual(['python']);
    expect(report.repos[0]).toMatchObject({
      command: pytest, status: 'pass', stdout: 'fake pytest passed',
    });
  });

  it.skipIf(process.platform === 'win32')('shares detected and saved commands across verify, doctor and refreshed instructions', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await refreshWorkspace(root);
    const agents = () => fs.readFile(path.join(root, 'AGENTS.md'), 'utf8');
    const before = await agents();
    const beforeDoctor = await commands();
    const beforeVerify = await verifyWorkspace(root);
    const command = 'node --version';
    await verifyCommand(root, { repo: 'pantry-api', command, save: true });
    const saved = await loadFeatureConfig(root);
    const immediate = await agents();
    await refreshWorkspace(root);
    expect(before).toContain(`| \`${pytest}\` |`);
    expect(beforeDoctor).toEqual([`Test command is "${pytest}" (detected: tests/)`]);
    expect(beforeVerify.repos[0]).toMatchObject({ command: pytest, commandSource: 'detected: tests/' });
    expect(saved).toMatchObject({ repoTestCommands: { 'pantry-api': command } });
    expect(immediate).toContain(`| \`${command}\` |`);
    expect(await agents()).toContain(`| \`${command}\` |`);
    expect(await fs.readFile(path.join(root, 'CLAUDE.md'), 'utf8')).toContain('@AGENTS.md');
    expect(await commands()).toEqual([`Test command is "${command}" (saved for this workspace)`]);
    expect((await verifyWorkspace(root)).repos[0]).toMatchObject({ command, commandSource: 'saved for this workspace' });
    log.mockClear();
    await verifyCommand(root, { repo: 'pantry-api' });
    expect(log.mock.calls.flat().join('\n')).toContain('saved for this workspace');
  });

  it.skipIf(process.platform === 'win32')('reports dirty passing tests consistently with default and explicit commands', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await fs.writeFile(path.join(repo, 'pantry.py'), 'items = [1]\n');
    const outputs = [];
    for (const command of [undefined, 'node --version']) {
      log.mockClear();
      await verifyCommand(root, { command });
      outputs.push(log.mock.calls.flat().join('\n'));
      expect(process.exitCode).toBe(0);
    }
    for (const output of outputs) {
      expect(output).toContain('passed, but the working tree is dirty');
      expect(output).toContain('pantry.py');
      expect(output).not.toContain('failed (exit code 0)');
    }
    log.mockClear();
    await verifyCommand(root, { command: 'node --version', json: true });
    expect(JSON.parse(log.mock.calls[0]![0])).toMatchObject({
      overallStatus: 'pass_dirty', canProgress: false, exitCode: 0,
      progressBlockedReason: expect.stringContaining('--allow-dirty'),
    });
    expect(process.exitCode).toBe(0);
    log.mockClear();
    await verifyCommand(root, { command: 'node --version', json: true, allowDirty: true });
    expect(JSON.parse(log.mock.calls[0]![0])).toMatchObject({ canProgress: true, exitCode: 0 });
  });

  it('preserves command override precedence', async () => {
    const settings = {
      ...feature,
      domainPacks: ['hr'],
      resumption: { testCommand: 'node test.js', verifyCommand: 'node verify.js' },
      repoTestCommands: { 'pantry-api': 'node saved.js' },
    };
    expect(workspaceTestCommand(settings, 'pantry-api', { command: 'node cli.js', tag: 'hr/payroll' }))
      .toEqual({ command: 'node cli.js', source: 'command-line override' });
    expect(workspaceTestCommand(settings, 'pantry-api', { tag: 'hr/payroll' }))
      .toMatchObject({ command: 'npm test -- payroll' });
    expect(workspaceTestCommand(settings, 'pantry-api')).toMatchObject({ command: 'npm test -- hr' });
    settings.domainPacks = [];
    expect(workspaceTestCommand(settings, 'pantry-api')).toMatchObject({ command: 'node verify.js' });
    settings.resumption.verifyCommand = '';
    expect(workspaceTestCommand(settings, 'pantry-api')).toMatchObject({ command: 'node test.js' });
    expect(workspaceTestCommand({ ...settings, resumption: undefined }, 'pantry-api'))
      .toMatchObject({ command: 'node saved.js' });
  });

  it.each([
    { source: 'resumption.testCommand', settings: { resumption: { testCommand: 'node -v' } }, json: false },
    { source: 'resumption.verifyCommand', settings: { resumption: { verifyCommand: 'node -v' } }, json: false },
    { source: 'workspace domain packs', settings: { domainPacks: ['hr'] }, json: true },
  ])('warns when $source takes precedence over a newly saved command', async ({ source, settings, json }) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await saveFeatureConfig(root, { ...feature, ...settings });
    const command = 'node --version';
    await verifyCommand(root, { repo: 'pantry-api', command, save: true, json });
    expect((await loadFeatureConfig(root))?.repoTestCommands).toEqual({ 'pantry-api': command });
    if (json) {
      expect(JSON.parse(log.mock.calls[0]![0])).toMatchObject({
        repos: [{ command, commandSource: 'command-line override' }],
        exitCode: 0,
      });
    }
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(new RegExp(`${source}.*saved command will be used once that source is removed`)),
    );
    await saveFeatureConfig(root, { ...feature, repoTestCommands: { 'pantry-api': command } });
    expect((await verifyWorkspace(root)).repos[0]).toMatchObject({ command, commandSource: 'saved for this workspace' });
  });

  it('uses the same command and source in handoff, doctor, refresh and verify', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await fs.writeFile(path.join(repo, 'package.json'), '{"scripts":{"test":"node --version"}}');
    await git('add', 'package.json');
    await git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'Add npm tests');
    for (const [command, source, settings] of [
      ['npm test', 'detected: package.json', {}],
      ['node --version', 'saved for this workspace', { repoTestCommands: { 'pantry-api': 'node --version' } }],
      ['node -v', 'resumption.testCommand', {
        repoTestCommands: { 'pantry-api': 'node --version' }, resumption: { testCommand: 'node -v' },
      }],
    ] as const) {
      await saveFeatureConfig(root, { ...feature, ...settings });
      await refreshWorkspace(root);
      await handoffCommand(root);
      expect(await fs.readFile(path.join(root, PRIMARY_HANDOFF_FILE), 'utf8'))
        .toContain(`- **pantry-api**: \`${command}\` (${source})\n`);
      expect(await fs.readFile(path.join(root, 'AGENTS.md'), 'utf8')).toContain(`| \`${command}\` |`);
      expect(await commands()).toEqual([`Test command is "${command}" (${source})`]);
      expect((await verifyWorkspace(root)).repos[0]).toMatchObject({ command, commandSource: source, status: 'pass' });
    }
  });

  it('rejects invalid overrides and serializes concurrent saves for different repositories', async () => {
    const other = path.join(root, 'other');
    await fs.mkdir(other);
    await execa('git', ['init', '-q', '-b', 'main'], { cwd: other });
    feature.repos.push(other);
    await saveFeatureConfig(root, feature);
    await expect(verifyCommand(root, { repo: 'pantry-api', command: 'node a | node b', save: true })).rejects.toThrow('shell operators');
    await expect(verifyCommand(root, { repo: 'missing', command: 'node --version', save: true })).rejects.toThrow('found 0');
    expect((await loadFeatureConfig(root))?.repoTestCommands).toBeUndefined();

    await expect(refreshWorkspace(root, {
      saveTestCommand: { repoName: 'other', command: 'node --version' },
    })).rejects.toThrow('The test command was saved. Run ctxspace refresh');
    expect((await loadFeatureConfig(root))?.repoTestCommands).toEqual({ other: 'node --version' });
    await execa('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-qm', 'Fixture'], { cwd: other });

    await Promise.all([
      refreshWorkspace(root, { saveTestCommand: { repoName: 'pantry-api', command: 'node --version' } }),
      refreshWorkspace(root, { saveTestCommand: { repoName: 'other', command: 'git --version' } }),
    ]);
    expect((await loadFeatureConfig(root))?.repoTestCommands).toEqual({ 'pantry-api': 'node --version', other: 'git --version' });
    const agents = await fs.readFile(path.join(root, 'AGENTS.md'), 'utf8');
    expect(agents).toMatch(/\| `pantry-api` .* \| `node --version` \|/);
    expect(agents).toMatch(/\| `other` .* \| `git --version` \|/);
  });

  it('names failed exit codes, missing executables, timeouts and failed proof', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const cases = [
      { command: 'node -e "process.exit(7)"', message: 'exit code 7' },
      // Windows runs the command through cmd.exe, which reports a missing command itself.
      { command: 'missing-ctxspace-test-runner', message: process.platform === 'win32' ? 'is not recognized' : 'ENOENT' },
      { command: 'node -e "setTimeout(() => {}, 8000)"', timeout: '0.2', message: 'timed out' },
      { command: "node -e \"require('node:fs').writeFileSync('pantry.py','edited')\"", message: 'Repository changed while tests were running' },
    ];
    for (const { command, timeout, message } of cases) {
      log.mockClear();
      await verifyCommand(root, { command, timeout });
      expect(log.mock.calls.flat().join('\n')).toContain(message);
      expect(log.mock.calls.flat().join('\n')).not.toContain('failed (exit code 0)');
      expect(process.exitCode).toBe(1);
    }
    log.mockClear();
    await verifyCommand(root, { command: 'node -e "process.exit(7)"', json: true });
    expect(JSON.parse(log.mock.calls[0]![0])).toMatchObject({ canProgress: false, exitCode: 1 });
    expect(process.exitCode).toBe(1);
  });

  it('skips repositories without a command and does not infer Python from a tests directory alone', async () => {
    await fs.rm(path.join(repo, 'pantry.py'));
    await fs.rm(path.join(repo, 'tests', 'test_pantry.py'));
    expect(await resolveTestCommand(repo)).toBeNull();
    expect((await verifyWorkspace(root)).repos[0]).toMatchObject({ status: 'no-tests' });
    expect(await commands()).toEqual(['no test command found']);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await verifyCommand(root);
    expect(log.mock.calls.flat().join('\n')).toContain('no test command found');
    expect(process.exitCode).toBe(0);
  });

  it.each([
    ['TypeScript with no test script', {
      'package.json': '{"scripts":{"build":"tsc"}}',
      'tsconfig.json': '{}',
      'src/a.ts': 'export const a = 1;',
    }],
    ['TypeScript with a package only in web/', {
      'web/package.json': '{"scripts":{"test":"node --version"}}',
      'web/src/a.ts': 'export const a = 1;',
    }],
    ['Python in a subfolder with no root markers', {
      'api/requirements.txt': 'pytest\n',
      'api/pantry.py': 'items = []\n',
      'api/tests/test_pantry.py': 'from pantry import items\n',
    }],
  ])('skips %s across verify, doctor and the generated table', async (_name, files) => {
    await fs.rm(path.join(repo, 'pantry.py'));
    await fs.rm(path.join(repo, 'tests'), { recursive: true });
    for (const [file, content] of Object.entries(files)) {
      const target = path.join(repo, file);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, content);
    }
    await git('add', '-A');
    await git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'Replace fixture');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await refreshWorkspace(root);
    log.mockClear();
    await verifyCommand(root, { json: true });
    expect(JSON.parse(log.mock.calls[0]![0])).toMatchObject({
      overallStatus: 'no-tests', canProgress: true, exitCode: 0,
      repos: [{ status: 'no-tests', command: 'none' }],
    });
    expect(process.exitCode).toBe(0);
    expect(await commands()).toEqual(['no test command found']);
    expect(await fs.readFile(path.join(root, 'AGENTS.md'), 'utf8')).toMatch(/\| `pantry-api` .* \| no test command found \|/);
    await handoffCommand(root);
    expect(await fs.readFile(path.join(root, PRIMARY_HANDOFF_FILE), 'utf8'))
      .toContain('- **pantry-api**: no test command found\n');
  });

  it.each(['pytest.ini', 'pyproject.toml', 'setup.cfg', 'requirements-dev.txt', 'conftest.py'])(
    'detects Python using %s and source outside the tests directory', async (marker) => {
      await fs.rm(path.join(repo, 'tests'), { recursive: true });
      await fs.mkdir(path.join(repo, 'pantry'));
      await fs.rename(path.join(repo, 'pantry.py'), path.join(repo, 'pantry', 'items.py'));
      await fs.writeFile(path.join(repo, marker), '');
      expect((await detectTechStack(repo)).languages).toContain('python');
      expect(await resolveTestCommand(repo)).toMatchObject({ command: pytest, source: `detected: ${marker}` });
    },
  );

  it('ignores only untracked Python bytecode and Gitignored files in verify and Review', async () => {
    const command = 'node -e "require(\'node:fs\').writeFileSync(\'during.pyc\', \'generated\')"';
    await fs.mkdir(path.join(repo, '__pycache__'));
    await fs.mkdir(path.join(repo, 'ignored'));
    await fs.writeFile(path.join(repo, '__pycache__', 'pantry.pyc'), 'generated');
    await fs.writeFile(path.join(repo, 'ignored', 'pantry.py'), 'ignored');
    const first = await verifyRepo(repo, 'pantry-api', { command });
    expect(first).toMatchObject({ status: 'pass', clean: true, contentTree: (await git('rev-parse', 'HEAD^{tree}')).stdout });
    const before = await listRepositoryChanges(repo);
    await fs.writeFile(path.join(repo, 'tracked.pyc'), 'edited\n');
    const second = await verifyRepo(repo, 'pantry-api', { command });
    const review = await listRepositoryChanges(repo);
    expect(before).toEqual([]);
    expect(second).toMatchObject({ status: 'pass_dirty', dirtyFiles: ['tracked.pyc'] });
    expect(review.map((file) => file.file)).toEqual(['tracked.pyc']);
    expect((await listRepositoryChanges(repo, true)).map((file) => file.file).sort()).toEqual([
      '.gitignore', 'README.md', 'pantry.py', 'tests/test_pantry.py', 'tracked.pyc',
    ]);
  });
});
