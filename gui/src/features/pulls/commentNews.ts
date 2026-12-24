/**
 * What is new on the work's pull requests since the person last looked, for the quiet line above the message box:
 * comments by someone else that nobody here has answered, resolved or seen. The same for GitHub and Azure DevOps,
 * since both arrive as a `PullRequestView`.
 */
import type { PullRequestComment, PullRequestReview, PullRequestThread, PullRequestView } from './pullRequests.js';
import { reviewerBotDisplayName, type PullRequestOpenTarget } from './pullRequestLinks.js';

export const PULL_REQUEST_NEWS_KEY = 'contextspace.pull-request-news';
/** How many comments of one pull request, and of all together, are remembered as seen (about 300 kB). */
export const MAX_REMEMBERED_COMMENTS = 500;
export const MAX_REMEMBERED_IN_ALL = 10_000;

type NewsView = Pick<PullRequestView, 'url' | 'repo' | 'number' | 'state' | 'threads' | 'reviews' | 'issueComments'>;

/** The comments already seen, by pull request address. One not in here has not been looked at before. */
export type SeenComments = Readonly<Record<string, readonly string[]>>;

export interface PullRequestNewsItem {
  /** "CodeRabbit commented on #12 · draft.ts line 40" */
  text: string;
  /** Where Show goes. */
  target: PullRequestOpenTarget;
  /** When the newest of it was written (ms), so the freshest pull request speaks first. */
  at: number;
}

const fileName = (path: string) => path.split('/').pop() ?? path;
const nameOf = (author: string) => reviewerBotDisplayName(author) ?? author;
/** Comments are remembered by the part of their address after the pull request's own, which is short. */
const idOf = (view: NewsView, url: string) => (url.startsWith(view.url) ? url.slice(view.url.length) : url);
const general = (view: NewsView): Array<PullRequestComment | PullRequestReview> => [...(view.issueComments ?? []), ...view.reviews];
const everything = (view: NewsView) => [...view.threads.flatMap(({ comments }) => comments), ...general(view)];

/** What was said in a conversation after our own last words there; nothing once it is resolved. */
function unanswered(thread: PullRequestThread): PullRequestComment[] {
  if (thread.resolved) return [];
  return thread.comments.slice(thread.comments.findLastIndex((comment) => comment.mine) + 1);
}

function people(authors: readonly string[]): string {
  const names = [...new Set(authors.map(nameOf))];
  if (names.length <= 2) return names.join(' and ');
  return `${names[0]} and ${names.length - 1} others`;
}

/**
 * The news of one pull request, or null. An open conversation counts even on the first look, since it still waits for
 * an answer; general comments and reviews count only when they came after that first look.
 */
export function pullRequestNews(view: NewsView, seen: SeenComments): PullRequestNewsItem | null {
  if (view.state !== 'OPEN') return null;
  const known = seen[view.url];
  const isNew = (comment: { url: string }) => !known?.includes(idOf(view, comment.url));
  const inThreads = view.threads.flatMap((thread) => unanswered(thread).filter(isNew).map((comment) => ({ comment, thread })));
  // A review and its comments arrive together: the comments already say it.
  const told = new Set(inThreads.map(({ comment }) => comment.review));
  const others = known === undefined ? [] : [...(view.issueComments ?? []), ...view.reviews.filter(({ url }) => !told.has(url))]
    .filter((comment) => !comment.mine && isNew(comment));
  const all = [...inThreads.map(({ comment }) => comment), ...others];
  if (all.length === 0) return null;

  const paths = new Set(inThreads.map(({ thread }) => thread.path));
  const first = inThreads[0];
  const path = others.length === 0 && paths.size === 1 ? first!.thread.path : '';
  const line = all.length === 1 && first && first.thread.line !== null
    ? ` ${first.thread.side === 'LEFT' ? 'old line' : 'line'} ${first.thread.line}` : '';
  const place = path ? ` · ${fileName(path)}${line}` : '';
  const did = all.length === 1 ? 'commented' : `left ${all.length} comments`;
  return {
    text: `${people(all.map(({ author }) => author))} ${did} on #${view.number}${place}`,
    // One comment opens at its line in the code; several open as the list of comments.
    target: { repo: view.repo, number: view.number, comment: all[0]!.url, ...(all.length > 1 || !path ? { tab: 'comments' as const } : {}) },
    at: Math.max(0, ...all.map(({ at }) => Date.parse(at) || 0)),
  };
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

/** Browser storage can be missing or throw (private windows, sandboxes); the store then lives in memory. */
function browserStorage(): StorageLike | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

function read(storage: StorageLike | undefined): SeenComments | null {
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(PULL_REQUEST_NEWS_KEY) ?? 'null');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string[]] =>
      Array.isArray(entry[1]) && entry[1].every((id) => typeof id === 'string')));
  } catch {
    return null;
  }
}

/** What either of them knows; of one pull request, the newest ids last. */
function joined(stored: SeenComments, session: SeenComments): SeenComments {
  return Object.fromEntries(Object.entries({ ...stored, ...session }).map(([url, ids]) => [url, [...new Set([...(stored[url] ?? []), ...ids])]]));
}

/** Forgets the pull requests looked at longest ago, and never the last one. Each also counts as one, for its address. */
function withinLimit(entries: Array<[string, readonly string[]]>): SeenComments {
  let total = 0;
  let from = entries.length;
  while (from > 0 && (from === entries.length || total + entries[from - 1]![1].length + 1 <= MAX_REMEMBERED_IN_ALL)) {
    from -= 1;
    total += entries[from]![1].length + 1;
  }
  return Object.fromEntries(entries.slice(from));
}

export function createPullRequestNewsStore(storage: StorageLike | undefined = browserStorage()) {
  let seen: SeenComments = read(storage) ?? {};
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());

  function remember(view: NewsView, comments: ReadonlyArray<{ url: string }>) {
    // Another window may have written since, and a write of this one may have failed: what either knows stays seen.
    const known = joined(read(storage) ?? {}, seen);
    const now = new Set(comments.map(({ url }) => idOf(view, url)));
    if (seen[view.url] && [...now].every((id) => seen[view.url]!.includes(id))) return;
    // The newest are last, and those are the ones kept; never fewer than this read holds, or one of them would be news again.
    const ids = [...(known[view.url] ?? []).filter((id) => !now.has(id)), ...now].slice(-Math.max(MAX_REMEMBERED_COMMENTS, now.size));
    const rest = Object.entries(known).filter(([url]) => url !== view.url);
    seen = withinLimit([...rest, [view.url, ids]]);
    try {
      storage?.setItem(PULL_REQUEST_NEWS_KEY, JSON.stringify(seen));
    } catch {
      // Non-fatal: it still holds for this session.
    }
    notify();
  }

  return {
    getSeen: (): SeenComments => seen,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    /** The first look at a pull request: its general comments so far are not news later. */
    startFrom: (view: NewsView) => {
      if (seen[view.url] !== undefined) return;
      // Another window may have had the first look: what came since then is news here too.
      const stored = read(storage) ?? {};
      if (stored[view.url] === undefined) remember(view, general(view));
      else { seen = joined(stored, seen); notify(); }
    },
    /** The person has seen everything this read holds. */
    markSeen: (view: NewsView) => remember(view, everything(view)),
    /** Takes in what another window has seen. What this one could not save stays seen too. */
    reload: () => {
      seen = joined(read(storage) ?? {}, seen);
      notify();
    },
  };
}

export const pullRequestNewsSeen = createPullRequestNewsStore();

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === PULL_REQUEST_NEWS_KEY || event.key === null) pullRequestNewsSeen.reload();
  });
}
