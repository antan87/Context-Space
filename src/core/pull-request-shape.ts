/**
 * @module core/pull-request-shape
 * What a pull request looks like to the app, whichever host it comes from, and the two pure readers both hosts share:
 * a unified diff (`parseUnifiedDiff`) and a comment's text (`plainCommentBody`).
 */

import type { PullRequestState } from './merge-detection.js';

/** One pull request of a workspace repository, for the list. */
export interface PullRequestListItem {
  host?: 'github' | 'azure';
  repo: string;
  number: number;
  title: string;
  state: PullRequestState;
  url: string;
  /** The branch it is from, when the repository has moved on to another one since. */
  earlierBranch?: string;
}

/** Why a repository shows no pull request, said to the person. */
export interface PullRequestRepoNote {
  repo: string;
  note: string;
}

export interface PullRequestList {
  pullRequests: PullRequestListItem[];
  notes: PullRequestRepoNote[];
  /** True while `gh` is still answering for a repository: ask again shortly. */
  pending: boolean;
  hosts?: Array<'github' | 'azure'>;
  /**
   * The repositories whose list GitHub gave, with when (ISO). Its states are as of then. `whole` when nothing was left
   * out: a pull request missing from such a list has left this work's branches; one missing from any other may only be unread.
   */
  seen: Array<{ repo: string; at: string; whole: boolean }>;
}

export type DiffLineKind = ' ' | '+' | '-';
export interface DiffLine {
  kind: DiffLineKind;
  text: string;
  /** The line's number in the old file (context and removed lines). */
  old?: number;
  /** The line's number in the new file (context and added lines). */
  new?: number;
}
export interface DiffHunk {
  /** The text after the second `@@`, usually the enclosing function. */
  header: string;
  lines: DiffLine[];
}
export interface DiffFile {
  path: string;
  /** The old path when the file was renamed. */
  from?: string;
  binary: boolean;
  hunks: DiffHunk[];
  /** Lines left out because the file's diff is very long. */
  more: number;
}

export interface PullRequestFile {
  path: string;
  additions: number;
  deletions: number;
  change: string;
  diff?: DiffFile;
}

export interface PullRequestComment {
  author: string;
  body: string;
  at: string;
  url: string;
}

export interface PullRequestThread {
  path: string;
  /** The line it is on, in the new file (RIGHT) or the old one (LEFT); null when the code it was on has changed since. */
  line: number | null;
  side: 'LEFT' | 'RIGHT';
  resolved: boolean;
  resolution?: string;
  outdated: boolean;
  comments: PullRequestComment[];
}

export type CheckState = 'success' | 'failure' | 'pending' | 'skipped' | 'neutral' | 'cancelled';
export interface PullRequestCheck {
  group: string;
  name: string;
  state: CheckState;
  url?: string;
}

export interface PullRequestReview {
  author: string;
  state: string;
  body: string;
  at: string;
  url: string;
}

export interface PullRequestView {
  host?: 'github' | 'azure';
  repo: string;
  /** False when the repository is a read-only reference in this workspace: nothing is merged from it. */
  editable?: boolean;
  /** owner/name on the host. */
  hostRepo: string;
  number: number;
  title: string;
  url: string;
  state: PullRequestState;
  draft: boolean;
  head: string;
  base: string;
  headSha: string;
  commits: number;
  additions: number;
  deletions: number;
  mergedAt: string | null;
  /** MERGEABLE, CONFLICTING or UNKNOWN, as GitHub says. */
  mergeable: string;
  /** GitHub's merge state, such as CLEAN, BLOCKED or BEHIND. */
  mergeState: string;
  reviewDecision: string | null;
  /** Azure DevOps only: exactly how Azure will merge (merge, squash, rebase or rebaseMerge), when its rules were read. */
  azureStrategy?: 'noFastForward' | 'squash' | 'rebase' | 'rebaseMerge';
  /** How this repository merges by default (GitHub's viewerDefaultMergeMethod, if allowed). */
  mergeMethod: MergeMethod;
  files: PullRequestFile[];
  /** Files GitHub did not list (it lists the first 100). */
  filesMore: number;
  threads: PullRequestThread[];
  threadsMore: number;
  /** Reviews that say something beyond their comments, newest last. */
  reviews: PullRequestReview[];
  /** General PR conversation comments (`#issuecomment-<id>`), newest last. */
  issueComments?: PullRequestComment[];
  checks: PullRequestCheck[];
  checksMore: number;
  /** When this was read. */
  at: string;
}

