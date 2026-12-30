import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { progressFactsKey } from './progressRequests.js';
import type { LiveEvent, ScreenEvent } from '../../types.js';
import { boardKey, workspaceFilesKey } from '../board/boardData.js';
import { boardHistoryKey } from '../board/boardHistory.js';
import { roadsKey } from '../../lib/requests/roadsKey.js';
import { planDraftsKey } from '../plan/planDrafts.js';
import { planFileKey } from '../plan/planFile.js';
import { newsKey, recentCommitsKey } from '../plan/whatsNew.js';
import { EMPTY_FEED, REFRESH_DELAY_MS, createLiveFeedHub, registerLiveFeedReaction, type FeedState } from './liveFeedHub.js';
import type { ScreenFeedOptions } from './screenFeed.js';

const next = (id: string): ScreenEvent => ({ id, timestamp: '2026-10-23T10:00:00.000Z', harness: 'claude', event: 'next', payload: { title: id, reason: 'r' } });

/** A stand-in for the connection: the hub's callbacks are driven by hand. */
class FakeFeed {
  opened: ScreenFeedOptions[] = [];
  closed = 0;
  connect = (options: ScreenFeedOptions) => {
    this.opened.push(options);
    return { close: () => { this.closed += 1; } };
  };
  get current() { return this.opened.at(-1)!; }
  live(event: LiveEvent) { this.current.onLive(event); }
  status(connected: boolean) { this.current.onStatus?.(connected); }
}

