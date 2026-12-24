import { describe, expect, it } from 'vitest';
import { summaryQueries } from './useWorkSummaries.js';

const asked = (queries: string[]) => queries.map((query) => new URLSearchParams(query).getAll('workspace'));

describe('summaryQueries', () => {
  it('asks for up to 100 workspaces at once', () => {
    const ids = Array.from({ length: 205 }, (_, index) => `feature/task & ${index}`);
    expect(asked(summaryQueries(ids)).map((part) => part.length)).toEqual([100, 100, 5]);
    expect(asked(summaryQueries(ids)).flat()).toEqual(ids);
    expect(summaryQueries([])).toEqual([]);
  });

  it('keeps every address short when the names are long', () => {
    const ids = Array.from({ length: 100 }, (_, index) => `${'x'.repeat(200)}${index}`);
    const queries = summaryQueries(ids);
    expect(Math.max(...queries.map((query) => query.length))).toBeLessThanOrEqual(8_000);
    expect(asked(queries).flat()).toEqual(ids);
  });
});
