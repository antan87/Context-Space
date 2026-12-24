/**
 * Pure parsers and resolvers for pull request links, suggestion chips, and deep-link targets in the chat.
 */
import type {
  PullRequestComment,
  PullRequestListItem,
  PullRequestReview,
  PullRequestThread,
  PullRequestView,
} from './pullRequests.js';
import type { PullRequestTab } from '../../../../src/shared/screen.js';

export type ParsedPullRequestLink =
  | { kind: 'pr'; hostRepo: string; number: number; url: string }
  | { kind: 'review-comment'; hostRepo: string; number: number; commentId: string; numericId: string; url: string }
  | { kind: 'issue-comment'; hostRepo: string; number: number; commentId: string; numericId: string; url: string }
  | { kind: 'review'; hostRepo: string; number: number; commentId: string; numericId: string; url: string };

export type WorkspacePullRequestLink = ParsedPullRequestLink & {
  repo: string;
  pr: PullRequestListItem;
};

export interface PullRequestSuggestion {
  id: 'reviewer' | 'changed' | 'left';
  text: string;
}

export interface PullRequestOpenTarget {
  repo?: string;
  number?: number;
  tab?: PullRequestTab;
  path?: string;
  line?: number;
  comment?: string;
}

export interface ResolvedPullRequestTarget {
  tab: PullRequestTab;
  file: string | null;
  spot: { line: number; side: 'LEFT' | 'RIGHT' } | null;
  commentUrl: string | null;
}

export type MatchedPullRequestComment =
  | { kind: 'thread'; thread: PullRequestThread; comment: PullRequestComment; reply?: PullRequestComment }
  | { kind: 'issue-comment'; comment: PullRequestComment }
  | { kind: 'review'; review: PullRequestReview };

const GITHUB_PR_PATH = /^\/([^/]+\/[^/]+)\/pull\/(\d+)\/?$/;
const TRAILING_PUNCTUATION = /[.,;:!?)}\]]+$/;

function decodeAzureSegment(raw: string): string | null {
  try {
    const decoded = decodeURIComponent(raw);
    if (!decoded || decoded === '.' || decoded === '..' || /[/\\]/.test(decoded)) return null;
    return decoded;
  } catch {
    return null;
  }
}

function parseAzurePullRequestUrl(parsed: URL): ParsedPullRequestLink | null {
  const host = parsed.hostname.toLowerCase();
  const segments = parsed.pathname.split('/').filter(Boolean);
  let rawOrg: string | undefined;
  let rawProject: string | undefined;
  let rawRepo: string | undefined;
  let rawId: string | undefined;

  if (host === 'dev.azure.com') {
    if (segments.length !== 6 || segments[2]?.toLowerCase() !== '_git' || segments[4]?.toLowerCase() !== 'pullrequest') return null;
    [rawOrg, rawProject, , rawRepo, , rawId] = segments;
  } else if (host.endsWith('.visualstudio.com')) {
    const org = parsed.hostname.slice(0, -'.visualstudio.com'.length);
    if (!org || org.includes('.')) return null;
    rawOrg = org;
    if (
      segments.length === 6
      && segments[0]?.toLowerCase() === 'defaultcollection'
      && segments[2]?.toLowerCase() === '_git'
      && segments[4]?.toLowerCase() === 'pullrequest'
    ) {
      [, rawProject, , rawRepo, , rawId] = segments;
    } else if (
      segments.length === 5
      && segments[0]?.toLowerCase() !== 'defaultcollection'
      && segments[1]?.toLowerCase() === '_git'
      && segments[3]?.toLowerCase() === 'pullrequest'
    ) {
      [rawProject, , rawRepo, , rawId] = segments;
    } else {
      return null;
    }
  } else {
    return null;
  }

  if (!rawOrg || !rawProject || !rawRepo || !rawId || !/^\d+$/.test(rawId)) return null;
  const org = decodeAzureSegment(rawOrg);
  const project = decodeAzureSegment(rawProject);
  const repo = decodeAzureSegment(rawRepo);
  if (!org || !project || !repo) return null;
  const number = Number(rawId);
  if (!Number.isInteger(number) || number < 1) return null;

  const hostRepo = `${org}/${project}/${repo}`;
  const baseUrl = `https://dev.azure.com/${encodeURIComponent(org)}/${encodeURIComponent(project)}/_git/${encodeURIComponent(repo)}/pullrequest/${number}`;
  if (parsed.searchParams.has('discussionId')) {
    const discussionId = parsed.searchParams.get('discussionId');
    if (!discussionId || !/^\d+$/.test(discussionId)) return null;
    if (!parsed.hash) {
      return {
        kind: 'review-comment',
        hostRepo,
        number,
        commentId: `discussionId=${discussionId}`,
        numericId: discussionId,
        url: `${baseUrl}?discussionId=${discussionId}`,
      };
    }
    const commentMatch = /^#comment-(\d+)$/.exec(parsed.hash);
    if (!commentMatch) return null;
    return {
      kind: 'review-comment',
      hostRepo,
      number,
      commentId: `discussionId=${discussionId}#comment-${commentMatch[1]!}`,
      numericId: commentMatch[1]!,
      url: `${baseUrl}?discussionId=${discussionId}#comment-${commentMatch[1]!}`,
    };
  }
  if (parsed.hash) return null;
  return { kind: 'pr', hostRepo, number, url: baseUrl };
}

