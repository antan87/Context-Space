import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { expect, it } from 'vitest';
import { execa } from 'execa';

import { captureRepositorySnapshot } from './verify.js';

it('sees an edit of the same length made in the second the file was checked out', async () => {
  const repo = await fs.mkdtemp(path.join(os.tmpdir(), 'cs-racy-'));
  const git = (...args: string[]) => execa('git', args, { cwd: repo });
  try {
    await git('init', '-b', 'main');
    // The test sets the time of the edit, and cannot set the time Git calls ctime.
    await git('config', 'core.trustctime', 'false');
    const file = path.join(repo, 'page.txt');
    const second = new Date(Math.floor(Date.now() / 1000) * 1000 - 5000);
    await fs.writeFile(file, 'one\n');
    await fs.utimes(file, second, second);
    await git('add', '.');
    await git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'initial');
    const before = await captureRepositorySnapshot(repo);

    await fs.writeFile(file, 'two\n');
    await fs.utimes(file, second, second);
    await fs.utimes(path.join(repo, '.git', 'index'), second, second);
    const after = await captureRepositorySnapshot(repo);
    expect(after.clean).toBe(false);
    expect(after.contentTree).not.toBe(before.contentTree);
  } finally {
    await fs.rm(repo, { recursive: true, force: true });
  }
});
