import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { pullRequestKey, pullRequestsKey, type PullRequestList, type PullRequestView } from '../pulls/pullRequests.js';
import { readCachedPrData } from './goToFileData.js';

const time = (n: number) => new Date(Date.UTC(2026, 11, 20, 13, n)).toISOString();
const detail = (state: string, at: number) => ({
  repo: 'NexusFlow', number: 562, state, threads: [], at: time(at),
  files: [{ path: 'src/a.ts', additions: 3, deletions: 1 }],
}) as unknown as PullRequestView;
/** A list GitHub answered at `at` (`whole` unless it was a full page); without `at`, one it has not answered yet. */
const list = (pullRequests: Array<{ state: string }>, at?: number, whole = true) => ({
  pullRequests: pullRequests.map((p) => ({ repo: 'NexusFlow', number: 562, title: 't', url: 'u', ...p })), notes: [],
  pending: at === undefined, seen: at === undefined ? [] : [{ repo: 'NexusFlow', at: time(at), whole }],
}) as unknown as PullRequestList;

/** Cached in the order given: what the app received last is not what GitHub answered last. */
function cache(first: 'list' | 'detail', listData: PullRequestList, detailData: PullRequestView) {
  const client = new QueryClient();
  const put = {
    list: () => client.setQueryData(pullRequestsKey('ws'), listData),
    detail: () => client.setQueryData(pullRequestKey('ws', 'NexusFlow', 562), detailData),
  };
  put[first]();
  put[first === 'list' ? 'detail' : 'list']();
  return readCachedPrData(client, 'ws').openPrFiles.map((f) => f.path);
}

describe('which cached pull request counts as open', () => {
  it('goes by whichever GitHub answered last, the list or the detail', () => {
    for (const first of ['list', 'detail'] as const) {
      // Merged since: a newer list says so.
      expect(cache(first, list([{ state: 'MERGED' }], 2), detail('OPEN', 1))).toEqual([]);
      // Reopened: a newer detail says so, though the list still says closed.
      expect(cache(first, list([{ state: 'CLOSED' }], 1), detail('OPEN', 2))).toEqual(['src/a.ts']);
      // No longer on this branch: a newer list no longer has it.
      expect(cache(first, list([], 2), detail('OPEN', 1))).toEqual([]);
      // Not in the list yet: a newer detail counts.
      expect(cache(first, list([], 1), detail('OPEN', 2))).toEqual(['src/a.ts']);
      expect(cache(first, list([{ state: 'OPEN' }], 1), detail('OPEN', 2))).toEqual(['src/a.ts']);
      // Merged: a list kept from before (received later, answered earlier) does not bring it back.
      expect(cache(first, list([{ state: 'OPEN' }], 1), detail('MERGED', 2))).toEqual([]);
    }
  });

  it('does not drop a pull request from a list GitHub has not answered for its repository', () => {
    for (const first of ['list', 'detail'] as const) {
      expect(cache(first, list([]), detail('OPEN', 1))).toEqual(['src/a.ts']);
    }
  });

  it('takes a newer state from a full page of pull requests, but does not drop one the page left out', () => {
    for (const first of ['list', 'detail'] as const) {
      expect(cache(first, list([{ state: 'MERGED' }], 2, false), detail('OPEN', 1))).toEqual([]);
      expect(cache(first, list([], 2, false), detail('OPEN', 1))).toEqual(['src/a.ts']);
    }
  });
});
