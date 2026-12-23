import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execa } from 'execa';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { askGitState, clearGitStateCache, gitStateFingerprint, reuseWhileGitStateIs } from './git-state.js';

let dir: string;
let repo: string;
const git = (cwd: string, ...args: string[]) => execa('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd });
// A ref rewritten within the same millisecond keeps its mtime on some filesystems; real edits are further apart.
const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(async () => {
  clearGitStateCache();
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'git-state-')));
  repo = path.join(dir, 'repo');
  await fs.mkdir(repo);
  await git(repo, 'init', '-q', '-b', 'main');
  await fs.writeFile(path.join(repo, 'a.txt'), 'a\n');
  await git(repo, 'add', '.');
  await git(repo, 'commit', '-q', '-m', 'first');
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe('gitStateFingerprint', () => {
  it('stays the same while nothing changes, and ignores the working tree', async () => {
    const before = await gitStateFingerprint(repo);
    expect(before).not.toBeNull();
    await fs.writeFile(path.join(repo, 'a.txt'), 'edited\n');
    expect(await gitStateFingerprint(repo)).toBe(before);
  });

  it('changes with a commit, a branch switch, a remote and a fetched ref', async () => {
    const seen = new Set([await gitStateFingerprint(repo)]);
    const changed = async () => {
      await tick();
      const next = await gitStateFingerprint(repo);
      expect(seen.has(next)).toBe(false);
      seen.add(next);
    };
    await git(repo, 'commit', '-q', '--allow-empty', '-m', 'second');
    await changed();
    await git(repo, 'checkout', '-q', '-b', 'feature/x');
    await changed();
    await git(repo, 'remote', 'add', 'origin', 'https://example.com/repo.git');
    await changed();
    await git(repo, 'update-ref', 'refs/remotes/origin/feature/x', 'HEAD');
    const withUpstream = await gitStateFingerprint(repo, ['refs/remotes/origin/feature/x']);
    await tick();
    await git(repo, 'commit', '-q', '--allow-empty', '-m', 'third');
    await git(repo, 'update-ref', 'refs/remotes/origin/feature/x', 'HEAD');
    expect(await gitStateFingerprint(repo, ['refs/remotes/origin/feature/x'])).not.toBe(withUpstream);
  });

  it('finds the refs of a linked worktree in its main repository', async () => {
    const worktree = path.join(dir, 'wt');
    await git(repo, 'worktree', 'add', '-q', '-b', 'wt-branch', worktree);
    const before = await gitStateFingerprint(worktree);
    expect(before).not.toBeNull();
    await tick();
    await git(worktree, 'commit', '-q', '--allow-empty', '-m', 'in the worktree');
    expect(await gitStateFingerprint(worktree)).not.toBe(before);
  });

  it('has no fingerprint for a folder that is not a repository root', async () => {
    expect(await gitStateFingerprint(dir)).toBeNull();
    await fs.mkdir(path.join(repo, 'sub'));
    expect(await gitStateFingerprint(path.join(repo, 'sub'))).toBeNull();
  });
});

describe('reuseWhileGitStateIs', () => {
  it('reuses an answer while the refs are unchanged, and asks again after a commit', async () => {
    let computed = 0;
    const read = async () => reuseWhileGitStateIs(repo, 'head', await gitStateFingerprint(repo), async () => (++computed, (await git(repo, 'rev-parse', 'HEAD')).stdout));
    const first = await read();
    expect(await read()).toBe(first);
    expect(computed).toBe(1);
    await tick();
    await git(repo, 'commit', '-q', '--allow-empty', '-m', 'second');
    expect(await read()).not.toBe(first);
    expect(computed).toBe(2);
  });

  it('always asks when there is no fingerprint', async () => {
    let computed = 0;
    await reuseWhileGitStateIs(dir, 'k', null, async () => ++computed);
    await reuseWhileGitStateIs(dir, 'k', null, async () => ++computed);
    expect(computed).toBe(2);
  });

  it('answers readers that ask at the same moment with one computation', async () => {
    const fingerprint = await gitStateFingerprint(repo);
    let computed = 0;
    const slow = async () => { await tick(); return ++computed; };
    const read = (key: string, state = fingerprint) => reuseWhileGitStateIs(repo, key, state, slow);
    expect(await Promise.all([read('a'), read('a'), read('a')])).toEqual([1, 1, 1]);
    // Another question, or the same one after the repository changed, does not wait for that answer.
    await Promise.all([read('b'), read('b', `${fingerprint}|moved`)]);
    expect(computed).toBe(3);
  });

  it('does not keep an answer that failed or was turned down', async () => {
    const fingerprint = await gitStateFingerprint(repo);
    const failing = () => reuseWhileGitStateIs(repo, 'k', fingerprint, async () => { throw new Error('git took too long'); });
    expect((await Promise.allSettled([failing(), failing()])).map((result) => result.status)).toEqual(['rejected', 'rejected']);
    expect(await reuseWhileGitStateIs(repo, 'k', fingerprint, async () => 'half', (value) => value !== 'half')).toBe('half');
    expect(await reuseWhileGitStateIs(repo, 'k', fingerprint, async () => 'whole')).toBe('whole');
  });
});

describe('askGitState', () => {
  const ask = async (...args: string[]) => askGitState(repo, args, await gitStateFingerprint(repo));

  it('sees a branch, a remote and a setting as soon as they change', async () => {
    expect(await ask('symbolic-ref', '--short', '-q', 'HEAD')).toEqual({ ok: true, stdout: 'main' });
    expect(await ask('remote')).toEqual({ ok: true, stdout: '' });
    expect(await ask('config', '--get', 'remote.origin.url')).toMatchObject({ ok: false, code: 1, quiet: true });
    await tick();
    await git(repo, 'remote', 'add', 'origin', 'https://example.com/repo.git');
    await git(repo, 'checkout', '-q', '-b', 'feature/x');
    expect(await ask('symbolic-ref', '--short', '-q', 'HEAD')).toEqual({ ok: true, stdout: 'feature/x' });
    expect(await ask('remote')).toEqual({ ok: true, stdout: 'origin' });
    expect(await ask('config', '--get', 'remote.origin.url')).toEqual({ ok: true, stdout: 'https://example.com/repo.git' });
  });

  it('starts no git for an answer it has, also when the answer is that there is none', async () => {
    await ask('remote');
    await ask('config', '--get', 'remote.origin.url');
    const trace = path.join(dir, 'trace.log');
    const started = async () => (await fs.readFile(trace, 'utf8').catch(() => '')).match(/built-in: git \S+/g) ?? [];
    process.env.GIT_TRACE = trace;
    try {
      await ask('remote');
      await ask('config', '--get', 'remote.origin.url');
      expect(await started()).toEqual([]);
      // A command git refuses is not an answer: it is asked again.
      for (let n = 0; n < 2; n++) expect(await ask('rev-parse', '--verify', 'no-such-ref')).toMatchObject({ ok: false, quiet: false });
      expect(await started()).toEqual(['built-in: git rev-parse', 'built-in: git rev-parse']);
    } finally {
      delete process.env.GIT_TRACE;
    }
  });
});
