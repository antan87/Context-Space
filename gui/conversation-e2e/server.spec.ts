import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { expect, test } from '@playwright/test';

test('initializes the conversation server with a scratch PM2 home', async () => {
  // Exercise the server's environment setup without starting any process with
  // a non-scratch PM2 home.
  const source = await readFile(new URL('./server.mjs', import.meta.url), 'utf8');
  const setup = source.slice(source.indexOf('const configHome ='), source.indexOf('const workspace ='));
  for (const [incoming, expected] of [
    [undefined, '/tmp/snc-pm'],
    ['/tmp/sak-pm', '/tmp/sak-pm'],
    ['/example/real-home/.pm2', '/tmp/snc-pm'],
  ]) {
    const env = { PM2_HOME: incoming };
    runInNewContext(setup, { join, root: '/tmp/mock', process: { env } });
    expect(env.PM2_HOME, `PM2_HOME input: ${incoming}`).toBe(expected);
  }
});
