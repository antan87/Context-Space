import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execa } from 'execa';
import { expect, it } from 'vitest';
import { readGitAddress } from './found.js';
import { Dashboards } from './index.js';

it.each([
  'https://user:password@GitHub.com/123/site.git?token=example#section',
  'https://github.com/123/site/#branch',
  'ssh://git@github.com:22/123/site.git',
  'git@github.com:123/site.git',
  'git@github.com:123/site.git?token=example#section',
  'github.com/123/site.git',
])('uses only the host and repository path of %s', (remote) => {
  expect(readGitAddress(remote)).toEqual({ host: 'github.com', parts: ['123', 'site'] });
});

it.each(['https://github.com:bad/acme/site', 'https://github.com/?token=example', '/home/acme/site'])(
  'skips a malformed or incomplete remote %s', (address) => {
    expect(readGitAddress(address)).toBeNull();
  },
);

it('keeps URL options out of both the source label and the suggested fields', async () => {
  const project = await fs.mkdtemp(path.join(os.tmpdir(), 'dashboard-origin-'));
  try {
    const dashboards = new Dashboards({ home: project });
    await execa('git', ['init', '-q'], { cwd: project });
    const origin = 'https://user:password@github.com/acme/site.git?token=example#section';
    await execa('git', ['config', 'remote.origin.url', origin], { cwd: project });
    expect(await dashboards.found([project])).toEqual([
      { vendor: 'github', where: 'acme/site', fields: { owner: 'acme', repo: 'site' } },
    ]);
  } finally {
    await fs.rm(project, { recursive: true, force: true });
  }
});