/** Parses a GitHub or Azure DevOps pull request or PR comment URL; returns null for other hosts, paths or fragments. */
export function parsePullRequestUrl(raw: string): ParsedPullRequestLink | null {
  const cleaned = raw.trim().replace(TRAILING_PUNCTUATION, '');
  if (!cleaned) return null;
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (host === 'dev.azure.com' || host.endsWith('.visualstudio.com')) {
    return parseAzurePullRequestUrl(parsed);
  }
  if (host !== 'github.com') {
    return null;
  }
  const pathMatch = GITHUB_PR_PATH.exec(parsed.pathname);
  if (!pathMatch) return null;
  const hostRepo = pathMatch[1]!;
  const number = Number(pathMatch[2]);
  if (!Number.isInteger(number) || number < 1) return null;

  const baseUrl = `${parsed.origin}/${hostRepo}/pull/${number}`;
  const hash = parsed.hash;
  if (!hash) {
    return { kind: 'pr', hostRepo, number, url: baseUrl };
  }
  const reviewComment = /^#(discussion_r(\d+))$/.exec(hash);
  if (reviewComment) {
    return {
      kind: 'review-comment',
      hostRepo,
      number,
      commentId: reviewComment[1]!,
      numericId: reviewComment[2]!,
      url: `${baseUrl}#${reviewComment[1]!}`,
    };
  }
  const issueComment = /^#(issuecomment-(\d+))$/.exec(hash);
  if (issueComment) {
    return {
      kind: 'issue-comment',
      hostRepo,
      number,
      commentId: issueComment[1]!,
      numericId: issueComment[2]!,
      url: `${baseUrl}#${issueComment[1]!}`,
    };
  }
  const review = /^#(pullrequestreview-(\d+))$/.exec(hash);
  if (review) {
    return {
      kind: 'review',
      hostRepo,
      number,
      commentId: review[1]!,
      numericId: review[2]!,
      url: `${baseUrl}#${review[1]!}`,
    };
  }
  return null;
}

/** Returns the workspace PR match for a GitHub PR/comment URL, or null for links outside this workspace. */
export function matchWorkspacePullRequestLink(
  raw: string,
  workspacePrs: readonly PullRequestListItem[],
): WorkspacePullRequestLink | null {
  const link = parsePullRequestUrl(raw);
  if (!link) return null;
  const targetHostRepo = link.hostRepo.toLowerCase();
  for (const pr of workspacePrs) {
    if (pr.number !== link.number) continue;
    const prLink = parsePullRequestUrl(pr.url);
    if (!prLink || prLink.hostRepo.toLowerCase() !== targetHostRepo) continue;
    return { ...link, repo: pr.repo, pr };
  }
  return null;
}

const KNOWN_REVIEWER_BOTS: Readonly<Record<string, string>> = {
  coderabbitai: 'CodeRabbit',
  copilot: 'Copilot',
  'github-copilot': 'Copilot',
  'copilot-pull-request-reviewer': 'Copilot',
  'github-advanced-security': 'CodeQL',
  codeql: 'CodeQL',
  'sourcery-ai': 'Sourcery',
  'greptile-apps': 'Greptile',
  'qodo-merge-pro': 'Qodo',
  codiumai: 'Qodo',
  'ellipsis-dev': 'Ellipsis',
  'cubic-dev-ai': 'Cubic',
  bugbot: 'Bugbot',
  cursor: 'Bugbot',
  claude: 'Claude',
  codex: 'Codex',
};

