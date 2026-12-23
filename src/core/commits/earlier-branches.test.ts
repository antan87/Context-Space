import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execa } from 'execa';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Feature } from '../../types.js';
import { branchesInReflog, earlierBranches } from './earlier-branches.js';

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
