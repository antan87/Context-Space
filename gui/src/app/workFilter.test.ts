import { afterEach, describe, expect, it, vi } from 'vitest';
import { passes, savedWorkFilter, saveWorkFilter } from './workFilter.js';
import type { WorkGroup } from './workState.js';

const shown = (filter: Parameters<typeof passes>[0]) =>
  (['needs', 'working', 'stopped', undefined] as (WorkGroup | undefined)[]).filter((group) => passes(filter, group && { group, icon: 'Running' }));

afterEach(() => vi.unstubAllGlobals());

describe('the workspaces the menu shows', () => {
  it('takes what waits and what works as active', () => {
    expect(shown('active')).toEqual(['needs', 'working']);
    expect(shown('stopped')).toEqual(['stopped']);
    expect(shown('all')).toHaveLength(4);
  });

  it('keeps the choice, and shows all when what was kept is not a choice or cannot be read', () => {
    const kept = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => kept.set(key, value) });
    expect(savedWorkFilter()).toBe('all');
    saveWorkFilter('active');
    expect(savedWorkFilter()).toBe('active');
    kept.set([...kept.keys()][0]!, 'something else');
    expect(savedWorkFilter()).toBe('all');
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('Blocked'); }, setItem: () => { throw new Error('Blocked'); } });
    expect(savedWorkFilter()).toBe('all');
    expect(() => saveWorkFilter('active')).not.toThrow();
  });
});