export type MergeMethod = 'merge' | 'squash' | 'rebase';

/** The repository's merge settings, read with the pull request. */
export interface GqlRepositorySettings {
  viewerDefaultMergeMethod?: string | null;
  mergeCommitAllowed?: boolean;
  squashMergeAllowed?: boolean;
  rebaseMergeAllowed?: boolean;
}

/** The repository's default way to merge when it is allowed, else the first allowed one, else a merge commit. */
export function chooseMergeMethod(repo: GqlRepositorySettings | null | undefined): MergeMethod {
  const allowed: Record<MergeMethod, boolean> = {
    merge: repo?.mergeCommitAllowed !== false,
    squash: repo?.squashMergeAllowed === true,
    rebase: repo?.rebaseMergeAllowed === true,
  };
  const preferred = (repo?.viewerDefaultMergeMethod ?? '').toLowerCase();
  if (preferred === 'merge' || preferred === 'squash' || preferred === 'rebase') {
    if (allowed[preferred]) return preferred;
  }
  return (['merge', 'squash', 'rebase'] as const).find((m) => allowed[m]) ?? 'merge';
}

export class PullRequestViewError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 502 = 400) {
    super(message);
  }
}

/** Longest diff kept for one file, and for the whole pull request, in lines. */
const FILE_DIFF_LINES = 3000;
const TOTAL_DIFF_LINES = 20000;

const ESCAPES: Record<string, number> = { n: 10, t: 9, r: 13, a: 7, b: 8, f: 12, v: 11, '"': 34, '\\': 92 };

/** A path as Git quotes it when it has unusual characters ("caf\\303\\251.ts"), back to its own text (café.ts). */
export function unquoteGitPath(p: string): string {
  if (p.length < 2 || !p.startsWith('"') || !p.endsWith('"')) return p;
  const inner = p.slice(1, -1);
  const bytes: number[] = [];
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i]!;
    if (c !== '\\') { bytes.push(...Buffer.from(c, 'utf8')); continue; }
    const octal = /^[0-7]{3}/.exec(inner.slice(i + 1));
    if (octal) { bytes.push(parseInt(octal[0], 8)); i += 3; continue; }
    const next = inner[i + 1];
    if (next === undefined) break;
    bytes.push(ESCAPES[next] ?? next.charCodeAt(0));
    i++;
  }
  return Buffer.from(bytes).toString('utf8');
}

/**
 * Splits `git diff` / `gh pr diff` output into files and hunks with each line's old and new numbers. Long files keep
 * their first {@link FILE_DIFF_LINES} lines, and the whole diff its first {@link TOTAL_DIFF_LINES}; `more` counts the rest.
 */