export function reviewerBotDisplayName(author: string): string | null {
  const trimmed = author.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  const isBracketBot = lower.endsWith('[bot]');
  const bare = isBracketBot ? lower.slice(0, -5) : lower;
  const known = KNOWN_REVIEWER_BOTS[bare];
  if (known) return known;
  if (isBracketBot) return trimmed.slice(0, -5);
  return null;
}

/** Up to three quiet suggestion chips for an open pull request. */
export function pullRequestSuggestions(pr: PullRequestView | null | undefined): PullRequestSuggestion[] {
  if (!pr || pr.state !== 'OPEN') return [];
  const allAuthors: string[] = [];
  for (const thread of pr.threads) {
    for (const comment of thread.comments) allAuthors.push(comment.author);
  }
  for (const review of pr.reviews) allAuthors.push(review.author);
  for (const comment of pr.issueComments ?? []) allAuthors.push(comment.author);

  const suggestions: PullRequestSuggestion[] = [];
  if (allAuthors.length > 0) {
    const botCounts = new Map<string, number>();
    for (const author of allAuthors) {
      const bot = reviewerBotDisplayName(author);
      if (bot) botCounts.set(bot, (botCounts.get(bot) ?? 0) + 1);
    }
    let topBot: string | null = null;
    let topCount = 0;
    for (const [bot, count] of botCounts) {
      if (count > topCount) {
        topBot = bot;
        topCount = count;
      }
    }
    suggestions.push({
      id: 'reviewer',
      text: topBot ? `What did ${topBot} say?` : 'What did the reviewers say?',
    });
  }
  suggestions.push(
    { id: 'changed', text: 'What changed?' },
    { id: 'left', text: "What's left before merge?" },
  );
  return suggestions;
}

/** Normalizes suggestion text for matching asked messages across apostrophe styles and whitespace. */
export function normalizeSuggestionText(text: string): string {
  return text.trim().replace(/’/g, "'").replace(/\s+/g, ' ').toLowerCase();
}

