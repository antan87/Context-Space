import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as os from 'node:os';
import * as path from 'node:path';

const testState = vi.hoisted(() => ({
  root: '',
  readFileCalls: 0,
}));

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof import('node:os')>('node:os');
  return {
    ...actual,
    homedir: () => testState.root || actual.homedir(),
  };
});

vi.mock('node:fs/promises', async () => {
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  return {
    ...actual,
    readFile: (async (...args: Parameters<typeof actual.readFile>) => {
      testState.readFileCalls += 1;
      return actual.readFile(...args);
    }) as typeof actual.readFile,
  };
});

import * as fs from 'node:fs/promises';
import { clearConfigCache, getDefaultConfig, loadConfig, saveConfig } from './config.js';
import { LEGACY_CONFIG_DIR_NAME, PRIMARY_CONFIG_DIR_NAME, STORE_CONFIG_FILE } from '../../utils/constants.js';

describe('loadConfig cache (real filesystem)', () => {
  let root: string;
  let originalHome: string | undefined;
  let originalCtxHome: string | undefined;
  let originalNfHome: string | undefined;

  beforeEach(async () => {
    clearConfigCache();
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'cs-config-cache-'));
    testState.root = root;
    testState.readFileCalls = 0;
    originalHome = process.env.HOME;
    originalCtxHome = process.env.CONTEXTSPACE_HOME;
    originalNfHome = process.env.NEXUSFLOW_HOME;
    delete process.env.CONTEXTSPACE_HOME;
    delete process.env.NEXUSFLOW_HOME;
    process.env.HOME = root;
    await fs.mkdir(path.join(root, PRIMARY_CONFIG_DIR_NAME), { recursive: true });
  });

  afterEach(async () => {
    clearConfigCache();
    testState.root = '';
    vi.restoreAllMocks();
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    if (originalCtxHome === undefined) delete process.env.CONTEXTSPACE_HOME;
    else process.env.CONTEXTSPACE_HOME = originalCtxHome;
    if (originalNfHome === undefined) delete process.env.NEXUSFLOW_HOME;
    else process.env.NEXUSFLOW_HOME = originalNfHome;
    await fs.rm(root, { recursive: true, force: true });
  });

  const primaryFile = () => path.join(root, PRIMARY_CONFIG_DIR_NAME, STORE_CONFIG_FILE);
  const legacyFile = () => path.join(root, LEGACY_CONFIG_DIR_NAME, STORE_CONFIG_FILE);

  it('reuses cached config across calls and returns independent deep copies', async () => {
    await fs.writeFile(primaryFile(), JSON.stringify({
      devDir: '/first/dev',
      adapterConfig: { local: { nested: ['a'] } },
    }), 'utf-8');
    testState.readFileCalls = 0;

    const first = await loadConfig();
    expect(testState.readFileCalls).toBe(1);

    first.devDir = '/mutated';
    first.excludePatterns.push('**/mutated/**');
    (first.adapterConfig!.local!.nested as string[]).push('mutated');

    const second = await loadConfig();
    expect(testState.readFileCalls).toBe(1);
    expect(second.devDir).toBe('/first/dev');
    expect(second.excludePatterns).not.toContain('**/mutated/**');
    expect(second.adapterConfig?.local?.nested).toEqual(['a']);
  });

  it('invalidates when another process changes size or mtime', async () => {
    const file = primaryFile();
    const baseTime = new Date('2025-01-01T00:00:00.000Z');
    const bumpedTime = new Date(baseTime.getTime() + 2_000);
    await fs.writeFile(file, JSON.stringify({ devDir: '/dev/aaa' }), 'utf-8');
    await fs.utimes(file, baseTime, baseTime);
    expect((await loadConfig()).devDir).toBe('/dev/aaa');

    // Different content length with identical mtime.
    await fs.writeFile(file, JSON.stringify({ devDir: '/dev/longer-path' }), 'utf-8');
    await fs.utimes(file, baseTime, baseTime);
    expect((await loadConfig()).devDir).toBe('/dev/longer-path');

    // Identical content length with a bumped mtime.
    await fs.writeFile(file, JSON.stringify({ devDir: '/dev/other--path' }), 'utf-8');
    await fs.utimes(file, bumpedTime, bumpedTime);
    expect((await loadConfig()).devDir).toBe('/dev/other--path');
  });

  it('invalidates on saveConfig even when rewritten at the same size and mtime', async () => {
    const file = primaryFile();
    const initial = { ...getDefaultConfig(), devDir: '/dev/one' };
    await saveConfig(initial);
    const stat = await fs.stat(file);
    expect((await loadConfig()).devDir).toBe('/dev/one');

    const updated = { ...initial, devDir: '/dev/two' };
    await saveConfig(updated);
    await fs.utimes(file, stat.atime, stat.mtime);
    expect((await loadConfig()).devDir).toBe('/dev/two');
  });

  it('prefers newly created primary config over cached legacy config', async () => {
    await fs.mkdir(path.dirname(legacyFile()), { recursive: true });
    await fs.writeFile(legacyFile(), JSON.stringify({ devDir: '/legacy/dev' }), 'utf-8');
    expect((await loadConfig()).devDir).toBe('/legacy/dev');

    await fs.writeFile(primaryFile(), JSON.stringify({ devDir: '/primary/dev' }), 'utf-8');
    expect((await loadConfig()).devDir).toBe('/primary/dev');
  });

  it('never caches invalid JSON and recovers once fixed on disk', async () => {
    const file = primaryFile();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await fs.writeFile(file, '{ broken json', 'utf-8');

    const first = await loadConfig();
    const second = await loadConfig();
    expect(first.version).toBe('1.0.0');
    expect(second.version).toBe('1.0.0');
    expect(warn).toHaveBeenCalledTimes(2);

    await fs.writeFile(file, JSON.stringify({ devDir: '/recovered/dev' }), 'utf-8');
    expect((await loadConfig()).devDir).toBe('/recovered/dev');
  });
});