describe('liveFeedHub', () => {
  let feed: FeedState[];
  let queryClient: QueryClient;
  let invalidated: unknown[];
  let fake: FakeFeed;
  let hub: ReturnType<typeof createLiveFeedHub>;
  const listen = (workspace = 'demo') => hub.subscribe(workspace, queryClient, (state) => feed.push(state));

  beforeEach(() => {
    vi.useFakeTimers();
    feed = [];
    invalidated = [];
    queryClient = new QueryClient();
    vi.spyOn(queryClient, 'invalidateQueries').mockImplementation(async (filters) => { invalidated.push(filters?.queryKey); });
    fake = new FakeFeed();
    hub = createLiveFeedHub(fake.connect);
  });
  afterEach(() => { vi.useRealTimers(); });

  it('opens one connection for everything that listens to a workspace, and closes it after the last one stops', () => {
    const stopStrip = listen();
    const stopBoard = listen();
    expect(fake.opened).toHaveLength(1);
    stopStrip();
    expect(fake.closed).toBe(0);
    stopBoard();
    expect(fake.closed).toBe(1);
    // Listening again opens a new one.
    listen();
    expect(fake.opened).toHaveLength(2);
  });

  it('keeps a connection for each workspace', () => {
    const stopOne = listen('one');
    listen('two');
    expect(fake.opened.map((options) => options.url(undefined))).toEqual([expect.stringContaining('/api/workspace/one/screen-events'), expect.stringContaining('/api/workspace/two/screen-events')]);
    stopOne();
    expect(fake.closed).toBe(1);
  });

  it('tells a listener at once what is kept, and then what changes', () => {
    listen();
    expect(feed).toEqual([EMPTY_FEED]);
    fake.status(true);
    fake.live({ type: 'screen', event: next('a') });
    expect(feed.at(-1)).toEqual({ connected: true, events: [next('a')] });
  });

  it('gives a listener that comes late the events the stream already sent, which it does not send again', () => {
    listen();
    fake.status(true);
    fake.live({ type: 'screen', event: next('a') });
    fake.live({ type: 'screen', event: next('b') });
    const late: FeedState[] = [];
    hub.subscribe('demo', queryClient, (state) => late.push(state));
    expect(fake.opened).toHaveLength(1);
    expect(late).toEqual([{ connected: true, events: [next('a'), next('b')] }]);
    fake.live({ type: 'screen', event: next('c') });
    expect(late.at(-1)!.events.map((event) => event.id)).toEqual(['a', 'b', 'c']);
  });

  it('keeps an event once, and never a board event', () => {
    listen();
    fake.live({ type: 'screen', event: next('a') });
    fake.live({ type: 'screen', event: next('a') });
    fake.live({ type: 'board', timestamp: '2026-10-23T10:00:00.000Z', revision: 3 });
    expect(feed.at(-1)!.events).toEqual([next('a')]);
  });

  it('forgets what it kept when the last listener goes, so the next one gets what the stream replays', () => {
    const stop = listen();
    fake.live({ type: 'screen', event: next('a') });
    stop();
    feed = [];
    listen();
    expect(feed).toEqual([EMPTY_FEED]);
  });

  it('refreshes drafts when a moved workspace reports a plan change', () => {
    listen();
    queryClient.setQueryData(planFileKey('demo'), { store: 'database' });
    fake.live({ type: 'plan', timestamp: '2026-10-23T10:00:00.000Z' });
    expect(invalidated).toContainEqual(planDraftsKey('demo'));
  });

  it('reads the board and its history once after a burst of board events', () => {
    listen();
    for (const revision of [2, 3, 4]) fake.live({ type: 'board', timestamp: '2026-10-23T10:00:00.000Z', revision });
    expect(invalidated).toEqual([]);
    vi.advanceTimersByTime(REFRESH_DELAY_MS - 1);
    expect(invalidated).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(invalidated).toEqual([boardKey('demo'), boardHistoryKey('demo')]);
    vi.advanceTimersByTime(5000);
    expect(invalidated).toEqual([boardKey('demo'), boardHistoryKey('demo')]);
  });

  it('reads the board again whenever the connection opens, without invalidating the plan when the workspace is not in its database', () => {
    listen();
    fake.status(true);
    expect(invalidated).toEqual([boardKey('demo')]);
    fake.status(false);
    expect(invalidated).toHaveLength(1);
    fake.status(true);
    expect(invalidated).toEqual([boardKey('demo'), boardKey('demo')]);
    expect(feed.map((state) => state.connected)).toEqual([false, true, false, true]);
  });

  it('also reads the plan again on (re)connect when the workspace is moved to its database', () => {
    queryClient.setQueryData(planFileKey('demo'), { store: 'database' });
    listen();
    fake.status(true);
    const refreshed = [boardKey('demo'), planFileKey('demo'), roadsKey('demo'), planDraftsKey('demo'), boardHistoryKey('demo')];
    expect(invalidated).toEqual(refreshed);
    fake.status(false);
    expect(invalidated).toHaveLength(refreshed.length);
    fake.status(true);
    expect(invalidated).toEqual([...refreshed, ...refreshed]);
  });

  it('also reads the plan again on (re)connect when only the cached board carries a database id', () => {
    queryClient.setQueryData(boardKey('demo'), { revision: 1, dbId: '0123456789abcdef', cards: [], links: [], positions: {} });
    listen();
    fake.status(true);
    expect(invalidated).toEqual([boardKey('demo'), planFileKey('demo'), roadsKey('demo'), planDraftsKey('demo'), boardHistoryKey('demo')]);
  });

  it('reads the plan and what hangs on it when the plan changes, and the facts after any event', () => {
    listen();
    fake.live({ type: 'plan', timestamp: '2026-10-23T10:00:00.000Z' });
    expect(invalidated).toContainEqual(planFileKey('demo'));
    expect(invalidated).toContainEqual(roadsKey('demo'));
    expect(invalidated).toContainEqual(boardHistoryKey('demo'));
    expect(invalidated).toContainEqual(['needs-you']);
    expect(invalidated).not.toContainEqual(progressFactsKey('demo'));
    vi.advanceTimersByTime(REFRESH_DELAY_MS);
    expect(invalidated).toContainEqual(progressFactsKey('demo'));
    invalidated.length = 0;
    fake.live({ type: 'screen', event: next('a') });
    fake.live({ type: 'screen', event: next('b') });
    vi.advanceTimersByTime(REFRESH_DELAY_MS);
    expect(invalidated).toEqual([progressFactsKey('demo')]);
  });

  it('reads nothing after the last listener has gone', () => {
    const stop = listen();
    fake.live({ type: 'board', timestamp: '2026-10-23T10:00:00.000Z', revision: 2 });
    fake.live({ type: 'screen', event: next('a') });
    stop();
    vi.advanceTimersByTime(10_000);
    expect(invalidated).toEqual([]);
  });

  it('restarts a cold history read when a live change arrives before the first snapshot returns', async () => {
    vi.useRealTimers();
    const realClient = new QueryClient();
    const fakeFeed = new FakeFeed();
    const stop = createLiveFeedHub(fakeFeed.connect).subscribe('demo', realClient, () => {});
    const queryKey = boardHistoryKey('demo');
    let finishFirst!: (revision: number) => void;
    const queryFn = vi.fn()
      .mockImplementationOnce(() => new Promise<number>((resolve) => { finishFirst = resolve; }))
      .mockResolvedValue(2);
    const observer = new QueryObserver(realClient, { queryKey, queryFn });
    const unsubscribe = observer.subscribe(() => {});
    try {
      fakeFeed.live({ type: 'plan', timestamp: '2026-10-23T10:00:00.000Z' });
      await vi.waitFor(() => expect(realClient.getQueryData(queryKey)).toBe(2));
      finishFirst(1);
      await Promise.resolve();
      expect(realClient.getQueryData(queryKey)).toBe(2);
    } finally {
      unsubscribe();
      stop();
      realClient.clear();
    }
  });

  it('can be stopped twice, and one stop does not end what another listener started', () => {
    const stop = listen();
    listen();
    stop();
    stop();
    expect(fake.closed).toBe(0);
  });

  it('refreshes commits and lifecycle freshness without triggering progress facts when a commits event arrives', () => {
    listen();
    fake.live({ type: 'commits', timestamp: '2026-10-23T10:00:00.000Z' } as unknown as LiveEvent);
    expect(invalidated).toEqual([recentCommitsKey('demo'), newsKey('demo'), ['workspace-lifecycle', 'demo']]);
    vi.advanceTimersByTime(REFRESH_DELAY_MS);
    expect(invalidated).toEqual([recentCommitsKey('demo'), newsKey('demo'), ['workspace-lifecycle', 'demo']]);
  });

  it('reads the Workspace files listing again on a files event, once for a burst, and nothing else', () => {
    listen();
    for (let i = 0; i < 5; i += 1) fake.live({ type: 'files', timestamp: `2026-10-23T10:00:0${i}.000Z` });
    expect(invalidated).toEqual([]);
    vi.advanceTimersByTime(REFRESH_DELAY_MS);
    expect(invalidated).toEqual([workspaceFilesKey('demo')]);
  });

  it('re-invalidates after an in-flight cold recentCommits fetch resolves with prsPending=true when commits SSE arrived mid-flight', async () => {
    vi.useRealTimers();
    const realClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const realFake = new FakeFeed();
    const realHub = createLiveFeedHub(realFake.connect);

    let resolveFirst!: (value: unknown) => void;
    let calls = 0;
    const queryFn = () => {
      calls += 1;
      if (calls === 1) {
        return new Promise((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve({
        at: '2026-10-23T10:00:02.000Z',
        from: '2026-10-20T10:00:00.000Z',
        commits: [{ repo: 'demo', prsPending: undefined, pullRequests: [{ number: 42, title: 'Settled PR', state: 'OPEN', url: 'https://github.com/o/r/pull/42' }], commits: [], more: 0 }],
      });
    };

    const observer = new QueryObserver(realClient, { queryKey: recentCommitsKey('demo'), queryFn });
    const unsubObserver = observer.subscribe(() => {});
    const stop = realHub.subscribe('demo', realClient, () => {});

    // commits SSE arrives while cold fetch (data === undefined) is still in flight
    realFake.live({ type: 'commits', timestamp: '2026-10-23T10:00:01.000Z' });

    resolveFirst({
      at: '2026-10-23T10:00:00.000Z',
      from: '2026-10-20T10:00:00.000Z',
      commits: [{ repo: 'demo', prsPending: true, commits: [], more: 0 }],
    });
    await vi.waitFor(() => {
      expect(calls).toBe(2);
    });
    const data = realClient.getQueryData<{ commits: Array<{ prsPending?: boolean; pullRequests?: Array<{ number: number }> }> }>(recentCommitsKey('demo'));
    expect(data?.commits[0]?.prsPending).toBeUndefined();
    expect(data?.commits[0]?.pullRequests?.[0]?.number).toBe(42);

    unsubObserver();
    stop();
    realClient.clear();
  });

  it('invokes registered reactions and stops calling them after unregistering', () => {
    const events: string[] = [];
    const unregister = registerLiveFeedReaction({
      onBoard: (ws) => events.push(`board:${ws}`),
      onConnected: (ws) => events.push(`connected:${ws}`),
    });
    try {
      listen();
      fake.status(true);
      fake.live({ type: 'board', timestamp: '2026-10-23T10:00:00.000Z', revision: 1 });
      vi.advanceTimersByTime(REFRESH_DELAY_MS);
      expect(events).toEqual(['connected:demo', 'board:demo']);
    } finally {
      unregister();
    }
    events.length = 0;
    fake.status(false);
    fake.status(true);
    fake.live({ type: 'board', timestamp: '2026-10-23T10:00:01.000Z', revision: 2 });
    vi.advanceTimersByTime(REFRESH_DELAY_MS);
    expect(events).toEqual([]);
  });
});
