/**
 * @module shared/plan
 * The plan and its history, and what is new since a person last looked.
 */

import type { ForgeKind } from './commits.js';
import type { KnowledgeEntryType } from '../types.js';

export interface PlanHistoryEntry {
  at: string;
  /** `user`, `agent`, or the AI tool's name, for example `claude`. */
  by: string;
  action: string;
  note?: string;
}

export interface PlanChangeEntry extends PlanHistoryEntry {
  itemId: string;
  label: string;
}

export type PlanItemKind = 'checkpoint' | 'step' | 'decision';

/** One thing that changed in the plan, as the log keeps it. */
export interface PlanFileChange {
  at: string;
  /** `user`, an AI tool's name, `contextspace`, or `file` when someone edited PLAN.md itself. */
  by: string;
  action: 'added' | 'removed' | 'ticked' | 'unticked' | 'answered';
  kind: PlanItemKind;
  key: string;
  text: string;
  note?: string;
}

/** Who said which step is being worked on, and when. */
export interface PlanNow { key: string; by: string; at: string }

export interface DraftChange {
  kind: 'add' | 'remove' | 'reword' | 'edit' | 'move';
  label: string;
  before?: string;
  after?: string;
  conflict: boolean;
  confirm: boolean;
}

export interface DraftPreview {
  digest: string;
  revision: number;
  dbId: string;
  token: string;
  baseKnown: boolean;
  changes: DraftChange[];
  matched: string[];
}

export interface WorkspaceNeeds {
  workspaceId: string;
  /** The newest question the AI asked in the chat and still waits on, when the plan does not hold it already. */
  chatQuestion?: { message: string; timestamp: string; harness: string; options?: string[] };
  /**
   * The plan's decisions for the user, oldest first, each by its key. What each holds up is its open checkpoint;
   * `detail` carries why it is asked and its suggested answers; `waiting` says the AI asked it in the chat and waits
   * there for the answer.
   */
  questions: Array<{ id: string; title: string; holdsUp: string[]; detail?: string; askedBy?: string; at: string; waiting?: true; rev?: number; dbId?: string }>;
  /** Kept for the app: nothing is proposed for the user's OK any more. */
  proposals: Array<{ id: string; title: string; action: string; by: string; at: string }>;
  /** Open checkpoints whose last check failed. */
  failedChecks: Array<{ id: string; title: string; at?: string }>;
  /** Checkpoints an AI ticked lately, newest first. */
  closedByAi: Array<{ id: string; title: string; action: string; by: string; at: string; note?: string }>;
  /** The checkpoint being worked on, and the one after it. */
  current?: { id: string; title: string };
  next?: { id: string; title: string; waitsFor: string[] };
}

export type PullRequestState = 'OPEN' | 'MERGED' | 'CLOSED';

export type IncomingState =
  | 'ok'
  | 'checking'
  | 'sign-in'
  | 'offline'
  | 'busy'
  | 'no-remote'
  | 'no-upstream'
  | 'error';

export interface IncomingHost {
  kind: ForgeKind;
  name: string;
}

export interface NewsDocument {
  name: string;
  kind: 'html' | 'markdown' | 'text' | 'pdf' | 'image' | 'download';
  /** `added` when the reader's record does not list it; `changed` when it does or when that cannot be told. */
  change: 'added' | 'changed';
  at: string;
}

export interface NewsKnowledge {
  id: string;
  title: string;
  date: string | null;
  type: KnowledgeEntryType | null;
}

export interface NewsPullRequest {
  number: number;
  title: string;
  state: PullRequestState;
  url: string;
}

export interface NewsCommit {
  sha: string;
  author: string;
  subject: string;
  at: string;
  firstBodyLine?: string;
  /** Ids of the plan items the commit names with `Plan-Step:` trailers. */
  steps?: string[];
  fileCount?: number;
  pushed?: boolean;
  prNumber?: number;
  onBase?: true;
}

/** One repository's commits, or why they could not be read. */
export interface NewsRepo {
  repo: string;
  /** `owner/repo` from the repository's remote URL, when parsed (only set by `recentCommits`). */
  remoteRepo?: string | null;
  /** Exact count off the base and outside all remote refs. Null when the base cannot be resolved. */
  unpushedBranchCommits?: number | null;
  /** Current branch name, or `null` when detached (only set by `recentCommits`). */
  branch?: string | null;
  /** Distinct target/base branch when known and different from {@link branch} (only set by `recentCommits`). */
  base?: string | null;
  /** Pull requests whose head branch matches {@link branch} (only set by `recentCommits` when non-empty). */
  pullRequests?: NewsPullRequest[];
  /** True when `gh` PR lookup exceeded the bounded wait and continues resolving asynchronously. */
  prsPending?: true;
  /** True when the last `gh` PR refresh failed and the PRs shown are the last good ones. */
  prsStale?: true;
  /** Full SHA of each commit that is not in HEAD yet (already fetched) but lies in an open PR's range, to that PR's number. */
  incomingPrs?: Record<string, number>;
  /** Newest first. */
  commits: NewsCommit[];
  /** How many more there are than listed; with `moreAtLeast`, at least that many. */
  more: number;
  moreAtLeast?: true;
  /** One line saying why the repository could not be read. */
  problem?: string;
}

export interface NewsSection<T> {
  items: T[];
  /** How many more there are than listed. */
  more: number;
}

export interface NewsIncomingGroup {
  author: string;
  count: number;
  newestSha: string;
  newestAt: string;
  subject: string;
}
