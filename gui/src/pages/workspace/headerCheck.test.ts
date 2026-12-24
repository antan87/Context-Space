import { describe, expect, it } from 'vitest';
import { headerCheck } from './headerCheck.js';

type Input = Parameters<typeof headerCheck>[0];
type Lifecycle = NonNullable<Input['lifecycle']>;

const lifecycle = (overallStatus?: string, repos: unknown[] = []) => ({
  report: overallStatus ? { overallStatus, repos } : null,
  repoVerifications: [],
}) as unknown as Lifecycle;
const check = (over: Partial<Input>) => headerCheck({ lifecycle: lifecycle(), unreadable: false, repositories: 'idle', onOverview: true, ...over });

describe('what the header says about the tests', () => {
  it('says what the repositories add up to', () => {
    expect(check({ repositories: 'pass' })).toBe('pass');
    expect(check({ repositories: 'stale', lifecycle: lifecycle('pass', [{ name: 'app' }]) })).toBe('stale');
  });

  it('says the last report failed or ran out of time, whatever its repositories say', () => {
    expect(check({ repositories: 'pass', lifecycle: lifecycle('fail', [{ name: 'app' }]) })).toBe('fail');
    expect(check({ repositories: 'pass', lifecycle: lifecycle('timeout') })).toBe('fail');
  });

  it('takes the word of an older report that lists no repositories', () => {
    expect(check({ lifecycle: lifecycle('pass') })).toBe('pass');
    expect(check({ lifecycle: lifecycle('pass_dirty') })).toBe('pass');
  });

  it('forgets the report when it can no longer be read', () => {
    expect(check({ unreadable: true, repositories: 'unknown', lifecycle: lifecycle('fail') })).toBe('unknown');
  });

  it('says it is loading or unreadable on the Overview only', () => {
    for (const repositories of ['loading', 'unknown'] as const) {
      expect(check({ lifecycle: undefined, repositories })).toBe(repositories);
      expect(check({ lifecycle: undefined, repositories, onOverview: false })).toBe('idle');
      expect(check({ repositories, onOverview: false })).toBe(repositories);
    }
  });
});
