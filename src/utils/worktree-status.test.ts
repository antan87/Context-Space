import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execa } from 'execa';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { readWorktreeStatus } from './worktree-status.js';

let dir: string;
let repo: string;
let trace: string;
const git = (...args: string[]) => execa('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: repo, env: { GIT_TRACE: '0' } });
/** The git processes the code under test started, as git itself reports them. */
const started = async () => (await fs.readFile(trace, 'utf8').catch(() => '')).split('\n').filter((line) => line.includes('built-in: git status'));

beforeEach(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'worktree-status-')));
  repo = path.join(dir, 'repo');
  await fs.mkdir(repo);
  await git('init', '-q', '-b', 'main');
  await fs.writeFile(path.join(repo, 'a.txt'), 'a\n');
  await git('add', '.');
  await git('commit', '-q', '-m', 'first');
  trace = path.join(dir, 'trace.log');
  process.env.GIT_TRACE = trace;
});
afterEach(async () => {
  delete process.env.GIT_TRACE;
  await fs.rm(dir, { recursive: true, force: true });
});

describe('readWorktreeStatus', () => {
  it('runs git once for readers that ask in the same moment, and once per repository', async () => {
    const other = path.join(dir, 'other');
    await fs.cp(repo, other, { recursive: true });
    await fs.writeFile(path.join(repo, 'new file.txt'), '');
    const [first, second, trailingSlash, elsewhere] = await Promise.all([
      readWorktreeStatus(repo), readWorktreeStatus(repo, { readOnly: true }), readWorktreeStatus(`${repo}${path.sep}`), readWorktreeStatus(other),
    ]);
    expect(first).toBe('?? new file.txt\0');
    expect([second, trailingSlash]).toEqual([first, first]);
    expect(elsewhere).toBe('');
    expect(await started()).toHaveLength(2);
  });

  it('never answers with a status from before the question', async () => {
    // Readers that keep asking while files appear: each must see every file that was there when it asked.
    const answers: Promise<void>[] = [];
    for (let n = 0; n < 25; n++) {
      await fs.writeFile(path.join(repo, `f${n}`), '');
      answers.push(readWorktreeStatus(repo, { readOnly: true }).then((status) => { expect(status.split('\0')).toContain(`?? f${n}`); }));
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await Promise.all(answers);
    expect((await started()).length).toBeLessThan(25);
  });

  it('leaves the index alone for a reader that must, and refreshes it when one that may shares the run', async () => {
    // An index whose file times are out of date is what git status rewrites.
    const index = path.join(repo, '.git', 'index');
    await fs.utimes(path.join(repo, 'a.txt'), new Date(2020, 1, 1), new Date(2020, 1, 1));
    const before = await fs.readFile(index);
    await readWorktreeStatus(repo, { readOnly: true });
    expect((await fs.readFile(index)).equals(before)).toBe(true);
    await Promise.all([readWorktreeStatus(repo, { readOnly: true }), readWorktreeStatus(repo)]);
    expect((await fs.readFile(index)).equals(before)).toBe(false);
  });

  it('tells every waiting reader about a failure, and asks git again after it', async () => {
    const missing = path.join(dir, 'later');
    const failed = await Promise.allSettled([readWorktreeStatus(missing), readWorktreeStatus(missing)]);
    expect(failed.map((result) => result.status)).toEqual(['rejected', 'rejected']);
    await fs.cp(repo, missing, { recursive: true });
    expect(await readWorktreeStatus(missing)).toBe('');
  });
});
