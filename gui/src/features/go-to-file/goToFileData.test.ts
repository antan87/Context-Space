import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { pullRequestKey, pullRequestsKey, type PullRequestList, type PullRequestView } from '../pulls/pullRequests.js';
import { readCachedPrData } from './goToFileData.js';

const detail = (state: string) => ({
  repo: 'NexusFlow', number: 562, state, threads: [],
  files: [{ path: 'src/a.ts', additions: 3, deletions: 1 }],
}) as unknown as PullRequestView;
const list = (pullRequests: Array<{ state: string }>) => ({
  pullRequests: pullRequests.map((p) => ({ repo: 'NexusFlow', number: 562, title: 't', url: 'u', ...p })), notes: [], pending: false,
}) as unknown as PullRequestList;

function cache(listData: PullRequestList, listAt: number, detailData: PullRequestView, detailAt: number) {
  const client = new QueryClient();
  client.setQueryData(pullRequestsKey('ws'), listData, { updatedAt: listAt });
  client.setQueryData(pullRequestKey('ws', 'NexusFlow', 562), detailData, { updatedAt: detailAt });
  return readCachedPrData(client, 'ws').openPrFiles.map((f) => f.path);
}

describe('which cached pull request counts as open', () => {
  it('goes by whichever was read last, the list or the detail', () => {
    // Merged since: a newer list says so.
    expect(cache(list([{ state: 'MERGED' }]), 2, detail('OPEN'), 1)).toEqual([]);
    // Reopened: a newer detail says so, though the list still says closed.
    expect(cache(list([{ state: 'CLOSED' }]), 1, detail('OPEN'), 2)).toEqual(['src/a.ts']);
    // No longer on this branch: a newer list no longer has it.
    expect(cache(list([]), 2, detail('OPEN'), 1)).toEqual([]);
    // Not in the list yet: a newer detail counts.
    expect(cache(list([]), 1, detail('OPEN'), 2)).toEqual(['src/a.ts']);
    expect(cache(list([{ state: 'OPEN' }]), 1, detail('OPEN'), 2)).toEqual(['src/a.ts']);
  });
});
