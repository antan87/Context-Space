import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execa } from 'execa';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { countLines, listRepoFiles, parseLastCommit, parseLsFiles, readFileFacts } from './go-to-file.js';

describe('go to file helpers', () => {
  it('splits git ls-files -z output', () => {
    expect(parseLsFiles('a.ts\0dir/b c.ts\0')).toEqual(['a.ts', 'dir/b c.ts']);
    expect(parseLsFiles('')).toEqual([]);
  });

  it('reads the last commit line', () => {
    expect(parseLastCommit('18a6a4d0\x1f2026-12-19T10:28:00+01:00\x1fA link to a line opens the Code window there\n'))
      .toEqual({ sha: '18a6a4d0', at: '2026-12-19T10:28:00+01:00', subject: 'A link to a line opens the Code window there' });
    expect(parseLastCommit('')).toBeUndefined();
  });

  it('counts lines as an editor shows them, and none for a binary file', () => {
    expect(countLines(Buffer.from(''))).toBe(0);
    expect(countLines(Buffer.from('one'))).toBe(1);
    expect(countLines(Buffer.from('one\ntwo\n'))).toBe(2);
    expect(countLines(Buffer.from('one\ntwo'))).toBe(2);
    expect(countLines(Buffer.from([0x89, 0x50, 0x00, 0x0a]))).toBeUndefined();
  });
});

describe('a real repository', () => {
  let root: string;
  let ws: string;
  beforeAll(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'go-to-file-')));
    ws = path.join(root, 'ws');
    const repo = path.join(ws, 'app');
    await fs.mkdir(path.join(repo, 'src'), { recursive: true });
    const git = (...args: string[]) => execa('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo });
    await git('init', '-q');
    await fs.writeFile(path.join(repo, 'src', 'a.ts'), 'export const a = 1;\nexport const b = 2;\n');
    await fs.writeFile(path.join(repo, '.gitignore'), 'build/\n');
    await git('add', '.');
    await git('commit', '-q', '-m', 'Add a');
    await fs.writeFile(path.join(repo, 'src', 'new.ts'), 'x');
    await fs.mkdir(path.join(repo, 'build'));
    await fs.writeFile(path.join(repo, 'build', 'out.js'), 'ignored');
    await fs.writeFile(path.join(ws, 'contextspace.json'), JSON.stringify({ name: 'ws', branchName: 'ws', repos: [repo] }));
  });
  afterAll(async () => { await fs.rm(root, { recursive: true, force: true }); });

  it('lists tracked and new files, not ignored ones', async () => {
    const list = await listRepoFiles(ws);
    expect(list.files.map((f) => `${f.repo}:${f.path}`).sort()).toEqual(['app:.gitignore', 'app:src/a.ts', 'app:src/new.ts']);
    expect(list.truncated).toBe(false);
    expect((await listRepoFiles(ws, 2)).truncated).toBe(true);
  });

  it('gives the last commit and the lines of a file, and only lines for a new one', async () => {
    const [a, fresh] = await readFileFacts(ws, 'app', ['src/a.ts', 'src/new.ts']);
    expect(a).toMatchObject({ path: 'src/a.ts', lines: 2, commit: { subject: 'Add a' } });
    expect(fresh).toEqual({ path: 'src/new.ts', lines: 1 });
  });

  it('refuses a path outside the repository, and an unknown repository', async () => {
    await expect(readFileFacts(ws, 'app', ['../contextspace.json'])).rejects.toThrow('is not a file of app');
    await expect(readFileFacts(ws, 'nope', ['a.ts'])).rejects.toMatchObject({ status: 404 });
  });

  it('takes a name with [ ] as that file, and counts nothing behind a link that leads out of the repository', async () => {
    const repo = path.join(ws, 'app');
    await fs.writeFile(path.join(repo, '[a].ts'), 'one\n');
    await fs.mkdir(path.join(root, 'outside'));
    await fs.writeFile(path.join(root, 'outside', 'private.txt'), 'a\nb\nc\n');
    await fs.symlink(path.join(root, 'outside'), path.join(repo, 'link'));
    await execa('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'Touch'], { cwd: repo });
    await fs.writeFile(path.join(repo, 'a.ts'), 'x\n');
    await execa('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'add', 'a.ts'], { cwd: repo });
    await execa('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'Add a.ts'], { cwd: repo });
    const [bracket, linked] = await readFileFacts(ws, 'app', ['[a].ts', 'link/private.txt']);
    expect(bracket).toEqual({ path: '[a].ts', lines: 1 });
    expect(linked).toEqual({ path: 'link/private.txt' });
  });

  it.skipIf(process.platform === 'win32')('answers at once for a named pipe, without waiting for a writer', async () => {
    const repo = path.join(ws, 'app');
    await execa('mkfifo', [path.join(repo, 'pipe')]);
    const [pipe] = await readFileFacts(ws, 'app', ['pipe']);
    expect(pipe).toEqual({ path: 'pipe' });
  }, 5000);
});
