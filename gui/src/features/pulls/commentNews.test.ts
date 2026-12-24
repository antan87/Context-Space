import { describe, expect, it } from 'vitest';
import { createPullRequestNewsStore, MAX_REMEMBERED_COMMENTS, MAX_REMEMBERED_IN_ALL, pullRequestNews, PULL_REQUEST_NEWS_KEY, type SeenComments } from './commentNews.js';
import type { PullRequestComment, PullRequestThread, PullRequestView } from './pullRequests.js';

const URL = 'https://github.com/o/r/pull/7';
let next = 0;
const said = (author: string, more: Partial<PullRequestComment> = {}): PullRequestComment =>
  ({ author, body: 'Text', at: '2026-12-23T10:00:00Z', url: `${URL}#discussion_r${++next}`, ...more });
const thread = (comments: PullRequestComment[], more: Partial<PullRequestThread> = {}): PullRequestThread =>
  ({ path: 'src/draft.ts', line: 40, side: 'RIGHT', resolved: false, outdated: false, comments, ...more });
type View = Pick<PullRequestView, 'url' | 'repo' | 'number' | 'state' | 'threads' | 'reviews' | 'issueComments'>;
const view = (more: Partial<View> = {}): View => ({ url: URL, repo: 'app', number: 7, state: 'OPEN', threads: [], reviews: [], ...more });
const LOOKED: SeenComments = { [URL]: [] };
const text = (v: View, seen: SeenComments = LOOKED) => pullRequestNews(v, seen)?.text;

describe('pullRequestNews', () => {
  it('says who commented, on what and where, and opens it at its line', () => {
    const comment = said('coderabbitai');
    expect(pullRequestNews(view({ threads: [thread([comment])] }), LOOKED)).toEqual({
      text: 'CodeRabbit commented on #7 · draft.ts line 40',
      target: { repo: 'app', number: 7, comment: comment.url },
      at: Date.parse('2026-12-23T10:00:00Z'),
    });
    expect(text(view({ threads: [thread([said('dana')], { side: 'LEFT' })] }))).toBe('dana commented on #7 · draft.ts old line 40');
    expect(text(view({ threads: [thread([said('dana')], { line: null, outdated: true })] }))).toBe('dana commented on #7 · draft.ts');
  });

  it('counts several, names their file only when it is one, and opens the list', () => {
    const same = view({ threads: [thread([said('dana')]), thread([said('dana')], { line: 9 })] });
    expect(pullRequestNews(same, LOOKED)).toMatchObject({ text: 'dana left 2 comments on #7 · draft.ts', target: { tab: 'comments' } });
    const spread = view({ threads: [thread([said('a')]), thread([said('b')], { path: 'x.ts' }), thread([said('c')])] });
    expect(text(spread)).toBe('a and 2 others left 3 comments on #7');
  });

  it('is quiet about what is resolved, answered by us, our own, seen, or on a closed pull request', () => {
    expect(text(view({ threads: [thread([said('dana')], { resolved: true })] }))).toBeUndefined();
    expect(text(view({ threads: [thread([said('dana'), said('me', { mine: true })])] }))).toBeUndefined();
    expect(text(view({ issueComments: [said('me', { mine: true })] }))).toBeUndefined();
    expect(text(view({ threads: [thread([said('dana', { url: `${URL}#x` })])] }), { [URL]: ['#x'] })).toBeUndefined();
    expect(text(view({ state: 'MERGED', threads: [thread([said('dana')])] }))).toBeUndefined();
    // An answer to our answer is news again, and only that one.
    expect(text(view({ threads: [thread([said('dana'), said('me', { mine: true }), said('dana')])] }))).toBe('dana commented on #7 · draft.ts line 40');
  });

  it('on the first look, only open conversations are news', () => {
    const general = [said('dana')];
    expect(text(view({ issueComments: general }), {})).toBeUndefined();
    expect(text(view({ issueComments: general }))).toBe('dana commented on #7');
    expect(text(view({ issueComments: general, threads: [thread([said('bo')])] }), {})).toBe('bo commented on #7 · draft.ts line 40');
  });

  it('does not count a review beside its own comments', () => {
    const review = { ...said('coderabbitai'), state: 'commented' };
    expect(text(view({ reviews: [review], threads: [thread([said('coderabbitai', { review: review.url })])] }))).toBe('CodeRabbit commented on #7 · draft.ts line 40');
    // Another review by the same author is another thing said.
    expect(text(view({ reviews: [review], threads: [thread([said('coderabbitai', { review: `${URL}#older` })])] }))).toBe('CodeRabbit left 2 comments on #7');
    expect(text(view({ reviews: [review] }))).toBe('CodeRabbit commented on #7');
    // A general comment stands on its own, whoever wrote it.
    expect(text(view({ issueComments: [said('dana')], threads: [thread([said('dana')])] }))).toBe('dana left 2 comments on #7');
  });
});

