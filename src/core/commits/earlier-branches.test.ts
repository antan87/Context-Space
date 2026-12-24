import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execa } from 'execa';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Feature } from '../../types.js';
import { branchesInReflog, earlierBranches, pushedBranches } from './earlier-branches.js';

describe('branchesInReflog', () => {
  it('reads each branch once, the latest first, without bare commits', () => {
    expect(branchesInReflog([
      'checkout: moving from feat/b to feat/c',
      'checkout: moving from 1a2b3c4d5e6f1a2b3c4d5e6f1a2b3c4d5e6f1a2b to feat/b',
      'checkout: moving from feat/a to feat/b',
      'commit: moving from here to there',
      '',
    ].join('\n'))).toEqual(['feat/c', 'feat/b', 'feat/a']);
  });
});

describe('earlierBranches (real git)', () => {
  let root: string;
  let path: string;
  const git = (...args: string[]) => execa('git', args, { cwd: path });
  const feature = (mode: string) => ({ name: 'w', branchName: 'feat/three', repos: [path], mode }) as unknown as Feature;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'earlier-branches-'));
    path = join(root, 'app');
    await execa('git', ['init', '-q', '-b', 'main', path]);
    await git('-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'first');
    for (const name of ['feat/one', 'feat/two', 'feat/three']) await git('switch', '-q', '-c', name);
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  it('gives the branches this copy was on, without the current and the main one, also after one is deleted', async () => {
    await git('branch', '-q', '-D', 'feat/one');
    expect(await earlierBranches(root, { name: 'app', path }, feature('worktree'), 'feat/three')).toEqual(['feat/two', 'feat/one']);
  });

  it('gives none for a read-only reference, or a folder without Git', async () => {
    expect(await earlierBranches(root, { name: 'app', path }, feature('in-place'), 'feat/three')).toEqual([]);
    expect(await earlierBranches(root, { name: 'app', path }, null, 'feat/three')).toEqual([]);
    expect(await earlierBranches(root, { name: 'app', path: root }, { ...feature('worktree'), repos: [root] }, null)).toEqual([]);
  });
});

describe('pushedBranches (real git)', () => {
  let root: string;
  let path: string;
  const git = (...args: string[]) => execa('git', args, { cwd: path });
  const commit = (message: string) => git('commit', '-q', '--allow-empty', '-m', message);
  const feature = (mode: string) => ({ name: 'w', branchName: 'local-name', repos: [path], mode }) as unknown as Feature;
  const all = (current: string | null, mode = 'worktree', remote = 'origin') => pushedBranches(root, { name: 'app', path }, feature(mode), current, remote);
  const pushed = async (...args: Parameters<typeof all>) => (await all(...args)).branches;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'pushed-branches-'));
    path = join(root, 'app');
    await execa('git', ['init', '-q', '--bare', '-b', 'main', join(root, 'origin.git')]);
    await execa('git', ['init', '-q', '-b', 'main', path]);
    await git('config', 'user.name', 'T');
    await git('config', 'user.email', 't@example.com');
    await git('remote', 'add', 'origin', join(root, 'origin.git'));
    await commit('first');
    await git('push', '-q', 'origin', 'main');
    await git('switch', '-q', '-c', 'local-name');
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  it('finds the branch this one was pushed to under another name, and still does after more commits', async () => {
    await commit('fix');
    await git('push', '-q', 'origin', 'HEAD:feat/theirs');
    await commit('not pushed yet');
    expect(await pushed('local-name')).toEqual([{ name: 'feat/theirs', current: true }]);
  });

  it('finds one after a merge and after a rebase', async () => {
    await git('switch', '-q', '-c', 'side', 'main');
    await commit('side');
    await git('switch', '-q', 'local-name');
    await commit('fix');
    await git('merge', '-q', '--no-edit', 'side');
    await git('push', '-q', 'origin', 'HEAD:feat/merged');
    await git('rebase', '-q', '--force-rebase', '--keep-empty', 'main');
    await git('push', '-q', 'origin', 'HEAD:feat/rebased');
    await git('merge', '-q', '--no-edit', 'side');
    await git('rebase', '-q', '--force-rebase', '--rebase-merges', '--keep-empty', 'main');
    await git('push', '-q', 'origin', 'HEAD:feat/rebased-merge');
    expect((await pushed('local-name')).map(({ name, current }) => [name, current]).sort()).toEqual([['feat/merged', true], ['feat/rebased', true], ['feat/rebased-merge', true]]);
  });

  it('counts it as an earlier one once this copy is on another branch, also one that started from its commit', async () => {
    await commit('fix');
    await git('push', '-q', 'origin', 'HEAD:feat/theirs');
    await git('switch', '-q', '-c', 'next');
    expect(await pushed('next')).toEqual([{ name: 'feat/theirs', current: false }]);
    await commit('more');
    await git('push', '-q', 'origin', 'HEAD:feat/more');
    expect(await pushed('next')).toEqual([{ name: 'feat/more', current: true }, { name: 'feat/theirs', current: false }]);
  });

  it('leaves out what another copy of the repository pushed, also when this one looks at that commit', async () => {
    const other = join(root, 'other');
    await git('worktree', 'add', '-q', '-b', 'other', other, 'main');
    await execa('git', ['commit', '-q', '--allow-empty', '-m', 'elsewhere'], { cwd: other });
    await execa('git', ['push', '-q', 'origin', 'HEAD:feat/other'], { cwd: other });
    await git('switch', '-q', '--detach', 'origin/feat/other');
    await git('switch', '-q', 'local-name');
    await git('cherry-pick', '--ff', 'other');
    expect(await pushed('local-name')).toEqual([]);
  });

  it('never gives the main branch or its own name, and none for a read-only reference', async () => {
    await commit('fix');
    await git('push', '-q', 'origin', 'HEAD:main', 'HEAD:local-name');
    expect(await pushed('local-name')).toEqual([]);
    await git('push', '-q', 'origin', 'HEAD:feat/theirs');
    expect(await pushed('local-name', 'in-place')).toEqual([]);
  });

  it('never gives the main branch of another remote', async () => {
    await execa('git', ['init', '-q', '--bare', '-b', 'trunk', join(root, 'team.git')]);
    await git('remote', 'add', 'team', join(root, 'team.git'));
    await commit('fix');
    await git('push', '-q', 'team', 'HEAD:trunk', 'HEAD:feat/theirs');
    await git('remote', 'set-head', 'team', 'trunk');
    expect(await pushed('local-name', 'worktree', 'team')).toEqual([{ name: 'feat/theirs', current: true }]);
  });

  it('says when it left some out, or could not read the record', async () => {
    for (const n of [1, 2, 3, 4]) {
      await commit(`fix ${n}`);
      await git('push', '-q', 'origin', `HEAD:feat/${n}`);
    }
    expect((await all('local-name')).whole).toBe(true);
    await commit('fix 5');
    await git('push', '-q', 'origin', 'HEAD:feat/5');
    expect(await all('local-name')).toEqual({ branches: ['feat/5', 'feat/4', 'feat/3', 'feat/2'].map((name) => ({ name, current: true })), whole: false });
    expect(await all('no-such-branch')).toMatchObject({ whole: false });
  });
});
