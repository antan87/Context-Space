import { describe, expect, it, vi } from 'vitest';
import { lazy } from './lazy.js';

describe('lazy', () => {
  it('loads the module only when the function is called, and passes every argument on', async () => {
    const add = vi.fn((a: number, b: number) => a + b);
    const load = vi.fn(async () => ({ add }));
    const lazyAdd = lazy(load, 'add');
    expect(load).not.toHaveBeenCalled();

    await expect(lazyAdd(2, 3)).resolves.toBe(5);
    expect(load).toHaveBeenCalledTimes(1);
    expect(add).toHaveBeenCalledWith(2, 3);
  });

  it('reports a function that throws and a module that cannot load, like any other failed call', async () => {
    const fails = lazy(async () => ({ run: () => { throw new Error('the command failed'); } }), 'run');
    await expect(fails()).rejects.toThrow('the command failed');

    const missing = lazy(async (): Promise<{ run: () => void }> => { throw new Error('Cannot find module'); }, 'run');
    await expect(missing()).rejects.toThrow('Cannot find module');
  });
});