function azureCommentKeyOf(value: string): { discussionId: string; commentId?: string } | null {
  if (/^https?:\/\//i.test(value)) {
    try {
      const parsed = new URL(value);
      const discussionId = parsed.searchParams.get('discussionId');
      if (!discussionId || !/^\d+$/.test(discussionId)) return null;
      if (!parsed.hash) return { discussionId };
      const commentMatch = /^#comment-(\d+)$/.exec(parsed.hash);
      return commentMatch ? { discussionId, commentId: commentMatch[1]! } : null;
    } catch {
      return null;
    }
  }
  const match = /^\??discussionId=(\d+)(?:#comment-(\d+))?$/i.exec(value);
  return match ? { discussionId: match[1]!, commentId: match[2] } : null;
}

function commentFragmentOf(url: string): { fragment: string; numericId: string } | null {
  const hashIndex = url.indexOf('#');
  if (hashIndex < 0) return null;
  const fragment = url.slice(hashIndex + 1);
  const match = /^(?:discussion_r|issuecomment-|pullrequestreview-)(\d+)$/.exec(fragment);
  if (!match) return null;
  return { fragment, numericId: match[1]! };
}

function commentMatchesQuery(url: string, query: string): boolean {
  const trimmed = query.trim().replace(TRAILING_PUNCTUATION, '');
  if (!trimmed) return false;
  if (url === trimmed) return true;
  const azureUrl = azureCommentKeyOf(url);
  if (azureUrl) {
    const azureQuery = azureCommentKeyOf(trimmed);
    if (!azureQuery || azureUrl.discussionId !== azureQuery.discussionId) return false;
    if (/^https?:\/\//i.test(trimmed)) {
      const parsedUrl = parsePullRequestUrl(url);
      const parsedQuery = parsePullRequestUrl(trimmed);
      if (!parsedUrl || !parsedQuery || parsedUrl.hostRepo.toLowerCase() !== parsedQuery.hostRepo.toLowerCase() || parsedUrl.number !== parsedQuery.number) {
        return false;
      }
    }
    return azureQuery.commentId === undefined || azureUrl.commentId === azureQuery.commentId;
  }
  const parsed = commentFragmentOf(url);
  if (!parsed) return false;
  const hashIndex = trimmed.indexOf('#');
  const needle = hashIndex >= 0 ? trimmed.slice(hashIndex + 1) : trimmed;
  if (parsed.fragment.toLowerCase() === needle.toLowerCase()) return true;
  return /^\d+$/.test(needle) && parsed.numericId === needle;
}

/** Finds a review comment, issue comment or review inside a loaded pull request by id or URL. */
export function findCommentInPullRequest(pr: PullRequestView, commentQuery: string): MatchedPullRequestComment | null {
  for (const thread of pr.threads) {
    const index = thread.comments.findIndex((comment) => commentMatchesQuery(comment.url, commentQuery));
    if (index >= 0) {
      const comment = thread.comments[index]!;
      const reply = thread.comments.length > index + 1 ? thread.comments[thread.comments.length - 1] : undefined;
      return { kind: 'thread', thread, comment, ...(reply ? { reply } : {}) };
    }
  }
  for (const comment of pr.issueComments ?? []) {
    if (commentMatchesQuery(comment.url, commentQuery)) {
      return { kind: 'issue-comment', comment };
    }
  }
  for (const review of pr.reviews) {
    if (commentMatchesQuery(review.url, commentQuery)) {
      return { kind: 'review', review };
    }
  }
  return null;
}

/** Resolves a PR deep-link request against a loaded pull request into tab, file, line spot and highlighted comment URL. */
export function resolvePullRequestTarget(
  pr: PullRequestView,
  target: Pick<PullRequestOpenTarget, 'tab' | 'path' | 'line' | 'comment'>,
): ResolvedPullRequestTarget {
  if (target.comment) {
    const found = findCommentInPullRequest(pr, target.comment);
    if (found) {
      if (found.kind === 'thread') {
        if (!found.thread.path || target.tab === 'comments' || target.tab === 'checks') {
          return { tab: target.tab === 'checks' ? 'checks' : 'comments', file: null, spot: null, commentUrl: found.comment.url };
        }
        return {
          tab: 'code',
          file: found.thread.path,
          spot: found.thread.line !== null ? { line: found.thread.line, side: found.thread.side } : null,
          commentUrl: found.comment.url,
        };
      }
      const commentUrl = found.kind === 'issue-comment' ? found.comment.url : found.review.url;
      return { tab: target.tab ?? 'comments', file: null, spot: null, commentUrl };
    }
    return { tab: target.tab ?? 'comments', file: null, spot: null, commentUrl: null };
  }
  if (target.path) {
    const prefix = `${pr.repo.toLowerCase()}/`;
    const known = (path: string) => pr.files.some((f) => f.path === path) || pr.threads.some((t) => t.path === path);
    const unprefixed = target.path.toLowerCase().startsWith(prefix) ? target.path.slice(prefix.length) : null;
    const file = !known(target.path) && unprefixed && known(unprefixed) ? unprefixed : target.path;
    return {
      tab: target.tab ?? 'code',
      file,
      spot: target.line !== undefined ? { line: target.line, side: 'RIGHT' } : null,
      commentUrl: null,
    };
  }
  return {
    tab: target.tab ?? 'code',
    file: null,
    spot: null,
    commentUrl: null,
  };
}

/** First non-empty line of a comment body, cleaned of leading heading/quote/bold markdown markers. */
export function firstCommentLine(body: string): string {
  // A GitHub alert marker such as "> [!IMPORTANT]" (CodeRabbit opens with one) is not the comment's first words.
  const alert = /^\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/i;
  const raw = body.split(/\r?\n/)
    .map((line) => line.trim().replace(/^>\s*/, '').replace(alert, '').trim())
    .find(Boolean) ?? '';
  return raw
    .replace(/^#{1,6}\s+/, '')
    .replace(/^[-*+]\s+/, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/(^|\s)\*([^*\n]+)\*(?=\s|[.,;:!?)]|$)/g, '$1$2')
    .trim();
}
