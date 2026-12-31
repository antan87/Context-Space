import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

let home: string;
beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'cs-server-phones-'));
  vi.stubEnv('CONTEXTSPACE_HOME', home);
  vi.stubEnv('CONTEXTSPACE_RELAY', undefined);
  vi.resetModules();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await fs.rm(home, { recursive: true, force: true });
});

/** Starts the real server with this config.json, and says whether it brought the phones back. */
async function start(config: object) {
  await fs.writeFile(path.join(home, 'config.json'), JSON.stringify(config));
  const { PhoneAccess } = await import('./mobile/phone-access.js');
  const resume = vi.spyOn(PhoneAccess.prototype, 'resume').mockResolvedValue();
  const { app, startServer } = await import('./server.js');
  const { server, port } = await startServer(0);
  try {
    const { status } = await app.request('/api/phones', { headers: { Host: `127.0.0.1:${port}` } });
    return { status, resumed: resume.mock.calls.length };
  } finally {
    await new Promise((resolve) => { server.close(resolve); });
  }
}

it('leaves phones alone at the start, also when they were on before, unless config.json has the part for them', async () => {
  await fs.writeFile(path.join(home, 'phones.json'), JSON.stringify({ on: true }));
  expect(await start({})).toEqual({ status: 404, resumed: 0 });
});

it('brings phones back where config.json has the part for them', async () => {
  // Only the window itself may ask.
  expect(await start({ phonePreview: { on: true } })).toEqual({ status: 403, resumed: 1 });
});