describe('what was seen', () => {
  const storage = () => {
    const data = new Map<string, string>();
    return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); } };
  };

  it('starts from the general comments there already, and keeps open conversations as news until seen', () => {
    const store = createPullRequestNewsStore(storage());
    const v = view({ issueComments: [said('dana')], threads: [thread([said('bo')])] });
    store.startFrom(v);
    expect(text(v, store.getSeen())).toBe('bo commented on #7 · draft.ts line 40');
    store.markSeen(v);
    expect(text(v, store.getSeen())).toBeUndefined();
    const later = view({ ...v, issueComments: [...v.issueComments!, said('dana')] });
    // A second look starts nothing over.
    store.startFrom(later);
    expect(text(later, store.getSeen())).toBe('dana commented on #7');
  });

  it('adds to what another window saw instead of writing over it', () => {
    const shared = storage();
    const [one, two] = [createPullRequestNewsStore(shared), createPullRequestNewsStore(shared)];
    const [a, b] = [view({ threads: [thread([said('a')])] }), view({ threads: [thread([said('b')])] })];
    one.markSeen(a);
    two.markSeen(b);
    one.reload();
    expect([text(a, one.getSeen()), text(b, one.getSeen())]).toEqual([undefined, undefined]);
  });

  it('takes the first look of another window, so what came after it is news in both', () => {
    const shared = storage();
    const [one, two] = [createPullRequestNewsStore(shared), createPullRequestNewsStore(shared)];
    const before = said('dana');
    one.startFrom(view({ issueComments: [before] }));
    const now = view({ issueComments: [before, said('bo')] });
    two.startFrom(now);
    expect(text(now, two.getSeen())).toBe('bo commented on #7');
  });

  it('remembers many pull requests, and forgets the oldest only when all together are too much', () => {
    const store = createPullRequestNewsStore(storage());
    const other = (n: number, count: number) => view({ url: `${URL}${n}`, issueComments: Array.from({ length: count }, () => said('a')) });
    for (let n = 0; n < 300; n += 1) store.startFrom(other(n, 1));
    expect(Object.keys(store.getSeen())).toHaveLength(300);
    store.markSeen(other(300, MAX_REMEMBERED_IN_ALL - 200));
    expect(Object.keys(store.getSeen())).toHaveLength(100);
    store.markSeen(other(301, MAX_REMEMBERED_IN_ALL + 50));
    expect(Object.keys(store.getSeen())).toEqual([`${URL}301`]);
  });

  it('keeps what was seen when a write fails after an earlier one worked', () => {
    const shared = storage();
    let full = false;
    const store = createPullRequestNewsStore({ getItem: shared.getItem, setItem: (key, value) => { if (full) throw new Error('full'); shared.setItem(key, value); } });
    const [first, second] = [thread([said('a')]), thread([said('b')])];
    store.startFrom(view());
    full = true;
    store.markSeen(view({ threads: [first] }));
    store.markSeen(view({ threads: [second] }));
    // Another window saves something of its own meanwhile.
    createPullRequestNewsStore(shared).markSeen(view({ threads: [thread([said('c')])] }));
    store.reload();
    expect(text(view({ threads: [first, second] }), store.getSeen())).toBeUndefined();
  });

  it('remembers every comment of a very long pull request, and still notices the next one', () => {
    const store = createPullRequestNewsStore(storage());
    const long = Array.from({ length: MAX_REMEMBERED_COMMENTS + 50 }, () => thread([said('a')]));
    store.markSeen(view({ threads: long }));
    expect(text(view({ threads: long }), store.getSeen())).toBeUndefined();
    expect(text(view({ threads: [...long, thread([said('b')])] }), store.getSeen())).toBe('b commented on #7 · draft.ts line 40');
  });

  it('works without storage, and with damaged storage', () => {
    const v = view({ threads: [thread([said('a')])] });
    const damaged = storage();
    damaged.setItem(PULL_REQUEST_NEWS_KEY, '{"x":');
    for (const store of [createPullRequestNewsStore(damaged), createPullRequestNewsStore({ getItem: () => { throw new Error('no'); }, setItem: () => { throw new Error('no'); } })]) {
      store.markSeen(v);
      expect(text(v, store.getSeen())).toBeUndefined();
    }
  });
});
