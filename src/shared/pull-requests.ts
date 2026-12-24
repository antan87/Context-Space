/**
 * @module shared/pull-requests
 * What a pull request looks like to the app, whichever host it comes from.
 */

import type { PullRequestState } from './plan.js';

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
  /** Written with the account this app reads with: the person, or an agent of theirs. Left out when not known. */
  mine?: boolean;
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
  /** The last word in it is ours, in a conversation too long for `comments` to show that. */
  answered?: boolean;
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
  /** As on a comment. */
  mine?: boolean;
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
