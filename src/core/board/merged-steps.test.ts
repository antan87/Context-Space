/** What is in the main branch, asked of real repositories. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execa } from 'execa';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { clearGitStateCache } from '../../utils/git-state.js';
import { mergedSteps } from './merged-steps.js';

let dir: string;
let repo: string;
const git = (...args: string[]) => execa('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: repo });
const commit = async (subject: string, ...steps: string[]) => { await git('commit', '--allow-empty', '-m', `${subject}\n\n${steps.map((step) => `Plan-Step: ${step}`).join('\n')}`); };

beforeEach(async () => {
  clearGitStateCache();
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'merged-steps-')));
  await execa('git', ['init', '--bare', '-b', 'main', path.join(dir, 'remote.git')]);
  repo = path.join(dir, 'repo');
  await fs.mkdir(repo);
  await git('init', '-b', 'main');
  await git('remote', 'add', 'origin', path.join(dir, 'remote.git'));
  await commit('Start');
  await git('push', '-u', 'origin', 'main');
});
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

describe('the steps in the main branch', () => {
  it('are there once their branch was merged, and not while a commit for them is still on its way', async () => {
    await git('checkout', '-b', 'feat/csv');
    await commit('Write it', 'saaaaa');
    await commit('Write the other', 'sbbbbb', 'sccccc');
    expect(await mergedSteps([repo])).toEqual([]);
    await git('checkout', 'main');
    await git('merge', '--no-ff', '-m', 'Merge pull request #1', 'feat/csv');
    await git('push', 'origin', 'main');
    await git('checkout', 'feat/csv');
    expect(await mergedSteps([repo])).toEqual(['saaaaa', 'sbbbbb', 'sccccc']);
    await commit('One thing more', 'sbbbbb');
    expect(await mergedSteps([repo])).toEqual(['saaaaa', 'sccccc']);
  });

  it('counts what the remote has, also in a checkout of the main branch itself', async () => {
    await commit('Straight on main', 'saaaaa');
    expect(await mergedSteps([repo])).toEqual([]);
    await git('push', 'origin', 'main');
    expect(await mergedSteps([repo])).toEqual(['saaaaa']);
  });

  it('looks further than the newest commits, and only at real trailers', async () => {
    await commit('Early', 'saaaaa');
    for (let i = 0; i < 60; i += 1) await commit(`Later ${i}`);
    await git('commit', '--allow-empty', '-m', 'About trailers\n\nPlan-Step: sbbbbb is how you name a step.\n\nMore words.');
    await git('push', 'origin', 'main');
    expect(await mergedSteps([repo])).toEqual(['saaaaa']);
  });

  it('puts several repositories together, and passes over one it cannot read', async () => {
    await commit('Here', 'saaaaa', 'sbbbbb');
    await git('push', 'origin', 'main');
    const first = repo;
    repo = path.join(dir, 'local-only');
    await fs.mkdir(repo);
    await git('init', '-b', 'main');
    await commit('There', 'sccccc');
    await git('checkout', '-b', 'feat/more');
    await commit('On its way', 'sbbbbb');
    expect(await mergedSteps([first, repo, path.join(dir, 'gone')])).toEqual(['saaaaa', 'sccccc']);
  });
});
