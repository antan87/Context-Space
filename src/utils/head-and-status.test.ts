import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execa } from 'execa';

import { HEAD_AND_STATUS_ARGS, parseHeadAndStatus, parsePorcelainZ } from './multi-git.js';

/** Real Git, because the point is that one command says the same as the two it replaces. */
describe('one git status for the commit and the changed files', () => {
  let repo: string;
  const git = async (...args: string[]) => (await execa('git', args, { cwd: repo })).stdout;
  const write = (file: string, text: string) => fs.writeFile(path.join(repo, file), text);
  const both = async () => parseHeadAndStatus(await git(...HEAD_AND_STATUS_ARGS));

  beforeEach(async () => {
    repo = await fs.mkdtemp(path.join(os.tmpdir(), 'cs-head-status-'));
    await git('init', '-b', 'main');
    await git('config', 'user.name', 'Test');
    await git('config', 'user.email', 'test@example.com');
  });

  afterEach(() => fs.rm(repo, { recursive: true, force: true, maxRetries: 5 }));

  it('gives the same commit and the same files as rev-parse and the older status form', async () => {
    const names = ['kept.txt', 'edited.txt', 'deleted.txt', 'staged  twice.txt', 'old name.txt', 'both.txt', '# branch.oid 1234.txt'];
    for (const name of names) await write(name, `${name}\n`.repeat(20));
    await git('add', '.');
    await git('commit', '-m', 'first');
    await git('checkout', '-b', 'other');
    await write('both.txt', 'theirs\n');
    await git('commit', '-am', 'theirs');
    await git('checkout', 'main');
    await write('both.txt', 'ours\n');
    await git('commit', '-am', 'ours');
    await execa('git', ['merge', 'other'], { cwd: repo, reject: false });

    await write('edited.txt', 'edited\n');
    await fs.rm(path.join(repo, 'deleted.txt'));
    await write('staged  twice.txt', 'staged\n');
    await git('add', 'staged  twice.txt');
    await write('staged  twice.txt', 'and edited again\n');
    await git('mv', 'old name.txt', 'new näme.txt');
    await write('# branch.oid 1234.txt', 'edited\n');
    await fs.mkdir(path.join(repo, 'new folder'));
    await write(path.join('new folder', 'untracked file.txt'), 'new\n');
    await write('planned.txt', 'planned\n');
    await git('add', '--intent-to-add', 'planned.txt');

    const { sha, files } = await both();

    expect(sha).toBe(await git('rev-parse', 'HEAD'));
    const byPath = (a: { path: string }, b: { path: string }) => (a.path < b.path ? -1 : 1);
    const older = parsePorcelainZ(await git('status', '--porcelain=v1', '-z', '-uall'));
    expect([...files].sort(byPath)).toEqual([...older].sort(byPath));
    expect(files.map(({ code }) => code).sort()).toEqual([' A', ' D', ' M', ' M', '??', 'MM', 'R ', 'UU']);
  });

  it('has no files for a clean tree, and the commit of a detached checkout', async () => {
    await write('a.txt', 'a\n');
    await git('add', '.');
    await git('commit', '-m', 'first');
    await git('checkout', '--detach');

    expect(await both()).toEqual({ sha: await git('rev-parse', 'HEAD'), files: [] });
  });

  it('has no commit before the first one', async () => {
    await write('a.txt', 'a\n');

    expect(await both()).toEqual({ sha: null, files: [{ code: '??', path: 'a.txt' }] });
  });
});
