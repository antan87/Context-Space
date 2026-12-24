import { describe, expect, it, vi } from 'vitest';
import { runRules } from './rules.mjs';
import { fixtureEnv } from './lib/env.mjs';
import { missingTimings, nextDiff, runTiming } from './timing.mjs';

const sample = {
  'S1.backendReady': 100, 'S1.shell': 200, 'S1.usable': 300, 'S1.statusFirst': 350, 'S1.statusComplete': 400,
  'S2.header': 20, 'S2.ready': 100, 'S3.header': [0, 1, 2, 1, 2], 'S3.ready': [20, 25, 30, 22, 30],
  'S4.diff': 28, 'S5.first': 120, 'S5.settled': 150,
};

describe('desktop performance checks', () => {
  it('excludes only the automatic diff, even when two repos change the same path', () => {
    const selected = { repo: 'one', file: 'src/index.ts' };
    const other = { repo: 'two', file: 'src/index.ts' };
    expect(nextDiff([selected, other], selected)).toEqual(other);
    expect(() => nextDiff([selected], selected)).toThrow('automatic selection');
  });

  it('requires all five switches and every action, independently of budgets or optional diagnostics', () => {
    expect(missingTimings(sample)).toEqual([]);
    expect(missingTimings({
      ...sample, 'S1.shell': null, 'S3.ready': [20, 25, 30, 22], 'S4.diff': undefined, 'S5.settled': NaN,
    })).toEqual(['S1.shell', 'S3.ready', 'S4.diff', 'S5.settled']);
  });

  it('rejects empty comparisons before generating a fixture', async () => {
    await expect(runTiming({ runs: 0 })).rejects.toThrow('Invalid runs');
    await expect(runTiming({ check: true })).rejects.toThrow('--budgets');
    await expect(runTiming({ check: true, tier: 'unknown', budgets: 'perf/budgets.json' })).rejects.toThrow('limits for tier unknown');
    await expect(runTiming({ apps: [{ name: 'a', executable: 'one' }, { name: 'a', executable: 'two' }] })).rejects.toThrow('unique name');
  });

  it('refuses a rule selection that would skip a requested check', async () => {
    await expect(runRules({ only: ['R3'] })).rejects.toThrow('--only');
    await expect(runRules({ only: ['R3a', 'unknown'] })).rejects.toThrow('--only');
    await expect(runRules({ idleSeconds: 0 })).rejects.toThrow('Invalid idle duration');
  });

  it('isolates the fixture process manager and launches Electron in desktop mode', () => {
    vi.stubEnv('PM2_HOME', '/developer/pm2');
    vi.stubEnv('ELECTRON_RUN_AS_NODE', '1');
    try {
      const env = fixtureEnv('fixture-home');
      expect(env.PM2_HOME).toBeUndefined();
      expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