export function parseUnifiedDiff(text: string, limits: { file?: number; total?: number } = {}): DiffFile[] {
  const fileLimit = limits.file ?? FILE_DIFF_LINES;
  let budget = limits.total ?? TOTAL_DIFF_LINES;
  const files: DiffFile[] = [];
  let file: DiffFile | null = null;
  let hunk: DiffHunk | null = null;
  let kept = 0;
  let oldNo = 0;
  let newNo = 0;
  const unquote = unquoteGitPath;
  for (const raw of text.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (line.startsWith('diff --git ')) {
      const m = /^diff --git ("(?:[^"\\]|\\.)*"|a\/.+?) ("(?:[^"\\]|\\.)*"|b\/.+)$/.exec(line);
      const from = m ? unquote(m[1]!).replace(/^a\//, '') : '';
      file = { path: m ? unquote(m[2]!).replace(/^b\//, '') : line.slice(11), binary: false, hunks: [], more: 0 };
      if (m && from !== file.path) file.from = from;
      files.push(file);
      hunk = null;
      kept = 0;
      continue;
    }
    if (!file) continue;
    if (!hunk) {
      if (line.startsWith('rename from ')) { file.from = unquote(line.slice(12)); continue; }
      if (line.startsWith('rename to ')) { file.path = unquote(line.slice(10)); continue; }
      if (line.startsWith('+++ ')) {
        const p = line.slice(4);
        if (p !== '/dev/null') file.path = unquote(p).replace(/^b\//, '');
        continue;
      }
      if (line.startsWith('Binary files ') || line === 'GIT binary patch') { file.binary = true; continue; }
    }
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/.exec(line);
    if (h) {
      oldNo = Number(h[1]);
      newNo = Number(h[2]);
      hunk = { header: h[3] ?? '', lines: [] };
      if (kept < fileLimit && budget > 0) file.hunks.push(hunk);
      continue;
    }
    if (!hunk) continue;
    const kind = line[0];
    if (kind !== ' ' && kind !== '+' && kind !== '-') continue; // "\ No newline at end of file", or the blank last line
    const entry: DiffLine = { kind, text: line.slice(1) };
    if (kind !== '+') entry.old = oldNo++;
    if (kind !== '-') entry.new = newNo++;
    if (kept < fileLimit && budget > 0) {
      hunk.lines.push(entry);
      kept++;
      budget--;
    } else {
      file.more++;
    }
  }
  for (const f of files) f.hunks = f.hunks.filter((x) => x.lines.length > 0);
  return files;
}

/** Removes every match, again and again, so that taking one out cannot join the text around it into another. */
function removeUntilStable(text: string, pattern: RegExp): string {
  let before: string;
  let after = text;
  do {
    before = after;
    after = before.replace(pattern, '');
  } while (after !== before);
  return after;
}

/** Folded sections bots add for other machines, not for the person reading. */
const MACHINE_SECTION = /^(?:prompt for (?:all review comments with )?ai agents|prompt to fix all .*|review info|run configuration|configuration used|commits|files selected for processing|files ignored due to .*|files not reviewed .*|learnings|additional context used|tools used)(?:\s*\(\d+\))?$/i;

/**
 * A review comment's body as Markdown a person reads: HTML comments and badges go, folded sections lose their fold
 * (those written for an AI agent, or the bot's own settings, go entirely), and other HTML tags are dropped.
 */
export function plainCommentBody(body: string): string {
  // Code the reviewer wrote (fenced blocks and `spans`) is kept exactly; only the text around it is cleaned.
  const code: string[] = [];
  const kept = body
    .replace(/\u0000/g, '')
    .replace(/(?:^|\n)[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n[ \t]*\1[ \t]*(?=\n|$)|$(?![\s\S]))|`[^`\n]+`/g, (m) => {
      code.push(m);
      return `\u0000${code.length - 1}\u0000`;
    });
  let s = removeUntilStable(kept, /<!--[\s\S]*?(?:-->|$)/g);
  // Innermost first, so a folded section inside another is handled before the outer one.
  const details = /<details>((?:(?!<details>)[\s\S])*?)<\/details>/i;
  for (let guard = 0; guard < 200 && details.test(s); guard++) {
    s = s.replace(details, (_all, inner: string) => {
      const summary = /<summary>([\s\S]*?)<\/summary>/i.exec(inner);
      const text = removeUntilStable(summary?.[1] ?? '', /<picture>[\s\S]*?<\/picture>|<[^>]*>?/g).replace(/[<>]/g, '').replace(/^[\s·]+/, '').trim();
      const title = /\p{L}/u.test(text) ? text : '';
      if (MACHINE_SECTION.test(title.replace(/^[^\p{L}]+/u, '').trim())) return '';
      const rest = summary ? inner.replace(summary[0], '') : inner;
      return `${title ? `**${title}**\n\n` : ''}${rest}`;
    });
  }
  s = s
    .replace(/<picture>[\s\S]*?<\/picture>/gi, '')
    .replace(/<img[^>]*>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?(?:dl|dd|dt|div|sub|sup|h\d|blockquote|p|span|b|i|em|strong|code|pre|summary|details|table|thead|tbody|tr|td|th|ul|ol|li|a)(?:\s[^>]*)?>/gi, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/\*\*[ \t]+([^*\n]+?)\*\*/g, '**$1**')
    .replace(/^[ \t]*·[ \t]*/gm, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return s.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => code[Number(i)] ?? '');
}

/** What the person saw and confirmed: a merge goes ahead only while GitHub still says the same. */
export interface MergeTarget { hostRepo: string; base: string; headSha: string }
