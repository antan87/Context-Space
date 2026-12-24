import { describe, expect, it } from 'vitest';
import { byCommit, healthOf, median, verdictOf } from './check-ci-health.mjs';

const job = (name: string, conclusion: string, steps = 3) => ({ name, conclusion, steps: Array.from({ length: steps }, () => ({})) });
const run = (minutes: number) => ({ run_started_at: '2026-12-22T10:00:00Z', updated_at: new Date(Date.UTC(2026, 11, 22, 10, minutes)).toISOString() });

describe('verdictOf', () => {
  it('passes when every job passed or did not apply', () => {
    expect(verdictOf('success', [job('unit', 'success'), job('review', 'skipped', 0)])).toEqual({ verdict: 'passed', jobs: [] });
  });

  it('does not blame the code for a job that never got a machine', () => {
    expect(verdictOf('failure', [job('unit', 'success'), job('mac', 'cancelled', 0)])).toEqual({ verdict: 'no-machine', jobs: ['mac'] });
  });

  it('names the job that failed, not the ones GitHub stopped because of it', () => {
    expect(verdictOf('failure', [job('browser 1', 'failure'), job('browser 2', 'cancelled'), job('mac', 'cancelled', 0)]))
      .toEqual({ verdict: 'failed', jobs: ['browser 1'] });
  });

  it('counts a job that ran out of time as failed, and a run someone stopped as no answer', () => {
    const jobs = [job('unit', 'success'), job('browser', 'cancelled')];
    expect(verdictOf('failure', jobs)).toEqual({ verdict: 'failed', jobs: ['browser'] });
    expect(verdictOf('cancelled', jobs)).toEqual({ verdict: 'interrupted', jobs: [] });
    expect(verdictOf('cancelled', [job('unit', 'failure'), ...jobs]).verdict).toBe('failed');
  });
});

describe('healthOf', () => {
  const main = (failed: number, total = 20) => Array.from({ length: total }, (_, n) => [{ verdict: n < failed ? 'failed' : n % 2 ? 'passed' : 'no-machine' }]);

  it('wants fewer than one failure in twenty on main', () => {
    expect(healthOf(main(0), []).main).toEqual({ commits: 20, failing: 0, ok: true });
    expect(healthOf(main(1), []).main.ok).toBe(false);
    expect(healthOf(main(1, 40), []).main.ok).toBe(true);
  });

  it('wants a typical pull request answered within fifteen minutes, whatever the slowest took', () => {
    expect(healthOf([], [[run(10)], [run(15)], [run(50)]]).pullRequests).toEqual({ commits: 3, typical: 15, slowest: 50, ok: true });
    expect(healthOf([], [[run(10)], [run(16)], [run(50)]]).pullRequests.ok).toBe(false);
  });

  it('counts a commit once, whichever of its checks failed, and waits for the longest of them', () => {
    const passed = { verdict: 'passed' };
    const failedOnce = [[passed, { verdict: 'failed' }], ...Array.from({ length: 24 }, () => [passed, passed])];
    expect(healthOf(failedOnce, []).main).toEqual({ commits: 25, failing: 1, ok: true });
    expect(healthOf([], [[run(9), run(14)]]).pullRequests).toMatchObject({ commits: 1, typical: 14 });
  });

  it('does not call an empty history healthy', () => {
    expect(healthOf([], [])).toMatchObject({ main: { ok: false }, pullRequests: { typical: null, ok: false } });
  });
});

it('puts the runs of one commit together, newest commit first', () => {
  const at = (head_sha: string, hour: string, workflow: string) => ({ head_sha, run_started_at: `2026-12-22T${hour}:00:00Z`, workflow });
  const [old, desktop, ci] = [at('a', '08', 'ci'), at('b', '09', 'desktop'), at('b', '10', 'ci')];
  expect(byCommit([old, desktop, ci])).toEqual([[desktop, ci], [old]]);
});

it('takes the middle of an even number of values', () => expect(median([4, 1, 3, 2])).toBe(2.5));
