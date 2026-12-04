import { beforeEach, expect, it, vi } from 'vitest';

// node-pty fails to load in both cases below. What differs is whether it is installed with this runtime at all.
const pty = vi.hoisted(() => ({ installed: false }));
vi.mock('node-pty', () => { throw new Error('Cannot find package node-pty'); });
vi.mock('./native.js', () => ({ preparePtyHelper: async () => undefined, nodePtyInstalled: () => pty.installed }));

import { nativePtyAvailable, spawnNativePty } from './manager.js';

const launch = { file: '/bin/sh', args: [], env: {} } as never;
beforeEach(() => { pty.installed = false; });

it('says the terminal is in the app when the runtime has no node-pty (the CLI copy leaves it out), with no reinstall advice', async () => {
  const result = await nativePtyAvailable();
  expect(result).toEqual({ available: false, reason: 'The built-in terminal needs the ContextSpace app. Open the app, or use your own terminal.' });
  expect(result.reason).not.toMatch(/reinstall|rebuild|node-pty/i);
  await expect(spawnNativePty(launch, '/tmp', 80, 24)).rejects.toThrow('The built-in terminal needs the ContextSpace app.');
});

it('keeps the reinstall advice when node-pty is installed but cannot load', async () => {
  pty.installed = true;
  expect((await nativePtyAvailable()).reason).toBe('Native terminal support could not load. Reinstall a supported ContextSpace build or rebuild node-pty for this runtime.');
  await expect(spawnNativePty(launch, '/tmp', 80, 24)).rejects.toThrow(/Reinstall/);
});
